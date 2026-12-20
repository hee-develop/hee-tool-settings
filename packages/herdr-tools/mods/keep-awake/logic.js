// keep-awake의 순수 로직: caffeinate 및 pmset disablesleep(화면 닫힘 잠자기 방지) 스크립트, 상태 파서, 포맷터. herdr·gpui 의존 없음.

// 상태 파일(home() 기준). 한 줄: "<caffeinate pid> <끝나는 시각(초), 0이면 무기한> <디스플레이 꺼짐 허용 0|1> <묶인 Herdr pid, 0이면 없음> <화면 닫힘 유지 0|1>".
// 두 창(두 Herdr 프로세스)이 같은 파일을 읽으므로 어느 창에서 켜도 양쪽 버튼이 같은 상태를 보여 준다.
export const STATE_REL = "/.local/state/hee-herdr-tools/keep-awake";

// 우클릭 메뉴의 시간 선택지. seconds 0은 무기한.
export const DURATIONS = [
  { label: "1시간", seconds: 3600 },
  { label: "2시간", seconds: 7200 },
  { label: "4시간", seconds: 14400 },
  { label: "무기한", seconds: 0 },
];

// POSIX sh 단일 따옴표 이스케이프.
export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

// caffeinate 플래그: -i(유휴 잠자기 방지)는 항상, -d(디스플레이 잠자기 방지)는 허용하지 않을 때만, -t는 시간 제한이 있을 때만.
export function caffeinateArgs({ seconds, allowDisplaySleep }) {
  const args = ["-i"];
  if (!allowDisplaySleep) args.push("-d");
  if (seconds > 0) args.push("-t", String(Math.round(seconds)));
  return args;
}

const SLEEP_DISABLED_CHECK = `/usr/bin/pmset -g 2>/dev/null | grep -Eq '^[[:space:]]*SleepDisabled[[:space:]]+1([[:space:]]|$)'`;

// 화면 닫힘 잠자기 방지(pmset -a disablesleep 1)를 켜 두었을 때,
// 중지·옵션 해제·타이머 만료·Herdr 종료·시스템 종료 시 자동으로 disablesleep 0을 복구하는 감시 스크립트.
// 파일 내용은 읽기만 하고 실행하지 않으며, 복구 명령은 고정 경로의 pmset만 호출한다.
export function buildLidWatchdogScript({ pmsetCmd = "/usr/bin/pmset", useSudo = false, interval = 1 } = {}) {
  const disableCmd = useSudo ? `/usr/bin/sudo -n ${pmsetCmd} -a disablesleep 0` : `${pmsetCmd} -a disablesleep 0`;
  return `f=$1
lf="$f.lid"
cleanup() {
  if [ -f "$lf" ]; then
    cur=$(cat "$lf" 2>/dev/null || true)
    if [ -n "$cur" ] && [ "$cur" != "$$" ]; then exit 0; fi
  fi
  ${disableCmd} >/dev/null 2>&1 || true
  exit 0
}
force_cleanup() {
  ${disableCmd} >/dev/null 2>&1 || true
  exit 0
}
trap force_cleanup INT TERM HUP
check() {
  [ -f "$f" ] || return 1
  IFS=" " read -r pid until allow owner lid _ < "$f" || return 1
  [ "$lid" = "1" ] || return 1
  case "$(/bin/ps -o comm= -p "$pid" 2>/dev/null)" in *caffeinate) ;; *) return 1 ;; esac
  if [ "\${owner:-0}" -gt 1 ] 2>/dev/null && ! kill -0 "$owner" 2>/dev/null; then return 1; fi
  return 0
}
while :; do
  sleep ${interval}
  if [ -f "$lf" ]; then
    cur=$(cat "$lf" 2>/dev/null || true)
    if [ -n "$cur" ] && [ "$cur" != "$$" ]; then exit 0; fi
  fi
  check || { sleep 0.1; check; } || break
done
cleanup`;
}

const USER_LID_WATCHDOG = buildLidWatchdogScript({ useSudo: true });
const ROOT_LID_WATCHDOG = buildLidWatchdogScript({ useSudo: false });

// 관리자 권한(osascript)으로 실행할 명령: disablesleep 1 적용 후 root 감시 프로세스를 분리 실행하고 pid를 출력한다.
export function buildRootEnableCommand(stateFile) {
  return `/usr/bin/pmset -a disablesleep 1 || exit 1; /bin/sh -c ${shellQuote(ROOT_LID_WATCHDOG)} keep-awake-lid ${shellQuote(stateFile)} </dev/null >/dev/null 2>&1 & echo $!`;
}

// sh -c START keep-awake <상태 파일> <초> <디스플레이 허용 0|1> <화면 닫힘 유지 0|1> <caffeinate 플래그...>
// 새 caffeinate를 먼저 띄우고 상태 파일을 원자적으로 교체한 뒤 이전 caffeinate를 끈다(재시작 중 감시 프로세스 오판 방지).
// 부모 프로세스를 거슬러 올라가 Herdr 앱을 찾으면 -w로 묶어 Herdr가 끝날 때 함께 끝나게 한다(못 찾으면 -t 또는 직접 끄기까지 유지).
export const START_SCRIPT = `f=$1; secs=$2; allow=$3; lid=$4; shift 4
mkdir -p "$(dirname "$f")"
old=""
if [ -f "$f" ]; then old=$(cut -d' ' -f1 "$f"); fi
owner=$PPID
while [ "\${owner:-1}" -gt 1 ]; do
  case "$(/bin/ps -o comm= -p "$owner" 2>/dev/null)" in */Herdr|Herdr) break ;; esac
  owner=$(/bin/ps -o ppid= -p "$owner" 2>/dev/null | tr -d ' ')
done
if [ "\${owner:-1}" -gt 1 ]; then set -- "$@" -w "$owner"; else owner=0; fi
/usr/bin/caffeinate "$@" </dev/null >/dev/null 2>&1 &
pid=$!
now=$(date +%s)
until=0
if [ "$secs" -gt 0 ]; then until=$((now + secs)); fi
printf '%s %s %s %s %s\\n' "$pid" "$until" "$allow" "$owner" "$lid" > "$f.tmp" && mv "$f.tmp" "$f"
if [ -n "$old" ] && [ "$old" != "$pid" ]; then
  case "$(/bin/ps -o comm= -p "$old" 2>/dev/null)" in *caffeinate) kill "$old" 2>/dev/null || true ;; esac
fi
echo "$pid"`;

// sh -c SET_LID_FLAG keep-awake <상태 파일> <0|1>: caffeinate를 재시작하지 않고 상태 파일의 화면 닫힘 유지 플래그만 원자적으로 갱신.
export const SET_LID_FLAG_SCRIPT = `f=$1; lid=$2
[ -f "$f" ] || exit 0
IFS=" " read -r pid until allow owner _ < "$f" || exit 0
[ -n "$pid" ] || exit 0
printf '%s %s %s %s %s\\n' "$pid" "\${until:-0}" "\${allow:-0}" "\${owner:-0}" "$lid" > "$f.tmp" && mv "$f.tmp" "$f"`;

// sh -c ENABLE_LID keep-awake <상태 파일> <root 실행 명령>
// 1) 이미 SleepDisabled=1이고 감시 프로세스가 살아 있으면 권한 창 없이 통과
// 2) 비밀번호 없는 sudo가 설정돼 있으면 즉시 실행 + 사용자 공간 감시 프로세스 실행
// 3) 기본 경로: macOS 관리자 인증 창(Touch ID / 암호)으로 disablesleep 1 + root 감시 프로세스 실행
export const ENABLE_LID_SCRIPT = `f=$1; cmd=$2; lf="$f.lid"
mkdir -p "$(dirname "$lf")"
if ${SLEEP_DISABLED_CHECK}; then
  if [ -f "$lf" ]; then
    wpid=$(cat "$lf" 2>/dev/null || true)
    case "$(/bin/ps -o args= -p "$wpid" 2>/dev/null)" in *keep-awake-lid*) exit 0 ;; esac
  fi
fi
if /usr/bin/sudo -n /usr/bin/pmset -a disablesleep 1 >/dev/null 2>&1; then
  /bin/sh -c ${shellQuote(USER_LID_WATCHDOG)} keep-awake-lid "$f" </dev/null >/dev/null 2>&1 &
  wpid=$!
  printf '%s\\n' "$wpid" > "$lf.tmp" && mv "$lf.tmp" "$lf"
  exit 0
fi
wpid=$(/usr/bin/osascript -e 'on run argv' -e 'do shell script (item 1 of argv) with administrator privileges' -e 'end run' -- "$cmd") || exit 1
wpid=$(printf '%s' "$wpid" | tr -d '[:space:]')
if [ -n "$wpid" ]; then
  printf '%s\\n' "$wpid" > "$lf.tmp" && mv "$lf.tmp" "$lf"
fi`;

// disablesleep 0 복구 공통 본문:
// 이미 꺼져 있으면 즉시 종료 -> 비밀번호 없는 sudo 시도 -> 살아 있는 감시 프로세스 복구 대기(최대 2.5초, 암호 창 없음) -> osascript 폴백.
const DISABLE_LID_BODY = `lf="$f.lid"
is_disabled() {
  ${SLEEP_DISABLED_CHECK}
}
if ! is_disabled; then
  rm -f "$lf"
  exit 0
fi
if /usr/bin/sudo -n /usr/bin/pmset -a disablesleep 0 >/dev/null 2>&1; then
  rm -f "$lf"
  exit 0
fi
if [ -f "$lf" ]; then
  wpid=$(cat "$lf" 2>/dev/null || true)
  case "$(/bin/ps -o args= -p "$wpid" 2>/dev/null)" in
    *keep-awake-lid*)
      i=0
      while [ "$i" -lt 25 ]; do
        sleep 0.1
        if ! is_disabled; then
          rm -f "$lf"
          exit 0
        fi
        i=$((i + 1))
      done
      ;;
  esac
fi
/usr/bin/osascript -e 'do shell script "/usr/bin/pmset -a disablesleep 0" with administrator privileges' >/dev/null || exit 1
rm -f "$lf"`;

// sh -c DISABLE_LID keep-awake <상태 파일>
export const DISABLE_LID_SCRIPT = `f=$1
${DISABLE_LID_BODY}`;

// sh -c STOP keep-awake <상태 파일>: caffeinate를 끄고 상태 파일을 지운 뒤 disablesleep도 0으로 복구한다.
export const STOP_SCRIPT = `f=$1
if [ -f "$f" ]; then
  old=$(cut -d' ' -f1 "$f")
  case "$(/bin/ps -o comm= -p "$old" 2>/dev/null)" in *caffeinate) kill "$old" 2>/dev/null || true ;; esac
fi
rm -f "$f"
${DISABLE_LID_BODY}`;

// sh -c STATUS keep-awake <상태 파일>:
// 1줄: 상태 파일 내용(없으면 빈 줄)
// 2줄: 상태 파일 pid의 현재 프로세스 이름(없으면 빈 줄)
// 3줄: pmset -g 기준 SleepDisabled 상태(1 또는 0)
export const STATUS_SCRIPT = `f=$1
line=""
comm=""
if [ -f "$f" ]; then
  IFS= read -r line < "$f" || true
  pid=\${line%% *}
  if [ -n "$pid" ]; then
    comm=$(/bin/ps -o comm= -p "$pid" 2>/dev/null || true)
  fi
fi
sleep_disabled=0
if ${SLEEP_DISABLED_CHECK}; then
  sleep_disabled=1
fi
printf '%s\\n%s\\n%s\\n' "$line" "$comm" "$sleep_disabled"`;

// STATUS 출력 파서.
// caffeinate가 살아 있거나 시스템 SleepDisabled=1이면 활성 상태 객체, 둘 다 꺼져 있으면 null.
// caffeinate가 없는데 SleepDisabled=1만 남아 있으면(재부팅·비정상 종료·외부 pmset 실행) pid: null, sleepDisabled: true로 보고해 끌 수 있게 한다.
export function parseStatus(out, nowSec) {
  const [line = "", comm = "", sleepDisabledRaw = "0"] = String(out ?? "").split("\n");
  const sleepDisabled = sleepDisabledRaw.trim() === "1";
  const [pid, until, allow] = line.trim().split(/\s+/).map(Number);
  const validPid = Number.isInteger(pid) && pid > 0 && /(^|\/)caffeinate$/.test(comm.trim());
  const end = validPid && Number.isFinite(until) && until > 0 ? until : null;
  const alive = validPid && (end == null || end > nowSec);
  if (!alive && !sleepDisabled) return null;
  if (!alive) {
    return { pid: null, until: null, left: null, allowDisplaySleep: false, sleepDisabled: true };
  }
  return {
    pid,
    until: end,
    left: end != null ? end - nowSec : null,
    allowDisplaySleep: allow === 1,
    sleepDisabled,
  };
}

// 남은 시간: 무기한 "∞", 그 외 분 단위 올림으로 "42m", "1h", "2h 40m". 0초 이하는 "0m".
export function fmtRemain(left) {
  if (left == null) return "∞";
  const m = Math.ceil(Math.max(0, left) / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

// 버튼 툴팁과 메뉴 머리말에 쓰는 상태 문장.
export function statusLabel(state) {
  if (!state) return "잠자기 방지 꺼짐";
  if (state.pid == null && state.sleepDisabled) return "화면 닫힘 잠자기 방지 켜짐";
  const base = state.until == null ? "잠자기 방지 켜짐 · 무기한" : `잠자기 방지 켜짐 · ${fmtRemain(state.left)} 남음`;
  return state.sleepDisabled ? `${base} · 닫힘 유지` : base;
}

// 디스플레이 옵션을 바꿀 때 다시 시작할 길이: 남은 시간을 이어 가고, 무기한은 무기한(0).
export function restartSeconds(state) {
  return state?.left != null ? Math.max(1, Math.round(state.left)) : 0;
}

// "지금 화면 끄기": 잠자기 방지 상태와 상관없이 디스플레이만 바로 재운다(관리자 권한 불필요).
export const DISPLAY_SLEEP_NOW = ["/usr/bin/pmset", ["displaysleepnow"]];

// 메뉴 팝업 크기(px): 바깥 여백 + 머리말 + 시간 선택지 + 구분선 + 디스플레이 옵션 + 화면 닫힘 옵션 + "지금 화면 끄기" (+ 켜져 있으면 "잠자기 방지 끄기").
export const MENU = { width: 224, pad: 6, header: 22, item: 26, divider: 9 };
export function menuHeight(active) {
  return MENU.pad * 2 + MENU.header + MENU.item * DURATIONS.length + MENU.divider + MENU.item * (active ? 4 : 3);
}
