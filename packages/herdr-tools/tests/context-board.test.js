import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  STATE_REL, MIN_GAP_MS, KEEP_DAYS, PAUSED_KEY, TICK_KEY, REQUEST_KEY,
  CLAUDE_TURNS_SCRIPT, CODEX_TURNS_SCRIPT, AGY_TURNS_SCRIPT, SUMMARIZE_SCRIPT, WRITE_SCRIPT, LIST_SCRIPT, PRUNE_SCRIPT,
  SUMMARY_SCHEMA, SYSTEM_PROMPT, USER_PROMPT,
  parseTurns, buildDigest, parseSummary, detectTurnEnds, planRun, summaryFile, makeRecord, parseSummaries, invertRunning, waitingRows, workingRows, openGroups, isBlockShown, sessionId,
} from "../mods/context-board/logic.js";

const JQ = "/usr/bin/jq";
const SQLITE = "/usr/bin/sqlite3";
const HAS_JQ = fs.existsSync(JQ);
const HAS_SQLITE = fs.existsSync(SQLITE);

const sh = (script, ...args) => execFileSync("/bin/sh", ["-c", script, "context-board", ...args], { encoding: "utf8", maxBuffer: 16 << 20 });
const jl = (...objs) => objs.map((o) => (typeof o === "string" ? o : JSON.stringify(o))).join("\n") + "\n";

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "context-board-"));
  const write = (rel, text) => {
    const p = path.join(home, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p;
  };
  return { home, write, rm: () => fs.rmSync(home, { recursive: true, force: true }) };
}

const ID = (n) => `${String(n).repeat(8)}-1111-4222-8333-${String(n).repeat(12)}`;
const CLAUDE_DIR = ".claude/projects/-Users-x-proj";
const turnsOf = (out) => parseTurns(out).turns;

// ---------------------------------------------------------------------------
// 발췌 스크립트: Claude

test("Claude 발췌: 텍스트만 추출하고 래퍼·메타·사이드체인·도구 줄은 뺀다", { skip: !HAS_JQ }, () => {
  const { home, write, rm } = makeHome();
  try {
    const long = "가".repeat(1600);
    const file = write(`${CLAUDE_DIR}/${ID(1)}.jsonl`, jl(
      { type: "user", cwd: "/Users/x/proj", message: { role: "user", content: "문자열 본문" } },
      { type: "assistant", message: { role: "assistant", content: [
        { type: "thinking", thinking: "속으로 생각" },
        { type: "text", text: "첫 답변" },
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
        { type: "text", text: "이어지는 답변" },
      ] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "결과" }] } },
      { type: "user", message: { role: "user", content: [{ type: "text", text: "배열 본문" }] } },
      { type: "user", isMeta: true, message: { role: "user", content: "메타 줄" } },
      { type: "assistant", isSidechain: true, message: { role: "assistant", content: "사이드체인" } },
      { type: "user", message: { role: "user", content: "<command-name>/clear</command-name>" } },
      { type: "api-request-blob", message: { role: "user", content: "요청 덩어리" } },
      { type: "assistant", message: { role: "assistant", content: long } },
      "깨진 줄 {{{",
      { type: "ai-title", aiTitle: "AI 제목" },
    ));
    const out = sh(CLAUDE_TURNS_SCRIPT, home, ID(1));
    const r = parseTurns(out);
    assert.equal(r.path, file);
    assert.ok(Math.abs(r.mtime - Date.now()) < 60000);
    assert.equal(r.cwd, "/Users/x/proj");
    assert.equal(r.title, "AI 제목");
    assert.deepEqual(r.turns.slice(0, 3), [
      { role: "user", text: "문자열 본문" },
      { role: "assistant", text: "첫 답변\n이어지는 답변" },
      { role: "user", text: "배열 본문" },
    ]);
    assert.equal(r.turns.length, 4);
    // 1500자로 자른다.
    assert.equal(r.turns[3].role, "assistant");
    assert.equal([...r.turns[3].text].length, 1500);
  } finally { rm(); }
});

test("Claude 발췌: 제목은 customTitle이 aiTitle보다 우선하고 마지막 값을 쓴다", { skip: !HAS_JQ }, () => {
  const { home, write, rm } = makeHome();
  try {
    write(`${CLAUDE_DIR}/${ID(1)}.jsonl`, jl(
      { type: "user", cwd: "/Users/x/proj", message: { role: "user", content: "질문" } },
      { type: "custom-title", customTitle: "처음 제목" },
      { type: "ai-title", aiTitle: "AI 제목" },
      { type: "custom-title", customTitle: '고친 "따옴표" 제목' },
      { type: "ai-title", aiTitle: "나중 AI 제목" },
      { type: "user", cwd: "/Users/x/other", message: { role: "user", content: "다음" } },
    ));
    write(`${CLAUDE_DIR}/${ID(2)}.jsonl`, jl(
      { type: "user", message: { role: "user", content: "질문" } },
      { type: "ai-title", aiTitle: "옛 제목" },
      { type: "ai-title", aiTitle: "마지막 AI 제목" },
    ));
    write(`${CLAUDE_DIR}/${ID(3)}.jsonl`, jl({ type: "user", message: { role: "user", content: "제목도 cwd도 없음" } }));
    const a = parseTurns(sh(CLAUDE_TURNS_SCRIPT, home, ID(1)));
    assert.equal(a.title, '고친 "따옴표" 제목');
    assert.equal(a.cwd, "/Users/x/proj"); // 첫 값
    assert.equal(parseTurns(sh(CLAUDE_TURNS_SCRIPT, home, ID(2))).title, "마지막 AI 제목");
    const c = parseTurns(sh(CLAUDE_TURNS_SCRIPT, home, ID(3)));
    assert.equal(c.cwd, null);
    assert.equal(c.title, "");
  } finally { rm(); }
});

test("Claude 발췌: 없는 id와 이상한 id는 빈 출력, 종료코드 0", { skip: !HAS_JQ }, () => {
  const { home, write, rm } = makeHome();
  try {
    write(`${CLAUDE_DIR}/${ID(1)}.jsonl`, jl({ type: "user", message: { role: "user", content: "x" } }));
    assert.equal(sh(CLAUDE_TURNS_SCRIPT, home, ID(9)), "");
    assert.equal(parseTurns(sh(CLAUDE_TURNS_SCRIPT, home, ID(9))), null);
    for (const bad of ["", "*", "../x", "a b", "a;b", "$(x)"]) assert.equal(sh(CLAUDE_TURNS_SCRIPT, home, bad), "");
    assert.equal(sh(CLAUDE_TURNS_SCRIPT, path.join(home, "none"), ID(1)), "");
  } finally { rm(); }
});

test("jq가 없으면 Claude·Codex 발췌 스크립트는 종료코드 3으로 끝낸다(스크립트 확인)", () => {
  for (const s of [CLAUDE_TURNS_SCRIPT, CODEX_TURNS_SCRIPT]) {
    assert.match(s, /JQ=\/usr\/bin\/jq/);
    assert.match(s, /\[ -x "\$JQ" \] \|\| exit 3/);
  }
  assert.doesNotMatch(AGY_TURNS_SCRIPT, /exit 3/);
});

// ---------------------------------------------------------------------------
// 발췌 스크립트: Codex

const codexMeta = (id, cwd) => ({ timestamp: "2026-12-08T01:00:00.000Z", type: "session_meta", payload: { id, cwd, source: "cli", thread_source: "user" } });
const codexMsg = (role, text, kind) => ({ type: "response_item", payload: { type: "message", role, content: [{ type: kind ?? (role === "user" ? "input_text" : "output_text"), text }] } });
const CODEX_ID = "0000000a-aaaa-4bbb-8ccc-dddddddddddd";
const codexRel = (id) => `.codex/sessions/2026/12/08/rollout-2026-12-08T10-00-01-${id}.jsonl`;

test("Codex 발췌: user·assistant만, #·< 시작 사용자 본문 제외, session_index 제목, cwd", { skip: !HAS_JQ }, () => {
  const { home, write, rm } = makeHome();
  try {
    const file = write(codexRel(CODEX_ID), jl(
      codexMeta(CODEX_ID, "/Users/x/proj"),
      codexMsg("user", "# AGENTS.md instructions for /Users/x/proj"),
      codexMsg("user", "<environment_context>cwd</environment_context>"),
      { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "개발자 지침" }] } },
      { type: "response_item", payload: { type: "reasoning", summary: [] } },
      { type: "response_item", payload: { type: "function_call", name: "shell", arguments: "{}" } },
      { type: "event_msg", payload: { type: "agent_message", message: "이벤트" } },
      codexMsg("user", "이 버그를 고쳐 주세요"),
      codexMsg("assistant", "고치겠습니다"),
      { type: "response_item", payload: { type: "message", role: "user", content: [
        { type: "input_text", text: "# 지침 조각" },
        { type: "input_text", text: "실제 질문" },
      ] } },
      codexMsg("assistant", "나" .repeat(1600)),
    ));
    write(".codex/session_index.jsonl", jl(
      { id: CODEX_ID, thread_name: "처음 이름", updated_at: "2026-12-08T01:00:00Z" },
      { id: "0000000b-aaaa-4bbb-8ccc-dddddddddddd", thread_name: "다른 세션" },
      { id: CODEX_ID, thread_name: "나중 이름", updated_at: "2026-12-08T02:00:00Z" },
    ));
    const r = parseTurns(sh(CODEX_TURNS_SCRIPT, home, CODEX_ID));
    assert.equal(r.path, file);
    assert.equal(r.cwd, "/Users/x/proj");
    assert.equal(r.title, "나중 이름");
    assert.deepEqual(r.turns.slice(0, 3), [
      { role: "user", text: "이 버그를 고쳐 주세요" },
      { role: "assistant", text: "고치겠습니다" },
      { role: "user", text: "실제 질문" },
    ]);
    assert.equal(r.turns.length, 4);
    assert.equal([...r.turns[3].text].length, 1500);
  } finally { rm(); }
});

test("Codex 발췌: session_index가 없으면 제목 없음, 없는 id는 빈 출력", { skip: !HAS_JQ }, () => {
  const { home, write, rm } = makeHome();
  try {
    write(codexRel(CODEX_ID), jl(codexMeta(CODEX_ID, "/Users/x/proj"), codexMsg("user", "질문")));
    const r = parseTurns(sh(CODEX_TURNS_SCRIPT, home, CODEX_ID));
    assert.equal(r.title, "");
    assert.equal(r.turns.length, 1);
    assert.equal(sh(CODEX_TURNS_SCRIPT, home, "0000000c-aaaa-4bbb-8ccc-dddddddddddd"), "");
    for (const bad of ["", "*", "../x", "a;b"]) assert.equal(sh(CODEX_TURNS_SCRIPT, home, bad), "");
  } finally { rm(); }
});

// ---------------------------------------------------------------------------
// 발췌 스크립트: agy

const AGY_ID = "12345678-1234-4234-8234-123456789abc";

function makeAgyDb(home) {
  const dir = path.join(home, ".gemini/antigravity-cli");
  fs.mkdirSync(dir, { recursive: true });
  const db = path.join(dir, "conversation_summaries.db");
  const sql = `
create table conversation_summaries (conversation_id text primary key, title text not null default '', preview text not null default '', last_modified_time datetime not null, workspace_uris text not null);
create virtual table conversations_fts using fts5(conversation_id unindexed, chunk_index unindexed, user_body, agent_body);
insert into conversation_summaries values ('${AGY_ID}', '에이전트 제목', '미리보기', '2026-12-08 01:02:03', '["file:///Users/x/my%20proj"]');
insert into conversation_summaries values ('aaaaaaaa-1234-4234-8234-123456789abc', '', '제목 대신 미리보기', '2026-12-08 01:02:03', '[]');
insert into conversations_fts values ('${AGY_ID}', 1, '두 번째 질문', '두 번째 답변');
insert into conversations_fts values ('${AGY_ID}', 0, '첫 질문', '첫 답변' || char(10) || '여러 줄');
insert into conversations_fts values ('${AGY_ID}', 2, '', '질문 없는 청크의 답변');
insert into conversations_fts values ('${AGY_ID}', 3, '${"다".repeat(1600)}', '');
insert into conversations_fts values ('aaaaaaaa-1234-4234-8234-123456789abc', 0, '다른 대화 질문', '다른 대화 답변');
`;
  execFileSync(SQLITE, [db], { input: sql });
  return db;
}

test("agy 발췌: DB에서 메타와 발화를 chunk 순으로 읽는다", { skip: !HAS_SQLITE }, () => {
  const { home, rm } = makeHome();
  try {
    const db = makeAgyDb(home);
    const r = parseTurns(sh(AGY_TURNS_SCRIPT, home, AGY_ID));
    assert.ok(r.path === db || r.path.endsWith("conversation_summaries.db"));
    assert.equal(r.mtime, Date.UTC(2026, 11, 8, 1, 2, 3));
    assert.equal(r.cwd, "/Users/x/my proj");
    assert.equal(r.title, "에이전트 제목");
    assert.deepEqual(r.turns.slice(0, 5), [
      { role: "user", text: "첫 질문" },
      { role: "assistant", text: "첫 답변\n여러 줄" },
      { role: "user", text: "두 번째 질문" },
      { role: "assistant", text: "두 번째 답변" },
      { role: "assistant", text: "질문 없는 청크의 답변" },
    ]);
    assert.equal(r.turns.length, 6);
    assert.equal([...r.turns[5].text].length, 1500);
    // 제목이 비면 preview, 작업 폴더가 없으면 cwd는 null.
    const other = parseTurns(sh(AGY_TURNS_SCRIPT, home, "aaaaaaaa-1234-4234-8234-123456789abc"));
    assert.equal(other.title, "제목 대신 미리보기");
    assert.equal(other.cwd, null);
    assert.deepEqual(other.turns, [{ role: "user", text: "다른 대화 질문" }, { role: "assistant", text: "다른 대화 답변" }]);
  } finally { rm(); }
});

test("agy 발췌: UUID 형식이 아닌 id와 없는 id는 빈 출력, DB가 없어도 종료코드 0", { skip: !HAS_SQLITE }, () => {
  const { home, rm } = makeHome();
  try {
    makeAgyDb(home);
    for (const bad of ["", "x", `${AGY_ID}' or '1'='1`, `${AGY_ID.slice(0, -1)};`, "../../etc/passwd"]) {
      assert.equal(sh(AGY_TURNS_SCRIPT, home, bad), "", `id=${bad}`);
    }
    assert.equal(sh(AGY_TURNS_SCRIPT, home, "bbbbbbbb-1234-4234-8234-123456789abc"), "");
    const empty = makeHome();
    try {
      assert.equal(sh(AGY_TURNS_SCRIPT, empty.home, AGY_ID), "");
    } finally { empty.rm(); }
  } finally { rm(); }
});

// ---------------------------------------------------------------------------
// parseTurns, buildDigest

test("parseTurns: 줄 형식을 해석하고 이상한 줄은 건너뛴다", () => {
  const out = [
    "@@ 1700000000 /tmp/a b.jsonl",
    'c "/Users/x/proj"',
    'c "/Users/x/other"',
    't "제목   입니다"',
    'm ["user","질문"]',
    'm ["assistant","답변"]',
    'm ["system","무시"]',
    'm ["user",""]',
    'm 깨짐',
    'x ["user","모르는 종류"]',
  ].join("\n");
  assert.deepEqual(parseTurns(out), {
    path: "/tmp/a b.jsonl", mtime: 1700000000000, cwd: "/Users/x/proj", title: "제목 입니다",
    turns: [{ role: "user", text: "질문" }, { role: "assistant", text: "답변" }],
  });
  assert.equal(parseTurns(""), null);
  assert.equal(parseTurns(undefined), null);
  assert.equal(parseTurns("c \"/x\"\nm [\"user\",\"a\"]"), null);
  // agy는 cwd가 file:// URI일 수 있다.
  assert.equal(parseTurns('@@ 1 /db\nc "file:///Users/x/my%20proj"').cwd, "/Users/x/my proj");
});

const mk = (n, startRole = "user") => Array.from({ length: n }, (_, i) => ({ role: (i % 2 === 0) === (startRole === "user") ? "user" : "assistant", text: `발화 ${i}` }));

test("buildDigest: 짧으면 전부, 줄 형식은 [role] 본문", () => {
  const turns = [{ role: "user", text: "안녕\n하세요" }, { role: "assistant", text: "네" }];
  assert.equal(buildDigest(turns), "[user] 안녕 하세요\n[assistant] 네");
  assert.equal(buildDigest([]), "");
  assert.equal(buildDigest(undefined), "");
});

test("buildDigest: head와 tail이 겹치지 않게 합치고 빠진 구간에 [...]를 넣는다", () => {
  const turns = mk(40);
  const lines = buildDigest(turns).split("\n");
  // 처음 사용자 발화 3개(0, 2, 4), 생략, 마지막 12개(28-39)
  assert.deepEqual(lines.slice(0, 3), ["[user] 발화 0", "[user] 발화 2", "[user] 발화 4"]);
  assert.equal(lines[3], "[...]");
  assert.equal(lines[4], "[user] 발화 28");
  assert.equal(lines.at(-1), "[assistant] 발화 39");
  assert.equal(lines.length, 3 + 1 + 12);
  // 겹치면 중복 없이, 생략 표시도 없다.
  const near = buildDigest(mk(14)).split("\n");
  assert.equal(near.length, 13); // 발화 1(head 사이에 건너뛴 답변)만 빠진다
  assert.ok(!near.includes("[...]"));
  assert.equal(new Set(near).size, near.length);
  // head 바로 뒤가 tail이면 [...]가 없다: 0,2,4 와 5-16 (인덱스 5가 이어짐)
  const adj = buildDigest(mk(17)).split("\n");
  assert.ok(!adj.includes("[...]"));
  assert.equal(adj.length, 15);
  // 옵션
  assert.equal(buildDigest(mk(40), { head: 1, tail: 2 }), "[user] 발화 0\n[...]\n[user] 발화 38\n[assistant] 발화 39");
});

test("buildDigest: 사용자 발화가 없으면 tail만", () => {
  const turns = mk(30, "assistant").filter((t) => t.role === "assistant");
  const lines = buildDigest(turns, { tail: 3 }).split("\n");
  assert.deepEqual(lines, ["[assistant] 발화 24", "[assistant] 발화 26", "[assistant] 발화 28"]);
});

test("buildDigest: max를 넘으면 오래된 쪽부터 덜어내되 첫 사용자 발화는 남긴다", () => {
  const turns = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 === 0 ? "user" : "assistant", text: `${i}번 ` + "가".repeat(200) }));
  const out = buildDigest(turns, { max: 1500 });
  assert.ok(out.length <= 1500, `길이 ${out.length}`);
  const lines = out.split("\n");
  assert.ok(lines[0].startsWith("[user] 0번"));
  assert.equal(lines[1], "[...]");
  assert.ok(lines.at(-1).startsWith("[assistant] 19번"), "가장 최근 발화가 남는다");
  // 첫 발화가 assistant여도 첫 사용자 발화가 남는다.
  const lead = [{ role: "assistant", text: "인사" }, ...turns];
  const out2 = buildDigest(lead, { max: 1500 });
  assert.ok(out2.length <= 1500);
  assert.ok(out2.includes("[user] 0번"));
  // 극단적으로 작은 max에서도 넘지 않는다.
  const tiny = buildDigest(turns, { max: 300 });
  assert.ok(tiny.length <= 300, `길이 ${tiny.length}`);
  assert.ok(tiny.startsWith("[user] 0번") && tiny.includes("[...]"));
});

// ---------------------------------------------------------------------------
// 요약 호출

const claudeOut = (extra = {}) => JSON.stringify({
  type: "result", is_error: false, result: "",
  structured_output: { goal: "목표", done: "한 일", next: "다음 일", ask: "" }, ...extra,
});

test("parseSummary: 정상, 공백 정리, 300자 자르기", () => {
  assert.deepEqual(parseSummary(claudeOut()), { goal: "목표", done: "한 일", next: "다음 일", ask: "" });
  const long = parseSummary(claudeOut({ structured_output: { goal: "  가\n\n나   다 ", done: "x".repeat(400), next: "n", ask: "묻는 것" } }));
  assert.equal(long.goal, "가 나 다");
  assert.equal(long.done.length, 300);
  assert.equal(long.ask, "묻는 것");
});

test("parseSummary: 오류·빈 값·문자열이 아님·깨진 JSON은 null", () => {
  assert.equal(parseSummary(claudeOut({ is_error: true })), null);
  assert.equal(parseSummary(claudeOut({ structured_output: { goal: "", done: " ", next: "", ask: "질문만 있음" } })), null);
  assert.equal(parseSummary(claudeOut({ structured_output: null })), null);
  assert.equal(parseSummary(claudeOut({ structured_output: "문자열" })), null);
  assert.equal(parseSummary(claudeOut({ structured_output: ["a"] })), null);
  assert.equal(parseSummary(JSON.stringify({ is_error: false })), null);
  assert.equal(parseSummary("{깨짐"), null);
  assert.equal(parseSummary(""), null);
  assert.equal(parseSummary(undefined), null);
  // 문자열이 아닌 값은 빈 문자열로 보고, 나머지가 있으면 통과한다.
  assert.deepEqual(parseSummary(claudeOut({ structured_output: { goal: 5, done: "한 일", next: null, ask: {} } })), { goal: "", done: "한 일", next: "", ask: "" });
});

test("SYSTEM_PROMPT와 SUMMARY_SCHEMA: 요구한 내용이 들어 있다", () => {
  const schema = JSON.parse(SUMMARY_SCHEMA);
  assert.deepEqual(schema.required, ["goal", "done", "next", "ask"]);
  for (const k of ["goal", "done", "next", "ask"]) assert.equal(schema.properties[k].type, "string");
  assert.match(SYSTEM_PROMPT, /도구를 쓰지 말고/);
  assert.match(SYSTEM_PROMPT, /80자 이내/);
  assert.match(SYSTEM_PROMPT, /빈 문자열/);
  assert.ok(USER_PROMPT.length > 0);
});

function fakeClaude(dir, output) {
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const argsFile = path.join(dir, "args.txt");
  const stdinFile = path.join(dir, "stdin.txt");
  const outFile = path.join(dir, "out.json");
  fs.writeFileSync(outFile, output);
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh
: > "${argsFile}"
for a in "$@"; do printf '%s\\n' "$a" >> "${argsFile}"; done
cat > "${stdinFile}"
echo 'plugin warning' >&2
cat "${outFile}"
`, { mode: 0o755 });
  return { bin, argsFile, stdinFile };
}

test("SUMMARIZE_SCRIPT: 가짜 claude에 정해진 인자를 주고 발췌를 표준 입력으로 넘긴다", () => {
  const { home, rm } = makeHome();
  try {
    const fake = fakeClaude(home, claudeOut());
    const digest = "[user] 첫 질문\n[assistant] 답변 '따옴표' $HOME `x`";
    const r = spawnSync("/bin/sh", ["-c", SUMMARIZE_SCRIPT, "context-board", digest, "시스템 프롬프트", '{"type":"object"}', "사용자 프롬프트"], {
      encoding: "utf8", env: { PATH: `${fake.bin}:/usr/bin:/bin`, HOME: home },
    });
    assert.equal(r.status, 0);
    assert.deepEqual(parseSummary(r.stdout), { goal: "목표", done: "한 일", next: "다음 일", ask: "" });
    assert.ok(!r.stdout.includes("plugin warning"), "stderr는 버린다");
    const args = fs.readFileSync(fake.argsFile, "utf8").split("\n").slice(0, -1);
    assert.deepEqual(args, [
      "-p", "사용자 프롬프트", "--model", "haiku", "--no-session-persistence", "--safe-mode", "--strict-mcp-config",
      "--system-prompt", "시스템 프롬프트", "--tools", "", "--output-format", "json", "--json-schema", '{"type":"object"}',
    ]);
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.equal(args[args.indexOf("--model") + 1], "haiku");
    assert.equal(fs.readFileSync(fake.stdinFile, "utf8"), digest);
  } finally { rm(); }
});

test("SUMMARIZE_SCRIPT: HOME의 .local/bin 에 있는 claude도 찾는다(PATH에 덧붙임)", () => {
  const { home, rm } = makeHome();
  try {
    const fake = fakeClaude(home, claudeOut());
    fs.mkdirSync(path.join(home, ".local"), { recursive: true });
    fs.renameSync(fake.bin, path.join(home, ".local/bin"));
    const r = spawnSync("/bin/sh", ["-c", SUMMARIZE_SCRIPT, "context-board", "d", "s", "{}", "u"], {
      encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home },
    });
    assert.equal(r.status, 0);
    assert.ok(parseSummary(r.stdout));
  } finally { rm(); }
});

test("SUMMARIZE_SCRIPT: claude가 없으면 종료코드 127", () => {
  const { home, rm } = makeHome();
  try {
    const r = spawnSync("/bin/sh", ["-c", SUMMARIZE_SCRIPT, "context-board", "d", "s", "{}", "u"], {
      encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: home },
    });
    assert.equal(r.status, 127);
    assert.equal(r.stdout, "");
  } finally { rm(); }
});

// ---------------------------------------------------------------------------
// 턴 종료 판정, 실행 계획

const ag = (address, status, extra = {}) => ({ address, status, title: `t-${address}`, space_name: "space", since: null, ...extra });

test("detectTurnEnds: working에서 working이 아니게 된 것만", () => {
  const prev = new Map([["t1", "working"], ["t2", "working"], ["t3", "idle"], ["t4", "working"], ["gone", "working"]]);
  const list = [ag("t1", "idle"), ag("t2", "working"), ag("t3", "working"), ag("t4", "blocked"), ag("new", "done")];
  const { next, ended } = detectTurnEnds(prev, list);
  assert.deepEqual(ended, ["t1", "t4"]);
  assert.deepEqual([...next], [["t1", "idle"], ["t2", "working"], ["t3", "working"], ["t4", "blocked"], ["new", "done"]]);
  // 같은 스냅샷으로 다시 부르면 같은 전이를 두 번 내지 않는다.
  assert.deepEqual(detectTurnEnds(next, list).ended, []);
  assert.deepEqual(detectTurnEnds(new Map(), list).ended, []);
});

test("planRun: skip, run, wait 네 경로", () => {
  const now = 1_000_000_000;
  const last = { sourceMtime: 500, summarizedAt: now - 60000 };
  // 기록이 그대로면 force여도 skip
  assert.deepEqual(planRun({ now, mtime: 500, last }), { action: "skip" });
  assert.deepEqual(planRun({ now, mtime: 500, last, force: true }), { action: "skip" });
  // 기록이 바뀌었고 간격 안이면 wait(남은 시간)
  assert.deepEqual(planRun({ now, mtime: 600, last }), { action: "wait", ms: MIN_GAP_MS - 60000 });
  // force면 run
  assert.deepEqual(planRun({ now, mtime: 600, last, force: true }), { action: "run" });
  // 간격이 지났으면 run
  assert.deepEqual(planRun({ now, mtime: 600, last: { sourceMtime: 500, summarizedAt: now - MIN_GAP_MS } }), { action: "run" });
  // 요약이 없으면 run
  assert.deepEqual(planRun({ now, mtime: 600, last: null }), { action: "run" });
  // minGapMs 지정
  assert.deepEqual(planRun({ now, mtime: 600, last, minGapMs: 1000 }), { action: "run" });
});

test("상수", () => {
  assert.equal(STATE_REL, ".local/state/hee-herdr-tools/context");
  assert.equal(MIN_GAP_MS, 180000);
  assert.equal(KEEP_DAYS, 30);
  assert.deepEqual([PAUSED_KEY, TICK_KEY, REQUEST_KEY], ["context-board.paused", "context-board.tick", "context-board.request"]);
});

// ---------------------------------------------------------------------------
// 저장

test("summaryFile: 도구-id.json, 위험한 id는 null", () => {
  assert.equal(summaryFile("/d", "claude", ID(1)), `/d/claude-${ID(1)}.json`);
  for (const bad of ["", "a/b", "a b", "../x", "a.b", "a;b", null, undefined]) assert.equal(summaryFile("/d", "claude", bad), null);
  assert.equal(summaryFile("/d", "../x", "id"), null);
});

test("WRITE_SCRIPT, LIST_SCRIPT, parseSummaries: 왕복", () => {
  const { home, rm } = makeHome();
  try {
    const dir = path.join(home, STATE_REL);
    const s = { goal: "목표", done: "한 일", next: "다음", ask: "" };
    const a = makeRecord({ tool: "claude", id: ID(1), title: "제목 A", cwd: "/Users/x/proj/", summary: s, sourceMtime: 100, now: 1000 });
    const b = makeRecord({ tool: "codex", id: ID(2), title: "제목 B", cwd: null, summary: { ...s, ask: "묻는 것\n줄바꿈" }, sourceMtime: 200, now: 2000 });
    assert.deepEqual(a, {
      tool: "claude", id: ID(1), key: `claude:${ID(1)}`, title: "제목 A", cwd: "/Users/x/proj", goal: "목표", done: "한 일", next: "다음", ask: "",
      sourceMtime: 100, summarizedAt: 1000,
    });
    // 폴더가 없어도 만든다. 임시 파일은 남지 않는다.
    sh(WRITE_SCRIPT, summaryFile(dir, a.tool, a.id), JSON.stringify(a));
    sh(WRITE_SCRIPT, summaryFile(dir, b.tool, b.id), JSON.stringify(b));
    assert.deepEqual(fs.readdirSync(dir).sort(), [`claude-${ID(1)}.json`, `codex-${ID(2)}.json`]);
    // 같은 key를 더 최근 요약으로 덮어쓴다.
    const a2 = { ...a, goal: "새 목표", summarizedAt: 3000 };
    sh(WRITE_SCRIPT, summaryFile(dir, a.tool, a.id), JSON.stringify(a2));
    // 깨진 파일과 필수 필드 없는 파일
    fs.writeFileSync(path.join(dir, "bad.json"), "{깨짐");
    fs.writeFileSync(path.join(dir, "partial.json"), JSON.stringify({ tool: "claude", id: "x" }));
    fs.writeFileSync(path.join(dir, "empty.json"), "");
    const list = parseSummaries(sh(LIST_SCRIPT, dir));
    assert.deepEqual(list.map((r) => r.key).sort(), [a.key, b.key].sort());
    assert.equal(list.find((r) => r.key === a.key).goal, "새 목표");
    assert.equal(list.find((r) => r.key === b.key).ask, "묻는 것\n줄바꿈");
    // 폴더가 없으면 빈 출력
    assert.equal(sh(LIST_SCRIPT, path.join(home, "none")), "");
  } finally { rm(); }
});

test("parseSummaries: 같은 key는 summarizedAt이 큰 것, 이상한 값은 정규화", () => {
  const base = { tool: "claude", id: "a", sourceMtime: 1, goal: "g", done: "d", next: "n", ask: "" };
  const out = [
    JSON.stringify({ ...base, summarizedAt: 10, goal: "옛" }),
    JSON.stringify({ ...base, summarizedAt: 30, goal: "최신" }),
    JSON.stringify({ ...base, summarizedAt: 20, goal: "중간" }),
    JSON.stringify({ ...base, id: "b", summarizedAt: 5, cwd: 5, title: null, ask: 7 }),
    JSON.stringify({ ...base, id: "c", summarizedAt: "x" }),
    "줄이 아님",
  ].join("\n");
  const list = parseSummaries(out);
  assert.equal(list.length, 2);
  assert.equal(list.find((r) => r.id === "a").goal, "최신");
  const b = list.find((r) => r.id === "b");
  assert.deepEqual([b.cwd, b.title, b.ask], [null, "", ""]);
  assert.deepEqual(parseSummaries(undefined), []);
});

test("PRUNE_SCRIPT: 오래된 *.json과 남은 *.tmp만 지운다", () => {
  const { home, rm } = makeHome();
  try {
    const dir = path.join(home, "ctx");
    fs.mkdirSync(dir);
    const touch = (name, ageDays) => {
      const p = path.join(dir, name);
      fs.writeFileSync(p, "{}");
      const t = Date.now() / 1000 - ageDays * 86400;
      fs.utimesSync(p, t, t);
    };
    touch("old.json", 40);
    touch("fresh.json", 1);
    touch("edge.json", 29);
    touch("left.json.tmp", 1);
    touch("writing.json.tmp", 0);
    touch("note.txt", 90);
    sh(PRUNE_SCRIPT, dir, String(KEEP_DAYS));
    assert.deepEqual(fs.readdirSync(dir).sort(), ["edge.json", "fresh.json", "note.txt", "writing.json.tmp"]);
    // 폴더가 없거나 일수가 숫자가 아니어도 오류 없이 끝낸다.
    sh(PRUNE_SCRIPT, path.join(home, "none"), "30");
    sh(PRUNE_SCRIPT, dir, "abc");
    assert.ok(fs.existsSync(path.join(dir, "edge.json")));
  } finally { rm(); }
});

// ---------------------------------------------------------------------------
// 보드 행

test("invertRunning: address -> key", () => {
  const m = invertRunning(new Map([["claude:a", "t1"], ["codex:b", "t2"], ["agy:c", "t1"]]));
  assert.equal(m.get("t1"), "claude:a");
  assert.equal(m.get("t2"), "codex:b");
  assert.equal(m.size, 2);
  assert.equal(invertRunning(undefined).size, 0);
});

test("waitingRows: blocked·done만, 오래 기다린 순(since null은 맨 뒤), line은 ask > next > 빈 문자열", () => {
  const now = 10_000_000;
  const rec = (key, over) => ({ key, title: `요약 제목 ${key}`, goal: "g", done: "d", next: "다음 일", ask: "", ...over });
  const byKey = new Map([
    ["claude:a", rec("claude:a", { ask: "승인해 주세요" })],
    ["codex:b", rec("codex:b")],
    ["agy:d", rec("agy:d", { title: "", next: "" })],
  ]);
  const keyByAddress = new Map([["t1", "claude:a"], ["t2", "codex:b"], ["t4", "agy:d"], ["t5", "claude:zzz"]]);
  const rows = waitingRows([
    ag("t1", "blocked", { since: now - 5 * 60000, space_name: "web" }),
    ag("t2", "done", { since: now - 90 * 60000 }),
    ag("t3", "working", { since: now - 999 }),
    ag("t4", "done", { since: null, title: "터미널 제목 4" }),
    ag("t5", "blocked", { since: now - 1000, title: "터미널 제목 5" }),
    ag("t6", "idle", { since: 1 }),
    ag("t7", "blocked", { since: null, title: "키 없음" }),
  ], keyByAddress, byKey, now);
  assert.deepEqual(rows.map((r) => r.address), ["t2", "t1", "t5", "t4", "t7"]);
  assert.deepEqual(rows[0], { address: "t2", status: "done", key: "codex:b", tool: "codex", title: "요약 제목 codex:b", spaceName: "space", waitedMs: 90 * 60000, line: "다음 일" });
  assert.equal(rows[1].line, "승인해 주세요");
  assert.equal(rows[1].spaceName, "web");
  // 요약이 없으면 line은 빈 문자열이고 제목은 터미널 title
  assert.deepEqual([rows[2].key, rows[2].title, rows[2].line, rows[2].waitedMs], ["claude:zzz", "터미널 제목 5", "", 1000]);
  // 요약 제목이 비면 터미널 title, 요약에 ask·next가 모두 비면 ""
  assert.deepEqual([rows[3].title, rows[3].line, rows[3].waitedMs], ["터미널 제목 4", "", null]);
  assert.deepEqual([rows[4].key, rows[4].tool, rows[4].title], [null, null, "키 없음"]);
  assert.deepEqual(waitingRows([], new Map(), new Map(), now), []);
});

test("workingRows: working만, 오래 진행한 순(since null은 맨 뒤, 동률은 address 순), rec 연결", () => {
  const now = 10_000_000;
  const rec = { key: "claude:a", title: "요약 제목", goal: "g", done: "d", next: "n", ask: "" };
  const byKey = new Map([["claude:a", rec]]);
  const keyByAddress = new Map([["t1", "claude:a"], ["t2", "codex:zzz"]]);
  const rows = workingRows([
    ag("t5", "working", { since: null, title: "키 없음 5" }),
    ag("t1", "working", { since: now - 5 * 60000, space_name: "web" }),
    ag("t2", "working", { since: now - 90 * 60000, title: "터미널 제목 2" }),
    ag("t3", "blocked", { since: 1 }),
    ag("t4", "idle", { since: 1 }),
    ag("t6", "done", { since: 1 }),
    ag("t7", "working", { since: now - 5 * 60000, title: "동률 7" }),
    ag("t0", "working", { since: null, title: "키 없음 0" }),
  ], keyByAddress, byKey, now);
  assert.deepEqual(rows.map((r) => r.address), ["t2", "t1", "t7", "t0", "t5"]);
  assert.deepEqual(rows[1], { address: "t1", key: "claude:a", tool: "claude", title: "요약 제목", spaceName: "web", elapsedMs: 5 * 60000, rec });
  // 요약이 없으면 rec null, 제목은 터미널 title
  assert.deepEqual([rows[0].key, rows[0].tool, rows[0].title, rows[0].rec, rows[0].elapsedMs], ["codex:zzz", "codex", "터미널 제목 2", null, 90 * 60000]);
  // 키가 없으면 key·tool null, since null이면 elapsedMs null
  assert.deepEqual([rows[3].key, rows[3].tool, rows[3].rec, rows[3].elapsedMs], [null, null, null, null]);
  assert.deepEqual(workingRows([], new Map(), new Map(), now), []);
  assert.deepEqual(workingRows(undefined, undefined, undefined, now), []);
});

test("openGroups: exclude에 든 터미널은 빠진다", () => {
  const r = (key, at) => ({ key, cwd: null, summarizedAt: at, title: key });
  const records = [r("claude:a", 1), r("claude:b", 2), r("codex:c", 3)];
  const addressByKey = new Map([["claude:a", "t1"], ["claude:b", "t2"], ["codex:c", "t3"]]);
  const groupOf = () => "g";
  const groups = openGroups(records, { addressByKey, groupOf, exclude: new Set(["t2", "t3"]) });
  assert.deepEqual(groups.map((g) => g.rows.map((x) => x.address)), [["t1"]]);
  assert.deepEqual(openGroups(records, { addressByKey, groupOf, exclude: new Set(["t1", "t2", "t3"]) }), []);
  // exclude가 없거나 비어 있으면 그대로
  assert.equal(openGroups(records, { addressByKey, groupOf })[0].rows.length, 3);
  assert.equal(openGroups(records, { addressByKey, groupOf, exclude: new Set() })[0].rows.length, 3);
});

test("openGroups: 실행 중인 세션만 남기고 address를 붙여 라벨로 묶는다", () => {
  const r = (key, at, cwd) => ({ key, cwd, summarizedAt: at, title: key });
  const records = [
    r("claude:a", 500, "/Users/x/web"),
    r("claude:b", 900, "/Users/x/app"),
    r("codex:c", 700, "/Users/x/web"),
    r("claude:closed", 9999, "/Users/x/web"), // 탭이 닫힌 세션: 빠진다
    r("agy:d", 100, null),
    r("codex:e", 800, "/Users/x/web"),
  ];
  const addressByKey = new Map([["claude:a", "t1"], ["claude:b", "t2"], ["codex:c", "t3"], ["agy:d", "t4"], ["codex:e", "t5"]]);
  const seen = [];
  const groups = openGroups(records, {
    addressByKey,
    groupOf: (rec, address) => { seen.push([rec.key, address]); return rec.cwd ? rec.cwd.replace(/^.*\//, "") : "기타"; },
  });
  assert.deepEqual(groups.map((g) => g.label), ["app", "web", "기타"]);
  assert.deepEqual(groups[1].rows.map((x) => [x.key, x.address]), [["codex:e", "t5"], ["codex:c", "t3"], ["claude:a", "t1"]]);
  assert.deepEqual(groups[0].rows.map((x) => x.address), ["t2"]);
  assert.equal(groups[1].rows[0].title, "codex:e", "레코드 필드는 그대로");
  assert.ok(!seen.some(([key]) => key === "claude:closed"));
  assert.deepEqual(seen.find(([key]) => key === "claude:a"), ["claude:a", "t1"]);
  // 그룹끼리는 가장 최근 레코드 순: 오래된 요약이어도 열려 있으면 보인다
  const old = openGroups([r("claude:old", 1, "/Users/x/old")], { addressByKey: new Map([["claude:old", "t9"]]), groupOf: () => "old" });
  assert.equal(old.length, 1);
  // 빈 입력
  assert.deepEqual(openGroups([], { addressByKey, groupOf: () => "x" }), []);
  assert.deepEqual(openGroups(records, { addressByKey: new Map(), groupOf: () => "x" }), []);
  assert.deepEqual(openGroups(undefined, { addressByKey: undefined, groupOf: () => "x" }), []);
});

test("isBlockShown: id로 찾고, hidden·stack의 active를 따른다", () => {
  const stack = (active, ...ids) => ({ id: "body", type: "stack", ...(active ? { active } : {}), children: ids.map((id) => ({ id, type: "block", content: { mod: "m" } })) });
  // 단순 block
  assert.equal(isBlockShown({ id: "context", type: "block" }, "context"), true);
  assert.equal(isBlockShown({ id: "context", type: "block", hidden: true }, "context"), false);
  // stack: active 자식만 보인다
  assert.equal(isBlockShown(stack("context", "files", "context"), "context"), true);
  assert.equal(isBlockShown(stack("files", "files", "context"), "context"), false);
  // active가 없으면(또는 없는 id면) 첫 자식
  assert.equal(isBlockShown(stack(null, "context", "files"), "context"), true);
  assert.equal(isBlockShown(stack(null, "files", "context"), "context"), false);
  assert.equal(isBlockShown(stack("nope", "context", "files"), "context"), true);
  // id가 없는 레이아웃, 빈 값
  assert.equal(isBlockShown(stack("files", "files"), "context"), false);
  assert.equal(isBlockShown(null, "context"), false);
  assert.equal(isBlockShown(undefined, "context"), false);
  // 중첩: hidden 패널 안이면 안 보이고, 보이는 패널의 stack active면 보인다. mod 이름이 같은 worker 블록과 구분한다.
  const tree = (hidden, active) => ({ id: "root", type: "column", children: [
    { id: "context-worker", type: "block", content: { mod: "context-board" } },
    { id: "work", type: "row", children: [{ id: "panel", type: "column", ...(hidden ? { hidden: true } : {}), children: [stack(active, "files", "context")] }] },
  ] });
  assert.equal(isBlockShown(tree(false, "context"), "context"), true);
  assert.equal(isBlockShown(tree(true, "context"), "context"), false);
  assert.equal(isBlockShown(tree(false, "files"), "context"), false);
  assert.equal(isBlockShown(tree(false, "files"), "context-worker"), true);
});

test("sessionId: 도구 접두어를 떼고, 세션을 모르는 행은 null", () => {
  assert.equal(sessionId("claude:12345678-90ab"), "12345678-90ab");
  assert.equal(sessionId("agy:a:b"), "a:b");
  for (const key of [null, undefined, "", "claude", "claude:", ":abc"]) assert.equal(sessionId(key), null);
});
