// keep-awake의 순수 로직: caffeinate 및 pmset disablesleep(화면 닫힘 잠자기 방지) 스크립트, 상태 파서, 포맷터. herdr·gpui 의존 없음.

// 상태 파일(home() 기준). 한 줄: "<caffeinate pid> <끝나는 시각(초), 0이면 무기한> <디스플레이 꺼짐 허용 0|1> <묶인 Herdr pid, 0이면 없음> <화면 닫힘 방지 0|1>".
// 두 창(두 Herdr 프로세스)이 같은 파일을 읽으므로 어느 창에서 켜도 양쪽 버튼이 같은 상태를 보여 준다.
export const STATE_REL = "/.local/state/hee-herdr-tools/keep-awake";

// 우클릭 메뉴의 시간 선택지. seconds 0은 무기한.
export const DURATIONS = [
  { label: "30분", seconds: 1800 },
  { label: "1시간", seconds: 3600 },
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

const PMSET = "/usr/bin/pmset";
const SUDO = "/usr/bin/sudo";
const OSASCRIPT = "/usr/bin/osascript";

// "암호 없이 쓰기" 등록 파일. 이 파일의 존재로 등록 여부를 판단한다.
export const SUDOERS_FILE = "/etc/sudoers.d/hee-herdr-keep-awake";
// 배터리로 동작 중이고 잔량이 이 값(%) 이하면 화면 닫힘 잠자기 방지를 일시 해제하고, 벗어나면(충전·전원 연결) 다시 켠다.
export const LID_BATTERY_MIN = 20;
// ENABLE_LID가 배터리 부족으로 일시 해제 상태에서 시작했을 때의 종료 코드. 감시 프로세스는 떠 있다.
export const EXIT_LOW_BATTERY = 3;

// macOS 관리자 인증 창으로 셸 명령 하나를 실행한다: exec(ADMIN_OSASCRIPT[0], [...ADMIN_OSASCRIPT[1], 명령])
export const ADMIN_OSASCRIPT = [OSASCRIPT, ["-e", "on run argv", "-e", "do shell script (item 1 of argv) with administrator privileges", "-e", "end run", "--"]];
const ADMIN_SH = ADMIN_OSASCRIPT[1].map((a) => (a.startsWith("-") ? a : `'${a}'`)).join(" ");

const sleepDisabledCheck = (pmsetCmd = PMSET) => `${pmsetCmd} -g 2>/dev/null | grep -Eq '^[[:space:]]*SleepDisabled[[:space:]]+1([[:space:]]|$)'`;
const SLEEP_DISABLED_CHECK = sleepDisabledCheck();

// 셸 함수 low_battery: 배터리 전원이고 내장 배터리가 임계값 이하일 때만 참. 출력을 못 읽거나 배터리가 없으면 거짓.
const lowBatteryFunction = (pmsetCmd) => `low_battery() {
  batt=$(${pmsetCmd} -g batt 2>/dev/null) || return 1
  case "$batt" in *"'Battery Power'"*) ;; *) return 1 ;; esac
  pct=$(printf '%s\\n' "$batt" | sed -n '/InternalBattery/s/.*[^0-9]\\([0-9][0-9]*\\)%.*/\\1/p' | head -n 1)
  [ -n "$pct" ] && [ "$pct" -le ${LID_BATTERY_MIN} ]
}`;

// 화면 닫힘 잠자기 방지(pmset -a disablesleep 1)를 켜 두었을 때,
// 중지·타이머 만료·Herdr 종료·시스템 종료 시 자동으로 disablesleep 0을 복구하고 끝나는 감시 스크립트.
// 배터리가 부족하면 끝나지 않고 disablesleep 0으로 일시 해제한 채 기다렸다가, 부족하지 않게 되면 disablesleep 1로 되돌린다.
// 인자: <상태 파일> <일시 해제 상태로 시작하는지 0|1>.
// 파일 내용은 읽기만 하고 실행하지 않으며, 복구 명령은 고정 경로의 pmset만 호출한다.
// sudo의 -k(명령과 함께 사용)는 캐시된 인증을 무시한다. NOPASSWD로 허용된 경우에만 성공해야 나중의 복구도 성공한다.
export function buildLidWatchdogScript({ pmsetCmd = PMSET, sudoCmd = SUDO, useSudo = false, interval = 1, batteryInterval = 30 } = {}) {
  const setCmd = `${useSudo ? `${sudoCmd} -k -n ` : ""}${pmsetCmd} -a disablesleep`;
  const disableCmd = `${setCmd} 0`;
  const enableCmd = `${setCmd} 1`;
  const batteryTicks = Math.max(1, Math.round(batteryInterval / interval));
  return `f=$1; paused=\${2:-0}
lf="$f.lid"
# 시작할 때 이미 있던 pid는 이전 감시 프로세스의 것이다. 새 pid가 늦게 기록돼도 교체로 보지 않는다.
prev=$(cat "$lf" 2>/dev/null || true)
replaced() {
  [ -f "$lf" ] || return 1
  cur=$(cat "$lf" 2>/dev/null || true)
  [ -n "$cur" ] && [ "$cur" != "$$" ] && [ "$cur" != "$prev" ]
}
cleanup() {
  if replaced; then exit 0; fi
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
${lowBatteryFunction(pmsetCmd)}
tick=0
while :; do
  sleep ${interval}
  if replaced; then exit 0; fi
  check || { sleep 0.1; check; } || break
  tick=$((tick + 1))
  if [ "$tick" -ge ${batteryTicks} ]; then
    tick=0
    if low_battery; then
      if [ "$paused" = 0 ] && ${disableCmd} >/dev/null 2>&1; then paused=1; fi
    elif [ "$paused" = 1 ] && ${enableCmd} >/dev/null 2>&1; then
      paused=0
    fi
  fi
done
cleanup`;
}

const ROOT_LID_WATCHDOG = buildLidWatchdogScript({ useSudo: false });

// 관리자 권한(osascript)으로 실행할 명령: disablesleep 1(배터리 부족이면 0) 적용 후 root 감시 프로세스를 분리 실행하고 pid를 출력한다.
export function buildRootEnableCommand(stateFile) {
  return `${lowBatteryFunction(PMSET)}
paused=0; if low_battery; then paused=1; fi
${PMSET} -a disablesleep $((1 - paused)) || exit 1; /bin/sh -c ${shellQuote(ROOT_LID_WATCHDOG)} keep-awake-lid ${shellQuote(stateFile)} "$paused" </dev/null >/dev/null 2>&1 & echo $!`;
}

// 부모 프로세스를 거슬러 올라가 찾은 Herdr 앱의 pid를 owner에 둔다(못 찾으면 1 이하 또는 빈 값).
const FIND_OWNER = `owner=$PPID
while [ "\${owner:-1}" -gt 1 ]; do
  case "$(/bin/ps -o comm= -p "$owner" 2>/dev/null)" in */Herdr|Herdr) break ;; esac
  owner=$(/bin/ps -o ppid= -p "$owner" 2>/dev/null | tr -d ' ')
done`;

// sh -c START keep-awake <상태 파일> <초> <디스플레이 허용 0|1> <화면 닫힘 방지 0|1> <caffeinate 플래그...>
// 새 caffeinate를 먼저 띄우고 상태 파일을 원자적으로 교체한 뒤 이전 caffeinate를 끈다(재시작 중 감시 프로세스 오판 방지).
// 부모 프로세스를 거슬러 올라가 Herdr 앱을 찾으면 -w로 묶어 Herdr가 끝날 때 함께 끝나게 한다(못 찾으면 -t 또는 직접 끄기까지 유지).
export const START_SCRIPT = `f=$1; secs=$2; allow=$3; lid=$4; shift 4
mkdir -p "$(dirname "$f")"
old=""
if [ -f "$f" ]; then old=$(cut -d' ' -f1 "$f"); fi
${FIND_OWNER}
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

// sh -c SET_LID_FLAG keep-awake <상태 파일> <0|1>: caffeinate를 재시작하지 않고 상태 파일의 화면 닫힘 방지 플래그만 원자적으로 갱신.
export const SET_LID_FLAG_SCRIPT = `f=$1; lid=$2
[ -f "$f" ] || exit 0
IFS=" " read -r pid until allow owner _ < "$f" || exit 0
[ -n "$pid" ] || exit 0
printf '%s %s %s %s %s\\n' "$pid" "\${until:-0}" "\${allow:-0}" "\${owner:-0}" "$lid" > "$f.tmp" && mv "$f.tmp" "$f"`;

// sh -c ENABLE_LID keep-awake <상태 파일> <root 실행 명령>
// 1) 감시 프로세스가 살아 있고 SleepDisabled=1이거나 배터리 부족으로 일시 해제 중이면 권한 창 없이 종료
// 2) 배터리가 부족하면 disablesleep 0인 일시 해제 상태로 감시 프로세스를 띄우고 EXIT_LOW_BATTERY로 종료
// 3) "암호 없이 쓰기"가 등록돼 있으면 즉시 실행 + 사용자 공간 감시 프로세스 실행
// 4) 기본 경로: macOS 관리자 인증 창(Touch ID / 암호)으로 disablesleep 적용 + root 감시 프로세스 실행
// 옛 .lid는 새 감시 프로세스를 띄우기 전에 지운다. 남아 있으면 새 감시 프로세스가 자기가 교체된 줄 알고 복구 없이 끝난다.
export function buildEnableLidScript({ pmsetCmd = PMSET, sudoCmd = SUDO, osascriptCmd = OSASCRIPT, interval = 1, batteryInterval = 30 } = {}) {
  const watchdog = buildLidWatchdogScript({ pmsetCmd, sudoCmd, useSudo: true, interval, batteryInterval });
  return `f=$1; cmd=$2; lf="$f.lid"
mkdir -p "$(dirname "$lf")"
${lowBatteryFunction(pmsetCmd)}
paused=0; code=0
if low_battery; then paused=1; code=${EXIT_LOW_BATTERY}; fi
if [ -f "$lf" ]; then
  wpid=$(cat "$lf" 2>/dev/null || true)
  case "$(/bin/ps -o args= -p "$wpid" 2>/dev/null)" in
    *keep-awake-lid*)
      if ${sleepDisabledCheck(pmsetCmd)}; then exit 0; fi
      if [ "$paused" = 1 ]; then exit "$code"; fi
      ;;
  esac
fi
rm -f "$lf"
if ${sudoCmd} -k -n ${pmsetCmd} -a disablesleep $((1 - paused)) >/dev/null 2>&1; then
  /bin/sh -c ${shellQuote(watchdog)} keep-awake-lid "$f" "$paused" </dev/null >/dev/null 2>&1 &
  wpid=$!
  printf '%s\\n' "$wpid" > "$lf.tmp" && mv "$lf.tmp" "$lf"
  exit "$code"
fi
wpid=$(${osascriptCmd} ${ADMIN_SH} "$cmd") || exit 1
wpid=$(printf '%s' "$wpid" | tr -d '[:space:]')
if [ -n "$wpid" ]; then
  printf '%s\\n' "$wpid" > "$lf.tmp" && mv "$lf.tmp" "$lf"
fi
exit "$code"`;
}
export const ENABLE_LID_SCRIPT = buildEnableLidScript();

// "암호 없이 쓰기" 등록: 관리자 권한으로 실행할 명령.
// root만 쓸 수 있는 임시 파일(sudoers.d 밖)에 한 줄을 쓰고 visudo 검증을 통과한 경우에만 설치한다.
export function buildRegisterCommand(uid, { sudoersFile = SUDOERS_FILE, tmpDir = "/private/tmp", visudoCmd = "/usr/sbin/visudo", installCmd = "/usr/bin/install" } = {}) {
  const id = String(uid);
  if (!/^[0-9]+$/.test(id)) throw new Error(`uid가 숫자가 아닙니다: ${id}`);
  const rule = `#${id} ALL=(root) NOPASSWD: ${PMSET} -a disablesleep 0, ${PMSET} -a disablesleep 1`;
  return `umask 077; tmp=$(/usr/bin/mktemp ${shellQuote(`${tmpDir}/hee-keep-awake.XXXXXX`)}) || exit 1; trap 'rm -f "$tmp"' EXIT; printf '%s\\n' ${shellQuote(rule)} > "$tmp" || exit 1; ${visudoCmd} -cf "$tmp" >/dev/null || exit 1; ${installCmd} -o root -g wheel -m 0440 "$tmp" ${shellQuote(sudoersFile)}`;
}

// 해제: 등록 파일 하나만 지운다.
export function buildUnregisterCommand({ sudoersFile = SUDOERS_FILE } = {}) {
  return `/bin/rm -f ${shellQuote(sudoersFile)}`;
}

// sh -c UNREGISTER keep-awake <상태 파일> <해제 명령> <root 실행 명령>
// 사용자 감시 프로세스가 화면 닫힘 방지를 담당하는 중이면(일시 해제 포함), 해제 뒤에는 켜거나 복구할 수 없으므로 같은 인증 안에서 root 감시 프로세스로 넘긴다.
export function buildUnregisterScript({ osascriptCmd = OSASCRIPT } = {}) {
  return `f=$1; cmd=$2; enable=$3; lf="$f.lid"
if [ -f "$lf" ]; then
  wpid=$(cat "$lf" 2>/dev/null || true)
  case "$(/bin/ps -o args= -p "$wpid" 2>/dev/null)" in
    *keep-awake-lid*)
      if [ "$(/bin/ps -o uid= -p "$wpid" 2>/dev/null | tr -d ' ')" = "$(id -u)" ]; then cmd="$cmd || exit 1; $enable"; fi
      ;;
  esac
fi
out=$(${osascriptCmd} ${ADMIN_SH} "$cmd") || exit 1
out=$(printf '%s' "$out" | tr -d '[:space:]')
if [ -n "$out" ]; then
  printf '%s\\n' "$out" > "$lf.tmp" && mv "$lf.tmp" "$lf"
fi`;
}
export const UNREGISTER_SCRIPT = buildUnregisterScript();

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
if /usr/bin/sudo -k -n /usr/bin/pmset -a disablesleep 0 >/dev/null 2>&1; then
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

// sh -c STOP keep-awake <상태 파일>: caffeinate를 끄고 상태 파일을 지운 뒤 disablesleep도 0으로 복구한다.
export const STOP_SCRIPT = `f=$1
if [ -f "$f" ]; then
  old=$(cut -d' ' -f1 "$f")
  case "$(/bin/ps -o comm= -p "$old" 2>/dev/null)" in *caffeinate) kill "$old" 2>/dev/null || true ;; esac
fi
rm -f "$f"
${DISABLE_LID_BODY}`;

// "화면 닫으면 잠금". 상태 파일 옆의 `.lock-on-lid` 파일이 있으면 켜짐(기본은 꺼짐), `.lock-watch`는 감시 프로세스 pid.
// 잠금 함수는 비공개 프레임워크(login.framework)에 있어 macOS 업데이트로 없어질 수 있다. 없으면 bindFunction이 오류를 내므로 켤 때 먼저 확인한다.
// macOS의 "화면 잠금" 설정이 꺼져 있어도 바로 잠그며, 관리자 권한이나 손쉬운 사용 권한이 필요 없다.
const lockJxa = (call) => `ObjC.import("Foundation"); $.NSBundle.bundleWithPath("/System/Library/PrivateFrameworks/login.framework").load; ObjC.bindFunction("SACLockScreenImmediate", ["int", []]); ${call}`;
const LOCK_CHECK = `${OSASCRIPT} -l JavaScript -e ${shellQuote(lockJxa('"ok"'))}`;
const LOCK_NOW = `${OSASCRIPT} -l JavaScript -e ${shellQuote(lockJxa("$.SACLockScreenImmediate()"))}`;
const LID_CLOSED = `/usr/sbin/ioreg -r -k AppleClamshellState -d 1 2>/dev/null | grep -q '"AppleClamshellState" = Yes'`;

// 화면이 열림에서 닫힘으로 바뀔 때 한 번 잠근다. 이미 닫힌 채 시작하면(외장 모니터 사용) 잠그지 않는다.
// 설정이 꺼지거나, 다른 감시 프로세스로 교체되거나, 묶인 Herdr가 끝나면 종료한다. 인자: <상태 파일> <Herdr pid>.
export function buildLockWatchScript({ lidClosedCmd = LID_CLOSED, lockCmd = LOCK_NOW, interval = 2 } = {}) {
  return `f=$1; owner=$2; pf="$f.lock-watch"
closed() { ${lidClosedCmd}; }
was=0; if closed; then was=1; fi
while :; do
  sleep ${interval}
  [ -e "$f.lock-on-lid" ] || exit 0
  [ "$(cat "$pf" 2>/dev/null)" = "$$" ] || exit 0
  if [ "$owner" -gt 1 ] && ! kill -0 "$owner" 2>/dev/null; then exit 0; fi
  if closed; then
    if [ "$was" = 0 ] && ${lockCmd} >/dev/null 2>&1; then was=1; fi
  else
    was=0
  fi
done`;
}

// sh -c ENSURE_LOCK_WATCH keep-awake <상태 파일>: 설정이 켜져 있는데 감시 프로세스가 없으면 Herdr에 묶어 띄운다.
export function buildEnsureLockWatchScript(options) {
  return `f=$1; pf="$f.lock-watch"
[ -e "$f.lock-on-lid" ] || exit 0
case "$(/bin/ps -o args= -p "$(cat "$pf" 2>/dev/null)" 2>/dev/null)" in *keep-awake-lock*) exit 0 ;; esac
${FIND_OWNER}
[ "\${owner:-1}" -gt 1 ] || owner=0
/bin/sh -c ${shellQuote(buildLockWatchScript(options))} keep-awake-lock "$f" "$owner" </dev/null >/dev/null 2>&1 &
printf '%s\\n' "$!" > "$pf.tmp.$$" && mv "$pf.tmp.$$" "$pf"`;
}
export const ENSURE_LOCK_WATCH_SCRIPT = buildEnsureLockWatchScript();

// sh -c SET_LOCK_ON_LID keep-awake <상태 파일> <0|1>: 설정을 바꾼다. 잠금 함수를 쓸 수 없으면 켜지 않고 실패한다.
// 끄면 감시 프로세스는 다음 확인 때 스스로 끝난다.
export function buildSetLockOnLidScript({ checkCmd = LOCK_CHECK } = {}) {
  return `f=$1
if [ "$2" = 0 ]; then rm -f "$f.lock-on-lid"; exit; fi
${checkCmd} >/dev/null 2>&1 || exit 1
mkdir -p "$(dirname "$f")" && : > "$f.lock-on-lid"`;
}
export const SET_LOCK_ON_LID_SCRIPT = buildSetLockOnLidScript();

// sh -c SET_DURATION keep-awake <상태 파일> <초>: 마지막에 고른 시간을 상태 파일 옆의 `.duration`에 기억한다.
export const SET_DURATION_SCRIPT = `f=$1
mkdir -p "$(dirname "$f")" && printf '%s\\n' "$2" > "$f.duration.tmp" && mv "$f.duration.tmp" "$f.duration"`;

// sh -c STATUS keep-awake <상태 파일>:
// 1줄: 상태 파일 내용(없으면 빈 줄)
// 2줄: 상태 파일 pid의 현재 프로세스 이름(없으면 빈 줄)
// 3줄: pmset -g 기준 SleepDisabled 상태(1 또는 0)
// 4줄: "암호 없이 쓰기" 등록 파일 존재 여부(1 또는 0)
// 5줄: 화면 닫힘 감시 프로세스가 살아 있는지(1 또는 0)
// 6줄: "화면 닫으면 잠금" 설정(1 또는 0)
// 7줄: 마지막에 고른 시간(초, 없으면 빈 줄)
export function buildStatusScript({ sudoersFile = SUDOERS_FILE } = {}) {
  return `f=$1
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
registered=0
if [ -e ${shellQuote(sudoersFile)} ]; then registered=1; fi
watching=0
if [ -f "$f.lid" ]; then
  case "$(/bin/ps -o args= -p "$(cat "$f.lid" 2>/dev/null)" 2>/dev/null)" in *keep-awake-lid*) watching=1 ;; esac
fi
lock=0
if [ -e "$f.lock-on-lid" ]; then lock=1; fi
printf '%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n' "$line" "$comm" "$sleep_disabled" "$registered" "$watching" "$lock" "$(cat "$f.duration" 2>/dev/null)"`;
}
export const STATUS_SCRIPT = buildStatusScript();

// STATUS 출력의 등록 여부. 상태가 null(잠자기 방지 꺼짐)이어도 메뉴에 필요해 parseStatus와 따로 읽는다.
export function parseRegistered(out) {
  return String(out ?? "").split("\n")[3]?.trim() === "1";
}

// STATUS 출력의 "화면 닫으면 잠금" 설정. 잠자기 방지와 별개라 따로 읽는다.
export function parseLockOnLid(out) {
  return String(out ?? "").split("\n")[5]?.trim() === "1";
}

// STATUS 출력의 마지막에 고른 시간(초). 없거나 선택지에 없는 값이면 무기한(0).
export function parseDuration(out) {
  const raw = String(out ?? "").split("\n")[6]?.trim();
  return DURATIONS.find((d) => String(d.seconds) === raw)?.seconds ?? 0;
}

// STATUS 출력 파서.
// caffeinate가 살아 있거나 시스템 SleepDisabled=1이면 활성 상태 객체, 둘 다 꺼져 있으면 null.
// caffeinate가 없는데 SleepDisabled=1만 남아 있으면(재부팅·비정상 종료·외부 pmset 실행) pid: null, sleepDisabled: true로 보고해 끌 수 있게 한다.
// lidPaused: 켜 두었지만 배터리 부족으로 일시 해제된 상태(감시 프로세스가 다시 켤 때를 기다리는 중).
export function parseStatus(out, nowSec) {
  const [line = "", comm = "", sleepDisabledRaw = "0", , watching = "0"] = String(out ?? "").split("\n");
  const sleepDisabled = sleepDisabledRaw.trim() === "1";
  const [pid, until, allow, , lid] = line.trim().split(/\s+/).map(Number);
  const validPid = Number.isInteger(pid) && pid > 0 && /(^|\/)caffeinate$/.test(comm.trim());
  const end = validPid && Number.isFinite(until) && until > 0 ? until : null;
  const alive = validPid && (end == null || end > nowSec);
  if (!alive && !sleepDisabled) return null;
  if (!alive) {
    return { pid: null, until: null, left: null, allowDisplaySleep: false, sleepDisabled: true, lidPaused: false };
  }
  return {
    pid,
    until: end,
    left: end != null ? end - nowSec : null,
    allowDisplaySleep: allow === 1,
    sleepDisabled,
    lidPaused: !sleepDisabled && lid === 1 && watching.trim() === "1",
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

// 잠자기 방지 자체의 상태(메뉴 상태 첫 줄, 툴팁의 앞부분).
function baseLabel(state) {
  if (!state) return "잠자기 방지 꺼짐";
  if (state.pid == null && state.sleepDisabled) return "화면 닫힘 잠자기 방지 켜짐";
  return state.until == null ? "잠자기 방지 켜짐 · 무기한" : `잠자기 방지 켜짐 · ${fmtRemain(state.left)} 남음`;
}

// 버튼 툴팁 문구. 켜져 있는데 화면 닫힘 방지가 적용되지 않았으면(인증 취소·배터리 부족) 알린다.
export function statusLabel(state) {
  const base = baseLabel(state);
  return !state || state.sleepDisabled ? base : `${base} · 화면 닫으면 잠듦`;
}

// 메뉴 맨 위의 현재 상태 두 줄: 잠자기 방지 상태와, 지금 화면을 닫으면 어떻게 되는지. ok는 화면을 닫아도 잠들지 않는지.
export function menuStatus(state) {
  const ok = !!state?.sleepDisabled;
  let lid = "화면 닫으면 잠듦";
  if (ok) lid = "화면 닫아도 잠들지 않음";
  else if (state?.lidPaused) lid = `화면 닫으면 잠듦 (배터리 ${LID_BATTERY_MIN}% 이하 · 충전하면 복구)`;
  else if (state) lid = "화면 닫으면 잠듦 (화면 닫힘 방지 미적용)";
  return { ok, active: !!state, lines: [baseLabel(state), lid] };
}

// 디스플레이 옵션을 바꿀 때 다시 시작할 길이: 남은 시간을 이어 가고, 무기한은 무기한(0).
export function restartSeconds(state) {
  return state?.left != null ? Math.max(1, Math.round(state.left)) : 0;
}

// "지금 화면 끄기": 잠자기 방지 상태와 상관없이 디스플레이만 바로 재운다(관리자 권한 불필요).
export const DISPLAY_SLEEP_NOW = ["/usr/bin/pmset", ["displaysleepnow"]];

// 메뉴 맨 아래의 부가 설명(클릭할 수 없음).
export const MENU_NOTES = ["이 기능을 켜면, 노트북 화면을 닫아도 잠들지 않습니다.", `배터리 ${LID_BATTERY_MIN}% 이하면 해제되고, 충전하면 다시 켜집니다.`];

// 메뉴 팝업 크기(px): 바깥 여백 + 현재 상태 두 줄 + 구분선 + 머리말 + 시간 선택지 + 구분선 + "화면 닫으면 잠금" + 구분선 + "지금 화면 끄기" + 디스플레이 옵션 + 암호 등록/해제 (+ 켜져 있으면 구분선 + "잠자기 방지 끄기") + 부가 설명(위 여백 notesTop, 줄 간격 notesGap).
export const MENU = { width: 264, pad: 6, status: 20, header: 22, item: 26, caption: 16, divider: 9, notesTop: 8, notesGap: 4 };
export function menuHeight(active) {
  return MENU.pad * 2 + MENU.status * 2 + MENU.divider + MENU.header + MENU.item * DURATIONS.length + MENU.divider + MENU.item + MENU.divider + MENU.item * 3 + (active ? MENU.divider + MENU.item : 0) + MENU.notesTop + MENU.caption * MENU_NOTES.length + MENU.notesGap * (MENU_NOTES.length - 1);
}
