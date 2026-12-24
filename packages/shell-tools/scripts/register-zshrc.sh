#!/bin/sh
# register-zshrc: ~/.zshrc 에 alias 파일의 source 줄을 등록하고, 저장소 alias 줄과 완전히 같은 줄을 제거한다.
#   (인자 없음: 적용) | --dry-run: 제거·추가할 줄만 출력 | --check: 등록돼 있고 중복 이름이 없으면 0, 아니면 1
# 그 외 줄은 바이트 단위로 보존한다. 심볼릭 링크는 유지하고, 파일 권한을 유지한다.
# 종료코드: 0 적용됨/이미 등록됨, 1 --check에서 조치 필요, 2 오류
set -eu

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
PKG=$(cd "$SCRIPT_DIR/.." && pwd)
ROOT=${HEE_SHELL_TOOLS_HOME:-${HEE_TOOL_SETTINGS_HOME:-$HOME}}
ZSHRC=$ROOT/.zshrc
ALIASES=$PKG/aliases/aliases.zsh
BACKUP_ROOT=$ROOT/.local/state/hee-tool-settings/shell-tools/backup
STAMP=${HEE_SHELL_TOOLS_STAMP:-$(date +%Y%m%d-%H%M%S)}
BACKUP=$BACKUP_ROOT/$STAMP
MARKER='# hee-tool-settings shell-tools: AI 도구 alias'
# $HOME 은 .zshrc 를 읽을 때 풀려야 하므로 작은따옴표로 둔다.
SOURCE_LINE='[ -f "$HOME/.config/hee-tool-settings/aliases.zsh" ] && source "$HOME/.config/hee-tool-settings/aliases.zsh"'
MODE=apply

die() { echo "오류: $*" >&2; exit 2; }
say() { echo "$*"; }

usage() {
  cat <<USAGE
사용법: sh packages/shell-tools/scripts/register-zshrc.sh [--dry-run|--check]
  (없음)             .zshrc 에 source 줄을 등록하고 같은 alias 줄을 제거 (적용 전 백업)
  --dry-run          제거·추가할 줄만 출력하고 파일은 바꾸지 않음
  --check            등록돼 있고 중복 alias 이름이 없으면 0, 아니면 1, 오류면 2
  -h, --help         사용법 출력
환경변수: HEE_SHELL_TOOLS_HOME 또는 HEE_TOOL_SETTINGS_HOME (기본 \$HOME)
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

[ -r "$ALIASES" ] || die "alias 파일을 읽을 수 없습니다: $ALIASES"

TMPDIR_=$(mktemp -d "${TMPDIR:-/tmp}/register-zshrc.XXXXXX")
TMP_TARGET=
cleanup() {
  rm -rf "$TMPDIR_"
  if [ -n "$TMP_TARGET" ]; then rm -f "$TMP_TARGET"; fi
}
trap cleanup EXIT
trap 'exit 2' HUP INT TERM

# .zshrc 가 심볼릭 링크면 링크는 두고 가리키는 실제 파일에 쓴다.
REAL=$ZSHRC
hops=0
while [ -L "$REAL" ]; do
  hops=$((hops + 1))
  [ "$hops" -le 40 ] || die "심볼릭 링크가 순환합니다: $ZSHRC"
  link=$(readlink "$REAL")
  case "$link" in
    /*) REAL=$link ;;
    *) REAL=$(dirname "$REAL")/$link ;;
  esac
done

CUR=$TMPDIR_/zshrc.cur
if [ -e "$REAL" ]; then
  [ -f "$REAL" ] && [ -r "$REAL" ] || die "일반 파일로 읽을 수 없습니다: $ZSHRC"
  cat "$REAL" > "$CUR"
else
  : > "$CUR"
fi

REGISTERED=0
if LC_ALL=C grep -Fxq -e "$SOURCE_LINE" "$CUR"; then REGISTERED=1; fi

# 마지막 줄에 개행이 없는지 확인한다.
NONL=0
if [ -s "$CUR" ] && [ -n "$(tail -c 1 "$CUR")" ]; then NONL=1; fi
TOTAL=$(LC_ALL=C awk 'END { print NR }' "$CUR")

NEW=$TMPDIR_/zshrc.new
REMOVED=$TMPDIR_/removed
CONFLICTS=$TMPDIR_/conflicts
: > "$REMOVED"
: > "$CONFLICTS"

# 첫 파일(저장소 alias)에서 줄과 이름을 모으고, 둘째 파일(.zshrc)을 걸러 낸다.
#   drop=1: 완전히 같은 줄을 제거하고, 남는 줄 중 이름이 같은 것을 conflicts 에 적는다.
#   drop=0: 아무 줄도 빼지 않고 이름이 같은 줄을 모두 conflicts 에 적는다.
filter() { # filter <drop>
  LC_ALL=C awk -v drop="$1" -v total="$TOTAL" -v nonl="$NONL" -v removed="$REMOVED" -v conflicts="$CONFLICTS" '
    function alias_name(line) {
      if (!sub(/^[ \t]*alias[ \t]+/, "", line) || !index(line, "=")) return ""
      return substr(line, 1, index(line, "=") - 1)
    }
    NR == FNR {
      name = alias_name($0)
      if (name != "") { lines[$0] = 1; names[name] = 1 }
      next
    }
    drop == 1 && ($0 in lines) { print $0 >> removed; next }
    {
      name = alias_name($0)
      if (name != "" && (name in names) && !(name in seen)) { seen[name] = 1; print name >> conflicts }
      printf "%s%s", $0, (FNR == total && nonl == 1 ? "" : "\n")
    }
  ' "$ALIASES" "$CUR" > "$NEW"
}

join_names() { LC_ALL=C awk '{ printf "%s%s", (NR > 1 ? ", " : ""), $0 }' "$CONFLICTS"; }

if [ "$MODE" = check ]; then
  filter 0
  rc=0
  if [ "$REGISTERED" = 0 ]; then say "[설정] .zshrc에 source 줄이 등록되지 않음"; rc=1; fi
  if [ -s "$CONFLICTS" ]; then say "[중복] .zshrc에 같은 이름의 alias가 남아 있음: $(join_names)"; rc=1; fi
  exit "$rc"
fi

filter 1

if [ -s "$CONFLICTS" ]; then
  say "경고: 이름은 같지만 줄이 달라 지우지 않은 alias가 .zshrc에 있습니다: $(join_names)"
  say "  source 줄보다 위의 정의는 저장소 정의가 덮어쓰고, 아래의 정의는 저장소 정의를 덮어씁니다."
fi

if [ "$REGISTERED" = 0 ]; then
  # 원래 파일의 마지막 개행 유무를 따른다.
  if [ ! -s "$NEW" ]; then
    printf '%s\n%s\n' "$MARKER" "$SOURCE_LINE" >> "$NEW"
  elif [ -n "$(tail -c 1 "$NEW")" ]; then
    printf '\n%s\n%s' "$MARKER" "$SOURCE_LINE" >> "$NEW"
  else
    printf '%s\n%s\n' "$MARKER" "$SOURCE_LINE" >> "$NEW"
  fi
fi

if [ -e "$REAL" ] && cmp -s "$CUR" "$NEW"; then
  say "이미 등록됨: $ZSHRC"
  exit 0
fi

if [ "$MODE" = dry ]; then
  say "[dry-run] 적용할 변경(파일은 바꾸지 않음): $ZSHRC"
  sed 's/^/  제거: /' "$REMOVED"
  if [ "$REGISTERED" = 0 ]; then
    say "  추가: $MARKER"
    say "  추가: $SOURCE_LINE"
  fi
  exit 0
fi

mkdir -p "$(dirname "$REAL")"
TMP_TARGET=$REAL.tmp.$$
if [ -e "$REAL" ]; then
  mkdir -p "$BACKUP"
  cp -p "$REAL" "$BACKUP/zshrc"
  # 권한을 유지하려고 원본을 복사한 뒤 내용만 바꾼다. 완성한 뒤에만 mv 한다.
  cp -p "$REAL" "$TMP_TARGET"
fi
cat "$NEW" > "$TMP_TARGET"
mv -f "$TMP_TARGET" "$REAL"
TMP_TARGET=

if [ -s "$REMOVED" ]; then
  say "제거한 중복 alias 줄: $(LC_ALL=C awk 'END { print NR }' "$REMOVED")개"
fi
say "등록 완료: $ZSHRC"
if [ -f "$BACKUP/zshrc" ]; then say "백업: $BACKUP/zshrc"; fi
exit 0
