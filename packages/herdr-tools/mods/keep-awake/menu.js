// keep-awake 우클릭 팝업 화면: 현재 상태, 머리말, 시간 선택지, "화면 닫으면 잠금", "지금 화면 끄기", "디스플레이 꺼짐 방지", 암호 등록/해제, "잠자기 방지 끄기", 부가 설명.
// props { menu: true, active, status(menuStatus 결과), duration(마지막에 고른 초), allowDisplaySleep, lockOnLid, registered }.
// 여기서는 아무것도 실행하지 않는다: 항목을 고르면 shared("keep-awake.request", { nonce, ... })를 쓰고, 바 인스턴스가 처리한다.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, setShared, theme } from "herdr";
import { DURATIONS, MENU, MENU_NOTES, menuStatus } from "./logic.js";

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
  const status = p.status ?? menuStatus(null);
  // 점: 화면을 닫아도 잠들지 않으면 초록, 켜져 있지만 화면을 닫으면 잠들면 노랑, 꺼져 있으면 흐리게.
  const dot = status.ok ? t.ansi2 : status.active ? t.ansi3 : t.dim;
  const divider = () => div().h(MENU.divider).flex().items_center().child(div().w_full().h(1).bg(t.border));
  const row = (id, label, onClick) => h_flex().id(id).h(MENU.item).px(8).gap(12).items_center().rounded(6).cursor_pointer()
    .text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click(() => onClick())
    .child(div().flex_1().child(label));
  return v_flex().id("keep-awake-popup").track_focus(handle).on_key_down(onKey)
    .p(MENU.pad).rounded(8).bg(t.popover).text_size(12)
    .child(h_flex().id("status").h(MENU.status).px(8).gap(6).items_center().text_color(t.foreground)
      .child(div().w(6).h(6).rounded(3).bg(dot)).child(div().child(status.lines[0])))
    .child(h_flex().id("status-lid").h(MENU.status).px(8).pl(20).items_center().text_size(10.5).text_color(t.muted).child(status.lines[1]))
    .child(divider())
    .child(h_flex().id("header").h(MENU.header).px(8).items_center().text_size(11).text_color(t.dim).truncate().child("잠자기 방지 시간"))
    .children(DURATIONS.map((d, i) => row(`d${i}`, d.label, () => sendRequest({ action: "start", seconds: d.seconds }))
      .when(d.seconds === p.duration, (e) => e.child(div().text_color(t.accent).child("✓")))))
    .child(divider())
    .child(row("lock-on-lid", "화면 닫으면 잠금", () => sendRequest({ action: "lockOnLid", on: !p.lockOnLid }))
      .when(!!p.lockOnLid, (e) => e.child(div().text_color(t.accent).child("✓"))))
    .child(divider())
    .child(row("display-off", "지금 화면 끄기", () => sendRequest({ action: "displayOff" })))
    // 표시는 "방지"이고 저장값은 "허용"이라 ✓는 허용이 아닐 때 붙는다.
    .child(row("display", "디스플레이 꺼짐 방지", () => sendRequest({ action: "display", allow: !p.allowDisplaySleep }))
      .when(!p.allowDisplaySleep, (e) => e.child(div().text_color(t.accent).child("✓"))))
    .child(row("register", p.registered ? "암호 등록 해제" : "암호 등록", () => sendRequest({ action: p.registered ? "unregister" : "register" })))
    .when(!!p.active, (e) => e.child(divider()).child(row("stop", "잠자기 방지 끄기", () => sendRequest({ action: "stop" }))))
    .child(v_flex().id("notes").pt(MENU.notesTop).gap(MENU.notesGap)
      .children(MENU_NOTES.map((note, i) => h_flex().id(`note${i}`).h(MENU.caption).px(8).items_center().text_size(10.5).text_color(t.dim).child(note))));
}
