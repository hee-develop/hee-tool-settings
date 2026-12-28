// 세션 행 우클릭 팝업: mod가 자기 자신을 props { rowMenu: { id } }로 열어 그린다. 지금은 세션 ID 복사 하나뿐이다.
// ai-sessions/menu.js의 renderRowMenu와 같은 모양이다(mod 사이의 import는 herdr-app check가 거부해 복사했다).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, notify, theme } from "herdr";
import { ROW_MENU } from "./summary.js";

// handle: 메뉴 인스턴스의 focus handle(Esc·Enter를 받는다).
export function renderRowMenu(handle) {
  const t = theme();
  const { rowMenu: { id }, overlay } = props();
  const copyId = (cx) => {
    cx.write_to_clipboard(id);
    closeOverlay(overlay);
    notify({ title: "세션 ID를 복사했습니다", body: id, level: "success", timeout: 2000 });
  };
  const onKey = (e, cx) => {
    if (e.key === "escape") closeOverlay(overlay);
    else if (e.key === "enter") copyId(cx);
    else return;
    cx.stop_propagation();
  };
  return v_flex().id("hee-row-menu").track_focus(handle).on_key_down(onKey)
    .p(ROW_MENU.pad).rounded(8).bg(t.popover).text_size(12)
    .child(h_flex().id("hee-copy-id").h(ROW_MENU.item).flex_none().px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .text_color(t.foreground).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => copyId(cx))
      .child(div().flex_1().child("세션 ID 복사")));
}
