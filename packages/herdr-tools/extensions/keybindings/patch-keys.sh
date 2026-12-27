#!/bin/sh
# patch-keys: 같은 폴더의 keybindings.json 에 적힌 단축키만 Herdr의 keys.json 에 반영한다.
#   (인자 없음: 적용) | --dry-run: 바뀔 diff만 출력 | --check: 모두 반영돼 있으면 0, 필요하면 1
# 대상: ~/.config/herdr-app/keys.json, ~/.config/herdr-app-2/keys.json (파일이 있을 때만)
# 적히지 않은 키와 섹션은 값과 순서를 그대로 둔다. 바뀔 것이 없으면 파일을 다시 쓰지 않는다.
# 종료코드: 0 적용됨/이미 반영됨, 1 --check에서 반영 필요, 2 오류(JSON으로 읽히지 않는 파일 등)
set -eu

DIR=$(cd "$(dirname "$0")" && pwd)
BINDINGS=$DIR/keybindings.json
ROOT=${HEE_HERDR_TOOLS_HOME:-${HEE_TOOL_SETTINGS_HOME:-$HOME}}
BACKUP=$ROOT/.local/state/hee-herdr-tools/backup/$(date +%Y%m%d-%H%M%S)
MODE=apply
NEEDED=0
ERRORS=0

die() { echo "오류: $*" >&2; exit 2; }
say() { echo "$*"; }

for a in "$@"; do
  case "$a" in
    --dry-run) MODE=dry ;;
    --check) MODE=check ;;
    -h|--help)
      echo "사용법: sh packages/herdr-tools/extensions/keybindings/patch-keys.sh [--dry-run|--check]"
      echo "  (없음)     keybindings.json의 단축키만 keys.json에 반영 (적용 전 백업)"
      echo "  --dry-run  바뀔 diff만 출력하고 파일은 바꾸지 않음"
      echo "  --check    모두 반영돼 있으면 0, 반영이 필요하면 1, 오류면 2"
      echo "환경변수: HEE_HERDR_TOOLS_HOME 또는 HEE_TOOL_SETTINGS_HOME (기본 \$HOME)"
      exit 0 ;;
    *) die "알 수 없는 옵션: $a" ;;
  esac
done

command -v jq >/dev/null || die "jq가 필요합니다"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/patch-keys.XXXXXX")
trap 'rm -rf "$WORK"' EXIT INT TERM

# process <홈 폴더 이름>
process() {
  file=$ROOT/.config/$1/keys.json
  if [ ! -f "$file" ]; then
    say "건너뜀: 파일 없음: $file"
    return 0
  fi
  # 섹션별로 "키: 이전 -> 새 값"을 한 줄씩 만든다. 비어 있으면 바꿀 것이 없다.
  if ! changes=$(jq -r --slurpfile want "$BINDINGS" '
      . as $have | $want[0] | to_entries[] | .key as $s | .value | to_entries[]
      | select($have[$s][.key] != .value)
      | "  \($s) \(.key): \($have[$s][.key] // "없음" | tostring) -> \(.value | tostring)"
    ' "$file" 2>/dev/null) || ! jq --slurpfile want "$BINDINGS" '. * $want[0]' "$file" > "$WORK/new" 2>/dev/null \
    || [ ! -s "$WORK/new" ]; then
    echo "오류: keys.json 구조로 읽을 수 없어 고치지 않았습니다(파일 그대로): $file" >&2
    ERRORS=1
    return 0
  fi
  if [ -z "$changes" ]; then
    say "이미 반영됨: $file"
    return 0
  fi
  NEEDED=1
  case "$MODE" in
    check)
      say "반영 필요: $file"
      say "$changes"
      ;;
    dry)
      say "[dry-run] 적용할 변경(파일은 바꾸지 않음): $file"
      diff -u "$file" "$WORK/new" || true
      ;;
    apply)
      mkdir -p "$BACKUP/keys/$1"
      cp -p "$file" "$BACKUP/keys/$1/keys.json"
      # 같은 폴더의 임시 파일에 쓰고 mv로 교체한다(원자적). 권한은 이어받는다.
      cp -p "$file" "$file.tmp.$$"
      cat "$WORK/new" > "$file.tmp.$$"
      mv -f "$file.tmp.$$" "$file"
      say "반영 완료: $file"
      say "$changes"
      say "백업: $BACKUP/keys/$1/keys.json"
      ;;
  esac
}

process herdr-app
if [ -d "$ROOT/.config/herdr-app-2" ]; then process herdr-app-2; fi

[ "$ERRORS" = 0 ] || exit 2
if [ "$MODE" = check ] && [ "$NEEDED" = 1 ]; then exit 1; fi
exit 0
