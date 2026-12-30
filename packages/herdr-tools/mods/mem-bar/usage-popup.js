// 상단 mem-bar 아이콘 클릭 시 열리는 AI 사용량 상세 팝업(Claude 3계정 · Antigravity · Codex).
// 5시간·주간 한도 게이지 + 오늘·최근 7일 활동/토큰 통계를 한 화면에 세로로 표시한다.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, closeOverlay, props, setShared, settings } from "herdr";
import { clampRatio, gaugeWidth, isHot, fmtPct, fmtLeft, fmtAge, fmtTokens, fmtCount } from "./logic.js";

const BLUE = { fill: "#60a5fa", track: "#60a5fa33", hot: "#ef4444" };
const VIOLET = { fill: "#a78bfa", track: "#a78bfa33", hot: "#ef4444" };
const EMERALD = { fill: "#34d399", track: "#34d39933", hot: "#ef4444" };
const BAR_W = 54;

function dismiss() {
  closeOverlay(props()?.overlay);
}

function windowRow(tag, w, t, pal) {
  const row = h_flex().gap(6).items_center();
  const label = div().w(24).text_size(10.5).text_color(t.dim).child(tag);
  if (!w || w.pct == null) {
    return row.child(label).child(div().text_size(11).text_color(t.dim).child("--"));
  }
  const ratio = clampRatio(w.pct / 100);
  const hot = isHot(w.pct);
  const left = fmtLeft(w.left);
  return row
    .child(label)
    .child(div().w(BAR_W).h(5).rounded(2.5).bg(pal.track)
      .child(div().h_full().w(gaugeWidth(BAR_W, ratio)).rounded(2.5).bg(hot ? pal.hot : pal.fill)))
    .child(div().w(30).text_size(11).text_color(hot ? pal.hot : t.foreground).child(fmtPct(w.pct)))
    .when(left !== "", (el) => el.child(div().text_size(10.5).text_color(t.dim).child(left)));
}

function dualWindows(h5, d7, t, pal) {
  return h_flex().gap(12).items_center()
    .child(div().flex_1().child(windowRow("5h", h5, t, pal)))
    .child(div().flex_1().child(windowRow("7d", d7, t, pal)));
}

function statsFooter(todayText, d7Text, t) {
  return h_flex().mt(4).pt(5).border_t(1).border_color(t.border).gap(10).items_center().text_size(10.5)
    .child(h_flex().gap(4).items_center()
      .child(div().text_color(t.dim).child("오늘"))
      .child(div().text_color(t.muted).child(todayText)))
    .child(div().text_color(t.border).child("·"))
    .child(h_flex().gap(4).items_center()
      .child(div().text_color(t.dim).child("7일"))
      .child(div().text_color(t.muted).child(d7Text)));
}

function sectionHeader(title, accent, rightText, t) {
  return h_flex().mb(6).items_center().gap(6)
    .child(div().size(7).rounded(3.5).bg(accent))
    .child(div().font_semibold().text_size(12).text_color(t.foreground).child(title))
    .child(div().flex_1())
    .when(Boolean(rightText), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(rightText)));
}

function card(t) {
  return v_flex().p(10).rounded(8).bg(t.surface).border(1).border_color(t.border);
}

function fmtClaudeStats(s) {
  if (!s) return "--";
  return `${fmtCount(s.sessions)}세션 · ${fmtTokens(s.tokens)}`;
}

function fmtAgyStats(s) {
  if (!s) return "--";
  return `${fmtCount(s.sessions)}대화 · ${fmtTokens(s.tokens)}`;
}

function fmtCodexStats(s) {
  if (!s) return "--";
  return `${fmtCount(s.sessions)}스레드 · ${fmtTokens(s.tokens)}`;
}

export function renderUsagePopup(state, handle, onRefresh) {
  const t = theme();
  const nowSec = Date.now() / 1000;
  const onKey = (e, cx) => {
    if (e.key === "escape") { dismiss(); cx.stop_propagation(); }
    else if (e.key === "r" || e.key === "enter") { onRefresh(cx); cx.stop_propagation(); }
  };

  const age = state.refreshedAt ? fmtAge(nowSec - state.refreshedAt) : "";

  // 1. Claude 섹션 (로그인된 계정이 하나도 없으면 섹션 자체를 숨긴다)
  let claudeCard = null;
  if (state.claudeBusy && !state.claudeAccounts.length) {
    claudeCard = card(t)
      .child(sectionHeader("Claude Code", BLUE.fill, "", t))
      .child(div().text_size(11).text_color(t.dim).child("불러오는 중..."));
  } else if (state.claudeAccounts.length > 0) {
    claudeCard = card(t)
      .child(sectionHeader("Claude Code", BLUE.fill, `${state.claudeAccounts.length}개 계정`, t));
    const list = v_flex().gap(6);
    for (const acc of state.claudeAccounts) {
      const accAge = acc.updatedAt ? fmtAge(nowSec - acc.updatedAt) : "";
      list.child(
        v_flex().gap(2)
          .child(h_flex().items_center().gap(6)
            .child(div().text_size(11).font_medium().text_color(t.foreground).tooltip(acc.account ?? acc.key).child(acc.label))
            .when(accAge !== "", (el) => el.child(div().text_size(10).text_color(t.dim).child(accAge))))
          .child(dualWindows(acc.h5, acc.d7, t, BLUE))
      );
    }
    claudeCard.child(list);
    if (state.stats?.claude) {
      claudeCard.child(statsFooter(fmtClaudeStats(state.stats.claude.today), fmtClaudeStats(state.stats.claude.d7), t));
    }
  }

  // 2. Antigravity 섹션
  const agyAge = state.agyAt ? fmtAge(nowSec - state.agyAt) : "";
  const agyCard = card(t)
    .child(sectionHeader("Antigravity (agy)", VIOLET.fill, agyAge, t));
  if (state.agyBusy && !state.agy?.length) {
    agyCard.child(div().text_size(11).text_color(t.dim).child("불러오는 중..."));
  } else if (!state.agy?.length) {
    agyCard.child(div().text_size(11).text_color(t.dim).child(state.agyUnavailable ? "미설치 또는 로그아웃 상태" : "한도 정보 없음"));
  } else {
    const list = v_flex().gap(6);
    for (const g of state.agy) {
      list.child(
        v_flex().gap(2)
          .child(div().text_size(11).font_medium().text_color(t.foreground).child(g.label))
          .child(dualWindows(g.h5, g.d7, t, VIOLET))
      );
    }
    agyCard.child(list);
  }
  if (state.stats?.agy) {
    agyCard.child(statsFooter(fmtAgyStats(state.stats.agy.today), fmtAgyStats(state.stats.agy.d7), t));
  }

  // 3. Codex 섹션
  const codexPlan = state.codex?.planType ? state.codex.planType : "";
  const codexCard = card(t)
    .child(sectionHeader("Codex", EMERALD.fill, codexPlan, t));
  if (state.codexBusy && !state.codex) {
    codexCard.child(div().text_size(11).text_color(t.dim).child("불러오는 중..."));
  } else if (!state.codex) {
    codexCard.child(div().text_size(11).text_color(t.dim).child("한도 정보 없음"));
  } else {
    codexCard.child(dualWindows(state.codex.h5, state.codex.d7, t, EMERALD));
  }
  if (state.stats?.codex) {
    codexCard.child(statsFooter(fmtCodexStats(state.stats.codex.today), fmtCodexStats(state.stats.codex.d7), t));
  }

  const busy = state.claudeBusy || state.statsBusy || state.agyBusy || state.codexBusy;
  const arrowX = typeof state.arrowX === "number" ? state.arrowX : null;

  const body = v_flex().id("usage-popup").track_focus(handle).on_key_down(onKey)
    .w_full().p(10).gap(8).rounded(10).bg(t.popover).border(1).border_color(t.border).shadow_lg()
    .font_family(settings().font_family ?? "JetBrains Mono")
    .child(
      h_flex().items_center().px(2).gap(8)
        .child(div().font_semibold().text_size(12.5).text_color(t.foreground).child("AI 사용량"))
        .when(age !== "", (el) => el.child(div().text_size(10.5).text_color(t.dim).child(age)))
        .child(div().flex_1())
        .child(
          div().id("usage-refresh").px(8).py(3).rounded(6).cursor_pointer()
            .text_size(11).text_color(busy ? t.dim : t.foreground)
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => {
              setShared("mem-bar.refresh", { nonce: Date.now() + Math.random() });
              onRefresh(cx);
            })
            .child(busy ? "갱신 중..." : "새로고침")
        )
    )
    .child(
      v_flex().id("usage-scroll").gap(8)
        .when(claudeCard != null, (el) => el.child(claudeCard))
        .child(agyCard)
        .child(codexCard)
    );

  // frame: "none" 툴팁 오버레이: 상단 꼬리(caret)가 아이콘을 직접 가리키고, 그림자가 잘리지 않도록 바깥 여백을 둔다.
  return div().id("usage-tooltip-wrap").relative().size_full().pt(arrowX != null ? 7 : 0).px(8).pb(12)
    .child(body)
    .when(arrowX != null, (el) =>
      el
        .child(svg("mods/mem-bar/caret.svg").w(16).h(8).absolute().top(0).left(arrowX - 8).text_color(t.border))
        .child(svg("mods/mem-bar/caret.svg").w(14).h(7).absolute().top(1.5).left(arrowX - 7).text_color(t.popover))
    );
}
