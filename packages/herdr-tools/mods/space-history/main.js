import { View, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, layout, nextCommand, panes, run, settings, spaces, theme, window } from "herdr";
import { emptyHistory, leftPadding, step, sync, tabNames, target } from "./logic.js";

const DELTA = { back: -1, forward: 1 };

export default class SpaceHistory extends View {
  init(_props, cx) {
    this.history = emptyHistory();
    this.pending = null;
    if (checking()) return;
    // 단축키: keys.json의 "space-history.back", "space-history.forward"
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (Object.hasOwn(DELTA, command)) this.go(DELTA[command], cx);
      }
    });
  }

  // 새 탭 상태가 오면 Herdr가 다시 그리므로 render에서 부른다.
  sync() {
    const all = spaces();
    const active = all.find((s) => s.active)?.tabs.find((c) => c.active)?.id;
    if (!active) return;
    const next = sync(this.history, this.pending, active, new Set(all.flatMap((s) => s.tabs.map((c) => c.id))));
    this.history = next.history;
    this.pending = next.pending;
  }

  go(delta, cx) {
    this.sync();
    const next = step(this.history, delta);
    if (!next) return;
    const from = [...(this.pending?.from ?? []), this.history.list[this.history.index]];
    const pending = { from, to: next.list[next.index] };
    this.history = next;
    this.pending = pending;
    // 다른 space의 탭이면 Herdr가 그 space로도 옮긴다.
    run("tab.select", { id: pending.to });
    // 이동이 실패하면 지금 탭을 다시 기록할 수 있게 푼다.
    cx.timer.after(1000, (cx) => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    cx.notify();
  }

  render() {
    this.sync();
    const t = theme();
    const names = tabNames(spaces(), panes());
    const button = (name, label, icon) => {
      const id = target(this.history, DELTA[name]);
      const text = id ? `${label}: ${names.get(id) ?? ""}` : `${label} (기록 없음)`;
      return h_flex().id(`space-history-${name}`).size(18).flex_none().items_center().justify_center().rounded(4)
        .tooltip(text).accessibility_label(text)
        // 바 블록이 window_drag 영역이라 눌러도 창 드래그가 시작되지 않게 한다.
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .when(Boolean(id), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.go(DELTA[name], cx)))
        .child(svg(`mods/workspace-chrome/${icon}.svg`).size(14).text_color(t.muted).opacity(id ? 1 : 0.35));
    };
    // 마우스 옆 버튼은 터미널 위에서 눌러도 받도록 창 전체에서 듣는다.
    return h_flex().id("space-history").size_full().pl(leftPadding(layout(), window(), settings().zoom)).gap(2).items_center().bg(t.chrome)
      .on_window_mouse_up("back", (_e, cx) => this.go(-1, cx))
      .on_window_mouse_up("forward", (_e, cx) => this.go(1, cx))
      .child(button("back", "뒤로", "chevron-left"))
      .child(button("forward", "앞으로", "chevron-right"));
  }
}
