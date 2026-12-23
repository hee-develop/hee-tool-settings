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
  buildRootEnableCommand,
  buildRegisterCommand,
  buildUnregisterCommand,
  UNREGISTER_SCRIPT,
  ADMIN_OSASCRIPT,
  EXIT_LOW_BATTERY,
  LID_BATTERY_MIN,
  parseRegistered,
  parseLockOnLid,
  parseDuration,
  SET_DURATION_SCRIPT,
  SET_LOCK_ON_LID_SCRIPT,
  ENSURE_LOCK_WATCH_SCRIPT,
  caffeinateArgs,
  parseStatus,
  statusLabel,
  menuStatus,
  restartSeconds,
  menuHeight,
  MENU,
  DISPLAY_SLEEP_NOW,
} from "./logic.js";

const PREF_DISPLAY = "keep-awake.allowDisplaySleep";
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
      return;
    }
    this.state = null;
    this.registered = false;
    this.lockOnLid = false;
    this.duration = 0;
    this.busy = false;
    this.reqNonce = null;
    // herdr-app check는 init을 실제로 실행하므로 외부 프로세스를 띄우지 않는다.
    if (checking()) return;
    this.refresh(cx);
    // 두 창(별개 Herdr 프로세스)이 상태 파일로 동기화되도록 5초마다 다시 읽는다.
    cx.timer.every(5000, (cx) => this.refresh(cx));
  }

  get stateFile() { return home() + STATE_REL; }

  // 실행 결과. 시작하지 못했거나 시간이 넘으면 code -1.
  async runScript(script, extra = [], timeout = SHORT_TIMEOUT) {
    try {
      return await exec("/bin/sh", ["-c", script, "keep-awake", this.stateFile, ...extra], { timeout });
    } catch (_e) {
      return { code: -1, stdout: "", stderr: "" };
    }
  }

  async execScript(script, extra = [], timeout = SHORT_TIMEOUT) {
    return (await this.runScript(script, extra, timeout)).code === 0;
  }

  // 화면 닫힘 방지를 켠다. 배터리 부족이면 감시 프로세스가 충전을 기다리므로 플래그를 두고, 실패하면 플래그를 되돌린다. 둘 다 사유를 알린다.
  async enableLid() {
    const { code } = await this.runScript(ENABLE_LID_SCRIPT, [buildRootEnableCommand(this.stateFile)], AUTH_TIMEOUT);
    if (code === 0) return;
    if (code === EXIT_LOW_BATTERY) {
      this.warn(`배터리가 ${LID_BATTERY_MIN}% 이하라 지금은 화면을 닫으면 잠듭니다. 충전하면 화면 닫힘 방지가 자동으로 켜집니다`);
      return;
    }
    await this.execScript(SET_LID_FLAG_SCRIPT, ["0"]);
    this.warn("화면 닫힘 방지를 켜지 못했습니다 (일반 잠자기 방지만 유지)");
  }

  // "암호 없이 쓰기" 등록·해제 결과 알림. 인증 창을 취소하면(-128) 아무것도 바뀌지 않으므로 조용히 끝낸다.
  report(result, done, failed) {
    if (result.code === 0) notify({ title: "잠자기 방지", body: done });
    else if (!String(result.stderr).includes("(-128)")) this.warn(failed);
  }

  register(cx) {
    this.runTask(cx, async () => {
      let result;
      try {
        const uid = (await exec("/usr/bin/id", ["-u"], { timeout: SHORT_TIMEOUT })).stdout.trim();
        const [osascript, args] = ADMIN_OSASCRIPT;
        result = await exec(osascript, [...args, buildRegisterCommand(uid)], { timeout: AUTH_TIMEOUT });
      } catch (_e) {
        result = { code: -1, stderr: "" };
      }
      this.report(result, "암호를 등록했습니다. 이제 암호 창 없이 켜고 끕니다", "암호를 등록하지 못했습니다");
    });
  }

  unregister(cx) {
    this.runTask(cx, async () => {
      const result = await this.runScript(UNREGISTER_SCRIPT, [buildUnregisterCommand(), buildRootEnableCommand(this.stateFile)], AUTH_TIMEOUT);
      this.report(result, "암호 등록을 해제했습니다", "암호 등록을 해제하지 못했습니다");
    });
  }

  warn(body) {
    notify({ title: "잠자기 방지", body, level: "warning" });
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/sh", ["-c", STATUS_SCRIPT, "keep-awake", this.stateFile], { timeout: SHORT_TIMEOUT });
        this.state = parseStatus(r.stdout, Date.now() / 1000);
        this.registered = parseRegistered(r.stdout);
        this.lockOnLid = parseLockOnLid(r.stdout);
        this.duration = parseDuration(r.stdout);
        // Herdr를 다시 시작했거나 감시 프로세스가 죽었으면 다시 띄운다.
        if (this.lockOnLid) await this.execScript(ENSURE_LOCK_WATCH_SCRIPT);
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

  // keepLid를 주지 않으면 화면 닫힘 방지를 함께 켠다. 주면(디스플레이 옵션 변경) 그 상태를 이어 가고 인증 창을 띄우지 않는다.
  start(seconds, allowDisplaySleep, cx, keepLid) {
    const lid = keepLid ?? true;
    this.runTask(cx, async () => {
      const args = [String(seconds), allowDisplaySleep ? "1" : "0", lid ? "1" : "0", ...caffeinateArgs({ seconds, allowDisplaySleep })];
      // 디스플레이 옵션 변경은 남은 시간으로 다시 시작하는 것이라 고른 시간으로 기억하지 않는다.
      if (keepLid === undefined) await this.execScript(SET_DURATION_SCRIPT, [String(seconds)]);
      await this.execScript(START_SCRIPT, args);
      if (keepLid === undefined) await this.enableLid();
    });
  }

  stop(cx) {
    const timeout = this.state?.sleepDisabled ? AUTH_TIMEOUT : SHORT_TIMEOUT;
    this.runTask(cx, async () => {
      const ok = await this.execScript(STOP_SCRIPT, [], timeout);
      if (!ok) this.warn("화면 닫힘 잠자기 방지를 끄지 못했습니다 (관리자 권한 필요)");
    });
  }

  // 켜고 끈 뒤 runTask의 refresh가 감시 프로세스를 띄운다.
  setLockOnLid(on, cx) {
    this.runTask(cx, async () => {
      const ok = await this.execScript(SET_LOCK_ON_LID_SCRIPT, [on ? "1" : "0"]);
      if (!ok) this.warn(on ? "이 macOS에서는 화면을 잠글 수 없어 켜지 못했습니다" : "화면 닫으면 잠금을 끄지 못했습니다");
    });
  }

  openMenu(prefDisplay) {
    const active = !!this.state;
    openOverlay({
      mod: "keep-awake",
      kind: "popup",
      at: "pointer",
      width: MENU.width,
      height: menuHeight(active),
      props: { menu: true, active, status: menuStatus(this.state), allowDisplaySleep: prefDisplay, duration: this.duration, lockOnLid: this.lockOnLid, registered: this.registered },
    });
  }

  // 메뉴 팝업(props { menu: true }인 이 mod)의 선택은 shared 요청으로 들어온다.
  handleRequest(req, prefDisplay, cx) {
    if (req.action === "start") this.start(req.seconds, prefDisplay, cx);
    else if (req.action === "stop") this.stop(cx);
    else if (req.action === "display") {
      setShared(PREF_DISPLAY, !!req.allow);
      if (this.state?.pid != null) this.start(restartSeconds(this.state), !!req.allow, cx, this.state.sleepDisabled || this.state.lidPaused);
    } else if (req.action === "lockOnLid") {
      this.setLockOnLid(!!req.on, cx);
    } else if (req.action === "register") {
      this.register(cx);
    } else if (req.action === "unregister") {
      this.unregister(cx);
    } else if (req.action === "displayOff") {
      // 팝업이 닫힌 뒤 바 인스턴스에서 실행한다. 실패해도 바 상태와는 무관하므로 무시한다.
      cx.spawn(async () => { try { await exec(...DISPLAY_SLEEP_NOW, { timeout: SHORT_TIMEOUT }); } catch (_e) { /* 무시 */ } });
    }
  }

  render(cx) {
    if (props()?.menu) return renderMenu(this.handle);
    const prefDisplay = shared(PREF_DISPLAY) === true;
    const req = shared(REQUEST);
    if (req && req.nonce !== this.reqNonce) { this.reqNonce = req.nonce; setShared(REQUEST, null); this.handleRequest(req, prefDisplay, cx); }
    const t = theme();
    const s = this.state;
    const label = statusLabel(s);
    return h_flex().size_full().pr(14).gap(0).items_center().justify_end().bg(t.chrome).font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted)
      .child(div().w(1).h(14).mr(8).bg(t.border))
      .child(h_flex().id("keep-awake-button").h(18).px(6).items_center().rounded(4).cursor_pointer().hover((e) => e.bg(t.hover))
        .tooltip(label).accessibility_label(label)
        // 바 블록이 window_drag 영역이라 눌러도 창 드래그가 시작되지 않게 한다.
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { if (this.state) this.stop(cx); else this.start(this.duration, prefDisplay, cx); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openMenu(prefDisplay); })
        .child(svg(s ? "mods/keep-awake/cup-on.svg" : "mods/keep-awake/cup.svg").size(14).text_color(s ? COFFEE : t.dim)));
  }
}
