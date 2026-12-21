// Modified from Herdr's bundled `sheet-tabs` mod (Apache License 2.0); see NOTICE.
import { View, div, svg, image } from "gpui-kit";
import { Button, h_flex } from "gpui-base";
import { spaces, panes, checking, run, openOverlay, theme, window, shared, setShared, layout, settings } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";
import { tabProgram, tabLabel, lightsPadding, panelIsOn, panelsIn, wheelAmount, clampScroll, tabSpans, revealScroll, inkOn, mix } from "./logic.js";

const TAB_HEIGHT = 35;

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export default class Tabs extends View {
  init() {
    this.pressed = null;
    // 탭 목록 가로 스크롤 상태(레이아웃 px). widths: 탭 id → slot 폭, viewport: 탭 영역 폭.
    // ScrollHandle은 오프셋을 지정할 수 없어 직접 계산한다.
    this.x = 0; this.widths = {}; this.viewport = 0;
    this.follow = true;
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // 명령과 리셋이 다음 그리기 전에 둘 다 도착할 수 있다.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // rail에서 넘어올 때나 숨겨진 동안만: 보이는 사이드바를 좁게 끈 것은 사용자의 선택이다.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // 첫 space는 저장된 레이아웃 클릭을 따른다. space를 바꿀 때만 탭 바 자체 저장소에서 패널을 복원한다.
  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = panel && !panel.hidden ? body?.active ?? null : null;
    const stored = savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    // 다른 구성에서만 쓸 수 있는 패널의 선택은 남겨 둔다.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  render(cx) {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // 사이드바가 없으면 시트가 창 가장자리에 닿는다: 오른쪽과 같은 여백을 준다.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    const zoomValue = settings().zoom || 1;
    const lightsPad = lightsPadding(root, w, settings().zoom);
    // 활성 탭이 바뀌면(space 전환 포함) 스크롤 밖에 있을 때만 그 탭이 보이게 옮긴다.
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      this.follow = true;
    }
    for (const id in this.widths) if (!shown.some(c => c.id === id)) delete this.widths[id];
    const measured = shown.every(c => c.id in this.widths);
    const { spans, content } = tabSpans(shown.map(c => this.widths[c.id] ?? 0), 0);
    // 폭을 다 잰 뒤에 따라간다. 아직이면 on_size_change가 다시 그리게 한다.
    if (this.follow && this.viewport > 0 && measured) {
      if (active >= 0) this.x = revealScroll(this.x, spans[active], this.viewport);
      this.follow = false;
    }
    this.x = clampScroll(this.x, content, this.viewport);

    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    const enabled = panelsIn(body, [...(shared("workspace.panels") ?? ["files", "changes"]), "graph", "sessions", "context", "pr"]);
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / zoomValue;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPad) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPad);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    // 패널에 자리를 내주기 전에 활성 탭 자리를 먼저 남긴다.
    // 라벨 버튼 폭 = 좌우 패딩 9px씩 + 아이콘 14 + 간격 6 + 글자 폭. Sessions는 97, "Context"는 글자 폭이 조금 좁아 92, "PR"은 글자가 짧아 56으로 둔다(화면에서 재지 않은 추정값).
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0) + (enabled.includes("graph") ? 58 : 0) + (enabled.includes("sessions") ? 97 : 0) + (enabled.includes("context") ? 92 : 0) + (enabled.includes("pr") ? 56 : 0);
    const iconWidths = enabled.filter(panel => panel === "files" || panel === "changes" || panel === "graph" || panel === "sessions" || panel === "context" || panel === "pr").length * 32;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // 자기 배경을 칠하는 전체화면 프로그램(검정 등)이 활성 탭 아래 시트를 채우면, 탭도 그 색을 따라 시트의 일부로 보이게 한다.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/hee-tab-bar/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const item = (c, i) => {
      const program = tabProgram(c, allPanes);
      const name = tabLabel(c, allPanes);
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5)
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        .when(!programSheet, el => el.hover(s => s.bg(t.hover)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          // 탭에서 누르지 않은 놓기는 무시한다.
          if (!from) return;
          if (from !== c.id && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active && !squeeze, el => el.child(div().id(`close-${c.id}`).flex_none().text_color(closeInk ?? t.dim).hover(s => s.text_color(ink))
          .accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(c.active && !compact, el => el.px(9))
        // slot(foot 여백 포함) 폭을 잰다. 활성 탭이나 그 앞 탭의 폭이 바뀌면 활성 탭이 밀려날 수 있으니 다시 따라간다.
        .on_size_change((size, cx) => {
          const width = size.width / zoomValue;
          if (Math.abs((this.widths[c.id] ?? -1) - width) < 0.5) return;
          this.widths[c.id] = width;
          if (i <= active) this.follow = true;
          cx.notify();
        })
        .child(tab)
        .when(c.active && !compact, el => el.child(foot("left").left(0)))
        .when(c.active && !compact, el => el.child(foot("right").right(0)));
    };
    this.syncPanel(space, panel, body, enabled, cx);
    const panelButton = (id, label, icon) => {
      const on = panelIsOn(panel, body, id);
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx)).child(svg(icon).size(14)).when(panelLabels, el => el.child(label));
    };
    const windowIcon = name => svg(`mods/hee-tab-bar/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      // 휠은 탭을 바꾸지 않고 탭 목록만 가로로 스크롤한다(세로 휠도 가로로).
      // 자식이 absolute라 내재 폭이 없으니 잰 content 폭을 주고, 좁으면 줄어들게 해서 + 버튼이 탭 바로 뒤에 오게 한다.
      .child(div().id("tab-scroll").relative().flex_initial().min_w(0).h_full().w(measured ? content : 100000).overflow_hidden()
        // 창·사이드바 폭이 바뀌어 탭 영역이 좁아지면 활성 탭을 다시 보이게 한다.
        .on_size_change((size, cx) => {
          const width = size.width / zoomValue;
          if (Math.abs(this.viewport - width) < 0.5) return;
          this.viewport = width; this.follow = true;
          cx.notify();
        })
        .on_scroll_wheel((e, cx) => {
          const next = clampScroll(this.x - wheelAmount(e.delta), content, this.viewport);
          if (next === this.x) return;
          this.x = next;
          cx.notify();
        })
        .child(h_flex().absolute().top(0).left(-this.x).h_full().items_end().children(shown.map(item))))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
      .child(div().flex_1())
      .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        .when(panelIcons && enabled.includes("graph"), el => el.child(panelButton("graph", "Git", "mods/git-graph/icons/graph.svg")))
        .when(panelIcons && enabled.includes("sessions"), el => el.child(panelButton("sessions", "Sessions", "mods/ai-sessions/sessions.svg")))
        .when(panelIcons && enabled.includes("context"), el => el.child(panelButton("context", "Context", "mods/context-board/context.svg")))
        .when(panelIcons && enabled.includes("pr"), el => el.child(panelButton("pr", "PR", "mods/pr-preview/pr.svg")))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
