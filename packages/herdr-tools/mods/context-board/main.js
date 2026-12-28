// 맥락 보드: 요청받았을 때(자동 요약을 켜면 에이전트의 턴이 끝날 때도) 세션을 LLM으로 요약해 파일로 저장하고(worker), 보드 화면(board)에서
// "내 차례"(blocked·done) 세션, "진행 중"(working) 세션, 그 밖에 열려 있는(대기 중인) 세션을 요약과 함께 보여 준다. 한 mod가 props로 역할을 나눈다:
//   props { worker: true }  레이아웃의 0px 블록에서 살아 있으며 화면에는 아무것도 그리지 않는다.
//   props { rowMenu }        세션 행 우클릭 메뉴(menu.js).
//   그 외                    팝업(mod.json의 overlay)으로 열리는 보드.
// 두 역할과 hee-sidebar는 shared 키(logic.js의 AUTO_KEY, TICK_KEY, REQUEST_KEY, STATUS_KEY, MENU_KEY)로만 대화한다.
// 주의: 메서드 이름 close는 herdr의 정리 훅이라 보드 닫기에 쓰지 않는다(dismiss).

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, closeOverlay, exec, focused, home, layout, openOverlay, panes, props, readTextFile, run, setShared, shared, spaces, terminals, theme } from "herdr";
import {
  STATE_REL, KEEP_DAYS, AUTO_KEY, TICK_KEY, REQUEST_KEY, STATUS_KEY, MENU_KEY, RUNNING_SCRIPT, LIST_SCRIPT, PRUNE_SCRIPT, WRITE_SCRIPT, SUMMARIZE_SCRIPT,
  SUMMARY_SCHEMA, SYSTEM_PROMPT, USER_PROMPT, TURN_SCRIPTS,
  parseRunning, mapRunning, invertRunning, parseTurns, buildDigest, parseSummary, parseSummaries, detectTurnEnds, planRun, summaryFile, makeRecord,
  waitingRows, workingRows, openGroups, pickSpace, fmtAge, folderLabel,
  requestMap, withRequest, newRequests, withStatus, interrupted, summarizeError,
  ROW_MENU, rowMenuHeight, sessionId,
} from "./logic.js";
import { renderRowMenu } from "./menu.js";
import { toolIcon } from "./tool-icon.js";

const SH = "/bin/sh";
const ARG0 = "context-board";
// claude 요약 호출의 제한 시간.
const SUMMARIZE_TIMEOUT_MS = 120000;
// 보드가 열려 있는 동안 실행 중 매핑을 다시 읽는 주기. 다시 읽고 나면 notify로 다시 그리므로 진행 시간 표시도 이 주기로 갱신된다.
const RUNNING_EVERY_MS = 15000;
// 글씨·치수. 한곳에서 바꾼다(text_size는 px, 높이·폭은 px).
const FS = {
  popupTitle: 14, section: 13, group: 13, rowTitle: 16, meta: 13, summary: 13, summaryLabel: 12.5, button: 12.5, toggle: 13, empty: 13.5,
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
    if (props()?.worker) this.initWorker(cx);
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
    this.seen = new Map(Object.entries(requestMap(shared(REQUEST_KEY), Date.now())));
    this.menuAt = shared(MENU_KEY)?.at ?? null;
    // herdr-app check는 init을 실제로 실행하므로 외부 프로세스·타이머를 시작하지 않는다.
    if (checking()) return;
    const stopped = interrupted(shared(STATUS_KEY), Date.now());
    if (stopped) setShared(STATUS_KEY, stopped);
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
    if (shared(AUTO_KEY) === true) {
      for (const address of ended) this.enqueue(address, false, cx);
    }
    // 보드의 요약 버튼과 hee-sidebar의 상세: 처리하지 않은 요청만.
    for (const [address, at] of newRequests(shared(REQUEST_KEY), this.seen, Date.now())) {
      this.seen.set(address, at);
      this.enqueue(address, true, cx);
      this.announce(address, cx);
    }
    const menu = shared(MENU_KEY);
    if (menu && typeof menu.address === "string" && menu.at !== this.menuAt) {
      this.menuAt = menu.at;
      this.openMenuFor(menu.address, cx);
    }
  }

  report(address, entry) {
    setShared(STATUS_KEY, withStatus(shared(STATUS_KEY), address, entry, Date.now()));
  }

  // 이 address의 터미널에서 어떤 세션이 돌고 있는지("도구:세션 ID"). 못 찾으면 null.
  async resolveKey(address) {
    const running = await exec(SH, ["-c", RUNNING_SCRIPT, ARG0, home()], { timeout: 8000 });
    const parsed = parseRunning(running.stdout);
    return invertRunning(mapRunning(terminals(), parsed.procs, parsed.ppid)).get(address) ?? null;
  }

  // 큐가 밀려 있어도 저장된 옛 요약을 바로 읽을 수 있도록 key를 먼저 알린다.
  announce(address, cx) {
    cx.spawn(async () => {
      try {
        const key = await this.resolveKey(address);
        const entry = shared(STATUS_KEY)?.[address];
        if (key && !entry?.key && (entry?.state === "queued" || entry?.state === "running")) {
          this.report(address, { state: entry.state, key });
        }
      } catch (e) {
        console.log(`context-board: ${e}`);
      }
    });
  }

  openMenuFor(address, cx) {
    cx.spawn(async () => {
      try {
        const id = sessionId(await this.resolveKey(address));
        if (!id) return;
        openOverlay({ mod: ARG0, kind: "popup", at: "pointer", width: ROW_MENU.width, height: rowMenuHeight(), props: { rowMenu: { id } } });
      } catch (e) {
        console.log(`context-board: ${e}`);
      }
    });
  }

  // 같은 address가 이미 큐에 있으면 합친다(force는 OR).
  enqueue(address, force, cx) {
    const dup = this.queue.find((q) => q.address === address);
    if (dup) dup.force = dup.force || force;
    else this.queue.push({ address, force });
    this.report(address, { state: "queued" });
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
            this.report(item.address, await this.process(item, cx));
          } catch (e) {
            console.log(`context-board: ${e}`);
            this.report(item.address, { state: "failed", key: shared(STATUS_KEY)?.[item.address]?.key, error: "요약에 실패했습니다" });
          }
          // 기다리는 항목의 상태 시각을 갱신해 중단된 것으로 보이지 않게 한다.
          for (const q of this.queue) this.report(q.address, { state: "queued", key: shared(STATUS_KEY)?.[q.address]?.key });
        }
      } finally {
        this.busy = false;
      }
    });
  }

  // 결과 상태 { state: "done"|"failed", key, error }를 돌려준다.
  async process(item, cx) {
    const h = home();
    const key = await this.resolveKey(item.address);
    const fail = (error) => ({ state: "failed", key, error });
    if (!key) return fail("이 터미널의 세션을 찾지 못했습니다");
    const i = key.indexOf(":");
    const tool = key.slice(0, i);
    const id = key.slice(i + 1);
    const script = TURN_SCRIPTS[tool];
    const file = summaryFile(stateDir(), tool, id);
    if (!script || !file) return fail("이 터미널의 세션을 찾지 못했습니다");
    this.report(item.address, { state: "running", key });

    const out = await exec(SH, ["-c", script, ARG0, h, id], { timeout: 30000 });
    if (out.code === 3) return fail("jq가 없습니다");
    const turns = parseTurns(out.stdout);
    if (!turns || turns.turns.length === 0) return fail("요약할 대화가 없습니다");

    let last = null;
    try {
      const text = await readTextFile(file);
      last = text ? parseSummaries(text)[0] ?? null : null;
    } catch (_e) { /* 읽을 수 없으면 요약이 없는 것으로 본다 */ }
    const plan = planRun({ now: Date.now(), mtime: turns.mtime, last, force: item.force });
    if (plan.action === "skip") return { state: "done", key };
    if (plan.action === "wait") {
      // address당 대기 예약은 하나. 그 시간이 지나면 같은 address를 한 번만 다시 넣는다.
      if (!this.waiting.has(item.address)) {
        this.waiting.add(item.address);
        cx.spawn(async (cx) => {
          await cx.sleep(plan.ms);
          this.waiting.delete(item.address);
          if (shared(AUTO_KEY) === true) this.enqueue(item.address, false, cx);
        });
      }
      return { state: "done", key };
    }

    const digest = buildDigest(turns.turns);
    if (!digest) return fail("요약할 대화가 없습니다");
    const started = Date.now();
    let r = null;
    try {
      r = await exec(SH, ["-c", SUMMARIZE_SCRIPT, ARG0, digest, SYSTEM_PROMPT, SUMMARY_SCHEMA, USER_PROMPT], { timeout: SUMMARIZE_TIMEOUT_MS });
    } catch (e) {
      console.log(`context-board: ${e}`);
    }
    const summary = r ? parseSummary(r.stdout) : null;
    if (!summary) return fail(summarizeError(r?.code ?? null, Date.now() - started, SUMMARIZE_TIMEOUT_MS));
    const record = makeRecord({ tool, id, title: turns.title, cwd: turns.cwd, summary, sourceMtime: turns.mtime, now: Date.now() });
    const written = await exec(SH, ["-c", WRITE_SCRIPT, ARG0, file, JSON.stringify(record)], { timeout: 10000 });
    if (written.code !== 0) return fail("요약을 저장하지 못했습니다");
    setShared(TICK_KEY, Date.now());
    return { state: "done", key };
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

  header(t, auto) {
    const toggle = h_flex().id("ctx-toggle").h(FS.toggleH).px(8).gap(6).items_center().rounded(6).cursor_pointer()
      .text_size(FS.toggle).text_color(auto ? t.foreground : t.dim)
      .hover((s) => s.bg(t.hover))
      .tooltip(auto ? "에이전트의 턴이 끝나면 자동으로 요약합니다. 누르면 끕니다." : "자동 요약이 꺼져 있습니다. 누르면 켭니다.")
      .accessibility_label("자동 요약 전환")
      .on_click(() => setShared(AUTO_KEY, !auto))
      .child(div().size(6).rounded_full().flex_none().bg(auto ? t.accent : t.dim))
      .child(auto ? "자동 요약 켜짐" : "자동 요약 꺼짐");
    const refresh = h_flex().id("ctx-refresh").size(FS.toggleH).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("새로고침").accessibility_label("새로고침")
      .on_click((_e, cx) => { this.loadList(cx); this.loadRunning(cx); })
      .child(svg("mods/context-board/refresh.svg").size(14));
    return h_flex().h(36).flex_none().px(12).items_center().justify_between()
      .child(div().text_size(FS.popupTitle).font_semibold().text_color(t.foreground).child("맥락 보드"))
      .child(h_flex().gap(4).items_center().child(toggle).child(refresh));
  }

  sectionTitle(t, text) {
    return div().px(12).pt(12).pb(4).text_size(FS.section).font_semibold().text_color(t.dim).child(text);
  }

  empty(t, text) {
    return div().px(12).py(6).text_size(FS.empty).line_height(FS.emptyLH).text_color(t.dim).child(text);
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
        setShared(REQUEST_KEY, withRequest(shared(REQUEST_KEY), address, Date.now()));
      })
      .child("요약");
  }

  waitingList(t, rows, byKey, now) {
    if (rows.length === 0) return [this.empty(t, "기다리는 세션이 없습니다.")];
    return rows.map((row) => {
      const hasSummary = row.key != null && byKey.has(row.key);
      const dot = t[row.status] ?? t.accent;
      return v_flex().id(`ctx-w-${row.address}`).mx(FS.rowMx).px(10).py(6).gap(2).rounded(7).cursor_pointer()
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
          .child(div().max_w(160).flex_none().truncate().text_size(FS.meta).text_color(t.dim).child(row.spaceName))
          .child(div().flex_none().text_size(FS.meta).text_color(t.dim).child(row.waitedMs == null ? "" : fmtAge(row.waitedMs)))
          .child(div().size(7).rounded_full().flex_none().bg(dot))
          .when(row.key != null && !hasSummary, (el) => el.child(this.requestButton(t, `ctx-req-${row.address}`, row.address))))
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
    return rows.map((row) => {
      const hasSummary = row.key != null && byKey.has(row.key);
      const rec = row.rec;
      const lines = rec
        ? [["목표", rec.goal], ["한 일", rec.done], ["다음", rec.next], ["질문", rec.ask]].filter(([, text]) => text !== "")
        : [];
      return v_flex().id(`ctx-p-${row.address}`).mx(FS.rowMx).px(10).py(6).gap(3).rounded(7).cursor_pointer()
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
          .child(div().max_w(160).flex_none().truncate().text_size(FS.meta).text_color(t.dim).child(row.spaceName))
          .child(div().flex_none().text_size(FS.meta).text_color(t.dim).child(row.elapsedMs == null ? "" : fmtAge(row.elapsedMs)))
          .child(div().size(7).rounded_full().flex_none().bg(t.working ?? t.accent).loop("opacity", { from: 0.35, to: 1, period: 1200 }))
          .when(row.key != null && !hasSummary, (el) => el.child(this.requestButton(t, `ctx-preq-${row.address}`, row.address))))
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
      div().id(`ctx-g-${gi}`).px(12).pt(gi === 0 ? 2 : 10).pb(2).text_size(FS.group).font_medium().text_color(t.foreground).child(g.label),
      ...g.rows.map((rec) => v_flex().id(`ctx-r-${rec.key}`).mx(FS.rowMx).px(10).py(6).gap(3).rounded(7).cursor_pointer()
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
    if (tick !== this.lastTick) {
      this.lastTick = tick;
      if (!checking()) this.loadList(cx);
    }
    const now = Date.now();
    // 지금 보고 있는 터미널. 그 세션의 행은 세 칸 모두에서 배경을 강조한다.
    this.focusedAddress = focused()?.terminal ?? null;
    const auto = shared(AUTO_KEY) === true;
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
      .track_focus(this.handle).on_key_down(onKey)
      .child(this.header(t, auto))
      .child(div().h(1).w_full().flex_none().bg(t.border))
      .child(v_flex().id("ctx-scroll").flex_1().min_h(0).px(4).pb(10).overflow_y_scrollbar().mode("hover")
        .child(this.sectionTitle(t, "내 차례"))
        .children(this.waitingList(t, waiting, byKey, now))
        .child(this.sectionTitle(t, "진행 중"))
        .children(this.workingList(t, working, byKey, now))
        .child(this.sectionTitle(t, "열린 세션"))
        .children(this.openList(t, groups, now)));
  }
}
