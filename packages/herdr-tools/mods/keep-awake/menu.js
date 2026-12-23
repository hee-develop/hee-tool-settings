// keep-awake 우클릭 팝업 화면: 켜짐/꺼짐, 머리말, 시간 선택지, 화면 닫힘 묶음("화면 닫아도 잠들지 않음", 배터리 안내, 암호 등록/해제), "지금 화면 끄기", "디스플레이 꺼짐 방지", "잠자기 방지 끄기", 부가 설명.
// props { menu: true, active, lidMark(lidMark 결과), duration(마지막에 고른 초), allowDisplaySleep, registered }.
// 여기서는 아무것도 실행하지 않는다: 항목을 고르면 shared("keep-awake.request", { nonce, ... })를 쓰고, 바 인스턴스가 처리한다.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, setShared, theme } from "herdr";
import { DURATIONS, LID_NOTE, MENU, MENU_NOTE } from "./logic.js";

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
  const lidOn = p.lidMark === "✓";
  const divider = () => div().h(MENU.divider).flex().items_center().child(div().w_full().h(1).bg(t.border));
  const header = (id, label) => h_flex().id(id).h(MENU.header).px(8).items_center().text_size(11).text_color(t.dim).truncate().child(label);
  const caption = (id, label) => h_flex().id(id).h(MENU.caption).px(8).items_center().text_size(10.5).text_color(t.dim).child(label);
  const check = () => div().text_color(t.accent).child("✓");
  const row = (id, label, onClick) => h_flex().id(id).h(MENU.item).px(8).gap(12).items_center().rounded(6).cursor_pointer()
    .text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click(() => onClick())
    .child(div().flex_1().child(label));
  return v_flex().id("keep-awake-popup").track_focus(handle).on_key_down(onKey)
    .p(MENU.pad).rounded(8).bg(t.popover).text_size(12)
    .child(h_flex().id("status").h(MENU.status).px(8).gap(6).items_center().text_color(t.foreground)
      .child(div().w(6).h(6).rounded(3).bg(p.active ? t.ansi2 : t.dim)).child(div().child(p.active ? "잠자기 방지 켜짐" : "잠자기 방지 꺼짐")))
    .child(divider())
    .child(header("header", "잠자기 방지 시간"))
    .children(DURATIONS.map((d, i) => row(`d${i}`, d.label, () => sendRequest({ action: "start", seconds: d.seconds }))
      .when(d.seconds === p.duration, (e) => e.child(check()))))
    .child(divider())
    .child(header("lid-header", "화면 닫힘 방지"))
    .child(row("lid", "화면 닫아도 잠들지 않음", () => sendRequest({ action: "lid", on: !lidOn }))
      .child(lidOn ? check() : div().text_size(11).text_color(t.muted).child(p.lidMark ?? "꺼짐")))
    .child(caption("lid-note", LID_NOTE))
    .child(row("register", p.registered ? "암호 등록 해제" : "암호 등록", () => sendRequest({ action: p.registered ? "unregister" : "register" })))
    .child(divider())
    .child(row("display-off", "지금 화면 끄기", () => sendRequest({ action: "displayOff" })))
    // 표시는 "방지"이고 저장값은 "허용"이라 ✓는 허용이 아닐 때 붙는다.
    .child(row("display", "디스플레이 꺼짐 방지", () => sendRequest({ action: "display", allow: !p.allowDisplaySleep }))
      .when(!p.allowDisplaySleep, (e) => e.child(check())))
    .when(!!p.active, (e) => e.child(divider()).child(row("stop", "잠자기 방지 끄기", () => sendRequest({ action: "stop" }))))
    .child(div().h(MENU.notesTop))
    .child(caption("note", MENU_NOTE));
}
