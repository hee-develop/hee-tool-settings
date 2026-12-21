import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  GEN_KEY, diffKey, HASH_SCRIPT, META_SCRIPT, DATA_SCRIPT, parseSections, LOAD_TIMEOUT_MS, CACHE_READ_SCRIPT, CACHE_WRITE_SCRIPT, DRAFT_SCRIPT, DRAFT_SYSTEM_PROMPT, DRAFT_SCHEMA, GIT_READ, DIFF_FLAGS,
  pickBase, parseNumstatZ, parseNameStatusZ, parsePorcelainZ, untrackedStat, buildFiles, splitPath,
  parseUnifiedDiff, untrackedRows, splitDiffByFile, isGenerated, budgetDiff, buildPromptInput, parseDraft, draftError,
  assembleBody, makeCache, parseCache, isGenerating, contentWidth, fmtAgo, isBlockShown,
} from "../mods/pr-preview/logic.js";
import { LIST_SCRIPT, fileUri, parseCandidates, pickCandidates, sessionShare } from "../mods/pr-preview/sessions.js";

const JQ = "/usr/bin/jq";
const HAS_JQ = fs.existsSync(JQ);
const sh = (script, ...args) => execFileSync("/bin/sh", ["-c", script, "pr-preview", ...args], { encoding: "utf8", maxBuffer: 16 << 20 });
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// 가짜 저장소: main에 커밋 1개, feat 브랜치에 커밋 1개.
function makeRepo() {
  const root = fs.realpathSync(tmp("pr-preview-repo-"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.invalid");
  git(root, "config", "user.name", "Test");
  fs.writeFileSync(path.join(root, "a.txt"), "one\ntwo\nthree\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "init");
  git(root, "switch", "-q", "-c", "feat");
  fs.writeFileSync(path.join(root, "a.txt"), "one\nTWO\nthree\nfour\n");
  git(root, "commit", "-q", "-am", "edit a");
  return root;
}

// ---------------------------------------------------------------------------

test("pickBase: origin/HEAD > origin/main > origin/master > main > master", () => {
  const all = ["refs/remotes/origin/develop", "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"];
  assert.deepEqual(pickBase("refs/remotes/origin/develop\n", all), { ref: "refs/remotes/origin/develop", name: "origin/develop" });
  assert.equal(pickBase("", all).name, "origin/main");
  assert.equal(pickBase("", all.filter((r) => r !== "refs/remotes/origin/main")).name, "origin/master");
  assert.equal(pickBase("", ["refs/heads/master", "refs/heads/main"]).name, "main");
  assert.equal(pickBase("", ["refs/heads/master"]).name, "master");
  // origin/HEAD가 가리키는 ref가 없으면 다음 후보로.
  assert.equal(pickBase("refs/remotes/origin/gone", ["refs/heads/main"]).name, "main");
  assert.equal(pickBase("", ["refs/heads/feat"]), null);
  assert.equal(pickBase("", []), null);
});

test("parseNumstatZ: 일반·이름 변경·바이너리", () => {
  const out = "3\t1\tsrc/a.js\0-\t-\timg.png\0" + "0\t0\t\0old name.txt\0new name.txt\0" + "5\t2\tz.txt\0";
  const m = parseNumstatZ(out);
  assert.deepEqual(m.get("src/a.js"), { add: 3, del: 1, binary: false });
  assert.deepEqual(m.get("img.png"), { add: 0, del: 0, binary: true });
  assert.deepEqual(m.get("new name.txt"), { add: 0, del: 0, binary: false });
  assert.deepEqual(m.get("z.txt"), { add: 5, del: 2, binary: false });
  assert.equal(m.size, 4);
  assert.equal(parseNumstatZ("").size, 0);
});

test("parseNameStatusZ: A·M·D·R·C·T", () => {
  const out = "A\0new.txt\0M\0m.txt\0D\0gone.txt\0R100\0old.txt\0renamed.txt\0C75\0src.txt\0copy.txt\0T\0typed\0";
  assert.deepEqual(parseNameStatusZ(out), [
    { status: "A", path: "new.txt" },
    { status: "M", path: "m.txt" },
    { status: "D", path: "gone.txt" },
    { status: "R", path: "renamed.txt", oldPath: "old.txt" },
    { status: "A", path: "copy.txt" },
    { status: "M", path: "typed" },
  ]);
});

test("parsePorcelainZ: 수정·추적 안 함·이름 변경(원래 경로 토큰)·무시", () => {
  const out = " M a.txt\0A  b.txt\0?? c d.txt\0R  new.txt\0old.txt\0!! ign.log\0MM both.txt\0";
  const p = parsePorcelainZ(out);
  assert.deepEqual([...p.dirty].sort(), ["a.txt", "b.txt", "both.txt", "c d.txt", "new.txt"]);
  assert.deepEqual(p.untracked, ["c d.txt"]);
});

test("untrackedStat", () => {
  assert.deepEqual(untrackedStat("a\nb\n"), { add: 2, binary: false });
  assert.deepEqual(untrackedStat("a\nb"), { add: 2, binary: false });
  assert.deepEqual(untrackedStat(""), { add: 0, binary: false });
  assert.deepEqual(untrackedStat(null), { add: 0, binary: true });
  assert.deepEqual(untrackedStat("a\0b"), { add: 0, binary: true });
});

test("buildFiles: 병합·경로순·합계·커밋 안 한 표시", () => {
  const { files, totals } = buildFiles({
    nameStatus: [{ status: "M", path: "src/b.js" }, { status: "A", path: "a.js" }, { status: "R", path: "n.js", oldPath: "o.js" }],
    numstat: new Map([["src/b.js", { add: 2, del: 1, binary: false }], ["a.js", { add: 10, del: 0, binary: false }]]),
    dirty: new Set(["src/b.js", "u.txt"]),
    untracked: [{ path: "u.txt", add: 4, binary: false }, { path: "a.js", add: 1, binary: false }],
  });
  assert.deepEqual(files.map((f) => f.path), ["a.js", "n.js", "src/b.js", "u.txt"]);
  assert.equal(files.find((f) => f.path === "src/b.js").uncommitted, true);
  assert.equal(files.find((f) => f.path === "a.js").uncommitted, false);
  assert.equal(files.find((f) => f.path === "u.txt").untracked, true);
  assert.deepEqual(totals, { files: 4, add: 16, del: 1 });
  assert.deepEqual(buildFiles({}).totals, { files: 0, add: 0, del: 0 });
});

test("splitPath", () => {
  assert.deepEqual(splitPath("a/b/c.js"), { dir: "a/b/", name: "c.js" });
  assert.deepEqual(splitPath("c.js"), { dir: "", name: "c.js" });
});

const SAMPLE = [
  "diff --git a/f.js b/f.js",
  "index 111..222 100644",
  "--- a/f.js",
  "+++ b/f.js",
  "@@ -1,3 +1,4 @@ function x() {",
  " keep",
  "-old\tline",
  "+new",
  "+added",
  " tail",
  "\\ No newline at end of file",
  "@@ -20 +21,2 @@",
  "-z",
  "+y",
  "+w",
  "",
].join("\n");

test("parseUnifiedDiff: 줄 번호·종류·hunk 머리줄", () => {
  const { binary, rows } = parseUnifiedDiff(SAMPLE);
  assert.equal(binary, false);
  assert.equal(rows.map((r) => r.kind).join(""), "@ -++ \\@-++");
  assert.deepEqual(rows[1], { kind: " ", old: 1, new: 1, text: "keep" });
  assert.deepEqual(rows[2], { kind: "-", old: 2, text: "old    line" });
  assert.deepEqual(rows[3], { kind: "+", new: 2, text: "new" });
  assert.deepEqual(rows[4], { kind: "+", new: 3, text: "added" });
  assert.deepEqual(rows[5], { kind: " ", old: 3, new: 4, text: "tail" });
  assert.equal(rows[6].kind, "\\");
  assert.deepEqual(rows[8], { kind: "-", old: 20, text: "z" });
  assert.deepEqual(rows[9], { kind: "+", new: 21, text: "y" });
  assert.deepEqual(rows[10], { kind: "+", new: 22, text: "w" });
});

test("parseUnifiedDiff: 바이너리·빈 diff", () => {
  assert.equal(parseUnifiedDiff("diff --git a/x.png b/x.png\nindex 1..2\nBinary files a/x.png and b/x.png differ\n").binary, true);
  assert.deepEqual(parseUnifiedDiff(""), { binary: false, status: "M", rows: [] });
  assert.equal(parseUnifiedDiff("diff --git a/n b/n\nnew file mode 100644\nindex 0000000..1\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+x\n").status, "A");
  assert.equal(parseUnifiedDiff("diff --git a/n b/n\ndeleted file mode 100644\n--- a/n\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n").status, "D");
  assert.equal(parseUnifiedDiff("diff --git a/o b/n\nsimilarity index 90%\nrename from o\nrename to n\n@@ -1 +1 @@\n-a\n+b\n").status, "R");
});

test("untrackedRows: 전체 추가·바이너리·빈 파일·상한", () => {
  const r = untrackedRows("a\n\tb\n");
  assert.deepEqual(r.rows.map((x) => x.kind), ["@", "+", "+"]);
  assert.equal(r.rows[0].text, "@@ -0,0 +1,2 @@");
  assert.deepEqual(r.rows[2], { kind: "+", new: 2, text: "    b" });
  assert.equal(untrackedRows(null).binary, true);
  assert.equal(untrackedRows("a\0").binary, true);
  assert.deepEqual(untrackedRows(""), { binary: false, rows: [] });
  const big = untrackedRows("x\n".repeat(10), 3);
  assert.equal(big.rows.length, 1 + 3 + 1);
  assert.match(big.rows.at(-1).text, /이후 7줄/);
});

test("splitDiffByFile: 파일별 분리와 경로", () => {
  const text = "diff --git a/a b.txt b/a b.txt\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/old.js b/new.js\nsimilarity index 90%\n@@ -1 +1 @@\n-p\n+q\n";
  const parts = splitDiffByFile(text);
  assert.deepEqual(parts.map((p) => p.path), ["a b.txt", "new.js"]);
  assert.ok(parts[0].text.endsWith("+y\n"));
  assert.deepEqual(splitDiffByFile(""), []);
});

test("isGenerated: 잠금 파일·생성물", () => {
  for (const p of ["package-lock.json", "web/yarn.lock", "pnpm-lock.yaml", "x/Cargo.lock", "dist/a.js", "a.min.js", "a.js.map", "logo.png", "go.sum", "t.snap"]) assert.equal(isGenerated(p), true, p);
  for (const p of ["src/a.js", "README.md", "lock.js", "distance/a.js", "package.json"]) assert.equal(isGenerated(p), false, p);
});

test("budgetDiff: 예산 안이면 그대로, 넘으면 비례 배분하고 표시, 잠금 파일은 stat만", () => {
  const f = (path, n) => ({ path, text: `diff --git a/${path} b/${path}\n` + "+x\n".repeat(n) });
  const small = budgetDiff([f("a.js", 3), f("package-lock.json", 5000)], 1000);
  assert.deepEqual(small.statOnly, ["package-lock.json"]);
  assert.deepEqual(small.truncated, []);
  assert.ok(!small.text.includes("package-lock"));
  assert.ok(small.text.includes("diff --git a/a.js"));

  const files = [f("big.js", 4000), f("mid.js", 1000), f("tiny.js", 2)];
  const r = budgetDiff(files, 3000);
  const by = Object.fromEntries(r.truncated.map((t) => [t.path, t]));
  assert.ok(by["big.js"] && by["mid.js"]);
  assert.ok(!by["tiny.js"]);
  assert.ok(by["big.js"].kept > by["mid.js"].kept * 3, "큰 파일이 더 많이 남는다");
  assert.ok(r.text.includes("자만 포함했습니다"));
  assert.ok(r.text.includes("diff --git a/tiny.js"));
  assert.ok(r.text.length < 3000 + 400, `길이 ${r.text.length}`);
  // 줄 단위로 자른다.
  for (const line of r.text.split("\n")) assert.ok(line === "" || line.startsWith("+x") || line.startsWith("diff --git") || line.startsWith("…"), line);
});

test("buildPromptInput: 섹션·생략 표시·세션", () => {
  const input = buildPromptInput({
    branch: "feat/x", base: "origin/main", commits: "abc123 제목\n본문\n---", stat: " a.js | 2 +-",
    diff: { text: "diff --git a/a.js b/a.js\n", truncated: [{ path: "a.js", kept: 10, total: 99 }], statOnly: ["yarn.lock"] },
    sessions: [{ tool: "claude", title: "작업", digest: "[user] 안녕" }, { tool: "codex", title: "", digest: "" }],
  });
  assert.match(input, /# 브랜치\nfeat\/x \(기준: origin\/main\)/);
  assert.match(input, /# 커밋\nabc123 제목/);
  assert.match(input, /yarn\.lock/);
  assert.match(input, /a\.js: 99자 중 10자만 포함/);
  assert.match(input, /## 세션 1 \(claude: 작업\)\n\[user\] 안녕/);
  assert.ok(!input.includes("세션 2"));
  const bare = buildPromptInput({ branch: "b", base: "main", commits: "", stat: "", diff: { text: "" }, sessions: [] });
  assert.match(bare, /커밋 없음/);
  assert.ok(!bare.includes("작업 세션"));
});

test("시스템 프롬프트: 한국어·사실만·범위에 물결표 금지, 스키마 필드", () => {
  assert.match(DRAFT_SYSTEM_PROMPT, /사실만/);
  assert.match(DRAFT_SYSTEM_PROMPT, /하이픈/);
  assert.deepEqual(Object.keys(JSON.parse(DRAFT_SCHEMA).properties), ["background", "what", "how", "verify"]);
  assert.deepEqual(JSON.parse(DRAFT_SCHEMA).required, ["background", "what", "how", "verify"]);
});

test("DRAFT_SCRIPT: 토큰을 줄이는 플래그와 sonnet을 유지", () => {
  for (const flag of ["--safe-mode", "--strict-mcp-config", "--system-prompt", "--model sonnet", "--no-session-persistence", '--tools ""', "--output-format json", "--json-schema"]) {
    assert.ok(DRAFT_SCRIPT.includes(flag), flag);
  }
});

test("parseDraft", () => {
  const ok = JSON.stringify({ is_error: false, structured_output: { background: " 배경 ", what: "무엇", how: "어떻게", verify: "" } });
  assert.deepEqual(parseDraft(ok), { background: "배경", what: "무엇", how: "어떻게", verify: "" });
  assert.equal(parseDraft(JSON.stringify({ is_error: true, structured_output: { background: "x", what: "", how: "", verify: "" } })), null);
  assert.equal(parseDraft(JSON.stringify({ structured_output: { background: "", what: "", how: "", verify: "ok" } })), null);
  assert.equal(parseDraft("not json"), null);
  assert.equal(parseDraft(""), null);
  assert.equal(parseDraft(JSON.stringify({ result: "text" })), null);
});

test("draftError: 127·종료코드·타임아웃·해석 실패", () => {
  assert.match(draftError({ code: 127 }), /claude 명령을 찾을 수 없습니다/);
  assert.match(draftError({ code: 1, stdout: JSON.stringify({ result: "Not logged in" }) }), /종료코드 1.*Not logged in/);
  assert.match(draftError({ code: 2, stdout: "garbage" }), /종료코드 2/);
  assert.match(draftError({ err: "Timed out after 120000ms" }), /시간이 초과/);
  assert.match(draftError({ err: "spawn failed" }), /실행하지 못했습니다/);
  assert.match(draftError({ code: 0, stdout: "" }), /해석하지 못했습니다/);
});

test("assembleBody: 고정 섹션 네 개, 빈 섹션은 없음", () => {
  const body = assembleBody({ background: "B", what: "W", how: "", verify: "V" });
  assert.deepEqual(body.split("\n").filter((l) => l.startsWith("## ")), ["## 배경", "## 무엇을 바꿨나", "## 어떻게 바꿨나", "## 확인할 것"]);
  assert.match(body, /## 어떻게 바꿨나\n\n_없음_/);
  assert.match(body, /## 배경\n\nB\n/);
});

test("캐시: makeCache·parseCache 왕복과 손상된 입력", () => {
  const draft = { background: "b", what: "w", how: "h", verify: "" };
  const c = makeCache({ diffHash: "abc", draft, base: "origin/main", head: "feat", now: 123 });
  assert.deepEqual(parseCache(JSON.stringify(c)), { diffHash: "abc", draft, createdAt: 123, base: "origin/main", head: "feat" });
  assert.equal(parseCache(""), null);
  assert.equal(parseCache("{"), null);
  assert.equal(parseCache(JSON.stringify({ diffHash: "", draft })), null);
  assert.equal(parseCache(JSON.stringify({ diffHash: "a", draft: {} })), null);
});

test("isGenerating: TTL 안의 표시만", () => {
  assert.equal(isGenerating({ "/r": 1000 }, "/r", 2000, 5000), true);
  assert.equal(isGenerating({ "/r": 1000 }, "/r", 9000, 5000), false);
  assert.equal(isGenerating({ "/r": 1000 }, "/other", 2000), false);
  assert.equal(isGenerating(null, "/r", 2000), false);
  assert.equal(GEN_KEY, "pr-preview.gen");
  assert.equal(diffKey("s1"), "pr-preview.diff.s1");
});

test("표시 보조: contentWidth·fmtAgo·isBlockShown", () => {
  assert.equal(contentWidth([{ text: "x".repeat(100) }], 7, 40, 20), 100 * 7 + 80 + 20);
  assert.equal(fmtAgo(10000), "방금");
  assert.equal(fmtAgo(5 * 60000), "5분 전");
  assert.equal(fmtAgo(3 * 3600000), "3시간 전");
  assert.equal(fmtAgo(50 * 3600000), "2일 전");
  const tree = { id: "root", children: [{ id: "panel", hidden: false, children: [{ id: "body", type: "stack", active: "pr", children: [{ id: "graph" }, { id: "pr" }] }] }] };
  assert.equal(isBlockShown(tree, "pr"), true);
  assert.equal(isBlockShown(tree, "graph"), false);
  tree.children[0].hidden = true;
  assert.equal(isBlockShown(tree, "pr"), false);
});

// ---------------------------------------------------------------------------
// 실제 git 저장소로

test("HASH_SCRIPT: 변경이 없으면 같고, 수정·untracked 추가·내용 변경이면 달라진다", () => {
  const root = makeRepo();
  const mb = git(root, "merge-base", "main", "HEAD").trim();
  const run = () => execFileSync("/bin/sh", ["-c", HASH_SCRIPT, "pr-preview", mb], { cwd: root, encoding: "utf8" }).trim();
  const h0 = run();
  assert.match(h0, /^[0-9a-f]{64}$/);
  assert.equal(run(), h0);
  fs.writeFileSync(path.join(root, "a.txt"), "one\nTWO!\nthree\nfour\n");
  const h1 = run();
  assert.notEqual(h1, h0);
  fs.writeFileSync(path.join(root, "new.txt"), "hello\n");
  const h2 = run();
  assert.notEqual(h2, h1);
  fs.writeFileSync(path.join(root, "new.txt"), "hello world\n"); // 크기가 달라진다
  assert.notEqual(run(), h2);
  // 되돌리면 같은 해시.
  fs.rmSync(path.join(root, "new.txt"));
  fs.writeFileSync(path.join(root, "a.txt"), "one\nTWO\nthree\nfour\n");
  assert.equal(run(), h0);
});

test("HASH_SCRIPT: 저장소의 diff 관련 설정(noprefix·외부 diff)에 영향받지 않는다", () => {
  const root = makeRepo();
  const mb = git(root, "merge-base", "main", "HEAD").trim();
  const run = () => execFileSync("/bin/sh", ["-c", HASH_SCRIPT, "pr-preview", mb], { cwd: root, encoding: "utf8" }).trim();
  const h0 = run();
  git(root, "config", "diff.noprefix", "true");
  git(root, "config", "diff.external", "false");
  git(root, "config", "color.ui", "always");
  assert.equal(run(), h0);
});

test("git 읽기 옵션: 저장소 설정이 있어도 a/ b/ 접두어와 색 없는 출력", () => {
  const root = makeRepo();
  git(root, "config", "diff.noprefix", "true");
  git(root, "config", "color.ui", "always");
  const mb = git(root, "merge-base", "main", "HEAD").trim();
  const out = execFileSync("git", [...GIT_READ, "diff", ...DIFF_FLAGS, "-U3", mb, "--", "a.txt"], { cwd: root, encoding: "utf8" });
  assert.ok(out.includes("diff --git a/a.txt b/a.txt"));
  assert.ok(!out.includes("\x1b["));
  const rows = parseUnifiedDiff(out).rows;
  assert.deepEqual(rows.filter((r) => r.kind === "-" || r.kind === "+").map((r) => r.kind + r.text), ["-two", "+TWO", "+four"]);
});

test("파서 통합: 실제 저장소의 numstat·name-status·porcelain으로 파일 목록 조립", () => {
  const root = makeRepo();
  fs.mkdirSync(path.join(root, "dir"));
  fs.writeFileSync(path.join(root, "dir", "m.txt"), "m\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "add m");
  git(root, "mv", "dir/m.txt", "dir/renamed.txt");
  git(root, "commit", "-q", "-m", "rename");
  fs.writeFileSync(path.join(root, "a.txt"), "one\nTWO\nthree\nfour\nfive\n"); // 커밋 안 한 수정
  fs.writeFileSync(path.join(root, "한글 파일.txt"), "내용\n둘째\n"); // untracked
  const mb = git(root, "merge-base", "main", "HEAD").trim();
  const g = (...a) => execFileSync("git", [...GIT_READ, ...a], { cwd: root, encoding: "utf8" });
  const porcelain = parsePorcelainZ(g("status", "--porcelain=v1", "-z", "-uall"));
  const { files, totals } = buildFiles({
    nameStatus: parseNameStatusZ(g("diff", ...DIFF_FLAGS, "--name-status", "-z", mb)),
    numstat: parseNumstatZ(g("diff", ...DIFF_FLAGS, "--numstat", "-z", mb)),
    dirty: porcelain.dirty,
    untracked: porcelain.untracked.map((p) => ({ path: p, ...untrackedStat(fs.readFileSync(path.join(root, p), "utf8")) })),
  });
  const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
  assert.deepEqual(Object.keys(byPath).sort(), ["a.txt", "dir/renamed.txt", "한글 파일.txt"].sort());
  assert.equal(byPath["a.txt"].status, "M");
  assert.equal(byPath["a.txt"].uncommitted, true);
  assert.equal(byPath["dir/renamed.txt"].status, "A"); // main에는 없던 파일이라 이름 변경이 아니라 추가
  assert.equal(byPath["dir/renamed.txt"].uncommitted, false);
  assert.equal(byPath["한글 파일.txt"].untracked, true);
  assert.equal(byPath["한글 파일.txt"].add, 2);
  assert.equal(totals.files, 3);
});

test("CACHE 스크립트: 쓰고 읽고, 다른 root는 다른 파일", () => {
  const dir = path.join(tmp("pr-preview-cache-"), "state");
  const draft = { background: "b", what: "w", how: "h", verify: "" };
  const json = JSON.stringify(makeCache({ diffHash: "h1", draft, base: "main", head: "feat", now: 1 }));
  assert.equal(sh(CACHE_READ_SCRIPT, dir, "/x/repo"), "");
  sh(CACHE_WRITE_SCRIPT, dir, "/x/repo", json);
  assert.equal(parseCache(sh(CACHE_READ_SCRIPT, dir, "/x/repo")).diffHash, "h1");
  assert.equal(sh(CACHE_READ_SCRIPT, dir, "/x/other"), "");
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^[0-9a-f]{16}\.json$/);
});

test("DRAFT_SCRIPT: claude가 없으면 종료코드 127", () => {
  const home = tmp("pr-preview-nohome-");
  const r = spawnSync("/bin/sh", ["-c", DRAFT_SCRIPT, "pr-preview", "in", "sys", "{}", "user"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home } });
  assert.equal(r.status, 127);
});

test("DRAFT_SCRIPT: 가짜 claude로 인자와 표준 입력 확인", () => {
  const home = tmp("pr-preview-fakehome-");
  const bin = path.join(home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const log = path.join(home, "args.txt");
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${log}"\ncat > "${log}.stdin"\nprintf '%s' '{"structured_output":{"background":"b","what":"w","how":"h","verify":""}}'\n`, { mode: 0o755 });
  const r = spawnSync("/bin/sh", ["-c", DRAFT_SCRIPT, "pr-preview", "입력 자료", "시스템", DRAFT_SCHEMA, "사용자"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home } });
  assert.equal(r.status, 0);
  assert.deepEqual(parseDraft(r.stdout), { background: "b", what: "w", how: "h", verify: "" });
  assert.equal(fs.readFileSync(`${log}.stdin`, "utf8"), "입력 자료");
  const args = fs.readFileSync(log, "utf8").split("\n");
  assert.equal(args[args.indexOf("--model") + 1], "sonnet");
  assert.equal(args[args.indexOf("--system-prompt") + 1], "시스템");
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.ok(args.includes("--safe-mode") && args.includes("--strict-mcp-config") && args.includes("--no-session-persistence"));
});

// ---------------------------------------------------------------------------
// 세션

test("fileUri·parseCandidates·pickCandidates·sessionShare", () => {
  assert.equal(fileUri("/Users/x/my repo"), "file:///Users/x/my%20repo");
  const list = parseCandidates("claude\t100\taaa-1\ncodex\t300\tbbb-2\nagy\t200\tccc-3\nbad\t1\tzzz\nclaude\t1\t../x\nclaude\t400\taaa-1\n");
  assert.deepEqual(list.map((c) => c.id), ["aaa-1", "bbb-2", "ccc-3", "aaa-1"]);
  const picked = pickCandidates(list, 150 * 1000, 2);
  assert.deepEqual(picked.map((c) => `${c.tool}:${c.id}`), ["claude:aaa-1", "codex:bbb-2"]);
  assert.deepEqual(pickCandidates(list, 1000 * 1000, 3), []);
  assert.equal(sessionShare(20000, 3), 6666);
  assert.equal(sessionShare(20000, 0), 0);
  assert.equal(sessionShare(2000, 3), 1500);
});

test("LIST_SCRIPT: cwd가 정확히 같고 since 이후인 Claude·Codex 세션만", { skip: !HAS_JQ }, () => {
  const home = tmp("pr-preview-home-");
  const root = "/Users/x/proj";
  const write = (rel, lines) => {
    const p = path.join(home, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return p;
  };
  const enc = root.replace(/[^A-Za-z0-9]/g, "-");
  const nowS = Math.floor(Date.now() / 1000);
  const set = (p, ageS) => fs.utimesSync(p, nowS - ageS, nowS - ageS);
  const idNew = "11111111-1111-1111-1111-111111111111";
  const idOld = "22222222-2222-2222-2222-222222222222";
  const idOther = "33333333-3333-3333-3333-333333333333";
  set(write(`.claude/projects/${enc}/${idNew}.jsonl`, [{ type: "user", cwd: root, message: { role: "user", content: "hi" } }]), 100);
  set(write(`.claude/projects/${enc}/${idOld}.jsonl`, [{ type: "user", cwd: root, message: { role: "user", content: "old" } }]), 100000);
  // 같은 인코딩이지만 cwd가 다른 폴더(하위 폴더 등)는 뺀다.
  set(write(`.claude/projects/${enc}/${idOther}.jsonl`, [{ type: "user", cwd: `${root}/sub`, message: { role: "user", content: "x" } }]), 50);
  const cx1 = "44444444-4444-4444-4444-444444444444";
  const cx2 = "55555555-5555-5555-5555-555555555555";
  set(write(`.codex/sessions/2026/12/20/rollout-2026-12-20T10-00-00-${cx1}.jsonl`, [{ type: "session_meta", payload: { cwd: root } }]), 200);
  set(write(`.codex/sessions/2026/12/20/rollout-2026-12-20T10-00-00-${cx2}.jsonl`, [{ type: "session_meta", payload: { cwd: "/Users/x/other" } }]), 200);
  const out = sh(LIST_SCRIPT, home, root, String(nowS - 3600), String(nowS), fileUri(root));
  const got = parseCandidates(out).map((c) => `${c.tool}:${c.id}`).sort();
  assert.deepEqual(got, [`claude:${idNew}`, `codex:${cx1}`].sort());
});

test("LIST_SCRIPT: 세션 기록이 전혀 없어도 종료코드 0과 빈 출력", () => {
  const home = tmp("pr-preview-home-");
  const nowS = Math.floor(Date.now() / 1000);
  assert.equal(sh(LIST_SCRIPT, home, "/Users/x/proj", String(nowS - 60), String(nowS), fileUri("/Users/x/proj")), "");
});

// ---------------------------------------------------------------------------
// META·DATA 스크립트(저장소 읽기를 셸 두 번으로 합친 것)

test("parseSections: 구역 나누기와 NUL 복원", () => {
  const m = parseSections("\x01@a\nx\ny\n\x01@b\n\x01@c\n1\x1e2\x1e\n");
  assert.equal(m.get("a"), "x\ny");
  assert.equal(m.get("b"), "");
  assert.equal(m.get("c"), "1\x002\x00");
  assert.equal(parseSections("").size, 0);
  assert.ok(LOAD_TIMEOUT_MS > 0);
});

test("META_SCRIPT: 루트·브랜치·ref, 저장소가 아닌 폴더·없는 폴더", () => {
  const root = makeRepo();
  fs.mkdirSync(path.join(root, "sub"));
  const m = parseSections(sh(META_SCRIPT, path.join(root, "sub")));
  assert.equal(m.get("root"), root);
  assert.equal(m.get("branch"), "feat");
  assert.equal(m.has("short"), false, "브랜치가 있으면 짧은 해시를 읽지 않는다");
  git(root, "switch", "-q", "--detach");
  const det = parseSections(sh(META_SCRIPT, root));
  assert.equal(det.get("branch"), "");
  assert.match(det.get("short"), /^[0-9a-f]{7,}$/);
  git(root, "switch", "-q", "feat");
  assert.deepEqual(m.get("refs").split("\n").sort(), ["refs/heads/feat", "refs/heads/main"]);
  assert.equal(pickBase(m.get("symref"), m.get("refs").split("\n")).name, "main");
  const plain = tmp("pr-preview-plain-");
  assert.equal(parseSections(sh(META_SCRIPT, plain)).get("root"), "");
  const r = spawnSync("/bin/sh", ["-c", META_SCRIPT, "pr-preview", path.join(plain, "nope")], { encoding: "utf8" });
  assert.equal(r.status, 3);
});

test("DATA_SCRIPT: 파서와 이어 붙여 파일 목록·해시가 HASH_SCRIPT와 같다", () => {
  const root = makeRepo();
  fs.writeFileSync(path.join(root, "a.txt"), "one\nTWO\nthree\nfour\nfive\n");
  fs.writeFileSync(path.join(root, "한글 파일.txt"), "내용\n둘째\n");
  const d = parseSections(sh(DATA_SCRIPT, root, "refs/heads/main"));
  const mb = git(root, "merge-base", "main", "HEAD").trim();
  assert.equal(d.get("mb"), mb);
  assert.equal(d.get("count"), "1");
  assert.match(d.get("mbtime"), /^\d+$/);
  const execHash = execFileSync("/bin/sh", ["-c", HASH_SCRIPT, "pr-preview", mb], { cwd: root, encoding: "utf8" }).trim();
  assert.equal(d.get("hash"), execHash);
  const por = parsePorcelainZ(d.get("porcelain"));
  assert.deepEqual(por.untracked, ["한글 파일.txt"]);
  const { files, totals } = buildFiles({
    nameStatus: parseNameStatusZ(d.get("namestatus")),
    numstat: parseNumstatZ(d.get("numstat")),
    dirty: por.dirty,
    untracked: [{ path: "한글 파일.txt", add: 2, binary: false }],
  });
  assert.deepEqual(files.map((f) => [f.path, f.status, f.uncommitted]), [["a.txt", "M", true], ["한글 파일.txt", "A", true]]);
  assert.equal(totals.files, 2);
  assert.equal(files[0].add, 3);
});

test("DATA_SCRIPT: 공통 조상이 없으면 nomb, 잘못된 기준 ref도 nomb", () => {
  const root = makeRepo();
  git(root, "switch", "-q", "--orphan", "island");
  fs.writeFileSync(path.join(root, "z.txt"), "z\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "island");
  const d = parseSections(sh(DATA_SCRIPT, root, "refs/heads/main"));
  assert.ok(d.has("nomb") && !d.has("mb"));
  assert.ok(parseSections(sh(DATA_SCRIPT, root, "refs/heads/nope")).has("nomb"));
});

test("DATA_SCRIPT: 커밋하지 않은 변경이 없으면 numstat이 비고, 해시는 변경·되돌림에 따라 움직인다", () => {
  const root = makeRepo();
  const h = () => parseSections(sh(DATA_SCRIPT, root, "refs/heads/main")).get("hash");
  const h0 = h();
  assert.equal(parsePorcelainZ(parseSections(sh(DATA_SCRIPT, root, "refs/heads/main")).get("porcelain")).dirty.size, 0);
  fs.writeFileSync(path.join(root, "u.txt"), "x\n");
  assert.notEqual(h(), h0);
  fs.rmSync(path.join(root, "u.txt"));
  assert.equal(h(), h0);
});

test("META_SCRIPT: origin/HEAD가 가리키는 브랜치를 symref로 내고 pickBase와 이어진다", () => {
  const root = makeRepo();
  git(root, "update-ref", "refs/remotes/origin/develop", "main");
  git(root, "update-ref", "refs/remotes/origin/main", "main");
  git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
  const m = parseSections(sh(META_SCRIPT, root));
  assert.equal(m.get("symref"), "refs/remotes/origin/develop");
  assert.equal(pickBase(m.get("symref"), m.get("refs").split("\n")).name, "origin/develop");
  assert.equal(m.get("branch"), "feat");
});
