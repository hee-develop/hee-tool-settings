import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(PKG, "statusline", "statusline-command.sh");
const PATCH = join(PKG, "..", "herdr-tools", "extensions", "statusline-patch", "patch-statusline.sh");
const hasJq = spawnSync("jq", ["--version"]).status === 0;
const hasGit = spawnSync("git", ["--version"]).status === 0;
const skip = !hasJq;
const EMAIL = ["test", "example.invalid"].join("@");

function stripAnsi(s) {
  return s
    .replace(/\x1b\[[0-9;]*m/g, "");
}

// 임시 HOME에서 상태줄을 실행한다. setup은 실행 전, inspect는 HOME을 지우기 전에 부른다.
function runStatusline(payload, { env = {}, setup, inspect } = {}) {
  const home = mkdtempSync(join(tmpdir(), "claude-sl-"));
  try {
    setup?.(home);
    const base = { ...process.env };
    delete base.CLAUDE_CONFIG_DIR;
    const res = spawnSync("bash", [SCRIPT], {
      input: JSON.stringify(payload),
      cwd: home,
      env: { ...base, HOME: home, HEKA_VAULT: join(home, "heka-vault"), COLUMNS: "200", ...env },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    inspect?.(home);
    return res.stdout;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const dir = (name) => ({ workspace: { current_dir: `/workspace/${name}` } });

test("모델(괄호 제거)과 effort, 컨텍스트, 5시간 한도 배지를 순서대로 표시한다", { skip }, () => {
  const resets = Math.floor(Date.now() / 1000) + 90 * 60 + 30;
  const out = stripAnsi(runStatusline({
    ...dir("my-app"),
    model: { display_name: "Opus 5.6 (1M context)" },
    effort: { level: "high" },
    context_window: { used_percentage: 42.6, context_window_size: 200000 },
    rate_limits: { five_hour: { used_percentage: 12.4, resets_at: resets } },
  }));
  assert.match(out, /^ Opus 5\.6 high  43% @ 200K  12% \/ ~(89|90)m \n$/);

  const big = stripAnsi(runStatusline({
    ...dir("big"),
    context_window: { used_percentage: 12.1, context_window_size: 1000000 },
  }));
  assert.match(big, /12% @ 1M/);
});

test("커스텀 CLAUDE_CONFIG_DIR 배지는 이메일 ID를 표시하고 못 읽으면 CUSTOMED로 대체한다", { skip }, () => {
  const withEmail = stripAnsi(runStatusline(dir("a"), {
    setup: (home) => {
      const other = join(home, "other");
      mkdirSync(other, { recursive: true });
      writeFileSync(join(other, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: EMAIL } }));
    },
    env: {},
  }));
  assert.ok(!withEmail.includes("CUSTOMED"));

  const customDir = mkdtempSync(join(tmpdir(), "claude-sl-cfg-"));
  try {
    writeFileSync(join(customDir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: EMAIL } }));
    const out = stripAnsi(runStatusline(dir("a"), { env: { CLAUDE_CONFIG_DIR: customDir } }));
    assert.match(out, /^ test /);
    assert.ok(!out.includes("CUSTOMED"));
  } finally {
    rmSync(customDir, { recursive: true, force: true });
  }

  assert.match(stripAnsi(runStatusline(dir("a"), { env: { CLAUDE_CONFIG_DIR: "/workspace/other" } })), /^ CUSTOMED /);
  assert.ok(!runStatusline(dir("a")).includes("CUSTOMED"));
});

test("heka health.line이 있으면 접두어·쉼표 뒤를 뺀 경보를 표시한다", { skip }, () => {
  const setup = (home) => {
    mkdirSync(join(home, "heka-vault", "store"), { recursive: true });
    writeFileSync(join(home, "heka-vault", "store", "health.line"), "heka 점검 필요: 인덱스 오래됨, 상세 내역 무시\n");
  };
  const out = stripAnsi(runStatusline(dir("a"), { setup }));
  assert.ok(out.includes("heka ✗ 인덱스 오래됨"));
  assert.ok(!out.includes("상세 내역 무시"));
  assert.ok(!runStatusline(dir("a")).includes("heka ✗"));
});

test("Git 브랜치 배지를 맨 앞에 표시하고 폴더명은 표시하지 않는다", { skip: skip || !hasGit }, () => {
  const repo = mkdtempSync(join(tmpdir(), "claude-sl-git-"));
  try {
    spawnSync("git", ["init", "-b", "topic/demo", repo]);
    spawnSync("git", ["-C", repo, "-c", "user.name=tester", "-c", `user.email=${EMAIL}`, "commit", "--allow-empty", "-m", "init"]);
    const out = stripAnsi(runStatusline({ workspace: { current_dir: repo }, model: { display_name: "Opus 5.6" } }));
    assert.equal(out, " topic/demo  Opus 5.6 \n");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

const usage = (input, write, read) => ({
  input_tokens: input,
  cache_creation_input_tokens: write,
  cache_read_input_tokens: read,
});

const line = (id, u) => `${JSON.stringify({ type: "assistant", message: { id, usage: u } })}\n`;

test("마지막 요청의 캐시 히트율을 표시하고, 값이 없으면 생략한다", { skip }, () => {
  const show = (current_usage) => stripAnsi(runStatusline({ ...dir("a"), context_window: { current_usage } }));
  assert.equal(show(usage(5, 5, 90)), " 90% hit \n");
  assert.equal(show(usage(10, 90, 0)), " 0% hit \n");
  assert.equal(show(null), "\n");
  assert.equal(show(usage(0, 0, 0)), "\n");
});

test("세션 누적 히트율은 message.id 중복을 한 번만 세고 추가된 줄만 이어서 읽는다", { skip }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "claude-sl-hit-"));
  try {
    const transcript_path = join(tmp, "session.jsonl");
    const state = join(tmp, ".claude", "state", "cache-hit", "session.txt");
    const show = () => stripAnsi(runStatusline({ ...dir("a"), transcript_path }, { env: { HOME: tmp } })).trim();
    writeFileSync(transcript_path, line("m1", usage(0, 100, 0)) + line("m1", usage(0, 100, 0)) + line("m2", usage(0, 0, 100)));
    assert.equal(show(), "- / 50% hit");

    // 이미 읽은 부분을 같은 길이로 바꿔도 값이 그대로면 다시 읽지 않은 것이다
    const size = readFileSync(transcript_path).length;
    writeFileSync(transcript_path, `${" ".repeat(size - 1)}\n`);
    // m2가 경계를 넘어 반복돼도 한 번만 센다
    appendFileSync(transcript_path, line("m2", usage(0, 0, 100)) + line("m3", usage(0, 0, 200)));
    assert.equal(show(), "- / 75% hit");

    // 쓰는 중인 줄은 완성된 뒤에 센다
    const next = line("m4", usage(0, 400, 0));
    appendFileSync(transcript_path, next.slice(0, 80));
    assert.equal(show(), "- / 75% hit");
    appendFileSync(transcript_path, next.slice(80));
    assert.equal(show(), "- / 38% hit");

    // 마지막 요청 값이 있으면 함께 표시한다
    const both = runStatusline({ ...dir("a"), transcript_path, context_window: { current_usage: usage(5, 5, 90) } }, { env: { HOME: tmp } });
    assert.equal(stripAnsi(both), " 90% / 38% hit \n");

    // 파일이 줄어들면 처음부터 다시 읽는다
    writeFileSync(transcript_path, line("n1", usage(0, 80, 20)));
    assert.equal(show(), "- / 20% hit");
    assert.equal(readFileSync(state, "utf8").split("\n")[1], "n1 20 100");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("모델 배지 배경은 effort 색을 따르고, effort가 없으면 모델명만 회색으로 표시한다", { skip }, () => {
  const show = (level) => runStatusline({ ...dir("a"), model: { display_name: "Opus 5.6" }, ...(level && { effort: { level } }) });
  assert.equal(show("max"), "\x1b[48;2;133;72;220;38;2;248;248;242;1m Opus 5.6 max \x1b[0m\n");
  assert.equal(show("low"), "\x1b[48;2;230;221;248;38;2;30;30;46;1m Opus 5.6 low \x1b[0m\n");
  assert.equal(show(null), "\x1b[48;2;186;194;222;38;2;30;30;46;1m Opus 5.6 \x1b[0m\n");
});

test("세션 ID는 표시하지 않는다", { skip }, () => {
  const out = runStatusline({ ...dir("a"), session_id: "12345678-90ab-cdef-1111-222233334444" });
  assert.equal(out, "\n");
});

test("COLUMNS를 넘으면 배지를 줄바꿈한다", { skip }, () => {
  const payload = {
    ...dir("a"),
    model: { display_name: "Long Model Name" },
    context_window: { used_percentage: 55, context_window_size: 200000 },
    effort: { level: "high" },
  };
  assert.equal(runStatusline(payload).trimEnd().split("\n").length, 1);
  const lines = stripAnsi(runStatusline(payload, { env: { COLUMNS: "25" } })).trimEnd().split("\n");
  assert.deepEqual(lines.map((l) => l.trim()), ["Long Model Name high", "55% @ 200K"]);
});

test("rate_limits가 있을 때만 account를 포함한 rate-limits.json 캐시를 쓴다", { skip }, () => {
  const cacheOf = (home) => join(home, ".claude", "state", "rate-limits.json");
  runStatusline(
    { ...dir("a"), rate_limits: { five_hour: { used_percentage: 1 } } },
    {
      setup: (home) => writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: EMAIL } })),
      inspect: (home) => {
        const cache = JSON.parse(readFileSync(cacheOf(home), "utf8"));
        assert.equal(cache.account, EMAIL);
        assert.equal(cache.five_hour.used_percentage, 1);
        assert.equal(typeof cache.updated_at, "number");
      },
    },
  );
  runStatusline(dir("a"), { inspect: (home) => assert.ok(!existsSync(cacheOf(home))) });
});

test("계정별 사용 한도 파일은 초기화 시각이 더 이른 옛 값으로 덮어쓰지 않는다", { skip }, () => {
  const fileOf = (home) => join(home, ".claude", "state", "rate-limits-by-account", ".claude.json");
  const limits = (pct, resets) => ({ five_hour: { used_percentage: pct, resets_at: resets }, seven_day: { used_percentage: pct, resets_at: resets } });
  const prev = { ...limits(30, 20000), updated_at: 1, account: null };
  const run = (next) => {
    let saved;
    runStatusline({ ...dir("a"), rate_limits: next }, {
      setup: (home) => {
        mkdirSync(dirname(fileOf(home)), { recursive: true });
        writeFileSync(fileOf(home), JSON.stringify(prev));
      },
      inspect: (home) => { saved = JSON.parse(readFileSync(fileOf(home), "utf8")); },
    });
    return saved;
  };
  assert.deepEqual(run(limits(90, 10000)), prev);
  assert.equal(run(limits(5, 40000)).five_hour.used_percentage, 5);
});

test("herdr-tools 상태줄 패치가 저장소 사본을 이미 적용된 것으로 본다", () => {
  const home = mkdtempSync(join(tmpdir(), "claude-sl-patch-"));
  try {
    const r = spawnSync("sh", [PATCH, "--check"], {
      env: { ...process.env, HOME: home, HEE_HERDR_TOOLS_HOME: home, HEE_STATUSLINE_TARGET: SCRIPT },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /이미 적용됨/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("구버전 상태 파일(첫 줄에 offset만 있는 파일)을 읽고 새 형식으로 업그레이드한다", { skip }, () => {
  const home = mkdtempSync(join(tmpdir(), "claude-sl-legacy-"));
  try {
    const transcript_path = join(home, "legacy.jsonl");
    const content = line("m1", usage(0, 50, 50));
    writeFileSync(transcript_path, content);
    const cacheDir = join(home, ".claude", "state", "cache-hit");
    mkdirSync(cacheDir, { recursive: true });
    const stateFile = join(cacheDir, "legacy.txt");
    writeFileSync(stateFile, `${Buffer.byteLength(content)}\nm1 50 100\n`);

    const out = stripAnsi(runStatusline({ ...dir("a"), transcript_path }, { env: { HOME: home } })).trim();
    assert.equal(out, "- / 50% hit");
    assert.equal(readFileSync(stateFile, "utf8").split("\n")[0], `${Buffer.byteLength(content)} 50`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("git worktree(.git 파일의 gitdir 참조) 및 detached HEAD를 처리한다", { skip: skip || !hasGit }, () => {
  const root = mkdtempSync(join(tmpdir(), "claude-sl-wt-"));
  try {
    const mainRepo = join(root, "main");
    const wtDir = join(root, "wt");
    spawnSync("git", ["init", "-b", "main", mainRepo], { encoding: "utf8" });
    spawnSync("git", ["-C", mainRepo, "-c", "user.name=tester", "-c", `user.email=${EMAIL}`, "commit", "--allow-empty", "-m", "init"], { encoding: "utf8" });
    spawnSync("git", ["-C", mainRepo, "worktree", "add", "-b", "feat/wt", wtDir], { encoding: "utf8" });

    const wtOut = stripAnsi(runStatusline({ workspace: { current_dir: wtDir }, model: { display_name: "Opus 5.6" } }));
    assert.equal(wtOut, " feat/wt  Opus 5.6 \n");

    spawnSync("git", ["-C", wtDir, "checkout", "--detach"], { encoding: "utf8" });
    const detachedOut = stripAnsi(runStatusline({ workspace: { current_dir: wtDir }, model: { display_name: "Opus 5.6" } }));
    assert.equal(detachedOut, " Opus 5.6 \n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("비객체 prev 캐시·필드 타입 오류·배열 입력에도 상태줄이 깨지지 않고 나머지 배지를 유지한다", { skip }, () => {
  const fileOf = (home) => join(home, ".claude", "state", "rate-limits-by-account", ".claude.json");
  for (const brokenPrev of ["[]", "null", '{"five_hour":5}']) {
    const out = stripAnsi(runStatusline(
      { ...dir("a"), model: { display_name: "Opus 5.6" }, rate_limits: { five_hour: { used_percentage: 10 } } },
      {
        setup: (home) => {
          mkdirSync(dirname(fileOf(home)), { recursive: true });
          writeFileSync(fileOf(home), brokenPrev);
        },
      },
    )).trim();
    assert.match(out, /Opus 5\.6/);
    assert.match(out, /10%/);
  }

  const badField = stripAnsi(runStatusline({
    ...dir("a"),
    model: { display_name: "Opus 5.6" },
    context_window: { used_percentage: "bad" },
  })).trim();
  assert.equal(badField, "Opus 5.6");

  const arrayEffort = stripAnsi(runStatusline({
    ...dir("a"),
    model: { display_name: "Opus 5.6" },
    effort: { level: ["a", "echo", "injected"] },
  })).trim();
  assert.equal(arrayEffort, "Opus 5.6");
});
