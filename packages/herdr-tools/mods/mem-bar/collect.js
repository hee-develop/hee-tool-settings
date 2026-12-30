// 사용량 상세 팝업용 데이터 수집기: Claude 다중 계정 캐시, Codex rateLimits, 3개 도구 로컬 통계(오늘·최근 7일).
import { exec, home } from "herdr";
import { parseClaudeAccounts, parseCodexRateLimits, parseLocalStats, parseAgyUsage, agyUnavailable, AGY_MISSING } from "./logic.js";

const PATH_PREFIX = 'PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; ';

export const AGY_SCRIPT = `${PATH_PREFIX}command -v agy >/dev/null || { echo ${AGY_MISSING}; exit 0; }; agy usage --json 2>&1 </dev/null`;

// 1. Claude 계정별 rate-limits 캐시와 각 설정 폴더의 현재 로그인 계정(oauthAccount.emailAddress)을 즉시(<10ms) 읽는다.
// - 기본 계정(.claude): $HOME/.claude.json
// - 추가 계정(.claude-second 등): $HOME/<key>/.claude.json
const CLAUDE_ACCOUNTS_PY = String.raw`
import os, sys, glob, json

home = sys.argv[1]

def read_oauth_email(path):
    if not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            j = json.load(f)
        acc = (j.get("oauthAccount") or {}).get("emailAddress")
        return acc.strip() if isinstance(acc, str) and acc.strip() else None
    except Exception:
        return None

def active_email_for_key(key):
    if key == ".claude":
        return read_oauth_email(os.path.join(home, ".claude.json"))
    return read_oauth_email(os.path.join(home, key, ".claude.json"))

accounts = []
acct_dir = os.path.join(home, ".claude", "state", "rate-limits-by-account")
if os.path.isdir(acct_dir):
    for name in sorted(os.listdir(acct_dir)):
        if not name.endswith(".json") or ".tmp." in name:
            continue
        key = name[:-5]
        p = os.path.join(acct_dir, name)
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                accounts.append({"key": key, "data": data, "activeAccount": active_email_for_key(key)})
        except Exception:
            pass
if not accounts:
    single = os.path.join(home, ".claude", "state", "rate-limits.json")
    if os.path.isfile(single):
        try:
            with open(single, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                accounts.append({"key": ".claude", "data": data, "activeAccount": active_email_for_key(".claude")})
        except Exception:
            pass

logged_in = []
e0 = read_oauth_email(os.path.join(home, ".claude.json"))
if e0:
    logged_in.append(e0)
for d in sorted(glob.glob(os.path.join(home, ".claude-*"))):
    if os.path.isdir(d):
        e = read_oauth_email(os.path.join(d, ".claude.json"))
        if e and e not in logged_in:
            logged_in.append(e)

print(json.dumps({"accounts": accounts, "loggedInEmails": logged_in}))
`;

// 2. 3개 도구 로컬 통계(오늘·최근 7일)를 빠르게 수집한다.
// - Claude: 각 .claude* 폴더의 stats-cache.json(최근 7일) + 오늘 수정된 JSONL 보완(캐시가 오늘 미만일 때)
// - AGY: ~/.gemini/antigravity-cli/conversation_summaries.db + 최근 7일 transcript.jsonl
// - Codex: ~/.codex/state_5.sqlite threads 테이블
const LOCAL_STATS_PY = String.raw`
import os, sys, glob, json, sqlite3, datetime

home = sys.argv[1]
now = datetime.datetime.now()
today_str = now.strftime("%Y-%m-%d")
d7_start_date = (now - datetime.timedelta(days=6)).strftime("%Y-%m-%d")
today_ts = now.replace(hour=0, minute=0, second=0, microsecond=0).timestamp()

# Claude
c_today = {"sessions": 0, "messages": 0, "tokens": 0}
c_d7 = {"sessions": 0, "messages": 0, "tokens": 0}
claude_dirs = [d for d in sorted(glob.glob(os.path.join(home, ".claude*"))) if os.path.isdir(d)]
for d in claude_dirs:
    last_computed = ""
    sc = os.path.join(d, "stats-cache.json")
    if os.path.isfile(sc):
        try:
            with open(sc, "r", encoding="utf-8") as f:
                j = json.load(f)
            last_computed = str(j.get("lastComputedDate") or "")
            for row in j.get("dailyActivity") or []:
                dt = str(row.get("date") or "")
                if dt >= d7_start_date:
                    c_d7["sessions"] += int(row.get("sessionCount") or 0)
                    c_d7["messages"] += int(row.get("messageCount") or 0)
                if dt == today_str:
                    c_today["sessions"] += int(row.get("sessionCount") or 0)
                    c_today["messages"] += int(row.get("messageCount") or 0)
            for row in j.get("dailyModelTokens") or []:
                dt = str(row.get("date") or "")
                tok = sum(int(v or 0) for v in (row.get("tokensByModel") or {}).values())
                if dt >= d7_start_date:
                    c_d7["tokens"] += tok
                if dt == today_str:
                    c_today["tokens"] += tok
        except Exception:
            pass

    # stats-cache가 오늘까지 반영하지 않았으면 오늘 수정된 JSONL만 가볍게 보완
    if last_computed < today_str:
        proj = os.path.join(d, "projects")
        if os.path.isdir(proj):
            for root, _, files in os.walk(proj):
                for fn in files:
                    if not fn.endswith(".jsonl"):
                        continue
                    p = os.path.join(root, fn)
                    try:
                        if os.path.getmtime(p) < today_ts:
                            continue
                    except OSError:
                        continue
                    seen_today = {}
                    try:
                        with open(p, "rb") as f:
                            for line in f:
                                if b'"usage"' not in line or b'"assistant"' not in line:
                                    continue
                                try:
                                    j = json.loads(line)
                                except Exception:
                                    continue
                                if j.get("type") != "assistant":
                                    continue
                                ts_str = j.get("timestamp") or ""
                                if not ts_str:
                                    continue
                                try:
                                    dt_loc = datetime.datetime.fromisoformat(ts_str.replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d")
                                except Exception:
                                    continue
                                if dt_loc != today_str:
                                    continue
                                msg = j.get("message") or {}
                                mid = msg.get("id")
                                u = msg.get("usage")
                                if not mid or not isinstance(u, dict):
                                    continue
                                seen_today[mid] = int(u.get("input_tokens") or 0) + int(u.get("output_tokens") or 0) + int(u.get("cache_creation_input_tokens") or 0)
                    except Exception:
                        pass
                    if seen_today:
                        n_msg = len(seen_today)
                        n_tok = sum(seen_today.values())
                        c_today["sessions"] += 1
                        c_today["messages"] += n_msg
                        c_today["tokens"] += n_tok
                        c_d7["sessions"] += 1
                        c_d7["messages"] += n_msg
                        c_d7["tokens"] += n_tok

# AGY
agy_stats = None
agy_db = os.path.join(home, ".gemini", "antigravity-cli", "conversation_summaries.db")
if os.path.isfile(agy_db):
    try:
        con = sqlite3.connect(f"file:{agy_db}?mode=ro", uri=True)
        at = con.execute("SELECT count(*), coalesce(sum(step_count),0) FROM conversation_summaries WHERE date(last_modified_time, 'localtime') = date('now', 'localtime')").fetchone()
        a7 = con.execute("SELECT count(*), coalesce(sum(step_count),0) FROM conversation_summaries WHERE last_modified_time >= datetime('now', '-7 days')").fetchone()
        rows = con.execute("SELECT conversation_id FROM conversation_summaries WHERE last_modified_time >= datetime('now', '-7 days')").fetchall()
        con.close()
        tok_today = 0
        tok_d7 = 0
        brain_dir = os.path.join(home, ".gemini", "antigravity-cli", "brain")
        for (cid,) in rows:
            tp = os.path.join(brain_dir, cid, ".system_generated", "logs", "transcript.jsonl")
            if not os.path.isfile(tp):
                continue
            try:
                with open(tp, "rb") as f:
                    for line in f:
                        if b'"input_tokens"' not in line:
                            continue
                        try:
                            j = json.loads(line)
                        except Exception:
                            continue
                        tok = int(j.get("input_tokens") or 0) + int(j.get("output_tokens") or 0) + int(j.get("cache_read_tokens") or 0)
                        ts_str = j.get("created_at") or ""
                        dt_loc = ""
                        if ts_str:
                            try:
                                dt_loc = datetime.datetime.fromisoformat(ts_str.replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d")
                            except Exception:
                                pass
                        if not dt_loc or dt_loc >= d7_start_date:
                            tok_d7 += tok
                        if dt_loc == today_str:
                            tok_today += tok
            except Exception:
                pass
        agy_stats = {
            "today": {"sessions": int(at[0] or 0), "steps": int(at[1] or 0), "tokens": tok_today},
            "d7": {"sessions": int(a7[0] or 0), "steps": int(a7[1] or 0), "tokens": tok_d7},
        }
    except Exception:
        pass

# Codex
codex_stats = None
codex_db = os.path.join(home, ".codex", "state_5.sqlite")
if os.path.isfile(codex_db):
    try:
        con = sqlite3.connect(f"file:{codex_db}?mode=ro", uri=True)
        ct = con.execute("SELECT count(*), coalesce(sum(tokens_used),0) FROM threads WHERE date(updated_at, 'unixepoch', 'localtime') = date('now', 'localtime')").fetchone()
        c7 = con.execute("SELECT count(*), coalesce(sum(tokens_used),0) FROM threads WHERE updated_at >= strftime('%s', 'now', '-7 days')").fetchone()
        con.close()
        codex_stats = {
            "today": {"sessions": int(ct[0] or 0), "tokens": int(ct[1] or 0)},
            "d7": {"sessions": int(c7[0] or 0), "tokens": int(c7[1] or 0)},
        }
    except Exception:
        pass

print(json.dumps({
    "claude": {"today": c_today, "d7": c_d7},
    "agy": agy_stats,
    "codex": codex_stats,
}))
`;

// 3. Codex app-server --stdio 로 account/rateLimits/read 를 1회 조회한다.
const CODEX_RATE_PY = String.raw`
import subprocess, json, shutil, sys

codex = shutil.which("codex")
if not codex:
    print("null")
    sys.exit(0)

p = subprocess.Popen(
    [codex, "app-server", "--stdio"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    stderr=subprocess.DEVNULL,
    text=True,
)
try:
    p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"clientInfo": {"name": "herdr-mem-bar", "version": "0.1.0"}}}) + "\n")
    p.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "initialized"}) + "\n")
    p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read", "params": {}}) + "\n")
    p.stdin.flush()
    for _ in range(20):
        line = p.stdout.readline()
        if not line:
            break
        try:
            msg = json.loads(line)
        except Exception:
            continue
        if msg.get("id") == 2:
            print(json.dumps(msg))
            break
finally:
    try:
        p.terminate()
        p.wait(timeout=1)
    except Exception:
        try:
            p.kill()
        except Exception:
            pass
`;

export async function collectClaudeAccounts(nowSec) {
  const r = await exec("python3", ["-c", CLAUDE_ACCOUNTS_PY, home()], { timeout: 5000 });
  const j = JSON.parse(r.stdout || "{}");
  return {
    accounts: parseClaudeAccounts(JSON.stringify(j.accounts ?? []), nowSec),
    loggedInEmails: Array.isArray(j.loggedInEmails) ? j.loggedInEmails : null,
  };
}

export async function collectLocalStats() {
  const r = await exec("python3", ["-c", LOCAL_STATS_PY, home()], { timeout: 12000 });
  return parseLocalStats(r.stdout || "{}");
}

export async function collectCodexRate(nowSec) {
  const r = await exec("/bin/sh", ["-c", `${PATH_PREFIX}python3 -c "$1"`, "codex-rate", CODEX_RATE_PY], { timeout: 10000 });
  const out = (r.stdout || "").trim();
  if (!out || out === "null") return null;
  return parseCodexRateLimits(out, nowSec);
}

export async function collectAgyUsage(nowSec) {
  const r = await exec("/bin/sh", ["-c", AGY_SCRIPT], { timeout: 20000 });
  if (agyUnavailable(r.stdout)) return { unavailable: true, groups: null };
  return { unavailable: false, groups: parseAgyUsage(r.stdout, nowSec) };
}
