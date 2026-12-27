import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PATCH = join(ROOT, "extensions", "keybindings", "patch-keys.sh");
const INSTALLER = join(ROOT, "scripts", "hee-herdr-tools.sh");
const skip = ["jq", "rsync"].some((c) => spawnSync(c, ["--version"]).status !== 0);

const ORIGINAL = `${JSON.stringify({
  global: { "cmd-t": "tab.new", "cmd-]": "agent.next", "cmd-[": "agent.prev", "cmd-n": { command: "space.new", args: {} } },
  terminal: { "cmd-c": "terminal.copy", "alt-left": "send:ESCb" },
}, null, 2)}\n`.replace("ESC", "\\u001b");
const EXPECTED = ORIGINAL
  .replace("agent.next", "space-history.forward")
  .replace("agent.prev", "space-history.back")
  .replace('"args": {}\n    }\n', '"args": {}\n    },\n    "cmd-ctrl-[": "agent.prev",\n    "cmd-ctrl-]": "agent.next"\n');

function fixture(t, { main = ORIGINAL, second } = {}) {
  const home = mkdtempSync(join(tmpdir(), "patch-keys-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const files = {};
  for (const [name, content] of [["herdr-app", main], ["herdr-app-2", second]]) {
    if (content === undefined) continue;
    mkdirSync(join(home, ".config", name), { recursive: true });
    files[name] = join(home, ".config", name, "keys.json");
    if (content !== null) writeFileSync(files[name], content);
  }
  const run = (script, ...args) =>
    spawnSync("sh", [script, ...args], { env: { ...process.env, HEE_HERDR_TOOLS_HOME: home }, encoding: "utf8" });
  return { home, main: files["herdr-app"], second: files["herdr-app-2"], run, backupRoot: join(home, ".local/state/hee-herdr-tools/backup") };
}

test("patch-keys: 정한 키만 바꾸고 나머지 값·순서·이스케이프는 그대로 두며 원본을 백업한다", { skip }, (t) => {
  const f = fixture(t);
  assert.equal(f.run(PATCH, "--check").status, 1);
  const r = f.run(PATCH);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /cmd-\[: agent\.prev -> space-history\.back/);
  assert.equal(readFileSync(f.main, "utf8"), EXPECTED);
  const [stamp] = readdirSync(f.backupRoot);
  assert.equal(readFileSync(join(f.backupRoot, stamp, "keys/herdr-app/keys.json"), "utf8"), ORIGINAL);
  assert.equal(f.run(PATCH, "--check").status, 0);
});

test("patch-keys: 이미 반영돼 있으면 서식이 달라도 다시 쓰지 않는다", { skip }, (t) => {
  const compact = JSON.stringify(JSON.parse(EXPECTED));
  const f = fixture(t, { main: compact });
  assert.equal(f.run(PATCH).status, 0);
  assert.equal(readFileSync(f.main, "utf8"), compact);
  assert.equal(existsSync(f.backupRoot), false);
});

test("patch-keys: --dry-run은 diff만 출력한다", { skip }, (t) => {
  const f = fixture(t);
  const r = f.run(PATCH, "--dry-run");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^\+.*space-history\.back/m);
  assert.equal(readFileSync(f.main, "utf8"), ORIGINAL);
  assert.equal(existsSync(f.backupRoot), false);
});

test("patch-keys: 두 번째 홈도 고치고, 파일이 없으면 만들지 않는다", { skip }, (t) => {
  const f = fixture(t, { main: null, second: ORIGINAL });
  assert.equal(f.run(PATCH).status, 0);
  assert.equal(existsSync(f.main), false);
  assert.equal(readFileSync(f.second, "utf8"), EXPECTED);
});

test("patch-keys: 읽을 수 없는 파일은 그대로 두고 종료코드 2", { skip }, (t) => {
  for (const broken of ["{ broken", "", "[]", '{"global": []}']) {
    const f = fixture(t, { main: broken, second: ORIGINAL });
    assert.equal(f.run(PATCH).status, 2, broken);
    assert.equal(readFileSync(f.main, "utf8"), broken);
    assert.equal(readFileSync(f.second, "utf8"), EXPECTED);
  }
});

test("install: keybindings를 고르면 반영하고, 다른 항목만 고르거나 --no-patch-keys면 그대로 둔다", { skip }, (t) => {
  const f = fixture(t);
  assert.equal(f.run(INSTALLER, "install", "--only", "layout").status, 0);
  assert.equal(f.run(INSTALLER, "install", "--only", "keybindings", "--no-patch-keys").status, 0);
  assert.equal(readFileSync(f.main, "utf8"), ORIGINAL);
  assert.match(f.run(INSTALLER, "status").stdout, /\[단축키\]/);
  assert.equal(f.run(INSTALLER, "install", "--only", "keybindings").status, 0);
  assert.equal(readFileSync(f.main, "utf8"), EXPECTED);
  assert.doesNotMatch(f.run(INSTALLER, "status").stdout, /\[단축키\]/);
});
