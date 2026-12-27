import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const REGISTER = join(PKG, "scripts", "register-settings.sh");
const CLI = join(PKG, "scripts", "agy-tools.sh");
const SRC_STATUSLINE = join(PKG, "statusline", "statusline.sh");
const SRC_TITLE = join(PKG, "title", "title.sh");
const hasJq = spawnSync("jq", ["--version"]).status === 0;

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), "agy-tools-test-"));
  return {
    home,
    agyDir: join(home, ".gemini", "antigravity-cli"),
    settings: join(home, ".gemini", "antigravity-cli", "settings.json"),
    backupRoot: join(home, ".local", "state", "hee-tool-settings", "agy-tools", "backup"),
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}

function runScript(script, home, args, { envVar = "HEE_AGY_TOOLS_HOME" } = {}) {
  const env = { ...process.env };
  delete env.HEE_AGY_TOOLS_HOME;
  delete env.HEE_TOOL_SETTINGS_HOME;
  env[envVar] = home;
  return spawnSync("sh", [script, ...args], { env, encoding: "utf8" });
}

function listBackupFiles(backupRoot) {
  if (!existsSync(backupRoot)) return [];
  const out = [];
  for (const stamp of readdirSync(backupRoot)) {
    const dir = join(backupRoot, stamp);
    for (const f of readdirSync(dir)) {
      out.push(`${stamp}/${f}`);
    }
  }
  return out.sort();
}

// ---- register-settings.sh ----

test("register-settings: --check는 미등록 시 1, 등록 후 0을 반환한다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    // settings.json 없음 -> 1
    assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 1);

    // 적용 -> 0
    const apply = runScript(REGISTER, t.home, []);
    assert.equal(apply.status, 0, apply.stderr);
    assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 0);

    const parsed = JSON.parse(readFileSync(t.settings, "utf8"));
    assert.deepEqual(parsed.statusLine, {
      type: "command",
      command: "~/.gemini/antigravity-cli/statusline.sh",
      enabled: true,
      stack_with_default: true,
    });
    assert.deepEqual(parsed.title, {
      type: "command",
      command: "~/.gemini/antigravity-cli/title.sh",
      enabled: true,
    });
  } finally {
    t.cleanup();
  }
});

test("register-settings: --dry-run은 diff만 출력하고 파일을 만들거나 바꾸지 않는다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    const rMissing = runScript(REGISTER, t.home, ["--dry-run"]);
    assert.equal(rMissing.status, 0, rMissing.stderr);
    assert.match(rMissing.stdout, /\+.*"statusLine"/);
    assert.match(rMissing.stdout, /\+.*"title"/);
    assert.ok(!existsSync(t.settings));

    mkdirSync(t.agyDir, { recursive: true });
    const orig = JSON.stringify({ theme: "catppuccin" }, null, 2) + "\n";
    writeFileSync(t.settings, orig);
    const rExist = runScript(REGISTER, t.home, ["--dry-run"]);
    assert.equal(rExist.status, 0, rExist.stderr);
    assert.match(rExist.stdout, /\+.*"statusLine"/);
    assert.equal(readFileSync(t.settings, "utf8"), orig);
    assert.deepEqual(listBackupFiles(t.backupRoot), []);
  } finally {
    t.cleanup();
  }
});

test("register-settings: 기존 최상위 키를 보존하고 멱등하게 동작한다(재실행 시 백업 없음)", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    mkdirSync(t.agyDir, { recursive: true });
    const initial = JSON.stringify({ theme: "dark", model: "gemini", extra: { a: 1 } }, null, 2) + "\n";
    writeFileSync(t.settings, initial, { mode: 0o640 });

    const r1 = runScript(REGISTER, t.home, []);
    assert.equal(r1.status, 0, r1.stderr);
    const updated = JSON.parse(readFileSync(t.settings, "utf8"));
    assert.equal(updated.theme, "dark");
    assert.equal(updated.model, "gemini");
    assert.deepEqual(updated.extra, { a: 1 });
    assert.equal(statSync(t.settings).mode & 0o777, 0o640);
    assert.equal(listBackupFiles(t.backupRoot).length, 1);

    const beforeContent = readFileSync(t.settings, "utf8");
    const beforeMtime = statSync(t.settings).mtimeMs;
    spawnSync("sleep", ["1.1"]);

    const r2 = runScript(REGISTER, t.home, []);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /이미 등록됨/);
    assert.equal(readFileSync(t.settings, "utf8"), beforeContent);
    assert.equal(statSync(t.settings).mtimeMs, beforeMtime);
    assert.equal(listBackupFiles(t.backupRoot).length, 1);
  } finally {
    t.cleanup();
  }
});

test("register-settings: 절대경로($AGY_DIR/...)로 이미 등록된 설정도 등록된 것으로 본다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    mkdirSync(t.agyDir, { recursive: true });
    writeFileSync(
      t.settings,
      JSON.stringify({
        statusLine: {
          type: "command",
          command: join(t.agyDir, "statusline.sh"),
          enabled: true,
          stack_with_default: true,
        },
        title: {
          type: "command",
          command: join(t.agyDir, "title.sh"),
          enabled: true,
        },
      }),
    );
    assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 0);
    const r = runScript(REGISTER, t.home, []);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /이미 등록됨/);
  } finally {
    t.cleanup();
  }
});

test("register-settings: --only statusline / --only title 및 잘못된 --only 처리", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    assert.equal(runScript(REGISTER, t.home, ["--only", "statusline"]).status, 0);
    let parsed = JSON.parse(readFileSync(t.settings, "utf8"));
    assert.ok(parsed.statusLine);
    assert.equal(parsed.title, undefined);
    assert.equal(runScript(REGISTER, t.home, ["--check", "--only", "statusline"]).status, 0);
    assert.equal(runScript(REGISTER, t.home, ["--check", "--only", "title"]).status, 1);
    assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 1);

    assert.equal(runScript(REGISTER, t.home, ["--only", "title"]).status, 0);
    parsed = JSON.parse(readFileSync(t.settings, "utf8"));
    assert.ok(parsed.statusLine);
    assert.ok(parsed.title);
    assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 0);

    assert.equal(runScript(REGISTER, t.home, ["--only", "unknown"]).status, 2);
  } finally {
    t.cleanup();
  }
});

test("register-settings: 잘못된 JSON 또는 객체가 아닌 JSON이면 exit 2, 원본 보존", { skip: !hasJq }, () => {
  for (const bad of ["{ broken json", "[]\n"]) {
    const t = makeHome();
    try {
      mkdirSync(t.agyDir, { recursive: true });
      writeFileSync(t.settings, bad);
      for (const args of [[], ["--dry-run"], ["--check"]]) {
        const r = runScript(REGISTER, t.home, args);
        assert.equal(r.status, 2, args.join(" "));
        assert.equal(readFileSync(t.settings, "utf8"), bad);
      }
      assert.deepEqual(listBackupFiles(t.backupRoot), []);
    } finally {
      t.cleanup();
    }
  }
});

// ---- agy-tools.sh ----

test("agy-tools: 빈 임시 홈에서 status(1) -> install -> 파일·권한(755)·설정 등록 -> status(0) -> 수정 후 status(1)", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    const s1 = runScript(CLI, t.home, ["status"]);
    assert.equal(s1.status, 1);
    assert.match(s1.stdout, /\[홈에 없음\]\s+statusline\.sh/);
    assert.match(s1.stdout, /\[홈에 없음\]\s+title\.sh/);
    assert.match(s1.stdout, /\[설정\]/);

    const inst = runScript(CLI, t.home, ["install"]);
    assert.equal(inst.status, 0, inst.stderr);

    const dstSl = join(t.agyDir, "statusline.sh");
    const dstTitle = join(t.agyDir, "title.sh");
    assert.equal(readFileSync(dstSl, "utf8"), readFileSync(SRC_STATUSLINE, "utf8"));
    assert.equal(readFileSync(dstTitle, "utf8"), readFileSync(SRC_TITLE, "utf8"));
    assert.equal(statSync(dstSl).mode & 0o777, 0o755);
    assert.equal(statSync(dstTitle).mode & 0o777, 0o755);
    assert.equal(runScript(REGISTER, t.home, ["--check"]).status, 0);

    const s2 = runScript(CLI, t.home, ["status"]);
    assert.equal(s2.status, 0, s2.stderr);
    assert.match(s2.stdout, /차이 없음/);

    // 수정 후 status exit 1 + 재설치 시 백업 생성 확인
    writeFileSync(dstSl, "#!/bin/bash\necho modified\n");
    chmodSync(dstSl, 0o644);
    const s3 = runScript(CLI, t.home, ["status"]);
    assert.equal(s3.status, 1);
    assert.match(s3.stdout, /\[내용 다름\]\s+statusline\.sh/);

    const inst2 = runScript(CLI, t.home, ["install"]);
    assert.equal(inst2.status, 0, inst2.stderr);
    assert.equal(statSync(dstSl).mode & 0o777, 0o755);
    const backups = listBackupFiles(t.backupRoot);
    assert.ok(backups.some((b) => b.endsWith("/statusline.sh")));
  } finally {
    t.cleanup();
  }
});

test("agy-tools: install --only, --no-register-settings, --dry-run, HEE_TOOL_SETTINGS_HOME 폴백", { skip: !hasJq }, () => {
  // --only statusline
  const t1 = makeHome();
  try {
    const r = runScript(CLI, t1.home, ["install", "--only", "statusline"], {
      envVar: "HEE_TOOL_SETTINGS_HOME",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(t1.agyDir, "statusline.sh")));
    assert.ok(!existsSync(join(t1.agyDir, "title.sh")));
    const parsed = JSON.parse(readFileSync(t1.settings, "utf8"));
    assert.ok(parsed.statusLine);
    assert.equal(parsed.title, undefined);
  } finally {
    t1.cleanup();
  }

  // --no-register-settings
  const t2 = makeHome();
  try {
    const r = runScript(CLI, t2.home, ["install", "--no-register-settings"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(join(t2.agyDir, "statusline.sh")));
    assert.ok(existsSync(join(t2.agyDir, "title.sh")));
    assert.ok(!existsSync(t2.settings));
  } finally {
    t2.cleanup();
  }

  // --dry-run
  const t3 = makeHome();
  try {
    const r = runScript(CLI, t3.home, ["install", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(t3.agyDir));
    assert.deepEqual(listBackupFiles(t3.backupRoot), []);
  } finally {
    t3.cleanup();
  }
});

test("agy-tools: capture --dry-run은 저장소를 건드리지 않고 차이를 출력하며 잘못된 옵션은 exit 2", () => {
  const t = makeHome();
  try {
    mkdirSync(t.agyDir, { recursive: true });
    writeFileSync(join(t.agyDir, "statusline.sh"), "#!/bin/bash\necho changed\n");
    const capDry = runScript(CLI, t.home, ["capture", "--dry-run"]);
    assert.equal(capDry.status, 0, capDry.stderr);
    assert.match(capDry.stdout, /가져옴:.*statusline\.sh/);

    assert.equal(runScript(CLI, t.home, ["status", "--only", "statusline"]).status, 2);
    assert.equal(runScript(CLI, t.home, ["install", "--force"]).status, 2);
    assert.equal(runScript(CLI, t.home, ["capture", "--no-register-settings"]).status, 2);
    assert.equal(runScript(CLI, t.home, ["status", "--bogus"]).status, 2);
  } finally {
    t.cleanup();
  }
});

// ---- register-hooks.sh / ko-title 설치 ----

const REGISTER_HOOKS = join(PKG, "scripts", "register-hooks.sh");

test("register-hooks: 다른 훅을 보존하고 등록하며 재실행하면 바꾸지 않는다", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    const hooks = join(t.home, ".gemini", "config", "hooks.json");
    mkdirSync(dirname(hooks), { recursive: true });
    const other = { SessionStart: [{ type: "command", command: "other.sh", timeout: 10 }] };
    const orig = JSON.stringify({ "herdr-resume": other });
    writeFileSync(hooks, orig, { mode: 0o640 });

    assert.equal(runScript(REGISTER_HOOKS, t.home, ["--check"]).status, 1);
    assert.equal(runScript(REGISTER_HOOKS, t.home, ["--dry-run"]).status, 0);
    assert.equal(readFileSync(hooks, "utf8"), orig);

    const r = runScript(REGISTER_HOOKS, t.home, []);
    assert.equal(r.status, 0, r.stderr);
    const after = readFileSync(hooks, "utf8");
    assert.deepEqual(JSON.parse(after), {
      "herdr-resume": other,
      "ko-title": {
        Stop: [{ type: "command", command: "~/.gemini/antigravity-cli/ko-title.py", timeout: 5 }],
      },
    });
    assert.equal(statSync(hooks).mode & 0o777, 0o640);
    assert.equal(listBackupFiles(t.backupRoot).length, 1);

    assert.match(runScript(REGISTER_HOOKS, t.home, []).stdout, /이미 등록됨/);
    assert.equal(readFileSync(hooks, "utf8"), after);
    assert.equal(runScript(REGISTER_HOOKS, t.home, ["--check"]).status, 0);
  } finally {
    t.cleanup();
  }
});

test("register-hooks: 객체가 아닌 JSON이면 exit 2, 원본 보존", { skip: !hasJq }, () => {
  const t = makeHome();
  try {
    const hooks = join(t.home, ".gemini", "config", "hooks.json");
    mkdirSync(dirname(hooks), { recursive: true });
    for (const bad of ["{ broken json", "[]\n"]) {
      writeFileSync(hooks, bad);
      for (const args of [[], ["--dry-run"], ["--check"]]) {
        assert.equal(runScript(REGISTER_HOOKS, t.home, args).status, 2);
        assert.equal(readFileSync(hooks, "utf8"), bad);
      }
    }
  } finally {
    t.cleanup();
  }
});

test("agy-tools: --only ko-title은 스크립트와 훅만 설치하고 --no-register-hooks는 훅을 건너뛴다", { skip: !hasJq }, () => {
  for (const skipHooks of [false, true]) {
    const t = makeHome();
    try {
      const args = ["install", "--only", "ko-title", ...(skipHooks ? ["--no-register-hooks"] : [])];
      const r = runScript(CLI, t.home, args);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(statSync(join(t.agyDir, "ko-title.py")).mode & 0o777, 0o755);
      assert.ok(!existsSync(join(t.agyDir, "title.sh")));
      assert.ok(!existsSync(t.settings));
      assert.equal(existsSync(join(t.home, ".gemini", "config", "hooks.json")), !skipHooks);
      assert.equal(runScript(CLI, t.home, ["status", "--no-register-hooks"]).status, 2);
    } finally {
      t.cleanup();
    }
  }
});
