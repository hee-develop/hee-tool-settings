import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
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
