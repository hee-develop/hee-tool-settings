import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
const CLI = join(PKG, "scripts", "shell-tools.sh");
const SRC = join(PKG, "aliases", "aliases.zsh");
const hasGit = spawnSync("git", ["--version"]).status === 0;
const hasZsh = spawnSync("zsh", ["--version"]).status === 0;

const MARKER = "# hee-tool-settings shell-tools: AI 도구 alias";
const SOURCE_LINE =
  '[ -f "$HOME/.config/hee-tool-settings/aliases.zsh" ] && source "$HOME/.config/hee-tool-settings/aliases.zsh"';
const BLOCK = `${MARKER}\n${SOURCE_LINE}\n`;

const EXPECTED = {
  "ㅊ": "claude",
  c: "claude",
  "claude-s": "claude --model sonnet --effort medium",
  "claude-h": "claude --model haiku",
  "ㅁ효": "agy",
  "agy-n": "command agy --model gemini-4-neon-xhigh",
  "agy-c": "command agy --model gemini-4-carbon-high",
  "agy-h": "command agy --model gemini-4-hydrogen-medium",
};

const aliasLines = readFileSync(SRC, "utf8").split("\n").filter((l) => l.startsWith("alias "));

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), "shell-tools-test-"));
  return {
    home,
    zshrc: join(home, ".zshrc"),
    installed: join(home, ".config", "hee-tool-settings", "aliases.zsh"),
    backupRoot: join(home, ".local", "state", "hee-tool-settings", "shell-tools", "backup"),
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

function run(home, args, { script = CLI, envVar = "HEE_SHELL_TOOLS_HOME" } = {}) {
  const env = { ...process.env, HOME: home };
  delete env.HEE_SHELL_TOOLS_HOME;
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

const read = (path) => readFileSync(path, "utf8");

test("install 두 번은 멱등하고 status가 1에서 0이 된다. .zshrc가 없으면 만든다", () => {
  const t = makeHome();
  try {
    const before = run(t.home, ["status"]);
    assert.equal(before.status, 1, before.stderr);
    assert.match(before.stdout, /\[홈에 없음\]\s+aliases\.zsh/);
    assert.match(before.stdout, /source 줄이 등록되지 않음/);

    const first = run(t.home, ["install"]);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(read(t.installed), read(SRC));
    assert.equal(read(t.zshrc), BLOCK);

    const second = run(t.home, ["install"]);
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /이미 등록됨/);
    assert.match(second.stdout, /백업할 변경 없음/);
    assert.equal(read(t.zshrc), BLOCK);
    assert.deepEqual(listBackupFiles(t.backupRoot), []);

    const after = run(t.home, ["status"]);
    assert.equal(after.status, 0, after.stdout + after.stderr);
    assert.match(after.stdout, /차이 없음/);
  } finally {
    t.cleanup();
  }
});

test("같은 줄만 제거하고 나머지는 보존하며 백업한다. 다른 정의는 남기고 경고한다", () => {
  const t = makeHome();
  try {
    const kept = [
      "export PATH=\"$HOME/bin:$PATH\"  ",
      "",
      "alias 가짜=\"echo 안녕\"",
      "alias fake-tool=\"fake --run\"",
      "alias c=\"claude --model opus\"",
      "  alias claude-h=\"claude --model haiku\"",
      "# alias ㅊ=\"claude\"",
      "\ttab \\ 역슬래시 %s",
    ];
    const original = [...aliasLines, ...kept].join("\n") + "\n";
    writeFileSync(t.zshrc, original);
    chmodSync(t.zshrc, 0o640);

    const r = run(t.home, ["install"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /경고:.*: c, claude-h$/m);
    assert.equal(read(t.zshrc), kept.join("\n") + "\n" + BLOCK);
    assert.equal(statSync(t.zshrc).mode & 0o777, 0o640);
    const backups = listBackupFiles(t.backupRoot);
    assert.equal(backups.length, 1);
    assert.equal(read(backups[0]), original);

    const st = run(t.home, ["status"]);
    assert.equal(st.status, 1);
    assert.match(st.stdout, /\[중복\].*: c, claude-h$/m);
    assert.doesNotMatch(st.stdout, /source 줄이 등록되지 않음/);
  } finally {
    t.cleanup();
  }
});

test("마지막 개행이 없는 .zshrc는 개행 없이 유지한다", () => {
  const t = makeHome();
  try {
    writeFileSync(t.zshrc, `${aliasLines[0]}\nexport A=1`);
    assert.equal(run(t.home, ["install"]).status, 0);
    assert.equal(read(t.zshrc), `export A=1\n${MARKER}\n${SOURCE_LINE}`);
    const again = run(t.home, ["install"]);
    assert.match(again.stdout, /이미 등록됨/);
    assert.equal(read(t.zshrc), `export A=1\n${MARKER}\n${SOURCE_LINE}`);

    // source 줄이 이미 있으면 같은 alias 줄만 빼고 끝 모양을 지킨다.
    writeFileSync(t.zshrc, `${SOURCE_LINE}\n${aliasLines[0]}\nexport B=2`);
    assert.equal(run(t.home, ["install"]).status, 0);
    assert.equal(read(t.zshrc), `${SOURCE_LINE}\nexport B=2`);
  } finally {
    t.cleanup();
  }
});

test("심볼릭 링크 .zshrc는 링크를 유지하고 실제 파일에 쓴다", () => {
  const t = makeHome();
  try {
    mkdirSync(join(t.home, "dotfiles"));
    const real = join(t.home, "dotfiles", "zshrc");
    writeFileSync(real, "export A=1\n");
    symlinkSync("dotfiles/zshrc", t.zshrc);
    const r = run(t.home, ["install"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(lstatSync(t.zshrc).isSymbolicLink());
    assert.equal(read(real), "export A=1\n" + BLOCK);
    const [backup] = listBackupFiles(t.backupRoot);
    assert.ok(!lstatSync(backup).isSymbolicLink());
    assert.equal(read(backup), "export A=1\n");
    assert.deepEqual(readdirSync(join(t.home, "dotfiles")), ["zshrc"]);
  } finally {
    t.cleanup();
  }
});

test("반영에 실패하면 .zshrc를 그대로 두고 임시 파일을 남기지 않는다", { skip: process.getuid?.() === 0 }, () => {
  const t = makeHome();
  try {
    writeFileSync(t.zshrc, "export A=1\n");
    chmodSync(t.zshrc, 0o400);
    const r = run(t.home, ["install"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /경고: \.zshrc 등록에 실패/);
    assert.equal(read(t.zshrc), "export A=1\n");
    assert.deepEqual(readdirSync(t.home).filter((f) => f.startsWith(".zshrc")), [".zshrc"]);
  } finally {
    t.cleanup();
  }
});

test("--dry-run은 아무것도 쓰지 않고, --no-register-zshrc는 .zshrc를 건드리지 않는다", () => {
  const t = makeHome();
  try {
    const original = `${aliasLines[0]}\nexport SECRET=hidden-value\n`;
    writeFileSync(t.zshrc, original);
    const dry = run(t.home, ["install", "--dry-run"], { envVar: "HEE_TOOL_SETTINGS_HOME" });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /제거: alias ㅊ="claude"/);
    assert.ok(dry.stdout.includes(`추가: ${SOURCE_LINE}`));
    assert.doesNotMatch(dry.stdout, /hidden-value/);
    assert.equal(read(t.zshrc), original);
    assert.deepEqual(readdirSync(t.home), [".zshrc"]);

    const noReg = run(t.home, ["install", "--no-register-zshrc"]);
    assert.equal(noReg.status, 0, noReg.stderr);
    assert.equal(read(t.installed), read(SRC));
    assert.equal(read(t.zshrc), original);
  } finally {
    t.cleanup();
  }
});

test("설치본이 다르면 status 1, install이 백업 후 되돌린다. 읽을 수 없는 .zshrc는 status 2", () => {
  const t = makeHome();
  try {
    assert.equal(run(t.home, ["install"]).status, 0);
    writeFileSync(t.installed, "modified\n");
    const st = run(t.home, ["status"]);
    assert.equal(st.status, 1);
    assert.match(st.stdout, /\[내용 다름\]\s+aliases\.zsh/);
    assert.equal(run(t.home, ["install"]).status, 0);
    const backup = listBackupFiles(t.backupRoot).find((b) => b.endsWith("/aliases.zsh"));
    assert.equal(read(backup), "modified\n");

    rmSync(t.zshrc);
    mkdirSync(t.zshrc);
    assert.equal(run(t.home, ["status"]).status, 2);
  } finally {
    t.cleanup();
  }
});

test("capture는 aliases.zsh만 가져오고 미커밋 변경이 있으면 --force 없이 3으로 멈춘다", { skip: !hasGit }, () => {
  const t = makeHome();
  const repo = mkdtempSync(join(tmpdir(), "shell-tools-repo-"));
  try {
    const pkg = join(repo, "shell-tools");
    cpSync(join(PKG, "scripts"), join(pkg, "scripts"), { recursive: true });
    cpSync(join(PKG, "aliases"), join(pkg, "aliases"), { recursive: true });
    const repoCopy = join(pkg, "aliases", "aliases.zsh");
    const script = join(pkg, "scripts", "shell-tools.sh");
    const email = ["test", "example.invalid"].join("@");
    const git = (...args) => {
      const r = spawnSync("git", ["-C", repo, "-c", "user.name=tester", "-c", `user.email=${email}`, ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    git("init");
    git("add", ".");
    git("commit", "-m", "init");

    mkdirSync(dirname(t.installed), { recursive: true });
    writeFileSync(t.installed, "changed\n");
    writeFileSync(t.zshrc, "export PRIVATE=1\n");

    const dry = run(t.home, ["capture", "--dry-run"], { script });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(read(repoCopy), read(SRC));

    assert.equal(run(t.home, ["capture"], { script }).status, 0);
    assert.equal(read(repoCopy), "changed\n");
    const status = spawnSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" });
    assert.equal(status.stdout.trim(), "M shell-tools/aliases/aliases.zsh");

    writeFileSync(t.installed, "again\n");
    assert.equal(run(t.home, ["capture"], { script }).status, 3);
    assert.equal(read(repoCopy), "changed\n");
    assert.equal(run(t.home, ["capture", "--force"], { script }).status, 0);
    assert.equal(read(repoCopy), "again\n");
  } finally {
    t.cleanup();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("잘못된 옵션은 exit 2", () => {
  const t = makeHome();
  try {
    for (const args of [[], ["status", "--dry-run"], ["install", "--force"], ["capture", "--no-register-zshrc"], ["install", "--only", "aliases"]]) {
      assert.equal(run(t.home, args).status, 2, args.join(" "));
    }
  } finally {
    t.cleanup();
  }
});

test("zsh 문법 확인과, 등록한 .zshrc를 읽어 alias 8개가 정의되는지 확인한다", { skip: !hasZsh }, () => {
  const t = makeHome();
  try {
    assert.equal(spawnSync("zsh", ["-n", SRC]).status, 0);
    assert.equal(run(t.home, ["install"]).status, 0);
    assert.equal(spawnSync("zsh", ["-n", t.zshrc]).status, 0);
    const script = 'source "$HOME/.zshrc"; for k v in "${(@kv)aliases}"; do print -rn -- "$k"$\'\\0\'"$v"$\'\\0\'; done';
    const r = spawnSync("zsh", ["-f", "-c", script], {
      env: { PATH: process.env.PATH, HOME: t.home, LC_ALL: "en_US.UTF-8" },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    const parts = r.stdout.split("\0");
    const defined = {};
    for (let i = 0; i + 1 < parts.length; i += 2) defined[parts[i]] = parts[i + 1];
    for (const builtin of ["run-help", "which-command"]) delete defined[builtin];
    assert.deepEqual(defined, EXPECTED);
  } finally {
    t.cleanup();
  }
});
