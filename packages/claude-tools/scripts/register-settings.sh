#!/bin/sh
# register-settings: ~/.claude/settings.json 에 statusLine 설정을 등록한다.
#   (인자 없음: 적용) | --dry-run: 바뀔 diff만 출력 | --check: 기대대로 등록돼 있으면 0, 필요하면 1
# statusLine의 다른 하위 키(refreshInterval, padding 등)와 다른 최상위 키는 보존한다.
# 종료코드: 0 적용됨/이미 등록됨, 1 --check에서 등록 필요, 2 오류(잘못된 인자, jq 없음, JSON 객체가 아닌 파일 등)
set -eu

ROOT=${HEE_CLAUDE_TOOLS_HOME:-${HEE_TOOL_SETTINGS_HOME:-$HOME}}
CLAUDE_DIR=$ROOT/.claude
SETTINGS=$CLAUDE_DIR/settings.json
BACKUP_ROOT=$ROOT/.local/state/hee-tool-settings/claude-tools/backup
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP=$BACKUP_ROOT/$STAMP
MODE=apply

die() { echo "오류: $*" >&2; exit 2; }
say() { echo "$*"; }

usage() {
  cat <<USAGE
사용법: sh packages/claude-tools/scripts/register-settings.sh [--dry-run|--check]
  (없음)             settings.json 에 statusLine 설정을 등록 (적용 전 백업)
  --dry-run          바뀔 diff만 출력하고 파일은 바꾸지 않음
  --check            등록돼 있으면 0, 등록이 필요하면 1, 오류면 2
  -h, --help         사용법 출력
환경변수: HEE_CLAUDE_TOOLS_HOME 또는 HEE_TOOL_SETTINGS_HOME (기본 \$HOME)
USAGE
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) MODE=dry ;;
    --check) MODE=check ;;
    -h|--help) usage; exit 0 ;;
    *) die "알 수 없는 옵션: $1" ;;
  esac
  shift
done

command -v jq >/dev/null || die "jq가 필요합니다"

TMPDIR_=$(mktemp -d "${TMPDIR:-/tmp}/register-settings.XXXXXX")
trap 'rm -rf "$TMPDIR_"' EXIT INT TERM

is_registered() {
  jq -e --arg claude_dir "$CLAUDE_DIR" '
    .statusLine | type == "object"
    and .type == "command"
    and ((.command | type) == "string")
    and ((.command | ltrimstr("bash ")) as $path
      | $path == "~/.claude/statusline-command.sh"
        or $path == "$HOME/.claude/statusline-command.sh"
        or $path == ($claude_dir + "/statusline-command.sh"))
  ' "$1" >/dev/null 2>&1
}

# settings.json 이 심볼릭 링크면 링크는 두고 가리키는 실제 파일에 쓴다.
REAL=$SETTINGS
hops=0
while [ -L "$REAL" ]; do
  hops=$((hops + 1))
  [ "$hops" -le 40 ] || die "심볼릭 링크가 순환합니다: $SETTINGS"
  link=$(readlink "$REAL")
  case "$link" in
    /*) REAL=$link ;;
    *) REAL=$(dirname "$REAL")/$link ;;
  esac
done

SRC=$TMPDIR_/settings.src.json
if [ -f "$REAL" ]; then
  if ! jq -e 'type == "object"' "$REAL" >/dev/null 2>&1; then
    echo "오류: JSON 객체로 읽을 수 없어 고치지 않았습니다(파일 그대로): $SETTINGS" >&2
    exit 2
  fi
  cp "$REAL" "$SRC"
else
  printf '{}\n' > "$SRC"
fi

if is_registered "$SRC"; then
  say "이미 등록됨: $SETTINGS"
  exit 0
fi

if [ "$MODE" = check ]; then
  say "등록 필요: $SETTINGS"
  exit 1
fi

NEW=$TMPDIR_/settings.new.json
jq '
  .statusLine = ((.statusLine | if type == "object" then . else {} end) + {
    type: "command",
    command: "bash ~/.claude/statusline-command.sh"
  })
' "$SRC" > "$NEW"

case "$MODE" in
  dry)
    say "[dry-run] 적용할 변경(파일은 바꾸지 않음): $SETTINGS"
    if [ -f "$REAL" ]; then
      diff -u "$REAL" "$NEW" || true
    else
      diff -u /dev/null "$NEW" || true
    fi
    ;;
  apply)
    if [ -f "$REAL" ]; then
      mkdir -p "$BACKUP"
      cp -p "$REAL" "$BACKUP/settings.json"
    fi
    mkdir -p "$(dirname "$REAL")"
    tmp=$REAL.tmp.$$
    if [ -f "$REAL" ]; then
      cp -p "$REAL" "$tmp"
      cat "$NEW" > "$tmp"
    else
      cat "$NEW" > "$tmp"
      chmod 600 "$tmp"
    fi
    mv -f "$tmp" "$REAL"
    say "등록 완료: $SETTINGS"
    if [ -f "$BACKUP/settings.json" ]; then
      say "백업: $BACKUP/settings.json"
    fi
    ;;
esac

exit 0
