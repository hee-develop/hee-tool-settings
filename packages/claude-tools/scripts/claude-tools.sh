#!/bin/sh
# claude-tools: 저장소(원본) <-> Claude Code(~/.claude) 상태줄 설치·동기화.
#   status | install [--only statusline] [--dry-run] [--no-register-settings] | capture [--dry-run] [--force]
# 대상 루트는 HEE_CLAUDE_TOOLS_HOME 또는 HEE_TOOL_SETTINGS_HOME(기본 $HOME)으로 바꿀 수 있다.
set -eu

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
PKG=$(cd "$SCRIPT_DIR/.." && pwd)
ROOT=${HEE_CLAUDE_TOOLS_HOME:-${HEE_TOOL_SETTINGS_HOME:-$HOME}}
CLAUDE_DIR=$ROOT/.claude
BACKUP_ROOT=$ROOT/.local/state/hee-tool-settings/claude-tools/backup
SRC=$PKG/statusline/statusline-command.sh
DST=$CLAUDE_DIR/statusline-command.sh

STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP=$BACKUP_ROOT/$STAMP
DRY=0
FORCE=0
NO_REGISTER_SETTINGS=0
ONLY=

die() { echo "오류: $*" >&2; exit 2; }
say() { echo "$*"; }

usage() {
  cat <<USAGE
사용법: sh packages/claude-tools/scripts/claude-tools.sh <status|install|capture> [옵션]
  status                                저장소와 설치본의 차이 표시 (차이 있으면 종료코드 1)
  install [--only statusline] [--dry-run] [--no-register-settings]
    설치 항목은 statusline 하나입니다.
    설치 시 ~/.claude/settings.json에 statusLine을 등록 (기존 파일 백업).
    --no-register-settings: settings.json 등록을 건너뜀.
  capture [--dry-run] [--force]         홈 -> 저장소 역복사 (저장소가 깨끗해야 함)
환경변수: HEE_CLAUDE_TOOLS_HOME 또는 HEE_TOOL_SETTINGS_HOME (기본 \$HOME)
USAGE
}

parse_selection() {
  remaining=$1
  case "$remaining" in
    ""|,*|*,|*,,*) die "--only에는 쉼표로 구분한 항목 이름이 필요합니다" ;;
  esac
  while [ -n "$remaining" ]; do
    name=${remaining%%,*}
    case "$name" in
      statusline) ;;
      *) die "알 수 없는 설치 항목: $name (가능: statusline)" ;;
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
  # 심볼릭 링크면 링크가 아니라 내용을 백업한다(cp는 링크가 가리키는 파일에 덮어쓴다).
  if [ -f "$1" ]; then
    cp -p "$1" "${BACKUP:?}/$2"
  else
    cp -pRP "$1" "${BACKUP:?}/$2"
  fi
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
  say "대상: $CLAUDE_DIR"
  status_file "$SRC" "$DST" "statusline-command.sh"
  if command -v jq >/dev/null; then
    reg_status=0
    sh "$PKG/scripts/register-settings.sh" --check >/dev/null || reg_status=$?
    case "$reg_status" in
      0) ;;
      1) report "[설정] settings.json에 statusLine이 등록되지 않음" ;;
      *) echo "  [오류] settings.json 확인 실패" >&2; ERRORS=1 ;;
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
  say "statusline"
  copy_file "$SRC" "$DST" "statusline-command.sh" 755
  if [ "$DRY" != 1 ] && [ -f "$DST" ]; then chmod 755 "$DST"; fi
  if [ "$NO_REGISTER_SETTINGS" = 1 ]; then
    say "settings.json 등록: 건너뜀 (--no-register-settings)"
  elif ! command -v jq >/dev/null; then
    say "경고: jq가 없어 settings.json 등록을 건너뜁니다. jq 설치 후 sh packages/claude-tools/scripts/register-settings.sh 를 실행하세요."
  else
    reg_status=0
    set --
    [ "$DRY" = 1 ] && set -- --dry-run
    sh "$PKG/scripts/register-settings.sh" "$@" || reg_status=$?
    if [ "$reg_status" != 0 ]; then
      say "경고: settings.json 등록에 실패했습니다(위 메시지 참고). 설치는 계속합니다."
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
  cap_file "$DST" "$SRC" 755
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
