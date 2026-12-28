// 세션 요약의 순수 로직: 실행 중 세션 찾기, 세션 발췌 스크립트, 요약 호출 스크립트, 파서, 저장 형식. herdr·gpui 의존 없음.
//
// 스크립트는 모두 `sh -c SCRIPT hee-sidebar <인자...>` 로 실행합니다. 스크립트 문자열은 String.raw 로 쓰므로
// 셸의 `${...}`와 백틱은 쓰지 않습니다.
// mod 사이의 import는 herdr-app check가 거부하므로(application directory 밖), 터미널 연결 부분은
// ai-sessions/logic.js 에서 복사했습니다. 복사한 부분을 고칠 때는 두 파일을 함께 봅니다.

// ---------------------------------------------------------------------------
// 상수

// 요약 저장 폴더(home() 기준). 파일 하나가 세션 하나입니다: <도구>-<세션 id>.json
export const STATE_REL = ".local/state/hee-herdr-tools/context";
// 이보다 오래된 요약 파일은 시작할 때 지웁니다.
export const KEEP_DAYS = 30;
// 진행 중(queued·running) 상태가 이 시간 동안 갱신되지 않으면 중단된 것으로 봅니다(한 건은 길어야 3분쯤).
export const STALE_MS = 240000;

// ---------------------------------------------------------------------------
// ai-sessions/logic.js 에서 복사한 부분

// sh -c RUNNING_SCRIPT hee-sidebar <home>: 섹션 접두어로 나눈 한 번의 출력.
//   "#ps": "pid ppid" 줄들, "#claude": ~/.claude/sessions/*.json 한 파일당 한 줄,
//   "#lsof": 실행 중인 codex·agy 프로세스가 연 rollout 파일과 agy presence lock("p<pid>" 줄 뒤에 "n<경로>" 줄).
export const RUNNING_SCRIPT = String.raw`home=$1
echo '#ps'
ps -axo pid=,ppid= 2>/dev/null
echo '#claude'
for f in "$home"/.claude/sessions/*.json; do
  [ -f "$f" ] || continue
  head -c 4000 "$f"
  echo
done
echo '#lsof'
/usr/sbin/lsof -w -c codex -c agy -Fpn 2>/dev/null | grep -E '^p|rollout-.*\.jsonl$|antigravity-cli/presence/.*\.lock$'
exit 0`;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

// 제목·프롬프트를 한 줄로: 공백 덩어리를 하나로 줄이고 200자로 자른다.
export function cleanTitle(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}

function toInt(s) {
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
}

// 끝의 슬래시를 떼어 비교용 경로로(루트는 그대로).
export function normPath(p) {
  const s = String(p ?? "");
  return s.length > 1 ? s.replace(/\/+$/, "") || "/" : s;
}

// RUNNING_SCRIPT 출력 -> { ppid: Map(pid -> ppid), procs: [{ tool, pid, id }] }.
// Claude는 sessions/<pid>.json의 pid가 ps에 살아 있을 때만 포함한다(죽은 pid 파일이 남아 있음).
export function parseRunning(out) {
  const ppid = new Map();
  const procs = [];
  const seen = new Set();
  const add = (tool, pid, id) => {
    const k = `${tool}:${id}:${pid}`;
    if (!pid || !id || seen.has(k)) return;
    seen.add(k);
    procs.push({ tool, pid, id });
  };
  const claude = [];
  let mode = "";
  let pid = 0;
  for (const line of String(out ?? "").split("\n")) {
    if (line === "#ps" || line === "#claude" || line === "#lsof") { mode = line; continue; }
    if (mode === "#ps") {
      const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
      if (m) ppid.set(toInt(m[1]), toInt(m[2]));
    } else if (mode === "#claude") {
      if (!line.startsWith("{")) continue;
      try {
        const o = JSON.parse(line);
        if (Number.isInteger(o.pid) && typeof o.sessionId === "string") claude.push({ pid: o.pid, id: o.sessionId });
      } catch (_e) { /* 잘린 파일은 무시 */ }
    } else if (mode === "#lsof") {
      if (line.startsWith("p")) { pid = toInt(line.slice(1)); continue; }
      if (!line.startsWith("n")) continue;
      const rollout = new RegExp(`rollout-.*?(${UUID})\\.jsonl$`, "i").exec(line);
      if (rollout) { add("codex", pid, rollout[1].toLowerCase()); continue; }
      const lock = new RegExp(`antigravity-cli/presence/(${UUID})\\.lock$`, "i").exec(line);
      if (lock) add("agy", pid, lock[1].toLowerCase());
    }
  }
  for (const c of claude) if (ppid.has(c.pid)) add("claude", c.pid, c.id);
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

// file:// URI -> 경로. 아니면 null. (agy의 workspace_uris용)
function fileUriToPath(uri) {
  if (typeof uri !== "string" || !uri.startsWith("file://")) return null;
  try {
    return decodeURIComponent(uri.slice("file://".length)) || null;
  } catch (_e) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 세션 발췌 스크립트
//
// 인자는 `<home> <세션 id>`. 공통 출력 형식(줄마다):
//   "@@ <mtime(초)> <기록 경로>"   agy는 경로 대신 DB 경로, mtime은 last_modified_time의 epoch 초
//   "c <JSON 문자열>"              cwd(없으면 줄 없음. agy는 file:// URI 그대로일 수 있음)
//   "t <JSON 문자열>"              제목(없으면 줄 없음)
//   "m <JSON 배열>"                ["user"|"assistant", "본문 앞 1500자"], 시간순
// 세션 기록을 못 찾으면 아무것도 내지 않고 종료코드 0. jq가 없으면 Claude·Codex 스크립트는 종료코드 3.
// 세션 id는 인자로만 쓰고, 문자 검사를 통과한 뒤에만 파일 이름·SQL에 넣는다.

// Claude Code: ~/.claude/projects/<디렉터리>/<세션 id>.jsonl (깊이 2).
// 제외: type이 user·assistant가 아닌 줄(api-request-blob 포함), isSidechain·isMeta 줄, 텍스트가 없는 줄(tool_use·tool_result·thinking만 있는 것),
// 본문이 '<'로 시작하는 사용자 줄(명령 래퍼). 제목은 customTitle(마지막) > aiTitle(마지막).
export const CLAUDE_TURNS_SCRIPT = String.raw`home=$1
id=$2
JQ=/usr/bin/jq
[ -x "$JQ" ] || exit 3
case "$id" in ''|*[!A-Za-z0-9-]*) exit 0 ;; esac
f=$(find "$home/.claude/projects" -maxdepth 2 -name "$id.jsonl" 2>/dev/null | head -n 1)
[ -n "$f" ] || exit 0
printf '@@ %s %s\n' "$(stat -f %m "$f" 2>/dev/null || echo 0)" "$f"
"$JQ" -R -n -c 'first(inputs | fromjson? | select(type == "object") | .cwd? | select(type == "string" and . != ""))' "$f" 2>/dev/null | sed 's/^/c /'
"$JQ" -R -n -c 'reduce (inputs | fromjson? | select(type == "object")) as $o ({c: null, a: null};
    (if ($o.customTitle | type) == "string" and $o.customTitle != "" then .c = $o.customTitle else . end)
    | (if ($o.aiTitle | type) == "string" and $o.aiTitle != "" then .a = $o.aiTitle else . end))
  | (.c // .a // empty)' "$f" 2>/dev/null | sed 's/^/t /'
"$JQ" -R -n -r 'def txt: if type == "string" then . elif type == "array" then [.[] | select(type == "object" and .type == "text") | .text | strings] | join("\n") else "" end;
  inputs | fromjson? | select(type == "object")
  | select(.type == "user" or .type == "assistant")
  | select(.isSidechain != true and .isMeta != true)
  | (.message // {}) | select(type == "object")
  | select(.role == "user" or .role == "assistant")
  | . as $m
  | (($m.content // "") | txt | gsub("^\\s+|\\s+$"; "")) as $t
  | select($t != "")
  | select((($m.role == "user") and ($t | startswith("<"))) | not)
  | "m " + ([$m.role, $t[:1500]] | tojson)' "$f" 2>/dev/null
exit 0`;

// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-...-<id>.jsonl. cwd는 session_meta의 payload.cwd.
// 발화는 response_item/message의 input_text·output_text. 사용자 본문 조각 중 '#'·'<'로 시작하는 것(AGENTS 지침, 환경 정보)은 뺀다.
// 제목은 ~/.codex/session_index.jsonl 에서 같은 id의 마지막 thread_name.
export const CODEX_TURNS_SCRIPT = String.raw`home=$1
id=$2
JQ=/usr/bin/jq
[ -x "$JQ" ] || exit 3
case "$id" in ''|*[!A-Za-z0-9-]*) exit 0 ;; esac
f=$(find "$home/.codex/sessions" -name "rollout-*-$id.jsonl" 2>/dev/null | head -n 1)
[ -n "$f" ] || exit 0
printf '@@ %s %s\n' "$(stat -f %m "$f" 2>/dev/null || echo 0)" "$f"
"$JQ" -R -n -c 'first(inputs | fromjson? | select(type == "object" and .type == "session_meta") | .payload.cwd? | select(type == "string" and . != ""))' "$f" 2>/dev/null | sed 's/^/c /'
idx=$home/.codex/session_index.jsonl
if [ -f "$idx" ]; then
  "$JQ" -R -n -c --arg id "$id" 'reduce (inputs | fromjson? | select(type == "object" and .id == $id and (.thread_name | type) == "string")) as $o (null; $o.thread_name)
    | select(. != null and . != "")' "$idx" 2>/dev/null | sed 's/^/t /'
fi
"$JQ" -R -n -r 'inputs | fromjson? | select(type == "object")
  | select(.type == "response_item" and .payload.type? == "message")
  | .payload | select(.role == "user" or .role == "assistant")
  | . as $p
  | ([(.content // [])[]? | select(type == "object" and (.type == "input_text" or .type == "output_text")) | .text | strings
      | gsub("^\\s+|\\s+$"; "") | select(. != "")
      | select(($p.role == "user" and (startswith("#") or startswith("<"))) | not)] | join("\n")) as $t
  | select($t != "")
  | "m " + ([$p.role, $t[:1500]] | tojson)' "$f" 2>/dev/null
exit 0`;

// agy: ~/.gemini/antigravity-cli/conversation_summaries.db(sqlite). 세션 id는 UUID 형식일 때만 SQL에 넣는다.
// DB가 WAL 모드이고 -shm 파일이 없으면 -readonly 로는 열리지 않으므로, 그때는 임시 폴더로 복사해(-wal 포함) 읽는다.
// 발화는 FTS5 테이블 conversations_fts의 chunk_index 순으로 user_body, agent_body를 낸다.
// 원본 DB는 항상 -readonly 로 열고(ro), 임시 복사본을 읽을 때만 옵션을 뺀다.
export const AGY_TURNS_SCRIPT = String.raw`home=$1
id=$2
db=$home/.gemini/antigravity-cli/conversation_summaries.db
SQ=/usr/bin/sqlite3
[ -x "$SQ" ] || exit 0
printf '%s' "$id" | grep -Eq '^[0-9a-fA-F-]{36}$' || exit 0
[ -f "$db" ] || exit 0
tmp=
ro=-readonly
mt=$("$SQ" -readonly "$db" "select cast(strftime('%s', last_modified_time) as integer) from conversation_summaries where conversation_id='$id'" 2>/dev/null)
if [ -z "$mt" ]; then
  tmp=$(mktemp -d 2>/dev/null) || exit 0
  cp "$db" "$db-wal" "$db-shm" "$tmp/" 2>/dev/null
  db=$tmp/conversation_summaries.db
  ro=
  mt=$("$SQ" "$db" "select cast(strftime('%s', last_modified_time) as integer) from conversation_summaries where conversation_id='$id'" 2>/dev/null)
fi
if [ -n "$mt" ]; then
  printf '@@ %s %s\n' "$mt" "$db"
  "$SQ" $ro "$db" "select 'c ' || json_quote(json_extract(workspace_uris, '\$[0]')) from conversation_summaries where conversation_id='$id' and json_valid(workspace_uris) and json_extract(workspace_uris, '\$[0]') is not null" 2>/dev/null
  "$SQ" $ro "$db" "select 't ' || json_quote(case when trim(title) <> '' then title else preview end) from conversation_summaries where conversation_id='$id' and trim(title || preview) <> ''" 2>/dev/null
  "$SQ" $ro "$db" "select line from (
    select cast(chunk_index as integer) k, 0 o, 'm ' || json_array('user', substr(user_body, 1, 1500)) line from conversations_fts where conversation_id='$id' and trim(coalesce(user_body, '')) <> ''
    union all
    select cast(chunk_index as integer) k, 1 o, 'm ' || json_array('assistant', substr(agent_body, 1, 1500)) line from conversations_fts where conversation_id='$id' and trim(coalesce(agent_body, '')) <> ''
  ) order by k, o" 2>/dev/null
fi
[ -n "$tmp" ] && rm -rf "$tmp"
exit 0`;

// 발췌 스크립트 출력 -> { path, mtime(ms), cwd|null, title, turns: [{ role, text }] }. 기록이 없으면(@@ 줄이 없으면) null.
export function parseTurns(out) {
  let res = null;
  for (const line of String(out ?? "").split("\n")) {
    if (line.startsWith("@@ ")) {
      const m = /^(\d+) (.*)$/.exec(line.slice(3));
      if (!m) continue;
      res = { path: m[2], mtime: toInt(m[1]) * 1000, cwd: null, title: "", turns: [] };
      continue;
    }
    if (!res || line.length < 3 || line[1] !== " ") continue;
    let v;
    try {
      v = JSON.parse(line.slice(2));
    } catch (_e) {
      continue;
    }
    switch (line[0]) {
      case "c":
        if (res.cwd == null && typeof v === "string" && v) res.cwd = v.startsWith("file://") ? fileUriToPath(v) : v;
        break;
      case "t":
        if (typeof v === "string") res.title = cleanTitle(v);
        break;
      case "m":
        if (Array.isArray(v) && (v[0] === "user" || v[0] === "assistant") && typeof v[1] === "string" && v[1].trim()) {
          res.turns.push({ role: v[0], text: v[1] });
        }
        break;
      default: break;
    }
  }
  return res;
}

// 요약 입력용 발췌: 처음 사용자 발화 head개와 마지막 tail개 발화를 중복 없이 시간순으로, 줄마다 "[user] ..." / "[assistant] ...".
// 둘 사이에 빠진 발화가 있으면 "[...]" 한 줄을 넣는다. 전체가 max자를 넘으면 오래된 쪽부터 덜어내되 처음 사용자 발화 1개는 남긴다.
export function buildDigest(turns, { head = 3, tail = 12, max = 12000 } = {}) {
  const list = Array.isArray(turns) ? turns : [];
  if (list.length === 0) return "";
  const picked = new Set();
  let firstUser = -1;
  let headEnd = -1;
  let users = 0;
  for (let i = 0; i < list.length && users < head; i++) {
    if (list[i].role !== "user") continue;
    if (firstUser < 0) firstUser = i;
    picked.add(i);
    headEnd = i;
    users++;
  }
  for (let i = Math.max(0, list.length - tail); i < list.length; i++) picked.add(i);
  let idx = [...picked].sort((a, b) => a - b);
  // 처음 사용자 발화들 사이의 빈 구간(건너뛴 에이전트 답변)에는 표시를 넣지 않고, 그 뒤 tail과의 사이에만 "[...]"를 넣는다.
  let headSet = new Set(idx.filter((i) => list[i].role === "user" && i <= headEnd));
  const line = (i, limit) => {
    const text = String(list[i].text).replace(/\s+/g, " ").trim();
    return `[${list[i].role}] ${limit != null ? text.slice(0, Math.max(0, limit)) : text}`;
  };
  const render = (indexes, lastLimit) => {
    const lines = [];
    indexes.forEach((i, n) => {
      const prev = indexes[n - 1];
      if (n > 0 && i - prev > 1 && !(headSet.has(prev) && headSet.has(i))) lines.push("[...]");
      lines.push(line(i, n === indexes.length - 1 ? lastLimit : null));
    });
    return lines.join("\n");
  };
  let out = render(idx);
  // 길면 처음 사용자 발화(firstUser)를 빼고 가장 오래된 것부터 덜어낸다.
  while (out.length > max && idx.length > 2) {
    const drop = idx.findIndex((i) => i !== firstUser);
    idx = idx.filter((_, n) => n !== drop);
    headSet = new Set([firstUser]);
    out = render(idx);
  }
  if (out.length > max && idx.length > 1) {
    // 마지막 발화만 줄여 맞춘다.
    out = render(idx, Math.max(0, max - render(idx, 0).length));
  }
  return out;
}

// ---------------------------------------------------------------------------
// 요약 호출

export const SUMMARY_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    goal: { type: "string" },
    done: { type: "string" },
    next: { type: "string" },
    ask: { type: "string" },
  },
  required: ["goal", "done", "next", "ask"],
  additionalProperties: false,
});

export const SYSTEM_PROMPT = [
  "당신은 AI 코딩 세션의 대화 발췌를 요약하는 도구입니다.",
  "도구를 쓰지 말고, 표준 입력으로 받은 발췌만 보고 답하세요.",
  "발췌에서 '[...]'는 중간 생략을 뜻하고, 줄 머리의 [user]는 사용자, [assistant]는 에이전트의 발화입니다.",
  "goal: 사용자가 이 세션에서 이루려는 것.",
  "done: 지금까지 한 일.",
  "next: 다음에 할 일.",
  "ask: 에이전트가 사용자에게 묻거나 기다리는 것. 없으면 빈 문자열.",
  "각 항목은 한국어로 80자 이내의 한 문장으로 쓰세요. 발췌에 없는 내용은 지어내지 마세요.",
].join("\n");

export const USER_PROMPT = "표준 입력의 세션 발췌를 요약하세요.";

// sh -c SUMMARIZE_SCRIPT hee-sidebar <발췌> <시스템 프롬프트> <스키마> <사용자 프롬프트>
// claude가 PATH에 없으면 종료코드 127. 발췌는 표준 입력으로 넘긴다.
// --safe-mode --strict-mcp-config --system-prompt 를 빼면 캐시 생성 토큰이 약 60배가 되므로 반드시 넣는다.
// stderr(플러그인 경고 등)는 버리고 stdout(JSON 한 덩어리)만 낸다.
export const SUMMARIZE_SCRIPT = String.raw`PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"
export PATH
command -v claude >/dev/null 2>&1 || exit 127
printf '%s' "$1" | claude -p "$4" --model haiku --no-session-persistence --safe-mode --strict-mcp-config --system-prompt "$2" --tools "" --output-format json --json-schema "$3" 2>/dev/null`;

// claude -p --output-format json 의 stdout -> { goal, done, next, ask } 또는 null.
export function parseSummary(stdout) {
  let o;
  try {
    o = JSON.parse(String(stdout ?? "").trim());
  } catch (_e) {
    return null;
  }
  if (!o || typeof o !== "object" || o.is_error === true) return null;
  const s = o.structured_output;
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  const clean = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 300) : "");
  const res = { goal: clean(s.goal), done: clean(s.done), next: clean(s.next), ask: clean(s.ask) };
  return res.goal || res.done || res.next ? res : null;
}

// ---------------------------------------------------------------------------
// 실행 판단

// 마지막 요약({ sourceMtime }) 뒤로 세션 기록이 바뀌지 않았으면 다시 요약하지 않는다.
export const needsRun = (last, mtime) => !last || last.sourceMtime !== mtime;

// SUMMARIZE_SCRIPT가 요약을 내지 못한 이유. code는 종료코드(실행 자체가 실패했으면 null).
export function summarizeError(code, elapsedMs, timeoutMs) {
  if (code === 127) return "claude 명령이 없습니다";
  if (elapsedMs >= timeoutMs - 1000) return "요약 시간이 초과되었습니다";
  return "요약에 실패했습니다";
}

// ---------------------------------------------------------------------------
// 저장

// <dir>/<도구>-<id>.json. id에 [A-Za-z0-9-] 밖의 글자가 있으면 null.
export function summaryFile(dir, tool, id) {
  if (typeof tool !== "string" || !/^[a-z]+$/.test(tool)) return null;
  if (typeof id !== "string" || !/^[A-Za-z0-9-]+$/.test(id)) return null;
  return `${dir}/${tool}-${id}.json`;
}

// sh -c WRITE_SCRIPT hee-sidebar <파일> <JSON 한 줄>: 폴더를 만들고 <파일>.tmp 에 쓴 뒤 mv.
export const WRITE_SCRIPT = String.raw`f=$1
mkdir -p "$(dirname "$f")" || exit 1
printf '%s\n' "$2" > "$f.tmp" && mv "$f.tmp" "$f"`;

// sh -c PRUNE_SCRIPT hee-sidebar <폴더> <일수>: 일수보다 오래된 *.json 과 남은 *.tmp 를 지운다.
// *.tmp 는 다른 창이 쓰는 중일 수 있어 10분 넘은 것만 지운다.
export const PRUNE_SCRIPT = String.raw`d=$1
days=$2
[ -d "$d" ] || exit 0
case "$days" in ''|*[!0-9]*) exit 0 ;; esac
find "$d" -maxdepth 1 -name '*.json' -mtime +"$days" -exec rm -f {} + 2>/dev/null
find "$d" -maxdepth 1 -name '*.tmp' -mmin +10 -exec rm -f {} + 2>/dev/null
exit 0`;

// 저장할 요약 레코드.
export function makeRecord({ tool, id, title, cwd, summary, sourceMtime, now }) {
  return {
    tool,
    id,
    key: `${tool}:${id}`,
    title: cleanTitle(title),
    cwd: cwd ? normPath(cwd) : null,
    goal: summary?.goal ?? "",
    done: summary?.done ?? "",
    next: summary?.next ?? "",
    ask: summary?.ask ?? "",
    sourceMtime,
    summarizedAt: now,
  };
}

// "도구:세션 ID" -> 요약 파일. 형식이 다르면 null.
export function summaryPath(dir, key) {
  const m = /^([a-z]+):([A-Za-z0-9-]+)$/.exec(typeof key === "string" ? key : "");
  return m ? summaryFile(dir, m[1], m[2]) : null;
}

// 요약 파일 내용 -> { goal, done, next, ask, sourceMtime, summarizedAt } 또는 null.
export function parseRecord(text) {
  let o;
  try {
    o = JSON.parse(text);
  } catch (_e) {
    return null;
  }
  if (!o || typeof o !== "object" || !Number.isFinite(o.summarizedAt)) return null;
  const str = (v) => (typeof v === "string" ? v : "");
  return { goal: str(o.goal), done: str(o.done), next: str(o.next), ask: str(o.ask), sourceMtime: o.sourceMtime, summarizedAt: o.summarizedAt };
}

// ---------------------------------------------------------------------------
// 세션 ID 복사 메뉴

export const ROW_MENU = { width: 160, pad: 5, item: 28 };
export function rowMenuHeight() { return ROW_MENU.pad * 2 + ROW_MENU.item; }

// "도구:세션 ID" -> 세션 ID. 세션을 모르는 행(key 없음)이면 null.
export function sessionId(key) {
  const i = typeof key === "string" ? key.indexOf(":") : -1;
  return i > 0 ? key.slice(i + 1) || null : null;
}

// mapRunning 결과(Map key -> address) -> Map(address -> key).
export function invertRunning(runningMap) {
  const out = new Map();
  for (const [key, address] of runningMap ?? []) if (!out.has(address)) out.set(address, key);
  return out;
}

// 도구별 발췌 스크립트.
export const TURN_SCRIPTS = {
  claude: CLAUDE_TURNS_SCRIPT,
  codex: CODEX_TURNS_SCRIPT,
  agy: AGY_TURNS_SCRIPT,
};
