// Modified from Herdr's bundled `sheet-side` mod (0.1.20, main.js; Apache License 2.0); see NOTICE.
// Spaces와 Agents를 합친 사이드바 목록: 위에 "내 차례"·"진행 중" 바로 가기를, 아래에 space와 그 space의 에이전트를 두고, 에이전트 행의 chevron으로
// 세션 요약을 펼쳐 본다. 머리·바닥(sheet-side의 top·foot)과 space 우클릭 메뉴는 기본 sheet-side를 그대로 쓴다.
// 무엇을 보일지(접기, 순서, 상태 합산)는 logic.js가 정하고 여기서는 그리기만 한다.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { agents, checking, focused, keys, layout, panes, props, run, settings, spaces, terminals, setAgentOrder, theme, window } from "herdr";
import { AgentRows, appIcon, labelsFor } from "./agents.js";
import { Details } from "./detail.js";
import { renderRowMenu } from "./menu.js";
import { Summarizer } from "./summarizer.js";
import { helperTrees, partition, spaceRows, screenOrder, spacePaint, railAgents, railMetrics, turnSections, turnLayout, dragHeight, savedHeights, railSnap, FONT, HEAD, LINE, HANDLE, SEARCH_ROW, SPACES_HEADING, nextBlocked, isRemote } from "./logic.js";
import { formatShortcut, icon } from "./shortcut.js";
import { SpaceList } from "./spaces.js";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, resizeSidebar, toggleSidebar } from "./sidebar.js";

function savedSet(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "[]");
    return new Set(Array.isArray(value) ? value : []);
  } catch { return new Set(); }
}

export default class HeeSidebar extends View {
  init(_props, cx) {
    // 세션 ID 복사 메뉴로 열린 것이면 목록을 준비하지 않는다.
    if (props()?.rowMenu) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    const persist = !checking();
    this.summarizer = new Summarizer();
    if (persist) this.summarizer.prune(cx);
    this.spaces = new SpaceList(cx, persist);
    this.agents = new AgentRows(cx, persist, (address, cx) => this.summarizer.openMenu(address, cx));
    this.details = new Details(this.summarizer);
    this.scroll = ScrollHandle.new();
    this.folded = savedSet("spaces.folded"); // 에이전트를 접은 space
    this.turnsFolded = savedSet("turns.folded"); // 접은 묶음("waiting", "working")
    this.pinnedFolded = false;
    this.heights = savedHeights(localStorage.getItem("turns.sizes")); // 끌어서 정한 묶음 높이
    this.drawn = {}; // 묶음 -> 지금 그려진 행 목록 높이
    this.drag = null; // { place, y, start, value, room, count }
    this.hoverHandle = null;
  }

  saveHeights() {
    if (!checking()) localStorage.setItem("turns.sizes", JSON.stringify(this.heights));
  }

  pressHandle(e, place, plan, cx) {
    cx.stop_propagation();
    if (e.click_count >= 2) {
      this.drag = null;
      delete this.heights[place];
      if (this.heights.last === place) delete this.heights.last;
      this.saveHeights();
      cx.notify();
      return;
    }
    const start = this.drawn[place];
    if (!Number.isFinite(start)) return;
    const count = ["waiting", "working"].filter(p => plan[p].open).length;
    this.drag = { place, y: e.position.y, start, value: null, room: plan.room, count };
    cx.notify();
  }

  moveDrag(e, cx) {
    const d = this.drag;
    if (!d) return;
    if (e.pressed_button !== "left") return this.endDrag(cx);
    const delta = (e.position.y - d.y) / (settings().zoom || 1);
    // 누르기만 한 것은 조절로 치지 않는다(더블클릭의 첫 번째 누름).
    if (d.value === null && Math.abs(delta) < 2) return;
    const value = dragHeight(d.start, delta, d.room, d.count);
    if (value === d.value) return;
    d.value = value;
    cx.notify();
  }

  // 저장은 놓을 때 한 번만 한다.
  endDrag(cx) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.value !== null) {
      this.heights = { ...this.heights, [d.place]: d.value, last: d.place };
      this.saveHeights();
    }
    cx.notify();
  }

  // 묶음 아래의 끌 수 있는 경계. 옅은 선을 두고, 마우스를 올리거나 끄는 동안에는 강조색이다.
  handle(t, place, plan) {
    const lit = this.drag ? this.drag.place === place : this.hoverHandle === place;
    return v_flex().id(`hee-turn-resize-${place}`).h(HANDLE).flex_none().justify_center().cursor_ns_resize()
      .on_hover((hovered, cx) => {
        if (hovered) this.hoverHandle = place;
        else if (this.hoverHandle === place) this.hoverHandle = null;
        cx.notify();
      })
      .on_mouse_down("left", (e, cx) => this.pressHandle(e, place, plan, cx))
      .child(div().h(1).w_full().bg(lit ? t.accent : t.border));
  }

  // 펼친 폭에서 기본 머리 버튼이 76px로 접으면 내용에 맞는 폭으로 다시 접는다.
  snapRail(mac) {
    const node = findNode(layout(), SIDEBAR.id);
    if (!node || node.hidden || checking()) return;
    const width = node.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const px = railSnap(this.seenWidth, width, mac);
    this.seenWidth = width;
    if (px !== null) resizeSidebar(px);
  }

  flip(set, key, id, cx) {
    if (!set.delete(id)) set.add(id);
    if (!checking()) localStorage.setItem(key, JSON.stringify([...set]));
    cx.notify();
  }

  button(t, id, glyph, label, action) {
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(icon(glyph, 15));
  }

  search(t, mac, width) {
    const hint = formatShortcut(keys().find(k => k.section === "global" && k.action === "app.palette")?.keys, mac);
    return h_flex().id("sheet-search").h(SEARCH_ROW).flex_1().min_w(0).items_center().px(9).gap(8).rounded(7)
      .bg(t.hover).text_color(t.dim).hover(s => s.bg(t.selected).text_color(t.foreground)).cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run("app.palette"))
      .child(image("frame/welcome/herdr.png").size(16).rounded(4).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(FONT.search).child("Search or run"))
      .when(Boolean(hint) && width >= 210, el => el.child(div().flex_none().text_size(FONT.hint).child(hint)));
  }

  // 그 에이전트의 터미널로 간다. pane이 없는 하위 에이전트는 peek으로 연다.
  goTo(address) {
    if (panes().some(p => p.terminal === address)) run("pane.focus", { terminal: address });
    else run("terminal.peek", { terminal: address });
  }

  heading(t, narrow, width) {
    const row = h_flex().h(SPACES_HEADING).flex_none().mt(1).gap(6).items_center().text_size(FONT.small).font_medium().text_color(t.dim);
    if (narrow) return row.pl(railMetrics(width).pad).child(h_flex().id("sheet-new-space").w(18).h(22).flex_none().items_center()
      .hover(s => s.text_color(t.foreground)).cursor_pointer().tooltip("New space")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run("space.new"))
      .child(icon("plus", 15)));
    return row.mx(8).pl(8).child(div().flex_1().child("Spaces"))
      .child(this.button(t, "sheet-new-space", "plus", "New space", () => run("space.new")));
  }

  // 묶음 머리줄: 이름과 개수, 접기 chevron. 0개여도 남기되 chevron은 두지 않는다.
  turnHead(t, id, label, count, extra) {
    const folded = this.turnsFolded.has(id);
    return h_flex().id(`hee-turn-${id}`).h(HEAD).pl(8).pr(4).gap(6).flex_none().items_center().rounded(7)
      .text_size(FONT.small).font_medium().text_color(t.dim)
      .when(count > 0, el => el.cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.flip(this.turnsFolded, "turns.folded", id, cx)))
      .child(`${label} ${count}`)
      .child(div().flex_1())
      .when(Boolean(extra), el => el.child(extra))
      .child(h_flex().w(18).flex_none().justify_center().when(count > 0, el => el
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(12))));
  }

  needsYou(t, blocked) {
    if (!blocked.length) return null;
    return h_flex().id("hee-needs-you").h(22).px(5).flex_none().items_center().rounded(5)
      .text_color(t.blocked).cursor_pointer().hover(s => s.bg(t.hover))
      .tooltip("다음 입력 대기 에이전트로 이동")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        const next = nextBlocked(blocked, focused()?.terminal, this.lastBlocked);
        if (!next) return;
        this.lastBlocked = next;
        this.goTo(next);
      })
      .child(`${blocked.length} ${blocked.length === 1 ? "needs" : "need"} you`);
  }

  cancelSpaceDrag(cx) {
    if (this.spaces.pressed === null) return;
    this.spaces.pressed = this.spaces.over = null;
    cx.notify();
  }

  reveal(active, narrow, offset) {
    const at = this.spaces.activeAt < 0 ? -1 : offset + this.spaces.activeAt;
    this.activeRow = at;
    // 위의 행 수가 바뀔 때마다 옮기면 보던 자리가 흔들리므로, 활성 space나 폭이 바뀔 때만 옮긴다.
    const key = JSON.stringify([active, narrow, at >= 0]);
    if (key === this.revealed) return;
    this.revealed = key;
    if (at >= 0) this.scroll.scroll_to_item(at);
  }

  render(cx) {
    if (props()?.rowMenu) return renderRowMenu(this.handle);
    const t = theme();
    const mac = window()?.platform === "macos";
    const width = findNode(layout(), SIDEBAR.id)?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = !expanded(width);
    const all = this.agents.withPins(agents());
    const now = Date.now();
    this.agents.track(all, now);
    const helpers = helperTrees(terminals(), all);
    const { pinned, bySpace } = partition(all, helpers);
    // 경과 시간과 정렬은 아래 목록의 행과 같은 시각을 쓴다.
    const turns = turnSections(all.map(a => ({ ...a, since: this.agents.changed[a.address]?.at ?? a.since })), helpers);
    this.details.prune(new Set([
      ...all.map(a => `space:${a.address}`),
      ...["waiting", "working"].flatMap(place => turns[place].map(r => `${place}:${r.address}`)),
    ]));
    const titles = labelsFor([...pinned, ...[...bySpace.values()].flat()]);
    const shown = focused()?.agent;
    const listed = new Set(all.map(a => a.address));

    const allSpaces = spaces();
    const agentItems = (a, inPinned) => {
      const kids = helpers.get(a.address) ?? [];
      const remote = isRemote(a.address);
      const open = !remote && this.details.isOpen("space", a.address);
      return [
        this.agents.row(t, a, titles.get(a.address), kids, now, {
          pinned: inPinned,
          detail: remote ? null : { open, toggle: cx => this.details.toggle("space", a.address, cx) },
        }),
        ...(open ? [this.details.render(t, "space", a.address, 40, cx)] : []),
        ...(this.agents.folded(a, kids) ? [] : kids.map(k => this.agents.subRow(t, a.address, k, shown, listed))),
      ];
    };

    const under = w => {
      if (narrow) {
        const rail = railAgents(all, w.id);
        return { children: rail.map(a => this.agents.compact(t, a, railMetrics(width))), paint: spacePaint(w.active, rail), total: 0 };
      }
      const folded = this.folded.has(w.id);
      const model = spaceRows(bySpace.get(w.id) ?? [], { folded, helpers });
      return {
        children: model.rows.flatMap(a => agentItems(a, false)), folded, total: model.total, status: model.status,
        paint: spacePaint(w.active, model.rows),
        toggle: cx => this.flip(this.folded, "spaces.folded", w.id, cx),
      };
    };

    const names = new Map(allSpaces.map(w => [w.id, w.name]));
    const turnItems = (place, row) => {
      const a = row.agent;
      const kid = row.kid?.terminal;
      // 하위 에이전트는 아래 목록의 하위 행과 같은 이름을 쓴다.
      const entry = a && !row.kid ? titles.get(a.address) ?? labelsFor([a]).get(a.address) : null;
      const title = entry
        ? entry.detail ?? (/^\d+$/.test(entry.label) ? a.program?.name || entry.label : entry.label)
        : kid?.name || kid?.template || kid?.program?.name || a?.title || row.address;
      const detailed = Boolean(a) && !isRemote(row.address);
      const open = detailed && this.details.isOpen(place, row.address);
      return [
        this.agents.turnRow(t, place, row, {
          title, spaceName: a?.space_name ?? names.get(row.space) ?? "", program: a?.program ?? kid?.program,
          focused: a ? a.focused : row.address === shown, open: () => this.goTo(row.address),
        }, now, detailed ? { open, toggle: cx => this.details.toggle(place, row.address, cx) } : null),
        ...(open ? [this.details.render(t, place, row.address, 29, cx)] : []),
      ];
    };
    const blocked = turns.waiting.filter(r => r.status === "blocked").map(r => r.address);
    // 머리줄은 고정하고 행 목록만 묶음마다 스크롤한다. 높이 배분은 logic.js의 turnLayout이 정한다.
    const searchRow = mac && !narrow && !window()?.fullscreen;
    const d = this.drag;
    const plan = turnLayout({
      height: this.height ?? 600,
      search: searchRow,
      lists: Object.fromEntries(["waiting", "working"].map(p => [p, { count: turns[p].length, folded: this.turnsFolded.has(p) }])),
      saved: d && d.value !== null ? { ...this.heights, [d.place]: d.value, last: d.place } : this.heights,
    });
    const section = (place, label, extra) => {
      const head = this.turnHead(t, place, label, turns[place].length, extra);
      const { open, height, max } = plan[place];
      if (!open) return [head];
      const id = `hee-turn-list-${place}`;
      // 조절한 묶음은 정한 높이 그대로(행이 적으면 빈자리), 아니면 내용만큼에 상한까지다.
      const box = v_flex().id(`hee-turn-box-${place}`).relative().flex_none().min_h(0)
        .on_size_change(({ height }) => { this.drawn[place] = height / (settings().zoom || 1); });
      return [head, (height === null ? box.max_h(max) : box.h(height))
        .child(v_flex().id(id).flex_initial().min_h(0).overflow_y_scroll()
          .children(turns[place].flatMap(row => turnItems(place, row))))
        .child(Scrollbar.vertical(id).mode("hover").absolute().inset_0()),
        this.handle(t, place, plan)];
    };
    const turnsArea = narrow ? null : v_flex().id("hee-turns").flex_none().overflow_hidden().px(8)
      .children([...section("waiting", "내 차례", this.needsYou(t, blocked)), ...section("working", "진행 중")]);

    const pinnedItems = narrow || !pinned.length ? [] : [
      h_flex().id("hee-pinned").h(HEAD).px(8).gap(7).flex_none().items_center().rounded(7).text_size(FONT.small).text_color(t.dim)
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { this.pinnedFolded = !this.pinnedFolded; cx.notify(); })
        .child(div().font_medium().child("Pinned"))
        .child(div().flex_1())
        .when(this.pinnedFolded, el => el.child(String(pinned.length)))
        .child(svg(`mods/workspace-chrome/chevron-${this.pinnedFolded ? "right" : "down"}.svg`).size(12)),
      ...(this.pinnedFolded ? [] : pinned.flatMap(a => agentItems(a, true))),
    ];

    const spaceItems = this.spaces.rows(t, narrow, allSpaces, under, width);
    this.reveal(allSpaces.find(s => s.active)?.id, narrow, pinnedItems.length);

    // 접은 머신과 접은 space의 에이전트도 자기 space 자리에 넣는다.
    const order = narrow
      ? this.spaces.order.flatMap(id => all.filter(a => a.space === id).map(a => a.address))
      : screenOrder(pinned, this.spaces.order, bySpace);
    setAgentOrder(order);

    return v_flex().id("hee-root").size_full().min_h(0).text_size(FONT.body)
      .on_size_change((size, cx) => {
        this.snapRail(mac);
        const height = size.height / (settings().zoom || 1);
        if (height === this.height) return;
        this.height = height;
        cx.notify();
      })
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx);
        this.moveDrag(e, cx);
      })
      .on_window_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .when(Boolean(this.drag), el => el.cursor_ns_resize())
      .when(searchRow, el => el.child(h_flex().flex_none().px(8).child(this.search(t, mac, width))))
      .when(Boolean(turnsArea), el => el.child(turnsArea))
      .child(this.heading(t, narrow, width))
      .child(v_flex().id("sheet-spaces").flex_1().min_h(0).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .on_size_change((_size, cx) => {
          if (this.activeRow < 0) return;
          this.scroll.scroll_to_item(this.activeRow);
          cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))
        .children(pinnedItems)
        .children(spaceItems)
        .when(!narrow && all.length === 0, el => el.child(div().flex_none().px(8).py(8).text_size(FONT.small).line_height(LINE).text_color(t.dim)
          .tooltip("Older versions and agents inside tmux may not report it.")
          .child("Agents show up here once they report their status."))))
      .when(narrow, el => el.child(h_flex().id("sheet-agents-expand").w_full().h(32).flex_none().items_center().justify_center()
        .text_size(FONT.expand).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .tooltip("Expand sidebar").on_click(toggleSidebar).child("»")));
  }
}
