import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const REGISTER = join(PKG, "scripts", "register-settings.sh");
const CLI = join(PKG, "scripts", "claude-tools.sh");
const SRC = join(PKG, "statusline", "statusline-command.sh");
const hasJq = spawnSync("jq", ["--version"]).status === 0;
const hasGit = spawnSync("git", ["--version"]).status === 0;
const COMMAND = "bash ~/.claude/statusline-command.sh";

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), "claude-tools-test-"));
  const claudeDir = join(home, ".claude");
  return {
    home,
    claudeDir,
    settings: join(claudeDir, "settings.json"),
    statusline: join(claudeDir, "statusline-command.sh"),
    backupRoot: join(home, ".local", "state", "hee-tool-settings", "claude-tools", "backup"),
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

function runScript(script, home, args, { envVar = "HEE_CLAUDE_TOOLS_HOME" } = {}) {
  const env = { ...process.env, HOME: home };
  delete env.HEE_CLAUDE_TOOLS_HOME;
  delete env.HEE_TOOL_SETTINGS_HOME;
  env[envVar] = home;
  return spawnSync("sh", [script, ...args], { env, encoding: "utf8" });
}

function listBackupFiles(backupRoot) {
  if (!existsSync(backupRoot)) return [];
  return readdirSync(backupRoot)
    .flatMap((stamp) => readdirSync(join(backupRoot, stamp)).map((f) => join(backupRoot, stamp, f)))
    .sort();
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

// ---- register-settings.sh ----

test("register-settings: --check는 미등록 시 1, 등록 후 0을 반환한다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 1);
    const apply = runScript(REGISTER, t.home, []);
    assert.equal(apply.status, 0, apply.stderr);
    assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 0);
    assert.deepEqual(readJson(t.settings), { statusLine: { type: "command", command: COMMAND } });
    assert.equal(statSync(t.settings).mode & 0o777, 0o600);
    assert.equal(runScript(REGISTER, t.home, ["--bogus"]).status, 2);
  } finally {
    t.cleanup();
  }
});

test("register-settings: --dry-run은 diff만 출력하고 파일을 만들거나 바꾸지 않는다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    const missing = runScript(REGISTER, t.home, ["--dry-run"]);
    assert.equal(missing.status, 0, missing.stderr);
    assert.match(missing.stdout, /\+.*"statusLine"/);
    assert.ok(!existsSync(t.settings));

    mkdirSync(t.claudeDir, { recursive: true });
    const orig = JSON.stringify({ theme: "dark" }, null, 2) + "\n";
    writeFileSync(t.settings, orig);
    const exist = runScript(REGISTER, t.home, ["--dry-run"]);
    assert.equal(exist.status, 0, exist.stderr);
    assert.match(exist.stdout, /\+.*"statusLine"/);
    assert.equal(readFileSync(t.settings, "utf8"), orig);
    assert.deepEqual(listBackupFiles(t.backupRoot), []);
  } finally {
    t.cleanup();
  }
});

test("register-settings: statusLine 하위 키와 다른 최상위 키를 보존하고 멱등하다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    mkdirSync(t.claudeDir, { recursive: true });
    const initial = {
      theme: "dark",
      permissions: { allow: ["Bash(ls:*)"] },
      statusLine: { type: "command", command: "other.sh", refreshInterval: 5, padding: 0 },
    };
    writeFileSync(t.settings, JSON.stringify(initial), { mode: 0o640 });
    chmodSync(t.settings, 0o640);

    const r1 = runScript(REGISTER, t.home, []);
    assert.equal(r1.status, 0, r1.stderr);
    assert.deepEqual(readJson(t.settings), {
      ...initial,
      statusLine: { type: "command", command: COMMAND, refreshInterval: 5, padding: 0 },
    });
    assert.equal(statSync(t.settings).mode & 0o777, 0o640);
    const backups = listBackupFiles(t.backupRoot);
    assert.equal(backups.length, 1);
    assert.deepEqual(readJson(backups[0]), initial);

    const before = statSync(t.settings).mtimeMs;
    const r2 = runScript(REGISTER, t.home, []);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /이미 등록됨/);
    assert.equal(statSync(t.settings).mtimeMs, before);
    assert.equal(listBackupFiles(t.backupRoot).length, 1);
  } finally {
    t.cleanup();
  }
});

test("register-settings: bash 유무와 ~, $HOME, 절대경로 표기를 모두 등록된 것으로 본다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    mkdirSync(t.claudeDir, { recursive: true });
    const paths = ["~/.claude/statusline-command.sh", "$HOME/.claude/statusline-command.sh", t.statusline];
    for (const command of paths.flatMap((p) => [p, `bash ${p}`])) {
      const content = JSON.stringify({ statusLine: { type: "command", command } });
      writeFileSync(t.settings, content);
      assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 0, command);
      assert.equal(runScript(REGISTER, t.home, []).status, 0, command);
      assert.equal(readFileSync(t.settings, "utf8"), content, command);
    }
    for (const statusLine of [{ type: "command", command: "bash /elsewhere/statusline-command.sh" }, { type: "command" }, "x"]) {
      writeFileSync(t.settings, JSON.stringify({ statusLine }));
      assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 1, JSON.stringify(statusLine));
    }
  } finally {
    t.cleanup();
  }
});

test("register-settings: 심볼릭 링크는 유지하고 실제 파일에 쓴다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    mkdirSync(t.claudeDir, { recursive: true });
    mkdirSync(join(t.home, "dotfiles"));
    const real = join(t.home, "dotfiles", "settings.json");
    writeFileSync(real, JSON.stringify({ theme: "dark" }));
    symlinkSync("../dotfiles/settings.json", t.settings);

    const r = runScript(REGISTER, t.home, []);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(lstatSync(t.settings).isSymbolicLink());
    assert.deepEqual(readJson(real), { theme: "dark", statusLine: { type: "command", command: COMMAND } });
    const [backup] = listBackupFiles(t.backupRoot);
    assert.ok(!lstatSync(backup).isSymbolicLink());
    assert.deepEqual(readJson(backup), { theme: "dark" });
  } finally {
    t.cleanup();
  }
});

test("register-settings: 잘못된 JSON 또는 객체가 아닌 JSON이면 exit 2, 원본 보존", { skip: !hasJq }, () => {
  for (const bad of ["{ broken json", "[]\n"]) {
    const t = makeHome();
    try {
      mkdirSync(t.claudeDir, { recursive: true });
      writeFileSync(t.settings, bad);
      for (const args of [[], ["--dry-run"], ["--check"]]) {
        const r = runScript(REGISTER, t.home, args);
        assert.equal(r.status, 2, args.join(" "));
        assert.equal(readFileSync(t.settings, "utf8"), bad);
      }
      assert.equal(runScript(CLI, t.home, ["status"]).status, 2);
      assert.deepEqual(listBackupFiles(t.backupRoot), []);
    } finally {
      t.cleanup();
    }
  }
});

// ---- claude-tools.sh ----

test("claude-tools: status(1) -> install -> 파일·권한(755)·설정 등록 -> status(0) -> 수정 후 백업", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    const s1 = runScript(CLI, t.home, ["status"]);
    assert.equal(s1.status, 1);
    assert.match(s1.stdout, /\[홈에 없음\]\s+statusline-command\.sh/);
    assert.match(s1.stdout, /\[설정\]/);

    const inst = runScript(CLI, t.home, ["install"]);
    assert.equal(inst.status, 0, inst.stderr);
    assert.equal(readFileSync(t.statusline, "utf8"), readFileSync(SRC, "utf8"));
    assert.equal(statSync(t.statusline).mode & 0o777, 0o755);
    assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 0);

    const s2 = runScript(CLI, t.home, ["status"]);
    assert.equal(s2.status, 0, s2.stderr);
    assert.match(s2.stdout, /차이 없음/);

    writeFileSync(t.statusline, "#!/bin/bash\necho modified\n");
    chmodSync(t.statusline, 0o644);
    const s3 = runScript(CLI, t.home, ["status"]);
    assert.equal(s3.status, 1);
    assert.match(s3.stdout, /\[내용 다름\]\s+statusline-command\.sh/);

    const inst2 = runScript(CLI, t.home, ["install"]);
    assert.equal(inst2.status, 0, inst2.stderr);
    assert.equal(statSync(t.statusline).mode & 0o777, 0o755);
    const backup = listBackupFiles(t.backupRoot).find((b) => b.endsWith("/statusline-command.sh"));
    assert.equal(readFileSync(backup, "utf8"), "#!/bin/bash\necho modified\n");
  } finally {
    t.cleanup();
  }
});

test("claude-tools: 설치본이 심볼릭 링크면 링크를 유지하고 원래 내용을 백업한다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    mkdirSync(t.claudeDir, { recursive: true });
    const real = join(t.home, "real-statusline.sh");
    writeFileSync(real, "old\n");
    symlinkSync(real, t.statusline);
    const r = runScript(CLI, t.home, ["install", "--no-register-settings"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(lstatSync(t.statusline).isSymbolicLink());
    assert.equal(readFileSync(real, "utf8"), readFileSync(SRC, "utf8"));
    const [backup] = listBackupFiles(t.backupRoot);
    assert.ok(!lstatSync(backup).isSymbolicLink());
    assert.equal(readFileSync(backup, "utf8"), "old\n");
  } finally {
    t.cleanup();
  }
});

test("claude-tools: install --only, --no-register-settings, --dry-run, HEE_TOOL_SETTINGS_HOME 폴백", { skip: !hasJq }, () => {
  const t1 = makeHome();
  try {
    const r = runScript(CLI, t1.home, ["install", "--only", "statusline"], { envVar: "HEE_TOOL_SETTINGS_HOME" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(t1.statusline));
    assert.ok(readJson(t1.settings).statusLine);
    assert.equal(runScript(CLI, t1.home, ["install", "--only", "title"]).status, 2);
  } finally {
    t1.cleanup();
  }

  const t2 = makeHome();
  try {
    const r = runScript(CLI, t2.home, ["install", "--no-register-settings"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(t2.statusline));
    assert.ok(!existsSync(t2.settings));
  } finally {
    t2.cleanup();
  }

  const t3 = makeHome();
  try {
    const r = runScript(CLI, t3.home, ["install", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\[dry-run\]/);
    assert.ok(!existsSync(t3.claudeDir));
    assert.deepEqual(listBackupFiles(t3.backupRoot), []);
  } finally {
    t3.cleanup();
  }
});

test("claude-tools: capture는 저장소 사본에서 동작하고 미커밋 변경이 있으면 --force 없이 멈춘다", { skip: !hasGit }, () => {
  const t = makeHome();
  const repo = mkdtempSync(join(tmpdir(), "claude-tools-repo-"));
  try {
    const pkg = join(repo, "claude-tools");
    cpSync(join(PKG, "scripts"), join(pkg, "scripts"), { recursive: true });
    mkdirSync(join(pkg, "statusline"));
    const repoCopy = join(pkg, "statusline", "statusline-command.sh");
    copyFileSync(SRC, repoCopy);
    const cli = join(pkg, "scripts", "claude-tools.sh");
    const email = ["test", "example.invalid"].join("@");
    const git = (...args) => {
      const r = spawnSync("git", ["-C", repo, "-c", "user.name=tester", "-c", `user.email=${email}`, ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    git("init");
    git("add", ".");
    git("commit", "-m", "init");

    mkdirSync(t.claudeDir, { recursive: true });
    const changed = "#!/bin/bash\necho changed\n";
    writeFileSync(t.statusline, changed);

    const dry = runScript(cli, t.home, ["capture", "--dry-run"]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /가져옴:.*statusline-command\.sh/);
    assert.equal(readFileSync(repoCopy, "utf8"), readFileSync(SRC, "utf8"));

    assert.equal(runScript(cli, t.home, ["capture"]).status, 0);
    assert.equal(readFileSync(repoCopy, "utf8"), changed);
    assert.equal(statSync(repoCopy).mode & 0o777, 0o755);

    writeFileSync(t.statusline, "again\n");
    assert.equal(runScript(cli, t.home, ["capture"]).status, 3);
    assert.equal(readFileSync(repoCopy, "utf8"), changed);
    assert.equal(runScript(cli, t.home, ["capture", "--force"]).status, 0);
    assert.equal(readFileSync(repoCopy, "utf8"), "again\n");
  } finally {
    t.cleanup();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("claude-tools: 잘못된 옵션은 exit 2", () => {
  const t = makeHome();
  try {
    for (const args of [[], ["status", "--only", "statusline"], ["install", "--force"], ["capture", "--no-register-settings"], ["status", "--bogus"]]) {
      assert.equal(runScript(CLI, t.home, args).status, 2, args.join(" "));
    }
  } finally {
    t.cleanup();
  }
});
