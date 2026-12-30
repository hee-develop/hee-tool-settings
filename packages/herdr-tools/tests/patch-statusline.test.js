import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "extensions", "statusline-patch", "patch-statusline.sh");
const INSTALLER = new URL("../scripts/hee-herdr-tools.sh", import.meta.url);
const hasJq = spawnSync("jq", ["--version"]).status === 0;
const hasRsync = spawnSync("rsync", ["--version"]).status === 0;

// 패치 전 상태줄 스크립트의 캐시 기록 블록만 담은 최소 픽스처.
const ORIGINAL = String.raw`#!/bin/bash
input=$(cat)
rate_cache="$HOME/.claude/state/rate-limits.json"
if echo "$input" | jq -e '.rate_limits | type == "object"' >/dev/null 2>&1; then
  mkdir -p "$(dirname "$rate_cache")"
  echo "$input" | jq -c --argjson now "$(date +%s)" '.rate_limits + {updated_at: $now}' \
    > "$rate_cache.tmp.$$" 2>/dev/null && mv -f "$rate_cache.tmp.$$" "$rate_cache"
fi
echo "status line"
`;

// 이메일 정규식(scan-private.sh)에 걸리지 않도록 결합해서 만든다.
const EMAIL_MAIN = ["fake-main", "example.test"].join("@");
const EMAIL_SECOND = ["fake-second", "example.test"].join("@");

function fixture(content = ORIGINAL) {
  const home = mkdtempSync(join(tmpdir(), "patch-statusline-"));
  mkdirSync(join(home, ".claude"), { recursive: true });
  const target = join(home, ".claude", "statusline-command.sh");
  writeFileSync(target, content);
  return { home, target, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

function run(home, ...args) {
  return spawnSync("sh", [SCRIPT, ...args], { env: { ...process.env, HEE_HERDR_TOOLS_HOME: home }, encoding: "utf8" });
}

function install(home, ...args) {
  return spawnSync("sh", [fileURLToPath(INSTALLER), "install", ...args], {
    env: { ...process.env, HEE_HERDR_TOOLS_HOME: home },
    encoding: "utf8",
  });
}

function backups(home) {
  const root = join(home, ".local", "state", "hee-herdr-tools", "backup");
  try {
    return readdirSync(root).map((d) => join(root, d, "statusline-command.sh"));
  } catch {
    return [];
  }
}

test("--dry-run: diff만 출력하고 파일은 바꾸지 않는다", () => {
  const f = fixture();
  try {
    const r = run(f.home, "--dry-run");
    assert.equal(r.status, 0);
    assert.match(r.stdout, /\+\s+account=\$\(jq/);
    assert.equal(readFileSync(f.target, "utf8"), ORIGINAL);
    assert.deepEqual(backups(f.home), []);
  } finally { f.cleanup(); }
});

test("적용: 패치된 블록이 들어가고 원래 줄은 사라진다", () => {
  const f = fixture();
  try {
    const r = run(f.home);
    assert.equal(r.status, 0);
    const out = readFileSync(f.target, "utf8");
    assert.match(out, /--arg account "\$account"/);
    assert.match(out, /account: \(if \$account == "" then null else \$account end\)/);
    assert.ok(!out.includes(`'.rate_limits + {updated_at: $now}'`));
    // 블록 밖은 그대로
    assert.ok(out.startsWith(ORIGINAL.split("\n").slice(0, 5).join("\n")));
    assert.ok(out.endsWith('fi\necho "status line"\n'));
  } finally { f.cleanup(); }
});

test("두 번째 실행은 멱등: 이미 적용됨, 파일 불변, 백업 추가 없음", () => {
  const f = fixture();
  try {
    assert.equal(run(f.home).status, 0);
    const once = readFileSync(f.target, "utf8");
    const nBackups = backups(f.home).length;
    const r = run(f.home);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /이미 적용됨/);
    assert.equal(readFileSync(f.target, "utf8"), once);
    assert.equal(backups(f.home).length, nBackups);
  } finally { f.cleanup(); }
});

test("적용 전 원본이 백업 디렉터리에 만들어진다", () => {
  const f = fixture();
  try {
    run(f.home);
    const list = backups(f.home);
    assert.equal(list.length, 1);
    assert.equal(readFileSync(list[0], "utf8"), ORIGINAL);
  } finally { f.cleanup(); }
});

test("알 수 없는 내용이면 종료코드 2, 파일 불변(적용·dry-run·check 모두)", () => {
  for (const content of ["echo hi\n", ORIGINAL.replace("updated_at: $now", "updated_at: $now, x: 1")]) {
    const f = fixture(content);
    try {
      for (const args of [[], ["--dry-run"], ["--check"]]) {
        const r = run(f.home, ...args);
        assert.equal(r.status, 2, args.join(" "));
        assert.equal(readFileSync(f.target, "utf8"), content);
      }
      assert.deepEqual(backups(f.home), []);
    } finally { f.cleanup(); }
  }
});

test("대상 파일이 없으면 종료코드 2", () => {
  const home = mkdtempSync(join(tmpdir(), "patch-statusline-"));
  try {
    assert.equal(run(home).status, 2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("--check: 패치 필요 1, 적용됨 0", () => {
  const f = fixture();
  try {
    assert.equal(run(f.home, "--check").status, 1);
    assert.equal(readFileSync(f.target, "utf8"), ORIGINAL);
    run(f.home);
    assert.equal(run(f.home, "--check").status, 0);
  } finally { f.cleanup(); }
});

test("알 수 없는 옵션은 종료코드 2", () => {
  const f = fixture();
  try {
    assert.equal(run(f.home, "--nope").status, 2);
  } finally { f.cleanup(); }
});

test("usage-bar를 설치하면 상태줄을 자동 패치하고, 끄거나 미리 볼 수 있다", { skip: !(hasJq && hasRsync) }, (t) => {
  const f = fixture();
  t.after(f.cleanup);
  const main = join(f.home, ".config", "herdr-app");
  const second = join(f.home, ".config", "herdr-app-2");
  mkdirSync(main, { recursive: true });
  mkdirSync(second);
  const args = ["--only", "branch-switch,usage-bar"];

  const preview = install(f.home, ...args, "--dry-run");
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /\+\s+account=/);
  assert.deepEqual(readdirSync(main), []);
  assert.deepEqual(readdirSync(second), []);
  assert.equal(readFileSync(f.target, "utf8"), ORIGINAL);
  assert.deepEqual(backups(f.home), []);

  const mainMods = join(main, "mods");
  const unselected = join(mainMods, "git-graph", "main.js");
  mkdirSync(dirname(unselected), { recursive: true });
  writeFileSync(unselected, "local version");

  const ordinary = install(f.home, ...args, "--no-patch-statusline");
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.equal(readFileSync(f.target, "utf8"), ORIGINAL);
  assert.deepEqual(readdirSync(mainMods).sort(), ["branch-switch", "git-graph", "mem-bar"]);
  assert.equal(readFileSync(unselected, "utf8"), "local version");
  assert.deepEqual(readdirSync(join(second, "mods")).sort(), ["branch-switch", "mem-bar"]);
  assert.equal(readlinkSync(join(second, "mods", "mem-bar")), join(mainMods, "mem-bar"));
  assert.equal(existsSync(join(main, "layouts")), false);

  // usage-bar가 없는 선택 설치는 상태줄을 건드리지 않는다
  assert.equal(install(f.home, "--only", "branch-switch").status, 0);
  assert.equal(readFileSync(f.target, "utf8"), ORIGINAL);

  const installed = install(f.home, ...args);
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(run(f.home, "--check").status, 0);
  const saved = backups(f.home);
  assert.equal(saved.length, 1);
  assert.equal(readFileSync(saved[0], "utf8"), ORIGINAL);
  assert.equal(install(f.home, ...args).status, 0);
  assert.deepEqual(backups(f.home), saved);
});

// 캐시 기록이 없는 상태줄(settings.json 의 statusLine.command 가 가리킴)에는 input=$(cat) 뒤에 블록 전체를 넣는다.
const NO_CACHE = String.raw`#!/bin/bash
input=$(cat)
model=$(echo "$input" | jq -r '.model.display_name')
echo "$model"
`;

function settingsFixture(content, command = "~/.claude/statusline.sh") {
  const f = fixture();
  const target = join(f.home, ".claude", "statusline.sh");
  writeFileSync(target, content);
  writeFileSync(join(f.home, ".claude", "settings.json"), JSON.stringify({ statusLine: { type: "command", command } }));
  return { ...f, target };
}

test("settings.json 의 상태줄에 캐시 기록 블록을 새로 넣는다", { skip: !hasJq }, () => {
  const f = settingsFixture(NO_CACHE);
  try {
    assert.equal(run(f.home, "--check").status, 1);
    const r = run(f.home);
    assert.equal(r.status, 0, r.stderr);
    const out = readFileSync(f.target, "utf8");
    assert.ok(out.startsWith("#!/bin/bash\ninput=$(cat)\n\n# usage-bar"));
    assert.ok(out.endsWith(`echo "$model"\n`));
    assert.match(out, /rate-limits\.json/);
    assert.equal(run(f.home, "--check").status, 0);
    // 기본 경로(statusline-command.sh)는 건드리지 않는다
    assert.equal(readFileSync(join(f.home, ".claude", "statusline-command.sh"), "utf8"), ORIGINAL);

    // 패치된 상태줄을 실행하면 캐시가 생긴다
    const now = Math.floor(Date.now() / 1000);
    const input = JSON.stringify({ model: { display_name: "m" }, rate_limits: { five_hour: { used_percentage: 3, resets_at: now + 60 } } });
    const ran = spawnSync("bash", [f.target], { input, env: { ...process.env, HOME: f.home, CLAUDE_CONFIG_DIR: f.home }, encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr);
    const cache = JSON.parse(readFileSync(join(f.home, ".claude", "state", "rate-limits.json"), "utf8"));
    assert.equal(cache.five_hour.used_percentage, 3);
    assert.equal(cache.account, null);
  } finally { f.cleanup(); }
});

test("input=$(cat) 줄이 없거나 rate-limits.json 을 다르게 다루면 고치지 않는다", { skip: !hasJq }, () => {
  for (const content of ["#!/bin/bash\necho hi\n", "#!/bin/bash\ninput=$(cat)\ncat ~/.claude/state/rate-limits.json\n"]) {
    const f = settingsFixture(content);
    try {
      assert.equal(run(f.home).status, 2);
      assert.equal(readFileSync(f.target, "utf8"), content);
    } finally { f.cleanup(); }
  }
});

test("알 수 없는 선택이나 패치할 수 없는 상태줄은 설치 전에 거부한다", { skip: !(hasJq && hasRsync) }, (t) => {
  const f = fixture("echo custom\n");
  t.after(f.cleanup);
  const main = join(f.home, ".config", "herdr-app");
  mkdirSync(main, { recursive: true });
  for (const args of [
    ["--only", "branch-switch,typo"],
    ["--only", "branch-switch,"],
    ["--only", "branch-switch", "--patch-statusline"],
  ]) {
    const result = install(f.home, ...args);
    assert.equal(result.status, 2, result.stderr);
    assert.deepEqual(readdirSync(main), []);
    assert.equal(readFileSync(f.target, "utf8"), "echo custom\n");
    assert.deepEqual(backups(f.home), []);
  }
});

test("패치된 스크립트 실행: 캐시에 account 기록(CLAUDE_CONFIG_DIR 우선, 없으면 HOME, 못 구하면 null)", { skip: !hasJq && "jq 없음" }, () => {
  const f = fixture();
  try {
    assert.equal(run(f.home).status, 0);
    const input = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 40, resets_at: 2000 }, seven_day: { used_percentage: 21, resets_at: 3000 } } });
    const account = (email) => JSON.stringify({ oauthAccount: { emailAddress: email } });
    const exec = (fakeHome, extraEnv = {}) => {
      const env = { ...process.env, HOME: fakeHome, ...extraEnv };
      if (!("CLAUDE_CONFIG_DIR" in extraEnv)) delete env.CLAUDE_CONFIG_DIR;
      const r = spawnSync("bash", [f.target], { input, env, encoding: "utf8" });
      assert.equal(r.status, 0);
      return JSON.parse(readFileSync(join(fakeHome, ".claude", "state", "rate-limits.json"), "utf8"));
    };

    // 메인: $HOME/.claude.json
    const h1 = mkdtempSync(join(tmpdir(), "patch-statusline-h-"));
    writeFileSync(join(h1, ".claude.json"), account(EMAIL_MAIN));
    const c1 = exec(h1);
    assert.equal(c1.account, EMAIL_MAIN);
    assert.deepEqual(c1.five_hour, { used_percentage: 40, resets_at: 2000 });
    assert.deepEqual(c1.seven_day, { used_percentage: 21, resets_at: 3000 });
    assert.equal(typeof c1.updated_at, "number");

    // 두 번째 계정: CLAUDE_CONFIG_DIR의 .claude.json
    const second = join(h1, "second");
    mkdirSync(second);
    writeFileSync(join(second, ".claude.json"), account(EMAIL_SECOND));
    assert.equal(exec(h1, { CLAUDE_CONFIG_DIR: second }).account, EMAIL_SECOND);

    // .claude.json이 없으면 account는 null이고 나머지는 보존
    const h2 = mkdtempSync(join(tmpdir(), "patch-statusline-h-"));
    const c2 = exec(h2);
    assert.equal(c2.account, null);
    assert.deepEqual(c2.five_hour, { used_percentage: 40, resets_at: 2000 });
    assert.deepEqual(c2.seven_day, { used_percentage: 21, resets_at: 3000 });

    // 깨진 .claude.json도 캐시 쓰기를 막지 않는다
    writeFileSync(join(h2, ".claude.json"), "not json");
    assert.equal(exec(h2).account, null);
    for (const d of [h1, h2]) rmSync(d, { recursive: true, force: true });
  } finally { f.cleanup(); }
});

test("단일 jq 통합 형태 상태줄 스크립트는 --check에서 이미 적용됨(0)을 반환한다", () => {
  const singleJq = String.raw`#!/bin/bash
parsed=$(jq -r '.oauthAccount.emailAddress // "" | (.rate_limits + {updated_at: $now, account: $acc} | tojson)' 2>/dev/null)
rate_cache="$HOME/.claude/state/rate-limits.json"
`;
  const f = fixture(singleJq);
  try {
    const r = run(f.home, "--check");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /이미 적용됨/);
  } finally { f.cleanup(); }
});

test("주석에만 키워드가 들어 있는 가짜 파일은 --check에서 2(알 수 없는 내용)를 반환한다", () => {
  const commentOnly = String.raw`#!/bin/bash
# .oauthAccount.emailAddress
# rate-limits.json
# {updated_at: $now, account: $acc}
echo "not patched"
`;
  const f = fixture(commentOnly);
  try {
    const r = run(f.home, "--check");
    assert.equal(r.status, 2, r.stdout + r.stderr);
  } finally { f.cleanup(); }
});
