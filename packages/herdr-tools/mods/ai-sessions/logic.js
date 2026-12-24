// ai-sessions의 순수 로직: 스캔용 셸 스크립트, 출력 파서, 터미널 연결, space 선택, 포맷터. herdr·gpui 의존 없음.
//
// 스크립트는 모두 `sh -c SCRIPT ai-sessions <인자...>` 로 실행하며 $1은 홈 디렉터리(home())입니다.
// 스크립트 문자열은 String.raw 로 쓰므로 셸의 `${...}`와 백틱은 쓰지 않습니다.
// 주의: macOS(BSD) stat의 -f 포맷은 `\t` 를 풀어 주지 않으므로 공백으로 구분합니다(경로가 맨 끝).

// 도구 정의. icon은 앱 홈 기준 경로.
export const TOOLS = [
  { key: "claude", label: "Claude", icon: "icons/claude.svg" },
  { key: "codex", label: "Codex", icon: "icons/codex.svg" },
  { key: "agy", label: "agy", icon: "icons/antigravity.svg" },
];

// 저장 세션 스캔 한도: 최근 DAYS일 안에 수정된 것 중 도구별 최신 N개.
export const DAYS = 30;
export const LIMITS = { claude: 60, codex: 40, agy: 40 };
const DAY_MS = 86400000;

export const UNTITLED = "(제목 없음)";

// ---------------------------------------------------------------------------
// 셸 스크립트

// sh -c CLAUDE_LIST_SCRIPT ai-sessions <home>: 최근 30일 안의 세션 파일을 "<mtime(초)> <경로>" 줄로 낸다(1단계, 내용은 읽지 않음).
// projects 아래 디렉터리 이름이 '-'로 시작하므로 glob이 아니라 find에 절대경로를 넘긴다.
export const CLAUDE_LIST_SCRIPT = String.raw`d=$1/.claude/projects
[ -d "$d" ] || exit 0
find "$d" -maxdepth 2 -name '*.jsonl' -mtime -30 -exec stat -f '%m %N' {} + 2>/dev/null
exit 0`;

// sh -c CLAUDE_PARSE_SCRIPT ai-sessions <jsonl 경로...>: 파일마다 "@@ 경로" 뒤에
// "c <cwd 조각>", "e <entrypoint 조각>", "t <customTitle|aiTitle 조각>"(전부), 제목이 없을 때만 "p <첫 사용자 프롬프트 조각>".
// 조각은 JSON 문자열(이스케이프된 따옴표 포함)을 그대로 뽑은 것이라 JS에서 JSON.parse로 푼다.
export const CLAUDE_PARSE_SCRIPT = String.raw`for f in "$@"; do
  printf '@@ %s\n' "$f"
  grep -m1 -oE '"cwd":"([^"\\]|\\.)*"' "$f" 2>/dev/null | head -n 1 | sed 's/^/c /'
  grep -m1 -oE '"entrypoint":"[^"]*"' "$f" 2>/dev/null | head -n 1 | sed 's/^/e /'
  t=$(grep -oE '"(customTitle|aiTitle)":"([^"\\]|\\.)*"' "$f" 2>/dev/null)
  if [ -n "$t" ]; then
    printf '%s\n' "$t" | sed 's/^/t /'
  else
    grep -oE '"role":"user","content":"([^"\\]|\\.)*"' "$f" 2>/dev/null | grep -v '^"role":"user","content":"<' | head -n 1 | sed 's/^/p /'
  fi
done
exit 0`;

// sh -c CODEX_SCRIPT ai-sessions <home>: "#index" 뒤에 session_index.jsonl의 마지막 3000줄, "#sessions" 뒤에 세션마다
// "@@ <mtime(초)> <rollout 경로>"와 "c <cwd 조각>", 제목이 index에 없을 때만 "p <사용자 입력 조각>"(최대 8개).
// 포함 조건: thread_source가 user이고 source가 exec가 아닌 것. 최근 30일 수정분 중 최신 40개.
// 후보는 mtime 내림차순 150개까지만 첫 줄을 확인한다(첫 줄이 매우 길 수 있어 20000바이트까지만 읽음).
export const CODEX_SCRIPT = String.raw`home=$1
dir=$home/.codex/sessions
idx=$home/.codex/session_index.jsonl
echo '#index'
idxtail=
if [ -f "$idx" ]; then
  idxtail=$(tail -n 3000 "$idx")
  printf '%s\n' "$idxtail"
fi
echo '#sessions'
[ -d "$dir" ] || exit 0
n=0
find "$dir" -name 'rollout-*.jsonl' -mtime -30 -exec stat -f '%m %N' {} + 2>/dev/null | sort -rn | head -n 150 | while IFS= read -r line; do
  [ "$n" -ge 40 ] && break
  mt=$(printf '%s' "$line" | cut -d' ' -f1)
  f=$(printf '%s' "$line" | cut -d' ' -f2-)
  meta=$(head -n 1 "$f" 2>/dev/null | head -c 20000)
  ts=$(printf '%s' "$meta" | grep -oE '"thread_source":"[^"]*"' | head -n 1)
  [ "$ts" = '"thread_source":"user"' ] || continue
  src=$(printf '%s' "$meta" | grep -oE '"source":"[^"]*"' | head -n 1)
  [ "$src" = '"source":"exec"' ] && continue
  n=$((n + 1))
  printf '@@ %s %s\n' "$mt" "$f"
  printf '%s' "$meta" | grep -oE '"cwd":"([^"\\]|\\.)*"' | head -n 1 | sed 's/^/c /'
  uuid=$(basename "$f" .jsonl | tail -c 37)
  if ! printf '%s\n' "$idxtail" | grep -q "\"id\":\"$uuid\""; then
    grep -oE '"role":"user","content":\[\{"type":"input_text","text":"([^"\\]|\\.)*"' "$f" 2>/dev/null | head -n 8 | sed 's/^/p /'
  fi
done
exit 0`;

// sh -c AGY_SCRIPT ai-sessions <home>: Antigravity CLI 대화 요약 DB에서 최신 40개를 JSON 배열로 낸다(DB가 없으면 빈 출력).
// DB가 WAL 모드이고 -shm 파일이 없으면 -readonly 로는 열리지 않으므로, 그때는 임시 폴더로 복사해(-wal 포함) 읽는다.
// DB JSON 뒤에 history.jsonl(대화형 입력 기록)에 나온 conversationId 줄들을 "#history" 구분 줄과 함께 낸다(파일이 없으면 구분 줄도 없음).
// `agy -p` 같은 비대화형 대화는 DB에 남지만 history.jsonl에는 기록이 없어서, parseAgy가 이것으로 거른다.
export const AGY_QUERY = "select conversation_id id, title, preview, cast(strftime('%s', last_modified_time) as integer) mtime, workspace_uris ws from conversation_summaries where nesting_depth=0 and killed=0 order by last_modified_time desc limit 40";
export const AGY_SCRIPT = String.raw`db=$1/.gemini/antigravity-cli/conversation_summaries.db
[ -f "$db" ] || exit 0
q=$2
out=$(/usr/bin/sqlite3 -readonly -json "$db" "$q" 2>/dev/null)
if [ -z "$out" ]; then
  tmp=$(mktemp -d 2>/dev/null) || exit 0
  cp "$db" "$db-wal" "$db-shm" "$tmp/" 2>/dev/null
  out=$(/usr/bin/sqlite3 -json "$tmp/conversation_summaries.db" "$q" 2>/dev/null)
  rm -rf "$tmp"
fi
printf '%s\n' "$out"
h=$1/.gemini/antigravity-cli/history.jsonl
if [ -f "$h" ]; then
  echo '#history'
  grep -oE '"conversationId":"[0-9a-fA-F-]{36}"' "$h" 2>/dev/null | sort -u
fi
exit 0`;

// sh -c RUNNING_SCRIPT ai-sessions <home>: 섹션 접두어로 나눈 한 번의 출력.
//   "#ps": "pid ppid lstart" 줄들(lstart는 UTC·C 로캘의 시작 시각, sessions json의 procStart와 대조해 PID 재사용을 거른다),
//   "#claude": ~/.claude/sessions/*.json 한 파일당 한 줄,
//   "#lsof": 실행 중인 codex·agy 프로세스가 연 rollout 파일과 agy presence lock("p<pid>" 줄 뒤에 "n<경로>" 줄),
//   "#args": lsof에서 찾은 pid들의 명령줄("pid args" 줄들, pid가 없으면 섹션도 없음). 비대화형(agy -p, codex exec) 판정에 쓴다.
// agy는 CLI의 presence 폴더(antigravity-cli)만 본다: IDE 쪽 antigravity/presence 는 터미널 세션이 아니다.
export const RUNNING_SCRIPT = String.raw`home=$1
echo '#ps'
LC_ALL=C TZ=UTC ps -axo pid=,ppid=,lstart= 2>/dev/null
echo '#claude'
for f in "$home"/.claude/sessions/*.json; do
  [ -f "$f" ] || continue
  head -c 4000 "$f"
  echo
done
echo '#lsof'
l=$(/usr/sbin/lsof -w -c codex -c agy -Fpn 2>/dev/null | grep -E '^p|rollout-.*\.jsonl$|antigravity-cli/presence/.*\.lock$')
printf '%s\n' "$l"
pids=$(printf '%s\n' "$l" | sed -n 's/^p//p' | sort -un | paste -sd, -)
if [ -n "$pids" ]; then
  echo '#args'
  ps -ww -o pid=,args= -p "$pids" 2>/dev/null
fi
exit 0`;

// ---------------------------------------------------------------------------
// 공통 도우미

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

// 제목·프롬프트를 한 줄로: 공백 덩어리를 하나로 줄이고 200자로 자른다.
export function cleanTitle(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}

// grep -o 로 뽑은 `"키":"값"` 조각(또는 `"a":"..","b":".."`)을 JSON 객체로 풀어 돌려준다. close: 조각에서 열려 있는 괄호를 닫는 접미사. 실패하면 null.
function fragment(raw, close = "}") {
  try {
    return JSON.parse("{" + String(raw).trim() + close);
  } catch (_e) {
    return null;
  }
}

function toInt(s) {
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
}

// 줄 앞의 "<n> " 을 떼어 [n, 나머지]로 돌려준다.
function splitFirstNumber(s) {
  const m = /^(\d+) (.*)$/.exec(s);
  return m ? [toInt(m[1]), m[2]] : null;
}

// 끝의 슬래시를 떼어 비교용 경로로(루트는 그대로).
export function normPath(p) {
  const s = String(p ?? "");
  return s.length > 1 ? s.replace(/\/+$/, "") || "/" : s;
}

function item(tool, id, title, cwd, mtimeSec) {
  return { tool, id, key: `${tool}:${id}`, title: cleanTitle(title) || UNTITLED, cwd: cwd ? normPath(cwd) : null, mtime: mtimeSec * 1000 };
}

// ---------------------------------------------------------------------------
// Claude Code

// CLAUDE_LIST_SCRIPT 출력 -> [{ path, mtime(초) }]
export function parseClaudeList(out) {
  const files = [];
  for (const line of String(out ?? "").split("\n")) {
    const m = splitFirstNumber(line);
    if (m && m[1].endsWith(".jsonl")) files.push({ path: m[1], mtime: m[0] });
  }
  return files;
}

// 파일 경로에서 세션 id(<id>.jsonl의 id).
export function claudeIdOf(filePath) {
  return String(filePath).replace(/^.*\//, "").replace(/\.jsonl$/, "");
}

// 캐시에서 헤드리스(sdk-cli)로 확인된 파일인가(mtime이 같을 때만 유효).
export function isCachedSdk(file, cache) {
  const c = cache?.get(file.path);
  return Boolean(c && c.mtime === file.mtime && c.rec?.entrypoint === "sdk-cli");
}

// 최근 DAYS일 안의 파일을 mtime 내림차순으로 고른다.
//  - runningIds(실행 중인 Claude 세션 id)의 파일은 한도와 무관하게 항상 포함한다.
//  - 캐시에서 sdk-cli로 확인된 파일은 건너뛰어 한도(limit) 슬롯을 차지하지 않는다.
//  - 나머지는 최신 limit개.
export function selectClaudeFiles(files, nowMs, limit = LIMITS.claude, { runningIds = new Set(), cache = new Map() } = {}) {
  const recent = files
    .filter((f) => f.mtime * 1000 >= nowMs - DAYS * DAY_MS)
    .sort((a, b) => b.mtime - a.mtime || (a.path < b.path ? -1 : 1));
  const picked = [];
  let n = 0;
  for (const f of recent) {
    if (runningIds.has(claudeIdOf(f.path))) { picked.push(f); continue; }
    if (isCachedSdk(f, cache) || n >= limit) continue;
    picked.push(f);
    n++;
  }
  return picked;
}

// 캐시(path -> { mtime, rec })와 mtime이 다른 파일만 2단계(내용 파싱) 대상이다.
export function claudeFilesToParse(selected, cache) {
  return selected.filter((f) => cache.get(f.path)?.mtime !== f.mtime);
}

// CLAUDE_PARSE_SCRIPT 출력 -> Map(path -> { id, cwd, entrypoint, title }).
// 제목 우선순위: customTitle(마지막) > aiTitle(마지막) > 첫 사용자 프롬프트 > "(제목 없음)".
export function parseClaudeRecords(out) {
  const result = new Map();
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const title = cleanTitle(cur.custom) || cleanTitle(cur.ai) || cleanTitle(cur.prompt) || UNTITLED;
    result.set(cur.path, { id: cur.id, cwd: cur.cwd, entrypoint: cur.entrypoint, title });
  };
  for (const line of String(out ?? "").split("\n")) {
    if (line.startsWith("@@ ")) {
      flush();
      const path = line.slice(3);
      cur = { path, id: path.replace(/^.*\//, "").replace(/\.jsonl$/, ""), cwd: null, entrypoint: null, custom: "", ai: "", prompt: "" };
      continue;
    }
    if (!cur || line.length < 3 || line[1] !== " ") continue;
    const obj = fragment(line.slice(2));
    if (!obj) continue;
    switch (line[0]) {
      case "c": if (cur.cwd == null && typeof obj.cwd === "string") cur.cwd = obj.cwd; break;
      case "e": if (cur.entrypoint == null && typeof obj.entrypoint === "string") cur.entrypoint = obj.entrypoint; break;
      case "t":
        if (typeof obj.customTitle === "string") cur.custom = obj.customTitle;
        else if (typeof obj.aiTitle === "string") cur.ai = obj.aiTitle;
        break;
      case "p": if (!cur.prompt && typeof obj.content === "string" && !obj.content.startsWith("<")) cur.prompt = obj.content; break;
      default: break;
    }
  }
  flush();
  return result;
}

// 파일 정보 + 레코드 -> 목록 항목. 헤드리스(`claude -p`, sdk-cli) 세션은 null.
export function claudeItem(file, rec) {
  if (!rec || rec.entrypoint === "sdk-cli") return null;
  return item("claude", rec.id, rec.title, rec.cwd, file.mtime);
}

// ---------------------------------------------------------------------------
// Codex

// CODEX_SCRIPT 출력 -> 항목 배열. 제목: session_index의 thread_name(같은 id는 마지막 줄) > 첫 사용자 입력(# 또는 <로 시작하지 않는 것).
export function parseCodex(out) {
  const names = new Map();
  const sessions = [];
  let mode = "";
  let cur = null;
  for (const line of String(out ?? "").split("\n")) {
    if (line === "#index" || line === "#sessions") { mode = line; continue; }
    if (mode === "#index") {
      if (!line.startsWith("{")) continue;
      try {
        const o = JSON.parse(line);
        if (typeof o.id === "string" && typeof o.thread_name === "string") names.set(o.id, o.thread_name);
      } catch (_e) { /* 잘린 줄은 무시 */ }
    } else if (mode === "#sessions") {
      if (line.startsWith("@@ ")) {
        const m = splitFirstNumber(line.slice(3));
        const id = m && new RegExp(`(${UUID})\\.jsonl$`, "i").exec(m[1])?.[1];
        cur = id ? { id: id.toLowerCase(), mtime: m[0], cwd: null, prompt: "" } : null;
        if (cur) sessions.push(cur);
      } else if (cur && line.length > 2 && line[1] === " ") {
        const obj = fragment(line.slice(2), line[0] === "p" ? "}]}" : "}");
        if (!obj) continue;
        if (line[0] === "c" && cur.cwd == null && typeof obj.cwd === "string") cur.cwd = obj.cwd;
        else if (line[0] === "p" && !cur.prompt && Array.isArray(obj.content)) {
          const text = obj.content[0]?.text;
          if (typeof text === "string" && !/^\s*[#<]/.test(text) && text.trim()) cur.prompt = text;
        }
      }
    }
  }
  return sessions.map((s) => item("codex", s.id, names.get(s.id) || s.prompt, s.cwd, s.mtime));
}

// ---------------------------------------------------------------------------
// Antigravity CLI (agy)

// file:// URI -> 경로. 아니면 null.
export function fileUriToPath(uri) {
  if (typeof uri !== "string" || !uri.startsWith("file://")) return null;
  try {
    return decodeURIComponent(uri.slice("file://".length)) || null;
  } catch (_e) {
    return null;
  }
}

// AGY_SCRIPT 출력 -> 항목 배열(최근 DAYS일 안). title이 비면 preview, 그것도 없으면 "(제목 없음)". 작업 폴더가 없으면 cwd는 null.
// "#history" 구분 줄이 있으면 그 뒤 conversationId 집합에 없는 대화(비대화형 `agy -p`)는 뺀다. 구분 줄이 없으면(history.jsonl 없음) 거르지 않는다.
export function parseAgy(out, nowMs) {
  const [dbPart, ...rest] = String(out ?? "").split(/^#history$/m);
  const history = rest.length ? new Set((rest.join("\n").match(new RegExp(UUID, "gi")) ?? []).map((s) => s.toLowerCase())) : null;
  let rows;
  try {
    rows = JSON.parse(dbPart.trim() || "[]");
  } catch (_e) {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const items = [];
  for (const r of rows) {
    if (!r || typeof r.id !== "string") continue;
    if (history && !history.has(r.id.toLowerCase())) continue;
    const mtime = Number(r.mtime);
    if (!Number.isFinite(mtime) || mtime * 1000 < nowMs - DAYS * DAY_MS) continue;
    let cwd = null;
    try {
      const list = r.ws ? JSON.parse(r.ws) : [];
      if (Array.isArray(list)) cwd = list.map(fileUriToPath).find(Boolean) ?? null;
    } catch (_e) { /* ws가 JSON이 아니면 폴더 없음 */ }
    items.push(item("agy", r.id, r.title || r.preview, cwd, mtime));
  }
  return items;
}

// ---------------------------------------------------------------------------
// 실행 중인 세션

// 실행 중 결과를 믿는 최대 시간(ms). 스캔이 이보다 오래 성공하지 못했으면(실패, 패널 숨김) 실행 중 정보를 쓰지 않는다.
export const RUNNING_STALE_MS = 15000;

// 마지막 성공 스캔(runningAt, ms)이 15초 안이면 procs를, 아니면(첫 스캔 전 포함) 빈 배열을 돌려준다.
export function freshProcs(procs, runningAt, now) {
  if (!Number.isFinite(runningAt) || now - runningAt >= RUNNING_STALE_MS) return [];
  return procs ?? [];
}

// 명령줄이 비대화형인가. agy는 -p/--print/--prompt(=값 포함, 대시 1-2개) 토큰이 있으면, codex는 실행 파일 다음 토큰이 exec(e)이면 비대화형이다.
// `--prompt-interactive`·`-i`는 대화형이다. args가 없으면 판정하지 않는다(false).
export function isHeadlessArgs(tool, args) {
  if (typeof args !== "string") return false;
  const tokens = args.trim().split(/\s+/);
  if (tool === "agy") return tokens.some((t) => /^--?(p|print|prompt)(=|$)/.test(t));
  if (tool === "codex") return tokens[1] === "exec" || tokens[1] === "e";
  return false;
}

// ps lstart(LC_ALL=C TZ=UTC, 예: "Fri Dec  4 02:17:40 2026") -> epoch ms. 읽을 수 없으면 null.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function parseLstart(s) {
  const m = /^\s*\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})\s*$/.exec(String(s ?? ""));
  const mon = m ? MONTHS.indexOf(m[1]) : -1;
  if (mon < 0) return null;
  return Date.UTC(toInt(m[6]), mon, toInt(m[2]), toInt(m[3]), toInt(m[4]), toInt(m[5]));
}

// RUNNING_SCRIPT 출력 -> { ppid: Map(pid -> ppid), procs: [{ tool, pid, id, started }] }.
// started는 그 pid의 ps 시작 시각(epoch ms, 모르면 null)이고, Herdr 사용 기록을 세션에 옮길 때 쓴다(attributeUse).
// Claude는 sessions/<pid>.json의 pid가 ps에 살아 있을 때만 포함한다(죽은 pid 파일이 남아 있음).
// 그 pid의 ps 시작 시각이 json의 procStart와 다르면 PID가 재사용된 낡은 파일이라 뺀다(procStart가 없으면 비교 생략).
// entrypoint가 sdk로 시작하는(`claude -p` 등) 비대화형 세션과, #args로 비대화형임이 확인된 agy·codex는 뺀다.
export function parseRunning(out) {
  const ppid = new Map();
  const lstart = new Map();
  const args = new Map();
  const procs = [];
  const seen = new Set();
  const add = (tool, pid, id) => {
    const k = `${tool}:${id}:${pid}`;
    if (!pid || !id || seen.has(k)) return;
    seen.add(k);
    procs.push({ tool, pid, id, started: parseLstart(lstart.get(pid)) });
  };
  const claude = [];
  const lsof = [];
  let mode = "";
  let pid = 0;
  for (const line of String(out ?? "").split("\n")) {
    if (line === "#ps" || line === "#claude" || line === "#lsof" || line === "#args") { mode = line; continue; }
    if (mode === "#ps") {
      const m = /^\s*(\d+)\s+(\d+)(?:\s+(.*?))?\s*$/.exec(line);
      if (!m) continue;
      ppid.set(toInt(m[1]), toInt(m[2]));
      if (m[3]) lstart.set(toInt(m[1]), m[3].replace(/\s+/g, " "));
    } else if (mode === "#claude") {
      if (!line.startsWith("{")) continue;
      try {
        const o = JSON.parse(line);
        if (Number.isInteger(o.pid) && typeof o.sessionId === "string") claude.push({ pid: o.pid, id: o.sessionId, entrypoint: o.entrypoint, procStart: o.procStart });
      } catch (_e) { /* 잘린 파일은 무시 */ }
    } else if (mode === "#args") {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (m) args.set(toInt(m[1]), m[2]);
    } else if (mode === "#lsof") {
      if (line.startsWith("p")) { pid = toInt(line.slice(1)); continue; }
      if (!line.startsWith("n")) continue;
      const rollout = new RegExp(`rollout-.*?(${UUID})\\.jsonl$`, "i").exec(line);
      if (rollout) { lsof.push(["codex", pid, rollout[1].toLowerCase()]); continue; }
      const lock = new RegExp(`antigravity-cli/presence/(${UUID})\\.lock$`, "i").exec(line);
      if (lock) lsof.push(["agy", pid, lock[1].toLowerCase()]);
    }
  }
  for (const [tool, p, id] of lsof) if (!isHeadlessArgs(tool, args.get(p))) add(tool, p, id);
  for (const c of claude) {
    if (!ppid.has(c.pid)) continue;
    if (typeof c.entrypoint === "string" && c.entrypoint.startsWith("sdk")) continue;
    const started = lstart.get(c.pid);
    if (typeof c.procStart === "string" && started && c.procStart.trim().replace(/\s+/g, " ") !== started) continue;
    add("claude", c.pid, c.id);
  }
  return { ppid, procs };
}

// Herdr 화면 안의 로컬 터미널만: 주소에 "/"가 있으면 원격이고, herdr.space·herdr.tab 라벨이 없으면 화면 밖이다.
export function isShownLocalTerminal(t) {
  if (!t || typeof t.address !== "string" || t.address.includes("/")) return false;
  if (t.state && t.state !== "live") return false;
  return Boolean(t.labels?.["herdr.space"] && t.labels?.["herdr.tab"]);
}

// 각 프로세스에서 부모로 최대 32단계 올라가며 터미널의 pid(셸) 또는 foreground.pid와 같은 것을 찾아 그 터미널에 연결한다.
// 결과: Map("<도구>:<세션 id>" -> 터미널 address).
export function mapRunning(terminals, procs, ppid) {
  const byPid = new Map();
  for (const t of terminals ?? []) {
    if (!isShownLocalTerminal(t)) continue;
    for (const p of [t.pid, t.foreground?.pid]) {
      if (Number.isInteger(p) && p > 0 && !byPid.has(p)) byPid.set(p, t.address);
    }
  }
  const result = new Map();
  for (const proc of procs ?? []) {
    const key = `${proc.tool}:${proc.id}`;
    if (result.has(key)) continue;
    let pid = proc.pid;
    for (let i = 0; i < 32 && pid > 1; i++) {
      const address = byPid.get(pid);
      if (address) { result.set(key, address); break; }
      pid = ppid.get(pid);
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// 목록 구성

// 저장 항목 + 실행 중 매핑 + 터미널 -> 최근순 행. 저장 기록이 없는 실행 중 세션은 터미널 title·cwd로 최소 행을 만든다.
// 행: { key, tool, id, title, cwd, mtime(ms), usedAt(ms)|null, at(ms), address|null, minimal }
// usedAt은 Herdr에서 마지막으로 쓴 시각(lastUsed), at은 정렬·시간 표시·기간 필터의 기준으로 usedAt이 있으면 그것, 없으면 mtime이다.
export function buildRows(items, running, terminals, nowMs, lastUsed = new Map()) {
  const rows = [];
  const known = new Set();
  for (const it of items) {
    if (known.has(it.key)) continue;
    known.add(it.key);
    rows.push({ ...it, address: running.get(it.key) ?? null, minimal: false });
  }
  const byAddress = new Map((terminals ?? []).map((t) => [t.address, t]));
  for (const [key, address] of running) {
    if (known.has(key)) continue;
    const i = key.indexOf(":");
    const t = byAddress.get(address);
    const title = cleanTitle(String(t?.title ?? "").replace(/^[^\p{L}\p{N}]+/u, ""));
    const cwd = t?.foreground?.cwd ?? t?.cwd ?? null;
    // 시각: 터미널의 마지막 상태 변화(status_ms) > 생성(created_ms) > 지금.
    const when = [t?.status_ms, t?.created_ms].find((v) => Number.isFinite(v) && v > 0) ?? nowMs;
    rows.push({ key, tool: key.slice(0, i), id: key.slice(i + 1), title: title || UNTITLED, cwd: cwd ? normPath(cwd) : null, mtime: when, address, minimal: true });
  }
  for (const r of rows) {
    const used = lastUsed.get(r.key);
    r.usedAt = Number.isFinite(used) ? used : null;
    r.at = r.usedAt ?? r.mtime;
  }
  return rows.sort((a, b) => b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// ---------------------------------------------------------------------------
// Herdr에서 마지막으로 쓴 시각
// Herdr는 "마지막으로 포커스한 시각"을 주지 않으므로 mod가 기록한다. 타이머가 포커스된 터미널 주소와 시각(focusAt)을 남기고,
// 실행 중 스캔으로 그 터미널의 세션을 알게 되면 세션 키에 옮긴다(lastUsed). lastUsed는 shared에 저장되어 재시작·세션 종료 뒤에도 남는다.

export const LAST_USED_KEY = "ai-sessions.lastUsed";
// 이보다 오래된 기록은 버린다(목록이 읽는 범위와 같은 30일).
export const LAST_USED_MAX_AGE_MS = DAYS * DAY_MS;

// shared에서 읽은 값({ "<도구>:<id>": ms }) -> Map. 숫자가 아니거나 30일보다 오래된 것은 버린다.
export function normalizeLastUsed(value, nowMs) {
  const out = new Map();
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, ms] of Object.entries(value)) {
    if (typeof key === "string" && key.includes(":") && Number.isFinite(ms) && ms > 0 && ms >= nowMs - LAST_USED_MAX_AGE_MS) out.set(key, ms);
  }
  return out;
}

// 두 기록을 키마다 늦은 쪽으로 합친 shared 저장용 객체(30일보다 오래된 것은 버림). 같은 shared를 쓰는 다른 copy의 기록을 지우지 않으려고 합친다.
export function mergeLastUsed(stored, mine, nowMs) {
  const out = normalizeLastUsed(stored, nowMs);
  for (const [key, ms] of mine) if (ms >= nowMs - LAST_USED_MAX_AGE_MS && !(out.get(key) >= ms)) out.set(key, ms);
  return Object.fromEntries(out);
}

// 포커스 기록(focusAt: Map(address -> ms))을 세션 키로 옮긴다. running: mapRunning 결과, procs: parseRunning의 procs.
// 그 터미널을 마지막으로 본 시각이 세션 프로세스의 시작 이후일 때만 옮긴다(같은 터미널에서 나중에 시작한 세션이 이전 시각을 물려받지 않게).
// 시작 시각을 모르면 비교하지 않는다. 기존 값보다 늦을 때만 바꾸고, 바뀐 키 배열을 돌려준다(lastUsed를 직접 고친다).
export function attributeUse(lastUsed, running, procs, focusAt) {
  const started = new Map();
  for (const p of procs ?? []) {
    const key = `${p.tool}:${p.id}`;
    if (!started.has(key)) started.set(key, Number.isFinite(p.started) ? p.started : null);
  }
  const changed = [];
  for (const [key, address] of running) {
    const at = focusAt.get(address);
    if (!Number.isFinite(at)) continue;
    const since = started.get(key);
    if (since != null && at < since) continue;
    if ((lastUsed.get(key) ?? 0) >= at) continue;
    lastUsed.set(key, at);
    changed.push(key);
  }
  return changed;
}

// 필터: 서비스(OR) AND 상태 AND 기간 AND 현재 space.
// 상태는 shared("ai-sessions.filters")에 { tools, status, period, currentSpace } 객체로 둔다(shared.json에 저장되어 재시작 뒤에도 남는다).
export const FILTERS_KEY = "ai-sessions.filters";
// 활성화 상태: running은 터미널이 열려 있는 세션(row.address 있음), ended는 없는 세션.
export const STATUS_OPTIONS = [
  { key: "running", label: "실행 중" },
  { key: "ended", label: "종료됨" },
  { key: "all", label: "모두" },
];
// 세션 활성화 기간: 행의 기준 시각(at: Herdr에서 마지막으로 쓴 시각, 없으면 mtime)이 now - ms 이후인 것만. ms가 null이면 기간으로 거르지 않는다.
export const PERIOD_OPTIONS = [
  { key: "24h", label: "~24h", ms: 24 * 3600000 },
  { key: "72h", label: "~72h", ms: 72 * 3600000 },
  { key: "1w", label: "~1w", ms: 7 * 24 * 3600000 },
  { key: "all", label: "all", ms: null },
];
export const DEFAULT_FILTERS = Object.freeze({ tools: Object.freeze([]), status: "all", period: "1w", currentSpace: false });

// shared에서 읽은 무엇이든 완전한 필터 객체로 바꾼다. 모르는 값·잘못된 타입은 기본값이고, tools는 TOOLS의 key만 중복 없이 TOOLS 순서로 남긴다.
// 예전 배열 형식(["claude", "running", "today", "currentSpace", "notRunning", ...])은 옮긴다:
// 도구 키는 tools, running은 status running, notRunning은 ended(둘 다 있으면 먼저 나온 것), currentSpace는 true, today는 버리고 기간은 기본값.
export function normalizeFilters(value) {
  const out = { tools: [], status: DEFAULT_FILTERS.status, period: DEFAULT_FILTERS.period, currentSpace: false };
  let tools = [];
  if (Array.isArray(value)) {
    tools = value;
    let statusSet = false;
    for (const k of value) {
      if (!statusSet && (k === "running" || k === "notRunning")) { out.status = k === "running" ? "running" : "ended"; statusSet = true; }
      if (k === "currentSpace") out.currentSpace = true;
    }
  } else if (value && typeof value === "object") {
    if (Array.isArray(value.tools)) tools = value.tools;
    if (STATUS_OPTIONS.some((o) => o.key === value.status)) out.status = value.status;
    if (PERIOD_OPTIONS.some((o) => o.key === value.period)) out.period = value.period;
    out.currentSpace = value.currentSpace === true;
  }
  out.tools = TOOLS.map((t) => t.key).filter((k) => tools.includes(k));
  return out;
}

// 기본값과 다른 조건의 수: 켠 서비스 수 + 상태가 모두가 아님 + 기간이 기본이 아님 + 현재 space 폴더.
export function activeFilterCount(filters) {
  const f = normalizeFilters(filters);
  return f.tools.length + (f.status !== DEFAULT_FILTERS.status ? 1 : 0) + (f.period !== DEFAULT_FILTERS.period ? 1 : 0) + (f.currentSpace ? 1 : 0);
}

// 서비스를 켜거나 끈 새 필터. 모르는 key는 무시한다.
export function toggleTool(filters, key) {
  const f = normalizeFilters(filters);
  if (!TOOLS.some((t) => t.key === key)) return f;
  return normalizeFilters({ ...f, tools: f.tools.includes(key) ? f.tools.filter((k) => k !== key) : [...f.tools, key] });
}

// 상태·기간·현재 space 중 일부를 바꾼 새 필터(잘못된 값은 기본값이 된다).
export function setFilter(filters, patch) {
  return normalizeFilters({ ...normalizeFilters(filters), ...patch });
}

// 행 필터. 켠 서비스 중 하나(OR)이면서 상태, 기간, 현재 space를 모두(AND) 만족하는 행만 남긴다.
// spaceOf(row)는 행의 space id(없으면 null), activeSpaceId는 지금 보는 space.
export function applyFilters(rows, filters, { now, spaceOf, activeSpaceId }) {
  const f = normalizeFilters(filters);
  const since = PERIOD_OPTIONS.find((o) => o.key === f.period)?.ms;
  return rows.filter((r) =>
    (!f.tools.length || f.tools.includes(r.tool))
    && (f.status === "all" || (f.status === "running") === Boolean(r.address))
    && (since == null || (r.at ?? r.mtime) >= now - since)
    && (!f.currentSpace || (activeSpaceId != null && spaceOf(r) === activeSpaceId)));
}

// 로컬 시각 "HH:MM"(withSeconds면 "HH:MM:SS", 24시간).
export function fmtClock(ms, withSeconds = false) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}${withSeconds ? `:${p(d.getSeconds())}` : ""}`;
}

// 툴팁용 시각: 오늘이면 "HH:MM", 아니면 "M월 D일 HH:MM"(로컬 시각).
export function fmtWhen(ms, nowMs) {
  const d = new Date(ms);
  const n = new Date(nowMs);
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay ? fmtClock(ms) : `${d.getMonth() + 1}월 ${d.getDate()}일 ${fmtClock(ms)}`;
}

// 필터 팝업 메뉴 치수(px). 위에서부터 서비스, 활성화 상태, 세션 활성화 기간, 기타 네 섹션과 "필터 초기화"를 쌓는다.
// 섹션마다 제목 줄(title) 하나와 내용 줄 하나가 있고, 섹션 사이와 "필터 초기화" 앞에 구분선(divider)이 있다.
// 내용 줄 높이: icons(서비스 아이콘 버튼 줄), seg(세그먼트 토글), item(체크 항목과 초기화). 폭은 세그먼트 4칸이 잘리지 않게 정한다.
export const MENU = { width: 192, pad: 8, title: 20, icons: 32, seg: 28, item: 26, divider: 9 };
// 세션 행 우클릭 메뉴(menu.js renderRowMenu): 항목 하나.
export const ROW_MENU = { width: 160, pad: 5, item: 28 };
export function rowMenuHeight() { return ROW_MENU.pad * 2 + ROW_MENU.item; }
export const MENU_SECTIONS = 4;
export function menuDividers() { return MENU_SECTIONS; } // 섹션 사이 3개 + 초기화 앞 1개
export function menuHeight() {
  return MENU.pad * 2 + MENU.title * MENU_SECTIONS + MENU.icons + MENU.seg * 2 + MENU.item * 2 + MENU.divider * menuDividers();
}

// 이어서 여는 명령(tab.new의 argv).
export function resumeArgv(tool, id) {
  switch (tool) {
    case "claude": return ["claude", "--resume", id];
    case "codex": return ["codex", "resume", id];
    case "agy": return ["agy", "--conversation", id];
    default: return null;
  }
}

// 새 탭을 열 space: 로컬 space 중 folder가 세션 cwd와 같은 것, 없으면 cwd가 같은 pane의 탭이 속한 space.
// 후보가 여럿이면 현재 활성 space 우선, 그다음 첫 번째. 없으면 null.
export function pickSpace(spaces, panes, cwd) {
  if (!cwd) return null;
  const want = normPath(cwd);
  const local = (spaces ?? []).filter((s) => s.machine == null);
  const found = local.filter((s) => normPath(s.folder) === want);
  for (const p of panes ?? []) {
    if (!p.cwd || normPath(p.cwd) !== want) continue;
    const s = local.find((sp) => sp.tabs?.some((tab) => tab.id === p.tab));
    if (s && !found.includes(s)) found.push(s);
  }
  return found.find((s) => s.active) ?? found[0] ?? null;
}

// 경과 시간(ms) -> "<1m", "42m", "5h", "3d".
export function fmtAge(ms) {
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

// 폴더 표시: 홈이면 "~", 그 외에는 마지막 폴더 이름. cwd가 없으면 "".
export function folderLabel(cwd, home) {
  if (!cwd) return "";
  const p = normPath(cwd);
  if (p === normPath(home)) return "~";
  return p === "/" ? "/" : p.replace(/^.*\//, "");
}

// 행 둘째 줄: 매칭된 space 이름이 있으면 그것, 없으면 폴더 이름.
export function placeLabel(cwd, home, spaceName) {
  return spaceName || folderLabel(cwd, home);
}

// 행 툴팁의 마지막 줄(클릭 동작 안내).
export function clickHint(running, spaceName) {
  return running ? "클릭: 실행 중인 터미널로 이동" : `클릭: ${spaceName || "현재 space"}에서 새 탭으로 이어서 열기`;
}

// 레이아웃 트리에서 modName을 담은 block이 지금 보이는가.
// hidden: true 노드 아래는 안 보이고, stack은 active id인 자식만(active가 없으면 첫 자식) 보이며,
// 그 밖의 row·column·block은 자식 모두가 보인다. 레이아웃에 그 mod가 없으면 false.
export function isModShown(node, modName) {
  if (!node || typeof node !== "object" || node.hidden === true) return false;
  if (node.content?.mod === modName) return true;
  const children = Array.isArray(node.children) ? node.children : [];
  if (node.type === "stack") {
    const shown = children.find((c) => c?.id === node.active) ?? children[0];
    return isModShown(shown, modName);
  }
  return children.some((c) => isModShown(c, modName));
}
