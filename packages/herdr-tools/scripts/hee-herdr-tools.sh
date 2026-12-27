#!/bin/sh
# hee-herdr-tools: 저장소(원본) <-> herdr 홈 설치·동기화.
#   status | install [--only 이름[,이름...]] [--dry-run] [--skip-notify] [--no-patch-statusline] [--no-register-hooks] [--no-patch-keys]
#   capture [--dry-run] [--force]
# 대상 루트는 HEE_HERDR_TOOLS_HOME 또는 HEE_TOOL_SETTINGS_HOME(기본 $HOME)으로 바꿀 수 있다.
set -eu

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$SCRIPT_DIR/.." && pwd)
ROOT=${HEE_HERDR_TOOLS_HOME:-${HEE_TOOL_SETTINGS_HOME:-$HOME}}
MAIN=$ROOT/.config/herdr-app
HOME2=$ROOT/.config/herdr-app-2
BIN=$ROOT/.local/bin
NOTIFY=$ROOT/.local/share/herdr-notify
BACKUP_ROOT=$ROOT/.local/state/hee-herdr-tools/backup
# 두 번째 홈에서 제외하는 mod (알림은 메인 창에서만)
SECOND_SKIP="system-notify"

# herdr가 mod 폴더에 다시 쓰는 파일 (비교·삭제 대상 제외)
RSYNC_EX="--exclude=README.md --exclude=gpui-kit.d.ts --exclude=herdr.d.ts --exclude=jsconfig.json --exclude=.DS_Store"

STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP=$BACKUP_ROOT/$STAMP
DRY=0; SKIP_NOTIFY=0; FORCE=0
ONLY=
# 1: herdr-resume 설치 때 에이전트 훅을 등록하지 않음
NO_REGISTER_HOOKS=0
# 1: keys.json에 단축키를 반영하지 않음
NO_PATCH_KEYS=0
# auto: usage-bar(mem-bar)를 설치할 때 상태줄 패치 / 1: 항상 / 0: 하지 않음
PATCH_STATUSLINE=auto

die() { echo "오류: $*" >&2; exit 2; }
say() { echo "$*"; }
repo_mods() { ls "$REPO/mods"; }

usage() {
  cat <<USAGE
사용법: sh packages/herdr-tools/scripts/hee-herdr-tools.sh <status|install|capture> [옵션]
  status                                저장소와 설치본의 차이 표시 (차이 있으면 종료코드 1)
  install [--only 이름[,이름...]] [--dry-run] [--skip-notify] [--no-patch-statusline] [--no-register-hooks] [--no-patch-keys]
    기본은 전체 설치. --only를 지정하면 나열한 항목만 설치 (기존 미선택 항목 유지).
    mod: $(repo_mods | paste -s -d ' ' -)
    기타: layout herdr-window notify-helper herdr-resume keybindings (usage-bar는 mem-bar의 별칭)
    system-notify를 선택하면 notify-helper도 설치 (--skip-notify로 제외).
    usage-bar를 설치하면 Claude Code 상태줄이 사용량 캐시를 쓰도록 자동 패치 (기존 스크립트 백업).
    --no-patch-statusline: 상태줄 패치를 하지 않음. --patch-statusline: usage-bar 없이도 패치.
    herdr-resume을 설치하면 Claude Code·Codex·Antigravity CLI 설정에 복원 훅을 등록 (기존 설정 백업). --no-register-hooks: 등록하지 않음.
    keybindings를 설치하면 keys.json에서 이 저장소가 정한 단축키만 바꿈 (기존 파일 백업). --no-patch-keys: 바꾸지 않음.
  capture [--dry-run] [--force]         홈 -> 저장소 역복사 (저장소가 깨끗해야 함)
환경변수: HEE_HERDR_TOOLS_HOME 또는 HEE_TOOL_SETTINGS_HOME (기본 \$HOME)
USAGE
}

selected() {
  [ -z "$ONLY" ] && return 0
  case ",$ONLY," in
    *",$1,"*) return 0 ;;
    *) return 1 ;;
  esac
}

parse_selection() {
  remaining=$1
  case "$remaining" in
    ""|,*|*,|*,,*) die "--only에는 쉼표로 구분한 항목 이름이 필요합니다" ;;
  esac
  available=$(repo_mods | paste -s -d ' ' -)
  while [ -n "$remaining" ]; do
    name=${remaining%%,*}
    case "$name" in
      usage-bar) name=mem-bar ;;
      layout|herdr-window|notify-helper|herdr-resume|keybindings) ;;
      *[!a-z0-9-]*) die "알 수 없는 설치 항목: $name" ;;
      *)
        case " $available " in
          *" $name "*) ;;
          *) die "알 수 없는 설치 항목: $name" ;;
        esac
        ;;
    esac
    ONLY=${ONLY:+$ONLY,}$name
    case "$remaining" in
      *,*) remaining=${remaining#*,} ;;
      *) break ;;
    esac
  done
}

# file_differs <src> <dst> : 차이 있으면(또는 dst 없음) 0, 같으면 1
file_differs() {
  [ -f "$2" ] || return 0
  cmp -s "$1" "$2" && return 1
  return 0
}

backup_path() { # 기존 경로 $1 를 백업 디렉터리의 상대 위치 $2 로 복사
  [ -e "$1" ] || [ -L "$1" ] || return 0
  [ "$DRY" = 1 ] && return 0
  mkdir -p "${BACKUP:?}/$(dirname "$2")"
  cp -pRP "$1" "${BACKUP:?}/$2"
}

copy_file() { # copy_file <src> <dst> <backup-rel> [mode]
  if ! file_differs "$1" "$2"; then return 0; fi
  say "  복사: $2"
  [ "$DRY" = 1 ] && return 0
  backup_path "$2" "$3"
  mkdir -p "$(dirname "$2")"
  cp "$1" "$2"
  if [ -n "${4:-}" ]; then chmod "$4" "$2"; fi
  return 0
}

# ---- status ----
DIFFS=0
report() { DIFFS=1; echo "  $*"; }

status_dir() { # status_dir <repo-dir> <home-dir> <label> : 저장소 -> 홈 기준
  if [ ! -d "$2" ]; then report "[없음] $3 (설치 안 됨)"; return 0; fi
  out=$(rsync -rlcni --delete $RSYNC_EX "$1/" "$2/" | grep -E '^(>f(c|\+)|\*deleting)' || true)
  [ -z "$out" ] && return 0
  DIFFS=1
  echo "$out" | while IFS= read -r line; do
    case "$line" in
      "*deleting"*) d=${line#*deleting}; echo "  [홈에만 있음] $3/${d# }" ;;
      ">f+++"*) echo "  [홈에 없음]   $3/${line#* }" ;;
      ">f"*) echo "  [내용 다름]   $3/${line#* }" ;;
      *) echo "  [차이] $3/ $line" ;;
    esac
  done
}

status_file() { # status_file <repo> <home> <label>
  if [ ! -f "$2" ]; then report "[홈에 없음]   $3"
  elif ! cmp -s "$1" "$2"; then report "[내용 다름]   $3"; fi
  return 0
}

status_link() { # status_link <path> <expected-target>
  if [ -L "$1" ] && [ "$(readlink "$1")" = "$2" ]; then return 0; fi
  if [ -L "$1" ]; then report "[링크 대상 다름] $1 -> $(readlink "$1") (기대: $2)"
  elif [ -e "$1" ]; then report "[링크 아님]   $1 (기대: -> $2)"
  else report "[링크 없음]   $1 (기대: -> $2)"; fi
}

second_mods() {
  for m in $(repo_mods); do
    case " $SECOND_SKIP " in *" $m "*) continue ;; esac
    echo "$m"
  done
  return 0
}

cmd_status() {
  command -v rsync >/dev/null || die "rsync가 필요합니다"
  [ -d "$MAIN" ] || die "메인 홈이 없습니다: $MAIN"
  say "기준: 저장소 $REPO"
  say "대상: $ROOT"
  for m in $(repo_mods); do status_dir "$REPO/mods/$m" "$MAIN/mods/$m" "mods/$m"; done
  status_file "$REPO/layouts/main-window/my-main.json" "$MAIN/layouts/my-main.json" "layouts/main-window/my-main.json"
  status_file "$REPO/extensions/herdr-window/herdr-window" "$BIN/herdr-window" "extensions/herdr-window/herdr-window"
  status_file "$REPO/extensions/herdr-resume/herdr-resume.sh" "$ROOT/.claude/scripts/herdr-resume.sh" "extensions/herdr-resume/herdr-resume.sh"
  if command -v jq >/dev/null; then
    hooks_status=0
    sh "$REPO/extensions/herdr-resume/register-hooks.sh" --check >/dev/null 2>&1 || hooks_status=$?
    if [ "$hooks_status" = 1 ]; then report "[훅] herdr-resume 훅이 등록되지 않음 (sh packages/herdr-tools/extensions/herdr-resume/register-hooks.sh)"; fi
    keys_status=0
    sh "$REPO/extensions/keybindings/patch-keys.sh" --check >/dev/null 2>&1 || keys_status=$?
    case "$keys_status" in
      0) ;;
      1) report "[단축키] keys.json에 반영되지 않음 (sh packages/herdr-tools/extensions/keybindings/patch-keys.sh)" ;;
      *) report "[단축키] keys.json을 확인할 수 없음 (sh packages/herdr-tools/extensions/keybindings/patch-keys.sh --check)" ;;
    esac
  fi
  if [ -d "$HOME2" ]; then
    status_file "$REPO/layouts/second-window/my-main.json" "$HOME2/layouts/my-main.json" "layouts/second-window/my-main.json"
    for m in $(second_mods); do status_link "$HOME2/mods/$m" "$MAIN/mods/$m"; done
  else
    say "  (두 번째 홈 없음: 건너뜀)"
  fi
  status_file "$REPO/extensions/notify-helper/src/main.swift" "$NOTIFY/src/main.swift" "extensions/notify-helper/src/main.swift"
  status_file "$REPO/extensions/notify-helper/Info.plist" "$NOTIFY/herdr-notify.app/Contents/Info.plist" "extensions/notify-helper/Info.plist"
  [ -d "$NOTIFY/herdr-notify.app" ] || report "[없음] herdr-notify.app (설치 안 됨)"
  if [ "$DIFFS" = 0 ]; then say "차이 없음"; return 0; fi
  say "차이 있음"; return 1
}

# ---- install ----
sync_dir() { # sync_dir <src> <dst> <backup-rel>
  if [ "$DRY" = 1 ]; then
    if [ ! -d "$2" ]; then
      say "  새 mod 설치: $2"
      return 0
    fi
    out=$(rsync -rlcni --delete $RSYNC_EX "$1/" "$2/") || die "설치 미리보기 실패: $2"
  else
    mkdir -p "$2" "${BACKUP:?}/$3"
    out=$(rsync -rlci --delete --backup --backup-dir="${BACKUP:?}/$3" $RSYNC_EX "$1/" "$2/") || die "mod 동기화 실패: $2"
    # 파일이 들어 있는 백업 폴더는 유지한다.
    find "${BACKUP:?}" -type d -empty -delete 2>/dev/null || true
  fi
  printf '%s\n' "$out" | sed -n -E '/^(>f(c|\+)|\*deleting)/s/^/  /p'
}

ensure_link() { # ensure_link <link> <target>
  if [ -L "$1" ] && [ "$(readlink "$1")" = "$2" ]; then return 0; fi
  say "  링크: $1 -> $2"
  [ "$DRY" = 1 ] && return 0
  backup_path "$1" "second-home/mods/$(basename "$1")"
  if [ -L "$1" ]; then rm "$1"; elif [ -e "$1" ]; then rm -r "${1:?}"; fi
  mkdir -p "$(dirname "$1")"
  ln -s "$2" "$1"
}

cmd_install() {
  command -v rsync >/dev/null || die "rsync가 필요합니다"
  [ -d "$MAIN" ] || die "메인 홈이 없습니다: $MAIN (herdr를 한 번 실행한 뒤 다시 시도)"
  if [ "$DRY" = 1 ]; then say "[dry-run] 실제로는 쓰지 않습니다"; fi
  patch=$REPO/extensions/statusline-patch/patch-statusline.sh
  patch_needed=0
  # auto(기본): usage-bar가 사용량을 읽으려면 상태줄이 캐시를 써야 하므로 mem-bar를 설치할 때 함께 패치한다.
  # auto에서 패치할 수 없으면(jq·상태줄 없음, 알 수 없는 형태) 경고만 하고 설치는 계속한다.
  patch_mode=$PATCH_STATUSLINE
  if [ "$patch_mode" = auto ]; then
    if selected mem-bar; then patch_mode=auto-on; else patch_mode=0; fi
  fi
  if [ "$patch_mode" != 0 ]; then
    if ! command -v jq >/dev/null; then
      [ "$patch_mode" = 1 ] && die "상태줄 패치에는 jq가 필요합니다"
      say "경고: jq가 없어 상태줄 패치를 건너뜁니다. usage-bar에 Claude 사용량이 표시되지 않습니다."
    elif [ "$DRY" = 1 ]; then
      sh "$patch" --dry-run || { [ "$patch_mode" = 1 ] && exit 2; say "경고: 상태줄 패치를 적용할 수 없습니다(위 메시지 참고)."; }
    else
      patch_status=0
      sh "$patch" --check || patch_status=$?
      case "$patch_status" in
        0) ;;
        1) patch_needed=1 ;;
        *)
          [ "$patch_mode" = 1 ] && exit "$patch_status"
          say "경고: 상태줄 패치를 적용할 수 없어 건너뜁니다(위 메시지 참고). usage-bar에 Claude 사용량이 표시되지 않습니다."
          ;;
      esac
    fi
  fi
  say "백업 위치(변경 시 생성): $BACKUP"
  for m in $(repo_mods); do
    if selected "$m"; then
      say "mods/$m"
      sync_dir "$REPO/mods/$m" "$MAIN/mods/$m" "main-home/mods/$m"
    fi
  done
  if selected layout; then
    say "layouts (메인)"
    copy_file "$REPO/layouts/main-window/my-main.json" "$MAIN/layouts/my-main.json" "main-home/layouts/my-main.json"
  fi
  if selected herdr-window; then
    say "herdr-window"
    copy_file "$REPO/extensions/herdr-window/herdr-window" "$BIN/herdr-window" "bin/herdr-window" 755
    if [ "$DRY" != 1 ]; then chmod 755 "$BIN/herdr-window"; fi
  fi
  if selected herdr-resume; then install_resume; fi
  if [ -d "$HOME2" ]; then
    say "두 번째 홈"
    if selected layout; then
      copy_file "$REPO/layouts/second-window/my-main.json" "$HOME2/layouts/my-main.json" "second-home/layouts/my-main.json"
    fi
    for m in $(second_mods); do
      if selected "$m"; then ensure_link "$HOME2/mods/$m" "$MAIN/mods/$m"; fi
    done
  else
    say "두 번째 홈 없음: 건너뜀"
  fi
  # 단축키가 부르는 mod를 설치한 뒤에 반영한다.
  if selected keybindings; then install_keys; fi
  if selected system-notify || selected notify-helper; then install_notify; fi
  if [ "$patch_needed" = 1 ]; then sh "$patch"; fi
  if [ -d "$BACKUP" ]; then say "백업 생성됨: $BACKUP"; else say "백업할 변경 없음"; fi
  say "완료. herdr를 재시작하면 반영됩니다."
}

install_resume() {
  say "herdr-resume"
  copy_file "$REPO/extensions/herdr-resume/herdr-resume.sh" "$ROOT/.claude/scripts/herdr-resume.sh" "claude/scripts/herdr-resume.sh" 755
  if [ "$DRY" != 1 ]; then chmod 755 "$ROOT/.claude/scripts/herdr-resume.sh"; fi
  if [ "$NO_REGISTER_HOOKS" = 1 ]; then
    say "  훅 등록: 건너뜀 (--no-register-hooks)"
  elif ! command -v jq >/dev/null; then
    say "경고: jq가 없어 herdr-resume 훅 등록을 건너뜁니다. jq 설치 후 sh packages/herdr-tools/extensions/herdr-resume/register-hooks.sh 를 실행하세요."
  else
    reg_args=
    [ "$DRY" = 1 ] && reg_args=--dry-run
    reg_status=0
    # shellcheck disable=SC2086
    sh "$REPO/extensions/herdr-resume/register-hooks.sh" $reg_args || reg_status=$?
    if [ "$reg_status" != 0 ]; then
      say "경고: herdr-resume 훅 등록에 실패했습니다(위 메시지 참고). 설치는 계속합니다."
    fi
  fi
}

install_keys() {
  say "keybindings"
  if [ "$NO_PATCH_KEYS" = 1 ]; then
    say "  단축키 반영: 건너뜀 (--no-patch-keys)"
  elif ! command -v jq >/dev/null; then
    say "경고: jq가 없어 단축키 반영을 건너뜁니다. jq 설치 후 sh packages/herdr-tools/extensions/keybindings/patch-keys.sh 를 실행하세요."
  else
    keys_args=
    [ "$DRY" = 1 ] && keys_args=--dry-run
    # shellcheck disable=SC2086
    sh "$REPO/extensions/keybindings/patch-keys.sh" $keys_args \
      || say "경고: 단축키 반영에 실패했습니다(위 메시지 참고). 설치는 계속합니다."
  fi
}

install_notify() {
  if [ "$SKIP_NOTIFY" = 1 ]; then
    say "notify: 건너뜀 (--skip-notify)"
  elif [ "$DRY" = 1 ]; then
    say "notify: [dry-run] notify-helper/build.sh 빌드 후 $NOTIFY/herdr-notify.app 로 설치 예정"
  else
    say "notify"
    OUT=$REPO/build
    sh "$REPO/extensions/notify-helper/build.sh" "$OUT"
    backup_path "$NOTIFY/herdr-notify.app" "notify/herdr-notify.app"
    mkdir -p "$NOTIFY/src"
    if [ -d "$NOTIFY/herdr-notify.app" ]; then rm -r "${NOTIFY:?}/herdr-notify.app"; fi
    cp -R "$OUT/herdr-notify.app" "$NOTIFY/herdr-notify.app"
    cp "$REPO/extensions/notify-helper/src/main.swift" "$NOTIFY/src/main.swift"
    say "  설치: $NOTIFY/herdr-notify.app"
  fi
}

# ---- capture ----
cap_file() { # cap_file <home-file> <repo-file>
  if [ -f "$1" ] && file_differs "$1" "$2"; then
    say "  가져옴: $2"
    if [ "$DRY" != 1 ]; then mkdir -p "$(dirname "$2")"; cp "$1" "$2"; fi
  fi
  return 0
}

cmd_capture() {
  command -v rsync >/dev/null || die "rsync가 필요합니다"
  [ -d "$MAIN" ] || die "메인 홈이 없습니다: $MAIN"
  if [ "$FORCE" != 1 ] && [ "$DRY" != 1 ]; then
    dirty=$(git -C "$REPO" status --porcelain -- "$REPO" 2>/dev/null || true)
    if [ -n "$dirty" ]; then
      echo "경고: 저장소에 커밋되지 않은 변경이 있어 중단합니다 (덮어쓰기 방지). 진행하려면 --force." >&2
      echo "$dirty" | sed 's/^/  /' >&2
      exit 3
    fi
  fi
  if [ "$DRY" = 1 ]; then say "[dry-run] 실제로는 쓰지 않습니다"; fi
  FLAG=-rlci; if [ "$DRY" = 1 ]; then FLAG=-rlcni; fi
  for m in $(repo_mods); do
    say "mods/$m"
    if [ ! -d "$MAIN/mods/$m" ]; then say "  홈에 없음: 건너뜀"; continue; fi
    # 저장소 전용 파일(LICENSE)은 지우지 않도록 보호
    out=$(rsync $FLAG --delete $RSYNC_EX --exclude=/LICENSE "$MAIN/mods/$m/" "$REPO/mods/$m/" | grep -E '^(>f(c|\+)|\*deleting)' || true)
    if [ -n "$out" ]; then echo "$out" | sed 's/^/  /'; fi
  done
  say "layouts / extensions"
  cap_file "$MAIN/layouts/my-main.json" "$REPO/layouts/main-window/my-main.json"
  cap_file "$HOME2/layouts/my-main.json" "$REPO/layouts/second-window/my-main.json"
  cap_file "$BIN/herdr-window" "$REPO/extensions/herdr-window/herdr-window"
  cap_file "$ROOT/.claude/scripts/herdr-resume.sh" "$REPO/extensions/herdr-resume/herdr-resume.sh"
  cap_file "$NOTIFY/src/main.swift" "$REPO/extensions/notify-helper/src/main.swift"
  cap_file "$NOTIFY/herdr-notify.app/Contents/Info.plist" "$REPO/extensions/notify-helper/Info.plist"
  say "완료. git diff로 확인 후 커밋하세요."
}

# ---- main ----
[ $# -ge 1 ] || { usage; exit 2; }
SUB=$1; shift
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --skip-notify) SKIP_NOTIFY=1 ;;
    --force) FORCE=1 ;;
    --only)
      [ "$SUB" = install ] || die "--only는 install에서 사용할 수 있습니다"
      [ "$#" -ge 2 ] && [ -z "$ONLY" ] || die "--only 이름[,이름...]을 한 번 지정하세요"
      parse_selection "$2"
      shift
      ;;
    --patch-statusline)
      [ "$SUB" = install ] || die "--patch-statusline은 install에서 사용할 수 있습니다"
      PATCH_STATUSLINE=1
      ;;
    --no-patch-statusline)
      [ "$SUB" = install ] || die "--no-patch-statusline은 install에서 사용할 수 있습니다"
      PATCH_STATUSLINE=0
      ;;
    --no-register-hooks)
      [ "$SUB" = install ] || die "--no-register-hooks는 install에서 사용할 수 있습니다"
      NO_REGISTER_HOOKS=1
      ;;
    --no-patch-keys)
      [ "$SUB" = install ] || die "--no-patch-keys는 install에서 사용할 수 있습니다"
      NO_PATCH_KEYS=1
      ;;
    -h|--help) usage; exit 0 ;;
    *) die "알 수 없는 옵션: $1" ;;
  esac
  shift
done
case "$SUB" in
  status) cmd_status ;;
  install) cmd_install ;;
  capture) cmd_capture ;;
  -h|--help|help) usage ;;
  *) usage; exit 2 ;;
esac
