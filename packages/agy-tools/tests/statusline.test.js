import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(PKG, "statusline", "statusline.sh");
const hasJq = spawnSync("jq", ["--version"]).status === 0;
const hasGit = spawnSync("git", ["--version"]).status === 0;

function stripAnsi(s) {
  return s
    .replace(/\x1b\[[0-9;]*m/g, "");
}

function runStatusline(payload, { env = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), "agy-sl-"));
  const hekaVault = join(home, "heka-vault");
  try {
    const res = spawnSync("bash", [SCRIPT], {
      input: JSON.stringify(payload),
      env: {
        ...process.env,
        HOME: home,
        HEKA_VAULT: hekaVault,
        COLUMNS: "200",
        ...env,
      },
      encoding: "utf8",
    });
    return res;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("Git 브랜치, 컨텍스트 사용률 및 K/M 포맷을 순서대로 표시하고 폴더명·세션 ID는 표시하지 않는다", { skip: !hasJq }, () => {
  const res200k = runStatusline({
    workspace: { current_dir: "/workspace/my-app" },
    context_window: { used_percentage: 42.6, context_window_size: 200000 },
    vcs: { branch: "feat/status" },
    session_id: "12345678-90ab-cdef-1111-222233334444",
    terminal_width: 200,
  });
  assert.equal(res200k.status, 0, res200k.stderr);
  const plain = stripAnsi(res200k.stdout).trim();
  assert.equal(plain, "feat/status  43% @ 200K");

  const res1m = runStatusline({
    cwd: "/workspace/big-ctx",
    context_window: { used_percentage: 12.1, context_window_size: 1048576 },
    terminal_width: 200,
  });
  assert.equal(res1m.status, 0);
  const plain1m = stripAnsi(res1m.stdout).trim();
  assert.ok(!plain1m.includes("big-ctx"));
  assert.match(plain1m, /\b12% @ 1M/);
});

test("5시간 쿼터 우선 선택과 모델 계열별 매칭(gemini/claude/3p) 및 리셋 시간 포맷", { skip: !hasJq }, () => {
  const quota = {
    "gemini-24h": { remaining_fraction: 0.1, reset_in_seconds: 86400 },
    "gemini-5h": { remaining_fraction: 0.75, reset_in_seconds: 1800 },
    "claude-5h": { remaining_fraction: 0.4, reset_in_seconds: 45 },
    "3p-5h": { remaining_fraction: 0.6, reset_in_seconds: 90000 },
    "disabled-5h": { remaining_fraction: 0.0, reset_in_seconds: 60, disabled: true },
  };

  // Gemini -> gemini-5h 선택 (25% / ~30m)
  const g = runStatusline({ model: { display_name: "Gemini 2.5 Pro" }, quota });
  assert.match(stripAnsi(g.stdout), /25% \/ ~30m/);

  // Claude -> claude-5h 선택 (60% / ~1m, 60초 미만은 최소 1m)
  const c = runStatusline({ model: { display_name: "Claude Sonnet" }, quota });
  assert.match(stripAnsi(c.stdout), /60% \/ ~1m/);

  // Claude인데 claude-* 버킷이 없으면 3p-* 폴백 (40% / ~1d1h)
  const quotaNoClaude = {
    "gemini-5h": { remaining_fraction: 0.75, reset_in_seconds: 1800 },
    "3p-5h": { remaining_fraction: 0.6, reset_in_seconds: 90000 },
  };
  const cFallback = runStatusline({ model: { display_name: "Claude Opus" }, quota: quotaNoClaude });
  assert.match(stripAnsi(cFallback.stdout), /40% \/ ~1d1h/);

  // 기타 3P 모델 -> 3p-* 선택, 정확히 일 단위면 Xd만 표시
  const other = runStatusline({
    model: { display_name: "GPT-5" },
    quota: {
      "gemini-5h": { remaining_fraction: 0.9, reset_in_seconds: 600 },
      "3p_5h": { remaining_fraction: 0.5, reset_in_seconds: 172800 },
    },
  });
  assert.match(stripAnsi(other.stdout), /50% \/ ~2d/);
});

test("캐시 히트율을 마지막 요청 / 세션 누적으로 표시하고, 추가된 줄만 이어서 읽는다", { skip: !hasJq }, () => {
  const home = mkdtempSync(join(tmpdir(), "agy-sl-hit-"));
  try {
    const transcript_path = join(home, "transcript.jsonl");
    const step = (step_index, input_tokens, cache_read_tokens) =>
      `${JSON.stringify({ step_index, type: "PLANNER_RESPONSE", input_tokens, cache_read_tokens })}\n`;
    const show = (current_usage = null, extra = {}) => stripAnsi(runStatusline(
      { conversation_id: "conv-1", transcript_path, context_window: { current_usage }, ...extra },
      { env: { HOME: home } },
    ).stdout).trim();
    const last = { input_tokens: 5, cache_creation_input_tokens: 5, cache_read_input_tokens: 90 };

    // 기록 파일이 아직 없을 때
    assert.equal(show(), "");
    assert.equal(show(last), "90% hit");

    writeFileSync(transcript_path, `${JSON.stringify({ step_index: 0, type: "USER_INPUT" })}\n${step(1, 100, 0)}${step(2, 0, 100)}`);
    assert.equal(show(), "- / 50% hit");
    assert.equal(show(last), "90% / 50% hit");

    // 같은 step 이 다시 기록돼도 한 번만 세고, 쓰는 중인 줄은 완성된 뒤에 센다
    const next = step(3, 0, 200);
    appendFileSync(transcript_path, step(2, 0, 100) + next.slice(0, 30));
    assert.equal(show(), "- / 50% hit");
    appendFileSync(transcript_path, next.slice(30));
    assert.equal(show(), "- / 75% hit");

    // 파일이 줄어들면 처음부터 다시 읽는다
    writeFileSync(transcript_path, step(1, 80, 20));
    assert.equal(show(), "- / 20% hit");

    // 파일 이름으로 쓸 수 없는 대화 ID 는 누적을 생략한다
    assert.equal(show(last, { conversation_id: "../x" }), "90% hit");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("vcs.branch가 없으면 git 저장소에서 브랜치를 조회한다", { skip: !hasJq || !hasGit }, () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-sl-git-"));
  try {
    const email = ["tester", "example.invalid"].join("@");
    spawnSync("git", ["init", "-b", "topic/demo", dir], { encoding: "utf8" });
    spawnSync("git", ["-C", dir, "-c", "user.name=tester", "-c", `user.email=${email}`, "commit", "--allow-empty", "-m", "init"], { encoding: "utf8" });
    const res = runStatusline({ workspace: { current_dir: dir } });
    assert.equal(res.status, 0);
    assert.match(stripAnsi(res.stdout), /topic\/demo/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HEKA_VAULT/store/health.line 유무에 따라 heka 건강 경보를 표시하거나 생략한다", { skip: !hasJq }, () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-sl-heka-"));
  try {
    const vault = join(dir, "vault");
    // 파일 없음 -> 경보 없음
    const without = spawnSync("bash", [SCRIPT], {
      input: JSON.stringify({ workspace: { current_dir: "/workspace/demo" } }),
      env: { ...process.env, HOME: dir, HEKA_VAULT: vault, COLUMNS: "200" },
      encoding: "utf8",
    });
    assert.ok(!stripAnsi(without.stdout).includes("heka ✗"));

    // health.line 생성 -> 접두어·쉼표 뒤 제거 후 표시
    mkdirSync(join(vault, "store"), { recursive: true });
    writeFileSync(join(vault, "store", "health.line"), "heka 점검 필요: 인덱스 오래됨, 상세 내역 무시\n");
    const withHealth = spawnSync("bash", [SCRIPT], {
      input: JSON.stringify({ workspace: { current_dir: "/workspace/demo" } }),
      env: { ...process.env, HOME: dir, HEKA_VAULT: vault, COLUMNS: "200" },
      encoding: "utf8",
    });
    const plain = stripAnsi(withHealth.stdout);
    assert.ok(plain.includes("heka ✗ 인덱스 오래됨"));
    assert.ok(!plain.includes("상세 내역 무시"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("terminal_width에 맞춰 배지를 줄바꿈한다", { skip: !hasJq }, () => {
  const payload = {
    workspace: { current_dir: "/workspace/long-project-name" },
    context_window: { used_percentage: 55, context_window_size: 200000 },
    vcs: { branch: "feature/wrap-test" },
  };

  const wide = runStatusline({ ...payload, terminal_width: 200 });
  assert.equal(wide.stdout.trimEnd().split("\n").length, 1);

  const narrow = runStatusline({ ...payload, terminal_width: 25 });
  const lines = narrow.stdout.trimEnd().split("\n");
  assert.ok(lines.length >= 2, `줄바꿈 기대, 실제 줄 수=${lines.length}`);
  const plainJoined = stripAnsi(lines.join(" "));
  assert.ok(plainJoined.includes("55% @ 200K"));
  assert.ok(plainJoined.includes("feature/wrap-test"));
});

test("모델과 effort를 Git 브랜치 다음 배지로 합쳐 표시하고 effort 강도별 파랑 농도를 적용한다", { skip: !hasJq }, () => {
  // 모델명 괄호에 effort가 포함된 경우 추출하고 괄호는 제거한다
  const paren = runStatusline({
    vcs: { branch: "main" },
    model: { display_name: "Gemini Neon (Medium)" },
    context_window: { used_percentage: 42, context_window_size: 200000 },
    terminal_width: 200,
  });
  assert.equal(paren.status, 0, paren.stderr);
  assert.equal(stripAnsi(paren.stdout).trim(), "main  Gemini Neon medium  42% @ 200K");
  assert.ok(paren.stdout.includes("\x1b[48;2;175;204;252;38;2;30;30;46;1m Gemini Neon medium \x1b[0m"));

  // .effort.level 우선 및 괄호(1M context 등) 제거
  const explicit = runStatusline({
    model: { display_name: "Gemini 4 Carbon (1M context)" },
    effort: { level: "high" },
  });
  assert.equal(stripAnsi(explicit.stdout).trim(), "Gemini 4 Carbon high");
  assert.ok(explicit.stdout.includes("\x1b[48;2;137;180;250;38;2;30;30;46;1m Gemini 4 Carbon high \x1b[0m"));

  // xhigh / extra / max / low 색 구분
  const extra = runStatusline({ model: { display_name: "Gemini Neon (Extra)" } });
  assert.ok(extra.stdout.includes("\x1b[48;2;82;139;245;38;2;248;248;242;1m Gemini Neon extra \x1b[0m"));

  const max = runStatusline({ model: { display_name: "Claude Opus", effort: "max" } });
  assert.ok(max.stdout.includes("\x1b[48;2;37;99;235;38;2;248;248;242;1m Claude Opus max \x1b[0m"));

  const low = runStatusline({ model: { display_name: "Gemini Helium (Low)" } });
  assert.ok(low.stdout.includes("\x1b[48;2;210;227;254;38;2;30;30;46;1m Gemini Helium low \x1b[0m"));

  // effort 없음 또는 off면 밝은 회색 배경에 모델명만 표시
  const noEffort = runStatusline({ model: { display_name: "Gemini 2.5 Pro" }, effort: { level: "off" } });
  assert.equal(stripAnsi(noEffort.stdout).trim(), "Gemini 2.5 Pro");
  assert.ok(noEffort.stdout.includes("\x1b[48;2;186;194;222;38;2;30;30;46;1m Gemini 2.5 Pro \x1b[0m"));
});

test("구버전 상태 파일(첫 줄에 offset만 있는 파일)을 읽고 새 형식으로 업그레이드한다", { skip: !hasJq }, () => {
  const home = mkdtempSync(join(tmpdir(), "agy-sl-legacy-"));
  try {
    const transcript_path = join(home, "transcript.jsonl");
    const content = `${JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 50, cache_read_tokens: 50 })}\n`;
    writeFileSync(transcript_path, content);
    const cacheDir = join(home, ".gemini", "antigravity-cli", "cache", "statusline-hit");
    mkdirSync(cacheDir, { recursive: true });
    const stateFile = join(cacheDir, "conv-legacy.txt");
    writeFileSync(stateFile, `${Buffer.byteLength(content)}\n1 50 50\n`);

    const res = runStatusline({ conversation_id: "conv-legacy", transcript_path }, { env: { HOME: home } });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(stripAnsi(res.stdout).trim(), "- / 100% hit");
    assert.equal(readFileSync(stateFile, "utf8").split("\n")[0], `${Buffer.byteLength(content)} 100`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("git worktree(.git 파일의 gitdir 참조) 및 detached HEAD를 처리한다", { skip: !hasJq || !hasGit }, () => {
  const root = mkdtempSync(join(tmpdir(), "agy-sl-wt-"));
  try {
    const mainRepo = join(root, "main");
    const wtDir = join(root, "wt");
    const email = ["tester", "example.invalid"].join("@");
    spawnSync("git", ["init", "-b", "main", mainRepo], { encoding: "utf8" });
    spawnSync("git", ["-C", mainRepo, "-c", "user.name=tester", "-c", `user.email=${email}`, "commit", "--allow-empty", "-m", "init"], { encoding: "utf8" });
    spawnSync("git", ["-C", mainRepo, "worktree", "add", "-b", "feat/wt", wtDir], { encoding: "utf8" });

    const wtRes = runStatusline({ workspace: { current_dir: wtDir }, model: { display_name: "Gemini 2.5 Pro" } });
    assert.equal(wtRes.status, 0, wtRes.stderr);
    assert.match(stripAnsi(wtRes.stdout), /feat\/wt/);

    spawnSync("git", ["-C", wtDir, "checkout", "--detach"], { encoding: "utf8" });
    const detachedRes = runStatusline({ workspace: { current_dir: wtDir }, model: { display_name: "Gemini 2.5 Pro" } });
    assert.equal(detachedRes.status, 0, detachedRes.stderr);
    assert.equal(stripAnsi(detachedRes.stdout).trim(), "Gemini 2.5 Pro");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("필드 타입 오류(used_percentage: 'bad')에도 다른 배지를 유지하고, 개행 없는 health.line을 표시한다", { skip: !hasJq }, () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-sl-robust-"));
  try {
    const vault = join(dir, "vault");
    mkdirSync(join(vault, "store"), { recursive: true });
    writeFileSync(join(vault, "store", "health.line"), "heka 점검 필요: 개행 없음");
    const res = spawnSync("bash", [SCRIPT], {
      input: JSON.stringify({
        model: { display_name: "Gemini 2.5 Pro" },
        context_window: { used_percentage: "bad" },
      }),
      env: { ...process.env, HOME: dir, HEKA_VAULT: vault, COLUMNS: "200" },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    const plain = stripAnsi(res.stdout).trim();
    assert.ok(plain.includes("heka ✗ 개행 없음"));
    assert.ok(plain.includes("Gemini 2.5 Pro"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
