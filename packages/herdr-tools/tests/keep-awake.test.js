import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  caffeinateArgs,
  parseStatus,
  fmtRemain,
  statusLabel,
  menuStatus,
  restartSeconds,
  menuHeight,
  MENU,
  MENU_NOTES,
  DURATIONS,
  DISPLAY_SLEEP_NOW,
  shellQuote,
  buildLidWatchdogScript,
  buildRootEnableCommand,
  START_SCRIPT,
  SET_LID_FLAG_SCRIPT,
  STOP_SCRIPT,
  STATUS_SCRIPT,
  buildStatusScript,
  parseRegistered,
  parseLockOnLid,
  parseDuration,
  SET_DURATION_SCRIPT,
  buildEnsureLockWatchScript,
  buildSetLockOnLidScript,
  buildRegisterCommand,
  buildUnregisterCommand,
  buildUnregisterScript,
  buildEnableLidScript,
  SUDOERS_FILE,
  EXIT_LOW_BATTERY,
  LID_BATTERY_MIN,
} from "../mods/keep-awake/logic.js";

const NOW = 1_800_000_000; // 초

test("caffeinateArgs: -i 항상, -d는 디스플레이 허용이 아닐 때, -t는 시간 제한일 때", () => {
  assert.deepEqual(caffeinateArgs({ seconds: 0, allowDisplaySleep: false }), ["-i", "-d"]);
  assert.deepEqual(caffeinateArgs({ seconds: 0, allowDisplaySleep: true }), ["-i"]);
  assert.deepEqual(caffeinateArgs({ seconds: 3600, allowDisplaySleep: false }), ["-i", "-d", "-t", "3600"]);
  assert.deepEqual(caffeinateArgs({ seconds: 90.4, allowDisplaySleep: true }), ["-i", "-t", "90"]);
});

test("shellQuote: 특수문자와 작은따옴표를 안전하게 이스케이프", () => {
  assert.equal(shellQuote("/Users/x/keep-awake"), "'/Users/x/keep-awake'");
  assert.equal(shellQuote("a'b c"), "'a'\\''b c'");
  assert.equal(shellQuote("$HOME`id`"), "'$HOME`id`'");
});

test("buildRootEnableCommand: disablesleep 1 실행과 감시 프로세스 백그라운드 실행 포함", () => {
  const cmd = buildRootEnableCommand("/Users/x/state/keep-awake");
  assert.ok(cmd.includes("paused=0; if low_battery; then paused=1; fi\n/usr/bin/pmset -a disablesleep $((1 - paused)) || exit 1; "));
  assert.ok(cmd.includes("keep-awake-lid"));
  assert.ok(cmd.includes("'/Users/x/state/keep-awake'"));
  assert.ok(cmd.includes("</dev/null >/dev/null 2>&1 & echo $!"));
});

test("parseStatus: 시간 제한, 무기한, 디스플레이 플래그, 화면 닫힘 상태", () => {
  assert.deepEqual(parseStatus(`123 ${NOW + 600} 0 99 0\ncaffeinate\n0\n`, NOW), {
    pid: 123,
    until: NOW + 600,
    left: 600,
    allowDisplaySleep: false,
    sleepDisabled: false,
    lidPaused: false,
  });
  assert.deepEqual(parseStatus("123 0 1 0 1\ncaffeinate\n1\n", NOW), {
    pid: 123,
    until: null,
    left: null,
    allowDisplaySleep: true,
    sleepDisabled: true,
    lidPaused: false,
  });
  // 이전 2줄 형식 출력과도 호환
  assert.deepEqual(parseStatus("123 0 1 0\ncaffeinate\n", NOW), {
    pid: 123,
    until: null,
    left: null,
    allowDisplaySleep: true,
    sleepDisabled: false,
    lidPaused: false,
  });
});

test("parseStatus: caffeinate 없이 SleepDisabled=1만 켜진 시스템 고아 상태도 활성으로 인식", () => {
  assert.deepEqual(parseStatus("\n\n1\n", NOW), {
    pid: null,
    until: null,
    left: null,
    allowDisplaySleep: false,
    sleepDisabled: true,
    lidPaused: false,
  });
  assert.deepEqual(parseStatus("5 0 0 0 1\nzsh\n1\n", NOW), {
    pid: null,
    until: null,
    left: null,
    allowDisplaySleep: false,
    sleepDisabled: true,
    lidPaused: false,
  });
});

test("parseStatus: comm이 전체 경로여도 caffeinate로 인정", () => {
  assert.equal(parseStatus("5 0 0 0 0\n/usr/bin/caffeinate\n0\n", NOW)?.pid, 5);
});

test("parseStatus: caffeinate가 아니거나 비었거나 만료/쓰레기이고 SleepDisabled=0이면 null", () => {
  assert.equal(parseStatus("5 0 0 0\nzsh\n0\n", NOW), null);
  assert.equal(parseStatus("5 0 0 0\n\n0\n", NOW), null);
  assert.equal(parseStatus("", NOW), null);
  assert.equal(parseStatus(undefined, NOW), null);
  assert.equal(parseStatus(`5 ${NOW} 0 0\ncaffeinate\n0\n`, NOW), null); // 경계: 끝나는 시각 <= now
  assert.equal(parseStatus(`5 ${NOW - 1} 0 0\ncaffeinate\n0\n`, NOW), null);
  assert.equal(parseStatus("abc def\ncaffeinate\n0\n", NOW), null);
  assert.equal(parseStatus("-3 0 0 0\ncaffeinate\n0\n", NOW), null);
});

test("fmtRemain 경계", () => {
  const cases = [[null, "∞"], [0, "0m"], [-5, "0m"], [59, "1m"], [60, "1m"], [61, "2m"], [3600, "1h"], [3601, "1h 1m"], [9600, "2h 40m"]];
  for (const [left, want] of cases) assert.equal(fmtRemain(left), want, String(left));
});

test("statusLabel: 화면 닫힘 방지가 적용되지 않은 상태를 알린다", () => {
  assert.equal(statusLabel(null), "잠자기 방지 꺼짐");
  assert.equal(statusLabel({ pid: 1, until: null, left: null, sleepDisabled: true }), "잠자기 방지 켜짐 · 무기한");
  assert.equal(statusLabel({ pid: 1, until: NOW + 600, left: 600, sleepDisabled: true }), "잠자기 방지 켜짐 · 10m 남음");
  assert.equal(statusLabel({ pid: 1, until: null, left: null, sleepDisabled: false }), "잠자기 방지 켜짐 · 무기한 · 화면 닫으면 잠듦");
  assert.equal(statusLabel({ pid: 1, until: NOW + 600, left: 600, sleepDisabled: false }), "잠자기 방지 켜짐 · 10m 남음 · 화면 닫으면 잠듦");
  assert.equal(statusLabel({ pid: null, until: null, left: null, sleepDisabled: true }), "화면 닫힘 잠자기 방지 켜짐");
});

test("lidPaused: 켜 두었고 감시 프로세스가 살아 있는데 SleepDisabled=0일 때만", () => {
  const paused = (out) => parseStatus(out, NOW)?.lidPaused;
  assert.equal(paused("5 0 0 0 1\ncaffeinate\n0\n1\n1\n"), true);
  assert.equal(paused("5 0 0 0 1\ncaffeinate\n1\n1\n1\n"), false);
  assert.equal(paused("5 0 0 0 1\ncaffeinate\n0\n1\n0\n"), false);
  assert.equal(paused("5 0 0 0 0\ncaffeinate\n0\n1\n1\n"), false);
});

test("menuStatus: 잠자기 방지 상태와 화면을 닫았을 때의 동작을 따로 보여 준다", () => {
  const on = { pid: 1, until: null, left: null, sleepDisabled: false, lidPaused: false };
  assert.deepEqual(menuStatus(null), { ok: false, active: false, lines: ["잠자기 방지 꺼짐", "화면 닫으면 잠듦"] });
  assert.deepEqual(menuStatus({ ...on, sleepDisabled: true }), { ok: true, active: true, lines: ["잠자기 방지 켜짐 · 무기한", "화면 닫아도 잠들지 않음"] });
  assert.match(menuStatus({ ...on, lidPaused: true }).lines[1], /^화면 닫으면 잠듦 .*20%.*충전하면 복구/);
  assert.match(menuStatus(on).lines[1], /^화면 닫으면 잠듦 .*미적용/);
  assert.equal(menuStatus(on).ok, false);
});

test("restartSeconds: 남은 시간을 잇고 무기한은 0", () => {
  assert.equal(restartSeconds(null), 0);
  assert.equal(restartSeconds({ left: null }), 0);
  assert.equal(restartSeconds({ left: 600.4 }), 600);
  assert.equal(restartSeconds({ left: 0.2 }), 1);
});

test("menuHeight: 켜져 있으면 구분선과 \"잠자기 방지 끄기\" 한 줄만큼 높다", () => {
  assert.equal(menuHeight(true) - menuHeight(false), MENU.divider + MENU.item);
});

test("menuHeight: 꺼져 있을 때는 잠금 한 줄, \"지금 화면 끄기\"·옵션·등록 세 줄과 부가 설명 두 줄", () => {
  assert.equal(MENU_NOTES.length, 2);
  assert.ok(MENU_NOTES[1].includes(`${LID_BATTERY_MIN}%`));
  assert.equal(menuHeight(false), MENU.pad * 2 + MENU.status * 2 + MENU.divider + MENU.header + MENU.item * DURATIONS.length + MENU.divider + MENU.item + MENU.divider + MENU.item * 3 + MENU.notesTop + MENU.caption * 2 + MENU.notesGap);
});

test("DISPLAY_SLEEP_NOW: pmset displaysleepnow", () => {
  assert.deepEqual(DISPLAY_SLEEP_NOW, ["/usr/bin/pmset", ["displaysleepnow"]]);
});

const canRun = process.platform === "darwin" && fs.existsSync("/usr/bin/caffeinate");

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitGone(pid, tries = 40) {
  for (let i = 0; i < tries && alive(pid); i++) await sleep(50);
  return !alive(pid);
}
async function waitForFile(file, tries = 40) {
  for (let i = 0; i < tries && !fs.existsSync(file); i++) await sleep(50);
  return fs.existsSync(file);
}
const sh = (script, ...args) => execFileSync("/bin/sh", ["-c", script, "keep-awake", ...args], { encoding: "utf8" });

test("통합: 시작 → 플래그 변경 → 재시작(교체) → 중지", { skip: !canRun }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-awake-"));
  const file = path.join(dir, "state", "keep-awake");
  const pids = [];
  try {
    const args = ["5", "0", "0", ...caffeinateArgs({ seconds: 5, allowDisplaySleep: false })];
    const pid1 = Number(sh(START_SCRIPT, file, ...args).trim());
    pids.push(pid1);
    assert.ok(pid1 > 0 && alive(pid1));
    assert.equal(fs.readFileSync(file, "utf8").trim().split(" ").length, 5);
    assert.equal(fs.readFileSync(file, "utf8").trim().split(" ")[4], "0");

    sh(SET_LID_FLAG_SCRIPT, file, "1");
    assert.equal(fs.readFileSync(file, "utf8").trim().split(" ")[4], "1");
    assert.equal(Number(fs.readFileSync(file, "utf8").trim().split(" ")[0]), pid1, "플래그 변경은 caffeinate를 재시작하지 않는다");

    const now = Date.now() / 1000;
    const st = parseStatus(sh(STATUS_SCRIPT, file), now);
    assert.ok(st, "활성 상태여야 한다");
    assert.equal(st.pid, pid1);
    assert.ok(Math.abs(st.until - (now + 5)) < 3);

    const pid2 = Number(sh(START_SCRIPT, file, ...args).trim());
    pids.push(pid2);
    assert.notEqual(pid2, pid1);
    assert.ok(await waitGone(pid1), "이전 caffeinate는 교체되어 끝나야 한다");
    assert.ok(alive(pid2));

    sh(STOP_SCRIPT, file);
    assert.ok(await waitGone(pid2), "중지 후 caffeinate가 없어야 한다");
    assert.equal(fs.existsSync(file), false);
    assert.equal(parseStatus(sh(STATUS_SCRIPT, file), Date.now() / 1000), null);
  } finally {
    for (const pid of pids) { try { process.kill(pid); } catch { /* 이미 종료 */ } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("통합: 화면 닫힘 감시 프로세스는 재시작을 견디고 옵션 해제·만료·교체 시 안전하게 동작", { skip: !canRun }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-awake-lid-"));
  const file = path.join(dir, "state", "keep-awake");
  const log = path.join(dir, "pmset.log");
  const mockPmset = path.join(dir, "mock-pmset.sh");
  fs.writeFileSync(mockPmset, `#!/bin/sh\necho "$*" >> ${shellQuote(log)}\n`, { mode: 0o755 });
  const watchdog = buildLidWatchdogScript({ pmsetCmd: mockPmset, useSudo: false, interval: 0.1 });
  const pids = [];
  const spawnWatchdog = () => {
    const child = spawn("/bin/sh", ["-c", watchdog, "keep-awake-lid", file], { stdio: "ignore" });
    pids.push(child.pid);
    fs.writeFileSync(`${file}.lid`, `${child.pid}\n`);
    return child.pid;
  };
  try {
    // 1. 시작 + 재시작 중에는 disablesleep 0을 호출하지 않고 유지
    const args = ["10", "0", "1", ...caffeinateArgs({ seconds: 10, allowDisplaySleep: false })];
    const pid1 = Number(sh(START_SCRIPT, file, ...args).trim());
    pids.push(pid1);
    const w1 = spawnWatchdog();
    await sleep(250);
    assert.ok(alive(w1), "감시 프로세스가 살아 있어야 한다");
    assert.equal(fs.existsSync(log), false, "활성 중에는 disablesleep 0을 호출하지 않는다");

    const pid2 = Number(sh(START_SCRIPT, file, ...args).trim());
    pids.push(pid2);
    await sleep(300);
    assert.ok(alive(w1), "재시작 뒤에도 감시 프로세스가 이어져야 한다");
    assert.equal(fs.existsSync(log), false, "재시작 중에는 disablesleep 0을 호출하지 않는다");

    // 2. 새 감시 프로세스로 교체되면 이전 감시 프로세스는 disablesleep 0을 호출하지 않고 조용히 종료
    fs.writeFileSync(`${file}.lid`, "999999\n");
    assert.ok(await waitGone(w1), "교체된 이전 감시 프로세스는 종료해야 한다");
    assert.equal(fs.existsSync(log), false, "교체된 감시 프로세스는 pmset을 건드리지 않는다");

    // 3. 옵션 해제(lid=0) 시 자동으로 disablesleep 0 복구 후 종료
    const w2 = spawnWatchdog();
    await sleep(150);
    sh(SET_LID_FLAG_SCRIPT, file, "0");
    assert.ok(await waitForFile(log), "lid=0으로 바뀌면 disablesleep 0을 호출해야 한다");
    assert.ok(await waitGone(w2), "복구 후 감시 프로세스가 종료해야 한다");
    assert.equal(fs.readFileSync(log, "utf8").trim(), "-a disablesleep 0");

    // 4. 타이머 만료(caffeinate -t 1) 시에도 자동으로 disablesleep 0 복구 후 종료
    fs.rmSync(log, { force: true });
    const pid3 = Number(sh(START_SCRIPT, file, "1", "0", "1", ...caffeinateArgs({ seconds: 1, allowDisplaySleep: false })).trim());
    pids.push(pid3);
    const w3 = spawnWatchdog();
    assert.ok(await waitGone(pid3, 60), "1초 타이머 caffeinate는 스스로 끝나야 한다");
    assert.ok(await waitForFile(log, 40), "타이머 만료 시 disablesleep 0을 복구해야 한다");
    assert.ok(await waitGone(w3), "타이머 만료 후 감시 프로세스가 종료해야 한다");
    assert.equal(fs.readFileSync(log, "utf8").trim(), "-a disablesleep 0");
  } finally {
    for (const pid of pids) { try { process.kill(pid); } catch { /* 이미 종료 */ } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const RULE = "#501 ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1";

test("buildRegisterCommand: uid 한 줄, visudo 검증 뒤 root 0440으로 설치", () => {
  const cmd = buildRegisterCommand("501");
  assert.ok(cmd.includes(`'${RULE}'`));
  assert.ok(cmd.includes("/usr/bin/mktemp '/private/tmp/hee-keep-awake.XXXXXX'"));
  assert.ok(cmd.indexOf("/usr/sbin/visudo -cf") < cmd.indexOf("/usr/bin/install -o root -g wheel -m 0440"));
  assert.ok(cmd.endsWith(`"$tmp" '${SUDOERS_FILE}'`));
  assert.equal(SUDOERS_FILE, "/etc/sudoers.d/hee-herdr-keep-awake");
  assert.equal(buildUnregisterCommand(), `/bin/rm -f '${SUDOERS_FILE}'`);
});

test("buildRegisterCommand: 숫자가 아닌 uid는 거부", () => {
  for (const uid of ["", "abc", "501 ALL", "-1", "5\n6", "$(id)", undefined]) assert.throws(() => buildRegisterCommand(uid), String(uid));
});

test("parseRegistered: 4번째 줄만 읽고 상태가 없어도 동작", () => {
  assert.equal(parseRegistered("\n\n0\n1\n"), true);
  assert.equal(parseStatus("\n\n0\n1\n", NOW), null);
  assert.equal(parseRegistered("\n\n1\n0\n"), false);
  assert.equal(parseRegistered(""), false);
  assert.equal(parseRegistered(undefined), false);
});

const darwin = { skip: process.platform !== "darwin" };

// pmset·sudo·osascript를 가짜 스크립트로 바꾼 임시 환경. 실제 전원 설정은 건드리지 않는다.
function fakeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-awake-fake-"));
  const file = path.join(dir, "state");
  const log = path.join(dir, "log");
  const batt = path.join(dir, "batt");
  const disabled = path.join(dir, "disabled");
  const script = (name, body) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return p;
  };
  const pmset = script("pmset", `case "$*" in
  "-g batt") cat ${shellQuote(batt)} ;;
  "-g") if [ -f ${shellQuote(disabled)} ]; then echo " SleepDisabled 1"; fi ;;
  *) echo "pmset $*" >> ${shellQuote(log)} ;;
esac`);
  const sudo = script("sudo", `echo "sudo $*" >> ${shellQuote(log)}\n[ "$1 $2" = "-k -n" ] || exit 1\nshift 2\nexec "$@"`);
  const osascript = script("osascript", `echo osascript >> ${shellQuote(log)}\nexit 1`);
  const setBattery = (source, pct) => fs.writeFileSync(batt, `Now drawing from '${source}'\n -InternalBattery-0 (id=1)\t${pct}%; discharging; 1:00 remaining present: true\n`);
  const readLog = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "");
  return { dir, file, batt, disabled, log, pmset, sudo, osascript, script, setBattery, readLog };
}

function enableCode(env) {
  const enable = buildEnableLidScript({ pmsetCmd: env.pmset, sudoCmd: env.sudo, osascriptCmd: env.osascript, interval: 0.1, batteryInterval: 0.2 });
  try {
    sh(enable, env.file, "true");
    return 0;
  } catch (e) {
    return e.status;
  }
}

test("배터리 판정: 배터리 전원이고 임계값 이하일 때만 일시 해제로 시작한다", darwin, async () => {
  const env = fakeEnv();
  try {
    env.setBattery("Battery Power", LID_BATTERY_MIN);
    assert.equal(enableCode(env), EXIT_LOW_BATTERY);
    assert.doesNotMatch(env.readLog(), /disablesleep 1|osascript/);
    assert.ok(await waitGone(Number(fs.readFileSync(`${env.file}.lid`, "utf8"))));

    const passing = [
      () => env.setBattery("Battery Power", LID_BATTERY_MIN + 1),
      () => env.setBattery("Battery Power", 100),
      () => env.setBattery("AC Power", 5),
      () => fs.writeFileSync(env.batt, "Now drawing from 'Battery Power'\n"),
      () => fs.writeFileSync(env.batt, "garbage\n"),
      () => fs.rmSync(env.batt),
    ];
    for (const set of passing) {
      set();
      fs.rmSync(env.log, { force: true });
      assert.equal(enableCode(env), 0);
      assert.match(env.readLog(), /sudo -k -n .*pmset -a disablesleep 1/);
      // 상태 파일이 없으므로 감시 프로세스는 곧 복구하고 끝난다.
      assert.ok(await waitGone(Number(fs.readFileSync(`${env.file}.lid`, "utf8"))));
    }
  } finally {
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test("감시 프로세스: 배터리 부족이면 일시 해제하고 충전하면 다시 켠다. 옛 .lid가 있어도 동작", { skip: !canRun }, async () => {
  const env = fakeEnv();
  const pids = [];
  try {
    env.setBattery("Battery Power", 80);
    pids.push(Number(sh(START_SCRIPT, env.file, "20", "0", "1", ...caffeinateArgs({ seconds: 20, allowDisplaySleep: false })).trim()));
    fs.writeFileSync(`${env.file}.lid`, "999999\n"); // 이전 감시 프로세스가 남긴 파일
    assert.equal(enableCode(env), 0);
    const watchdog = Number(fs.readFileSync(`${env.file}.lid`, "utf8"));
    pids.push(watchdog);
    await sleep(600);
    assert.ok(alive(watchdog), "잔량이 충분하면 유지");
    assert.doesNotMatch(env.readLog(), /disablesleep 0/);

    env.setBattery("Battery Power", 15);
    const applied = () => env.readLog().split("\n").filter((l) => l.startsWith("pmset ")).map((l) => l.at(-1)).join("");
    const waitApplied = async (want) => {
      for (let i = 0; i < 60 && applied() !== want; i++) await sleep(50);
      assert.equal(applied(), want);
    };
    await waitApplied("10");
    await sleep(500);
    assert.equal(applied(), "10", "일시 해제는 한 번만 적용한다");
    assert.ok(alive(watchdog), "충전을 기다린다");
    assert.equal(parseStatus(sh(STATUS_SCRIPT, env.file).replace(/^((?:.*\n){2})1\n/, "$10\n"), Date.now() / 1000).lidPaused, true);
    assert.equal(enableCode(env), EXIT_LOW_BATTERY, "일시 해제 중 다시 켜도 감시 프로세스를 늘리지 않는다");
    assert.equal(Number(fs.readFileSync(`${env.file}.lid`, "utf8")), watchdog);

    env.setBattery("AC Power", 15);
    await waitApplied("101");
    env.setBattery("Battery Power", 15);
    await waitApplied("1010");

    sh(SET_LID_FLAG_SCRIPT, env.file, "0");
    assert.ok(await waitGone(watchdog), "끄면 일시 해제 중에도 종료");
    assert.equal(applied().at(-1), "0");
  } finally {
    for (const pid of pids) { try { process.kill(pid); } catch { /* 이미 종료 */ } }
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test("감시 프로세스: 배터리 부족 상태에서 켜도 충전하면 disablesleep 1을 적용한다", { skip: !canRun }, async () => {
  const env = fakeEnv();
  const pids = [];
  try {
    env.setBattery("Battery Power", 10);
    pids.push(Number(sh(START_SCRIPT, env.file, "20", "0", "1", ...caffeinateArgs({ seconds: 20, allowDisplaySleep: false })).trim()));
    assert.equal(enableCode(env), EXIT_LOW_BATTERY);
    pids.push(Number(fs.readFileSync(`${env.file}.lid`, "utf8")));
    env.setBattery("Battery Power", LID_BATTERY_MIN + 1);
    for (let i = 0; i < 60 && !/disablesleep 1/.test(env.readLog()); i++) await sleep(50);
    assert.match(env.readLog(), /pmset -a disablesleep 1/);
    sh(SET_LID_FLAG_SCRIPT, env.file, "0");
    assert.ok(await waitGone(pids[1]));
  } finally {
    for (const pid of pids) { try { process.kill(pid); } catch { /* 이미 종료 */ } }
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test("등록 명령 실행: 검증을 통과할 때만 설치하고 임시 파일은 남기지 않는다", darwin, () => {
  const env = fakeEnv();
  try {
    const sudoersFile = path.join(env.dir, "installed");
    const installCmd = env.script("install", `for a; do last=$a; src=$prev; prev=$a; done\ncp "$src" "$last"`);
    const run = (opts) => execFileSync("/bin/sh", ["-c", buildRegisterCommand(501, { sudoersFile, tmpDir: env.dir, installCmd, ...opts })]);
    const leftovers = () => fs.readdirSync(env.dir).filter((n) => n.startsWith("hee-keep-awake."));

    assert.throws(() => run({ visudoCmd: "/usr/bin/false" }));
    assert.equal(fs.existsSync(sudoersFile), false);
    assert.deepEqual(leftovers(), []);

    run(); // 실제 visudo -cf로 임시 파일의 문구를 검증한다.
    assert.equal(fs.readFileSync(sudoersFile, "utf8"), `${RULE}\n`);
    assert.deepEqual(leftovers(), []);
    assert.equal(parseRegistered(sh(buildStatusScript({ sudoersFile }), env.file)), true);
    execFileSync("/bin/sh", ["-c", buildUnregisterCommand({ sudoersFile })]);
    assert.equal(parseRegistered(sh(buildStatusScript({ sudoersFile }), env.file)), false);
  } finally {
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test("해제: 사용자 감시 프로세스가 담당 중이면 root 감시 프로세스로 넘긴다", darwin, async () => {
  const env = fakeEnv();
  const owner = spawn("/bin/sh", ["-c", "sleep 5; :", "keep-awake-lid"], { stdio: "ignore" });
  try {
    const osascript = env.script("admin", `for a; do last=$a; done\nprintf '%s' "$last" > ${shellQuote(env.log)}\ncase "$last" in *ENABLE*) echo 4242 ;; esac`);
    const script = buildUnregisterScript({ osascriptCmd: osascript });
    sh(script, env.file, "REMOVE", "ENABLE");
    assert.equal(env.readLog(), "REMOVE", "담당 중이 아니면 해제만 한다");

    fs.writeFileSync(`${env.file}.lid`, `${owner.pid}\n`);
    await sleep(100);
    sh(script, env.file, "REMOVE", "ENABLE");
    assert.equal(env.readLog(), "REMOVE || exit 1; ENABLE");
    assert.equal(fs.readFileSync(`${env.file}.lid`, "utf8"), "4242\n");
  } finally {
    owner.kill();
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test("감시 프로세스: 옛 .lid가 늦게 갱신돼도 교체로 오판하지 않고 복구한다", { skip: !canRun }, async () => {
  const env = fakeEnv();
  const pids = [];
  try {
    env.setBattery("AC Power", 80);
    pids.push(Number(sh(START_SCRIPT, env.file, "20", "0", "1", ...caffeinateArgs({ seconds: 20, allowDisplaySleep: false })).trim()));
    fs.writeFileSync(`${env.file}.lid`, "999999\n"); // 넘겨주기 전 사용자 감시 프로세스의 pid
    const watchdog = buildLidWatchdogScript({ pmsetCmd: env.pmset, interval: 0.1 });
    const child = spawn("/bin/sh", ["-c", watchdog, "keep-awake-lid", env.file], { stdio: "ignore" });
    pids.push(child.pid);
    await sleep(500); // 새 pid가 기록되지 않은 채 여러 주기가 지난다
    assert.ok(alive(child.pid), "옛 pid만 보고 끝나면 안 된다");
    assert.equal(env.readLog(), "");

    sh(SET_LID_FLAG_SCRIPT, env.file, "0");
    assert.ok(await waitGone(child.pid));
    assert.equal(env.readLog(), "pmset -a disablesleep 0\n", "옛 .lid가 남아 있어도 복구한다");
  } finally {
    for (const pid of pids) { try { process.kill(pid); } catch { /* 이미 종료 */ } }
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test("화면 닫으면 잠금: 설정은 파일로 저장되고, 잠금 함수를 쓸 수 없으면 켜지지 않는다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-awake-lock-"));
  try {
    const file = path.join(dir, "state", "keep-awake");
    const status = () => parseLockOnLid(sh(STATUS_SCRIPT, file));
    assert.equal(status(), false);
    assert.throws(() => sh(buildSetLockOnLidScript({ checkCmd: "false" }), file, "1"));
    assert.equal(status(), false);
    sh(buildSetLockOnLidScript({ checkCmd: "true" }), file, "1");
    assert.equal(status(), true);
    sh(buildSetLockOnLidScript({ checkCmd: "false" }), file, "0");
    assert.equal(status(), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("화면 닫으면 잠금: 닫힐 때마다 한 번만 잠그고, 이미 닫힌 채 시작하면 잠그지 않으며, 끄면 종료한다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-awake-lock-"));
  const file = path.join(dir, "keep-awake"), lid = path.join(dir, "closed"), log = path.join(dir, "log");
  const ensure = buildEnsureLockWatchScript({ lidClosedCmd: `[ -e ${shellQuote(lid)} ]`, lockCmd: `{ echo lock >> ${shellQuote(log)}; }`, interval: 0.05 });
  const locks = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").length : 0);
  const pause = () => new Promise((r) => setTimeout(r, 500));
  const pid = () => Number(fs.readFileSync(`${file}.lock-watch`, "utf8"));
  let w;
  try {
    sh(ensure, file);
    assert.equal(fs.existsSync(`${file}.lock-watch`), false, "꺼져 있으면 띄우지 않는다");
    fs.writeFileSync(`${file}.lock-on-lid`, "");
    fs.writeFileSync(lid, "");
    sh(ensure, file);
    w = pid();
    await pause();
    assert.equal(locks(), 0, "닫힌 채 시작");
    sh(ensure, file);
    assert.equal(pid(), w, "살아 있으면 다시 띄우지 않는다");
    fs.rmSync(lid); await pause();
    fs.writeFileSync(lid, ""); await pause();
    assert.equal(locks(), 1);
    fs.rmSync(lid); await pause();
    fs.writeFileSync(lid, ""); await pause();
    assert.equal(locks(), 2);
    fs.rmSync(`${file}.lock-on-lid`);
    assert.ok(await waitGone(w), "끄면 종료");
  } finally {
    fs.rmSync(`${file}.lock-on-lid`, { force: true });
    if (w) await waitGone(w);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("마지막에 고른 시간: 파일로 기억하고, 없거나 선택지에 없는 값이면 무기한", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keep-awake-duration-"));
  try {
    const file = path.join(dir, "state", "keep-awake");
    const saved = () => parseDuration(sh(STATUS_SCRIPT, file));
    assert.equal(saved(), 0);
    for (const { seconds } of DURATIONS) {
      sh(SET_DURATION_SCRIPT, file, String(seconds));
      assert.equal(saved(), seconds);
    }
    sh(SET_DURATION_SCRIPT, file, "77");
    assert.equal(saved(), 0);
    assert.equal(parseDuration(undefined), 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
