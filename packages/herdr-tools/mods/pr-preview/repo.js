// git·세션·claude를 실제로 부르는 부분(herdr의 exec·readTextFile 사용). 순수 로직은 logic.js, 세션 발췌는 sessions.js.
import { exec, home, readTextFile } from "herdr";
import {
  GIT_READ, DIFF_FLAGS, STATE_REL, DIFF_BUDGET, SESSION_BUDGET, CLAUDE_TIMEOUT_MS, MAX_UNTRACKED, MAX_UNTRACKED_BYTES,
  META_SCRIPT, DATA_SCRIPT, LOAD_TIMEOUT_MS, parseSections, CACHE_READ_SCRIPT, CACHE_WRITE_SCRIPT, DRAFT_SCRIPT, DRAFT_SCHEMA, DRAFT_SYSTEM_PROMPT, DRAFT_USER_PROMPT,
  pickBase, parseNumstatZ, parseNameStatusZ, parsePorcelainZ, untrackedStat, untrackedRows, buildFiles,
  parseUnifiedDiff, splitDiffByFile, budgetDiff, buildPromptInput, parseDraft, draftError, parseCache, makeCache,
} from "./logic.js";
import { LIST_SCRIPT, CLAUDE_TURNS_SCRIPT, CODEX_TURNS_SCRIPT, AGY_TURNS_SCRIPT, parseTurns, buildDigest, fileUri, parseCandidates, pickCandidates, sessionShare } from "./sessions.js";

const SH = "/bin/sh";
const ARG0 = "pr-preview";
const TURN_SCRIPTS = { claude: CLAUDE_TURNS_SCRIPT, codex: CODEX_TURNS_SCRIPT, agy: AGY_TURNS_SCRIPT };

export const stateDir = () => `${home()}/${STATE_REL}`;

const git = (root, args, timeout = 20000) => exec("git", [...GIT_READ, ...args], { cwd: root, timeout });

async function readUntracked(root, path) {
  try {
    return await readTextFile(`${root}/${path}`);
  } catch (_e) {
    return null;
  }
}

// 추적하지 않는 파일들의 { path, add, binary }. 개수·크기 상한을 넘는 것은 바이너리처럼 센다.
async function statUntracked(root, paths) {
  const list = paths.slice(0, MAX_UNTRACKED);
  const out = [];
  for (let i = 0; i < list.length; i += 16) {
    const batch = await Promise.all(list.slice(i, i + 16).map(async (path) => {
      const text = await readUntracked(root, path);
      return { path, ...untrackedStat(text != null && text.length > MAX_UNTRACKED_BYTES ? null : text) };
    }));
    out.push(...batch);
  }
  return out;
}

// 저장소 상태 전체. 셸 호출 2번(META: 루트·브랜치·ref, DATA: merge-base 이후의 모든 git 읽기)으로 끝낸다.
// status: "nogit" | "nobase" | "empty" | "ok". 폴더가 없으면 nogit. git이 오래 걸려 시간이 초과되면 reject한다(호출한 쪽이 오류로 보여 준다).
export async function loadRepo(cwd) {
  if (!cwd) return { status: "nogit" };
  const mr = await exec(SH, ["-c", META_SCRIPT, ARG0, cwd], { timeout: LOAD_TIMEOUT_MS });
  if (mr.code === 3) return { status: "nogit" }; // 폴더가 없다
  const meta = parseSections(mr.stdout);
  const root = (meta.get("root") ?? "").trim();
  if (!root) return { status: "nogit" };
  const base = pickBase(meta.get("symref"), (meta.get("refs") ?? "").split("\n").map((x) => x.trim()).filter(Boolean));
  let branch = (meta.get("branch") ?? "").trim();
  if (!branch) {
    const short = (meta.get("short") ?? "").trim();
    branch = short ? `(분리된 HEAD ${short})` : "(커밋 없음)";
  }
  if (!base) return { status: "nobase", root, branch, reason: "기준 브랜치(origin/HEAD, origin/main, origin/master, main, master)를 찾지 못했습니다." };
  const data = parseSections((await exec(SH, ["-c", DATA_SCRIPT, ARG0, root, base.ref], { timeout: LOAD_TIMEOUT_MS })).stdout);
  if (data.has("nomb") || !(data.get("mb") ?? "").trim()) {
    return { status: "nobase", root, branch, base: base.name, reason: `${base.name}와 공통 조상을 찾지 못했습니다.` };
  }
  const por = parsePorcelainZ(data.get("porcelain"));
  const untracked = await statUntracked(root, por.untracked);
  const { files, totals } = buildFiles({
    nameStatus: parseNameStatusZ(data.get("namestatus")),
    numstat: parseNumstatZ(data.get("numstat")),
    dirty: por.dirty,
    untracked,
  });
  return {
    status: files.length === 0 ? "empty" : "ok",
    root,
    branch,
    base: base.name,
    baseRef: base.ref,
    mb: data.get("mb").trim(),
    mbTime: Number.parseInt(data.get("mbtime"), 10) || 0,
    commits: Number.parseInt(data.get("count"), 10) || 0,
    files,
    totals,
    hash: (data.get("hash") ?? "").trim(),
    dirtyCount: files.filter((f) => f.uncommitted).length,
  };
}

// diff 탭용: 파일 하나의 헤더 정보와 diff 행. { rows, binary, status, add, del, uncommitted, untracked, error? }
export async function loadFileDiff({ root, base, path, oldPath }) {
  try {
    const paths = oldPath && oldPath !== path ? [oldPath, path] : [path];
    // 상태 확인과 diff는 서로 기다리지 않고 동시에 돌린다(git 호출 하나가 약 0.1초라 순서대로 하면 두 배가 걸린다).
    const [por, d] = await Promise.all([
      git(root, ["status", "--porcelain=v1", "-z", "-uall", "--", path]),
      git(root, ["diff", ...DIFF_FLAGS, "-U3", base, "--", ...paths], 30000),
    ]);
    const p = parsePorcelainZ(por.stdout);
    if (p.untracked.includes(path)) {
      const text = await readUntracked(root, path);
      const r = untrackedRows(text != null && text.length > MAX_UNTRACKED_BYTES ? null : text);
      return { ...r, status: "A", add: r.rows.filter((x) => x.kind === "+").length, del: 0, uncommitted: true, untracked: true };
    }
    if (d.code !== 0) throw new Error(d.stderr.trim() || `git diff 종료코드 ${d.code}`);
    const parsed = parseUnifiedDiff(d.stdout);
    return {
      ...parsed,
      add: parsed.rows.filter((x) => x.kind === "+").length,
      del: parsed.rows.filter((x) => x.kind === "-").length,
      uncommitted: p.dirty.has(path),
      untracked: false,
    };
  } catch (e) {
    return { rows: [], binary: false, status: "M", add: 0, del: 0, uncommitted: false, untracked: false, error: String(e?.message ?? e) };
  }
}

// ---------------------------------------------------------------------------
// 초안 캐시

export async function readCache(root) {
  try {
    const r = await exec(SH, ["-c", CACHE_READ_SCRIPT, ARG0, stateDir(), root], { timeout: 8000 });
    return r.stdout.trim() ? parseCache(r.stdout) : null;
  } catch (_e) {
    return null;
  }
}

export async function writeCache(root, cache) {
  try {
    await exec(SH, ["-c", CACHE_WRITE_SCRIPT, ARG0, stateDir(), root, JSON.stringify(cache)], { timeout: 8000 });
  } catch (e) {
    console.log(`pr-preview: 캐시 저장 실패 ${e}`);
  }
}

// ---------------------------------------------------------------------------
// 초안 생성

async function sessionExcerpts(repo) {
  try {
    const r = await exec(SH, ["-c", LIST_SCRIPT, ARG0, home(), repo.root, String(repo.mbTime), String(Math.floor(Date.now() / 1000)), fileUri(repo.root)], { timeout: 20000 });
    const picked = pickCandidates(parseCandidates(r.stdout), repo.mbTime * 1000, 3);
    const share = sessionShare(SESSION_BUDGET, picked.length);
    const out = [];
    for (const c of picked) {
      try {
        const t = await exec(SH, ["-c", TURN_SCRIPTS[c.tool], ARG0, home(), c.id], { timeout: 30000 });
        const turns = parseTurns(t.stdout);
        if (!turns || turns.turns.length === 0) continue;
        out.push({ tool: c.tool, title: turns.title, digest: buildDigest(turns.turns, { max: share }) });
      } catch (_e) { /* 이 세션은 건너뛴다 */ }
    }
    return out;
  } catch (_e) {
    return [];
  }
}

async function diffForPrompt(repo) {
  const d = await git(repo.root, ["diff", ...DIFF_FLAGS, "-U3", repo.mb], 60000);
  const files = splitDiffByFile(d.stdout);
  for (const f of repo.files.filter((x) => x.untracked && !x.binary)) {
    const text = await readUntracked(repo.root, f.path);
    const r = untrackedRows(text != null && text.length > MAX_UNTRACKED_BYTES ? null : text, 400);
    if (r.rows.length === 0) continue;
    const body = r.rows.map((x) => (x.kind === "@" ? x.text : x.kind === "+" ? `+${x.text}` : x.text)).join("\n");
    files.push({ path: f.path, text: `diff --git a/${f.path} b/${f.path}\nnew file (추적하지 않음)\n${body}\n` });
  }
  return budgetDiff(files, DIFF_BUDGET);
}

// 프롬프트 입력 전체를 모은다.
export async function collectPromptInput(repo) {
  const [log, stat, diff, sessions] = await Promise.all([
    git(repo.root, ["log", "--no-color", "--format=%h %s%n%b%n---", `${repo.mb}..HEAD`]),
    git(repo.root, ["diff", ...DIFF_FLAGS, "--stat=100", repo.mb]),
    diffForPrompt(repo),
    sessionExcerpts(repo),
  ]);
  const untrackedLines = repo.files.filter((f) => f.untracked).map((f) => ` ${f.path} | 추적하지 않는 새 파일${f.binary ? "(바이너리)" : ` (+${f.add})`}`);
  return buildPromptInput({
    branch: repo.branch,
    base: repo.base,
    commits: log.stdout.slice(0, 8000),
    stat: [stat.stdout.trim().slice(0, 6000), ...untrackedLines].filter(Boolean).join("\n"),
    diff,
    sessions,
  });
}

// claude를 불러 초안을 만든다. { draft } 또는 { error }.
export async function generateDraft(repo) {
  let input;
  try {
    input = await collectPromptInput(repo);
  } catch (e) {
    return { error: `자료를 모으지 못했습니다: ${String(e?.message ?? e).slice(0, 200)}` };
  }
  let r;
  try {
    r = await exec(SH, ["-c", DRAFT_SCRIPT, ARG0, input, DRAFT_SYSTEM_PROMPT, DRAFT_SCHEMA, DRAFT_USER_PROMPT], { timeout: CLAUDE_TIMEOUT_MS });
  } catch (e) {
    return { error: draftError({ err: e?.message ?? e }) };
  }
  if (r.code !== 0) return { error: draftError({ code: r.code, stdout: r.stdout }) };
  const draft = parseDraft(r.stdout);
  if (!draft) return { error: draftError({ code: 0, stdout: r.stdout }) };
  await writeCache(repo.root, makeCache({ diffHash: repo.hash, draft, base: repo.base, head: repo.branch, now: Date.now() }));
  return { draft };
}
