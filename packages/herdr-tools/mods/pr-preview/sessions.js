// 세션 발췌: 이 mod가 PR 본문 초안에 넣을 에이전트 세션 맥락을 찾고 자른다. herdr·gpui 의존 없음.
//
// 아래 "context-board에서 복사한 부분"은 context-board/logic.js 의 세션 발췌 스크립트·parseTurns·buildDigest 와 보조 함수를
// 그대로 가져온 것입니다(mod 사이의 import는 herdr-app check가 거부합니다). 복사한 부분을 고칠 때는 두 파일을 함께 봅니다.
// 이 파일에서 새로 만든 것은 파일 맨 아래의 LIST_SCRIPT·parseCandidates·pickCandidates·fileUri 입니다.

// ---------------------------------------------------------------------------
// context-board에서 복사한 부분

// 제목·프롬프트를 한 줄로: 공백 덩어리를 하나로 줄이고 200자로 자른다.
export function cleanTitle(s) {
  return String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}
function toInt(s) {
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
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
// 이 mod에서 새로 만든 부분: 폴더가 같은 최근 세션 찾기

// sh -c LIST_SCRIPT pr-preview <home> <root> <since(epoch 초)> <now(epoch 초)> <root의 file:// URI>
// 출력(줄마다): "<도구>\t<mtime(epoch 초)>\t<세션 id>". 도구마다 최근 것부터 최대 10개.
// 조건: 세션의 cwd가 root와 정확히 같은 폴더이고 기록 파일 수정 시각이 since 이후.
//   Claude: ~/.claude/projects/<cwd의 영문·숫자 아닌 글자를 -로 바꾼 이름>/*.jsonl (그 폴더만 본다. cwd는 jq로 한 번 더 확인).
//   Codex:  ~/.codex/sessions 아래 rollout-*.jsonl 중 최근 것. cwd는 session_meta(첫 줄 근처)의 payload.cwd.
//   agy:    conversation_summaries.db의 workspace_uris[0]이 URI와 같은 것(AGY_TURNS_SCRIPT와 같은 WAL 우회).
// 해당 도구의 기록이 없거나 jq·sqlite3가 없으면 그 도구는 건너뛴다. 항상 종료코드 0.
export const LIST_SCRIPT = String.raw`home=$1
root=$2
since=$3
now=$4
uri=$5
JQ=/usr/bin/jq
SQ=/usr/bin/sqlite3
if [ -x "$JQ" ]; then
  enc=$(printf '%s' "$root" | sed 's/[^A-Za-z0-9]/-/g')
  dir=$home/.claude/projects/$enc
  if [ -d "$dir" ]; then
    n=0
    for f in $(ls -t "$dir"/*.jsonl 2>/dev/null); do
      mt=$(stat -f %m "$f" 2>/dev/null || echo 0)
      [ "$mt" -ge "$since" ] || break
      c=$("$JQ" -R -n -r 'first(inputs | fromjson? | select(type == "object") | .cwd? | select(type == "string" and . != ""))' "$f" 2>/dev/null)
      [ "$c" = "$root" ] || continue
      id=$(basename "$f" .jsonl)
      printf 'claude\t%s\t%s\n' "$mt" "$id"
      n=$((n + 1))
      [ "$n" -lt 10 ] || break
    done
  fi
  if [ -d "$home/.codex/sessions" ]; then
    mins=$(( (now - since) / 60 + 2 ))
    n=0
    for f in $(find "$home/.codex/sessions" -name 'rollout-*.jsonl' -mmin "-$mins" 2>/dev/null | xargs ls -t 2>/dev/null); do
      mt=$(stat -f %m "$f" 2>/dev/null || echo 0)
      [ "$mt" -ge "$since" ] || continue
      c=$(head -n 5 "$f" | "$JQ" -R -n -r 'first(inputs | fromjson? | select(type == "object" and .type == "session_meta") | .payload.cwd? | select(type == "string" and . != ""))' 2>/dev/null)
      [ "$c" = "$root" ] || continue
      b=$(basename "$f" .jsonl)
      id=$(printf '%s' "$b" | grep -Eo '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')
      [ -n "$id" ] || continue
      printf 'codex\t%s\t%s\n' "$mt" "$id"
      n=$((n + 1))
      [ "$n" -lt 10 ] || break
    done
  fi
fi
db=$home/.gemini/antigravity-cli/conversation_summaries.db
if [ -x "$SQ" ] && [ -f "$db" ]; then
  esc=$(printf '%s' "$uri" | sed "s/'/''/g")
  q="select 'agy' || char(9) || cast(strftime('%s', last_modified_time) as integer) || char(9) || conversation_id from conversation_summaries where json_valid(workspace_uris) and json_extract(workspace_uris, '\$[0]') = '$esc' and cast(strftime('%s', last_modified_time) as integer) >= $since order by last_modified_time desc limit 10"
  out=$("$SQ" -readonly "$db" "$q" 2>/dev/null)
  if [ -z "$out" ]; then
    tmp=$(mktemp -d 2>/dev/null)
    if [ -n "$tmp" ]; then
      cp "$db" "$db-wal" "$db-shm" "$tmp/" 2>/dev/null
      out=$("$SQ" "$tmp/conversation_summaries.db" "$q" 2>/dev/null)
      rm -rf "$tmp"
    fi
  fi
  [ -z "$out" ] || printf '%s\n' "$out"
fi
exit 0`;

// 경로 -> file:// URI(agy의 workspace_uris 형식). 각 경로 조각을 퍼센트 인코딩한다.
export function fileUri(path) {
  return "file://" + String(path).split("/").map(encodeURIComponent).join("/");
}

// LIST_SCRIPT 출력 -> [{ tool, mtime(ms), id }]. 도구 이름과 id 형식이 맞지 않는 줄은 버린다.
export function parseCandidates(out) {
  const list = [];
  for (const line of String(out ?? "").split("\n")) {
    const [tool, mt, id] = line.split("\t");
    if (!["claude", "codex", "agy"].includes(tool)) continue;
    if (!id || !/^[A-Za-z0-9-]+$/.test(id)) continue;
    list.push({ tool, mtime: toInt(mt) * 1000, id });
  }
  return list;
}

// 후보 중 수정 시각이 since(ms) 이후인 것을 최근 순으로 최대 limit개. 같은 도구·id는 한 번만.
export function pickCandidates(list, sinceMs, limit = 3) {
  const seen = new Set();
  return (list ?? [])
    .filter((c) => c.mtime >= sinceMs)
    .sort((a, b) => b.mtime - a.mtime)
    .filter((c) => {
      const k = `${c.tool}:${c.id}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, limit);
}

// 세션 목록의 발췌 예산 배분: 세션마다 같은 몫(전체 budget자를 개수로 나눔), 최소 1500자.
export function sessionShare(budget, count) {
  return count <= 0 ? 0 : Math.max(1500, Math.floor(budget / count));
}
