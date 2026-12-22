#!/bin/bash

# Read JSON input from stdin
input=$(cat)

# Extract values
model_name=$(echo "$input" | jq -r '.model.display_name // empty')
cwd=$(echo "$input" | jq -r '.workspace.current_dir // empty')
project_name=$(basename "$cwd")
used_pct=$(echo "$input" | jq -r '.context_window.used_percentage // empty')
ctx_size=$(echo "$input" | jq -r '.context_window.context_window_size // empty')
rate_5h=$(echo "$input" | jq -r '.rate_limits.five_hour.used_percentage // empty')
rate_5h_resets=$(echo "$input" | jq -r '.rate_limits.five_hour.resets_at // empty')
effort_level=$(echo "$input" | jq -r '.effort.level // empty')
session_id=$(echo "$input" | jq -r '.session_id // empty')
session_id_uri=$(echo "$input" | jq -r '.session_id // empty | @uri')

# Herdr 상단 바(mem-bar mod)가 읽도록 사용량 한도를 캐시 파일로 남긴다 (rate_limits 가 있을 때만, 원자적 쓰기)
rate_cache="$HOME/.claude/state/rate-limits.json"
if echo "$input" | jq -e '.rate_limits | type == "object"' >/dev/null 2>&1; then
  mkdir -p "$(dirname "$rate_cache")"
  # 어느 계정의 값인지 캐시에 account(이메일)로 함께 남긴다. CLAUDE_CONFIG_DIR 이 있으면 그 폴더, 없으면 $HOME 의 .claude.json 에서 읽고, 못 구하면 null
  account=$(jq -r '.oauthAccount.emailAddress // empty' "${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json" 2>/dev/null)
  echo "$input" | jq -c --argjson now "$(date +%s)" --arg account "$account" \
    '.rate_limits + {updated_at: $now, account: (if $account == "" then null else $account end)}' \
    > "$rate_cache.tmp.$$" 2>/dev/null && mv -f "$rate_cache.tmp.$$" "$rate_cache"
fi

# git 브랜치 (워크스페이스 기준, 없으면 빈 값)
git_branch=$(git -C "$cwd" rev-parse --abbrev-ref HEAD 2>/dev/null)

if [ "$model_name" = "null" ]; then
  model_name=""
fi

# 모델명에서 괄호 표기(예: "(1M context)") 제거 → 모델+버전만 유지
model_name=$(echo "$model_name" | sed -E 's/ *\(.*\)//')

# Effort level color helper (강도에 따라 단일 빨강 색조의 농도 차등 → 순서를 직관적으로 표현)
# 다른 배지(핑크/초록/파랑/주황/청록)와 겹치지 않도록 빨강 계열로 통일
effort_color() {
  case "$1" in
    max) printf '48;2;200;30;30;38;2;248;248;242' ;;     # 가장 진한 빨강 + 흰 글씨
    xhigh) printf '48;2;235;70;70;38;2;248;248;242' ;;   # 진한 빨강 + 흰 글씨
    high) printf '48;2;240;120;120;38;2;40;42;54' ;;     # 중간 빨강 + 진회색 글씨
    medium) printf '48;2;240;165;165;38;2;40;42;54' ;;   # 옅은 빨강 + 진회색 글씨
    low) printf '48;2;235;205;205;38;2;40;42;54' ;;      # 가장 옅은 빨강 + 진회색 글씨
    *) printf '48;2;200;200;200;38;2;40;42;54' ;;        # 기본 밝은 회색 + 진회색 글씨
  esac
}

# Context size formatting helper (예: 200000 → 200K, 1000000 → 1M)
format_size() {
  local t=$1
  if [ "$t" -ge 1000000 ] 2>/dev/null; then
    # 정수면 소수점 제거 (1.0M → 1M)
    printf '%sM' "$(echo "scale=1; $t / 1000000" | bc -l | sed -E 's/\.0$//')"
  elif [ "$t" -ge 1000 ] 2>/dev/null; then
    printf '%.0fK' "$(echo "$t / 1000" | bc -l)"
  else
    printf '%s' "$t"
  fi
}

# Build status line
# 각 항목은 밝은 배경색 박스로 구분됩니다.
# 폰트색: 밝은 배경엔 진회색(FG_DARK), 어두운 배경엔 흰색(FG_LIGHT)
FG_DARK='38;2;40;42;54'

# 배지를 (렌더링_문자열, 가시적_너비) 쌍으로 배열에 누적
badge_rendered=()
badge_width=()

add_badge() {
  local rendered="$1"
  local label="$2"   # ANSI 없는 순수 텍스트 (너비 계산용), 양쪽 공백 1칸 포함
  badge_rendered+=("$rendered")
  badge_width+=("${#label}")
}

# 0. CUSTOMED (CLAUDE_CONFIG_DIR 이 설정되어 있고 기본값 $HOME/.claude 와 다를 때만, 가장 좌측에 표시)
# 밝은 보라 배경 + 진회색 굵은 글씨 (다른 배지의 핑크/초록/빨강/파랑/주황/청록과 구분)
config_dir="${CLAUDE_CONFIG_DIR%/}"
if [ -n "$config_dir" ] && [ "$config_dir" != "${HOME%/}/.claude" ]; then
  add_badge \
    "$(printf '\033[48;2;189;147;249;%s;1m %s \033[0m' "$FG_DARK" "CUSTOMED")" \
    " CUSTOMED "
fi

# 0-1. heka 건강 경보 (세션 시작 훅이 ~/heka-vault/store/health.line 에 쓴 문구가 있을 때만, 빨간 배경 + 흰 굵은 글씨)
# 정상이면 파일이 비어 있어 아무것도 표시하지 않는다. 문구가 길면 첫 항목만 잘라 보여준다(전체는 파일에 있다).
heka_health_file="${HEKA_VAULT:-$HOME/heka-vault}/store/health.line"
if [ -s "$heka_health_file" ]; then
  heka_health=$(head -n 1 "$heka_health_file" 2>/dev/null | sed -E 's/^heka 점검 필요: *//; s/,.*$//' | cut -c1-28)
  if [ -n "$heka_health" ]; then
    add_badge \
      "$(printf '\033[48;2;200;30;30;38;2;248;248;242;1m %s \033[0m' "heka ✗ $heka_health")" \
      " heka ✗ $heka_health "
  fi
fi

# 1. Project name (밝은 핑크 배경 + 진회색 굵은 글씨)
if [ -n "$project_name" ] && [ "$project_name" != "null" ]; then
  add_badge \
    "$(printf '\033[48;2;255;121;198;%s;1m %s \033[0m' "$FG_DARK" "$project_name")" \
    " $project_name "
fi

# 2. Model name (밝은 초록 배경 + 진회색 굵은 글씨)
if [ -n "$model_name" ]; then
  add_badge \
    "$(printf '\033[48;2;80;250;123;%s;1m %s \033[0m' "$FG_DARK" "$model_name")" \
    " $model_name "
fi

# 2-1. Effort level (effort 미지원 모델/세션이면 자동 생략)
if [ -n "$effort_level" ] && [ "$effort_level" != "null" ]; then
  add_badge \
    "$(printf '\033[%s;1m %s \033[0m' "$(effort_color "$effort_level")" "$effort_level")" \
    " $effort_level "
fi

# 3. Context usage (밝은 파랑 배경 + 진회색 글씨, 사용률 + 컨텍스트 윈도우 크기)
if [ -n "$used_pct" ]; then
  ctx_text="$(printf '%.0f%%' "$used_pct")"
  if [ -n "$ctx_size" ] && [ "$ctx_size" != "null" ]; then
    ctx_text="${ctx_text}($(format_size "$ctx_size"))"
  fi
  add_badge \
    "$(printf '\033[48;2;130;170;255;%sm %s \033[0m' "$FG_DARK" "$ctx_text")" \
    " $ctx_text "
fi

# 5. Rate limit usage (밝은 주황 배경 + 진회색 글씨, 5h 사용률 + 리셋까지 남은 시간)
if [ -n "$rate_5h" ] && [ "$rate_5h" != "null" ]; then
  rate_label="$(printf '%.0f' "$rate_5h")%"
  if [ -n "$rate_5h_resets" ] && [ "$rate_5h_resets" != "null" ]; then
    now=$(date +%s)
    remain=$((rate_5h_resets - now))
    if [ "$remain" -gt 0 ] 2>/dev/null; then
      rh=$((remain / 3600))
      rm=$(( (remain % 3600) / 60 ))
      total_min=$((rh * 60 + rm))
      rate_label="${rate_label}(${total_min}m)"
    fi
  fi
  add_badge \
    "$(printf '\033[48;2;255;184;108;%sm %s \033[0m' "$FG_DARK" "$rate_label")" \
    " $rate_label "
fi

# 6. Git branch (밝은 청록 배경 + 진회색 글씨)
if [ -n "$git_branch" ] && [ "$git_branch" != "HEAD" ]; then
  add_badge \
    "$(printf '\033[48;2;80;220;220;%sm %s \033[0m' "$FG_DARK" "$git_branch")" \
    " $git_branch "
fi

# 7. Session ID (앞 8자리 축약, 밝은 노랑 배경 + 진회색 글씨) — 항상 마지막에 표시
# OSC 8 링크를 Cmd+클릭하면 Herdr의 copy-link mod가 전체 ID를 복사한다
if [ -n "$session_id" ]; then
  short_sid="${session_id:0:8}"
  add_badge \
    "$(printf '\033]8;;%s\007\033[48;2;241;250;140;%sm %s \033[0m\033]8;;\007' "https://copy.invalid/session/${session_id_uri}" "$FG_DARK" "$short_sid")" \
    " $short_sid "
fi

# 터미널 너비에 맞춰 배지를 출력 (넘치면 줄바꿈)
cols="${COLUMNS:-80}"
current_width=0
output=""

for i in "${!badge_rendered[@]}"; do
  w="${badge_width[$i]}"
  if [ "$current_width" -gt 0 ] && [ $((current_width + w)) -gt "$cols" ]; then
    # 현재 줄이 비어 있지 않고 추가하면 넘칠 경우 → 줄바꿈
    output="${output}"$'\n'
    current_width=0
  fi
  output="${output}${badge_rendered[$i]}"
  current_width=$((current_width + w))
done

printf '%s\n' "$output"
