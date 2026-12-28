// hee-sidebar의 순수 로직: 목록 구성, 접기, 내 차례·진행 중, 묶음 높이와 크기 상수, 상태 합산, 다음 blocked 고르기, 상세 화면 판정. herdr·gpui 의존 없음.
// mod 사이의 import는 herdr-app check가 거부하므로, 요약 파일·요청 형식은 context-board/logic.js 에서 복사했습니다.
// 복사한 부분을 고칠 때는 두 파일을 함께 봅니다(tests/hee-sidebar.test.js가 둘이 같은지 확인합니다).

const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
export const urgency = (status) => RANK[status] ?? 0;
// 가장 급한 상태(blocked > done > working > idle). 없으면 null.
export const topStatus = (statuses) => statuses.reduce((top, s) => (urgency(s) > urgency(top) ? s : top), null);

// 원격 머신의 터미널은 address에 "/"가 있다. 세션 기록이 그 머신에 있어 요약할 수 없다.
export const isRemote = (address) => String(address).includes("/");

// ---------------------------------------------------------------------------
// 하위 에이전트

// terminals()와 agents()에서 에이전트 address -> [{ address, status, lines, terminal }](부모 아래 깊이 우선).
// lines는 트리 선(깊이마다 "│"·""·"├"·"└"). 에이전트 상태가 있으면 그것을, 없으면 터미널 상태를 쓴다.
export function helperTrees(terminals, agents) {
  const listed = new Map(agents.map((a) => [a.address, a.status]));
  const families = new Map();
  for (const k of terminals) {
    if (!k.parent || k.state !== "live") continue;
    if (!families.has(k.parent)) families.set(k.parent, []);
    families.get(k.parent).push(k);
  }
  const seen = new Set();
  const tree = (parent, lead) => {
    const members = families.get(parent) ?? [];
    return members.flatMap((k, i) => {
      if (seen.has(k.address)) return [];
      seen.add(k.address);
      const last = i === members.length - 1;
      const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
      return [{ address: k.address, terminal: k, status, lines: [...lead, last ? "└" : "├"] },
        ...tree(k.address, [...lead, last ? "" : "│"])];
    });
  };
  return new Map(agents.map((a) => { seen.clear(); return [a.address, tree(a.address, [])]; }));
}

// 사람이 고른 값(choice)이 없으면 레이아웃의 helpers 옵션을 따른다. blocked인 helper가 있으면 항상 펼친다.
export function helpersFolded(choice, option, kids) {
  if (kids.some((k) => k.status === "blocked")) return false;
  return Boolean(choice ?? option === "folded");
}

// ---------------------------------------------------------------------------
// 목록 구성

// agents()를 고정(Pinned)한 것과 space별 목록으로 나눈다. 다른 에이전트의 하위로 나오는 것은 뺀다(고정한 것은 남긴다).
// 순서는 agents() 순서 그대로다.
export function partition(agents, helpers) {
  const nested = new Set([...helpers.values()].flatMap((kids) => kids.map((k) => k.address)));
  const pinned = [];
  const bySpace = new Map();
  for (const a of agents) {
    if (a.pinned) { pinned.push(a); continue; }
    if (nested.has(a.address)) continue;
    if (!bySpace.has(a.space)) bySpace.set(a.space, []);
    bySpace.get(a.space).push(a);
  }
  return { pinned, bySpace };
}

// space 하나 아래에 보일 것. members: 그 space의 에이전트(agents() 순서).
// 반환: { total, status, rows: 보일 에이전트 }. total은 space를 접었을 때 보이는 수,
// status는 하위 에이전트까지 포함한 가장 급한 상태.
export function spaceRows(members, { folded, helpers }) {
  const status = topStatus(members.flatMap((a) => [a.status, ...(helpers.get(a.address) ?? []).map((k) => k.status)]));
  return { total: members.length, status, rows: folded ? [] : members };
}

// 화면 순서의 address: 고정, 그다음 space 순서대로 그 space의 에이전트(접혀 안 보이는 것 포함).
export function screenOrder(pinned, spaceIds, bySpace) {
  return [...pinned, ...spaceIds.flatMap((id) => bySpace.get(id) ?? [])].map((a) => a.address);
}

// space 행의 강조. 포커스된 에이전트 행이 그 아래에 보이면 글자색만("text"), 아니면 활성 space에 배경("row").
export function spacePaint(active, visible) {
  if (visible.some((a) => a.focused)) return "text";
  return active ? "row" : null;
}

// 접은 사이드바에서 space 아이콘 아래에 보일 에이전트. members는 고정·하위 여부와 상관없이 그 space의 모두(기본 sheet-side와 같다).
export const railAgents = (agents, spaceId) => agents.filter((a) => a.space === spaceId);

// 접은 사이드바의 왼쪽 여백과 에이전트 들여쓰기. 좁은 폭(macOS가 아닌 44px)에서도 잘리지 않게 줄인다.
export const railMetrics = (width) => (width >= 56 ? { pad: 7, indent: 10 } : { pad: 4, indent: 8 });

// macOS에서 접은 폭. 기본 sheet-side의 머리 버튼은 76px로 접으므로 그 값이면 58px로 맞춘다.
export const RAIL_MAC = 58;
const STOCK_RAIL = 76;
// 새 폭이 필요하면 그 값, 아니면 null. previous: 직전에 본 폭(처음이면 undefined).
// 펼친 폭에서 곧바로 76px이 되었거나 76px로 시작한 때만 맞춘다. 끌어서 좁힌 폭은 중간 값을 거치므로 건드리지 않는다.
export const railSnap = (previous, width, mac) =>
  (mac && width === STOCK_RAIL && (previous === undefined || previous >= 160) ? RAIL_MAC : null);

// ---------------------------------------------------------------------------
// 내 차례·진행 중. 분류는 context-board/logic.js 의 waitingRows·workingRows 와 같다(내 차례: blocked·done, 진행 중: working).

const bySince = (x, y) => (x.since ?? Infinity) - (y.since ?? Infinity) || (x.address < y.address ? -1 : x.address > y.address ? 1 : 0);

// 반환: { waiting, working }. 행: { address, status, since|null, space, agent|null, kid|null }.
// 다른 에이전트의 하위로 실행 중인 것은 blocked일 때만 waiting에 넣는다(done·working은 부모가 처리한다).
// agents()에 없는 blocked 하위(터미널 상태만 error인 것)도 넣는다: 그 행은 agent가 null.
export function turnSections(agents, helpers) {
  const kids = new Map(); // 하위 address -> { kid, space }
  for (const a of agents) {
    for (const k of helpers.get(a.address) ?? []) kids.set(k.address, { kid: k, space: a.space });
  }
  const listed = new Set(agents.map((a) => a.address));
  const all = [
    ...agents.map((a) => ({ address: a.address, status: a.status, since: a.since ?? null, space: a.space, agent: a, kid: kids.get(a.address)?.kid ?? null })),
    ...[...kids].filter(([address]) => !listed.has(address))
      .map(([address, { kid, space }]) => ({ address, status: kid.status, since: kid.terminal?.since ?? null, space, agent: null, kid })),
  ];
  const waiting = all.filter((r) => r.status === "blocked" || (r.status === "done" && !r.kid))
    .sort((x, y) => (y.status === "blocked") - (x.status === "blocked") || bySince(x, y));
  const working = all.filter((r) => r.status === "working" && !r.kid).sort(bySince);
  return { waiting, working };
}

// ---------------------------------------------------------------------------
// 크기. 글씨와 행 높이는 여기서만 정한다(레이아웃 px).

export const FONT = {
  body: 14, // 행 제목
  small: 12, // 머리줄, 시간, git 정보, 요약
  hint: 12, // 단축키, 머신 줄
  tiny: 11, // 머신 이름 꼬리
  search: 13, // Search or run
  badge: 11, // "!" 배지
  // 아래는 아이콘 안의 글자라 아이콘 크기에 맞춘다.
  letter: 10.5, // letter 표시
  emoji: 13, // 펼친 목록의 이모지 표시
  emojiRail: 14, // 접은 사이드바의 이모지 표시
  expand: 20, // 접은 사이드바의 »
};
export const ROW = 32; // space·에이전트 행
export const SUB_ROW = 28; // 하위 에이전트 행
export const HEAD = 28; // 묶음·Pinned·머신 머리줄
export const LINE = "19px"; // 요약의 줄 높이

// ---------------------------------------------------------------------------
// 묶음 높이. 단위는 모두 레이아웃 px.

const PLACES = ["waiting", "working"]; // 높이를 끌어 바꾸는 묶음
export const HANDLE = 8; // 끌 수 있는 경계
export const SPACES_HEADING = 32;
export const SEARCH_ROW = 30;
const HEADS = PLACES.length * HEAD; // 묶음 머리줄
const SPACES_MIN = 120;
const AUTO_SHARE = 0.45; // 조절하지 않은 두 묶음의 합
const sum = (values) => values.reduce((a, b) => a + b, 0);

// 저장값 -> { waiting?, working?, last? }. 숫자가 아닌 값은 버리고 1행보다 작으면 1행으로 올린다.
export function savedHeights(text) {
  let o;
  try {
    o = JSON.parse(text ?? "{}");
  } catch (_e) {
    return {};
  }
  const out = {};
  for (const place of PLACES) {
    if (Number.isFinite(o?.[place]) && o[place] > 0) out[place] = Math.max(ROW, Math.round(o[place]));
  }
  if (PLACES.includes(o?.last)) out.last = o.last;
  return out;
}

// values의 합이 room을 넘으면 names의 값을 lower(name)까지, 여유분에 비례해 줄인다.
function shrink(values, names, room, lower) {
  const excess = sum(Object.values(values)) - room;
  const slack = sum(names.map((n) => Math.max(0, values[n] - lower(n))));
  if (excess <= 0 || slack <= 0) return;
  const ratio = Math.min(1, excess / slack);
  for (const n of names) values[n] -= Math.ceil(Math.max(0, values[n] - lower(n)) * ratio);
}

// height: 블록 높이, search: 검색 칸이 있는가, lists: { waiting: { count, folded }, working }, saved: savedHeights 결과.
// 반환: { room, waiting: { open, height, max }, working }. open이 아니면 머리줄만 그린다.
// height는 끌어서 정한 실제 높이(행이 적으면 빈자리가 남는다), 없으면 null이고 내용만큼에 max까지다.
// room은 두 묶음의 행 목록이 쓸 수 있는 합이다(끌기의 상한).
// 자동 높이는 저장값과 무관하게 행 수로만 정한다. 그래서 한쪽을 끌어도 다른 쪽은 움직이지 않고, 자리가 없을 때만 줄어든다.
export function turnLayout({ height, search, lists, saved }) {
  const open = PLACES.filter((p) => !lists[p].folded && lists[p].count > 0);
  const chrome = HEADS + open.length * HANDLE;
  // Spaces 영역을 남기고 두 묶음의 행 목록이 쓸 수 있는 높이.
  const room = Math.max(open.length * ROW, height - (search ? SEARCH_ROW : 0) - chrome - SPACES_HEADING - SPACES_MIN);
  const share = Math.min(room, Math.max(0, Math.round(height * AUTO_SHARE) - chrome));
  // 45%를 행 수에 비례해(3행 이상) 나눈다.
  const auto = Object.fromEntries(open.map((p) => [p, lists[p].count * ROW]));
  shrink(auto, open, share, (p) => Math.min(lists[p].count, 3) * ROW);
  shrink(auto, open, room, () => ROW);
  // 남는 자리는 상세를 펼칠 때 쓰도록 상한에 더한다.
  const total = sum(Object.values(auto));
  const spare = Math.max(0, Math.floor(Math.min(share - total, (room - total) / (open.length || 1))));

  // 지금 그릴 높이의 합이 자리를 넘으면 마지막에 끈 것이 아닌 쪽부터 줄인다.
  const drawn = Object.fromEntries(open.map((p) => [p, saved[p] ?? auto[p]]));
  shrink(drawn, open.filter((p) => p !== saved.last), room, () => ROW);
  shrink(drawn, open, room, () => ROW);

  const out = { room };
  for (const p of PLACES) out[p] = { open: open.includes(p), height: null, max: 0 };
  for (const p of open) {
    if (saved[p] !== undefined) out[p].height = drawn[p];
    const free = room - sum(open.filter((q) => q !== p).map((q) => drawn[q]));
    out[p].max = out[p].height ?? Math.max(drawn[p], Math.min(drawn[p] + spare, free));
  }
  return out;
}

// 끄는 중의 값: 시작할 때 그려진 높이에 움직인 거리를 더하고, 1행과 다른 묶음의 1행을 남긴 값 사이로 제한한다.
export const dragHeight = (start, delta, room, openCount) =>
  Math.round(Math.min(Math.max(ROW, room - (openCount - 1) * ROW), Math.max(ROW, start + delta)));

// ---------------------------------------------------------------------------
// needs you

// 다음에 갈 blocked. 지금 보는 것(focused)이 목록에 있으면 그 뒤, 아니면 지난번에 간 것(last) 뒤, 둘 다 없으면 처음.
export function nextBlocked(list, focused, last) {
  if (list.length === 0) return null;
  const at = list.includes(focused) ? list.indexOf(focused) : list.indexOf(last);
  return list[(at + 1) % list.length];
}

// ---------------------------------------------------------------------------
// 요약(context-board에서 복사한 부분)

export const STATE_REL = ".local/state/hee-herdr-tools/context";
export const TICK_KEY = "context-board.tick";
export const REQUEST_KEY = "context-board.request";
export const STATUS_KEY = "context-board.status";
export const MENU_KEY = "context-board.menu";
export const REQUEST_TTL_MS = 600000;
export const STALE_MS = 240000;

export function requestMap(value, now) {
  const out = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [address, at] of Object.entries(value)) {
    if (Number.isFinite(at) && now - at < REQUEST_TTL_MS) out[address] = at;
  }
  return out;
}

export function withRequest(value, address, now) {
  return { ...requestMap(value, now), [address]: now };
}

// "도구:세션 ID" -> 요약 파일. 형식이 다르면 null.
export function summaryPath(dir, key) {
  const m = /^([a-z]+):([A-Za-z0-9-]+)$/.exec(typeof key === "string" ? key : "");
  return m ? `${dir}/${m[1]}-${m[2]}.json` : null;
}

// 요약 파일 내용 -> { goal, done, next, ask, summarizedAt } 또는 null.
export function parseRecord(text) {
  let o;
  try {
    o = JSON.parse(text);
  } catch (_e) {
    return null;
  }
  if (!o || typeof o !== "object" || !Number.isFinite(o.summarizedAt)) return null;
  const str = (v) => (typeof v === "string" ? v : "");
  return { goal: str(o.goal), done: str(o.done), next: str(o.next), ask: str(o.ask), summarizedAt: o.summarizedAt };
}

// ---------------------------------------------------------------------------
// 상세 영역

// 급히 볼 것이 먼저다. 빈 값은 뺀다.
export const summaryLines = (rec) => [["질문", rec.ask], ["다음", rec.next], ["한 일", rec.done], ["목표", rec.goal]]
  .filter(([, text]) => text !== "");

export function agoLabel(ms) {
  const minutes = Math.floor(Math.max(0, ms) / 60000);
  if (minutes < 1) return "방금 요약";
  if (minutes < 60) return `${minutes}분 전 요약`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}시간 전 요약` : `${Math.floor(hours / 24)}일 전 요약`;
}

// 펼친 상세에 보일 것.
// status: shared의 진행 상태 항목, requestedAt: 내가 보낸 요청 시각, record: 읽은 요약(없으면 null),
// unreadable: 상태가 done인데 파일을 읽지 못함.
// 반환: { busy, error(없으면 null), record }. busy면 "요약하는 중…", error면 이유와 다시 시도. 옛 record는 어느 쪽이든 먼저 보인다.
export function detailView({ status, requestedAt, record, unreadable, now }) {
  // 요청이 상태보다 새로우면 worker가 아직 받기 전이다.
  const waiting = Number.isFinite(requestedAt) && requestedAt > (status?.at ?? 0);
  const at = waiting ? requestedAt : status?.at ?? 0;
  const pending = waiting || status?.state === "queued" || status?.state === "running" || !status?.state;
  const stale = pending && at > 0 && now - at >= STALE_MS;
  let error = null;
  if (stale) error = waiting || !status?.state ? "요약 작업이 응답하지 않습니다" : "요약이 중단되었습니다";
  else if (!pending && status.state === "failed") error = status.error || "요약에 실패했습니다";
  else if (!pending && !record && unreadable) error = "요약 파일을 읽지 못했습니다";
  return { busy: !error && (pending || !record), error, record: record ?? null };
}
