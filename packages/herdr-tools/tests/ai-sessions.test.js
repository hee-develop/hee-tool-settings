import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CLAUDE_LIST_SCRIPT, CLAUDE_PARSE_SCRIPT, CODEX_SCRIPT, AGY_SCRIPT, AGY_QUERY, RUNNING_SCRIPT,
  parseClaudeList, selectClaudeFiles, claudeIdOf, isCachedSdk, claudeFilesToParse, parseClaudeRecords, claudeItem, parseCodex, parseAgy, parseRunning, isHeadlessArgs, freshProcs, RUNNING_STALE_MS, isModShown,
  mapRunning, buildRows, normalizeFilters, toggleTool, setFilter, activeFilterCount, applyFilters, DEFAULT_FILTERS, PERIOD_OPTIONS, fmtClock, menuHeight, menuDividers, MENU, resumeArgv, pickSpace, fmtAge, folderLabel, placeLabel, clickHint, fileUriToPath, cleanTitle, UNTITLED,
  parseLstart, normalizeLastUsed, mergeLastUsed, attributeUse, LAST_USED_MAX_AGE_MS, fmtWhen,
} from "../mods/ai-sessions/logic.js";

const sh = (script, ...args) => execFileSync("/bin/sh", ["-c", script, "ai-sessions", ...args], { encoding: "utf8", maxBuffer: 16 << 20 });
const jl = (...objs) => objs.map((o) => (typeof o === "string" ? o : JSON.stringify(o))).join("\n") + "\n";
const SQLITE = "/usr/bin/sqlite3";
const HAS_SQLITE = fs.existsSync(SQLITE);

// 임시 HOME에 가짜 세션 기록을 만든다.
function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ai-sessions-"));
  const write = (rel, text) => {
    const p = path.join(home, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p;
  };
  return { home, write, rm: () => fs.rmSync(home, { recursive: true, force: true }) };
}

const CLAUDE_DIR = ".claude/projects/-Users-x-proj"; // 디렉터리 이름이 '-'로 시작한다.
const ID = (n) => `${String(n).repeat(8)}-1111-4222-8333-${String(n).repeat(12)}`;

// ---------------------------------------------------------------------------
// Claude

test("Claude: 1단계 목록(find)은 '-'로 시작하는 디렉터리와 하위 폴더 깊이 제한을 지킨다", () => {
  const { home, write, rm } = makeHome();
  try {
    const a = write(`${CLAUDE_DIR}/${ID(1)}.jsonl`, jl({ type: "x" }));
    write(`${CLAUDE_DIR}/${ID(1)}/subagents/agent-1.jsonl`, jl({ type: "x" })); // 깊이 3: 제외
    write(`${CLAUDE_DIR}/notes.txt`, "x");
    const old = write(`.claude/projects/-Users-x-old/${ID(2)}.jsonl`, jl({ type: "x" }));
    const past = Date.now() / 1000 - 40 * 86400;
    fs.utimesSync(old, past, past); // 30일 넘음: find의 -mtime -30이 거른다
    const files = parseClaudeList(sh(CLAUDE_LIST_SCRIPT, home));
    assert.deepEqual(files.map((f) => f.path), [a]);
    assert.ok(Math.abs(files[0].mtime - Date.now() / 1000) < 60);
  } finally { rm(); }
});

test("Claude: 파싱 스크립트: 제목 우선순위, 이스케이프된 따옴표, sdk-cli, 첫 프롬프트, 빈 제목", () => {
  const { home, write, rm } = makeHome();
  try {
    // customTitle(마지막) > aiTitle. 제목에 이스케이프된 따옴표와 한글.
    const a = write(`${CLAUDE_DIR}/${ID(1)}.jsonl`, jl(
      { type: "user", cwd: "/Users/x/proj", entrypoint: "cli", message: { role: "user", content: "첫 프롬프트" } },
      { type: "ai-title", aiTitle: "AI가 지은 제목" },
      { type: "custom-title", customTitle: "처음 제목" },
      { type: "custom-title", customTitle: '고친 "따옴표" 제목' },
      { type: "ai-title", aiTitle: "나중 AI 제목" },
      { type: "user", cwd: "/Users/x/other" },
    ));
    // aiTitle만 있음(마지막 것). 이스케이프된 따옴표와 역슬래시.
    const b = write(`${CLAUDE_DIR}/${ID(2)}.jsonl`, jl(
      { type: "user", cwd: "/Users/x/proj", entrypoint: "claude-vscode" },
      { type: "ai-title", aiTitle: "옛 제목" },
      { type: "ai-title", aiTitle: 'Fix "quote" and C:\\path' },
    ));
    // 제목 없음: '<'로 시작하는 사용자 문자열은 건너뛰고 다음 것을 쓴다.
    const c = write(`${CLAUDE_DIR}/${ID(3)}.jsonl`, jl(
      { type: "user", cwd: "/Users/x/proj", entrypoint: "cli", message: { role: "user", content: "<command-name>/clear</command-name>" } },
      { type: "user", message: { role: "user", content: [{ type: "text", text: "배열 형태는 무시" }] } },
      { type: "user", message: { role: "user", content: "줄바꿈이\n있는   프롬프트" } },
    ));
    // 헤드리스 세션
    const d = write(`${CLAUDE_DIR}/${ID(4)}.jsonl`, jl({ type: "user", cwd: "/Users/x/proj", entrypoint: "sdk-cli" }, { type: "ai-title", aiTitle: "헤드리스" }));
    // 아무 것도 없음
    const e = write(`${CLAUDE_DIR}/${ID(5)}.jsonl`, jl({ type: "summary" }));
    const recs = parseClaudeRecords(sh(CLAUDE_PARSE_SCRIPT, a, b, c, d, e));
    assert.equal(recs.size, 5);
    assert.deepEqual(recs.get(a), { id: ID(1), cwd: "/Users/x/proj", entrypoint: "cli", title: '고친 "따옴표" 제목' });
    assert.equal(recs.get(b).title, 'Fix "quote" and C:\\path');
    assert.equal(recs.get(b).entrypoint, "claude-vscode");
    assert.equal(recs.get(c).title, "줄바꿈이 있는 프롬프트");
    assert.equal(recs.get(d).entrypoint, "sdk-cli");
    assert.equal(recs.get(e).title, UNTITLED);
    assert.equal(recs.get(e).cwd, null);
    // sdk-cli는 목록 항목이 되지 않는다.
    assert.equal(claudeItem({ mtime: 1 }, recs.get(d)), null);
    assert.deepEqual(claudeItem({ mtime: 1000 }, recs.get(a)), { tool: "claude", id: ID(1), key: `claude:${ID(1)}`, title: '고친 "따옴표" 제목', cwd: "/Users/x/proj", mtime: 1_000_000 });
  } finally { rm(); }
});

test("Claude: 최신 N개 선택과 캐시(mtime이 다른 것만 다시 파싱)", () => {
  const now = 1_800_000_000_000;
  const sec = now / 1000;
  const files = [
    { path: "/a", mtime: sec - 100 },
    { path: "/b", mtime: sec - 10 },
    { path: "/old", mtime: sec - 31 * 86400 },
    { path: "/c", mtime: sec - 50 },
  ];
  assert.deepEqual(selectClaudeFiles(files, now, 2).map((f) => f.path), ["/b", "/c"]);
  assert.deepEqual(selectClaudeFiles(files, now).map((f) => f.path), ["/b", "/c", "/a"]);
  const cache = new Map([["/b", { mtime: sec - 10, rec: {} }], ["/c", { mtime: sec - 49, rec: {} }]]);
  assert.deepEqual(claudeFilesToParse(selectClaudeFiles(files, now), cache).map((f) => f.path), ["/c", "/a"]);
});

test("selectClaudeFiles: 실행 중 id는 한도와 무관하게 포함, 캐시의 sdk-cli는 슬롯을 차지하지 않음", () => {
  const now = 1_800_000_000_000;
  const sec = now / 1000;
  const f = (id, ago) => ({ path: `/p/-x/${id}.jsonl`, mtime: sec - ago });
  const files = [f("a", 10), f("sdk1", 20), f("b", 30), f("sdk2", 40), f("c", 50), f("run", 5000), f("d", 60), f("old", 40 * 86400)];
  const cache = new Map([
    ["/p/-x/sdk1.jsonl", { mtime: sec - 20, rec: { entrypoint: "sdk-cli" } }],
    ["/p/-x/sdk2.jsonl", { mtime: sec - 40 + 1, rec: { entrypoint: "sdk-cli" } }], // mtime이 달라 무효: 다시 파싱 대상
    ["/p/-x/a.jsonl", { mtime: sec - 10, rec: { entrypoint: "cli" } }],
  ]);
  const ids = (sel) => sel.map((x) => claudeIdOf(x.path));
  assert.equal(isCachedSdk(files[1], cache), true);
  assert.equal(isCachedSdk(files[3], cache), false);
  // 한도 2: sdk1은 건너뛰고 a, b. 실행 중인 run은 한도 밖이어도 포함. old는 30일 밖.
  assert.deepEqual(ids(selectClaudeFiles(files, now, 2, { runningIds: new Set(["run"]), cache })), ["a", "b", "run"]);
  // 옵션 없이도 동작(기존 호출 형태)
  assert.deepEqual(ids(selectClaudeFiles(files, now, 2)), ["a", "sdk1"]);
  // 한도 안이면 목록 끝까지
  assert.deepEqual(ids(selectClaudeFiles(files, now, 60, { cache })), ["a", "b", "sdk2", "c", "d", "run"]);
});

test("parseClaudeList: 공백이 든 경로와 쓰레기 줄", () => {
  assert.deepEqual(parseClaudeList("12 /a b/c.jsonl\nnot a line\n34 /x/y.txt\n56 /z.jsonl\n"), [
    { path: "/a b/c.jsonl", mtime: 12 },
    { path: "/z.jsonl", mtime: 56 },
  ]);
  assert.deepEqual(parseClaudeList(undefined), []);
});

// ---------------------------------------------------------------------------
// Codex

const meta = (id, cwd, extra = {}) => ({
  timestamp: "2026-12-08T01:00:00.000Z", type: "session_meta",
  payload: { id, cwd, originator: "codex-tui", source: "cli", thread_source: "user", base_instructions: { text: "x".repeat(30) }, ...extra },
});
const userInput = (text) => ({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
const rollout = (n, id) => `.codex/sessions/2026/12/08/rollout-2026-12-08T10-00-0${n}-${id}.jsonl`;

test("Codex: thread_source·source 필터, index 제목(마지막 줄 우선), 첫 사용자 입력 대체", () => {
  const { home, write, rm } = makeHome();
  try {
    const id = (n) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;
    write(rollout(1, id(1)), jl(meta(id(1), "/Users/x/a"), userInput("무시됨")));
    write(rollout(2, id(2)), jl(meta(id(2), "/Users/x/b"), userInput("# AGENTS.md instructions"), userInput("<environment_context>"), userInput('이 "버그" 고쳐줘\n내일까지')));
    write(rollout(3, id(3)), jl(meta(id(3), "/Users/x/c", { thread_source: "subagent" })));
    write(rollout(4, id(4)), jl(meta(id(4), "/Users/x/d", { source: "exec", originator: "codex_exec" })));
    write(rollout(5, id(5)), jl(meta(id(5), "/Users/x/e", { thread_source: "guardian_review" })));
    // 첫 줄에 source가 객체인 형태라도 thread_source가 user면 포함
    write(rollout(6, id(6)), jl(meta(id(6), "/Users/x/f", { source: { custom: "x" } }), userInput("# 건너뜀")));
    write(".codex/session_index.jsonl", jl(
      { id: id(1), thread_name: "처음 이름", updated_at: "2026-12-08T01:00:00Z" },
      { id: id(9), thread_name: "다른 세션", updated_at: "2026-12-08T01:00:00Z" },
      { id: id(1), thread_name: '나중 "이름"', updated_at: "2026-12-08T02:00:00Z" },
    ));
    const items = parseCodex(sh(CODEX_SCRIPT, home));
    const byId = new Map(items.map((i) => [i.id, i]));
    assert.deepEqual([...byId.keys()].sort(), [id(1), id(2), id(6)]);
    assert.equal(byId.get(id(1)).title, '나중 "이름"');
    assert.equal(byId.get(id(1)).cwd, "/Users/x/a");
    assert.equal(byId.get(id(2)).title, '이 "버그" 고쳐줘 내일까지');
    assert.equal(byId.get(id(6)).title, UNTITLED);
    assert.ok(items.every((i) => i.tool === "codex" && i.key === `codex:${i.id}`));
  } finally { rm(); }
});

test("Codex: 최신 40개까지만, session_index.jsonl이 없어도 동작", () => {
  const { home, write, rm } = makeHome();
  try {
    const id = (n) => `${String(n).padStart(8, "0")}-aaaa-4bbb-8ccc-dddddddddddd`;
    for (let n = 1; n <= 45; n++) {
      const p = write(rollout(n % 10, id(n)), jl(meta(id(n), `/Users/x/${n}`), userInput(`질문 ${n}`)));
      const when = Date.now() / 1000 - 3600 + n;
      fs.utimesSync(p, when, when);
    }
    const items = parseCodex(sh(CODEX_SCRIPT, home));
    assert.equal(items.length, 40);
    // 가장 오래된 5개(1-5)가 빠지고 최신이 남는다.
    const ids = new Set(items.map((i) => i.id));
    assert.ok(ids.has(id(45)) && ids.has(id(6)));
    assert.ok(!ids.has(id(5)) && !ids.has(id(1)));
  } finally { rm(); }
});

test("Codex: 폴더 자체가 없으면 빈 목록", () => {
  const { home, rm } = makeHome();
  try {
    assert.deepEqual(parseCodex(sh(CODEX_SCRIPT, home)), []);
  } finally { rm(); }
});

// ---------------------------------------------------------------------------
// agy

test("agy: DB 스크립트와 파서(제목 대체, URI 디코드, 빈 ws, 30일 컷, 중첩·종료 제외)", { skip: !HAS_SQLITE }, () => {
  const { home, write, rm } = makeHome();
  try {
    write(".gemini/antigravity-cli/placeholder", "");
    const db = path.join(home, ".gemini/antigravity-cli/conversation_summaries.db");
    const old = "datetime('now','-40 day')";
    const rows = [
      ["a1", "제목 있음", "미리보기", "datetime('now','-1 hour')", '["file:///Users/x/My%20Proj"]', 0, 0],
      ["a2", "", "미리보기만", "datetime('now','-2 hour')", "", 0, 0],
      ["a3", "", "", "datetime('now','-3 hour')", "[]", 0, 0],
      ["a4", "중첩", "", "datetime('now','-4 hour')", "[]", 1, 0],
      ["a5", "종료됨", "", "datetime('now','-5 hour')", "[]", 0, 1],
      ["a6", "너무 오래됨", "", old, "[]", 0, 0],
    ];
    const sql = "create table conversation_summaries (conversation_id text, title text, preview text, last_modified_time text, workspace_uris text, nesting_depth integer, killed integer);\n"
      + rows.map(([id, title, preview, t, ws, depth, killed]) => `insert into conversation_summaries values ('${id}', '${title}', '${preview}', strftime('%Y-%m-%d %H:%M:%S', ${t}) || '.000000+00:00', '${ws}', ${depth}, ${killed});`).join("\n");
    execFileSync(SQLITE, [db, sql]);
    const items = parseAgy(sh(AGY_SCRIPT, home, AGY_QUERY), Date.now());
    assert.deepEqual(items.map((i) => [i.id, i.title, i.cwd]), [
      ["a1", "제목 있음", "/Users/x/My Proj"],
      ["a2", "미리보기만", null],
      ["a3", UNTITLED, null],
    ]);
    assert.ok(Math.abs(items[0].mtime - (Date.now() - 3600_000)) < 120_000);
    assert.equal(items[0].key, "agy:a1");
  } finally { rm(); }
});

function makeAgyDb(home, rows) {
  const db = path.join(home, ".gemini/antigravity-cli/conversation_summaries.db");
  fs.mkdirSync(path.dirname(db), { recursive: true });
  const sql = "create table conversation_summaries (conversation_id text, title text, preview text, last_modified_time text, workspace_uris text, nesting_depth integer, killed integer);\n"
    + rows.map((id, i) => `insert into conversation_summaries values ('${id}', 't${i}', '', strftime('%Y-%m-%d %H:%M:%S', datetime('now','-${i + 1} hour')) || '.000000+00:00', '[]', 0, 0);`).join("\n");
  execFileSync(SQLITE, [db, sql]);
}

test("agy: history.jsonl에 기록된 대화만 남긴다(구분 줄이 있으면 필터, 없으면 전부)", { skip: !HAS_SQLITE }, () => {
  const { home, write, rm } = makeHome();
  try {
    makeAgyDb(home, [ID(1), ID(2), ID(3)]);
    assert.deepEqual(parseAgy(sh(AGY_SCRIPT, home, AGY_QUERY), Date.now()).map((i) => i.id), [ID(1), ID(2), ID(3)]); // history.jsonl 없음
    write(".gemini/antigravity-cli/history.jsonl", jl({ text: "hi", conversationId: ID(2) }, { text: "대화 없음" }, '{"text":"x","conversationId":"' + ID(3) + '"}'));
    const out = sh(AGY_SCRIPT, home, AGY_QUERY);
    assert.ok(out.includes("\n#history\n"));
    assert.deepEqual(parseAgy(out, Date.now()).map((i) => i.id), [ID(2), ID(3)]);
    write(".gemini/antigravity-cli/history.jsonl", ""); // 파일은 있으나 기록 없음: 전부 비대화형
    assert.deepEqual(parseAgy(sh(AGY_SCRIPT, home, AGY_QUERY), Date.now()), []);
  } finally { rm(); }
});

test("parseAgy: #history 구분 줄이 있으면 미기록 id 제외, 없으면 전부, 대소문자 무시", () => {
  const json = JSON.stringify([{ id: ID(1), title: "a", mtime: 4102444800 }, { id: ID(2).toUpperCase(), title: "b", mtime: 4102444800 }, { id: "x", title: "c", mtime: 4102444800 }]);
  const now = 4102444800 * 1000;
  assert.deepEqual(parseAgy(json, now).map((i) => i.title), ["a", "b", "c"]);
  assert.deepEqual(parseAgy(`${json}\n#history\n"conversationId":"${ID(2)}"\n`, now).map((i) => i.title), ["b"]);
  assert.deepEqual(parseAgy(`${json}\n#history\n`, now), []);
  assert.deepEqual(parseAgy("#history\n", now), []);
});

test("agy: DB가 없으면 빈 목록, 이상한 출력도 안전", () => {
  const { home, rm } = makeHome();
  try {
    assert.deepEqual(parseAgy(sh(AGY_SCRIPT, home, AGY_QUERY), Date.now()), []);
    assert.deepEqual(parseAgy("", Date.now()), []);
    assert.deepEqual(parseAgy("not json", Date.now()), []);
    assert.deepEqual(parseAgy("{}", Date.now()), []);
  } finally { rm(); }
});

test("fileUriToPath", () => {
  assert.equal(fileUriToPath("file:///Users/x/%ED%95%9C%EA%B8%80"), "/Users/x/한글");
  assert.equal(fileUriToPath("https://x"), null);
  assert.equal(fileUriToPath("file://%E0%A4%A"), null);
  assert.equal(fileUriToPath(undefined), null);
});

// ---------------------------------------------------------------------------
// 실행 중

const U1 = "11111111-2222-4333-8444-555555555555";
const U2 = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const U3 = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";

test("parseRunning: ps 표, Claude sessions(죽은 pid 제외), lsof의 codex rollout·agy presence", () => {
  const out = [
    "#ps", "    1     0", "  100     1", "  200   100", "  300   200", "  400   100", "garbage",
    "#claude",
    JSON.stringify({ pid: 200, sessionId: "claude-live", cwd: "/x", status: "busy" }),
    JSON.stringify({ pid: 999, sessionId: "claude-dead" }),
    "{잘린 json",
    "",
    "#lsof",
    "p300", `n/Users/x/.codex/sessions/2026/12/08/rollout-2026-12-08T10-00-00-${U1}.jsonl`,
    "p400", `n/Users/x/.gemini/antigravity-cli/presence/${U2}.lock`,
    "p500", `n/Users/x/.gemini/antigravity/presence/${U3}.lock`, // IDE 쪽 presence는 제외
    "p300", `n/Users/x/.codex/sessions/2026/12/08/rollout-2026-12-08T10-00-00-${U1}.jsonl`, // 중복
  ].join("\n");
  const { ppid, procs } = parseRunning(out);
  assert.equal(ppid.get(300), 200);
  assert.equal(ppid.size, 5);
  assert.deepEqual(procs, [
    { tool: "codex", pid: 300, id: U1, started: null },
    { tool: "agy", pid: 400, id: U2, started: null },
    { tool: "claude", pid: 200, id: "claude-live", started: null },
  ]);
  assert.deepEqual(parseRunning(undefined), { ppid: new Map(), procs: [] });
});

const lines = (...sections) => sections.join("\n");
const rolloutN = (u) => `n/Users/x/.codex/sessions/2026/12/08/rollout-2026-12-08T10-00-00-${u}.jsonl`;
const lockN = (u) => `n/Users/x/.gemini/antigravity-cli/presence/${u}.lock`;

test("parseRunning: entrypoint가 sdk로 시작하는 Claude(claude -p)는 제외, cli·없음은 포함", () => {
  const out = lines("#ps", "1 0", "10 1", "11 1", "12 1", "13 1", "#claude",
    JSON.stringify({ pid: 10, sessionId: "sdk-cli", entrypoint: "sdk-cli" }),
    JSON.stringify({ pid: 11, sessionId: "sdk-ts", entrypoint: "sdk-ts" }),
    JSON.stringify({ pid: 12, sessionId: "cli", entrypoint: "cli" }),
    JSON.stringify({ pid: 13, sessionId: "none" }));
  assert.deepEqual(parseRunning(out).procs.map((p) => p.id), ["cli", "none"]);
});

test("parseRunning: procStart는 ps lstart와 공백 정규화 후 대조(불일치 제외, 일치·null·lstart 없음 포함)", () => {
  const out = lines("#ps", "1 0", "10 1 Fri Dec 11 02:17:40 2026", "11 1 Fri Dec  4 02:17:40 2026", "12 1 Fri Dec 11 02:17:40 2026", "13 1", "#claude",
    JSON.stringify({ pid: 10, sessionId: "same", procStart: "Fri Dec 11 02:17:40 2026" }),
    JSON.stringify({ pid: 11, sessionId: "pad", procStart: "Fri Dec 4 02:17:40 2026" }),
    JSON.stringify({ pid: 12, sessionId: "reused", procStart: "Mon Nov  2 01:00:00 2026" }),
    JSON.stringify({ pid: 13, sessionId: "nolstart", procStart: "Mon Nov  2 01:00:00 2026" }));
  assert.deepEqual(parseRunning(out).procs.map((p) => p.id), ["same", "pad", "nolstart"]);
  const nul = lines("#ps", "1 0", "10 1 Fri Dec 11 02:17:40 2026", "#claude", JSON.stringify({ pid: 10, sessionId: "n", procStart: null }));
  assert.deepEqual(parseRunning(nul).procs.map((p) => p.id), ["n"]);
  assert.equal(parseRunning(nul).ppid.get(10), 1);
});

test("parseRunning: #args로 agy -p·--print·-prompt=x와 codex exec 제외, --prompt-interactive·args 없는 pid는 포함", () => {
  const u = (n) => ID(n);
  const out = lines("#ps", "1 0", "#claude", "#lsof",
    "p10", lockN(u(1)), "p11", lockN(u(2)), "p12", lockN(u(3)), "p13", lockN(u(4)), "p14", lockN(u(5)), "p15", rolloutN(u(6)), "p16", rolloutN(u(7)), "p17", rolloutN(u(8)),
    "#args",
    "  10 /usr/local/bin/agy -p hello",
    "  11 /usr/local/bin/agy --print x",
    "  12 /usr/local/bin/agy -prompt=x",
    "  13 /usr/local/bin/agy --prompt-interactive hi",
    "  14 /usr/local/bin/agy",
    "  15 /usr/local/bin/codex exec do it",
    "  16 /usr/local/bin/codex resume abc");
  const got = parseRunning(out).procs.map((p) => [p.tool, p.pid]);
  assert.deepEqual(got, [["agy", 13], ["agy", 14], ["codex", 16], ["codex", 17]]);
});

test("parseRunning: 옛 #ps 형식(pid ppid만)도 파싱, 시작 시각 비교는 생략", () => {
  const out = lines("#ps", "1 0", "200 1", "#claude", JSON.stringify({ pid: 200, sessionId: "c", procStart: "Fri Dec 11 02:17:40 2026" }));
  assert.deepEqual(parseRunning(out).procs, [{ tool: "claude", pid: 200, id: "c", started: null }]);
});

test("parseRunning: procs의 started는 ps lstart(UTC)를 epoch ms로", () => {
  const out = lines("#ps", "1 0", "10 1 Fri Dec  4 02:17:40 2026", "#lsof", "p10", lockN(ID(1)));
  assert.equal(parseRunning(out).procs[0].started, Date.UTC(2026, 11, 4, 2, 17, 40));
});

test("parseLstart: 한 자리 날짜의 두 칸 공백, 잘못된 월·형식은 null", () => {
  assert.equal(parseLstart("Fri Dec 11 02:17:40 2026"), Date.UTC(2026, 11, 11, 2, 17, 40));
  assert.equal(parseLstart("Mon Nov  2 01:00:00 2026"), Date.UTC(2026, 10, 2, 1, 0, 0));
  assert.equal(parseLstart("Mon Foo  2 01:00:00 2026"), null);
  assert.equal(parseLstart("2026-11-02"), null);
  assert.equal(parseLstart(undefined), null);
});

test("isHeadlessArgs: agy 플래그 변형, codex 하위 명령, 그 밖의 입력", () => {
  for (const a of ["agy -p x", "agy --p x", "agy -print", "agy --print x", "agy -prompt=x", "agy --prompt=x", "agy --prompt x", "/bin/agy -i -p y"]) assert.equal(isHeadlessArgs("agy", a), true, a);
  for (const a of ["agy", "agy --prompt-interactive x", "agy -i", "agy --conversation id", "agy -print-x"]) assert.equal(isHeadlessArgs("agy", a), false, a);
  assert.equal(isHeadlessArgs("codex", "codex exec x"), true);
  assert.equal(isHeadlessArgs("codex", "/bin/codex e x"), true);
  for (const a of ["codex", "codex resume x", "codex --yolo exec"]) assert.equal(isHeadlessArgs("codex", a), false, a);
  assert.equal(isHeadlessArgs("agy", undefined), false);
  assert.equal(isHeadlessArgs("claude", "claude -p"), false);
});

test("freshProcs: 15초 경계와 runningAt 없음", () => {
  const procs = [{ tool: "claude", pid: 1, id: "a" }];
  assert.equal(RUNNING_STALE_MS, 15000);
  assert.equal(freshProcs(procs, 1000, 1000 + 14999), procs);
  assert.deepEqual(freshProcs(procs, 1000, 1000 + 15000), []);
  assert.deepEqual(freshProcs(procs, null, 5000), []);
  assert.deepEqual(freshProcs(procs, undefined, 5000), []);
});

test("RUNNING_SCRIPT: 임시 HOME의 Claude sessions를 읽고 섹션을 낸다(자기 pid는 살아 있음)", () => {
  const { home, write, rm } = makeHome();
  try {
    write(".claude/sessions/1.json", JSON.stringify({ pid: process.pid, sessionId: "me", cwd: "/x" }));
    write(".claude/sessions/2.json", JSON.stringify({ pid: 2147483000, sessionId: "dead" })); // 줄바꿈 없는 파일
    write(".claude/sessions/skip.key", "x");
    const out = sh(RUNNING_SCRIPT, home);
    for (const s of ["#ps", "#claude", "#lsof"]) assert.ok(out.includes(s + "\n"), s);
    const { procs } = parseRunning(out);
    const mine = procs.filter((p) => p.tool === "claude");
    assert.deepEqual(mine.map(({ started: _s, ...p }) => p), [{ tool: "claude", pid: process.pid, id: "me" }]);
    // 실제 ps lstart를 읽어 프로세스 시작 시각을 낸다(지금보다 이르고 하루 안).
    assert.ok(mine[0].started <= Date.now() && mine[0].started > Date.now() - 86400000, String(mine[0].started));
  } finally { rm(); }
});

test("RUNNING_SCRIPT: 자기 pid의 실제 lstart를 procStart로 넣으면 포함, 다르면 제외", () => {
  const { home, write, rm } = makeHome();
  try {
    const lstart = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).trim();
    write(".claude/sessions/1.json", JSON.stringify({ pid: process.pid, sessionId: "same", entrypoint: "cli", procStart: lstart }));
    write(".claude/sessions/2.json", JSON.stringify({ pid: process.pid, sessionId: "reused", procStart: "Mon Jan  1 00:00:00 2001" }));
    write(".claude/sessions/3.json", JSON.stringify({ pid: process.pid, sessionId: "headless", entrypoint: "sdk-cli" }));
    const { procs } = parseRunning(sh(RUNNING_SCRIPT, home));
    assert.deepEqual(procs.filter((p) => p.tool === "claude").map((p) => p.id), ["same"]);
  } finally { rm(); }
});

const term = (address, pid, fgPid, labels = { "herdr.space": "sp1", "herdr.tab": "tb1" }, extra = {}) => ({
  address, pid, foreground: fgPid ? { pid: fgPid, argv: ["claude"], cwd: "/x", name: "claude" } : undefined, labels, state: "live", title: "t", ...extra,
});

test("mapRunning: 부모 체인으로 터미널(셸 pid 또는 foreground pid)에 연결", () => {
  const ppid = new Map([[1, 0], [10, 1], [11, 10], [12, 11], [20, 1], [21, 20], [30, 1], [31, 30], [40, 1], [41, 40]]);
  const terminals = [
    term("t1", 10, null),
    term("t2", 20, 21), // foreground pid가 도구 프로세스 자체
    term("t3", 30, null, {}), // 라벨 없음: 화면 밖
    term("m/t7", 40, null), // 원격
    term("t5", 1, null), // pid 1은 건너뜀(루트)
  ];
  const procs = [
    { tool: "claude", pid: 12, id: "a" },
    { tool: "codex", pid: 21, id: "b" },
    { tool: "agy", pid: 31, id: "c" },
    { tool: "claude", pid: 41, id: "d" },
    { tool: "claude", pid: 777, id: "e" }, // ps에 없음
  ];
  const map = mapRunning(terminals, procs, ppid);
  assert.deepEqual([...map], [["claude:a", "t1"], ["codex:b", "t2"]]);
});

test("mapRunning: 32단계를 넘는 조상은 찾지 않는다", () => {
  const ppid = new Map([[1, 0]]);
  for (let pid = 100; pid < 140; pid++) ppid.set(pid, pid === 100 ? 1 : pid - 1);
  const proc = (pid) => ({ tool: "claude", pid, id: "x" });
  // 130은 100까지 30단계, 139는 39단계
  assert.equal(mapRunning([term("t1", 100, null)], [proc(130)], ppid).get("claude:x"), "t1");
  assert.equal(mapRunning([term("t1", 100, null)], [proc(139)], ppid).size, 0);
});

// ---------------------------------------------------------------------------
// 목록, space 선택, 포맷

test("buildRows: 최근순, 실행 중 표시, 저장 기록 없는 실행 중 세션은 최소 행", () => {
  const items = [
    { tool: "claude", id: "a", key: "claude:a", title: "A", cwd: "/x", mtime: 1000 },
    { tool: "codex", id: "b", key: "codex:b", title: "B", cwd: null, mtime: 3000 },
    { tool: "claude", id: "a", key: "claude:a", title: "중복", cwd: "/x", mtime: 5 },
  ];
  const running = new Map([["claude:a", "t1"], ["claude:old", "t2"]]);
  const terminals = [term("t1", 1, null), { ...term("t2", 2, null), title: "✳ 오래된 세션", foreground: { cwd: "/old/dir/", pid: 2 }, status_ms: 4000, created_ms: 100 }];
  const rows = buildRows(items, running, terminals, 9000);
  assert.deepEqual(rows.map((r) => [r.key, r.address, r.minimal, r.title, r.cwd]), [
    ["claude:old", "t2", true, "오래된 세션", "/old/dir"],
    ["codex:b", null, false, "B", null],
    ["claude:a", "t1", false, "A", "/x"],
  ]);
  assert.equal(rows[0].id, "old");
  assert.equal(rows[0].mtime, 4000); // status_ms
  // status_ms가 없으면 created_ms, 둘 다 없으면 nowMs
  const only = (t) => buildRows([], new Map([["claude:z", "t2"]]), [{ ...term("t2", 2, null), ...t }], 9000)[0].mtime;
  assert.equal(only({ created_ms: 100 }), 100);
  assert.equal(only({ status_ms: null, created_ms: 100 }), 100);
  assert.equal(only({}), 9000);
  assert.deepEqual(buildRows([], new Map([["agy:z", "t9"]]), [], 1)[0].title, UNTITLED);
  // Herdr 사용 기록이 없으면 at은 mtime, usedAt은 null
  assert.deepEqual(rows.map((r) => [r.usedAt, r.at]), [[null, 4000], [null, 3000], [null, 1000]]);
});

test("buildRows: Herdr에서 마지막으로 쓴 시각(lastUsed)이 있으면 그것으로 정렬, 없으면 mtime", () => {
  const items = [
    { tool: "claude", id: "a", key: "claude:a", title: "A", cwd: null, mtime: 9000 }, // 에이전트가 방금 기록을 썼지만 오래전에 봄
    { tool: "codex", id: "b", key: "codex:b", title: "B", cwd: null, mtime: 1000 }, // 기록은 오래됐지만 방금 봄
    { tool: "agy", id: "c", key: "agy:c", title: "C", cwd: null, mtime: 5000 }, // 사용 기록 없음
  ];
  const rows = buildRows(items, new Map(), [], 10000, new Map([["claude:a", 2000], ["codex:b", 8000], ["claude:zz", 1]]));
  assert.deepEqual(rows.map((r) => [r.key, r.usedAt, r.at]), [["codex:b", 8000, 8000], ["agy:c", null, 5000], ["claude:a", 2000, 2000]]);
  // 최소 행에도 적용
  const min = buildRows([], new Map([["claude:z", "t2"]]), [{ ...term("t2", 2, null), status_ms: 100 }], 9000, new Map([["claude:z", 700]]));
  assert.deepEqual([min[0].mtime, min[0].at], [100, 700]);
});

test("normalizeLastUsed: 객체만, 숫자·키 형식·30일 컷", () => {
  const now = 100 * 86400000;
  const got = normalizeLastUsed({ "claude:a": now - 1, "codex:b": now - LAST_USED_MAX_AGE_MS, "agy:old": now - LAST_USED_MAX_AGE_MS - 1, "claude:s": "1", nokey: now, "claude:z": 0 }, now);
  assert.deepEqual([...got], [["claude:a", now - 1], ["codex:b", now - LAST_USED_MAX_AGE_MS]]);
  for (const v of [null, undefined, [], "x", 3]) assert.equal(normalizeLastUsed(v, now).size, 0);
});

test("mergeLastUsed: 키마다 늦은 쪽, 다른 copy의 기록 유지, 오래된 것 버림", () => {
  const now = 100 * 86400000;
  const stored = { "claude:a": now - 10, "codex:b": now - 50, "agy:old": now - LAST_USED_MAX_AGE_MS - 1 };
  const mine = new Map([["claude:a", now - 20], ["codex:b", now - 5], ["claude:new", now], ["claude:stale", 1]]);
  assert.deepEqual(mergeLastUsed(stored, mine, now), { "claude:a": now - 10, "codex:b": now - 5, "claude:new": now });
  assert.deepEqual(mergeLastUsed(undefined, new Map(), now), {});
});

test("attributeUse: 포커스 시각을 세션에 옮김(프로세스 시작 이후만, 늦을 때만)", () => {
  const lastUsed = new Map([["claude:kept", 500], ["codex:b", 900]]);
  const running = new Map([["claude:a", "t1"], ["claude:kept", "t2"], ["codex:b", "t3"], ["agy:new", "t4"], ["claude:nostart", "t5"], ["claude:nofocus", "t6"]]);
  const procs = [
    { tool: "claude", pid: 1, id: "a", started: 100 },
    { tool: "claude", pid: 2, id: "kept", started: 100 },
    { tool: "codex", pid: 3, id: "b", started: 100 },
    { tool: "agy", pid: 4, id: "new", started: 1000 }, // 터미널을 본 뒤에 시작한 세션
    { tool: "claude", pid: 5, id: "nostart", started: null },
  ];
  const focusAt = new Map([["t1", 300], ["t2", 400], ["t3", 950], ["t4", 999], ["t5", 50]]);
  const changed = attributeUse(lastUsed, running, procs, focusAt);
  assert.deepEqual(changed, ["claude:a", "codex:b", "claude:nostart"]);
  assert.deepEqual(Object.fromEntries(lastUsed), { "claude:kept": 500, "codex:b": 950, "claude:a": 300, "claude:nostart": 50 });
  // 경계: 시작 시각과 같으면 옮김. 같은 값이면 바뀌지 않음
  const lu = new Map();
  assert.deepEqual(attributeUse(lu, new Map([["agy:x", "t"]]), [{ tool: "agy", pid: 9, id: "x", started: 10 }], new Map([["t", 10]])), ["agy:x"]);
  assert.deepEqual(attributeUse(lu, new Map([["agy:x", "t"]]), [{ tool: "agy", pid: 9, id: "x", started: 10 }], new Map([["t", 10]])), []);
});

test("fmtWhen: 오늘은 시각만, 다른 날은 날짜와 시각", () => {
  const now = new Date(2026, 11, 20, 15, 0).getTime();
  assert.equal(fmtWhen(new Date(2026, 11, 20, 9, 5).getTime(), now), "09:05");
  assert.equal(fmtWhen(new Date(2026, 11, 19, 23, 59).getTime(), now), "12월 19일 23:59");
  assert.equal(fmtWhen(new Date(2025, 11, 20, 9, 5).getTime(), now), "12월 20일 09:05");
});

test("resumeArgv", () => {
  assert.deepEqual(resumeArgv("claude", "i"), ["claude", "--resume", "i"]);
  assert.deepEqual(resumeArgv("codex", "i"), ["codex", "resume", "i"]);
  assert.deepEqual(resumeArgv("agy", "i"), ["agy", "--conversation", "i"]);
  assert.equal(resumeArgv("vim", "i"), null);
});

test("fmtAge 경계", () => {
  const cases = [[0, "<1m"], [-5, "<1m"], [59_999, "<1m"], [60_000, "1m"], [42 * 60_000, "42m"], [59 * 60_000 + 59_999, "59m"],
    [3600_000, "1h"], [5 * 3600_000, "5h"], [24 * 3600_000 - 1, "23h"], [24 * 3600_000, "1d"], [3 * 86400_000 + 5, "3d"]];
  for (const [ms, want] of cases) assert.equal(fmtAge(ms), want, String(ms));
});

const sp = (id, folder, tabs, extra = {}) => ({ id, name: id, folder, machine: null, active: false, tabs: tabs.map((t) => ({ id: t })), ...extra });

test("pickSpace: folder 일치(끝 슬래시 무시) > pane cwd 일치, 활성 우선, 원격 제외, 없으면 null", () => {
  const spaces = [
    sp("s1", "/work/a/", ["t1"]),
    sp("s2", "/work/b", ["t2", "t3"]),
    sp("s3", "/work/a", ["t4"], { active: true }),
    sp("s4", "/work/a", ["t5"], { machine: "remote" }),
  ];
  const panes = [{ pane: "p1", tab: "t3", cwd: "/work/a" }, { pane: "p2", tab: "t5", cwd: "/work/c" }];
  assert.equal(pickSpace(spaces, panes, "/work/a").id, "s3"); // 후보 s1, s3, s2(pane) 중 활성
  assert.equal(pickSpace(spaces.map((s) => ({ ...s, active: false })), panes, "/work/a/").id, "s1"); // 활성이 없으면 첫 번째
  assert.equal(pickSpace(spaces, panes, "/work/b").id, "s2");
  // folder는 다르지만 pane의 cwd가 같은 경우
  assert.equal(pickSpace([sp("s2", "/other", ["t3"])], panes, "/work/a").id, "s2");
  assert.equal(pickSpace(spaces, panes, "/work/c"), null); // t5의 space는 원격
  assert.equal(pickSpace(spaces, panes, "/nowhere"), null);
  assert.equal(pickSpace(spaces, panes, null), null);
  assert.equal(pickSpace([], [], "/x"), null);
});

test("folderLabel·placeLabel·clickHint·cleanTitle", () => {
  assert.equal(folderLabel("/Users/x", "/Users/x/"), "~");
  assert.equal(folderLabel("/Users/x/Projects/x/", "/Users/x"), "x");
  assert.equal(folderLabel(null, "/Users/x"), "");
  assert.equal(folderLabel("/", "/Users/x"), "/");
  assert.equal(placeLabel("/a/b", "/h", "내 space"), "내 space");
  assert.equal(placeLabel("/a/b", "/h", ""), "b");
  assert.equal(clickHint(true, "x"), "클릭: 실행 중인 터미널로 이동");
  assert.equal(clickHint(false, "내 space"), "클릭: 내 space에서 새 탭으로 이어서 열기");
  assert.equal(clickHint(false, ""), "클릭: 현재 space에서 새 탭으로 이어서 열기");
  assert.equal(cleanTitle("  a \n\t b  "), "a b");
  assert.equal(cleanTitle("x".repeat(500)).length, 200);
  assert.equal(cleanTitle(null), "");
});

// ---------------------------------------------------------------------------
// 레이아웃에서 보이는가

const blk = (id, mod) => ({ id, type: "block", content: { mod } });
const panelTree = (panelExtra, active) => ({
  id: "root", type: "column", children: [
    { id: "tabs", type: "block", content: { mod: "hee-tab-bar" } },
    { id: "panel", type: "column", ...panelExtra, children: [
      { id: "panel-body", type: "stack", ...(active ? { active } : {}), children: [blk("files", "files"), blk("graph", "git-graph"), blk("sessions", "ai-sessions")] },
    ] },
  ],
});

test("isModShown: stack은 active 자식만, active가 없으면 첫 자식", () => {
  assert.equal(isModShown(panelTree({}, "sessions"), "ai-sessions"), true);
  assert.equal(isModShown(panelTree({}, "files"), "ai-sessions"), false); // 비활성 탭
  assert.equal(isModShown(panelTree({}, undefined), "ai-sessions"), false); // 첫 자식은 files
  assert.equal(isModShown(panelTree({}, undefined), "files"), true);
  assert.equal(isModShown(panelTree({}, "nope"), "files"), true); // 없는 active id는 첫 자식
});

test("isModShown: hidden 노드 아래는 안 보임", () => {
  assert.equal(isModShown(panelTree({ hidden: true }, "sessions"), "ai-sessions"), false);
  assert.equal(isModShown(panelTree({ hidden: false }, "sessions"), "ai-sessions"), true);
  const t = panelTree({}, "sessions");
  t.children[1].children[0].children[2].hidden = true;
  assert.equal(isModShown(t, "ai-sessions"), false);
});

test("isModShown: 사이드바 등에 직접 배치하면 보이고, 레이아웃에 없으면 false", () => {
  const side = { id: "root", type: "row", children: [{ id: "sidebar-lists", type: "column", children: [blk("sessions", "ai-sessions")] }, blk("work", "x")] };
  assert.equal(isModShown(side, "ai-sessions"), true);
  assert.equal(isModShown(side, "files"), false);
  assert.equal(isModShown(panelTree({}, "sessions"), "mem-bar"), false);
  assert.equal(isModShown(null, "ai-sessions"), false);
  assert.equal(isModShown(undefined, "ai-sessions"), false);
  assert.equal(isModShown({ id: "x", type: "block" }, "ai-sessions"), false);
});

// ---------------------------------------------------------------------------
// 필터와 시각

const F = (over = {}) => ({ tools: [], status: "all", period: "1w", currentSpace: false, ...over });

test("normalizeFilters: 무엇이 와도 완전한 객체, 잘못된 값은 기본값", () => {
  assert.deepEqual(DEFAULT_FILTERS, F());
  for (const v of [undefined, null, "running", 3, true, {}, []]) assert.deepEqual(normalizeFilters(v), F());
  assert.deepEqual(normalizeFilters({ tools: "claude", status: "x", period: 7, currentSpace: "yes" }), F());
  assert.deepEqual(normalizeFilters({ status: "running", period: "24h", currentSpace: true }), F({ status: "running", period: "24h", currentSpace: true }));
  assert.deepEqual(normalizeFilters({ status: "ended", period: "all" }), F({ status: "ended", period: "all" }));
  // 반환값은 매번 새 객체라 기본값 상수를 오염시키지 않는다.
  normalizeFilters(undefined).tools.push("claude");
  assert.deepEqual(DEFAULT_FILTERS.tools, []);
});

test("normalizeFilters: tools는 TOOLS key만, 중복 제거, TOOLS 순서", () => {
  assert.deepEqual(normalizeFilters({ tools: ["agy", "x", "claude", "agy", 3, "codex"] }).tools, ["claude", "codex", "agy"]);
  assert.deepEqual(normalizeFilters({ tools: ["codex", "codex"] }).tools, ["codex"]);
  assert.deepEqual(normalizeFilters({ tools: ["running", "today"] }).tools, []);
});

test("normalizeFilters: 예전 배열 형식 이전", () => {
  assert.deepEqual(normalizeFilters(["claude", "running", "today", "currentSpace"]), F({ tools: ["claude"], status: "running", currentSpace: true }));
  assert.deepEqual(normalizeFilters(["notRunning"]), F({ status: "ended" }));
  assert.deepEqual(normalizeFilters(["notRunning", "running"]), F({ status: "ended" }));
  assert.deepEqual(normalizeFilters(["running", "notRunning"]), F({ status: "running" }));
  assert.deepEqual(normalizeFilters(["today"]), F());
  assert.deepEqual(normalizeFilters(["agy", "x", "codex", "agy"]), F({ tools: ["codex", "agy"] }));
});

test("toggleTool·setFilter: 새 객체를 돌려주고 잘못된 값은 무시", () => {
  assert.deepEqual(toggleTool(undefined, "codex"), F({ tools: ["codex"] }));
  assert.deepEqual(toggleTool(F({ tools: ["codex"] }), "claude"), F({ tools: ["claude", "codex"] }));
  assert.deepEqual(toggleTool(F({ tools: ["claude", "codex"] }), "claude"), F({ tools: ["codex"] }));
  assert.deepEqual(toggleTool(F(), "bogus"), F());
  assert.deepEqual(setFilter(F({ tools: ["agy"] }), { status: "ended" }), F({ tools: ["agy"], status: "ended" }));
  assert.deepEqual(setFilter(F(), { period: "72h", currentSpace: true }), F({ period: "72h", currentSpace: true }));
  assert.deepEqual(setFilter(F({ period: "all" }), { period: "bogus" }), F());
});

test("activeFilterCount: 기본값과 다른 조건 수", () => {
  assert.equal(activeFilterCount(undefined), 0);
  assert.equal(activeFilterCount(F()), 0);
  assert.equal(activeFilterCount(F({ tools: ["claude", "agy"] })), 2);
  assert.equal(activeFilterCount(F({ status: "running" })), 1);
  assert.equal(activeFilterCount(F({ period: "1w" })), 0);
  assert.equal(activeFilterCount(F({ period: "all" })), 1);
  assert.equal(activeFilterCount(F({ currentSpace: true })), 1);
  assert.equal(activeFilterCount(F({ tools: ["claude", "codex", "agy"], status: "ended", period: "24h", currentSpace: true })), 6);
  assert.equal(activeFilterCount(["claude", "today", "running"]), 2); // 예전 형식도 센다(today는 버려짐)
});

test("applyFilters: 서비스 OR, 상태, 기간(경계 포함), 현재 space, 조합 AND", () => {
  const now = new Date(2026, 11, 8, 15, 30).getTime();
  const H = 3600000;
  const rows = [
    { key: "a", tool: "claude", address: "t1", mtime: now - 1000 },
    { key: "b", tool: "codex", address: null, mtime: now - 24 * H },
    { key: "c", tool: "claude", address: null, mtime: now - 24 * H - 1 },
    { key: "d", tool: "agy", address: "t2", mtime: now - 72 * H },
    { key: "e", tool: "codex", address: null, mtime: now - 7 * 24 * H },
    { key: "f", tool: "agy", address: null, mtime: now - 7 * 24 * H - 1 },
    { key: "g", tool: "claude", address: "t3", mtime: now - 20 * 24 * H },
  ];
  const spaces = { a: "s1", b: "s2", c: "s1", d: "s1", e: "s1", f: "s1", g: "s2" };
  const ctx = { now, spaceOf: (r) => spaces[r.key], activeSpaceId: "s1" };
  const keys = (f) => applyFilters(rows, f, ctx).map((r) => r.key);
  // 기본값(기간 1w): 7일 경계는 포함, 그보다 오래된 것은 제외
  assert.deepEqual(keys(undefined), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(keys(F({ period: "all" })), ["a", "b", "c", "d", "e", "f", "g"]);
  // 기간: 24h(경계 포함), 72h, 1w, all. 실행 중 세션도 같은 기준
  assert.deepEqual(keys(F({ period: "24h" })), ["a", "b"]);
  assert.deepEqual(keys(F({ period: "72h" })), ["a", "b", "c", "d"]);
  assert.deepEqual(keys(F({ period: "1w" })), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(PERIOD_OPTIONS.map((o) => o.label), ["~24h", "~72h", "~1w", "all"]);
  // 상태 셋
  assert.deepEqual(keys(F({ period: "all", status: "running" })), ["a", "d", "g"]);
  assert.deepEqual(keys(F({ period: "all", status: "ended" })), ["b", "c", "e", "f"]);
  assert.deepEqual(keys(F({ period: "all", status: "all" })), ["a", "b", "c", "d", "e", "f", "g"]);
  // 서비스: 하나, 둘(OR), 해당 서비스가 없으면 빈 목록
  assert.deepEqual(keys(F({ period: "all", tools: ["claude"] })), ["a", "c", "g"]);
  assert.deepEqual(keys(F({ period: "all", tools: ["claude", "codex"] })), ["a", "b", "c", "e", "g"]);
  assert.deepEqual(applyFilters(rows.filter((r) => r.tool !== "agy"), F({ tools: ["agy"] }), ctx), []);
  // 현재 space
  assert.deepEqual(keys(F({ period: "all", currentSpace: true })), ["a", "c", "d", "e", "f"]);
  assert.deepEqual(applyFilters(rows, F({ currentSpace: true }), { ...ctx, activeSpaceId: null }), []);
  // 조합(AND)
  assert.deepEqual(keys(F({ tools: ["claude", "agy"], status: "running", period: "72h", currentSpace: true })), ["a", "d"]);
  assert.deepEqual(keys(F({ tools: ["codex"], status: "ended", period: "24h", currentSpace: true })), []);
  assert.deepEqual(keys(F({ tools: ["claude"], status: "ended", period: "72h" })), ["c"]);
  // 기간은 at(Herdr에서 마지막으로 쓴 시각)이 있으면 그것으로 판단
  const used = [{ key: "u", tool: "claude", address: null, mtime: now, at: now - 25 * H }, { key: "v", tool: "claude", address: null, mtime: now - 30 * H, at: now - 1 }];
  assert.deepEqual(applyFilters(used, F({ period: "24h" }), ctx).map((r) => r.key), ["v"]);
  // 예전 배열 형식과 잘못된 값도 안전
  assert.deepEqual(keys(["running", "today"]), ["a", "d"]);
  assert.deepEqual(keys("bogus"), ["a", "b", "c", "d", "e"]);
});

test("fmtClock: 로컬 시각 두 자리 24시간", () => {
  assert.equal(fmtClock(new Date(2026, 11, 8, 3, 5, 9).getTime()), "03:05");
  assert.equal(fmtClock(new Date(2026, 11, 8, 23, 59, 1).getTime(), true), "23:59:01");
  assert.equal(fmtClock(new Date(2026, 11, 8, 0, 0, 0).getTime(), true), "00:00:00");
});

test("menuHeight: 제목 4줄 + 서비스 아이콘 줄 + 세그먼트 2줄 + 항목 2줄(현재 space, 초기화) + 구분선 4개 + 여백", () => {
  assert.equal(menuDividers(), 4);
  assert.equal(menuHeight(), MENU.pad * 2 + MENU.title * 4 + MENU.icons + MENU.seg * 2 + MENU.item * 2 + MENU.divider * 4);
  assert.equal(menuHeight(), 16 + 80 + 32 + 56 + 52 + 36);
  assert.equal(menuHeight(), 272);
  assert.equal(MENU.width, 192);
});
