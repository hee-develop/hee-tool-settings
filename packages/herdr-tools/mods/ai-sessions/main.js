import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, exec, focused, home, layout, notify, openOverlay, panes, props, shared, setShared, run, spaces, terminals, theme, window } from "herdr";
import {
  LIMITS, FILTERS_KEY, MENU, ROW_MENU, rowMenuHeight, normalizeFilters, applyFilters, activeFilterCount, fmtClock, fmtWhen, menuHeight, CLAUDE_LIST_SCRIPT, CLAUDE_PARSE_SCRIPT, CODEX_SCRIPT, AGY_SCRIPT, AGY_QUERY, RUNNING_SCRIPT,
  isModShown, parseClaudeList, selectClaudeFiles, isCachedSdk, claudeFilesToParse, parseClaudeRecords, claudeItem, parseCodex, parseAgy, parseRunning,
  mapRunning, freshProcs, buildRows, resumeArgv, pickSpace, fmtAge, placeLabel, clickHint,
  LAST_USED_KEY, normalizeLastUsed, mergeLastUsed, attributeUse,
} from "./logic.js";
import { renderMenu, renderRowMenu } from "./menu.js";
import { toolIcon } from "./tool-icon.js";

const MOD = "ai-sessions";
// 저장 세션을 이 시간보다 오래 읽지 않았으면 다시 보이게 될 때 읽는다.
const STORED_EVERY_MS = 60000;
// 이 폭보다 좁으면(접힌 사이드바) 도구 아이콘만 세로로 보여 준다.
const NARROW = 120;
// 같은 세션을 연달아 눌러 탭이 두 개 생기지 않도록, 연 직후 이 시간 동안은 "여는 중"으로 두고 클릭을 무시한다.
const OPENING_MS = 4000;
// 포커스된 터미널을 기록하는 주기. 패널이 숨겨져도 돈다(exec 없이 focused()만 읽는다).
const FOCUS_EVERY_MS = 2000;
// Herdr 사용 기록(lastUsed)을 shared에 쓰는 최소 간격. 메모리의 값은 바로 바뀌고 정렬에도 바로 쓴다.
const SAVE_USED_EVERY_MS = 30000;
// 사이드바 블록 하나로 Claude Code·Codex·Antigravity CLI 세션을 Herdr에서 마지막으로 쓴 순서로 보여 주고, 눌러서 연다(실행 중이면 그 터미널로 이동).
// 행 툴팁: 시간이 무엇의 시각인지. Herdr 사용 기록이 없는 세션은 세션 기록이 바뀐 시각으로 정렬된다.
const usedHint = (row, now) => row.usedAt != null ? `Herdr에서 마지막 사용: ${fmtWhen(row.usedAt, now)}` : "Herdr 사용 기록 없음: 세션 기록이 바뀐 시각 기준";
export default class AiSessions extends View {
  // props { menu: true }로 열린 인스턴스는 필터 팝업 메뉴, props { rowMenu }는 세션 행 우클릭 메뉴이고(menu.js), 그 외는 세션 목록이다.
  init(_props, cx) {
    if (props()?.menu || props()?.rowMenu) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    this.byTool = { claude: [], codex: [], agy: [] };
    this.claudeCache = new Map(); // 경로 -> { mtime, rec }
    this.procs = [];
    this.ppid = new Map();
    this.runningAt = null; // 마지막으로 성공한 실행 중 스캔 시각(ms)
    this.opening = new Map(); // 세션 키 -> "여는 중" 종료 시각(ms)
    this.width = 268;
    this.loaded = false;
    this.scanningStored = false;
    this.scanningRunning = false;
    this.updatedAt = null; // 저장 세션 스캔이 마지막으로 끝난 시각(ms)
    this.lastUsed = normalizeLastUsed(shared(LAST_USED_KEY), Date.now()); // 세션 키 -> Herdr에서 마지막으로 쓴 시각(ms)
    this.focusAt = new Map(); // 터미널 address -> 마지막으로 포커스된 시각(ms). 이번 실행 동안만 둔다.
    this.usedDirty = false;
    this.usedSavedAt = 0;
    // herdr-app check는 init을 실제로 실행하므로 외부 프로세스·타이머를 시작하지 않는다.
    if (checking()) return;
    this.pendingStored = false;
    this.lastMissing = "";
    this.shown = false;
    this.lastStoredAt = 0;
    // 오른쪽 패널의 한 탭이라 숨겨져도 copy와 타이머는 계속 산다. 보이지 않는 동안은 스캔을 쉬고,
    // 처음 보이게 될 때(render의 전환 감지)부터 스캔한다. 실행 중 5초, 저장 세션 60초.
    cx.timer.every(5000, (cx) => { if (this.visibleNow()) this.scanRunning(cx); });
    cx.timer.every(STORED_EVERY_MS, (cx) => { if (this.visibleNow()) this.scanStored(cx); });
    // 포커스 기록은 패널이 숨겨져도 계속한다. 숨겨진 동안 쌓인 기록은 다시 보이게 될 때 실행 중 스캔이 세션에 옮긴다.
    cx.timer.every(FOCUS_EVERY_MS, (cx) => this.trackFocus(cx));
  }

  async close(_cx) {
    if (this.lastUsed && this.usedDirty) this.saveUsed(Date.now());
  }

  // 창이 앞에 있고 보일 때 포커스된 터미널을 지금 쓰고 있는 것으로 기록한다. 실행 중 정보가 신선하면 바로 세션에 옮긴다.
  trackFocus(cx) {
    const w = window();
    if (!w?.visible || !w?.active) return;
    const address = focused()?.terminal;
    if (!address) return;
    const now = Date.now();
    this.focusAt.set(address, now);
    if (freshProcs(this.procs, this.runningAt, now).length) this.attribute(cx, now);
  }

  // 포커스 기록을 실행 중 세션에 옮기고, 순위가 바뀌었을 수 있으면 다시 그린다. shared에는 SAVE_USED_EVERY_MS마다 쓴다.
  attribute(cx, now) {
    const terms = terminals();
    const live = new Set(terms.map((t) => t.address));
    for (const address of [...this.focusAt.keys()]) if (!live.has(address)) this.focusAt.delete(address);
    const top = Math.max(0, ...this.lastUsed.values());
    const before = new Map();
    const running = mapRunning(terms, freshProcs(this.procs, this.runningAt, now), this.ppid);
    for (const key of running.keys()) before.set(key, this.lastUsed.get(key));
    const changed = attributeUse(this.lastUsed, running, this.procs, this.focusAt);
    if (!changed.length) return;
    this.usedDirty = true;
    if (now - this.usedSavedAt >= SAVE_USED_EVERY_MS) this.saveUsed(now);
    // 이미 가장 최근에 쓴 세션의 시각만 늘었으면 순서가 그대로다(실행 중인 행은 시간 대신 "실행 중"을 보여 준다).
    if (changed.some((key) => before.get(key) !== top)) cx.notify();
  }

  saveUsed(now) {
    this.usedDirty = false;
    this.usedSavedAt = now;
    setShared(LAST_USED_KEY, mergeLastUsed(shared(LAST_USED_KEY), this.lastUsed, now));
  }

  // 창이 보이고, 레이아웃에서 이 mod의 블록이 보이는 상태인가(숨겨진 패널, stack의 비활성 탭이면 false).
  visibleNow() {
    return Boolean(window()?.visible) && isModShown(layout(), MOD);
  }

  // 보이지 않다가 보이게 되었을 때: 실행 중 스캔을 먼저 끝낸 뒤(실행 중 세션 파일을 한도와 무관하게 포함하려고),
  // 마지막 저장 스캔이 오래됐으면 저장 스캔을 돌린다.
  onShown(cx) {
    cx.spawn(async (cx) => {
      await this.runRunning(cx, false);
      if (!this.loaded || Date.now() - this.lastStoredAt > STORED_EVERY_MS) this.scanStored(cx);
      else this.requestStoredForMissing(cx);
    });
  }

  // 실행 중 스캔: ps + Claude sessions json + lsof를 exec 한 번으로. 연결(mapRunning)은 render에서 최신 터미널과 한다.
  scanRunning(cx) {
    cx.spawn((cx) => this.runRunning(cx, true));
  }

  async runRunning(cx, requestStored) {
    if (this.scanningRunning) return;
    this.scanningRunning = true;
    try {
      const r = await exec("/bin/sh", ["-c", RUNNING_SCRIPT, "ai-sessions", home()], { timeout: 4000 });
      const parsed = parseRunning(r.stdout);
      this.procs = parsed.procs;
      this.ppid = parsed.ppid;
      this.runningAt = Date.now(); // 성공한 스캔 시각. render는 오래된 결과를 쓰지 않는다.
      this.attribute(cx, this.runningAt);
    } catch (_e) { /* 이전 결과는 두되 runningAt이 갱신되지 않아 오래되면 render가 무시한다 */ }
    this.scanningRunning = false;
    if (requestStored) this.requestStoredForMissing(cx);
    cx.notify();
  }

  // 실행 중인 Claude 세션 중 목록에 없는 것이 있으면 저장 스캔을 한 번 요청한다.
  // 같은 id 집합으로는 다시 요청하지 않아(파일이 30일 밖이거나 sdk-cli라 계속 없을 수 있다) 반복되지 않는다.
  requestStoredForMissing(cx) {
    const have = new Set(this.byTool.claude.map((i) => i.id));
    const missing = [...new Set(this.procs.filter((p) => p.tool === "claude").map((p) => p.id))].filter((id) => !have.has(id)).sort();
    const key = missing.join(",");
    if (!key) { this.lastMissing = ""; return; }
    if (key === this.lastMissing) return;
    this.lastMissing = key;
    this.scanStored(cx, true);
  }

  // 저장 세션 스캔. 도구별로 실패해도 다른 도구와 이전 결과는 유지한다.
  // queue: 스캔 중이면 끝난 뒤 한 번 더 돌도록 예약한다.
  scanStored(cx, queue = false) {
    if (this.scanningStored) {
      if (queue) this.pendingStored = true;
      return;
    }
    this.scanningStored = true;
    this.lastStoredAt = Date.now();
    cx.notify();
    cx.spawn(async (cx) => {
      const h = home();
      const sh = (script, args, timeout) => exec("/bin/sh", ["-c", script, "ai-sessions", ...args], { timeout });
      const [claude, codex, agy] = await Promise.allSettled([
        this.scanClaude(h, sh),
        sh(CODEX_SCRIPT, [h], 20000),
        sh(AGY_SCRIPT, [h, AGY_QUERY], 20000),
      ]);
      if (claude.status === "fulfilled") this.byTool.claude = claude.value;
      if (codex.status === "fulfilled") this.byTool.codex = parseCodex(codex.value.stdout);
      if (agy.status === "fulfilled") this.byTool.agy = parseAgy(agy.value.stdout, Date.now());
      this.loaded = true;
      this.updatedAt = Date.now();
      this.scanningStored = false;
      cx.notify();
      if (this.pendingStored) {
        this.pendingStored = false;
        this.scanStored(cx);
      }
    });
  }

  // Claude 2단계 스캔: (1) mtime·경로만 받아 최신 N개를 고르고 (2) 캐시와 mtime이 다른 파일만 내용을 파싱한다.
  async scanClaude(h, sh) {
    const list = parseClaudeList((await sh(CLAUDE_LIST_SCRIPT, [h], 20000)).stdout);
    const runningIds = new Set(this.procs.filter((p) => p.tool === "claude").map((p) => p.id));
    const pick = () => selectClaudeFiles(list, Date.now(), LIMITS.claude, { runningIds, cache: this.claudeCache });
    // sdk-cli로 확인된 파일은 한도 슬롯을 비워 주므로, 파싱 라운드를 최대 3번 돌며 "sdk-cli가 아닌 60개(또는 목록 끝)"를 채운다.
    for (let round = 0; round < 3; round++) {
      const todo = claudeFilesToParse(pick(), this.claudeCache);
      if (!todo.length) break;
      const parsed = await sh(CLAUDE_PARSE_SCRIPT, todo.map((f) => f.path), 20000);
      const recs = parseClaudeRecords(parsed.stdout);
      for (const f of todo) {
        const rec = recs.get(f.path);
        if (rec) this.claudeCache.set(f.path, { mtime: f.mtime, rec });
      }
    }
    const selected = pick();
    // 캐시는 선택된 것과, sdk-cli로 확인돼 건너뛴 것까지 유지한다(다시 파싱하지 않도록).
    const keep = new Set([...selected.map((f) => f.path), ...list.filter((f) => isCachedSdk(f, this.claudeCache)).map((f) => f.path)]);
    for (const path of [...this.claudeCache.keys()]) if (!keep.has(path)) this.claudeCache.delete(path);
    return selected.map((f) => claudeItem(f, this.claudeCache.get(f.path)?.rec)).filter(Boolean);
  }

  openMenu() {
    openOverlay({ mod: "ai-sessions", kind: "popup", at: "pointer", width: MENU.width, height: menuHeight(), props: { menu: true } });
  }

  // 세션 행 우클릭 메뉴. 행 클릭(activate)으로 번지지 않게 전파를 막는다.
  openRowMenu(row, cx) {
    cx.stop_propagation();
    openOverlay({ mod: MOD, kind: "popup", at: "pointer", width: ROW_MENU.width, height: rowMenuHeight(), props: { rowMenu: { id: row.id } } });
  }

  // 실행 중이면 그 터미널로 이동, 아니면 저장 세션을 새 탭에서 이어서 연다.
  activate(row, cx) {
    if (row.address) {
      const pane = panes().find((p) => p.terminal === row.address);
      // pane이 없는 터미널(하위 에이전트)은 peek으로 연다.
      if (pane) run("pane.focus", { pane: pane.pane });
      else run("terminal.peek", { terminal: row.address });
      return;
    }
    const argv = resumeArgv(row.tool, row.id);
    const until = this.opening.get(row.key);
    if (!argv || (until && until > Date.now())) return;
    this.opening.set(row.key, Date.now() + OPENING_MS);
    cx.notify();
    cx.spawn(async (cx) => {
      if (row.cwd) {
        let ok = false;
        try {
          ok = (await exec("/bin/test", ["-d", row.cwd], { timeout: 3000 })).code === 0;
        } catch (_e) { /* 확인할 수 없으면 없는 것으로 본다 */ }
        if (!ok) {
          notify({ title: "세션 폴더가 없습니다", body: row.cwd, level: "error" });
          this.opening.delete(row.key);
          cx.notify();
          return;
        }
      }
      const space = pickSpace(spaces(), panes(), row.cwd);
      const folder = row.cwd ? { folder: row.cwd } : {};
      if (space) run("tab.new", { space: space.id, ...folder, argv });
      else if (spaces().length === 0) run("space.new", { ...folder, argv });
      else run("tab.new", { ...folder, argv });
      // 새 탭의 프로세스가 뜰 때쯤 실행 중 스캔을 앞당기고, 저장 기록도 다시 읽는다.
      await cx.sleep(2500);
      this.scanRunning(cx);
      this.scanStored(cx);
      await cx.sleep(OPENING_MS - 2500 + 100);
      this.opening.delete(row.key);
      cx.notify();
    });
  }

  header(t, filterCount) {
    const active = filterCount > 0;
    const filterButton = h_flex().id("ai-filter").h(24).px(6).gap(3).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .text_size(11).text_color(active ? t.foreground : t.dim)
      .when(active, (el) => el.bg(t.selected)).hover((s) => s.bg(active ? t.selected : t.hover).text_color(t.foreground))
      .tooltip("필터").accessibility_label("필터")
      .on_click(() => this.openMenu())
      .child(svg("mods/ai-sessions/filter.svg").size(14))
      .when(active, (el) => el.child(String(filterCount)))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(10));
    const refresh = h_flex().id("ai-refresh").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("세션 목록 새로고침").accessibility_label("세션 목록 새로고침")
      .on_click((_e, cx) => { this.scanStored(cx); this.scanRunning(cx); })
      .child(svg("mods/ai-sessions/refresh.svg").size(14).when(this.scanningStored, (el) => el.spin(900)));
    return h_flex().h(32).flex_none().px(8).items_center().justify_between().text_size(11.5).font_medium().text_color(t.dim)
      .child("Sessions")
      // 순서: 필터 버튼, 마지막 업데이트 시각, 새로고침 버튼(시각은 새로고침과 붙여 둔다).
      .child(h_flex().gap(2).items_center()
        .child(filterButton)
        .when(this.updatedAt != null, (el) => el.child(div().id("ai-updated").mx(4).flex_none().text_size(11).text_color(t.dim)
          .tooltip(`마지막 업데이트 ${fmtClock(this.updatedAt, true)}`).child(fmtClock(this.updatedAt))))
        .child(refresh));
  }

  render(cx) {
    if (props()?.menu) return renderMenu(this.handle);
    if (props()?.rowMenu) return renderRowMenu(this.handle);
    const t = theme();
    const shown = this.visibleNow();
    if (shown && !this.shown && !checking()) this.onShown(cx);
    this.shown = shown;
    // 지금 보고 있는 터미널. 그 세션의 행은 배경을 강조한다(context-board와 같은 규칙).
    this.focusedAddress = focused()?.terminal ?? null;
    const narrow = this.width < NARROW;
    const spaceList = spaces();
    const paneList = panes();
    const terms = terminals();
    const agentByAddress = new Map(agents().map((a) => [a.address, a]));
    const termByAddress = new Map(terms.map((x) => [x.address, x]));
    const now = Date.now();
    const running = mapRunning(terms, freshProcs(this.procs, this.runningAt, now), this.ppid);
    const all = buildRows([...this.byTool.claude, ...this.byTool.codex, ...this.byTool.agy], running, terms, now, this.lastUsed);
    const filters = normalizeFilters(shared(FILTERS_KEY));
    const filterCount = activeFilterCount(filters);
    const activeSpaceId = spaceList.find((s) => s.active)?.id ?? null;

    // 행의 space: 실행 중이면 터미널이 속한 space, 아니면 작업 폴더와 맞는 space.
    const spaceFor = (row) => row.address
      ? spaceList.find((s) => s.id === termByAddress.get(row.address)?.labels?.["herdr.space"]) ?? null
      : pickSpace(spaceList, paneList, row.cwd);
    const rows = applyFilters(all, filters, { now, spaceOf: (row) => spaceFor(row)?.id ?? null, activeSpaceId });

    // 행마다 필요한 live 데이터: 실행 중 상태색, 소속 space 이름.
    const info = (row) => {
      const a = row.address ? agentByAddress.get(row.address) : null;
      const space = spaceFor(row);
      const status = a?.status ?? null;
      // idle 색(회색)은 "실행 중" 표시가 묻히므로 accent로 바꾸고, working·blocked·done만 상태색을 쓴다.
      return { status, color: (status && status !== "idle" && t[status]) || t.accent, spaceName: space?.name ?? a?.space_name ?? "" };
    };

    const root = v_flex().id("root").size_full().min_h(0).text_size(13)
      .on_size_change((size, cx) => {
        if (Math.abs(size.width - this.width) < 1) return;
        const was = this.width < NARROW;
        this.width = size.width;
        if (was !== this.width < NARROW) cx.notify();
      });
    const body = narrow ? this.narrowList(t, rows, info, now) : this.wideList(t, rows, info, now, all.length > 0);
    return narrow ? root.child(body) : root.child(this.header(t, filterCount)).child(body);
  }

  isFocused(row) { return row.address != null && row.address === this.focusedAddress; }

  wideList(t, rows, info, now, hasRows) {
    const h = home();
    const list = v_flex().id("ai-sessions-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().mode("hover");
    if (rows.length === 0) {
      // 아직 한 번도 읽지 않았으면 불러오는 중, 필터 전에 행이 있었으면 조건 불일치, 필터 전에도 없으면 기본 안내.
      const text = !this.loaded ? "세션을 불러오는 중입니다." : hasRows ? "조건에 맞는 세션이 없습니다." : "표시할 세션이 없습니다. 최근 30일 안의 Claude Code·Codex·agy 세션이 여기에 나타납니다.";
      return list.child(div().px(8).py(6).text_size(12).line_height("18px").text_color(t.dim).child(text));
    }
    return list.children(rows.map((row) => {
      const { status, color, spaceName } = info(row);
      const isOpening = !row.address && (this.opening.get(row.key) ?? 0) > now;
      const tip = [row.title, row.cwd, usedHint(row, now), clickHint(Boolean(row.address), spaceName)].filter(Boolean).join("\n");
      let right;
      if (row.address) {
        right = h_flex().id(`ai-pill-${row.key}`).h(18).px(6).gap(4).flex_none().items_center().justify_center().rounded(5)
          .bg(color + "26").text_color(color).text_size(10.5).font_semibold()
          .tooltip(status === "blocked" ? "입력 필요" : "실행 중")
          .child(div().size(6).rounded_full().flex_none().bg(color))
          .child("실행 중");
      } else if (isOpening) {
        right = div().flex_none().text_size(11.5).text_color(t.dim).child("여는 중…");
      } else {
        right = div().flex_none().text_size(11.5).text_color(t.dim).child(fmtAge(now - row.at));
      }
      return v_flex().id(`ai-row-${row.key}`).h(48).px(8).gap(1).flex_none().justify_center().rounded(7)
        .when(this.isFocused(row), (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip(tip)
        .on_click((_e, cx) => this.activate(row, cx))
        .on_mouse_down("right", (_e, cx) => this.openRowMenu(row, cx))
        .child(h_flex().gap(7).items_center()
          .child(toolIcon(row.tool, 14))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(row.title))
          .child(right))
        .child(div().pl(21).min_w(0).truncate().text_size(11.5).text_color(t.dim).child(placeLabel(row.cwd, h, spaceName)));
    }));
  }

  // 접힌 상태: 도구 아이콘만 세로로. 실행 중이면 아이콘 오른쪽 위에 작은 점.
  narrowList(t, rows, info, now) {
    const list = v_flex().id("ai-sessions-rail").flex_1().min_h(0).items_center().pt(6).gap(2).overflow_y_scrollbar().mode("hover");
    return list.children(rows.map((row) => {
      const { status, color, spaceName } = info(row);
      const tip = [row.title, row.cwd, row.address ? (status === "blocked" ? "실행 중 (입력 필요)" : "실행 중") : null, clickHint(Boolean(row.address), spaceName)].filter(Boolean).join("\n");
      return h_flex().id(`ai-rail-${row.key}`).w(32).h(28).flex_none().relative().items_center().justify_center().rounded(6)
        .when(this.isFocused(row), (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover)).cursor_pointer().tooltip(tip)
        .on_click((_e, cx) => this.activate(row, cx))
        .on_mouse_down("right", (_e, cx) => this.openRowMenu(row, cx))
        .child(toolIcon(row.tool, 16))
        .when(Boolean(row.address), (el) => el.child(div().absolute().top(3).right(3).size(6).rounded_full().bg(color)));
    }));
  }
}
