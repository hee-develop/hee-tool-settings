// 오른쪽 패널의 PR 탭: 머리줄, PR 본문 초안, 변경 파일 목록. 파일을 누르면 왼쪽 작업 영역의 diff 탭(diff.js)이 열린다.
// 보이는 동안에만 git을 실행하고 폴더를 감시한다(숨겨지면 감시를 취소한다).
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { checking, focused, layout, panes, run, setShared, shared, spaces, theme, watchFolder, window } from "herdr";
import { FORCE_VISIBLE_KEY, GEN_KEY, diffKey, assembleBody, fmtAgo, isBlockShown, isGenerating, splitPath } from "./logic.js";
import { generateDraft, loadRepo, readCache } from "./repo.js";

// 우측 패널 탭의 레이아웃 블록 id.
const PANEL_BLOCK = "pr";
const MAX_ROWS = 400;
const FS = { title: 11.5, branch: 12.5, meta: 12, section: 12.5, body: 13, row: 12.5, button: 12, empty: 13, status: 11.5 };

// 폴더 감시 이벤트가 목록을 다시 읽을 만한 것인가: .git 안의 객체·로그·잠금 파일 변화는 무시한다.
function relevantChange(paths, root) {
  if (!Array.isArray(paths) || paths.length === 0) return true;
  return paths.some((p) => {
    if (p === root || p === "") return true;
    return !/\/\.git\/(objects|logs|lfs|hooks|info|fsmonitor)|\.lock$|\/node_modules\//.test(p);
  });
}

export class Panel {
  init(_cx) {
    this.cwd = null; // 따라가는 폴더(포커스된 터미널의 폴더)
    this.root = null; // 그 폴더의 저장소 루트
    this.repo = null; // loadRepo 결과, 또는 { status: "nogit" | "loading" }
    this.draft = { state: "idle" }; // idle | generating | done | error
    this.shown = false;
    this.seq = 0; // 목록 읽기 세대(늦게 도착한 결과 버림)
    this.wid = 0; // 감시 세대
    this.watch = null;
    this.generating = new Set(); // 이 copy가 생성 중인 root
  }

  dispose() {
    this.stopWatch();
  }

  // ---------------------------------------------------------------------------
  // 보임·대상 추적

  visibleNow() {
    return (Boolean(window()?.visible) || shared(FORCE_VISIBLE_KEY) === true) && isBlockShown(layout(), PANEL_BLOCK);
  }

  // 따라갈 폴더: 포커스된 터미널의 폴더. 포커스가 mod 패널·diff 탭이면 마지막 폴더를 유지하고, 없으면 현재 space의 폴더.
  pickCwd() {
    const f = focused();
    if (f?.cwd) return f.cwd;
    if (this.cwd) return this.cwd;
    const sp = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active);
    return sp && !sp.machine && sp.folder ? sp.folder : null;
  }

  // render마다 부른다: 보임이 바뀌거나 폴더가 바뀔 때만 일을 시작한다.
  track(cx) {
    if (checking()) return;
    const shown = this.visibleNow();
    if (!shown) {
      if (this.shown) {
        this.shown = false;
        this.stopWatch();
      }
      return;
    }
    const cwd = this.pickCwd();
    if (!this.shown) {
      this.shown = true;
      this.cwd = cwd;
      this.reload(cx, true);
    } else if (cwd !== this.cwd) {
      // 같은 저장소 안에서 폴더만 바뀐 것은 초안을 다시 만들지 않는다(저장소가 바뀌면 reload가 알아챈다).
      this.cwd = cwd;
      this.reload(cx, false);
    } else if (this.draft.state === "generating" && this.draft.external && this.root && !isGenerating(shared(GEN_KEY), this.root, Date.now())) {
      // 다른 copy가 만들던 초안이 끝났다: 캐시에서 읽는다.
      this.draft = { state: "idle" };
      this.ensureDraft(cx, this.repo, false);
    }
  }

  // ---------------------------------------------------------------------------
  // 저장소 읽기

  // auto: 보이게 되었거나 폴더가 바뀐 때(초안 자동 생성 대상). 아니면 감시·새로고침에 의한 갱신.
  reload(cx, auto) {
    const id = ++this.seq;
    cx.spawn(async (cx) => {
      let repo;
      try {
        repo = await loadRepo(this.cwd);
      } catch (e) {
        // 제한 시간 초과 등: 이유를 화면에 보여 주고 새로고침 버튼으로 다시 시도하게 한다.
        const msg = String(e?.message ?? e);
        repo = { status: "error", root: this.root, reason: /time|longer than/i.test(msg) ? "git을 읽는 데 시간이 너무 오래 걸립니다(20초 초과)." : msg.slice(0, 200) };
      }
      if (id !== this.seq) return;
      const root = repo.root ?? null;
      const changed = root !== this.root;
      if (changed) {
        this.root = root;
        this.draft = { state: "idle" };
      }
      this.repo = repo;
      cx.notify();
      if (!root) {
        this.stopWatch();
        return;
      }
      this.startWatch(cx, root);
      if (repo.status === "ok" && (auto || changed)) this.ensureDraft(cx, repo, false);
    });
  }

  // ---------------------------------------------------------------------------
  // 폴더 감시

  startWatch(cx, root) {
    if (this.watchRoot === root && this.watch) return;
    this.stopWatch();
    this.watchRoot = root;
    const id = ++this.wid;
    cx.spawn(async (cx) => {
      for (;;) {
        const w = watchFolder(root);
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
        if (relevantChange(paths, root)) this.reload(cx, false);
      }
    });
  }

  stopWatch() {
    this.wid++;
    this.watchRoot = null;
    try {
      this.watch?.cancel?.();
    } catch (_e) { /* 이미 끝난 감시 */ }
    this.watch = null;
  }

  // ---------------------------------------------------------------------------
  // 초안

  // 캐시의 diffHash가 지금과 같으면 그대로 쓰고, 아니면(force이거나 캐시가 낡았으면) 만든다.
  ensureDraft(cx, repo, force) {
    if (!repo || repo.status !== "ok" || !repo.hash) return;
    const root = repo.root;
    cx.spawn(async (cx) => {
      if (!force) {
        const cache = await readCache(root);
        if (this.root !== root) return;
        if (cache && cache.diffHash === repo.hash) {
          this.draft = { state: "done", draft: cache.draft, hash: cache.diffHash, createdAt: cache.createdAt };
          cx.notify();
          return;
        }
        if (this.generating.has(root)) return;
        if (isGenerating(shared(GEN_KEY), root, Date.now())) {
          this.draft = { state: "generating", external: true };
          cx.notify();
          return;
        }
      }
      this.generate(cx, repo);
    });
  }

  generate(cx, repo) {
    const root = repo.root;
    if (this.generating.has(root)) return;
    this.generating.add(root);
    const mark = (on) => {
      const gen = { ...(shared(GEN_KEY) ?? {}) };
      if (on) gen[root] = Date.now();
      else delete gen[root];
      setShared(GEN_KEY, gen);
    };
    mark(true);
    if (this.root === root) this.draft = { state: "generating", startedAt: Date.now() };
    cx.notify();
    cx.spawn(async (cx) => {
      let res;
      try {
        res = await generateDraft(repo);
      } catch (e) {
        res = { error: String(e?.message ?? e).slice(0, 200) };
      }
      this.generating.delete(root);
      mark(false);
      if (this.root !== root) return; // 패널이 다른 저장소를 보고 있다. 결과는 캐시에 저장됐다.
      this.draft = res.draft
        ? { state: "done", draft: res.draft, hash: repo.hash, createdAt: Date.now() }
        : { state: "error", message: res.error };
      cx.notify();
    });
  }

  // ---------------------------------------------------------------------------
  // diff 탭 열기

  // 이 space에 이미 pr-preview diff 탭이 있으면 그 탭이 shared 상태를 보고 내용을 바꾸고 포커스만 옮긴다. 없으면 새 탭.
  openDiff(file) {
    const repo = this.repo;
    if (!repo?.root) return;
    const spec = { root: repo.root, base: repo.mb, path: file.path, ...(file.oldPath ? { oldPath: file.oldPath } : {}) };
    const f = focused();
    const space = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active);
    const name = splitPath(file.path).name;
    const tabIds = new Set((space?.tabs ?? []).map((t) => t.id));
    const existing = panes().find((p) => p.mod === "pr-preview" && tabIds.has(p.tab));
    if (existing && space) {
      setShared(diffKey(space.id), { ...spec, at: Date.now() });
      run("tab.rename", { id: existing.tab, name });
      run("tab.select", { id: existing.tab });
      return;
    }
    if (space) setShared(diffKey(space.id), { ...spec, at: Date.now() });
    run("tab.new", { name, mod: "pr-preview", props: { diff: true, ...spec } });
  }

  // ---------------------------------------------------------------------------
  // 그리기

  smallButton(t, id, label, action, tip) {
    return h_flex().id(id).h(22).px(8).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
      .text_size(FS.button).text_color(t.foreground).bg(t.raised)
      .hover((s) => s.bg(t.hover)).tooltip(tip ?? label).accessibility_label(label)
      .on_click(action).child(label);
  }

  message(t, text, color) {
    return div().px(12).py(10).text_size(FS.empty).line_height("20px").text_color(color ?? t.dim).child(text);
  }

  header(t) {
    const refresh = h_flex().id("pr-refresh").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("새로고침").accessibility_label("새로고침")
      .on_click((_e, cx) => this.reload(cx, false))
      .child(svg("mods/pr-preview/refresh.svg").size(14));
    return h_flex().h(32).flex_none().px(8).items_center().justify_between().text_size(FS.title).font_medium().text_color(t.dim)
      .child("PR")
      .child(refresh);
  }

  summary(t, repo) {
    const tot = repo.totals;
    return v_flex().px(12).pb(8).gap(3)
      .child(h_flex().gap(6).items_center().min_w(0).text_size(FS.branch)
        .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).tooltip(repo.branch).child(repo.branch))
        .child(div().flex_none().text_color(t.dim).child("→"))
        .child(div().min_w(0).truncate().text_color(t.muted).tooltip(repo.baseRef ?? repo.base).child(repo.base)))
      .child(h_flex().gap(10).items_center().text_size(FS.meta).text_color(t.muted)
        .child(`커밋 ${repo.commits}`)
        .child(`파일 ${tot.files}`)
        .child(div().text_color(t.ansi2).child(`+${tot.add}`))
        .child(div().text_color(t.ansi1).child(`−${tot.del}`)))
      .when(repo.dirtyCount > 0, (el) => el.child(h_flex().gap(6).items_center().text_size(FS.meta).text_color(t.blocked)
        .child(div().size(6).rounded_full().flex_none().bg(t.blocked))
        .child(`커밋하지 않은 변경이 있는 파일 ${repo.dirtyCount}개`)));
  }

  sectionHead(t, title, trailing) {
    return h_flex().px(12).pt(10).pb(4).gap(8).items_center().justify_between()
      .child(div().text_size(FS.section).font_semibold().text_color(t.dim).child(title))
      .when(Boolean(trailing), (el) => el.child(trailing));
  }

  draftSection(t, repo) {
    const d = this.draft;
    const regen = (id) => this.smallButton(t, id, "다시 만들기", (_e, cx) => this.generate(cx, repo), "현재 변경으로 본문을 다시 만듭니다");
    const parts = [];
    if (d.state === "generating") {
      parts.push(this.sectionHead(t, "PR 본문 초안"));
      parts.push(h_flex().px(12).py(8).gap(8).items_center().text_size(FS.empty).text_color(t.muted)
        .child(svg("mods/workspace-chrome/spinner.svg").size(14).flex_none().text_color(t.working).spin(900))
        .child("PR 본문 초안을 만드는 중입니다…"));
    } else if (d.state === "error") {
      parts.push(this.sectionHead(t, "PR 본문 초안", regen("pr-regen")));
      parts.push(this.message(t, `초안을 만들지 못했습니다. ${d.message ?? ""}`, t.blocked));
    } else if (d.state === "done") {
      const stale = Boolean(repo.hash) && d.hash !== repo.hash;
      parts.push(this.sectionHead(t, `PR 본문 초안 · ${fmtAgo(Date.now() - d.createdAt)}`, regen("pr-regen")));
      if (stale) {
        parts.push(h_flex().mx(12).mb(6).px(10).py(6).gap(8).items_center().rounded(6).bg(t.raised)
          .child(div().size(6).rounded_full().flex_none().bg(t.blocked))
          .child(div().flex_1().min_w(0).text_size(FS.meta).line_height("18px").text_color(t.foreground).child("초안을 만든 뒤 변경이 있습니다")));
      }
      parts.push(div().px(12).pb(4).child(TextView.markdown("pr-draft", assembleBody(d.draft)).selectable(true).text_size(FS.body)));
    } else {
      parts.push(this.sectionHead(t, "PR 본문 초안"));
      parts.push(this.message(t, "초안을 준비하는 중입니다…"));
    }
    return v_flex().children(parts);
  }

  fileRow(t, f) {
    const { dir, name } = splitPath(f.path);
    const color = f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "R" ? t.accent : t.blocked;
    return h_flex().id(`pr-f-${f.path}`).mx(4).px(8).h(26).gap(8).items_center().rounded(6).cursor_pointer().flex_none()
      .hover((s) => s.bg(t.hover))
      .tooltip(f.oldPath ? `${f.oldPath} → ${f.path}` : f.path)
      .on_click(() => this.openDiff(f))
      .child(div().w(12).flex_none().text_size(FS.status).font_semibold().text_color(color).child(f.status))
      .child(h_flex().flex_1().min_w(0).text_size(FS.row)
        .child(div().min_w(0).flex_shrink(1).truncate().text_color(t.dim).child(dir))
        .child(div().flex_none().text_color(t.foreground).child(name)))
      .when(f.binary, (el) => el.child(div().flex_none().text_size(FS.status).text_color(t.dim).child("바이너리")))
      .when(!f.binary && f.add > 0, (el) => el.child(div().flex_none().text_size(FS.status).text_color(t.ansi2).child(`+${f.add}`)))
      .when(!f.binary && f.del > 0, (el) => el.child(div().flex_none().text_size(FS.status).text_color(t.ansi1).child(`−${f.del}`)))
      .child(div().size(7).rounded_full().flex_none().when(f.uncommitted, (el) => el.bg(t.blocked).tooltip("커밋하지 않은 변경")));
  }

  fileSection(t, repo) {
    const shown = repo.files.slice(0, MAX_ROWS);
    return v_flex().pb(10)
      .child(this.sectionHead(t, `변경 파일 ${repo.files.length}`))
      .children(shown.map((f) => this.fileRow(t, f)))
      .when(repo.files.length > shown.length, (el) => el.child(this.message(t, `… 외 ${repo.files.length - shown.length}개 파일은 표시하지 않습니다.`)));
  }

  render(cx) {
    this.track(cx);
    const t = theme();
    const repo = this.repo;
    let body;
    if (!repo || repo.status === "loading") {
      body = [this.message(t, this.shown || !repo ? "불러오는 중입니다…" : "")];
    } else if (repo.status === "nogit") {
      body = [this.message(t, "git 저장소가 아닙니다. 터미널을 git 저장소 폴더로 옮기면 따라갑니다.")];
    } else if (repo.status === "nobase") {
      body = [this.message(t, repo.reason ?? "비교할 기준 브랜치가 없습니다.")];
    } else if (repo.status === "error") {
      body = [this.message(t, `저장소를 읽지 못했습니다. ${repo.reason ?? ""}`, t.blocked)];
    } else if (repo.status === "empty") {
      body = [this.summary(t, repo), this.message(t, `${repo.base}와 비교해 바뀐 것이 없습니다.`)];
    } else {
      body = [this.summary(t, repo), this.draftSection(t, repo), this.fileSection(t, repo)];
    }
    return v_flex().id("pr-root").size_full().min_h(0).text_size(13)
      .child(this.header(t))
      .child(v_flex().id("pr-scroll").flex_1().min_h(0).overflow_y_scrollbar().mode("hover").children(body));
  }
}
