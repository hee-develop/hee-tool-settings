import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "scripts", "hee-tool-settings.sh");

function tmpHome(prefix = "hee-tool-settings-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function runCli(args, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  if (!("HEE_CLAUDE_TOOLS_HOME" in extraEnv)) delete env.HEE_CLAUDE_TOOLS_HOME;
  if (!("HEE_HERDR_TOOLS_HOME" in extraEnv)) delete env.HEE_HERDR_TOOLS_HOME;
  if (!("HEE_AGY_TOOLS_HOME" in extraEnv)) delete env.HEE_AGY_TOOLS_HOME;
  if (!("HEE_SHELL_TOOLS_HOME" in extraEnv)) delete env.HEE_SHELL_TOOLS_HOME;
  return spawnSync("sh", [CLI, ...args], { cwd: ROOT, env, encoding: "utf8" });
}

test("--help 출력에 지원 패키지와 --package가 포함되고 exit 0이다", () => {
  for (const args of [["--help"], ["-h"], ["help"], ["status", "--help"]]) {
    const r = runCli(args);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /herdr-tools/);
    assert.match(r.stdout, /agy-tools/);
    assert.match(r.stdout, /claude-tools/);
    assert.match(r.stdout, /shell-tools/);
    assert.match(r.stdout, /--package/);
    assert.match(r.stdout, /HEE_TOOL_SETTINGS_HOME/);
  }
});

test("알 수 없는 명령, 알 수 없는 --package, 잘못된 --package 형식은 exit 2를 반환한다", () => {
  const badCases = [
    [],
    ["unknown"],
    ["status", "--package"],
    ["status", "--package", ""],
    ["status", "--package", ",herdr-tools"],
    ["status", "--package", "herdr-tools,"],
    ["status", "--package", "herdr-tools,,agy-tools"],
    ["status", "--package", "unknown-pkg"],
    ["status", "--package", "herdr-tools", "--package", "agy-tools"],
  ];
  for (const args of badCases) {
    const r = runCli(args);
    assert.equal(r.status, 2, `args=${JSON.stringify(args)} stderr=${r.stderr}`);
  }
});

test("여러 패키지 선택 시 패키지 전용 옵션을 넘기면 exit 2를 반환한다", () => {
  const cases = [
    ["install", "--only", "mem-bar"],
    ["install", "--skip-notify"],
    ["install", "--package", "herdr-tools,agy-tools", "--only", "mem-bar"],
    ["install", "--package", "herdr-tools,agy-tools", "--skip-notify"],
    ["install", "--no-register-settings"],
    ["install", "--package", "claude-tools,agy-tools", "--only", "statusline"],
    ["install", "--no-register-zshrc"],
  ];
  for (const args of cases) {
    const r = runCli(args);
    assert.equal(r.status, 2, `args=${JSON.stringify(args)}`);
    assert.match(r.stderr, /단일 패키지/);
  }
});

test("단일 패키지(--package agy-tools)로 install, status, --dry-run, --only statusline 동작을 확인한다", () => {
  const { dir, cleanup } = tmpHome("hee-agy-");
  try {
    const dry = runCli(
      ["install", "--package", "agy-tools", "--dry-run", "--only", "statusline"],
      { HEE_TOOL_SETTINGS_HOME: dir },
    );
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /=== agy-tools ===/);
    assert.doesNotMatch(dry.stdout, /=== herdr-tools ===/);
    const agyDir = join(dir, ".gemini", "antigravity-cli");
    assert.equal(existsSync(join(agyDir, "statusline.sh")), false);

    const inst = runCli(
      ["install", "--package", "agy-tools", "--only", "statusline"],
      { HEE_TOOL_SETTINGS_HOME: dir },
    );
    assert.equal(inst.status, 0, inst.stderr);
    assert.match(inst.stdout, /=== agy-tools ===/);
    assert.equal(existsSync(join(agyDir, "statusline.sh")), true);
    assert.equal(existsSync(join(agyDir, "title.sh")), false);

    const st = runCli(["status", "--package", "agy-tools"], { HEE_TOOL_SETTINGS_HOME: dir });
    assert.equal(st.status, 1, `stdout=${st.stdout} stderr=${st.stderr}`);
    assert.match(st.stdout, /=== agy-tools ===/);
    assert.doesNotMatch(st.stdout, /=== herdr-tools ===/);
  } finally {
    cleanup();
  }
});

test("단일 패키지(--package claude-tools)로 install과 status를 확인한다", () => {
  const { dir, cleanup } = tmpHome("hee-claude-");
  try {
    const inst = runCli(["install", "--package", "claude-tools"], { HEE_TOOL_SETTINGS_HOME: dir });
    assert.equal(inst.status, 0, inst.stderr);
    assert.match(inst.stdout, /=== claude-tools ===/);
    assert.doesNotMatch(inst.stdout, /=== herdr-tools ===/);
    assert.equal(existsSync(join(dir, ".claude", "statusline-command.sh")), true);

    const st = runCli(["status", "--package", "claude-tools"], { HEE_TOOL_SETTINGS_HOME: dir });
    assert.equal(st.status, 0, `stdout=${st.stdout} stderr=${st.stderr}`);
  } finally {
    cleanup();
  }
});

test("단일 패키지(--package shell-tools)로 install과 status를 확인한다", () => {
  const { dir, cleanup } = tmpHome("hee-shell-");
  try {
    const inst = runCli(["install", "--package", "shell-tools"], { HEE_TOOL_SETTINGS_HOME: dir });
    assert.equal(inst.status, 0, inst.stderr);
    assert.match(inst.stdout, /=== shell-tools ===/);
    assert.doesNotMatch(inst.stdout, /=== agy-tools ===/);
    assert.equal(existsSync(join(dir, ".config", "hee-tool-settings", "aliases.zsh")), true);

    const st = runCli(["status", "--package", "shell-tools"], { HEE_TOOL_SETTINGS_HOME: dir });
    assert.equal(st.status, 0, `stdout=${st.stdout} stderr=${st.stderr}`);
  } finally {
    cleanup();
  }
});

test("통합 install은 claude-tools를 먼저 실행해 herdr-tools 상태줄 패치가 덮어쓰지 않는다", () => {
  const { dir, cleanup } = tmpHome("hee-order-");
  try {
    const r = runCli(["install", "--dry-run"], { HEE_TOOL_SETTINGS_HOME: dir });
    const claude = r.stdout.indexOf("=== claude-tools ===");
    const herdr = r.stdout.indexOf("=== herdr-tools ===");
    assert.ok(claude >= 0 && herdr > claude, r.stdout + r.stderr);
  } finally {
    cleanup();
  }
});

test("status는 모든 패키지를 끝까지 실행하고 종료코드를 집계한다", () => {
  const { dir, cleanup } = tmpHome("hee-status-");
  try {
    // 빈 홈: herdr-tools가 메인 홈 부재로 exit 2 -> 모든 패키지 실행 후 최종 exit 2
    const emptyRes = runCli(["status"], { HEE_TOOL_SETTINGS_HOME: dir });
    assert.equal(emptyRes.status, 2, `stdout=${emptyRes.stdout} stderr=${emptyRes.stderr}`);
    assert.match(emptyRes.stdout, /=== claude-tools ===/);
    assert.match(emptyRes.stdout, /=== herdr-tools ===/);
    assert.match(emptyRes.stdout, /=== agy-tools ===/);
    assert.match(emptyRes.stdout, /=== shell-tools ===/);
    const headers = [...emptyRes.stdout.matchAll(/^=== (.+) ===$/gm)].map((m) => m[1]);
    assert.equal(headers.at(-1), "shell-tools");

    // ~/.config/herdr-app만 생성한 미설치 상태: 모든 패키지 exit 1 -> 최종 exit 1
    mkdirSync(join(dir, ".config", "herdr-app"), { recursive: true });
    const uninstRes = runCli(["status"], { HEE_TOOL_SETTINGS_HOME: dir });
    assert.equal(uninstRes.status, 1, `stdout=${uninstRes.stdout} stderr=${uninstRes.stderr}`);
    assert.match(uninstRes.stdout, /=== claude-tools ===/);
    assert.match(uninstRes.stdout, /=== herdr-tools ===/);
    assert.match(uninstRes.stdout, /=== agy-tools ===/);
    assert.match(uninstRes.stdout, /=== shell-tools ===/);
  } finally {
    cleanup();
  }
});
