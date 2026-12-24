#!/bin/sh
# hee-tool-settings: 모노레포 통합 CLI (status | install | capture)
#   status | install | capture [--package 이름[,이름...]] [옵션...]
# 대상 루트는 각 패키지 변수(HEE_CLAUDE_TOOLS_HOME / HEE_HERDR_TOOLS_HOME / HEE_AGY_TOOLS_HOME /
# HEE_SHELL_TOOLS_HOME)가 없을 때
# HEE_TOOL_SETTINGS_HOME(기본 $HOME)으로 폴백된다.
set -eu

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$SCRIPT_DIR/.." && pwd)

# claude-tools를 먼저 둔다: herdr-tools의 상태줄 패치가 대상 파일이 설치된 뒤에 실행된다.
ALL_PACKAGES="claude-tools,herdr-tools,agy-tools,shell-tools"
PACKAGES=
PKG_COUNT=0
PACKAGE_SET=0
HAS_PKG_ONLY_OPT=0

die() { echo "오류: $*" >&2; exit 2; }

usage() {
  cat <<USAGE
사용법: sh scripts/hee-tool-settings.sh <status|install|capture> [--package 이름[,이름...]] [옵션...]
  status    선택한 패키지의 저장소와 설치본 차이 표시 (차이 있으면 종료코드 1)
  install   선택한 패키지 설치
  capture   설치본 -> 저장소 역복사

옵션:
  --package 이름[,이름...]  실행할 패키지 선택 (기본: claude-tools,herdr-tools,agy-tools,shell-tools)
                            지원 패키지: claude-tools, herdr-tools, agy-tools, shell-tools
  --dry-run                 실제 변경 없이 미리 보기
  --force                   capture 시 미커밋 변경이 있어도 진행
  -h, --help                도움말 표시
  그 외 패키지 전용 옵션(--only, --skip-notify 등)은 --package로 단일 패키지를 지정해 전달합니다.

환경변수:
  HEE_TOOL_SETTINGS_HOME    대상 홈 루트 (기본 \$HOME).
                            각 패키지의 HEE_CLAUDE_TOOLS_HOME / HEE_HERDR_TOOLS_HOME / HEE_AGY_TOOLS_HOME /
                            HEE_SHELL_TOOLS_HOME이 설정되지 않았을 때 폴백으로 사용됩니다.
USAGE
}

parse_packages() {
  remaining=$1
  case "$remaining" in
    ""|,*|*,|*,,*) die "--package에는 쉼표로 구분한 패키지 이름이 필요합니다" ;;
  esac
  while [ -n "$remaining" ]; do
    name=${remaining%%,*}
    case "$name" in
      claude-tools|herdr-tools|agy-tools|shell-tools) ;;
      *) die "알 수 없는 패키지: $name" ;;
    esac
    case ",$PACKAGES," in
      *",$name,"*) ;;
      *)
        PACKAGES=${PACKAGES:+$PACKAGES,}$name
        PKG_COUNT=$((PKG_COUNT + 1))
        ;;
    esac
    case "$remaining" in
      *,*) remaining=${remaining#*,} ;;
      *) break ;;
    esac
  done
}

package_script() {
  case "$1" in
    claude-tools) printf '%s\n' "$REPO/packages/claude-tools/scripts/claude-tools.sh" ;;
    herdr-tools) printf '%s\n' "$REPO/packages/herdr-tools/scripts/hee-herdr-tools.sh" ;;
    agy-tools) printf '%s\n' "$REPO/packages/agy-tools/scripts/agy-tools.sh" ;;
    shell-tools) printf '%s\n' "$REPO/packages/shell-tools/scripts/shell-tools.sh" ;;
    *) die "알 수 없는 패키지: $1" ;;
  esac
}

[ $# -ge 1 ] || { usage; exit 2; }
SUB=$1
shift

case "$SUB" in
  status|install|capture) ;;
  -h|--help|help) usage; exit 0 ;;
  *) usage; exit 2 ;;
esac

rem=$#
while [ "$rem" -gt 0 ]; do
  arg=$1
  shift
  rem=$((rem - 1))
  case "$arg" in
    --package)
      [ "$rem" -ge 1 ] || die "--package에는 쉼표로 구분한 패키지 이름이 필요합니다"
      [ "$PACKAGE_SET" = 0 ] || die "--package는 한 번만 지정하세요"
      PACKAGE_SET=1
      parse_packages "$1"
      shift
      rem=$((rem - 1))
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --dry-run|--force)
      set -- "$@" "$arg"
      ;;
    *)
      HAS_PKG_ONLY_OPT=1
      set -- "$@" "$arg"
      ;;
  esac
done

if [ "$PACKAGE_SET" = 0 ]; then
  parse_packages "$ALL_PACKAGES"
fi

if [ "$HAS_PKG_ONLY_OPT" = 1 ] && [ "$PKG_COUNT" -gt 1 ]; then
  die "패키지 전용 옵션은 --package로 단일 패키지를 지정해 사용하세요"
fi

final_rc=0
remaining=$PACKAGES
while [ -n "$remaining" ]; do
  pkg=${remaining%%,*}
  script=$(package_script "$pkg")
  echo "=== $pkg ==="
  rc=0
  if [ -f "$script" ]; then
    sh "$script" "$SUB" "$@" || rc=$?
  else
    echo "오류: 패키지 스크립트를 찾을 수 없습니다: $script" >&2
    rc=2
  fi
  if [ "$SUB" = status ]; then
    if [ "$rc" -ge 2 ]; then
      final_rc=2
    elif [ "$rc" -eq 1 ] && [ "$final_rc" -lt 2 ]; then
      final_rc=1
    fi
  elif [ "$rc" -ne 0 ]; then
    exit "$rc"
  fi
  case "$remaining" in
    *,*) remaining=${remaining#*,} ;;
    *) break ;;
  esac
done

exit "$final_rc"
