// 탭 방문 기록(순수 함수). history = { list: 탭 id 배열(오래된 순), index: 지금 위치 }

export const LIMIT = 50;

export const emptyHistory = () => ({ list: [], index: -1 });

// 새 탭을 방문한다. 뒤로 간 상태에서 다른 곳으로 가면 브라우저처럼 앞쪽 기록을 버린다.
export function visit(history, id) {
  if (!id || history.list[history.index] === id) return history;
  const list = [...history.list.slice(0, history.index + 1), id].slice(-LIMIT);
  return { list, index: list.length - 1 };
}

// 닫힌 탭을 뺀다. 빠진 자리 때문에 같은 탭이 이어지면 하나로 합친다.
export function prune(history, alive) {
  if (history.list.every((id) => alive.has(id))) return history;
  const list = [];
  let index = -1;
  history.list.forEach((id, i) => {
    if (alive.has(id) && list[list.length - 1] !== id) list.push(id);
    if (i === history.index) index = list.length - 1;
  });
  return { list, index: list.length ? Math.max(0, index) : -1 };
}

// delta(-1 뒤로, 1 앞으로)만큼 옮긴 기록. 갈 곳이 없으면 null.
export function step(history, delta) {
  const index = history.index + delta;
  return index >= 0 && index < history.list.length ? { ...history, index } : null;
}

export const target = (history, delta) => step(history, delta) && history.list[history.index + delta];

// 이동 명령을 보낸 뒤 화면이 따라오기 전까지는 지나온 탭(from)를 새 방문으로 세지 않는다.
// 반환하는 pending이 null이면 이동이 끝났거나 사용자가 다른 곳으로 간 것이다.
export function sync(history, pending, active, alive) {
  const pruned = prune(history, alive);
  if (pending && active !== pending.to && pending.from.includes(active)) return { history: pruned, pending };
  return { history: visit(pruned, active), pending: null };
}

// 버튼을 macOS 신호등 바로 옆에 두기 위한 왼쪽 여백(px). 신호등은 확대 배율을 따르지 않으므로 zoom으로 나눈다.
// 전체화면처럼 신호등이 없으면 창 가장자리 여백만 둔다.
export function leftPadding(root, w, zoom) {
  const lights = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights;
  return lights ? (lights[0] + 64) / (zoom || 1) : 12;
}

// 탭 id → 툴팁에 쓸 "space · 탭" 이름. 이름을 붙이지 않은 탭은 번호 대신 터미널 제목을 쓴다.
export function tabNames(all, ps) {
  return new Map(all.flatMap((s) => s.tabs.map((c) => {
    const title = c.named ? null : ps.find((p) => p.tab === c.id && p.title)?.title;
    return [c.id, `${s.name} · ${title ?? c.name}`];
  })));
}
