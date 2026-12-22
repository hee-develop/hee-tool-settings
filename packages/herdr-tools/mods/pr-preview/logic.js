// pr-preview의 순수 로직: 기준 브랜치 결정, git 출력 파서, unified diff 파서, diff 예산 자르기, 프롬프트·본문 조립, 캐시 검증.
// herdr·gpui 의존 없음. git·claude를 부르는 셸 스크립트 상수도 여기에 둔다(테스트에서 실제 저장소로 돌려 본다).
//
// 스크립트는 `sh -c SCRIPT pr-preview <인자...>` 로 실행한다. String.raw 라서 셸의 `${...}`와 백틱은 쓰지 않는다.

// ---------------------------------------------------------------------------
// 상수

// 초안 캐시 폴더(home() 기준). 파일 하나가 저장소 하나입니다: <root 경로 해시>.json
export const STATE_REL = ".local/state/hee-herdr-tools/pr-preview";
// 진행 중 생성 표시(shared)의 유효 시간: 호출 타임아웃보다 조금 길게.
export const GEN_TTL_MS = 150000;
export const GEN_KEY = "pr-preview.gen";
// diff 탭 재사용용 shared 키(space마다 하나).
export const diffKey = (spaceId) => `pr-preview.diff.${spaceId}`;
export const DIFF_BUDGET = 60000;
export const SESSION_BUDGET = 20000;
export const CLAUDE_TIMEOUT_MS = 120000;
// 저장소 읽기(셸 한 번)의 제한 시간. 넘으면 화면에 오류로 보인다.
export const LOAD_TIMEOUT_MS = 20000;
export const MAX_UNTRACKED = 200;
export const MAX_UNTRACKED_BYTES = 1000000;

// git 읽기 명령의 공통 옵션: 저장소 config가 출력 형식·부작용을 바꾸지 못하게 한다.
// (a/ b/ 접두어, 색, 따옴표 경로, fsmonitor, index 새로고침, 선택적 잠금)
export const GIT_READ = [
  "--no-optional-locks",
  "-c", "core.fsmonitor=false",
  "-c", "core.quotepath=off",
  "-c", "diff.autoRefreshIndex=false",
  "-c", "diff.noprefix=false",
  "-c", "diff.mnemonicPrefix=false",
  "-c", "color.ui=never",
];
export const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "-M"];

// ---------------------------------------------------------------------------
// 기준 브랜치

// symref: `git symbolic-ref -q refs/remotes/origin/HEAD` 출력(없으면 ""), refs: 존재하는 전체 ref 이름 목록.
// origin/HEAD가 가리키는 것 > origin/main > origin/master > main > master 순으로 처음 있는 것.
// 반환 { ref(전체 이름, git 인자로 쓴다), name(화면 표시) } 또는 null.
export function pickBase(symref, refs) {
  const have = new Set(refs ?? []);
  const head = String(symref ?? "").trim();
  const order = [
    head,
    "refs/remotes/origin/main",
    "refs/remotes/origin/master",
    "refs/heads/main",
    "refs/heads/master",
  ].filter(Boolean);
  for (const ref of order) {
    if (have.has(ref)) return { ref, name: ref.replace(/^refs\/(remotes|heads)\//, "") };
  }
  return null;
}

// ---------------------------------------------------------------------------
// git 출력 파서(-z 형식)

const NUL = "\0";

// `git diff --numstat -z`: "add\tdel\tpath\0", 이름이 바뀐 것은 "add\tdel\t\0old\0new\0". 바이너리는 "-\t-".
// -> Map(경로 -> { add, del, binary })
export function parseNumstatZ(out) {
  const map = new Map();
  const t = String(out ?? "").split(NUL);
  for (let i = 0; i < t.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(t[i]);
    if (!m) continue;
    let path = m[3];
    if (path === "") {
      path = t[i + 2] ?? "";
      i += 2;
    }
    if (!path) continue;
    const binary = m[1] === "-" || m[2] === "-";
    map.set(path, { add: binary ? 0 : Number(m[1]), del: binary ? 0 : Number(m[2]), binary });
  }
  return map;
}

// `git diff --name-status -z`: "M\0path\0", "R100\0old\0new\0". -> [{ status: A|M|D|R, path, oldPath? }]
export function parseNameStatusZ(out) {
  const list = [];
  const t = String(out ?? "").split(NUL);
  for (let i = 0; i < t.length; i++) {
    const s = t[i];
    if (!s) continue;
    const c = s[0];
    if (c === "R" || c === "C") {
      const oldPath = t[i + 1];
      const path = t[i + 2];
      i += 2;
      if (path) list.push({ status: c === "R" ? "R" : "A", path, ...(c === "R" ? { oldPath } : {}) });
    } else {
      const path = t[i + 1];
      i += 1;
      if (path) list.push({ status: c === "A" || c === "D" ? c : "M", path });
    }
  }
  return list;
}

// `git status --porcelain=v1 -z -uall`: "XY path\0", 이름이 바뀐 것은 뒤에 원래 경로가 한 토큰 더 붙는다.
// -> { dirty: Set(HEAD와 다른 모든 경로: 스테이징·수정·추적 안 함), untracked: [경로] }
export function parsePorcelainZ(out) {
  const dirty = new Set();
  const untracked = [];
  const t = String(out ?? "").split(NUL);
  for (let i = 0; i < t.length; i++) {
    const e = t[i];
    if (e.length < 4 || e[2] !== " ") continue;
    const xy = e.slice(0, 2);
    const path = e.slice(3);
    if (xy === "!!") continue;
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") i += 1;
    dirty.add(path);
    if (xy === "??") untracked.push(path);
  }
  return { dirty, untracked };
}

// untracked 파일의 본문 -> { add, binary }. null(읽기 실패·너무 큼)과 NUL이 있는 것은 바이너리로 본다.
export function untrackedStat(text) {
  if (text == null || text.includes(NUL)) return { add: 0, binary: true };
  if (text === "") return { add: 0, binary: false };
  const n = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  return { add: n, binary: false };
}

// 파일 목록 조립. nameStatus·numstat은 위 파서의 결과, dirty는 parsePorcelainZ().dirty,
// untracked는 [{ path, add, binary }]. 경로순. 반환 { files, totals: { files, add, del } }.
export function buildFiles({ nameStatus, numstat, dirty, untracked }) {
  const files = [];
  const seen = new Set();
  for (const e of nameStatus ?? []) {
    const n = numstat?.get(e.path) ?? { add: 0, del: 0, binary: false };
    files.push({ ...e, add: n.add, del: n.del, binary: n.binary, untracked: false, uncommitted: dirty?.has(e.path) === true });
    seen.add(e.path);
  }
  for (const u of untracked ?? []) {
    if (seen.has(u.path)) continue;
    files.push({ status: "A", path: u.path, add: u.add, del: 0, binary: u.binary, untracked: true, uncommitted: true });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const totals = { files: files.length, add: 0, del: 0 };
  for (const f of files) {
    totals.add += f.add;
    totals.del += f.del;
  }
  return { files, totals };
}

// 경로 -> { dir("a/b/" 또는 ""), name }.
export function splitPath(path) {
  const i = String(path).lastIndexOf("/");
  return i < 0 ? { dir: "", name: String(path) } : { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}

// ---------------------------------------------------------------------------
// unified diff

const TAB = "    ";

// 파일 하나의 `git diff` 출력 -> { binary, status(머리의 new file·deleted file·rename으로 A·D·R, 아니면 M), rows: [{ kind, old?, new?, text }] }.
// kind: "@"(hunk 머리줄) "+" "-" " "(맥락) "\\"(No newline 표시). 첫 @@ 앞의 머리(diff --git, index, ---, +++ …)는 버린다.
export function parseUnifiedDiff(text) {
  const rows = [];
  let binary = false;
  let status = "M";
  let started = false;
  let o = 0;
  let n = 0;
  const lines = String(text ?? "").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) {
      started = true;
      o = Number(h[1]);
      n = Number(h[2]);
      rows.push({ kind: "@", text: line });
      continue;
    }
    if (!started) {
      if (/^Binary files .* differ$/.test(line) || line === "GIT binary patch") binary = true;
      else if (line.startsWith("new file mode ")) status = "A";
      else if (line.startsWith("deleted file mode ")) status = "D";
      else if (line.startsWith("rename from ")) status = "R";
      continue;
    }
    const c = line[0];
    const body = line.slice(1).replace(/\t/g, TAB);
    if (c === "+") rows.push({ kind: "+", new: n++, text: body });
    else if (c === "-") rows.push({ kind: "-", old: o++, text: body });
    else if (c === " ") rows.push({ kind: " ", old: o++, new: n++, text: body });
    else if (c === "\\") rows.push({ kind: "\\", text: line });
  }
  return { binary, status, rows };
}

// 추적하지 않는 파일: 전체가 추가된 diff 행. maxLines를 넘으면 뒤를 잘라 안내 행을 붙인다.
export function untrackedRows(text, maxLines = 20000) {
  const st = untrackedStat(text);
  if (st.binary) return { binary: true, rows: [] };
  if (st.add === 0) return { binary: false, rows: [] };
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  const shown = lines.slice(0, maxLines);
  const rows = [{ kind: "@", text: `@@ -0,0 +1,${lines.length} @@` }];
  shown.forEach((l, i) => rows.push({ kind: "+", new: i + 1, text: l.replace(/\t/g, TAB) }));
  if (lines.length > shown.length) rows.push({ kind: "\\", text: `… 이후 ${lines.length - shown.length}줄은 표시하지 않습니다` });
  return { binary: false, rows };
}

// 전체 `git diff` 출력을 파일별로 나눈다. -> [{ path, text }]
export function splitDiffByFile(text) {
  const parts = String(text ?? "").split(/^(?=diff --git )/m).filter((p) => p.startsWith("diff --git "));
  return parts.map((p) => {
    const first = p.slice(0, p.indexOf("\n") === -1 ? p.length : p.indexOf("\n"));
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(first);
    return { path: m ? m[2] : first, text: p };
  });
}

// ---------------------------------------------------------------------------
// diff 예산

// 잠금 파일·생성물·바이너리 성격의 파일은 본문 대신 stat만 보낸다.
export function isGenerated(path) {
  return /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|Gemfile\.lock|poetry\.lock|Pipfile\.lock|Podfile\.lock|composer\.lock|go\.sum|bun\.lockb?)$/.test(path)
    || /\.lock$/.test(path)
    || /\.min\.(js|css)$/.test(path)
    || /\.(map|snap)$/.test(path)
    || /(^|\/)(dist|build|node_modules|vendor|__generated__|\.next)\//.test(path)
    || /\.(png|jpe?g|gif|ico|icns|pdf|woff2?|ttf|zip|gz)$/i.test(path);
}

// files: [{ path, text }]. 합계가 budget자 이하면 그대로, 넘으면 파일 크기에 비례해 배분(파일당 최소 min자)해 줄 단위로 자른다.
// 반환 { text, truncated: [{ path, kept, total }], statOnly: [경로] }.
export function budgetDiff(files, budget = DIFF_BUDGET, min = 200) {
  const statOnly = files.filter((f) => isGenerated(f.path)).map((f) => f.path);
  const body = files.filter((f) => !isGenerated(f.path));
  const total = body.reduce((s, f) => s + f.text.length, 0);
  const truncated = [];
  const out = body.map((f) => {
    if (total <= budget) return f.text;
    const share = Math.max(min, Math.floor((budget * f.text.length) / total));
    if (f.text.length <= share) return f.text;
    let cut = f.text.slice(0, share);
    const nl = cut.lastIndexOf("\n");
    if (nl > 0) cut = cut.slice(0, nl);
    truncated.push({ path: f.path, kept: cut.length, total: f.text.length });
    return `${cut}\n… (이 파일은 ${f.text.length}자 중 ${cut.length}자만 포함했습니다)\n`;
  });
  return { text: out.join(""), truncated, statOnly };
}

// ---------------------------------------------------------------------------
// 셸 스크립트

// git 읽기 명령의 공통 옵션(GIT_READ와 같다)을 셸 변수 G로 정의하는 줄.
const G_DEF = `G="git --no-optional-locks -c core.fsmonitor=false -c core.quotepath=off -c diff.autoRefreshIndex=false -c diff.noprefix=false -c diff.mnemonicPrefix=false -c color.ui=never"`;

// diffHash 파이프라인(셸 조각): 변수 G·mb가 정의되어 있어야 한다.
// 입력 = merge-base + `git diff <merge-base>`(커밋하지 않은 변경 포함) + 추적하지 않는 파일의 경로·크기·수정 시각(초).
const HASH_PIPE = `{
  printf '%s\\n' "$mb"
  $G diff --no-ext-diff --no-textconv --no-color -M "$mb"
  $G ls-files -o --exclude-standard -z | xargs -0 stat -f '%N %z %m' 2>/dev/null
} | shasum -a 256 | cut -d' ' -f1`;

// sh -c HASH_SCRIPT pr-preview <merge-base> (cwd = root): diffHash(sha256 16진수). DATA_SCRIPT도 같은 파이프라인을 쓴다.
export const HASH_SCRIPT = `mb=$1\n${G_DEF}\n${HASH_PIPE}`;

// 구역 구분: 줄 머리의 \x01@이름 다음 줄들이 그 구역의 내용. -z 출력의 NUL은 셸에서 \x1e(RS)로 바꿔 보내고 parseSections가 되돌린다.
export const SECTION_MARK = "\x01@";

// sh -c META_SCRIPT pr-preview <폴더>: 저장소 루트·origin/HEAD·ref 목록·현재 브랜치. 저장소가 아니면 root 구역이 빈다.
// git은 두 번(rev-parse, for-each-ref)만 부른다. for-each-ref의 %(HEAD)가 현재 브랜치(`*`), %(symref)가 origin/HEAD의 대상이다.
// 분리된 HEAD일 때만 짧은 해시를 한 번 더 읽는다. 폴더가 없으면 종료코드 3.
export const META_SCRIPT = `cd "$1" 2>/dev/null || exit 3
${G_DEF}
printf '\\001@root\\n%s\\n' "$($G rev-parse --show-toplevel 2>/dev/null)"
out=$($G for-each-ref --format='%(HEAD)|%(refname)|%(symref)' refs/remotes/origin refs/heads 2>/dev/null)
printf '\\001@symref\\n%s\\n' "$(printf '%s\\n' "$out" | awk -F'|' '$2 == "refs/remotes/origin/HEAD" { print $3 }')"
br=$(printf '%s\\n' "$out" | awk -F'|' '$1 == "*" { sub(/^refs\\/heads\\//, "", $2); print $2 }')
printf '\\001@branch\\n%s\\n' "$br"
if [ -z "$br" ]; then printf '\\001@short\\n%s\\n' "$($G rev-parse --short HEAD 2>/dev/null)"; fi
printf '\\001@refs\\n%s\\n' "$(printf '%s\\n' "$out" | awk -F'|' '{ print $2 }')"
exit 0`;

// sh -c DATA_SCRIPT pr-preview <root> <기준 ref>: merge-base와, 그것을 기준으로 한 numstat·name-status·status·커밋 수·시각·diffHash.
// 독립된 git 호출은 백그라운드로 동시에 돌린다. merge-base가 없으면 nomb 구역만 낸다.
export const DATA_SCRIPT = `cd "$1" 2>/dev/null || exit 3
${G_DEF}
base=$2
mb=$($G merge-base "$base" HEAD 2>/dev/null)
if [ -z "$mb" ]; then printf '\\001@nomb\\n'; exit 0; fi
t=$(mktemp -d) || exit 3
trap 'rm -rf "$t"' EXIT
$G diff --no-ext-diff --no-textconv --no-color -M --numstat -z "$mb" 2>/dev/null | tr '\\000' '\\036' > "$t/numstat" &
$G diff --no-ext-diff --no-textconv --no-color -M --name-status -z "$mb" 2>/dev/null | tr '\\000' '\\036' > "$t/namestatus" &
$G status --porcelain=v1 -z -uall 2>/dev/null | tr '\\000' '\\036' > "$t/porcelain" &
$G rev-list --count "$mb..HEAD" > "$t/count" 2>/dev/null &
$G log -1 --format=%ct "$mb" > "$t/mbtime" 2>/dev/null &
( ${HASH_PIPE} ) > "$t/hash" 2>/dev/null &
wait
printf '\\001@mb\\n%s\\n' "$mb"
for n in count mbtime hash; do printf '\\001@%s\\n' "$n"; cat "$t/$n"; done
for n in numstat namestatus porcelain; do printf '\\001@%s\\n' "$n"; cat "$t/$n"; printf '\\n'; done
exit 0`;

// META/DATA 스크립트 출력 -> Map(이름 -> 내용). 끝의 개행 하나는 뗀다. -z 구역의 \x1e는 NUL로 되돌린다.
export function parseSections(out) {
  const map = new Map();
  for (const part of String(out ?? "").split("\x01@").slice(1)) {
    const i = part.indexOf("\n");
    const name = i < 0 ? part : part.slice(0, i);
    let body = i < 0 ? "" : part.slice(i + 1);
    if (body.endsWith("\n")) body = body.slice(0, -1);
    map.set(name, body.replace(/\x1e/g, "\0"));
  }
  return map;
}

// sh -c CACHE_READ_SCRIPT pr-preview <상태 폴더> <root>: <폴더>/<root 경로의 sha256 앞 16자>.json 내용. 없으면 빈 출력.
export const CACHE_READ_SCRIPT = String.raw`d=$1
h=$(printf '%s' "$2" | shasum -a 256 | cut -c1-16)
f=$d/$h.json
[ -f "$f" ] || exit 0
head -c 200000 "$f"
exit 0`;

// sh -c CACHE_WRITE_SCRIPT pr-preview <상태 폴더> <root> <JSON 한 줄>: 폴더를 만들고 .tmp 에 쓴 뒤 mv.
export const CACHE_WRITE_SCRIPT = String.raw`d=$1
h=$(printf '%s' "$2" | shasum -a 256 | cut -c1-16)
mkdir -p "$d" || exit 1
printf '%s\n' "$3" > "$d/$h.json.tmp" && mv "$d/$h.json.tmp" "$d/$h.json"`;

// sh -c DRAFT_SCRIPT pr-preview <입력> <시스템 프롬프트> <스키마> <사용자 프롬프트>
// claude가 PATH에 없으면 종료코드 127. 입력은 표준 입력으로 넘긴다.
// --safe-mode --strict-mcp-config --system-prompt 를 빼면 캐시 생성 토큰이 약 60배가 되므로 반드시 넣는다(context-board와 같은 조합).
// stderr(플러그인 경고 등)는 버리고 stdout(JSON 한 덩어리)만 낸다.
export const DRAFT_SCRIPT = String.raw`PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"
export PATH
command -v claude >/dev/null 2>&1 || exit 127
printf '%s' "$1" | claude -p "$4" --model sonnet --no-session-persistence --safe-mode --strict-mcp-config --system-prompt "$2" --tools "" --output-format json --json-schema "$3" 2>/dev/null`;

// ---------------------------------------------------------------------------
// 본문 초안

export const DRAFT_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    background: { type: "string" },
    what: { type: "string" },
    how: { type: "string" },
    verify: { type: "string" },
  },
  required: ["background", "what", "how", "verify"],
  additionalProperties: false,
});

export const DRAFT_SYSTEM_PROMPT = [
  "당신은 코드 변경의 Pull Request 본문 초안을 쓰는 도구입니다.",
  "도구를 쓰지 말고, 표준 입력으로 받은 자료(브랜치, 커밋, 변경 통계, diff, 작업 세션 발췌)만 보고 답하세요.",
  "리뷰어가 읽는 PR 본문의 어조로, 한국어로, 간결하게 쓰세요. 각 항목은 Markdown이며 목록을 써도 됩니다.",
  "background: 이 변경이 필요했던 배경과 문제. 세션 발췌와 커밋 메시지에서 근거를 찾으세요.",
  "what: 무엇을 바꿨는지(동작·기능 관점).",
  "how: 어떻게 바꿨는지(주요 파일·구조·접근 방식).",
  "verify: 리뷰어가 확인할 것(테스트, 직접 확인 방법). 자료에서 알 수 없으면 빈 문자열.",
  "사실만 쓰세요. diff, 커밋, 세션에 근거가 없는 내용은 쓰지 말고, 모르면 그 항목을 빈 문자열로 두세요.",
  "자료에 '일부만 포함' 표시가 있으면 보이지 않는 부분을 추측하지 마세요.",
  "범위를 나타낼 때 물결표를 쓰지 말고 하이픈(-)을 쓰세요. 예: 5-10개.",
].join("\n");

export const DRAFT_USER_PROMPT = "표준 입력의 자료로 PR 본문 초안을 쓰세요.";

// 프롬프트 입력 조립. 길이 예산(diff, 세션)은 호출하는 쪽에서 이미 맞춘다.
//   { branch, base, commits(문자열), stat(문자열), diff: budgetDiff 결과, sessions: [{ tool, title, digest }] }
export function buildPromptInput({ branch, base, commits, stat, diff, sessions }) {
  const parts = [`# 브랜치\n${branch} (기준: ${base})`];
  parts.push(`# 커밋\n${String(commits ?? "").trim() || "(커밋 없음: 커밋하지 않은 변경만 있음)"}`);
  parts.push(`# 변경 통계\n${String(stat ?? "").trim() || "(없음)"}`);
  if (diff?.statOnly?.length) parts.push(`# 통계만 보낸 파일(잠금 파일·생성물)\n${diff.statOnly.join("\n")}`);
  const notes = (diff?.truncated ?? []).map((t) => `${t.path}: ${t.total}자 중 ${t.kept}자만 포함`);
  parts.push(`# diff${notes.length ? `\n(일부만 포함한 파일)\n${notes.join("\n")}\n` : ""}\n${diff?.text?.trim() || "(본문 없음)"}`);
  const s = (sessions ?? []).filter((x) => x.digest);
  if (s.length) {
    parts.push("# 작업 세션 발췌(최근 순, [user]는 사용자, [assistant]는 에이전트)\n" + s.map((x, i) => `## 세션 ${i + 1} (${x.tool}${x.title ? `: ${x.title}` : ""})\n${x.digest}`).join("\n\n"));
  }
  return parts.join("\n\n");
}

// claude -p --output-format json 의 stdout -> { background, what, how, verify } 또는 null.
export function parseDraft(stdout) {
  let o;
  try {
    o = JSON.parse(String(stdout ?? "").trim());
  } catch (_e) {
    return null;
  }
  if (!o || typeof o !== "object" || o.is_error === true) return null;
  return normalizeDraft(o.structured_output);
}

export function normalizeDraft(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  const clean = (v) => (typeof v === "string" ? v.trim().slice(0, 6000) : "");
  const d = { background: clean(s.background), what: clean(s.what), how: clean(s.how), verify: clean(s.verify) };
  return d.background || d.what || d.how ? d : null;
}

// 생성 실패의 이유 문장. code: 종료코드, stdout: 표준 출력, err: exec가 거부한 이유(타임아웃 등).
export function draftError({ code, stdout, err }) {
  if (err) return /timed? ?out|timeout/i.test(String(err)) ? "시간이 초과되었습니다(120초)." : `실행하지 못했습니다: ${String(err).slice(0, 200)}`;
  if (code === 127) return "claude 명령을 찾을 수 없습니다. Claude Code를 설치하고 로그인해 주세요.";
  if (code !== 0) {
    let msg = "";
    try {
      const o = JSON.parse(String(stdout ?? "").trim());
      msg = typeof o?.result === "string" ? o.result.slice(0, 200) : "";
    } catch (_e) { /* 출력이 JSON이 아니면 종료코드만 알린다 */ }
    return `claude가 오류로 끝났습니다(종료코드 ${code}).${msg ? ` ${msg}` : ""}`;
  }
  return "응답을 해석하지 못했습니다.";
}

// 화면에 그릴 본문: 고정 섹션 네 개. 비어 있는 섹션은 "없음".
export const SECTIONS = [
  ["background", "배경"],
  ["what", "무엇을 바꿨나"],
  ["how", "어떻게 바꿨나"],
  ["verify", "확인할 것"],
];

export function assembleBody(draft) {
  return SECTIONS.map(([key, title]) => `## ${title}\n\n${draft?.[key]?.trim() || "_없음_"}`).join("\n\n");
}

// ---------------------------------------------------------------------------
// 캐시

export function makeCache({ diffHash, draft, base, head, now }) {
  return { diffHash, draft, createdAt: now, base, head };
}

// 캐시 파일 내용 -> 검증된 객체 또는 null.
export function parseCache(text) {
  let o;
  try {
    o = JSON.parse(String(text ?? "").trim());
  } catch (_e) {
    return null;
  }
  if (!o || typeof o !== "object" || typeof o.diffHash !== "string" || !o.diffHash) return null;
  const draft = normalizeDraft(o.draft);
  if (!draft) return null;
  return {
    diffHash: o.diffHash,
    draft,
    createdAt: typeof o.createdAt === "number" ? o.createdAt : 0,
    base: typeof o.base === "string" ? o.base : "",
    head: typeof o.head === "string" ? o.head : "",
  };
}

// shared의 진행 중 표시 -> 이 root에서 지금 생성 중인가.
export function isGenerating(gen, root, now, ttl = GEN_TTL_MS) {
  const at = gen && typeof gen === "object" ? gen[root] : null;
  return typeof at === "number" && now - at < ttl;
}

// ---------------------------------------------------------------------------
// 표시용

// 가장 긴 줄 길이로 가로 스크롤 폭(px)을 추정한다. charPx: 글자 한 칸 폭.
export function contentWidth(rows, charPx = 7.3, gutter = 44, pad = 40) {
  let max = 0;
  for (const r of rows) if (r.text.length > max) max = r.text.length;
  return Math.ceil(max * charPx + gutter * 2 + pad);
}

// 커밋하지 않은 변경 여부를 한 줄 문장으로.
export function fmtAgo(ms) {
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m < 1) return "방금";
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}시간 전` : `${Math.floor(h / 24)}일 전`;
}

// 상태 문자 -> 사람이 읽는 말.
export const STATUS_LABEL = { A: "추가", M: "수정", D: "삭제", R: "이름 변경" };

// 레이아웃에서 블록이 지금 보이는가(숨겨진 패널, stack의 비활성 탭이면 false). context-board/logic.js의 isBlockShown과 같다.
export function isBlockShown(node, blockId) {
  if (!node || typeof node !== "object" || node.hidden === true) return false;
  if (node.id === blockId) return true;
  const children = Array.isArray(node.children) ? node.children : [];
  if (node.type === "stack") {
    const shown = children.find((c) => c?.id === node.active) ?? children[0];
    return isBlockShown(shown, blockId);
  }
  return children.some((c) => isBlockShown(c, blockId));
}

// 창이 보이는가. 숨긴 개발 창은 window().visible이 false라서, 검증용으로 shared("pr-preview.force-visible")가 true이면 보이는 것으로 본다.
export const FORCE_VISIBLE_KEY = "pr-preview.force-visible";
