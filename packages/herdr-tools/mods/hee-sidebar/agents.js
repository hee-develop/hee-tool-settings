// Modified from Herdr's bundled `sheet-side` mod (0.1.20, agents.js; Apache License 2.0); see NOTICE.
// 에이전트 행: 기본 목록의 제목 규칙, 상태 표시, 경과 시간, 고정, 하위 에이전트를 space 아래에 들여 그린다.
// 무엇을 보일지(접기, 순서)는 logic.js가 정하고 여기서는 그리기만 한다.

import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, panes, spaces, hc, run, checking, window, layoutOptions } from "herdr";
import { FONT, ROW, SUB_ROW, helpersFolded, isRemote } from "./logic.js";

// Keep the same title rules as the shipped Agents list.
const clean = s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

export function labelsFor(list) {
  const leads = new Map();
  for (const pane of panes()) {
    if (!pane.terminal) continue;
    const lead = leads.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leads.set(pane.tab, pane);
  }
  const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
  const counts = new Map();
  for (const a of list) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  const labels = new Map();
  const seen = new Map();
  for (const a of list) {
    const tab = tabs.get(a.tab);
    const many = counts.get(a.tab) > 1;
    const lead = many ? a : leads.get(a.tab);
    const program = lead?.program?.name;
    const live = clean(lead?.title);
    const path = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = live && live !== (lead?.terminal ?? lead?.address) && live !== program && !path && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
    const label = tab ? ((tab.name === program || !tab.named || many) && telling ? live : tab.name) : a.title || a.program?.name || "";
    const detail = /^\d+$/.test(label) ? null : label;
    const key = JSON.stringify([a.space_name, detail]);
    seen.set(key, (seen.get(key) ?? 0) + 1);
    labels.set(a.address, { label, detail, key });
  }
  for (const entry of labels.values()) {
    if (entry.detail === null && seen.get(entry.key) > 1) entry.detail = entry.label;
  }
  return labels;
}

function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

const AGE_WIDTH = 30; // "59m", "23h", "<1m"이 들어가는 폭

export function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

// 상태 칸은 어떤 상태든(없어도) 같은 폭이라 상태가 바뀌어도 아무것도 밀리지 않는다.
export function mark(t, status, width = 18) {
  const slot = h_flex().w(width).h(18).flex_none().items_center().justify_center();
  if (status === "blocked") return slot.child(h_flex().size(16).items_center().justify_center().rounded(5)
    .bg(t.blocked + "26").text_color(t.blocked).text_size(FONT.badge).font_semibold().child("!"));
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  const dot = div().size(7).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  return status === "done" ? slot.child(dot.bg(t.done)) : slot;
}

// Agent address -> helpers folded (true) or shown (false), as the person last chose.
function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
const saveHelperChoices = choices => localStorage.setItem("helpers.folded", JSON.stringify(choices));

export class AgentRows {
  // openMenu(address, cx): 세션 ID 복사 메뉴.
  constructor(cx, persist, openMenu) {
    this.persist = persist;
    this.openMenu = openMenu;
    this.pendingPins = new Map();
    this.writingPins = new Set();
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); }
    catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });
  }

  // agents()에 아직 반영되지 않은 고정 클릭을 덧씌운다.
  withPins(list) {
    return list.map(agent => {
      const request = this.pendingPins.get(agent.address);
      if (!request?.visible) return agent;
      if (request.accepted && agent.pinned === request.pinned) {
        this.pendingPins.delete(agent.address);
        return agent;
      }
      return { ...agent, pinned: request.pinned };
    });
  }

  togglePin(agent, cx) {
    const request = this.pendingPins.get(agent.address);
    this.writePin(agent.address, !(request?.visible ? request.pinned : agent.pinned), cx);
  }

  writePin(address, pinned, cx) {
    const request = { pinned, accepted: false, visible: true };
    this.pendingPins.set(address, request);
    this.hovered = null;
    cx.notify();
    // The feedback can expire while an older request still holds up this one.
    cx.timer.after(4000, cx => {
      if (this.pendingPins.get(address) !== request) return;
      request.visible = false;
      if (request.accepted) this.pendingPins.delete(address);
      cx.notify();
    });

    // Use the same core label as terminal.pin, with a result we can check.
    // Serialize clicks on one row so a slow pin cannot overwrite a newer unpin.
    if (this.writingPins.has(address)) return;
    this.writingPins.add(address);
    cx.spawn(async cx => {
      try {
        for (let next = this.pendingPins.get(address); next; next = this.pendingPins.get(address)) {
          let accepted = false;
          try {
            const result = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
            accepted = result.code === 0;
          } catch {}
          if (this.pendingPins.get(address) !== next) continue;
          if (accepted && next.visible) next.accepted = true;
          else this.pendingPins.delete(address);
          cx.notify();
          break;
        }
      } finally {
        this.writingPins.delete(address);
      }
    });
  }

  // 상태가 바뀐 시각(경과 시간 표시). 처음 보는 에이전트는 core가 알려 준 since를 쓴다.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const status = a.status === "done" ? "idle" : a.status;
      const previous = this.changed[a.address];
      if ((previous?.s ?? previous?.status) === status) continue;
      this.changed[a.address] = { s: status, at: previous ? now : a.since ?? now };
      dirty = true;
    }
    if (!dirty || !this.persist || checking()) return;
    const addresses = new Set(list.map(a => a.address));
    for (const [address, entry] of Object.entries(this.changed)) {
      if (!addresses.has(address) && now - entry.at > 30 * 86400000) delete this.changed[address];
    }
    // A fold outlives its agent only as long as the agent's age record does.
    const choices = helperChoices();
    const stale = Object.keys(choices).filter(a => !addresses.has(a) && !(a in this.changed));
    if (stale.length) { for (const a of stale) delete choices[a]; saveHelperChoices(choices); }
    localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  folded(a, kids) {
    return helpersFolded(helperChoices()[a.address], layoutOptions().helpers, kids);
  }

  pinButton(t, id, a) {
    return div().id(id).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(a.pinned ? "Unpin" : "Pin to the top")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.togglePin(a, cx);
      })
      .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(13));
  }

  // 행 오른쪽: 경과 시간(hover면 같은 칸에 고정 버튼), 상태, 상세 chevron. 모두 고정폭이라 제목 폭이 바뀌지 않는다.
  tail(t, key, status, elapsed, pinnable, detail) {
    const hovered = this.hovered === key && Boolean(pinnable);
    return [
      h_flex().w(AGE_WIDTH).h(18).flex_none().items_center().justify_end().text_size(FONT.small).text_color(t.dim)
        .child(hovered ? this.pinButton(t, `pin-${key}`, pinnable) : elapsed === null ? "" : age(elapsed)),
      mark(t, status),
      detail ? h_flex().id(`detail-toggle-${key}`).size(18).flex_none().items_center().justify_center().rounded(4)
        .text_color(detail.open ? t.foreground : t.dim).cursor_pointer().hover(s => s.bg(t.selected).text_color(t.foreground))
        .tooltip(detail.open ? "요약 닫기" : "요약 보기")
        .accessibility_label(detail.open ? "요약 닫기" : "요약 보기")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); detail.toggle(cx); })
        .child(svg(`mods/workspace-chrome/chevron-${detail.open ? "down" : "right"}.svg`).size(12))
        : div().w(18).flex_none(),
    ];
  }

  // 누르면 터미널로, 우클릭하면 세션 ID 메뉴, 올리면 고정 버튼이 나오는 행의 틀.
  frame(t, key, a, focused, open, tooltip) {
    return h_flex().id(`agent-${key}`).h(ROW).pr(4).gap(6).rounded(7).flex_none().items_center()
      .when(focused, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).cursor_pointer()
      .tooltip(tooltip)
      .on_hover((over, cx) => {
        if (over) this.hovered = key;
        else if (this.hovered === key) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => { if (a && !isRemote(a.address)) this.openMenu(a.address, cx); })
      .on_click(open);
  }

  // space 아래(와 Pinned)의 에이전트 한 행. pinned 묶음에서는 space 이름을 앞에 둔다. detail: null(원격) 또는 { open, toggle }.
  row(t, a, { label, detail: name }, kids, now, { pinned = false, detail }) {
    const folded = this.folded(a, kids);
    const forced = kids.some(k => k.status === "blocked");
    const toggle = (_e, cx) => {
      cx.stop_propagation();
      saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
      cx.notify();
    };
    const foldable = kids.length > 0 && !forced;
    const machine = isRemote(a.address) ? a.address.split("/")[0] : null;
    const title = pinned ? a.space_name || label : name ?? (/^\d+$/.test(label) ? a.program?.name || label : label);
    const helperStatus = kids.reduce((top, k) => (k.status === "blocked" ? "blocked" : top), null);
    // 접기는 도구 아이콘으로만 하므로 아이콘이 없는 프로그램에도 누를 자리를 둔다.
    const pic = appIcon(a.program, 15, t) ?? (kids.length ? div().size(15).flex_none().text_color(t.dim).child("◆") : null);
    const key = `space-${a.address}`;
    const tip = [a.space_name, name, machine, a.status === "blocked" ? "Needs you" : null].filter(Boolean).join(" · ");
    return this.frame(t, key, a, a.focused, () => run("pane.focus", { pane: a.pane }), tip).pl(pinned ? 8 : 20)
      .when(Boolean(pic), el => el.child(div().id(`agent-icon-${key}`).flex_none().child(pic)
        .when(foldable, icon => icon.cursor_pointer().tooltip(folded ? "Show helpers" : "Hide helpers").on_click(toggle))))
      .child(h_flex().flex_1().min_w(0).items_center().gap(5)
        .child(div().min_w(0).max_w(pinned && name ? 100 : 400).truncate().text_color(a.status === "idle" && !a.focused ? t.muted : t.foreground).child(title))
        .when(pinned && Boolean(name), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`· ${name}`))))
      .when(pinned && Boolean(machine), el => el.child(div().flex_none().text_size(FONT.tiny).text_color(t.dim).child(machine)))
      .when(kids.length > 0 && folded, el => el.child(div().flex_none().text_size(FONT.small).text_color(t[helperStatus] ?? t.dim).child(String(kids.length))))
      .children(this.tail(t, key, a.status, now - this.changed[a.address].at, a, detail));
  }

  // 내 차례·진행 중의 한 행. row: logic.js turnSections의 행. a는 고정·메뉴를 붙일 에이전트(하위 에이전트는 null).
  turnRow(t, place, row, { title, spaceName, program, focused, open }, now, detail) {
    const a = row.kid ? null : row.agent;
    const key = `${place}-${row.address}`;
    const pic = appIcon(program, 15, t) ?? div().size(15).flex_none();
    const tip = [spaceName, title, row.status === "blocked" ? "Needs you" : null].filter(Boolean).join(" · ");
    return this.frame(t, key, a, focused, open, tip).pl(8)
      .child(div().flex_none().child(pic))
      .child(h_flex().flex_1().min_w(0).items_center().gap(5)
        // 자리가 모자라면 space 이름이 먼저 줄어든다.
        .child(div().flex_initial().min_w(0).truncate().text_color(t.foreground).child(title))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(spaceName ? `· ${spaceName}` : "")))
      .children(this.tail(t, key, row.status, row.since === null ? null : Math.max(0, now - row.since), a, detail));
  }

  subRow(t, parent, { terminal: k, status, lines }, shown, listed) {
    const pic = appIcon(k.program, 14, t);
    return h_flex().id(`helper-${parent}-${k.address}`).h(SUB_ROW).pl(44).pr(28).rounded(7).flex_none().items_center()
      .when(k.address === shown, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
      .when(status === "blocked", el => el.tooltip("Needs you"))
      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_color(k.address === shown ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(mark(t, status));
  }

  // 접은 사이드바의 에이전트. space 아이콘보다 안쪽에 왼쪽 정렬하고, 상태는 고정폭 칸에 둔다.
  compact(t, a, { pad, indent }) {
    return h_flex().id(`agent-rail-${a.address}`).h(24).mx(2).pl(pad - 2 + indent).gap(2)
      .rounded(6).flex_none().items_center().when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip([a.space_name, a.tab_name, a.status === "blocked" ? "Needs you" : null].filter(Boolean).join(" · "))
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(h_flex().w(14).h(14).flex_none().items_center().justify_center()
        .child(appIcon(a.program, 14, t) ?? div().text_color(t.muted).child("•")))
      .child(mark(t, a.status, 16));
  }
}
