#!/bin/bash

# Antigravity CLI custom statusline (stack_with_default: true 전제)
# 기본 statusline과 겹치는 항목(mode, model, effort)은 제외하고
# Git 브랜치 / 컨텍스트 / 5시간 쿼터 (+ heka 경보)를 Claude 스타일 배지로 표시

# Read JSON input from stdin
input=$(cat)

# Default values
cwd=""
used_pct=""
ctx_size=""
quota_rem=""
quota_reset=""
vcs_branch=""
term_width=""

# Single jq invocation for performance
JQ_BIN="${JQ_BIN:-$(command -v jq || echo /usr/bin/jq)}"
if [ -n "$input" ] && [ -x "$JQ_BIN" ]; then
  parsed=$("$JQ_BIN" -r '
    def pick_quota($model):
      (.quota // {})
      | to_entries
      | map(select((.value.disabled // false | not) and (.value.remaining_fraction | type == "number")))
      | if length == 0 then null
        else
          # 5시간 버킷(-5h) 우선 필터링 (없으면 전체 버킷 폴백)
          (map(select(.key | ascii_downcase | test("(^|[-_])5h$")))) as $five_h
          | (if ($five_h | length) > 0 then $five_h else . end) as $pool
          # 현재 모델 계열에 맞는 버킷 선택 (Gemini → gemini-*, Claude 등 3P 모델 → claude-* 또는 3p-*)
          | ($model | ascii_downcase) as $m
          | (if ($m | contains("gemini")) then
               ($pool | map(select(.key | ascii_downcase | contains("gemini"))))
             elif ($m | contains("claude")) then
               ($pool | map(select(.key | ascii_downcase | contains("claude")))) as $c
               | if ($c | length) > 0 then $c
                 else ($pool | map(select(.key | ascii_downcase | test("(^|[-_])3p($|[-_])"))))
                 end
             elif ($m | length) > 0 then
               ($pool | map(select(.key | ascii_downcase | test("(^|[-_])3p($|[-_])"))))
             else [] end) as $matched
          | (if ($matched | length) > 0 then $matched else $pool end)
          | sort_by(.value.remaining_fraction, (.value.reset_in_seconds // 999999999))
          | first
        end;

    (.model.display_name // "") as $raw_model
    | pick_quota($raw_model) as $q
    | "cwd=" + ((.workspace.current_dir // .cwd // "") | @sh),
      "used_pct=" + ((if .context_window.used_percentage != null then (.context_window.used_percentage | tostring) else "" end) | @sh),
      "ctx_size=" + ((if (.context_window.context_window_size // 0) > 0 then (.context_window.context_window_size | tostring) else "" end) | @sh),
      "quota_rem=" + ((if $q != null then ($q.value.remaining_fraction | tostring) else "" end) | @sh),
      "quota_reset=" + ((if ($q != null and $q.value.reset_in_seconds != null) then ($q.value.reset_in_seconds | tostring) else "" end) | @sh),
      "vcs_branch=" + ((.vcs.branch // "") | @sh),
      "term_width=" + ((if (.terminal_width // 0) > 0 then (.terminal_width | tostring) else "" end) | @sh)
  ' <<< "$input" 2>/dev/null)
  if [ -n "$parsed" ]; then
    eval "$parsed"
  fi
fi

# git 브랜치 (JSON의 vcs.branch 우선, 없으면 워크스페이스 기준 git 조회)
git_branch="$vcs_branch"
if [ -z "$git_branch" ] && [ -n "$cwd" ] && [ -d "$cwd" ]; then
  git_branch=$(git -C "$cwd" rev-parse --abbrev-ref HEAD 2>/dev/null || true)
fi

# Context size formatting helper (예: 200000 → 200K, 1048576 → 1M)
format_size() {
  LC_NUMERIC=C awk -v t="$1" 'BEGIN {
    if (t >= 1000000) {
      s = sprintf("%.1f", t / 1000000)
      sub(/\.0$/, "", s)
      printf "%sM", s
    } else if (t >= 1000) {
      printf "%.0fK", t / 1000
    } else {
      printf "%d", t
    }
  }'
}

# Build status line (Catppuccin 파스텔 톤 — Claude Code 상태줄과 같은 계열이지만 항목별 색 배치를 달리해 구분)
# 각 항목은 밝은 배경색 박스로 구분됩니다.
# 폰트색: 밝은 배경엔 진회색(FG_DARK), 어두운 배경엔 흰색(FG_LIGHT)
FG_DARK='38;2;30;30;46'

# 배지를 (렌더링_문자열, 가시적_너비) 쌍으로 배열에 누적
badge_rendered=()
badge_width=()

add_badge() {
  local rendered="$1"
  local label="$2"   # ANSI 없는 순수 텍스트 (너비 계산용), 양쪽 공백 1칸 포함
  badge_rendered+=("$rendered")
  badge_width+=("${#label}")
}

# 0. heka 건강 경보 (~/heka-vault/store/health.line 에 문구가 있을 때만, 진빨강 배경 + 흰 굵은 글씨)
heka_health_file="${HEKA_VAULT:-$HOME/heka-vault}/store/health.line"
if [ -s "$heka_health_file" ]; then
  heka_health=$(head -n 1 "$heka_health_file" 2>/dev/null | sed -E 's/^heka 점검 필요: *//; s/,.*$//' | cut -c1-28)
  if [ -n "$heka_health" ]; then
    add_badge \
      "$(printf '\033[48;2;210;15;57;38;2;248;248;242;1m %s \033[0m' "heka ✗ $heka_health")" \
      " heka ✗ $heka_health "
  fi
fi

# 1. Git branch (피치 배경 + 진회색 글씨)
if [ -n "$git_branch" ] && [ "$git_branch" != "HEAD" ]; then
  add_badge \
    "$(printf '\033[48;2;250;179;135;%sm %s \033[0m' "$FG_DARK" "$git_branch")" \
    " $git_branch "
fi

# 2. Context usage (민트 그린 배경 + 진회색 글씨, 사용률 + 컨텍스트 윈도우 크기)
if [ -n "$used_pct" ] && [ "$used_pct" != "null" ]; then
  ctx_text="$(LC_NUMERIC=C printf '%.0f%%' "$used_pct")"
  if [ -n "$ctx_size" ] && [ "$ctx_size" != "null" ]; then
    ctx_text="${ctx_text} @ $(format_size "$ctx_size")"
  fi
  add_badge \
    "$(printf '\033[48;2;166;227;161;%sm %s \033[0m' "$FG_DARK" "$ctx_text")" \
    " $ctx_text "
fi

# 3. Quota usage — 5시간 기준 (버터 옐로우 배경 + 진회색 글씨, 사용률 + 리셋까지 남은 시간)
if [ -n "$quota_rem" ] && [ "$quota_rem" != "null" ]; then
  quota_used=$(LC_NUMERIC=C awk -v r="$quota_rem" 'BEGIN { u = (1 - r) * 100; if (u < 0) u = 0; if (u > 100) u = 100; printf "%.0f", u }')
  quota_label="${quota_used}%"
  if [ -n "$quota_reset" ] && [ "$quota_reset" != "null" ]; then
    remain="${quota_reset%.*}"
    if [ "$remain" -gt 0 ] 2>/dev/null; then
      if [ "$remain" -ge 86400 ]; then
        rd=$((remain / 86400))
        rh=$(((remain % 86400) / 3600))
        if [ "$rh" -gt 0 ]; then
          quota_label="${quota_label} / ~${rd}d${rh}h"
        else
          quota_label="${quota_label} / ~${rd}d"
        fi
      else
        total_min=$((remain / 60))
        if [ "$total_min" -le 0 ]; then
          total_min=1
        fi
        quota_label="${quota_label} / ~${total_min}m"
      fi
    fi
  fi
  add_badge \
    "$(printf '\033[48;2;249;226;175;%sm %s \033[0m' "$FG_DARK" "$quota_label")" \
    " $quota_label "
fi

# 터미널 너비에 맞춰 배지를 출력 (넘치면 줄바꿈)
cols="${term_width:-${COLUMNS:-80}}"
case "$cols" in
  ''|*[!0-9]*) cols=80 ;;
esac
if [ "$cols" -le 0 ]; then
  cols=80
fi

current_width=0
output=""

for i in "${!badge_rendered[@]}"; do
  w="${badge_width[$i]}"
  if [ "$current_width" -gt 0 ] && [ $((current_width + w)) -gt "$cols" ]; then
    output="${output}"$'\n'
    current_width=0
  fi
  output="${output}${badge_rendered[$i]}"
  current_width=$((current_width + w))
done

printf '%s\n' "$output"
