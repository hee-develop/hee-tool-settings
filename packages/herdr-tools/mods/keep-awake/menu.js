// keep-awake 우클릭 팝업 화면: 상태 머리말, 시간 선택지, "디스플레이 꺼짐 허용", "화면 닫아도 유지", "지금 화면 끄기", "잠자기 방지 끄기".
// props { menu: true, active, pid, until, sleepDisabled, allowDisplaySleep, preventLidSleep }. until은 끝나는 시각(초), null이면 무기한.
// 여기서는 아무것도 실행하지 않는다: 항목을 고르면 shared("keep-awake.request", { nonce, ... })를 쓰고, 바 인스턴스가 처리한다.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, setShared, theme } from "herdr";
import { DURATIONS, MENU, statusLabel } from "./logic.js";

export function dismissMenu() { closeOverlay(props().overlay); }

// 팝업을 닫고 바 인스턴스에 요청을 넘긴다.
export function sendRequest(payload) {
  dismissMenu();
  setShared("keep-awake.request", { nonce: Date.now() + Math.random(), ...payload });
}

// handle: 메뉴 인스턴스의 focus handle(키를 받는다).
export function renderMenu(handle) {
  const t = theme(), p = props() ?? {};
  const onKey = (e, cx) => {
    const d = DURATIONS[Number(e.key) - 1];
    if (e.key === "escape") dismissMenu();
    else if (d) sendRequest({ action: "start", seconds: d.seconds });
    else return;
    cx.stop_propagation();
  };
  const state = p.active
    ? { pid: p.pid ?? null, until: p.until ?? null, left: p.until != null ? p.until - Date.now() / 1000 : null, sleepDisabled: !!p.sleepDisabled }
    : null;
  const row = (id, label, onClick) => h_flex().id(id).h(MENU.item).px(8).gap(12).items_center().rounded(6).cursor_pointer()
    .text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click(() => onClick())
    .child(div().flex_1().child(label));
  return v_flex().id("keep-awake-popup").track_focus(handle).on_key_down(onKey)
    .p(MENU.pad).rounded(8).bg(t.popover).text_size(12)
    .child(h_flex().id("status").h(MENU.header).px(8).items_center().text_size(11).text_color(t.dim).truncate().child(statusLabel(state)))
    .children(DURATIONS.map((d, i) => row(`d${i}`, d.label, () => sendRequest({ action: "start", seconds: d.seconds }))))
    .child(div().h(MENU.divider).flex().items_center().child(div().w_full().h(1).bg(t.border)))
    .child(row("display", "디스플레이 꺼짐 허용", () => sendRequest({ action: "display", allow: !p.allowDisplaySleep }))
      .when(!!p.allowDisplaySleep, (e) => e.child(div().text_color(t.accent).child("✓"))))
    .child(row("lid", "화면 닫아도 유지", () => sendRequest({ action: "lid", prevent: !p.preventLidSleep }))
      .when(!!p.preventLidSleep, (e) => e.child(div().text_color(t.accent).child("✓"))))
    .child(row("display-off", "지금 화면 끄기", () => sendRequest({ action: "displayOff" })))
    .when(!!p.active, (e) => e.child(row("stop", "잠자기 방지 끄기", () => sendRequest({ action: "stop" }))));
}
