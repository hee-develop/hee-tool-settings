#!/bin/bash

# Read JSON input from stdin
input=$(cat)

# Extract values
model_name=$(echo "$input" | jq -r '.model.display_name // empty')
cwd=$(echo "$input" | jq -r '.workspace.current_dir // empty')
used_pct=$(echo "$input" | jq -r '.context_window.used_percentage // empty')
ctx_size=$(echo "$input" | jq -r '.context_window.context_window_size // empty')
rate_5h=$(echo "$input" | jq -r '.rate_limits.five_hour.used_percentage // empty')
rate_5h_resets=$(echo "$input" | jq -r '.rate_limits.five_hour.resets_at // empty')
effort_level=$(echo "$input" | jq -r '.effort.level // empty')

# Herdr 상단 바(mem-bar mod)가 읽도록 사용량 한도를 캐시 파일로 남긴다 (rate_limits 가 있을 때만, 원자적 쓰기)
rate_cache="$HOME/.claude/state/rate-limits.json"
if echo "$input" | jq -e '.rate_limits | type == "object"' >/dev/null 2>&1; then
  mkdir -p "$(dirname "$rate_cache")"
  # 어느 계정의 값인지 캐시에 account(이메일)로 함께 남긴다. CLAUDE_CONFIG_DIR 이 있으면 그 폴더, 없으면 $HOME 의 .claude.json 에서 읽고, 못 구하면 null
  account=$(jq -r '.oauthAccount.emailAddress // empty' "${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json" 2>/dev/null)
  echo "$input" | jq -c --argjson now "$(date +%s)" --arg account "$account" \
    '.rate_limits + {updated_at: $now, account: (if $account == "" then null else $account end)}' \
    > "$rate_cache.tmp.$$" 2>/dev/null && mv -f "$rate_cache.tmp.$$" "$rate_cache"
  # 위 파일은 여러 계정이 서로 덮어쓰므로, 지휘관 세션이 계정별로 읽을 수 있게 설정 폴더 이름(.claude, .claude-second 등)별 파일도 남긴다
  account_dir="$HOME/.claude/state/rate-limits-by-account"
  account_key=$(basename "${CLAUDE_CONFIG_DIR:-$HOME/.claude}")
  mkdir -p "$account_dir"
  # 쉬던 세션은 마지막으로 받은 옛 값을 다시 내보낸다. 초기화 시각이 더 늦은 구간을 택하고, 같은 구간이면 큰 값을 남긴다
  account_prev=$(jq -c 'select(type == "object")' "$account_dir/$account_key.json" 2>/dev/null)
  echo "$input" | jq -c --argjson now "$(date +%s)" --arg account "$account" --argjson prev "${account_prev:-null}" '
    def newer($a; $b): ($a.resets_at // 0) as $x | ($b.resets_at // 0) as $y
      | if $x > $y + 60 then true elif $x < $y - 60 then false else ($a.used_percentage // 0) >= ($b.used_percentage // 0) end;
    .rate_limits as $r
    | (if $account == "" then null else $account end) as $acc
    | (if $prev != null and $prev.account == $acc then $prev else {} end) as $p
    | newer($r.five_hour; $p.five_hour) as $h | newer($r.seven_day; $p.seven_day) as $w
    | $r + {five_hour: (if $h then $r.five_hour else $p.five_hour end),
            seven_day: (if $w then $r.seven_day else $p.seven_day end),
            updated_at: (if $h and $w then $now else ($p.updated_at // $now) end), account: $acc}' \
    > "$account_dir/$account_key.json.tmp.$$" 2>/dev/null && mv -f "$account_dir/$account_key.json.tmp.$$" "$account_dir/$account_key.json"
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

# 0. 커스텀 설정 폴더 배지 (CLAUDE_CONFIG_DIR 이 설정되어 있고 기본값 $HOME/.claude 와 다를 때만, 가장 좌측에 표시)
# 해당 설정 폴더의 .claude.json 에서 이메일 ID(@ 앞부분)를 읽어 표시하고, 못 읽으면 CUSTOMED 로 대체한다.
# 밝은 보라 배경 + 진회색 굵은 글씨 (다른 배지의 핑크/초록/빨강/파랑/주황/청록과 구분)
config_dir="${CLAUDE_CONFIG_DIR%/}"
if [ -n "$config_dir" ] && [ "$config_dir" != "${HOME%/}/.claude" ]; then
  custom_email=$(jq -r '.oauthAccount.emailAddress // empty' "$config_dir/.claude.json" 2>/dev/null)
  custom_label="${custom_email%%@*}"
  if [ -z "$custom_label" ]; then
    custom_label="CUSTOMED"
  fi
  add_badge \
    "$(printf '\033[48;2;189;147;249;%s;1m %s \033[0m' "$FG_DARK" "$custom_label")" \
    " $custom_label "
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

# 1. Git branch (밝은 청록 배경 + 진회색 글씨)
if [ -n "$git_branch" ] && [ "$git_branch" != "HEAD" ]; then
  add_badge \
    "$(printf '\033[48;2;80;220;220;%sm %s \033[0m' "$FG_DARK" "$git_branch")" \
    " $git_branch "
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
    ctx_text="${ctx_text} [$(format_size "$ctx_size")]"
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
      rate_label="${rate_label} [${total_min}m]"
    fi
  fi
  add_badge \
    "$(printf '\033[48;2;255;184;108;%sm %s \033[0m' "$FG_DARK" "$rate_label")" \
    " $rate_label "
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
