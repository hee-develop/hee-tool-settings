import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, exec, settings, readTextFile, home, openOverlay, shared, setShared, props, checking, nextCommand } from "herdr";
import { renderMenu } from "./menu.js";
import { renderUsagePopup } from "./usage-popup.js";
import { collectClaudeAccounts, collectLocalStats, collectCodexRate, collectAgyUsage, AGY_SCRIPT } from "./collect.js";
import { parseRate, parseAgyUsage, filterBarAgyGroups, agyUnavailable, fmtLeft, parseMem, isHot, clampRatio, gaugeWidth, fmtPct, memLabel, memTooltip, pressureLabel, tooltipPosition, isClaudeRateLoggedIn } from "./logic.js";

// macOS memory, computed like Activity Monitor's "Memory Used":
// app memory (internal - purgeable) + wired + compressed.
const MEM_SCRIPT = "sysctl -n hw.memsize vm.pagesize vm.page_pageable_internal_count kern.memorystatus_vm_pressure_level; vm_stat";
// Orange family: light → deep as pressure rises (pressure dot and text; the "RAM" label also turns warning/critical orange).
const ORANGE = { fill: "#f97316", track: "#f9731633", normal: "#fdba74", warning: "#f97316", critical: "#c2410c" };
const GAUGE_W = 38;
// Gauges and the pressure dot sit about 1px below the digits' visual center when box-centered,
// so a 2px bottom margin lifts them by 1px (items_center centers the margin box).
const LIFT = 2;

// Claude Code usage limits, cached by ~/.claude/statusline-command.sh on each status line render.
const RATE_FILE = "/.claude/state/rate-limits.json";
// Blue family, so usage reads as a separate group from the orange RAM gauge.
const BLUE = { fill: "#60a5fa", track: "#60a5fa33", hot: "#ef4444" };
const RATE_GAUGE_W = 48;

const TOOLTIP_W = 416; // 카드 400 + 좌우 그림자 여백 8px씩
const TOOLTIP_H = 540;
// topbar 레이아웃에서 membar 좌우에 놓인 고정 블록 폭(space-history 136, keep-awake 50 + ask-selection 1).
const TOPBAR_LEFT_W = 136;
const TOPBAR_RIGHT_W = 51;
const AGY_EVERY_MS = 60000;
// Violet family: Antigravity reads as its own group, apart from blue Claude and orange RAM.
const VIOLET = { fill: "#a78bfa", track: "#a78bfa33", hot: "#ef4444" };

// props { menu: true } = 우클릭 새로고침 팝업(menu.js)
// props { usage: true } = 아이콘 클릭 AI 사용량 상세 팝업(usage-popup.js)
// 그 외 = 상단 바
export default class MemBar extends View {
  init(_props, cx) {
    const p = props();
    if (p?.menu) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      // 열려 있는 동안 1초마다 다시 그려 "갱신 N초 전"이 올라가게 한다.
      this.tick = cx.timer.every(1000, (cx) => cx.notify());
      return;
    }
    if (p?.usage) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      this.usageState = {
        claudeBusy: true,
        statsBusy: true,
        agyBusy: !p.agy,
        codexBusy: true,
        claudeAccounts: [],
        stats: null,
        agy: Array.isArray(p.agy) ? p.agy : null,
        agyAt: p.agyAt ?? null,
        agyUnavailable: false,
        codex: null,
        refreshedAt: null,
        arrowX: typeof p.arrowX === "number" ? p.arrowX : null,
      };
      if (checking()) return;
      this.tick = cx.timer.every(1000, (cx) => cx.notify());
      this.refreshUsagePopup(cx, !p.agy);
      return;
    }
    this.mem = null;
    this.rate = null;
    this.agy = null;
    this.agyAt = null;
    this.agyBusy = false;
    this.refreshNonce = null;
    this.barWidth = null;
    this.ramWidth = null;
    this.lastClick = null;
    if (checking()) return;
    this.refresh(cx);
    this.refreshAgy(cx);
    cx.timer.every(5000, (cx) => this.refresh(cx));
    cx.timer.every(AGY_EVERY_MS, (cx) => this.refreshAgy(cx));
    cx.spawn(async () => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "usage") this.openUsagePopup(null);
      }
    });
  }

  // 팝업이 닫힐 때 1초 타이머(Task)를 취소한다.
  async close(_cx) { this.tick?.cancel(); }

  refreshUsagePopup(cx, fetchAgy = true) {
    const s = this.usageState;
    if (!s) return;
    s.claudeBusy = true;
    s.statsBusy = true;
    s.codexBusy = true;
    if (fetchAgy) s.agyBusy = true;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        const res = await collectClaudeAccounts(Date.now() / 1000);
        s.claudeAccounts = res.accounts;
        s.refreshedAt = Date.now() / 1000;
      } catch (_e) {
        // 기존 값 유지
      } finally {
        s.claudeBusy = false;
        cx.notify();
      }
    });

    cx.spawn(async (cx) => {
      try {
        s.stats = await collectLocalStats();
        s.refreshedAt = Date.now() / 1000;
      } catch (_e) {
        // 기존 값 유지
      } finally {
        s.statsBusy = false;
        cx.notify();
      }
    });

    cx.spawn(async (cx) => {
      try {
        s.codex = await collectCodexRate(Date.now() / 1000);
        s.refreshedAt = Date.now() / 1000;
      } catch (_e) {
        // 기존 값 유지
      } finally {
        s.codexBusy = false;
        cx.notify();
      }
    });

    if (fetchAgy) {
      cx.spawn(async (cx) => {
        try {
          const res = await collectAgyUsage(Date.now() / 1000);
          s.agyUnavailable = res.unavailable;
          s.agy = res.groups;
          s.agyAt = res.groups ? Date.now() / 1000 : null;
          s.refreshedAt = Date.now() / 1000;
        } catch (_e) {
          // 기존 값 유지
        } finally {
          s.agyBusy = false;
          cx.notify();
        }
      });
    }
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/sh", ["-c", MEM_SCRIPT], { timeout: 4000 });
        this.mem = parseMem(r.stdout);
      } catch (_e) {
        this.mem = null;
      }
      try {
        const rate = parseRate(await readTextFile(home() + RATE_FILE), Date.now() / 1000);
        if (rate) {
          let loggedInEmails = null;
          try {
            loggedInEmails = (await collectClaudeAccounts(Date.now() / 1000)).loggedInEmails;
          } catch (_e) { /* 확인 실패 시 기존 캐시 유지 */ }
          this.rate = isClaudeRateLoggedIn(rate, loggedInEmails) ? rate : null;
        } else {
          this.rate = null;
        }
      } catch (_e) {
        this.rate = null;
      }
      cx.notify();
    });
  }

  refreshAgy(cx) {
    if (this.agyBusy) return;
    this.agyBusy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/sh", ["-c", AGY_SCRIPT], { timeout: 20000 });
        // Not installed or not signed in: hide the group at once instead of keeping the last value.
        if (agyUnavailable(r.stdout)) { this.agy = null; this.agyAt = null; }
        else {
          this.agy = parseAgyUsage(r.stdout, Date.now() / 1000);
          this.agyAt = this.agy ? Date.now() / 1000 : null;
        }
      } catch (_e) {
        // Keep the last good value on a transient failure; drop it only once it is stale (over 10 min).
        if (this.agyAt && Date.now() / 1000 - this.agyAt > 600) { this.agy = null; this.agyAt = null; }
      } finally {
        this.agyBusy = false;
      }
      cx.notify();
    });
  }

  render(cx) {
    const p = props();
    if (p?.menu) return renderMenu(this.handle);
    if (p?.usage) return renderUsagePopup(this.usageState, this.handle, (cx) => this.refreshUsagePopup(cx, true));
    // A "새로고침" click in the menu/usage popup arrives through shared state.
    const req = shared("mem-bar.refresh");
    if (req && req.nonce !== this.refreshNonce) { this.refreshNonce = req.nonce; setShared("mem-bar.refresh", null); this.refresh(cx); this.refreshAgy(cx); }
    const t = theme();
    const m = this.mem;
    const zoom = settings().zoom || 1;
    let bar = h_flex().id("mem-bar-root").size_full().px(14).gap(10).items_center().justify_end().bg(t.chrome).font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted)
      .on_size_change((size) => { this.barWidth = size.width / zoom; });
    // Left to right: AI usage cluster (Gemini · Claude [icon]), divider, RAM.
    const barAgy = filterBarAgyGroups(this.agy);
    const aiParts = [];
    if (barAgy) aiParts.push({ kind: "agy", el: this.agyGroup(barAgy, t) });
    if (this.rate) aiParts.push({ kind: "claude", el: this.rateGroup(this.rate, t) });
    let aiCluster = h_flex().gap(8).items_center();
    aiParts.forEach((part, i) => {
      if (i > 0) aiCluster = aiCluster.child(div().text_color(t.dim).child("·"));
      aiCluster = aiCluster.child(part.el);
    });
    aiCluster = aiCluster.child(this.usageButton(t));

    const groups = [aiCluster];
    if (m) groups.push(this.memGroup(m, t));
    groups.forEach((g, i) => {
      if (i > 0) bar = bar.child(div().w(1).h(14).mx(4).bg(t.border));
      bar = bar.child(g);
    });
    return bar;
  }

  openUsagePopup(clickEvent = null) {
    const zoom = settings().zoom || 1;
    const winWidth = this.barWidth ? TOPBAR_LEFT_W + this.barWidth + TOPBAR_RIGHT_W : null;
    let anchorX = null;
    let anchorBottomY = 26;
    if (clickEvent?.bounds) {
      anchorX = (clickEvent.bounds.x + clickEvent.bounds.width / 2) / zoom;
      anchorBottomY = (clickEvent.bounds.y + clickEvent.bounds.height) / zoom;
    } else if (clickEvent?.position) {
      anchorX = clickEvent.position.x / zoom;
      anchorBottomY = Math.max(26, clickEvent.position.y / zoom + 6);
    } else if (this.barWidth) {
      // 명령으로 직접 열었을 때는 바 폭·RAM 폭으로 아이콘 중심 X를 계산해 바로 아래에 띄운다.
      const barRight = TOPBAR_LEFT_W + this.barWidth;
      const ramPart = this.mem && this.ramWidth ? this.ramWidth + 29 : 0;
      anchorX = barRight - 14 - ramPart - 12;
    }
    if (anchorX != null) {
      const { at, arrowX } = tooltipPosition(anchorX, anchorBottomY, winWidth, TOOLTIP_W);
      openOverlay({
        mod: "mem-bar",
        kind: "popup",
        frame: "none",
        at,
        width: TOOLTIP_W,
        height: TOOLTIP_H,
        props: { usage: true, arrowX, agy: this.agy, agyAt: this.agyAt },
      });
      return;
    }
    // 아이콘 위치를 알 수 없을 때만 화면 중앙 다이얼로그로 폴백.
    openOverlay({
      mod: "mem-bar",
      kind: "dialog",
      frame: "none",
      width: TOOLTIP_W,
      height: TOOLTIP_H,
      props: { usage: true, arrowX: null, agy: this.agy, agyAt: this.agyAt },
    });
  }

  usageButton(t) {
    return h_flex().id("usage-btn").ml(6).w(24).h(22).items_center().justify_center().rounded(5).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label("AI 사용량 상세").tooltip("AI 사용량 상세 (Claude · AGY · Codex)")
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.lastClick = e; })
      .on_click(() => { const ev = this.lastClick; this.lastClick = null; this.openUsagePopup(ev); })
      .child(svg("mods/mem-bar/usage.svg").size(14));
  }

  // One usage window (weekly): gauge, percent, time left. pal: { fill, track, hot }.
  usageItem(w, t, pal) {
    const pct = w?.pct;
    // gap(6) between gauge, percent and time keeps both sides of the percent equal.
    const row = h_flex().gap(6).items_center();
    if (pct == null) return row.child(div().child("--"));
    const ratio = clampRatio(pct / 100);
    const hot = isHot(pct);
    const gauge = row
      .child(div().w(RATE_GAUGE_W).h(6).mb(LIFT).rounded(3).bg(pal.track)
        .child(div().h_full().w(gaugeWidth(RATE_GAUGE_W, ratio)).rounded(3).bg(hot ? pal.hot : pal.fill).transition("width", 400)))
      .child(div().text_color(hot ? pal.hot : t.muted).child(fmtPct(pct)));
    const left = fmtLeft(w.left);
    return left ? gauge.child(div().text_color(t.dim).child(left)) : gauge;
  }

  rateGroup(r, t) {
    const item = (w) => this.usageItem(w, t, BLUE);
    // Only the weekly window is shown (the 5-hour window is parsed but left off the bar).
    // Right-click on the usage group opens the refresh menu; stop_propagation because the bar block is a window_drag.
    return h_flex().id("rate-usage").gap(10).items_center()
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "mem-bar", kind: "popup", at: "pointer", width: 220, height: 60, props: { menu: true, updatedAt: this.rate?.updatedAt ?? null, account: this.rate?.account ?? null } });
      })
      .child(div().text_color(t.foreground).child("Claude"))
      .child(item(r.d7));
  }

  // Antigravity Gemini group (weekly window). Right-click refreshes like the Claude group.
  agyGroup(groups, t) {
    const item = (w) => this.usageItem(w, t, VIOLET);
    let g = h_flex().id("agy-usage").gap(10).items_center()
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "mem-bar", kind: "popup", at: "pointer", width: 220, height: 60, props: { menu: true, updatedAt: this.agyAt, account: "Antigravity" } });
      });
    groups.forEach((x, i) => {
      if (i > 0) g = g.child(div().text_color(t.dim).child("·"));
      g = g.child(div().text_color(t.foreground).child(x.label))
        .child(item(x.d7));
    });
    return g;
  }

  memGroup(m, t) {
    const ratio = clampRatio(m.used / m.total);
    const dot = ORANGE[m.pressure] ?? t.dim;
    const zoom = settings().zoom || 1;
    // "RAM" label, gauge, amount, then the pressure dot and text. Hover shows the breakdown.
    return h_flex().id("ram").gap(10).items_center().tooltip(memTooltip(m))
      .on_size_change((size) => { this.ramWidth = size.width / zoom; })
      .child(div().text_color(m.pressure === "normal" ? t.dim : dot).child("RAM"))
      .child(div().w(GAUGE_W).h(6).mb(LIFT).rounded(3).bg(ORANGE.track)
        .child(div().h_full().w(gaugeWidth(GAUGE_W, ratio)).rounded(3).bg(ORANGE.fill).transition("width", 400)))
      .child(div().child(memLabel(m)))
      .child(h_flex().gap(6).items_center()
        .child(div().size(6).mb(LIFT).rounded(3).bg(dot))
        .child(div().text_color(m.pressure === "normal" ? t.muted : dot).child(pressureLabel(m.pressure))));
  }
}
