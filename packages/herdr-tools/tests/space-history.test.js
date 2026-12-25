import test from "node:test";
import assert from "node:assert/strict";
import { LIMIT, emptyHistory, leftPadding, prune, step, sync, tabNames, target, visit } from "../mods/space-history/logic.js";

const walk = (...ids) => ids.reduce(visit, emptyHistory());

test("방문 순서를 기록하고 같은 탭의 연속 방문은 한 번만 센다", () => {
  assert.deepEqual(walk("a", "a", "b", "a"), { list: ["a", "b", "a"], index: 2 });
  assert.deepEqual(visit(emptyHistory(), undefined), emptyHistory());
});

test("뒤로·앞으로 이동하고 양 끝에서는 갈 곳이 없다", () => {
  const h = walk("a", "b");
  const back = step(h, -1);
  assert.equal(target(h, -1), "a");
  assert.equal(target(h, 1), null);
  assert.equal(step(back, -1), null);
  assert.equal(target(back, 1), "b");
  assert.equal(target(emptyHistory(), -1), null);
});

test("뒤로 간 뒤 다른 탭으로 가면 앞쪽 기록을 버린다", () => {
  assert.deepEqual(visit(step(walk("a", "b"), -1), "c"), { list: ["a", "c"], index: 1 });
});

test("오래된 기록은 LIMIT개까지만 남긴다", () => {
  const h = walk(...Array.from({ length: LIMIT + 5 }, (_, i) => `s${i}`));
  assert.equal(h.list.length, LIMIT);
  assert.equal(h.list[h.index], `s${LIMIT + 4}`);
});

test("닫힌 탭을 빼고 이어진 중복을 합친다", () => {
  assert.deepEqual(prune(walk("a", "b", "a", "c"), new Set(["a", "c"])), { list: ["a", "c"], index: 1 });
  assert.deepEqual(prune(step(walk("a", "b", "c"), -2), new Set(["b", "c"])), { list: ["b", "c"], index: 0 });
  assert.deepEqual(prune(walk("a"), new Set()), emptyHistory());
});

test("지금 탭을 닫아 이전 탭으로 돌아가면 새 방문으로 세지 않는다", () => {
  const { history } = sync(walk("a", "b"), null, "a", new Set(["a"]));
  assert.deepEqual(history, { list: ["a"], index: 0 });
});

test("이동이 끝나기 전에 옛 탭으로 다시 그려져도 앞쪽 기록을 지킨다", () => {
  const alive = new Set(["a", "b", "c"]);
  // c에서 뒤로 두 번 연달아 누른 상태
  const history = step(walk("a", "b", "c"), -2);
  const pending = { from: ["c", "b"], to: "a" };
  for (const active of ["c", "b"]) assert.deepEqual(sync(history, pending, active, alive), { history, pending });
  assert.deepEqual(sync(history, pending, "a", alive), { history, pending: null });
});

test("이동 중에 사용자가 다른 탭을 고르면 그곳을 방문으로 센다", () => {
  const result = sync(step(walk("a", "b"), -1), { from: ["b"], to: "a" }, "d", new Set(["a", "b", "d"]));
  assert.deepEqual(result, { history: { list: ["a", "d"], index: 1 }, pending: null });
});

test("신호등이 있으면 그 옆에, 없으면 창 가장자리에 붙인다", () => {
  const root = { traffic_lights: [12, 6] };
  const mac = { platform: "macos", titlebar: "none", fullscreen: false };
  assert.equal(leftPadding(root, mac, 1), 76);
  assert.equal(leftPadding(root, mac, 2), 38);
  assert.equal(leftPadding(root, { ...mac, fullscreen: true }, 1), 12);
  assert.equal(leftPadding(root, null, undefined), 12);
});

test("탭 이름은 space와 함께 보이고, 이름 없는 탭은 터미널 제목을 쓴다", () => {
  const all = [{ name: "app", tabs: [{ id: "t1", name: "1", named: false }, { id: "t2", name: "서버", named: true }, { id: "t3", name: "3", named: false }] }];
  const names = tabNames(all, [{ tab: "t1", title: "zsh" }, { tab: "t2", title: "node" }]);
  assert.deepEqual([...names.values()], ["app · zsh", "app · 서버", "app · 3"]);
});
