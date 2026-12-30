// mem-bar의 순수 로직: 메모리·Claude·Antigravity·Codex 사용량 파서와 포맷터. herdr·gpui 의존 없음.

export const PRESSURE = { 1: "normal", 2: "warning", 4: "critical" };
// 사용량이 이 값(%) 이상이면 빨강.
export const HOT_PERCENT = 90;

// ~/.claude/state/rate-limits.json 내용을 파싱한다. nowSec: 현재 시각(초).
// resets_at이 지난 창은 { pct: null, left: null }("--" 표시).
export function parseRate(text, nowSec) {
  const j = JSON.parse(text);
  const one = (w) => {
    if (!w || typeof w.used_percentage !== "number") return null;
    const resets = Number(w.resets_at) || 0;
    // Window already reset since the last Claude Code render: the cached % no longer applies.
    if (resets && resets <= nowSec) return { pct: null, left: null };
    return { pct: w.used_percentage, left: resets ? resets - nowSec : null };
  };
  const r = { h5: one(j.five_hour), d7: one(j.seven_day), updatedAt: Number(j.updated_at) || null, account: typeof j.account === "string" && j.account ? j.account : null };
  return r.h5 || r.d7 ? r : null;
}

// 42m · 2h 40m · 5d 7h (한 글자 단위)
export function fmtLeft(sec) {
  if (sec == null) return "";
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return h % 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${Math.floor(h / 24)}d`;
}

export const isHot = (pct) => pct >= HOT_PERCENT;
// 0..1로 자른 비율.
export const clampRatio = (x) => Math.min(1, Math.max(0, x));
// 게이지 채움 너비(px).
export const gaugeWidth = (full, ratio) => Math.round(full * ratio);
// "5%", "90%", "100%". 앞쪽 공백으로 폭을 맞추지 않는다(좌우 여백이 달라 보임).
export const fmtPct = (pct) => `${Math.round(pct)}%`;
// 고정폭 GB 필드.
export const fmtGb = (bytes) => (bytes / 1024 ** 3).toFixed(1).padStart(4);

// `sysctl -n hw.memsize vm.pagesize vm.page_pageable_internal_count kern.memorystatus_vm_pressure_level; vm_stat` 출력 파서.
// Activity Monitor의 "Memory Used": (internal - purgeable) + wired + compressed.
export function parseMem(out) {
  const [total, page, internal, level] = out.split("\n").slice(0, 4).map(Number);
  const stat = (name) => Number((out.match(new RegExp(name + ":\\s+(\\d+)")) ?? [])[1] ?? 0);
  const app = (internal - stat("Pages purgeable")) * page;
  const wired = stat("Pages wired down") * page;
  const compressed = stat("Pages occupied by compressor") * page;
  const used = app + wired + compressed;
  if (!total || !page || !Number.isFinite(used)) return null;
  return { used, total, app, wired, compressed, pressure: PRESSURE[level] ?? "unknown" };
}

// RAM 호버 툴팁: 사용/전체, 내역(앱·와이어드·압축), 메모리 압력.
export function memTooltip(m) {
  const gb = (b) => (b / 1024 ** 3).toFixed(1);
  const pct = Math.round(clampRatio(m.used / m.total) * 100);
  return [
    `메모리 사용 ${gb(m.used)} / ${gb(m.total)} GB (${pct}%)`,
    `앱 ${gb(m.app)} · 와이어드 ${gb(m.wired)} · 압축 ${gb(m.compressed)} GB`,
    `Pressure ${m.pressure}`,
  ].join("\n");
}

export function memLabel(m) {
  const ratio = clampRatio(m.used / m.total);
  return `${fmtGb(m.used)} GB (${String(Math.round(ratio * 100)).padStart(2)}%)`;
}

// 압력 글자(normal·warning·critical). 값이 바뀌어도 바 폭이 흔들리지 않게 8자로 맞춘다.
export const pressureLabel = (pressure) => pressure.padEnd(8);


// 캐시 파일이 갱신된 지 얼마나 됐는지(초 단위 나이): N초 전 · N분 전 · N시간 전 · N일 전
export function fmtAge(sec) {
  if (sec == null || !Number.isFinite(sec)) return "";
  const s = Math.floor(Math.max(0, sec));
  if (s < 60) return `${s}초 전`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 전`;
  return `${Math.floor(h / 24)}일 전`;
}

// Antigravity 그룹 id 접두어 → 바에 표시할 짧은 이름.
export const AGY_GROUP_LABEL = { gemini: "Gemini", "3p": "Claude/GPT" };

// agy가 없거나(AGY_SCRIPT가 NO_AGY 출력) 로그인하지 않았으면(sign in 안내) true. 이때는 Antigravity 묶음을 바로 숨긴다.
export const AGY_MISSING = "NO_AGY";
export function agyUnavailable(out) {
  const s = String(out ?? "");
  return s.trim() === AGY_MISSING || /sign in/i.test(s);
}

// `agy usage --json` 출력 파서. nowSec: 현재 시각(초).
// remaining_fraction(남은 비율)을 Claude와 같은 "사용률(%)"로 바꾼다.
// reset_time이 1970(아직 쓰지 않아 창이 시작되지 않음)이면 left는 null, 지났으면 { pct: null, left: null }.
// 반환: [{ id, label, d7, h5 }] (그룹 순서 유지), 읽을 그룹이 없으면 null.
export function parseAgyUsage(text, nowSec) {
  const j = JSON.parse(text);
  const groups = j?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const one = (b) => {
    if (!b || typeof b.remaining_fraction !== "number") return null;
    const resets = Math.floor((Date.parse(b.reset_time ?? "") || 0) / 1000);
    if (resets > 0 && resets <= nowSec) return { pct: null, left: null };
    return { pct: (1 - b.remaining_fraction) * 100, left: resets > 0 ? resets - nowSec : null };
  };
  const out = [];
  for (const g of groups) {
    const buckets = Array.isArray(g?.buckets) ? g.buckets : [];
    const find = (win) => buckets.find((b) => b?.window === win);
    const id = String(find("weekly")?.id ?? find("5h")?.id ?? "").replace(/-(weekly|5h)$/, "");
    const d7 = one(find("weekly")), h5 = one(find("5h"));
    if (!d7 && !h5) continue;
    out.push({ id, label: AGY_GROUP_LABEL[id] ?? String(g?.name ?? id), d7, h5 });
  }
  return out.length ? out : null;
}

// 상단 바에는 Antigravity 중 Gemini 그룹만 표시한다(Claude/GPT는 팝업에서 확인).
export function filterBarAgyGroups(groups) {
  if (!Array.isArray(groups)) return null;
  const out = groups.filter((g) => g?.id === "gemini");
  return out.length ? out : null;
}

// Claude 계정 표시 이름: 이메일이면 @ 앞부분, 없으면 설정 폴더 키(.claude → default, .claude-second → second).
export function accountLabel(account, key) {
  if (typeof account === "string" && account.trim()) {
    const s = account.trim();
    const at = s.indexOf("@");
    return at > 0 ? s.slice(0, at) : s;
  }
  const k = String(key ?? "").replace(/\.json$/, "");
  if (!k || k === ".claude") return "default";
  return k.replace(/^\.claude-/, "").replace(/^\./, "");
}

// Claude 계정별 rate-limits 배열 파서. 입력: [{ key, data, activeAccount? }] JSON 문자열.
// activeAccount 필드가 명시된 경우(null 포함) 현재 로그인된 계정과 일치할 때만 포함한다(로그아웃 또는 계정 교체 직후 옛 캐시 제외).
// 기본 계정(.claude)을 맨 앞에 두고 나머지는 키 오름차순으로 정렬한다.
export function parseClaudeAccounts(text, nowSec) {
  const arr = JSON.parse(text);
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const entry of arr) {
    if (!entry || typeof entry.data !== "object" || entry.data === null) continue;
    if ("activeAccount" in entry) {
      const active = typeof entry.activeAccount === "string" ? entry.activeAccount.trim() : "";
      if (!active) continue;
      const cached = typeof entry.data.account === "string" ? entry.data.account.trim() : "";
      if (cached && cached !== active) continue;
    }
    let parsed;
    try {
      parsed = parseRate(JSON.stringify(entry.data), nowSec);
    } catch (_e) {
      continue;
    }
    if (!parsed) continue;
    const key = String(entry.key ?? "");
    out.push({
      key,
      label: accountLabel(parsed.account, key),
      account: parsed.account,
      h5: parsed.h5,
      d7: parsed.d7,
      updatedAt: parsed.updatedAt,
    });
  }
  out.sort((a, b) => {
    const aDef = a.key === ".claude" ? 0 : 1;
    const bDef = b.key === ".claude" ? 0 : 1;
    if (aDef !== bDef) return aDef - bDef;
    return a.key.localeCompare(b.key);
  });
  return out;
}

// 상단 바용 단일 Claude 캐시(rate-limits.json)가 현재 로그인된 계정 목록에 속하는지 판별한다.
// loggedInEmails가 null/undefined(확인 불가)이면 기존대로 표시하고, 배열이면 로그인된 계정이 있을 때만 통과시킨다.
export function isClaudeRateLoggedIn(rate, loggedInEmails) {
  if (!rate) return false;
  if (!Array.isArray(loggedInEmails)) return true;
  if (loggedInEmails.length === 0) return false;
  if (!rate.account) return true;
  return loggedInEmails.includes(rate.account);
}

// Codex `account/rateLimits/read` 결과 파서.
// primary(보통 300분 = 5h), secondary(보통 10080분 = 7d)를 { h5, d7, planType, credits }로 변환한다.
export function parseCodexRateLimits(text, nowSec) {
  const j = JSON.parse(text);
  const rl = j?.result?.rateLimits ?? j?.rateLimits;
  if (!rl || typeof rl !== "object") return null;
  const one = (w) => {
    if (!w || typeof w.usedPercent !== "number") return null;
    const resets = Number(w.resetsAt) || 0;
    if (resets > 0 && resets <= nowSec) return { pct: null, left: null };
    return { pct: w.usedPercent, left: resets > 0 ? resets - nowSec : null };
  };
  const h5 = one(rl.primary);
  const d7 = one(rl.secondary);
  if (!h5 && !d7) return null;
  return {
    h5,
    d7,
    planType: typeof rl.planType === "string" && rl.planType ? rl.planType : null,
    credits: rl.credits ?? null,
  };
}

// 토큰 수 축약 포맷: 950 → "950", 12345 → "12.3K", 1234567 → "1.2M", 1234567890 → "1.2B".
export function fmtTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "--";
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(Math.round(n));
}

// 정수 천 단위 쉼표 포맷.
export function fmtCount(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "--";
  return Math.round(n).toLocaleString("en-US");
}

// 로컬 통계 JSON 파서: { claude, agy, codex } 각 항목에 { today, d7 } 구조.
export function parseLocalStats(text) {
  const j = JSON.parse(text);
  if (!j || typeof j !== "object") return null;
  return {
    claude: j.claude ?? null,
    agy: j.agy ?? null,
    codex: j.codex ?? null,
  };
}

// 아이콘 바로 아래에 툴팁 오버레이를 띄울 좌표와 말풍선 꼬리(arrowX) 위치를 계산한다.
// anchorX, anchorBottomY, winWidth는 논리 px(zoom 보정 후).
export function tooltipPosition(anchorX, anchorBottomY, winWidth, popupW, margin = 4) {
  let x = Math.round(anchorX - popupW / 2);
  if (typeof winWidth === "number" && Number.isFinite(winWidth) && winWidth > 0) {
    x = Math.min(x, Math.round(winWidth - popupW - margin));
  }
  x = Math.max(margin, x);
  const y = Math.max(0, Math.round(anchorBottomY));
  const arrowX = Math.round(Math.min(popupW - 24, Math.max(24, anchorX - x)));
  return { at: { x, y }, arrowX };
}
