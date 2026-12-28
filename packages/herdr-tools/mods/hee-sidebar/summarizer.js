// 요약 만들기와 세션 ID 복사 메뉴. 요약은 상세를 펼치거나 새로고침을 누를 때만 만든다. 진행 상태는 이 창의 메모리에만 둔다.
// 작업은 cx.spawn으로 돌아, 요청한 행을 접거나 사이드바를 좁혀도 끝까지 진행해 파일로 저장한다.

import { checking, exec, home, openOverlay, readTextFile, terminals } from "herdr";
import {
  STATE_REL, KEEP_DAYS, RUNNING_SCRIPT, PRUNE_SCRIPT, WRITE_SCRIPT, SUMMARIZE_SCRIPT, SUMMARY_SCHEMA, SYSTEM_PROMPT, USER_PROMPT, TURN_SCRIPTS,
  parseRunning, mapRunning, invertRunning, parseTurns, buildDigest, parseSummary, parseRecord, needsRun, summaryFile, makeRecord,
  summarizeError, ROW_MENU, rowMenuHeight, sessionId,
} from "./summary.js";

const SH = "/bin/sh";
const ARG0 = "hee-sidebar";
// claude 요약 호출의 제한 시간.
const SUMMARIZE_TIMEOUT_MS = 120000;

export const stateDir = () => `${home()}/${STATE_REL}`;

export class Summarizer {
  constructor() {
    this.statuses = new Map(); // address -> { state: "queued"|"running"|"done"|"failed", key, error, at }
    this.queue = []; // 기다리는 address
    this.busy = false;
  }

  status(address) {
    return this.statuses.get(address);
  }

  report(address, { state, key = null, error = null }, cx) {
    this.statuses.set(address, { state, key, error, at: Date.now() });
    cx.notify();
  }

  prune(cx) {
    cx.spawn(async () => {
      try {
        await exec(SH, ["-c", PRUNE_SCRIPT, ARG0, stateDir(), String(KEEP_DAYS)], { timeout: 10000 });
      } catch (e) {
        console.log(`hee-sidebar: prune ${e}`);
      }
    });
  }

  // 이 address의 터미널에서 어떤 세션이 돌고 있는지("도구:세션 ID"). 못 찾으면 null.
  async resolveKey(address) {
    const running = await exec(SH, ["-c", RUNNING_SCRIPT, ARG0, home()], { timeout: 8000 });
    const parsed = parseRunning(running.stdout);
    return invertRunning(mapRunning(terminals(), parsed.procs, parsed.ppid)).get(address) ?? null;
  }

  // 같은 address가 이미 기다리고 있으면 합친다. 동시 실행은 1개다.
  request(address, cx) {
    if (checking()) return;
    if (!this.queue.includes(address)) this.queue.push(address);
    this.report(address, { state: "queued" }, cx);
    this.announce(address, cx);
    this.pump(cx);
  }

  // 큐가 밀려 있어도 저장된 옛 요약을 바로 읽을 수 있도록 key를 먼저 알린다.
  announce(address, cx) {
    cx.spawn(async (cx) => {
      try {
        const key = await this.resolveKey(address);
        const entry = this.status(address);
        if (key && !entry?.key && (entry?.state === "queued" || entry?.state === "running")) {
          this.report(address, { state: entry.state, key }, cx);
        }
      } catch (e) {
        console.log(`hee-sidebar: ${e}`);
      }
    });
  }

  // 한 항목이 실패해도 큐는 멈추지 않는다.
  pump(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        while (this.queue.length > 0) {
          const address = this.queue.shift();
          try {
            this.report(address, await this.process(address, cx), cx);
          } catch (e) {
            console.log(`hee-sidebar: ${e}`);
            this.report(address, { state: "failed", key: this.status(address)?.key, error: "요약에 실패했습니다" }, cx);
          }
          // 기다리는 항목의 상태 시각을 갱신해 중단된 것으로 보이지 않게 한다.
          for (const q of this.queue) this.report(q, { state: "queued", key: this.status(q)?.key }, cx);
        }
      } finally {
        this.busy = false;
      }
    });
  }

  // 결과 상태 { state: "done"|"failed", key, error }를 돌려준다.
  async process(address, cx) {
    const key = await this.resolveKey(address);
    const fail = (error) => ({ state: "failed", key, error });
    if (!key) return fail("이 터미널의 세션을 찾지 못했습니다");
    const i = key.indexOf(":");
    const tool = key.slice(0, i);
    const id = key.slice(i + 1);
    const script = TURN_SCRIPTS[tool];
    const file = summaryFile(stateDir(), tool, id);
    if (!script || !file) return fail("이 터미널의 세션을 찾지 못했습니다");
    this.report(address, { state: "running", key }, cx);

    const out = await exec(SH, ["-c", script, ARG0, home(), id], { timeout: 30000 });
    if (out.code === 3) return fail("jq가 없습니다");
    const turns = parseTurns(out.stdout);
    if (!turns || turns.turns.length === 0) return fail("요약할 대화가 없습니다");

    let last = null;
    try {
      const text = await readTextFile(file);
      last = text ? parseRecord(text) : null;
    } catch (_e) { /* 읽을 수 없으면 요약이 없는 것으로 본다 */ }
    if (!needsRun(last, turns.mtime)) return { state: "done", key };

    const digest = buildDigest(turns.turns);
    if (!digest) return fail("요약할 대화가 없습니다");
    const started = Date.now();
    let r = null;
    try {
      r = await exec(SH, ["-c", SUMMARIZE_SCRIPT, ARG0, digest, SYSTEM_PROMPT, SUMMARY_SCHEMA, USER_PROMPT], { timeout: SUMMARIZE_TIMEOUT_MS });
    } catch (e) {
      console.log(`hee-sidebar: ${e}`);
    }
    const summary = r ? parseSummary(r.stdout) : null;
    if (!summary) return fail(summarizeError(r?.code ?? null, Date.now() - started, SUMMARIZE_TIMEOUT_MS));
    const record = makeRecord({ tool, id, title: turns.title, cwd: turns.cwd, summary, sourceMtime: turns.mtime, now: Date.now() });
    const written = await exec(SH, ["-c", WRITE_SCRIPT, ARG0, file, JSON.stringify(record)], { timeout: 10000 });
    if (written.code !== 0) return fail("요약을 저장하지 못했습니다");
    return { state: "done", key };
  }

  // 세션 ID 복사 메뉴. 세션을 모르면 열지 않는다. 메뉴는 이 mod가 props { rowMenu }로 자신을 열어 그린다.
  openMenu(address, cx) {
    cx.spawn(async () => {
      try {
        const id = sessionId(await this.resolveKey(address));
        if (!id) return;
        openOverlay({ mod: ARG0, kind: "popup", at: "pointer", width: ROW_MENU.width, height: rowMenuHeight(), props: { rowMenu: { id } } });
      } catch (e) {
        console.log(`hee-sidebar: ${e}`);
      }
    });
  }
}
