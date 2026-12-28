// 에이전트 행 아래의 상세(요약). 펼칠 때만 context-board의 worker에 요약을 요청하고, worker가 알린 key의
// 요약 파일을 읽어 보인다. 펼친 상태는 저장하지 않는다. 같은 에이전트가 여러 자리(내 차례·진행 중·space)에
// 나오므로 펼침은 자리별로 갖고, 요청과 읽은 내용은 address로 함께 쓴다. 판정은 logic.js의 detailView가 한다.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, home, readTextFile, setShared, shared } from "herdr";
import { FONT, LINE, STATE_REL, REQUEST_KEY, STATUS_KEY, withRequest, summaryPath, parseRecord, summaryLines, agoLabel, detailView } from "./logic.js";

export class Details {
  constructor() {
    this.open = new Set(); // 펼친 "자리:address"
    this.loaded = new Map(); // address -> { seen, key, record, unreadable }
  }

  request(address) {
    setShared(REQUEST_KEY, withRequest(shared(REQUEST_KEY), address, Date.now()));
  }

  isOpen(place, address) {
    return this.open.has(`${place}:${address}`);
  }

  openAnywhere(address) {
    return [...this.open].some(key => key.slice(key.indexOf(":") + 1) === address);
  }

  toggle(place, address, cx) {
    const key = `${place}:${address}`;
    if (!this.open.delete(key)) {
      // 다른 자리에 이미 펼쳐져 있으면 다시 요청하지 않는다.
      if (!this.openAnywhere(address)) this.request(address);
      this.open.add(key);
    }
    cx.notify();
  }

  // 자리가 사라진 것(에이전트가 없어졌거나 묶음에서 빠짐)은 버린다. rows: 지금 있는 "자리:address".
  prune(rows) {
    for (const key of this.open) if (!rows.has(key)) this.open.delete(key);
    for (const address of this.loaded.keys()) if (!this.openAnywhere(address)) this.loaded.delete(address);
  }

  // 상태가 바뀔 때마다 파일을 다시 읽는다. key가 같으면 읽는 동안 옛 요약을 계속 보인다.
  load(address, status, cx) {
    const seen = `${status?.key}|${status?.state}|${status?.at}`;
    let entry = this.loaded.get(address);
    if (entry?.seen === seen) return entry;
    const key = status?.key ?? null;
    const record = entry && entry.key === key ? entry.record : null;
    entry = { seen, key, record, unreadable: false };
    this.loaded.set(address, entry);
    const file = summaryPath(`${home()}/${STATE_REL}`, key);
    if (!file || checking()) return entry;
    cx.spawn(async (cx) => {
      let read = null;
      try {
        const text = await readTextFile(file);
        read = text ? parseRecord(text) : null;
      } catch (_e) { /* 읽지 못하면 없는 것으로 본다 */ }
      if (this.loaded.get(address) !== entry) return;
      if (read) entry.record = read;
      else entry.unreadable = true;
      cx.notify();
    });
    return entry;
  }

  render(t, place, address, indent, cx) {
    const id = `${place}-${address}`;
    const status = shared(STATUS_KEY)?.[address];
    const { record, unreadable } = this.load(address, status, cx);
    const now = Date.now();
    const view = detailView({ status, requestedAt: shared(REQUEST_KEY)?.[address], record, unreadable, now });
    const retry = (id, label, child) => h_flex().id(id).flex_none().h(20).px(4).items_center().justify_center().rounded(4)
      .text_color(t.dim).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(label).accessibility_label(label)
      .on_click(() => this.request(address))
      .child(child);
    const note = text => div().text_size(FONT.small).line_height(LINE).text_color(t.dim).child(text);
    return v_flex().id(`detail-${id}`).flex_none().pl(indent).pr(6).pb(6).gap(2)
      .when(Boolean(view.record), el => el
        .child(h_flex().items_center().justify_between().gap(6)
          .child(note(agoLabel(now - view.record.summarizedAt)))
          .when(!view.busy && !view.error, row => row.child(retry(`detail-refresh-${id}`, "다시 요약",
            svg("mods/context-board/refresh.svg").size(12)))))
        .children(summaryLines(view.record).map(([label, text]) => h_flex().gap(6).items_start()
          .child(div().w(36).flex_none().text_size(FONT.small).line_height(LINE).text_color(t.dim).child(label))
          .child(div().flex_1().min_w(0).text_size(FONT.small).line_height(LINE)
            .text_color(label === "질문" ? t.foreground : t.muted).child(text)))))
      .when(view.busy, el => el.child(note("요약하는 중…")))
      .when(Boolean(view.error), el => el.child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().tooltip(view.error ?? "").text_size(FONT.small).line_height(LINE).text_color(t.blocked).child(view.error ?? ""))
        .child(retry(`detail-retry-${id}`, "다시 시도", div().text_size(FONT.small).child("다시 시도")))));
  }
}
