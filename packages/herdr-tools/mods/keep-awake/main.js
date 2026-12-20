import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, exec, settings, home, openOverlay, shared, setShared, props, checking, notify } from "herdr";
import { renderMenu } from "./menu.js";
import {
  STATE_REL,
  STATUS_SCRIPT,
  START_SCRIPT,
  STOP_SCRIPT,
  SET_LID_FLAG_SCRIPT,
  ENABLE_LID_SCRIPT,
  DISABLE_LID_SCRIPT,
  buildRootEnableCommand,
  caffeinateArgs,
  parseStatus,
  statusLabel,
  restartSeconds,
  menuHeight,
  MENU,
  DISPLAY_SLEEP_NOW,
} from "./logic.js";

const PREF_DISPLAY = "keep-awake.allowDisplaySleep";
const PREF_LID = "keep-awake.preventLidSleep";
const REQUEST = "keep-awake.request";
// 켜진 컵의 커피색: 밝은 테마와 어두운 테마 양쪽에서 읽히는 중간 밝기의 갈색.
const COFFEE = "#a47148";
const SHORT_TIMEOUT = 4000;
// macOS 관리자 인증 창(Touch ID / 암호) 입력을 기다릴 여유 시간.
const AUTH_TIMEOUT = 60000;

// props { menu: true }로 열린 인스턴스는 우클릭 팝업이고(menu.js), 그 외는 바 오른쪽 끝의 토글 버튼이다.
export default class KeepAwake extends View {
  init(_props, cx) {
    if (props()?.menu) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      // 열려 있는 동안 1초마다 다시 그려 머리말의 남은 시간이 줄어들게 한다.
      this.tick = cx.timer.every(1000, (cx) => cx.notify());
      return;
    }
    this.state = null;
    this.busy = false;
    this.reqNonce = null;
    // herdr-app check는 init을 실제로 실행하므로 외부 프로세스를 띄우지 않는다.
    if (checking()) return;
    this.refresh(cx);
    // 두 창(별개 Herdr 프로세스)이 상태 파일로 동기화되도록 5초마다 다시 읽는다.
    cx.timer.every(5000, (cx) => this.refresh(cx));
  }

  // 팝업이 닫힐 때 1초 타이머(Task)를 취소한다.
  async close(_cx) { this.tick?.cancel(); }

  get stateFile() { return home() + STATE_REL; }

  async execScript(script, extra = [], timeout = SHORT_TIMEOUT) {
    try {
      const r = await exec("/bin/sh", ["-c", script, "keep-awake", this.stateFile, ...extra], { timeout });
      return r.code === 0;
    } catch (_e) {
      return false;
    }
  }

  warn(body) {
    notify({ title: "잠자기 방지", body, level: "warning" });
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/sh", ["-c", STATUS_SCRIPT, "keep-awake", this.stateFile], { timeout: SHORT_TIMEOUT });
        this.state = parseStatus(r.stdout, Date.now() / 1000);
      } catch (_e) {
        this.state = null;
      }
      cx.notify();
    });
  }

  runTask(cx, fn) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try { await fn(); } finally {
        this.busy = false;
        this.refresh(cx);
      }
    });
  }

  start(seconds, allowDisplaySleep, preventLidSleep, cx) {
    const hadSleepDisabled = !!this.state?.sleepDisabled;
    this.runTask(cx, async () => {
      const args = [String(seconds), allowDisplaySleep ? "1" : "0", preventLidSleep ? "1" : "0", ...caffeinateArgs({ seconds, allowDisplaySleep })];
      await this.execScript(START_SCRIPT, args);
      if (preventLidSleep) {
        const ok = await this.execScript(ENABLE_LID_SCRIPT, [buildRootEnableCommand(this.stateFile)], AUTH_TIMEOUT);
        if (!ok) {
          await this.execScript(SET_LID_FLAG_SCRIPT, ["0"]);
          this.warn("화면 닫힘 잠자기 방지를 켜지 못했습니다 (일반 잠자기 방지만 유지)");
        }
      } else if (hadSleepDisabled) {
        const ok = await this.execScript(DISABLE_LID_SCRIPT, [], AUTH_TIMEOUT);
        if (!ok) this.warn("화면 닫힘 잠자기 방지를 끄지 못했습니다 (관리자 권한 필요)");
      }
    });
  }

  stop(cx) {
    const timeout = this.state?.sleepDisabled ? AUTH_TIMEOUT : SHORT_TIMEOUT;
    this.runTask(cx, async () => {
      const ok = await this.execScript(STOP_SCRIPT, [], timeout);
      if (!ok) this.warn("화면 닫힘 잠자기 방지를 끄지 못했습니다 (관리자 권한 필요)");
    });
  }

  toggleLid(prevent, cx) {
    const s = this.state;
    if (!s) {
      setShared(PREF_LID, prevent);
      return;
    }
    if (prevent) {
      this.runTask(cx, async () => {
        await this.execScript(SET_LID_FLAG_SCRIPT, ["1"]);
        const ok = await this.execScript(ENABLE_LID_SCRIPT, [buildRootEnableCommand(this.stateFile)], AUTH_TIMEOUT);
        if (ok) {
          setShared(PREF_LID, true);
        } else {
          await this.execScript(SET_LID_FLAG_SCRIPT, ["0"]);
          this.warn("화면 닫힘 잠자기 방지를 켜지 못했습니다 (관리자 권한 필요)");
        }
      });
      return;
    }
    setShared(PREF_LID, false);
    this.runTask(cx, async () => {
      let ok;
      if (s.pid != null) {
        await this.execScript(SET_LID_FLAG_SCRIPT, ["0"]);
        ok = await this.execScript(DISABLE_LID_SCRIPT, [], AUTH_TIMEOUT);
      } else {
        ok = await this.execScript(STOP_SCRIPT, [], AUTH_TIMEOUT);
      }
      if (!ok) this.warn("화면 닫힘 잠자기 방지를 끄지 못했습니다 (관리자 권한 필요)");
    });
  }

  openMenu(prefDisplay, prefLid) {
    const s = this.state;
    const preventLidSleep = s ? !!s.sleepDisabled : prefLid;
    openOverlay({
      mod: "keep-awake",
      kind: "popup",
      at: "pointer",
      width: MENU.width,
      height: menuHeight(!!s),
      props: {
        menu: true,
        active: !!s,
        pid: s?.pid ?? null,
        until: s?.until ?? null,
        sleepDisabled: !!s?.sleepDisabled,
        allowDisplaySleep: prefDisplay,
        preventLidSleep,
      },
    });
  }

  // 메뉴 팝업(props { menu: true }인 이 mod)의 선택은 shared 요청으로 들어온다.
  handleRequest(req, prefDisplay, prefLid, cx) {
    if (req.action === "start") this.start(req.seconds, prefDisplay, this.state?.sleepDisabled ? true : prefLid, cx);
    else if (req.action === "stop") this.stop(cx);
    else if (req.action === "display") {
      setShared(PREF_DISPLAY, !!req.allow);
      if (this.state?.pid != null) this.start(restartSeconds(this.state), !!req.allow, !!this.state.sleepDisabled, cx);
    } else if (req.action === "lid") {
      this.toggleLid(!!req.prevent, cx);
    } else if (req.action === "displayOff") {
      // 팝업이 닫힌 뒤 바 인스턴스에서 실행한다. 실패해도 바 상태와는 무관하므로 무시한다.
      cx.spawn(async () => { try { await exec(...DISPLAY_SLEEP_NOW, { timeout: SHORT_TIMEOUT }); } catch (_e) { /* 무시 */ } });
    }
  }

  render(cx) {
    if (props()?.menu) return renderMenu(this.handle);
    const prefDisplay = shared(PREF_DISPLAY) === true;
    const prefLid = shared(PREF_LID) === true;
    const req = shared(REQUEST);
    if (req && req.nonce !== this.reqNonce) { this.reqNonce = req.nonce; setShared(REQUEST, null); this.handleRequest(req, prefDisplay, prefLid, cx); }
    const t = theme();
    const s = this.state;
    const label = statusLabel(s);
    return h_flex().size_full().pr(14).gap(0).items_center().justify_end().bg(t.chrome).font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted)
      .child(div().w(1).h(14).mr(8).bg(t.border))
      .child(h_flex().id("keep-awake-button").relative().h(18).px(6).items_center().rounded(4).cursor_pointer().hover((e) => e.bg(t.hover))
        .tooltip(label).accessibility_label(label)
        // 바 블록이 window_drag 영역이라 눌러도 창 드래그가 시작되지 않게 한다.
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { if (this.state) this.stop(cx); else this.start(0, prefDisplay, prefLid, cx); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(prefDisplay, prefLid); })
        .child(svg(s ? "mods/keep-awake/cup-on.svg" : "mods/keep-awake/cup.svg").size(14).text_color(s ? COFFEE : t.dim))
        .when(!!s?.sleepDisabled, (e) => e.child(div().absolute().top(1).right(2).size(5).rounded_full().bg(t.working ?? t.accent))));
  }
}
