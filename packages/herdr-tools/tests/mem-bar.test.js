import test from "node:test";
import assert from "node:assert/strict";
import { parseRate, fmtLeft, parseMem, isHot, clampRatio, gaugeWidth, fmtPct, fmtGb, memLabel, memTooltip, pressureLabel, HOT_PERCENT, fmtAge } from "../mods/mem-bar/logic.js";

const NOW = 1_800_000_000; // 초

test("parseRate: 정상 값, 남은 시간 계산", () => {
  const text = JSON.stringify({
    five_hour: { used_percentage: 42.5, resets_at: NOW + 3600 },
    seven_day: { used_percentage: 10, resets_at: NOW + 3 * 86400 },
    updated_at: NOW - 5,
  });
  assert.deepEqual(parseRate(text, NOW), { h5: { pct: 42.5, left: 3600 }, d7: { pct: 10, left: 3 * 86400 }, updatedAt: NOW - 5, account: null });
});

test("parseRate: resets_at이 지났거나 같으면 pct·left는 null(\"--\")", () => {
  const text = JSON.stringify({
    five_hour: { used_percentage: 99, resets_at: NOW - 1 },
    seven_day: { used_percentage: 50, resets_at: NOW }, // 경계: <= now 이면 지남
  });
  const r = parseRate(text, NOW);
  assert.deepEqual([r.h5, r.d7], [{ pct: null, left: null }, { pct: null, left: null }]);
  // 1초 남았으면 아직 유효
  assert.deepEqual(parseRate(JSON.stringify({ five_hour: { used_percentage: 1, resets_at: NOW + 1 } }), NOW).h5, { pct: 1, left: 1 });
});

test("parseRate: resets_at 없음/문자열 숫자/잘못된 창", () => {
  const r = parseRate(JSON.stringify({ five_hour: { used_percentage: 7 }, seven_day: { used_percentage: "x", resets_at: NOW + 60 } }), NOW);
  assert.deepEqual(r.h5, { pct: 7, left: null });
  assert.equal(r.d7, null); // used_percentage가 숫자가 아님
  assert.equal(parseRate(JSON.stringify({ five_hour: { used_percentage: 3, resets_at: String(NOW + 60) } }), NOW).h5.left, 60);
  assert.equal(parseRate("{}", NOW), null);
  assert.equal(parseRate(JSON.stringify({ five_hour: null, seven_day: null }), NOW), null);
  assert.throws(() => parseRate("not json", NOW));
});

test("parseRate: updatedAt(캐시 갱신 시각, 초)", () => {
  const w = { five_hour: { used_percentage: 1, resets_at: NOW + 60 } };
  assert.equal(parseRate(JSON.stringify({ ...w, updated_at: 1500 }), NOW).updatedAt, 1500);
  assert.equal(parseRate(JSON.stringify(w), NOW).updatedAt, null); // 없음
  assert.equal(parseRate(JSON.stringify({ ...w, updated_at: 0 }), NOW).updatedAt, null);
  assert.equal(parseRate(JSON.stringify({ ...w, updated_at: "x" }), NOW).updatedAt, null);
});

test("parseRate: account는 비어 있지 않은 문자열만 통과, 나머지는 null", () => {
  const w = { five_hour: { used_percentage: 1, resets_at: NOW + 60 } };
  const account = (v) => parseRate(JSON.stringify({ ...w, account: v }), NOW).account;
  assert.equal(account("person-a"), "person-a");
  assert.equal(account(""), null);
  assert.equal(account(5), null);
  assert.equal(account(null), null);
  assert.equal(parseRate(JSON.stringify(w), NOW).account, null); // 필드 없음
  // account가 있어도 창 값은 그대로
  assert.deepEqual(parseRate(JSON.stringify({ ...w, account: "person-a" }), NOW).h5, { pct: 1, left: 60 });
});

test("fmtLeft: 영어 한 글자 단위(m/h/d) 경계", () => {
  assert.equal(fmtLeft(null), "");
  assert.equal(fmtLeft(undefined), "");
  assert.equal(fmtLeft(0), "0m");
  assert.equal(fmtLeft(59), "0m");
  assert.equal(fmtLeft(42 * 60), "42m");
  assert.equal(fmtLeft(59 * 60 + 59), "59m");
  assert.equal(fmtLeft(3600), "1h");
  assert.equal(fmtLeft(2 * 3600 + 40 * 60), "2h 40m");
  assert.equal(fmtLeft(24 * 3600), "1d");
  assert.equal(fmtLeft(5 * 86400 + 7 * 3600 + 59 * 60), "5d 7h");
  assert.equal(fmtLeft(23 * 3600 + 59 * 60), "23h 59m");
});

test("90% 경계: isHot", () => {
  assert.equal(HOT_PERCENT, 90);
  assert.equal(isHot(89.99), false);
  assert.equal(isHot(90), true);
  assert.equal(isHot(100), true);
  assert.equal(isHot(0), false);
});

test("clampRatio / gaugeWidth / fmtPct", () => {
  assert.equal(clampRatio(-0.5), 0);
  assert.equal(clampRatio(0.4), 0.4);
  assert.equal(clampRatio(1.7), 1);
  assert.equal(gaugeWidth(48, 0.5), 24);
  assert.equal(gaugeWidth(48, 1), 48);
  assert.equal(gaugeWidth(48, 0), 0);
  assert.equal(fmtPct(5), "5%"); // 앞쪽 공백으로 폭을 맞추지 않는다
  assert.equal(fmtPct(89.6), "90%");
  assert.equal(fmtPct(100), "100%");
});

const VM = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               1000.
Pages purgeable:                          100.
Pages wired down:                         200.
Pages occupied by compressor:             300.
`;

test("parseMem: 사용량 = (internal - purgeable + wired + compressed) * page", () => {
  const out = `${17179869184}\n16384\n1000\n1\n${VM}`;
  const m = parseMem(out);
  assert.equal(m.total, 17179869184);
  assert.equal(m.used, (1000 - 100 + 200 + 300) * 16384);
  assert.deepEqual([m.app, m.wired, m.compressed], [900 * 16384, 200 * 16384, 300 * 16384]);
  assert.equal(m.pressure, "normal");
  assert.equal(parseMem(`1\n1\n0\n2\n`).pressure, "warning");
  assert.equal(parseMem(`${17179869184}\n16384\n1000\n4\n${VM}`).pressure, "critical");
  assert.equal(parseMem(`${17179869184}\n16384\n1000\n9\n${VM}`).pressure, "unknown");
});

test("parseMem: 잘못된 출력은 null", () => {
  assert.equal(parseMem(""), null);
  assert.equal(parseMem("0\n16384\n1\n1\n"), null); // total 0
  assert.equal(parseMem("100\n0\n1\n1\n"), null); // page 0
  assert.equal(parseMem("abc\n16384\n1\n1\n"), null); // NaN
});

test("fmtGb / memLabel / memTooltip / pressureLabel", () => {
  assert.equal(fmtGb(1024 ** 3), " 1.0");
  assert.equal(fmtGb(12.34 * 1024 ** 3), "12.3");
  assert.equal(memLabel({ used: 8 * 1024 ** 3, total: 16 * 1024 ** 3 }), " 8.0 GB (50%)");
  assert.equal(memLabel({ used: 20 * 1024 ** 3, total: 16 * 1024 ** 3 }), "20.0 GB (100%)"); // 비율은 100%로 제한
  assert.equal(memLabel({ used: 0, total: 16 * 1024 ** 3 }), " 0.0 GB ( 0%)");
  assert.equal(pressureLabel("normal"), "normal  ");
  assert.equal(pressureLabel("critical"), "critical");
  const G = 1024 ** 3;
  assert.equal(memTooltip({ used: 12 * G, total: 16 * G, app: 8 * G, wired: 2.5 * G, compressed: 1.5 * G, pressure: "warning" }),
    "메모리 사용 12.0 / 16.0 GB (75%)\n앱 8.0 · 와이어드 2.5 · 압축 1.5 GB\nPressure warning");
});

test("fmtAge: 초/분/시간/일 경계", () => {
  assert.equal(fmtAge(0), "0초 전");
  assert.equal(fmtAge(1), "1초 전");
  assert.equal(fmtAge(59), "59초 전");
  assert.equal(fmtAge(59.9), "59초 전"); // 초는 내림
  assert.equal(fmtAge(60), "1분 전");
  assert.equal(fmtAge(3599), "59분 전");
  assert.equal(fmtAge(3600), "1시간 전");
  assert.equal(fmtAge(86399), "23시간 전");
  assert.equal(fmtAge(86400), "1일 전");
  assert.equal(fmtAge(3 * 86400 + 5), "3일 전");
});

test("fmtAge: null/비유한수는 빈 문자열, 음수는 0으로 취급", () => {
  assert.equal(fmtAge(null), "");
  assert.equal(fmtAge(undefined), "");
  assert.equal(fmtAge(NaN), "");
  assert.equal(fmtAge(Infinity), "");
  assert.equal(fmtAge(-5), "0초 전");
});

import { parseAgyUsage, agyUnavailable, filterBarAgyGroups, accountLabel, parseClaudeAccounts, isClaudeRateLoggedIn, parseCodexRateLimits, fmtTokens, fmtCount, parseLocalStats, tooltipPosition } from "../mods/mem-bar/logic.js";

test("agyUnavailable: 미설치·미로그인이면 true", () => {
  assert.equal(agyUnavailable("NO_AGY\n"), true);
  assert.equal(agyUnavailable("Error: Please sign in to view account usage. Launch the CLI without arguments to sign in."), true);
  assert.equal(agyUnavailable('{"status":"SUCCESS"}'), false);
  assert.equal(agyUnavailable(""), false); // 빈 출력은 일시 실패로 본다
  assert.equal(agyUnavailable(undefined), false);
});

const agy = (groups) => JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } });
const iso = (sec) => new Date(sec * 1000).toISOString();

test("parseAgyUsage: 남은 비율을 사용률(%)로, 그룹 이름은 짧게", () => {
  const r = parseAgyUsage(agy([
    { name: "Gemini Models", buckets: [
      { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.75, reset_time: iso(NOW + 86400) },
      { id: "gemini-5h", window: "5h", remaining_fraction: 0.1, reset_time: iso(NOW + 600) },
    ] },
    { name: "Claude and GPT models", buckets: [
      { id: "3p-weekly", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
      { id: "3p-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
    ] },
  ]), NOW);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { id: "gemini", label: "Gemini", d7: { pct: 25, left: 86400 }, h5: { pct: 90, left: 600 } });
  // 1970 리셋 시각 = 아직 창이 시작되지 않음: 0%, 남은 시간 없음
  assert.deepEqual(r[1], { id: "3p", label: "Claude/GPT", d7: { pct: 0, left: null }, h5: { pct: 0, left: null } });
});

test("parseAgyUsage: 지난 리셋, 모르는 그룹, 빈 값", () => {
  const r = parseAgyUsage(agy([
    { name: "New Group", buckets: [{ id: "new-5h", window: "5h", remaining_fraction: 0.5, reset_time: iso(NOW - 1) }] },
    { name: "Broken", buckets: [{ id: "x-5h", window: "5h", remaining_fraction: "half" }] },
  ]), NOW);
  assert.deepEqual(r, [{ id: "new", label: "New Group", d7: null, h5: { pct: null, left: null } }]);
  assert.equal(parseAgyUsage(agy([]), NOW), null);
  assert.equal(parseAgyUsage(JSON.stringify({ status: "ERROR" }), NOW), null);
  assert.throws(() => parseAgyUsage("not json", NOW));
});

test("filterBarAgyGroups: 상단 바에는 gemini 그룹만 남긴다", () => {
  const groups = [
    { id: "gemini", label: "Gemini", d7: { pct: 10, left: 60 }, h5: null },
    { id: "3p", label: "Claude/GPT", d7: { pct: 50, left: 60 }, h5: null },
  ];
  assert.deepEqual(filterBarAgyGroups(groups), [groups[0]]);
  assert.equal(filterBarAgyGroups([groups[1]]), null);
  assert.equal(filterBarAgyGroups([]), null);
  assert.equal(filterBarAgyGroups(null), null);
});

test("accountLabel: 이메일 @ 앞부분 또는 설정 폴더 키를 짧은 이름으로 변환", () => {
  assert.equal(accountLabel("alice@example.invalid", ".claude"), "alice");
  assert.equal(accountLabel("bob", ".claude-second"), "bob");
  assert.equal(accountLabel(null, ".claude"), "default");
  assert.equal(accountLabel("", ".claude-second"), "second");
  assert.equal(accountLabel(null, ".claude-third.json"), "third");
});

test("parseClaudeAccounts: .claude 기본 계정을 맨 앞으로 정렬하고 잘못된 항목은 건너뛴다", () => {
  const input = JSON.stringify([
    { key: ".claude-third", data: { five_hour: { used_percentage: 3, resets_at: NOW + 100 }, seven_day: { used_percentage: 20, resets_at: NOW + 1000 }, account: "carol@example.invalid", updated_at: NOW - 10 } },
    { key: ".claude", data: { five_hour: { used_percentage: 5, resets_at: NOW + 200 }, seven_day: { used_percentage: 70, resets_at: NOW + 2000 }, account: "alice@example.invalid", updated_at: NOW - 5 } },
    { key: ".claude-second", data: { five_hour: { used_percentage: 30, resets_at: NOW - 5 }, seven_day: { used_percentage: 40, resets_at: NOW + 3000 }, account: "bob@example.invalid", updated_at: NOW - 20 } },
    { key: ".broken", data: null },
  ]);
  const r = parseClaudeAccounts(input, NOW);
  assert.deepEqual(r.map((x) => x.label), ["alice", "bob", "carol"]);
  assert.deepEqual(r[0].h5, { pct: 5, left: 200 });
  assert.deepEqual(r[1].h5, { pct: null, left: null }); // resets_at 지남
  assert.deepEqual(r[2].d7, { pct: 20, left: 1000 });
  assert.deepEqual(parseClaudeAccounts("{}", NOW), []);
});

test("parseCodexRateLimits: primary(5h)·secondary(7d) 파싱 및 만료 처리", () => {
  const ok = JSON.stringify({
    id: 2,
    result: {
      rateLimits: {
        primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: NOW + 600 },
        secondary: { usedPercent: 45, windowDurationMins: 10080, resetsAt: NOW + 86400 },
        planType: "team",
        credits: { hasCredits: false, unlimited: false, balance: null },
      },
    },
  });
  assert.deepEqual(parseCodexRateLimits(ok, NOW), {
    h5: { pct: 12, left: 600 },
    d7: { pct: 45, left: 86400 },
    planType: "team",
    credits: { hasCredits: false, unlimited: false, balance: null },
  });
  const expired = JSON.stringify({
    rateLimits: {
      primary: { usedPercent: 90, resetsAt: NOW - 1 },
      secondary: { usedPercent: 10, resetsAt: NOW + 10 },
    },
  });
  assert.deepEqual(parseCodexRateLimits(expired, NOW).h5, { pct: null, left: null });
  assert.equal(parseCodexRateLimits("{}", NOW), null);
});

test("fmtTokens / fmtCount / parseLocalStats", () => {
  assert.equal(fmtTokens(0), "0");
  assert.equal(fmtTokens(950), "950");
  assert.equal(fmtTokens(1_000), "1K");
  assert.equal(fmtTokens(12_340), "12.3K");
  assert.equal(fmtTokens(1_500_000), "1.5M");
  assert.equal(fmtTokens(2_000_000_000), "2B");
  assert.equal(fmtTokens(-1), "--");
  assert.equal(fmtCount(0), "0");
  assert.equal(fmtCount(1234), "1,234");
  assert.equal(fmtCount(null), "--");
  assert.deepEqual(parseLocalStats(JSON.stringify({ claude: { today: { sessions: 1 } } })), {
    claude: { today: { sessions: 1 } },
    agy: null,
    codex: null,
  });
});

test("tooltipPosition: 아이콘 중앙 아래 정렬 + 창 경계 클램핑 시 꼬리(arrowX) 보정", () => {
  // 충분한 폭: 아이콘 바로 아래 중앙 정렬
  assert.deepEqual(tooltipPosition(1000, 26, 1440, 416), {
    at: { x: 792, y: 26 },
    arrowX: 208,
  });
  // 오른쪽 끝 가까이: x를 창 안쪽으로 당기고 arrowX를 아이콘 위치에 맞춤
  assert.deepEqual(tooltipPosition(1350, 26, 1440, 416), {
    at: { x: 1020, y: 26 },
    arrowX: 330,
  });
  // 왼쪽 끝 가까이: x는 margin(4)에 고정, arrowX는 최소 24로 클램프
  assert.deepEqual(tooltipPosition(10, 26, 1440, 416), {
    at: { x: 4, y: 26 },
    arrowX: 24,
  });
});

test("parseClaudeAccounts: 로그아웃(activeAccount null) 또는 계정 불일치 캐시는 제외한다", () => {
  const input = JSON.stringify([
    { key: ".claude", activeAccount: "alice@example.invalid", data: { five_hour: { used_percentage: 5, resets_at: NOW + 100 }, account: "alice@example.invalid" } },
    { key: ".claude-second", activeAccount: null, data: { five_hour: { used_percentage: 30, resets_at: NOW + 100 }, account: "bob@example.invalid" } },
    { key: ".claude-third", activeAccount: "new@example.invalid", data: { five_hour: { used_percentage: 10, resets_at: NOW + 100 }, account: "old@example.invalid" } },
  ]);
  const r = parseClaudeAccounts(input, NOW);
  assert.deepEqual(r.map((x) => x.label), ["alice"]);
  // 모두 로그아웃이면 빈 배열
  const allOut = JSON.stringify([
    { key: ".claude", activeAccount: null, data: { five_hour: { used_percentage: 5, resets_at: NOW + 100 }, account: "alice@example.invalid" } },
  ]);
  assert.deepEqual(parseClaudeAccounts(allOut, NOW), []);
});

test("isClaudeRateLoggedIn: 상단 바 단일 캐시의 로그인 상태 판별", () => {
  const rate = { h5: { pct: 5, left: 60 }, d7: { pct: 10, left: 600 }, account: "alice@example.invalid" };
  assert.equal(isClaudeRateLoggedIn(rate, ["alice@example.invalid"]), true);
  assert.equal(isClaudeRateLoggedIn(rate, ["bob@example.invalid"]), false);
  assert.equal(isClaudeRateLoggedIn(rate, []), false);
  assert.equal(isClaudeRateLoggedIn(rate, null), true); // 확인 불가 시 기존 동작 유지
  assert.equal(isClaudeRateLoggedIn(null, ["alice@example.invalid"]), false);
});
