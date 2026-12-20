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
  restartSeconds,
  menuHeight,
  MENU,
  DURATIONS,
  DISPLAY_SLEEP_NOW,
  shellQuote,
  buildLidWatchdogScript,
  buildRootEnableCommand,
  START_SCRIPT,
  SET_LID_FLAG_SCRIPT,
  STOP_SCRIPT,
  STATUS_SCRIPT,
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
  assert.match(cmd, /^\/usr\/bin\/pmset -a disablesleep 1 \|\| exit 1; /);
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
  });
  assert.deepEqual(parseStatus("123 0 1 0 1\ncaffeinate\n1\n", NOW), {
    pid: 123,
    until: null,
    left: null,
    allowDisplaySleep: true,
    sleepDisabled: true,
  });
  // 이전 2줄 형식 출력과도 호환
  assert.deepEqual(parseStatus("123 0 1 0\ncaffeinate\n", NOW), {
    pid: 123,
    until: null,
    left: null,
    allowDisplaySleep: true,
    sleepDisabled: false,
  });
});

test("parseStatus: caffeinate 없이 SleepDisabled=1만 켜진 시스템 고아 상태도 활성으로 인식", () => {
  assert.deepEqual(parseStatus("\n\n1\n", NOW), {
    pid: null,
    until: null,
    left: null,
    allowDisplaySleep: false,
    sleepDisabled: true,
  });
  assert.deepEqual(parseStatus("5 0 0 0 1\nzsh\n1\n", NOW), {
    pid: null,
    until: null,
    left: null,
    allowDisplaySleep: false,
    sleepDisabled: true,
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

test("statusLabel: 일반, 화면 닫힘 유지, 시스템 고아 상태", () => {
  assert.equal(statusLabel(null), "잠자기 방지 꺼짐");
  assert.equal(statusLabel({ pid: 1, until: null, left: null, sleepDisabled: false }), "잠자기 방지 켜짐 · 무기한");
  assert.equal(statusLabel({ pid: 1, until: NOW + 600, left: 600, sleepDisabled: false }), "잠자기 방지 켜짐 · 10m 남음");
  assert.equal(statusLabel({ pid: 1, until: null, left: null, sleepDisabled: true }), "잠자기 방지 켜짐 · 무기한 · 닫힘 유지");
  assert.equal(statusLabel({ pid: 1, until: NOW + 600, left: 600, sleepDisabled: true }), "잠자기 방지 켜짐 · 10m 남음 · 닫힘 유지");
  assert.equal(statusLabel({ pid: null, until: null, left: null, sleepDisabled: true }), "화면 닫힘 잠자기 방지 켜짐");
});

test("restartSeconds: 남은 시간을 잇고 무기한은 0", () => {
  assert.equal(restartSeconds(null), 0);
  assert.equal(restartSeconds({ left: null }), 0);
  assert.equal(restartSeconds({ left: 600.4 }), 600);
  assert.equal(restartSeconds({ left: 0.2 }), 1);
});

test("menuHeight: 켜져 있으면 \"잠자기 방지 끄기\" 한 줄만큼 높다", () => {
  assert.equal(menuHeight(true) - menuHeight(false), MENU.item);
});

test("menuHeight: 꺼져 있을 때도 디스플레이 옵션, 화면 닫힘 옵션, \"지금 화면 끄기\" 세 줄이 있다", () => {
  assert.equal(menuHeight(false), MENU.pad * 2 + MENU.header + MENU.item * DURATIONS.length + MENU.divider + MENU.item * 3);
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
