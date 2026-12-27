#!/bin/sh
# register-hooks: ~/.gemini/config/hooks.json 에 ko-title Stop 훅을 등록한다. 다른 키는 보존한다.
#   (인자 없음: 적용) | --dry-run: 바뀔 diff만 출력 | --check: 등록돼 있으면 0, 필요하면 1
# 종료코드: 0 적용됨/이미 등록됨, 1 --check에서 등록 필요, 2 오류(잘못된 인자, jq 없음, JSON 객체가 아닌 파일 등)
set -eu

ROOT=${HEE_AGY_TOOLS_HOME:-${HEE_TOOL_SETTINGS_HOME:-$HOME}}
HOOKS=$ROOT/.gemini/config/hooks.json
BACKUP=$ROOT/.local/state/hee-tool-settings/agy-tools/backup/$(date +%Y%m%d-%H%M%S)
MODE=apply

die() { echo "오류: $*" >&2; exit 2; }
say() { echo "$*"; }

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) MODE=dry ;;
    --check) MODE=check ;;
    -h|--help) say "사용법: sh packages/agy-tools/scripts/register-hooks.sh [--dry-run|--check]"; exit 0 ;;
    *) die "알 수 없는 옵션: $1" ;;
  esac
  shift
done

command -v jq >/dev/null || die "jq가 필요합니다"

TMPDIR_=$(mktemp -d "${TMPDIR:-/tmp}/register-hooks.XXXXXX")
trap 'rm -rf "$TMPDIR_"' EXIT INT TERM

SRC=$TMPDIR_/hooks.src.json
NEW=$TMPDIR_/hooks.new.json
if [ -f "$HOOKS" ]; then
  jq -e 'type == "object"' "$HOOKS" >/dev/null 2>&1 ||
    die "JSON 객체로 읽을 수 없어 고치지 않았습니다(파일 그대로): $HOOKS"
  cp "$HOOKS" "$SRC"
else
  printf '{}\n' > "$SRC"
fi

if jq -e --arg abs "$ROOT/.gemini/antigravity-cli/ko-title.py" '
  [.["ko-title"]?.Stop?[]?.command?]
  | any(. == "~/.gemini/antigravity-cli/ko-title.py" or . == $abs)
' "$SRC" >/dev/null 2>&1; then
  say "이미 등록됨: $HOOKS"
  exit 0
fi

if [ "$MODE" = check ]; then
  say "등록 필요: $HOOKS"
  exit 1
fi

jq '.["ko-title"] = {
  Stop: [{type: "command", command: "~/.gemini/antigravity-cli/ko-title.py", timeout: 5}]
}' "$SRC" > "$NEW"

if [ "$MODE" = dry ]; then
  say "[dry-run] 적용할 변경(파일은 바꾸지 않음): $HOOKS"
  if [ -f "$HOOKS" ]; then diff -u "$HOOKS" "$NEW" || true; else diff -u /dev/null "$NEW" || true; fi
  exit 0
fi

mkdir -p "$(dirname "$HOOKS")"
# 같은 폴더의 임시 파일에 쓰고 mv로 교체한다(원자적). 기존 파일이 있으면 권한을 이어받는다.
tmp=$HOOKS.tmp.$$
if [ -f "$HOOKS" ]; then
  mkdir -p "$BACKUP"
  cp -p "$HOOKS" "$BACKUP/hooks.json"
  cp -p "$HOOKS" "$tmp"
fi
cat "$NEW" > "$tmp"
mv -f "$tmp" "$HOOKS"
say "등록 완료: $HOOKS"
if [ -f "$BACKUP/hooks.json" ]; then say "백업: $BACKUP/hooks.json"; fi
