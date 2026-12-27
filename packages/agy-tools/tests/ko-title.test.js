import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "ko-title", "ko-title.py");
const hasPython = spawnSync("python3", ["--version"]).status === 0;
const CONV = "conv-test-0001";

// 가짜 agy와 가짜 ConversationService로 worker를 실행한다. 실제 agy는 부르지 않는다.
async function setup(title, response) {
  const home = mkdtempSync(join(tmpdir(), "ko-title-test-"));
  const cache = join(home, ".gemini", "antigravity-cli", "cache", "ko-title");
  const bin = join(home, ".local", "bin");
  const calls = join(home, "agy-calls");
  mkdirSync(cache, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const out = JSON.stringify({ conversation_id: "temp-conv-0001", response });
  writeFileSync(join(bin, "agy"), `#!/bin/sh\necho call >> "$HOME/agy-calls"\ncat <<'JSON'\n${out}\nJSON\n`, { mode: 0o755 });

  const state = { title, deleted: [] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const data = JSON.parse(body);
      if (req.url.endsWith("/UpdateConversation")) state.title = data.annotations.title;
      if (req.url.endsWith("/DeleteConversation")) state.deleted.push(data.conversationId);
      res.end(JSON.stringify({
        id: data.conversationId,
        annotations: { title: state.title },
        state: { summary: "Fix the login page layout" },
      }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  const env = {
    ...process.env,
    HOME: home,
    no_proxy: "127.0.0.1",
    ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${server.address().port}`,
    ANTIGRAVITY_CSRF_TOKEN: "test",
  };
  delete env.AGY_KO_TITLE_RUNNING;
  return {
    state,
    marker: join(cache, CONV),
    attempts: join(cache, `${CONV}.attempts`),
    lock: join(cache, `${CONV}.lock`),
    calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").length : 0),
    worker: () => {
      const payload = join(cache, "payload.json");
      writeFileSync(payload, JSON.stringify({ conversationId: CONV }));
      mkdirSync(join(cache, `${CONV}.lock`));
      return new Promise((resolve, reject) => {
        spawn("python3", [SCRIPT, "--worker", payload], { env }).on("error", reject).on("close", resolve);
      });
    },
    hook: (extra = {}) =>
      spawnSync("python3", [SCRIPT], {
        env: { ...env, ...extra },
        input: JSON.stringify({ conversationId: CONV }),
        encoding: "utf8",
      }),
    cleanup: () => {
      server.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test("ko-title: 영어 제목을 한국어로 바꾸고 임시 대화를 지운다", { skip: !hasPython }, async () => {
  const t = await setup("Fix login page", "로그인 화면 수정");
  try {
    await t.worker();
    assert.equal(t.state.title, "로그인 화면 수정");
    assert.deepEqual(t.state.deleted, ["temp-conv-0001"]);
    assert.equal(readFileSync(t.marker, "utf8"), "로그인 화면 수정\n");
    assert.ok(!existsSync(t.attempts));
    assert.ok(!existsSync(t.lock));
  } finally {
    t.cleanup();
  }
});

test("ko-title: 이미 한글 제목이면 모델을 호출하지 않는다", { skip: !hasPython }, async () => {
  const t = await setup("로그인 수정", "다른 제목");
  try {
    await t.worker();
    assert.equal(t.state.title, "로그인 수정");
    assert.equal(t.calls(), 0);
    assert.ok(existsSync(t.marker));
  } finally {
    t.cleanup();
  }
});

test("ko-title: 생성에 계속 실패하면 3번까지만 시도한다", { skip: !hasPython }, async () => {
  const t = await setup("Fix login page", "English only");
  try {
    for (let i = 0; i < 4; i++) await t.worker();
    assert.equal(t.calls(), 3);
    assert.equal(t.state.title, "Fix login page");
    assert.ok(!existsSync(t.marker));
    assert.ok(!existsSync(t.lock));
    // 한도를 넘으면 훅이 worker도 띄우지 않는다
    assert.equal(t.hook().stdout.trim(), "{}");
    assert.ok(!existsSync(t.lock));
  } finally {
    t.cleanup();
  }
});

test("ko-title: 제목 생성용 agy 안에서는 훅이 아무 일도 하지 않는다", { skip: !hasPython }, async () => {
  const t = await setup("Fix login page", "로그인 화면 수정");
  try {
    assert.equal(t.hook({ AGY_KO_TITLE_RUNNING: "1" }).stdout.trim(), "{}");
    assert.ok(!existsSync(t.lock));
  } finally {
    t.cleanup();
  }
});
