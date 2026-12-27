// 맥락 보드: 에이전트의 턴이 끝날 때마다 세션을 LLM으로 요약해 파일로 저장하고(worker), 보드 화면(board)에서
// "내 차례"(blocked·done) 세션, "진행 중"(working) 세션, 그 밖에 열려 있는(대기 중인) 세션을 요약과 함께 보여 준다. 한 mod가 props로 역할을 나눈다:
//   props { worker: true }  레이아웃의 0px 블록에서 살아 있으며 화면에는 아무것도 그리지 않는다.
//   props { panel: true }   우측 패널의 Context 탭. 보드 화면을 재사용하되 키보드를 가져가지 않고, 보일 때만 갱신한다.
//   props { rowMenu }        세션 행 우클릭 메뉴(menu.js).
//   그 외                    팝업(mod.json의 overlay)으로 열리는 보드.
// 두 역할은 shared 키(logic.js의 PAUSED_KEY, TICK_KEY, REQUEST_KEY)로만 대화한다.
// 주의: 메서드 이름 close는 herdr의 정리 훅이라 보드 닫기에 쓰지 않는다(dismiss).

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, closeOverlay, exec, focused, home, layout, openOverlay, panes, props, readTextFile, run, setShared, shared, spaces, terminals, theme, window } from "herdr";
import {
  STATE_REL, KEEP_DAYS, PAUSED_KEY, TICK_KEY, REQUEST_KEY, RUNNING_SCRIPT, LIST_SCRIPT, PRUNE_SCRIPT, WRITE_SCRIPT, SUMMARIZE_SCRIPT,
  SUMMARY_SCHEMA, SYSTEM_PROMPT, USER_PROMPT, TURN_SCRIPTS,
  parseRunning, mapRunning, invertRunning, parseTurns, buildDigest, parseSummary, parseSummaries, detectTurnEnds, planRun, summaryFile, makeRecord,
  waitingRows, workingRows, openGroups, pickSpace, fmtAge, folderLabel, isBlockShown,
  ROW_MENU, rowMenuHeight, sessionId,
} from "./logic.js";
import { renderRowMenu } from "./menu.js";
import { toolIcon } from "./tool-icon.js";

const SH = "/bin/sh";
const ARG0 = "context-board";
// 우측 패널 탭의 레이아웃 블록 id(같은 mod가 worker 블록에도 쓰이므로 mod 이름이 아니라 id로 찾는다).
const PANEL_BLOCK = "context";
// 보드가 열려 있거나 패널이 보이는 동안 실행 중 매핑을 다시 읽는 주기. 다시 읽고 나면 notify로 다시 그리므로 진행 시간 표시도 이 주기로 갱신된다.
const RUNNING_EVERY_MS = 15000;
// 글씨·치수. 한곳에서 바꾼다(text_size는 px, 높이·폭은 px).
const FS = {
  popupTitle: 14, section: 13, group: 13, rowTitle: 16, meta: 13, summary: 13, summaryLabel: 12.5, button: 12.5, toggle: 13, empty: 13.5,
  panelTitle: 11.5, // 다른 패널 탭(ai-sessions)의 머리줄과 맞춘다.
  summaryLH: "19px", emptyLH: "20px",
  icon: 16, indent: 24, labelW: 38, buttonH: 22, toggleH: 24,
  rowMx: 2, // 행(선택·hover 배경)의 좌우 바깥 여백. 글자 위치가 칸 제목과 맞도록 행의 안쪽 여백(px)에서 같은 만큼 뺀다.
};

const stateDir = () => `${home()}/${STATE_REL}`;

export default class ContextBoard extends View {
  init(_props, cx) {
    if (props()?.rowMenu) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    this.panel = Boolean(props()?.panel) && !props()?.worker;
    if (props()?.worker) this.initWorker(cx);
    else if (this.panel) this.initPanel(cx);
    else this.initBoard(cx);
  }

  render(cx) {
    if (props()?.rowMenu) return renderRowMenu(this.handle);
    if (props()?.worker) return this.renderWorker(cx);
    return this.renderBoard(cx);
  }

  // -------------------------------------------------------------------------
  // worker

  initWorker(cx) {
    // 시작 시점의 상태는 스냅샷만 찍고 요약하지 않는다.
    this.prev = detectTurnEnds(new Map(), agents()).next;
    this.queue = []; // { address, force }
    this.busy = false;
    this.waiting = new Set(); // 요약 간격 때문에 다시 큐에 넣기를 예약해 둔 address
    this.lastRequestAt = shared(REQUEST_KEY)?.at ?? null;
    // herdr-app check는 init을 실제로 실행하므로 외부 프로세스·타이머를 시작하지 않는다.
    if (checking()) return;
    this.prune(cx);
    cx.timer.every(1000, (cx) => this.check(cx));
  }

  renderWorker(cx) {
    this.check(cx);
    return div();
  }

  prune(cx) {
    cx.spawn(async () => {
      try {
        await exec(SH, ["-c", PRUNE_SCRIPT, ARG0, stateDir(), String(KEEP_DAYS)], { timeout: 10000 });
      } catch (e) {
        console.log(`context-board: prune ${e}`);
      }
    });
  }

  // 타이머와 render 양쪽에서 부른다. 같은 전이는 this.prev 스냅샷 덕분에 한 번만 처리한다.
  check(cx) {
    if (checking()) return;
    const { next, ended } = detectTurnEnds(this.prev, agents());
    this.prev = next;
    if (shared(PAUSED_KEY) !== true) {
      for (const address of ended) this.enqueue(address, false, cx);
    }
    // 보드의 요약 버튼: 마지막으로 처리한 요청과 다를 때만.
    const req = shared(REQUEST_KEY);
    if (req && typeof req === "object" && typeof req.address === "string" && req.at !== this.lastRequestAt) {
      this.lastRequestAt = req.at;
      this.enqueue(req.address, true, cx);
    }
  }

  // 같은 address가 이미 큐에 있으면 합친다(force는 OR).
  enqueue(address, force, cx) {
    const dup = this.queue.find((q) => q.address === address);
    if (dup) dup.force = dup.force || force;
    else this.queue.push({ address, force });
    this.pump(cx);
  }

  // 동시 실행 1개. 한 항목이 실패해도 큐는 멈추지 않는다.
  pump(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        while (this.queue.length > 0) {
          const item = this.queue.shift();
          try {
            await this.process(item, cx);
          } catch (e) {
            console.log(`context-board: ${e}`);
          }
        }
      } finally {
        this.busy = false;
      }
    });
  }

  async process(item, cx) {
    const h = home();
    // 이 address의 터미널에서 어떤 세션이 돌고 있는지.
    const running = await exec(SH, ["-c", RUNNING_SCRIPT, ARG0, h], { timeout: 8000 });
    const parsed = parseRunning(running.stdout);
    const key = invertRunning(mapRunning(terminals(), parsed.procs, parsed.ppid)).get(item.address);
    if (!key) return;
    const i = key.indexOf(":");
    const tool = key.slice(0, i);
    const id = key.slice(i + 1);
    const script = TURN_SCRIPTS[tool];
    const file = summaryFile(stateDir(), tool, id);
    if (!script || !file) return;

    const out = await exec(SH, ["-c", script, ARG0, h, id], { timeout: 30000 });
    const turns = parseTurns(out.stdout);
    if (!turns || turns.turns.length === 0) return;

    let last = null;
    try {
      const text = await readTextFile(file);
      last = text ? parseSummaries(text)[0] ?? null : null;
    } catch (_e) { /* 읽을 수 없으면 요약이 없는 것으로 본다 */ }
    const plan = planRun({ now: Date.now(), mtime: turns.mtime, last, force: item.force });
    if (plan.action === "skip") return;
    if (plan.action === "wait") {
      // address당 대기 예약은 하나. 그 시간이 지나면 같은 address를 한 번만 다시 넣는다.
      if (!this.waiting.has(item.address)) {
        this.waiting.add(item.address);
        cx.spawn(async (cx) => {
          await cx.sleep(plan.ms);
          this.waiting.delete(item.address);
          if (shared(PAUSED_KEY) !== true) this.enqueue(item.address, false, cx);
        });
      }
      return;
    }

    const digest = buildDigest(turns.turns);
    if (!digest) return;
    const r = await exec(SH, ["-c", SUMMARIZE_SCRIPT, ARG0, digest, SYSTEM_PROMPT, SUMMARY_SCHEMA, USER_PROMPT], { timeout: 120000 });
    const summary = parseSummary(r.stdout);
    if (!summary) return;
    const record = makeRecord({ tool, id, title: turns.title, cwd: turns.cwd, summary, sourceMtime: turns.mtime, now: Date.now() });
    await exec(SH, ["-c", WRITE_SCRIPT, ARG0, file, JSON.stringify(record)], { timeout: 10000 });
    setShared(TICK_KEY, Date.now());
  }

  // -------------------------------------------------------------------------
  // board

  initBoard(cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.records = [];
    this.procs = [];
    this.ppid = new Map();
    this.loaded = false;
    this.runningLoaded = false;
    this.lastTick = shared(TICK_KEY) ?? null;
    if (checking()) return;
    this.loadList(cx);
    this.loadRunning(cx);
    // 열려 있는 동안 실행 중 매핑이 낡지 않게 다시 읽는다.
    cx.timer.every(RUNNING_EVERY_MS, (cx) => this.loadRunning(cx));
  }

  // 패널 탭: 숨겨져도 copy와 타이머가 살아 있으므로 보이는 동안만 읽는다. focus는 가져가지 않는다.
  initPanel(cx) {
    this.records = [];
    this.procs = [];
    this.ppid = new Map();
    this.loaded = false;
    this.runningLoaded = false;
    this.shown = false;
    this.lastTick = shared(TICK_KEY) ?? null;
    if (checking()) return;
    cx.timer.every(RUNNING_EVERY_MS, (cx) => { if (this.visibleNow()) this.loadRunning(cx); });
  }

  // 창이 보이고, 레이아웃에서 Context 블록이 보이는 상태인가(숨겨진 패널, stack의 비활성 탭이면 false).
  visibleNow() {
    return Boolean(window()?.visible) && isBlockShown(layout(), PANEL_BLOCK);
  }

  loadList(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec(SH, ["-c", LIST_SCRIPT, ARG0, stateDir()], { timeout: 10000 });
        this.records = parseSummaries(r.stdout);
      } catch (_e) { /* 이전 목록을 유지한다 */ }
      this.loaded = true;
      cx.notify();
    });
  }

  loadRunning(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec(SH, ["-c", RUNNING_SCRIPT, ARG0, home()], { timeout: 8000 });
        const parsed = parseRunning(r.stdout);
        this.procs = parsed.procs;
        this.ppid = parsed.ppid;
      } catch (_e) { /* 이전 결과를 유지한다 */ }
      this.runningLoaded = true;
      cx.notify();
    });
  }

  // 메서드 이름 close는 herdr의 정리 훅이라 쓰지 않는다.
  dismiss() {
    if (this.panel) return; // 패널 탭은 닫지 않는다.
    const id = props()?.overlay;
    if (id) closeOverlay(id);
  }

  // 실행 중인 터미널로 이동한다. pane이 없는 터미널(하위 에이전트)은 peek으로 연다.
  goTo(address) {
    const pane = panes().find((p) => p.terminal === address);
    if (pane) run("pane.focus", { pane: pane.pane });
    else run("terminal.peek", { terminal: address });
    this.dismiss();
  }

  // 세션 행 우클릭 메뉴. 세션을 아직 모르는 행(key 없음)에서는 열지 않는다.
  openRowMenu(key, cx) {
    const id = sessionId(key);
    if (!id) return;
    cx.stop_propagation();
    openOverlay({ mod: ARG0, kind: "popup", at: "pointer", width: ROW_MENU.width, height: rowMenuHeight(), props: { rowMenu: { id } } });
  }

  header(t, paused) {
    const panel = this.panel;
    const toggle = h_flex().id("ctx-toggle").h(FS.toggleH).px(8).gap(6).items_center().rounded(6).cursor_pointer()
      .text_size(FS.toggle).text_color(paused ? t.dim : t.foreground)
      .hover((s) => s.bg(t.hover))
      .tooltip(paused ? "자동 요약이 꺼져 있습니다. 누르면 켭니다." : "에이전트의 턴이 끝나면 자동으로 요약합니다. 누르면 끕니다.")
      .accessibility_label("자동 요약 전환")
      .on_click(() => setShared(PAUSED_KEY, !paused))
      .child(div().size(6).rounded_full().flex_none().bg(paused ? t.dim : t.accent))
      .child(paused ? "자동 요약 꺼짐" : "자동 요약 켜짐");
    const refresh = h_flex().id("ctx-refresh").size(FS.toggleH).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("새로고침").accessibility_label("새로고침")
      .on_click((_e, cx) => { this.loadList(cx); this.loadRunning(cx); })
      .child(svg("mods/context-board/refresh.svg").size(14));
    if (panel) {
      return h_flex().h(32).flex_none().px(8).items_center().justify_between().text_size(FS.panelTitle).font_medium().text_color(t.dim)
        .child("Context")
        .child(h_flex().gap(2).items_center().child(toggle).child(refresh));
    }
    return h_flex().h(36).flex_none().px(12).items_center().justify_between()
      .child(div().text_size(FS.popupTitle).font_semibold().text_color(t.foreground).child("맥락 보드"))
      .child(h_flex().gap(4).items_center().child(toggle).child(refresh));
  }

  sectionTitle(t, text) {
    return div().px(this.panel ? 8 : 12).pt(12).pb(4).text_size(FS.section).font_semibold().text_color(t.dim).child(text);
  }

  empty(t, text) {
    return div().px(this.panel ? 8 : 12).py(6).text_size(FS.empty).line_height(FS.emptyLH).text_color(t.dim).child(text);
  }

  // 이 세션을 지금 요약해 달라고 worker에 요청하는 버튼. 행 클릭(이동)으로 번지지 않게 requestedAt을 남긴다.
  requestButton(t, id, address) {
    return h_flex().id(id).h(FS.buttonH).px(8).flex_none().items_center().justify_center().rounded(5)
      .text_size(FS.button).text_color(t.foreground).bg(t.raised).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip("이 세션을 지금 요약합니다")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.requestedAt = Date.now();
        setShared(REQUEST_KEY, { address, at: Date.now() });
      })
      .child("요약");
  }

  waitingList(t, rows, byKey, now) {
    if (rows.length === 0) return [this.empty(t, "기다리는 세션이 없습니다.")];
    return rows.map((row) => {
      const hasSummary = row.key != null && byKey.has(row.key);
      const dot = t[row.status] ?? t.accent;
      const panel = this.panel;
      return v_flex().id(`ctx-w-${row.address}`).mx(FS.rowMx).px(panel ? 6 : 10).py(6).gap(2).rounded(7).cursor_pointer()
        .when(row.address === this.focusedAddress, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("right", (_e, cx) => this.openRowMenu(row.key, cx))
        .on_click(() => {
          // 안쪽 요약 버튼의 클릭이 행까지 올라오면 이동하지 않는다.
          if (this.requestedAt && Date.now() - this.requestedAt < 300) return;
          this.goTo(row.address);
        })
        .child(h_flex().gap(8).items_center()
          .child(row.tool ? toolIcon(row.tool, FS.icon) : div().size(FS.icon).flex_none())
          .child(div().flex_1().min_w(0).truncate().text_size(FS.rowTitle).text_color(t.foreground).child(row.title))
          .when(!panel, (el) => el.child(div().max_w(160).flex_none().truncate().text_size(FS.meta).text_color(t.dim).child(row.spaceName)))
          .child(div().flex_none().text_size(FS.meta).text_color(t.dim).child(row.waitedMs == null ? "" : fmtAge(row.waitedMs)))
          .child(div().size(7).rounded_full().flex_none().bg(dot))
          .when(row.key != null && !hasSummary, (el) => el.child(this.requestButton(t, `ctx-req-${row.address}`, row.address))))
        .when(panel && row.spaceName !== "", (el) => el.child(div().pl(FS.indent).min_w(0).truncate().text_size(FS.meta).text_color(t.dim).child(row.spaceName)))
        .when(row.line !== "", (el) => el.child(div().pl(FS.indent).text_size(FS.summary).line_height(FS.summaryLH).text_color(t.muted).child(row.line)));
    });
  }

  summaryLine(t, label, text) {
    return h_flex().gap(8).items_start()
      .child(div().w(FS.labelW).flex_none().text_size(FS.summaryLabel).line_height(FS.summaryLH).text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).text_size(FS.summary).line_height(FS.summaryLH).text_color(t.muted).child(text));
  }

  // 진행 중(working) 에이전트. 요약이 없어도 행이 나오며, 있으면 목표·한 일·다음·질문을 보여 준다.
  workingList(t, rows, byKey, now) {
    if (rows.length === 0) return [this.empty(t, "진행 중인 세션이 없습니다.")];
    const panel = this.panel;
    return rows.map((row) => {
      const hasSummary = row.key != null && byKey.has(row.key);
      const rec = row.rec;
      const lines = rec
        ? [["목표", rec.goal], ["한 일", rec.done], ["다음", rec.next], ["질문", rec.ask]].filter(([, text]) => text !== "")
        : [];
      return v_flex().id(`ctx-p-${row.address}`).mx(FS.rowMx).px(panel ? 6 : 10).py(6).gap(3).rounded(7).cursor_pointer()
        .when(row.address === this.focusedAddress, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("right", (_e, cx) => this.openRowMenu(row.key, cx))
        .on_click(() => {
          if (this.requestedAt && Date.now() - this.requestedAt < 300) return;
          this.goTo(row.address);
        })
        .child(h_flex().gap(8).items_center()
          .child(row.tool ? toolIcon(row.tool, FS.icon) : div().size(FS.icon).flex_none())
          .child(div().flex_1().min_w(0).truncate().text_size(FS.rowTitle).text_color(t.foreground).child(row.title))
          .when(!panel, (el) => el.child(div().max_w(160).flex_none().truncate().text_size(FS.meta).text_color(t.dim).child(row.spaceName)))
          .child(div().flex_none().text_size(FS.meta).text_color(t.dim).child(row.elapsedMs == null ? "" : fmtAge(row.elapsedMs)))
          .child(div().size(7).rounded_full().flex_none().bg(t.working ?? t.accent).loop("opacity", { from: 0.35, to: 1, period: 1200 }))
          .when(row.key != null && !hasSummary, (el) => el.child(this.requestButton(t, `ctx-preq-${row.address}`, row.address))))
        .when(panel && row.spaceName !== "", (el) => el.child(div().pl(FS.indent).min_w(0).truncate().text_size(FS.meta).text_color(t.dim).child(row.spaceName)))
        // 요약은 이전 턴이 끝났을 때 만든 것이라 지금 하는 일과 다를 수 있어 라벨로 알린다.
        .when(lines.length > 0, (el) => el.child(v_flex().pl(FS.indent).gap(1)
          .child(div().text_size(FS.summaryLabel).text_color(t.dim).child("지난 턴 요약"))
          .children(lines.map(([label, text]) => this.summaryLine(t, label, text)))));
    });
  }

  // 대기 중(idle이거나 상태 없음)이면서 Herdr 터미널에서 실행 중인 세션의 요약. 행을 누르면 그 터미널로 이동한다.
  openList(t, groups, now) {
    if (!this.runningLoaded) return [this.empty(t, "세션을 확인하는 중입니다.")];
    if (groups.length === 0) return [this.empty(t, "대기 중인 세션의 요약이 없습니다.")];
    return groups.flatMap((g, gi) => [
      div().id(`ctx-g-${gi}`).px(this.panel ? 8 : 12).pt(gi === 0 ? 2 : 10).pb(2).text_size(FS.group).font_medium().text_color(t.foreground).child(g.label),
      ...g.rows.map((rec) => v_flex().id(`ctx-r-${rec.key}`).mx(FS.rowMx).px(this.panel ? 6 : 10).py(6).gap(3).rounded(7).cursor_pointer()
        .when(rec.address === this.focusedAddress, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("right", (_e, cx) => this.openRowMenu(rec.key, cx))
        .on_click(() => this.goTo(rec.address))
        .child(h_flex().gap(8).items_center()
          .child(toolIcon(rec.tool, FS.icon))
          .child(div().flex_1().min_w(0).truncate().text_size(FS.rowTitle).text_color(t.foreground).child(rec.title || rec.goal || "(제목 없음)"))
          .child(div().flex_none().text_size(FS.meta).text_color(t.dim).child(fmtAge(now - rec.summarizedAt))))
        .child(v_flex().pl(FS.indent).gap(1)
          .children([["목표", rec.goal], ["한 일", rec.done], ["다음", rec.next], ["질문", rec.ask]]
            .filter(([, text]) => text !== "")
            .map(([label, text]) => this.summaryLine(t, label, text))))),
    ]);
  }

  renderBoard(cx) {
    const t = theme();
    // TICK_KEY가 바뀌면(worker가 새 요약을 썼으면) 목록을 다시 읽는다. 값을 먼저 기록해 반복하지 않는다.
    const tick = shared(TICK_KEY) ?? null;
    if (this.panel) {
      // 패널: 보이는 동안만 갱신한다. 보이지 않을 때 바뀐 tick은 다시 보이게 될 때 한 번에 처리한다.
      const shown = this.visibleNow();
      if (shown && !checking()) {
        if (!this.shown) {
          this.loadList(cx);
          this.loadRunning(cx);
        } else if (tick !== this.lastTick) {
          this.loadList(cx);
        }
        this.lastTick = tick;
      }
      this.shown = shown;
    } else if (tick !== this.lastTick) {
      this.lastTick = tick;
      if (!checking()) this.loadList(cx);
    }
    const now = Date.now();
    // 지금 보고 있는 터미널. 그 세션의 행은 세 칸 모두에서 배경을 강조한다.
    this.focusedAddress = focused()?.terminal ?? null;
    const paused = shared(PAUSED_KEY) === true;
    const byKey = new Map(this.records.map((r) => [r.key, r]));
    const terms = terminals();
    const addressByKey = mapRunning(terms, this.procs, this.ppid);
    const keyByAddress = invertRunning(addressByKey);
    const agentList = agents();
    const waiting = waitingRows(agentList, keyByAddress, byKey, now);
    const working = workingRows(agentList, keyByAddress, byKey, now);
    // 내 차례·진행 중 칸에 나온 터미널은 열린 세션에서 뺀다.
    const busy = new Set(agentList.filter((a) => a.status === "working" || a.status === "blocked" || a.status === "done").map((a) => a.address));
    const spaceList = spaces();
    const paneList = panes();
    const h = home();
    // 그룹 라벨: 터미널이 속한 space 이름 > 작업 폴더와 맞는 space 이름 > 폴더 이름 > 기타.
    const termByAddress = new Map(terms.map((x) => [x.address, x]));
    const groups = openGroups(this.records, {
      addressByKey,
      exclude: busy,
      groupOf: (rec, address) => {
        const spaceId = termByAddress.get(address)?.labels?.["herdr.space"];
        return spaceList.find((sp) => sp.id === spaceId)?.name || pickSpace(spaceList, paneList, rec.cwd)?.name || folderLabel(rec.cwd, h) || "기타";
      },
    });
    const onKey = (e, cx) => {
      if (e.key !== "escape") return;
      this.dismiss();
      cx.stop_propagation();
    };
    return v_flex().id("ctx-root").size_full().min_h(0).text_size(13)
      .when(!this.panel, (el) => el.track_focus(this.handle).on_key_down(onKey))
      .child(this.header(t, paused))
      .when(!this.panel, (el) => el.child(div().h(1).w_full().flex_none().bg(t.border)))
      .child(v_flex().id("ctx-scroll").flex_1().min_h(0).px(this.panel ? 0 : 4).pb(10).overflow_y_scrollbar().mode("hover")
        .child(this.sectionTitle(t, "내 차례"))
        .children(this.waitingList(t, waiting, byKey, now))
        .child(this.sectionTitle(t, "진행 중"))
        .children(this.workingList(t, working, byKey, now))
        .child(this.sectionTitle(t, "열린 세션"))
        .children(this.openList(t, groups, now)));
  }
}
