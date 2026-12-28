import { test } from "node:test";
import assert from "node:assert/strict";
import {
  topStatus, isRemote, helperTrees, helpersFolded, partition, spaceRows, screenOrder, spacePaint, railAgents,
  railMetrics, railSnap, RAIL_MAC, turnSections, turnLayout, ROW, HEAD, HANDLE, SPACES_HEADING, SEARCH_ROW, dragHeight, savedHeights, nextBlocked, STATE_REL, TICK_KEY, REQUEST_KEY, STATUS_KEY, MENU_KEY, REQUEST_TTL_MS, STALE_MS,
  requestMap, withRequest, summaryPath, parseRecord, summaryLines, agoLabel, detailView,
} from "../mods/hee-sidebar/logic.js";
import * as board from "../mods/context-board/logic.js";

const ag = (address, status = "idle", over = {}) => ({ address, status, space: "s1", pinned: false, focused: false, ...over });
const NONE = new Map();
const rows = (members, over = {}) => spaceRows(members, { folded: false, helpers: NONE, ...over });
const addresses = (list) => list.map((a) => a.address);

test("상태 합산: blocked > done > working > idle", () => {
  assert.equal(topStatus(["idle", "working", "done"]), "done");
  assert.equal(topStatus(["working", "blocked", "done"]), "blocked");
  assert.equal(topStatus(["idle", null]), "idle");
  assert.equal(topStatus([]), null);
  assert.equal(isRemote("box/t1"), true);
  assert.equal(isRemote("t1"), false);
});

test("helperTrees: 살아 있는 하위를 깊이 우선으로, 상태는 에이전트 것이 먼저", () => {
  const terms = [
    { address: "p" }, { address: "a", parent: "p", state: "live", status: "error" },
    { address: "b", parent: "a", state: "live", status: "done" }, { address: "c", parent: "p", state: "live", status: "working" },
    { address: "x", parent: "p", state: "exited" },
  ];
  const tree = helperTrees(terms, [ag("p"), ag("c", "blocked")]).get("p");
  assert.deepEqual(tree.map((k) => [k.address, k.status, k.lines.join("")]), [["a", "blocked", "├"], ["b", "idle", "│└"], ["c", "blocked", "└"]]);
});

test("helpersFolded: 사람이 고른 값, 없으면 옵션, blocked면 항상 펼침", () => {
  assert.equal(helpersFolded(undefined, "show", []), false);
  assert.equal(helpersFolded(undefined, "folded", [{ status: "idle" }]), true);
  assert.equal(helpersFolded(false, "folded", []), false);
  assert.equal(helpersFolded(true, "show", [{ status: "working" }]), true);
  assert.equal(helpersFolded(true, "folded", [{ status: "blocked" }]), false);
});

test("partition: 고정은 따로, 하위로 나오는 것은 빼고 순서 유지", () => {
  const list = [ag("a"), ag("b", "idle", { pinned: true }), ag("c"), ag("d", "idle", { space: "s2" }), ag("kid")];
  const { pinned, bySpace } = partition(list, new Map([["a", [{ address: "kid" }]]]));
  assert.deepEqual(addresses(pinned), ["b"]);
  assert.deepEqual(addresses(bySpace.get("s1")), ["a", "c"]);
  assert.deepEqual(addresses(bySpace.get("s2")), ["d"]);
});

test("space 아래에는 상태와 상관없이 모두 agents() 순서대로", () => {
  const members = [ag("a"), ag("b", "working"), ag("c"), ag("d", "done"), ag("e", "blocked")];
  assert.deepEqual(addresses(rows(members).rows), ["a", "b", "c", "d", "e"]);
});

test("space 접기: 행은 없고 수와 가장 급한 상태(하위 포함)", () => {
  const helpers = new Map([["a", [{ address: "k", status: "blocked" }]]]);
  const model = rows([ag("a"), ag("b", "working")], { folded: true, helpers });
  assert.deepEqual(model, { total: 2, status: "blocked", rows: [] });
  assert.deepEqual(rows([]), { total: 0, status: null, rows: [] });
});

test("space 강조: 포커스 행이 아래 보이면 글자색만, 아니면 활성 space에 배경", () => {
  assert.equal(spacePaint(true, [ag("a", "idle", { focused: true })]), "text");
  assert.equal(spacePaint(true, [ag("a")]), "row");
  assert.equal(spacePaint(false, []), null);
});

test("화면 순서: 고정, space 순서, 접혀 안 보이는 것 포함", () => {
  const bySpace = new Map([["s1", [ag("a"), ag("b")]], ["s2", [ag("c")]]]);
  assert.deepEqual(screenOrder([ag("p")], ["s2", "empty", "s1"], bySpace), ["p", "c", "a", "b"]);
  assert.deepEqual(addresses(railAgents([ag("a"), ag("b", "done"), ag("c", "working", { space: "s2" })], "s1")), ["a", "b"]);
  // 44px에서도 여백 + 들여쓰기 + 아이콘(14) + 간격(2) + 상태 칸(16)이 폭 안에 든다.
  for (const width of [44, 58, 76]) {
    const { pad, indent } = railMetrics(width);
    assert.ok(pad + indent + 14 + 2 + 16 <= width);
  }
});

test("내 차례·진행 중: 분류, blocked 먼저 오래 기다린 순서, 시각 없으면 뒤, 같으면 address", () => {
  const agents = [
    ag("d2", "done", { since: 100 }), ag("b2", "blocked", { since: null }), ag("b1", "blocked", { since: 500 }),
    ag("d1", "done", { since: 100 }), ag("w2", "working", { since: 900 }), ag("w1", "working", { since: 200 }),
    ag("w0", "working"), ag("i", "idle", { since: 1 }),
  ];
  const { waiting, working } = turnSections(agents, NONE);
  assert.deepEqual(addresses(waiting), ["b1", "b2", "d1", "d2"]);
  assert.deepEqual(addresses(working), ["w1", "w2", "w0"]);
  // context-board의 분류와 같다.
  const set = (list) => list.map((r) => r.address).sort();
  assert.deepEqual(set(waiting), set(board.waitingRows(agents, new Map(), new Map(), 1000)));
  assert.deepEqual(set(working), set(board.workingRows(agents, new Map(), new Map(), 1000)));
});

test("내 차례·진행 중의 하위 에이전트는 blocked만, agents()에 없는 blocked 하위도 넣는다", () => {
  const agents = [ag("p", "working", { space: "s2" }), ag("kd", "done"), ag("kw", "working"), ag("kb", "blocked")];
  const kid = (address, status) => ({ address, status, terminal: {} });
  const helpers = new Map([["p", [kid("kd", "done"), kid("kw", "working"), kid("kb", "blocked"), kid("t", "blocked"), kid("u", "working")]]]);
  const { waiting, working } = turnSections(agents, helpers);
  assert.deepEqual(addresses(waiting), ["kb", "t"]);
  assert.equal(waiting[1].agent, null);
  assert.equal(waiting[1].space, "s2");
  assert.deepEqual(addresses(working), ["p"]);
});

test("needs you: 누를 때마다 다음이고 끝나면 처음", () => {
  const list = ["b", "k", "a"];
  assert.equal(nextBlocked(list, null, undefined), "b");
  assert.equal(nextBlocked(list, null, "b"), "k");
  assert.equal(nextBlocked(list, "a", "b"), "b");
  assert.equal(nextBlocked(list, "c", "a"), "b");
  assert.equal(nextBlocked(list, null, "gone"), "b");
  assert.equal(nextBlocked([], null, "b"), null);
});

test("context-board와 같은 키와 요청 형식", () => {
  assert.equal(STATE_REL, board.STATE_REL);
  assert.deepEqual([TICK_KEY, REQUEST_KEY, STATUS_KEY, MENU_KEY], [board.TICK_KEY, board.REQUEST_KEY, board.STATUS_KEY, board.MENU_KEY]);
  assert.deepEqual([REQUEST_TTL_MS, STALE_MS], [board.REQUEST_TTL_MS, board.STALE_MS]);
  const now = 10 * REQUEST_TTL_MS;
  const value = { a: now - 1, b: now - REQUEST_TTL_MS, address: "t1" };
  assert.deepEqual(requestMap(value, now), board.requestMap(value, now));
  assert.deepEqual(withRequest(value, "c", now), board.withRequest(value, "c", now));
  assert.equal(summaryPath("/x", "claude:ab-1"), board.summaryFile("/x", "claude", "ab-1"));
  assert.equal(summaryPath("/x", "claude:../a"), null);
  assert.equal(summaryPath("/x", null), null);
});

test("요약 파일 읽기와 줄 순서", () => {
  const record = board.makeRecord({ tool: "claude", id: "a", title: "t", cwd: "/x", summary: { goal: "G", done: "D", next: "N", ask: "" }, sourceMtime: 1, now: 5 });
  const rec = parseRecord(JSON.stringify(record));
  assert.equal(rec.summarizedAt, 5);
  assert.deepEqual(summaryLines(rec), [["다음", "N"], ["한 일", "D"], ["목표", "G"]]);
  assert.deepEqual(summaryLines({ ...rec, ask: "Q" })[0], ["질문", "Q"]);
  assert.equal(parseRecord("{"), null);
  assert.equal(parseRecord("{}"), null);
});

test("agoLabel", () => {
  assert.equal(agoLabel(1000), "방금 요약");
  assert.equal(agoLabel(10 * 60000), "10분 전 요약");
  assert.equal(agoLabel(3 * 3600000), "3시간 전 요약");
  assert.equal(agoLabel(50 * 3600000), "2일 전 요약");
});

test("detailView: 요청 중, 진행 중, 완료, 실패, 중단", () => {
  const now = 10_000_000;
  const rec = { summarizedAt: 1 };
  const view = (over) => detailView({ now, record: null, unreadable: false, ...over });
  assert.deepEqual(view({ requestedAt: now }), { busy: true, error: null, record: null });
  // 옛 상태보다 새 요청이 있으면 옛 실패를 보이지 않는다.
  const failed = { state: "failed", error: "claude 명령이 없습니다", at: now - 100 };
  assert.equal(view({ status: failed, requestedAt: now }).error, null);
  assert.equal(view({ status: failed, requestedAt: now - 200 }).error, "claude 명령이 없습니다");
  assert.equal(view({ status: failed }).busy, false);
  // 옛 요약은 요약 중에도 보인다.
  assert.deepEqual(view({ status: { state: "running", at: now }, record: rec }), { busy: true, error: null, record: rec });
  assert.deepEqual(view({ status: { state: "done", at: now }, record: rec }), { busy: false, error: null, record: rec });
  // done인데 아직 읽는 중이면 바쁨, 읽지 못하면 실패.
  assert.equal(view({ status: { state: "done", at: now } }).busy, true);
  assert.equal(view({ status: { state: "done", at: now }, unreadable: true }).error, "요약 파일을 읽지 못했습니다");
  assert.equal(view({ status: { state: "running", at: now - STALE_MS } }).error, "요약이 중단되었습니다");
  assert.equal(view({ requestedAt: now - STALE_MS }).error, "요약 작업이 응답하지 않습니다");
});

const lists = (waiting, working, folded = {}) => ({
  waiting: { count: waiting, folded: Boolean(folded.waiting) }, working: { count: working, folded: Boolean(folded.working) },
});
const plan = (saved = {}, over = {}) => turnLayout({ height: 900, search: true, lists: lists(9, 6), saved, ...over });
// 그려지는 행 목록 높이: 정한 높이가 있으면 그 값, 아니면 내용만큼에 max까지.
const drawn = (p, l, k) => (p[k].open ? p[k].height ?? Math.min(p[k].max, l[k].count * ROW) : 0);
const spacesLeft = (height, p, l = lists(9, 6)) => height - SEARCH_ROW - 2 * HEAD - SPACES_HEADING
  - ["waiting", "working"].reduce((total, k) => total + (p[k].open ? HANDLE + drawn(p, l, k) : 0), 0);

test("turnLayout: 저장값이 없으면 두 묶음을 합쳐 45%, 행 수에 비례해 나눈다", () => {
  const p = plan();
  const total = drawn(p, lists(9, 6), "waiting") + drawn(p, lists(9, 6), "working");
  assert.ok(total <= Math.round(900 * 0.45) - 2 * HEAD - 2 * HANDLE);
  assert.deepEqual([p.waiting.height, p.working.height], [null, null]);
  assert.ok(p.waiting.max > p.working.max && p.working.max >= 3 * ROW);
});

test("turnLayout: 조절한 값은 행이 적어도 실제 높이다", () => {
  const p = turnLayout({ height: 900, search: true, lists: lists(9, 1), saved: { working: 200, last: "working" } });
  assert.equal(p.working.height, 200);
});

test("turnLayout: 한쪽을 끌어도 자리가 있으면 다른 쪽 높이는 그대로다", () => {
  const l = lists(9, 6);
  const before = plan();
  for (const [place, other] of [["waiting", "working"], ["working", "waiting"]]) {
    for (const value of [ROW, 100, 250, 350]) {
      const p = plan({ [place]: value, last: place });
      assert.equal(p[place].height, value);
      assert.equal(drawn(p, l, other), drawn(before, l, other));
    }
  }
});

test("turnLayout: 자리가 없을 때만 다른 쪽이 줄고 Spaces 120px은 남는다", () => {
  const l = lists(9, 6);
  const big = plan({ waiting: 9000, last: "waiting" });
  assert.equal(drawn(big, l, "working"), ROW);
  assert.equal(spacesLeft(900, big), 120);
  const both = plan({ waiting: 500, working: 500, last: "working" });
  assert.equal(both.working.height, 500);
  assert.ok(both.waiting.height >= ROW);
  assert.ok(spacesLeft(900, both) >= 120);
});

test("turnLayout: 낮은 창에서는 그릴 때만 줄이고 잘리지 않는다", () => {
  const saved = { waiting: 300, working: 300, last: "waiting" };
  const p = plan(saved, { height: 400 });
  assert.ok(spacesLeft(400, p) >= 120);
  assert.ok(p.waiting.height >= ROW && p.working.height >= ROW);
  assert.deepEqual(saved, { waiting: 300, working: 300, last: "waiting" });
  assert.ok(spacesLeft(400, plan({}, { height: 400 })) >= 120);
});

test("turnLayout: 접었거나 0개인 묶음에는 높이와 경계가 없다", () => {
  const folded = plan({ waiting: 200 }, { lists: lists(9, 6, { waiting: true }) });
  assert.deepEqual([folded.waiting.open, folded.waiting.height, folded.working.open], [false, null, true]);
  const zero = plan({}, { lists: lists(0, 0) });
  assert.deepEqual([zero.waiting.open, zero.working.open], [false, false]);
});

test("savedHeights: 잘못된 저장값은 버린다", () => {
  for (const text of [null, "", "x", "null", "[1]", '{"waiting":"200","working":null}', '{"waiting":-5,"last":"top"}']) {
    assert.deepEqual(savedHeights(text), {});
  }
  assert.deepEqual(savedHeights('{"waiting":5,"working":200.4,"last":"working"}'), { waiting: ROW, working: 200, last: "working" });
});

test("dragHeight: 1행에서 다른 묶음의 1행을 남긴 높이까지", () => {
  assert.equal(dragHeight(90, 40, 500, 2), 130);
  assert.equal(dragHeight(90, -200, 500, 2), ROW);
  assert.equal(dragHeight(90, 900, 500, 2), 500 - ROW);
  assert.equal(dragHeight(90, 900, 500, 1), 500);
});

test("railSnap: 펼친 폭이나 시작할 때의 76px만 58px로 맞춘다", () => {
  assert.equal(railSnap(undefined, 76, true), RAIL_MAC);
  assert.equal(railSnap(268, 76, true), RAIL_MAC);
  assert.equal(railSnap(80, 76, true), null); // 끌어서 좁히는 중
  assert.equal(railSnap(76, 76, true), null); // 반복하지 않는다
  assert.equal(railSnap(268, 120, true), null);
  assert.equal(railSnap(268, 76, false), null);
});
