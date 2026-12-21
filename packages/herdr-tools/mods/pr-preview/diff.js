// diff 탭: 패널에서 고른 파일의 unified diff를 왼쪽 작업 영역에 크게 그린다.
// props { diff: true, root, base(merge-base), path, oldPath? }. 같은 space에서 다른 파일을 고르면 패널이 이 space의 shared 키(diffKey)에
// 새 파일을 적고 이 탭을 선택한다. 이 탭은 shared를 보고 내용을 바꾼다(탭을 새로 열지 않는다).
// 보이는 동안 root를 감시해 파일이 바뀌면 다시 읽는다.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { checking, panes, props, settings, shared, spaces, theme, watchFolder, window } from "herdr";
import { FORCE_VISIBLE_KEY, contentWidth, diffKey, splitPath, STATUS_LABEL } from "./logic.js";
import { loadFileDiff } from "./repo.js";

const ROW = 20;
const GUTTER = 46;
const CHAR_PX = 7.3;

export class DiffView {
  init(cx) {
    this.listId = `pr-diff-list-${Math.random().toString(36).slice(2)}`;
    this.spec = { ...props() };
    this.bornAt = Date.now();
    this.specAt = this.bornAt;
    this.data = null; // loadFileDiff 결과
    this.seq = 0;
    this.wid = 0;
    this.watch = null;
    this.shown = false;
    // 첫 읽기는 처음 보이게 될 때 track()이 한다(init과 track이 둘 다 읽어 git을 두 번 돌리지 않게).
  }

  dispose() {
    this.stopWatch();
  }

  // 이 탭이 속한 space의 id. props().pane으로 자기 pane을 찾고, 못 찾으면 pr-preview pane이 하나뿐일 때 그것.
  spaceId() {
    const self = props()?.pane;
    let pane = self ? panes().find((p) => p.pane === self) : null;
    if (!pane) {
      const mine = panes().filter((p) => p.mod === "pr-preview");
      if (mine.length === 1) pane = mine[0];
    }
    if (!pane) return null;
    return spaces().find((s) => s.tabs.some((t) => t.id === pane.tab))?.id ?? null;
  }

  // 이 탭이 지금 보이는가(창이 보이고 space의 활성 탭).
  visibleNow() {
    if (!window()?.visible && shared(FORCE_VISIBLE_KEY) !== true) return false;
    const self = props()?.pane;
    const pane = self ? panes().find((p) => p.pane === self) : null;
    if (!pane) return true;
    const sp = spaces().find((s) => s.active);
    return Boolean(sp?.tabs.find((t) => t.active && t.id === pane.tab));
  }

  load(cx) {
    const id = ++this.seq;
    const spec = this.spec;
    cx.spawn(async (cx) => {
      const data = await loadFileDiff(spec);
      if (id !== this.seq) return;
      this.data = data;
      this.width = Math.max(300, contentWidth(data.rows, CHAR_PX, GUTTER));
      cx.notify();
    });
  }

  // render마다: 패널이 shared에 새 파일을 적었으면 바꾸고, 보이는지에 따라 감시를 시작·취소한다.
  track(cx) {
    if (checking()) return;
    const sid = this.spaceId();
    const req = sid ? shared(diffKey(sid)) : null;
    // 처음 한 번은 shared의 마지막 선택을 그대로 따른다(저장된 탭이 복원될 때 처음 props의 파일이 아니라 마지막으로 고른 파일을 보이게).
    const first = !this.adopted && Boolean(sid);
    if (first) this.adopted = true;
    if (req && typeof req === "object" && typeof req.at === "number" && (first ? req.path !== this.spec.path : req.at > this.specAt) && req.path) {
      this.specAt = req.at;
      this.spec = { root: req.root, base: req.base, path: req.path, ...(req.oldPath ? { oldPath: req.oldPath } : {}) };
      this.data = null;
      this.load(cx);
    }
    const shown = this.visibleNow();
    if (shown && !this.shown) {
      this.shown = true;
      this.load(cx);
      this.startWatch(cx);
    } else if (!shown && this.shown) {
      this.shown = false;
      this.stopWatch();
    }
  }

  startWatch(cx) {
    this.stopWatch();
    const id = ++this.wid;
    const root = this.spec.root;
    cx.spawn(async (cx) => {
      for (;;) {
        const w = watchFolder(this.spec.root ?? root);
        this.watch = w;
        let paths;
        try {
          paths = await w;
        } catch (_e) {
          break;
        }
        if (id !== this.wid) break;
        await cx.sleep(800);
        if (id !== this.wid) break;
        const relevant = !Array.isArray(paths) || paths.length === 0 || paths.some((p) => !/\/\.git\/(objects|logs|lfs|hooks|info|fsmonitor)|\.lock$|\/node_modules\//.test(p));
        if (relevant) this.load(cx);
      }
    });
  }

  stopWatch() {
    this.wid++;
    try {
      this.watch?.cancel?.();
    } catch (_e) { /* 이미 끝난 감시 */ }
    this.watch = null;
  }

  row(r, t, mono) {
    if (r.kind === "@") {
      return div().w_full().h(ROW).flex_none().px(12).truncate().bg(t.raised).text_color(t.dim).child(r.text);
    }
    if (r.kind === "\\") {
      return div().w_full().h(ROW).flex_none().pl(GUTTER * 2 + 20).truncate().text_color(t.dim).child(r.text);
    }
    const gutter = (n) => div().w(GUTTER).flex_none().text_right().text_color(t.dim).child(n === undefined ? "" : String(n));
    return h_flex().w_full().h(ROW).flex_none().gap(10)
      .when(r.kind === "+", (e) => e.bg(t.ansi2 + "26"))
      .when(r.kind === "-", (e) => e.bg(t.ansi1 + "26"))
      .child(gutter(r.old)).child(gutter(r.new))
      .child(div().w(12).flex_none().text_color(r.kind === "+" ? t.ansi2 : r.kind === "-" ? t.ansi1 : t.dim).child(r.kind === " " ? "" : r.kind))
      .child(div().flex_1().min_w(0).whitespace_nowrap().child(r.text));
  }

  render(cx) {
    this.track(cx);
    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const spec = this.spec;
    const { dir, name } = splitPath(spec.path ?? "");
    const d = this.data;
    const sc = d?.status === "A" ? t.ansi2 : d?.status === "D" ? t.ansi1 : t.blocked;
    const body = (() => {
      if (!d) return div().p(12).text_color(t.dim).child("diff를 읽는 중입니다…");
      if (d.error) return div().p(12).text_color(t.blocked).child(`diff를 읽지 못했습니다. ${d.error}`);
      if (d.binary) return div().p(12).text_color(t.dim).child("바이너리 파일입니다. 내용을 표시하지 않습니다.");
      if (d.rows.length === 0) return div().p(12).text_color(t.dim).child("이 파일은 기준과 달라진 내용이 없습니다.");
      return div().size_full().min_h(0).relative().font_family(mono).text_size(12)
        .child(div().id(`${this.listId}-x`).size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(this.width).h_full()
            .child(v_virtual_list(this.listId, d.rows.length, ROW, (i) => String(i),
              (range) => d.rows.slice(range.start, range.end).map((r) => this.row(r, t, mono))).size_full())))
        .child(Scrollbar.vertical(this.listId).viewport_from_layout().absolute().inset_0());
    })();
    return v_flex().id("pr-diff").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(38).flex_none().px(12).gap(10).items_center().border_b(1).border_color(t.border)
        .child(div().w(12).flex_none().text_size(12).font_semibold().text_color(sc).tooltip(STATUS_LABEL_OF(d?.status)).child(d?.status ?? ""))
        .child(h_flex().flex_1().min_w(0).font_family(mono).text_size(12)
          .child(div().min_w(0).truncate().text_color(t.dim).child(dir))
          .child(div().flex_none().child(name)))
        .when(d && d.add > 0, (e) => e.child(div().flex_none().text_size(11.5).text_color(t.ansi2).child(`+${d.add}`)))
        .when(d && d.del > 0, (e) => e.child(div().flex_none().text_size(11.5).text_color(t.ansi1).child(`−${d.del}`)))
        .when(Boolean(d?.uncommitted), (e) => e.child(h_flex().flex_none().gap(5).items_center().text_size(11.5).text_color(t.blocked)
          .child(div().size(6).rounded_full().bg(t.blocked))
          .child(d.untracked ? "추적하지 않는 새 파일" : "커밋하지 않은 변경 포함")))
        .when(Boolean(d) && !d.uncommitted, (e) => e.child(div().flex_none().text_size(11.5).text_color(t.dim).child("커밋됨")))
        .child(h_flex().id("pr-diff-refresh").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("새로고침").accessibility_label("새로고침")
          .on_click((_e, cx) => this.load(cx)).child(svg("mods/pr-preview/refresh.svg").size(13))))
      .child(div().flex_1().min_h(0).child(body));
  }
}

function STATUS_LABEL_OF(s) {
  return STATUS_LABEL[s] ?? "";
}
