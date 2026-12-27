#!/bin/sh
# agy-tools: 저장소(원본) <-> Antigravity CLI(~/.gemini/antigravity-cli) 설치·동기화.
#   status | install [--only 이름[,이름...]] [--dry-run] [--no-register-settings] [--no-register-hooks] | capture [--dry-run] [--force]
# 대상 루트는 HEE_AGY_TOOLS_HOME 또는 HEE_TOOL_SETTINGS_HOME(기본 $HOME)으로 바꿀 수 있다.
set -eu

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
PKG=$(cd "$SCRIPT_DIR/.." && pwd)
ROOT=${HEE_AGY_TOOLS_HOME:-${HEE_TOOL_SETTINGS_HOME:-$HOME}}
AGY_DIR=$ROOT/.gemini/antigravity-cli
BACKUP_ROOT=$ROOT/.local/state/hee-tool-settings/agy-tools/backup

STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP=$BACKUP_ROOT/$STAMP
DRY=0
FORCE=0
NO_REGISTER_SETTINGS=0
NO_REGISTER_HOOKS=0
ONLY=
WANT_STATUSLINE=1
WANT_TITLE=1
WANT_KO_TITLE=1

die() { echo "오류: $*" >&2; exit 2; }
say() { echo "$*"; }

usage() {
  cat <<USAGE
사용법: sh packages/agy-tools/scripts/agy-tools.sh <status|install|capture> [옵션]
  status                                저장소와 설치본의 차이 표시 (차이 있으면 종료코드 1)
  install [--only 이름[,이름...]] [--dry-run] [--no-register-settings] [--no-register-hooks]
    기본은 전체 설치. --only를 지정하면 나열한 항목만 설치 (statusline, title, ko-title).
    설치 시 ~/.gemini/antigravity-cli/settings.json에 statusLine·title을 등록 (기존 파일 백업).
    ko-title은 ~/.gemini/config/hooks.json에 Stop 훅을 등록 (기존 파일 백업).
    --no-register-settings: settings.json 등록을 건너뜀.
    --no-register-hooks: hooks.json 등록을 건너뜀.
  capture [--dry-run] [--force]         홈 -> 저장소 역복사 (저장소가 깨끗해야 함)
환경변수: HEE_AGY_TOOLS_HOME 또는 HEE_TOOL_SETTINGS_HOME (기본 \$HOME)
USAGE
}

parse_selection() {
  remaining=$1
  case "$remaining" in
    ""|,*|*,|*,,*) die "--only에는 쉼표로 구분한 항목 이름이 필요합니다" ;;
  esac
  WANT_STATUSLINE=0
  WANT_TITLE=0
  WANT_KO_TITLE=0
  while [ -n "$remaining" ]; do
    name=${remaining%%,*}
    case "$name" in
      statusline) WANT_STATUSLINE=1 ;;
      title) WANT_TITLE=1 ;;
      ko-title) WANT_KO_TITLE=1 ;;
      *) die "알 수 없는 설치 항목: $name (가능: statusline, title, ko-title)" ;;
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

backup_path() { # backup_path <existing> <backup-rel>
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
ERRORS=0
report() { DIFFS=1; echo "  $*"; }

status_file() { # status_file <repo> <home> <label>
  if [ ! -f "$2" ]; then report "[홈에 없음] $3"
  elif ! cmp -s "$1" "$2"; then report "[내용 다름] $3"; fi
  return 0
}

cmd_status() {
  say "기준: 저장소 $PKG"
  say "대상: $AGY_DIR"
  status_file "$PKG/statusline/statusline.sh" "$AGY_DIR/statusline.sh" "statusline.sh"
  status_file "$PKG/title/title.sh" "$AGY_DIR/title.sh" "title.sh"
  status_file "$PKG/ko-title/ko-title.py" "$AGY_DIR/ko-title.py" "ko-title.py"
  if command -v jq >/dev/null; then
    reg_status=0
    sh "$PKG/scripts/register-settings.sh" --check >/dev/null || reg_status=$?
    case "$reg_status" in
      0) ;;
      1) report "[설정] settings.json에 statusLine/title이 등록되지 않음" ;;
      *) echo "  [오류] settings.json 확인 실패" >&2; ERRORS=1 ;;
    esac
    reg_status=0
    sh "$PKG/scripts/register-hooks.sh" --check >/dev/null || reg_status=$?
    case "$reg_status" in
      0) ;;
      1) report "[설정] hooks.json에 ko-title 훅이 등록되지 않음" ;;
      *) echo "  [오류] hooks.json 확인 실패" >&2; ERRORS=1 ;;
    esac
  fi
  if [ "$ERRORS" = 1 ]; then return 2; fi
  if [ "$DIFFS" = 0 ]; then say "차이 없음"; return 0; fi
  say "차이 있음"; return 1
}

# ---- install ----
cmd_install() {
  if [ "$DRY" = 1 ]; then say "[dry-run] 실제로는 쓰지 않습니다"; fi
  say "백업 위치(변경 시 생성): $BACKUP"
  if [ "$WANT_STATUSLINE" = 1 ]; then
    say "statusline"
    copy_file "$PKG/statusline/statusline.sh" "$AGY_DIR/statusline.sh" "statusline.sh" 755
    if [ "$DRY" != 1 ] && [ -f "$AGY_DIR/statusline.sh" ]; then chmod 755 "$AGY_DIR/statusline.sh"; fi
  fi
  if [ "$WANT_TITLE" = 1 ]; then
    say "title"
    copy_file "$PKG/title/title.sh" "$AGY_DIR/title.sh" "title.sh" 755
    if [ "$DRY" != 1 ] && [ -f "$AGY_DIR/title.sh" ]; then chmod 755 "$AGY_DIR/title.sh"; fi
  fi
  if [ "$WANT_KO_TITLE" = 1 ]; then
    say "ko-title"
    copy_file "$PKG/ko-title/ko-title.py" "$AGY_DIR/ko-title.py" "ko-title.py" 755
    if [ "$DRY" != 1 ] && [ -f "$AGY_DIR/ko-title.py" ]; then chmod 755 "$AGY_DIR/ko-title.py"; fi
  fi
  settings_only=
  if [ "$WANT_STATUSLINE" = 1 ]; then settings_only=statusline; fi
  if [ "$WANT_TITLE" = 1 ]; then settings_only=${settings_only:+$settings_only,}title; fi
  if [ -z "$settings_only" ]; then
    :
  elif [ "$NO_REGISTER_SETTINGS" = 1 ]; then
    say "settings.json 등록: 건너뜀 (--no-register-settings)"
  elif ! command -v jq >/dev/null; then
    say "경고: jq가 없어 settings.json 등록을 건너뜁니다. jq 설치 후 sh packages/agy-tools/scripts/register-settings.sh 를 실행하세요."
  else
    reg_status=0
    set -- --only "$settings_only"
    [ "$DRY" = 1 ] && set -- "$@" --dry-run
    sh "$PKG/scripts/register-settings.sh" "$@" || reg_status=$?
    if [ "$reg_status" != 0 ]; then
      say "경고: settings.json 등록에 실패했습니다(위 메시지 참고). 설치는 계속합니다."
    fi
  fi
  if [ "$WANT_KO_TITLE" != 1 ]; then
    :
  elif [ "$NO_REGISTER_HOOKS" = 1 ]; then
    say "hooks.json 등록: 건너뜀 (--no-register-hooks)"
  elif ! command -v jq >/dev/null; then
    say "경고: jq가 없어 hooks.json 등록을 건너뜁니다. jq 설치 후 sh packages/agy-tools/scripts/register-hooks.sh 를 실행하세요."
  else
    reg_status=0
    set --
    [ "$DRY" = 1 ] && set -- --dry-run
    sh "$PKG/scripts/register-hooks.sh" "$@" || reg_status=$?
    if [ "$reg_status" != 0 ]; then
      say "경고: hooks.json 등록에 실패했습니다(위 메시지 참고). 설치는 계속합니다."
    fi
  fi
  if [ -d "$BACKUP" ]; then say "백업 생성됨: $BACKUP"; else say "백업할 변경 없음"; fi
  say "완료."
}

# ---- capture ----
cap_file() { # cap_file <home-file> <repo-file> [mode]
  if [ -f "$1" ] && file_differs "$1" "$2"; then
    say "  가져옴: $2"
    if [ "$DRY" != 1 ]; then
      mkdir -p "$(dirname "$2")"
      cp "$1" "$2"
      if [ -n "${3:-}" ]; then chmod "$3" "$2"; fi
    fi
  fi
  return 0
}

cmd_capture() {
  if [ "$FORCE" != 1 ] && [ "$DRY" != 1 ]; then
    dirty=$(git -C "$PKG" status --porcelain -- "$PKG" 2>/dev/null || true)
    if [ -n "$dirty" ]; then
      echo "경고: 저장소에 커밋되지 않은 변경이 있어 중단합니다 (덮어쓰기 방지). 진행하려면 --force." >&2
      echo "$dirty" | sed 's/^/  /' >&2
      exit 3
    fi
  fi
  if [ "$DRY" = 1 ]; then say "[dry-run] 실제로는 쓰지 않습니다"; fi
  cap_file "$AGY_DIR/statusline.sh" "$PKG/statusline/statusline.sh" 755
  cap_file "$AGY_DIR/title.sh" "$PKG/title/title.sh" 755
  cap_file "$AGY_DIR/ko-title.py" "$PKG/ko-title/ko-title.py" 755
  say "완료. git diff로 확인 후 커밋하세요."
}

# ---- main ----
[ $# -ge 1 ] || { usage; exit 2; }
SUB=$1; shift
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      case "$SUB" in
        install|capture) DRY=1 ;;
        *) die "--dry-run은 install 또는 capture에서 사용할 수 있습니다" ;;
      esac
      ;;
    --force)
      [ "$SUB" = capture ] || die "--force는 capture에서 사용할 수 있습니다"
      FORCE=1
      ;;
    --no-register-settings)
      [ "$SUB" = install ] || die "--no-register-settings는 install에서 사용할 수 있습니다"
      NO_REGISTER_SETTINGS=1
      ;;
    --no-register-hooks)
      [ "$SUB" = install ] || die "--no-register-hooks는 install에서 사용할 수 있습니다"
      NO_REGISTER_HOOKS=1
      ;;
    --only)
      [ "$SUB" = install ] || die "--only는 install에서 사용할 수 있습니다"
      [ "$#" -ge 2 ] && [ -z "$ONLY" ] || die "--only 이름[,이름...]을 한 번 지정하세요"
      parse_selection "$2"
      shift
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
