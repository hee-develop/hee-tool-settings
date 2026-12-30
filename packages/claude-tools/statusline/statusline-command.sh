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
transcript=$(echo "$input" | jq -r '.transcript_path // empty')
# 마지막 요청의 캐시 히트율(%) = 캐시에서 읽은 토큰 / 전체 입력 토큰 (첫 요청 전이나 압축 직후에는 current_usage 가 null 이라 빈 값)
cache_hit=$(echo "$input" | jq -r '.context_window.current_usage // empty
  | (.cache_read_input_tokens // 0) as $r
  | ($r + (.input_tokens // 0) + (.cache_creation_input_tokens // 0)) as $t
  | if $t > 0 then $r * 100 / $t else empty end')
# 캐시가 식었는지 여부 (prompt_cache.warm 이 false 이고 caching_observed 가 false 가 아닐 때만 "1")
cache_cold=$(echo "$input" | jq -r '
  if (.prompt_cache | type == "object")
     and (.prompt_cache.warm == false)
     and (.prompt_cache.caching_observed != false)
  then "1" else empty end')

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

# Effort level color helper (강도가 높을수록 진한 보라. 빨강은 heka 경보 전용으로 남긴다)
effort_color() {
  case "$1" in
    max) printf '48;2;133;72;220;38;2;248;248;242' ;;    # 가장 진한 보라 + 흰 글씨
    xhigh) printf '48;2;176;127;240;38;2;30;30;46' ;;    # 진한 보라 + 진회색 글씨
    high) printf '48;2;203;166;247;38;2;30;30;46' ;;     # 중간 보라 + 진회색 글씨
    medium) printf '48;2;217;200;249;38;2;30;30;46' ;;   # 옅은 보라 + 진회색 글씨
    low) printf '48;2;230;221;248;38;2;30;30;46' ;;      # 가장 옅은 보라 + 진회색 글씨
    *) printf '48;2;186;194;222;38;2;30;30;46' ;;        # 밝은 회색 + 진회색 글씨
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

# 세션 누적 캐시 히트율(%)을 출력한다. 값이 없으면 아무것도 출력하지 않는다.
# transcript 는 수백 MB 까지 커지므로 매번 다 읽지 않고, 지난번 이후 추가된 부분만 읽어 상태 파일에 이어 붙인다.
# 상태 파일: 첫 줄은 읽은 바이트 수, 나머지는 "message.id 읽은토큰 전체토큰".
# 한 응답이 여러 줄로 기록되며 usage 가 반복되므로 message.id 마다 마지막 값만 합산한다.
session_cache_hit() {
  local file="$1" dir="$HOME/.claude/state/cache-hit" state offset=0 size
  [ -r "$file" ] || return 0
  state="$dir/$(basename "$file" .jsonl).txt"
  size=$(($(wc -c < "$file")))
  if [ -f "$state" ]; then
    offset=$(head -n 1 "$state")
    case "$offset" in ''|*[!0-9]*) offset=0 ;; esac
    [ "$offset" -gt "$size" ] && offset=0
  else
    mkdir -p "$dir"
    find "$dir" -type f \( -mtime +30 -o -name '*.tmp.*' -mmin +60 \) -delete 2>/dev/null
  fi
  # 마지막 줄이 아직 쓰이는 중(개행 없음)이면 이번에는 건너뛴다
  if [ "$size" -gt "$offset" ] && [ -z "$(tail -c "+$size" "$file" | head -c 1)" ]; then
    {
      echo "$size"
      [ "$offset" -gt 0 ] && tail -n +2 "$state"
      # 그사이 늘어난 줄까지 읽혀도 다음번에 같은 id 로 다시 읽어 합산은 그대로다
      # 처음에는 cat 으로 읽는다 (macOS tail 은 큰 파일을 처음부터 내보낼 때 몇 배 느리다)
      if [ "$offset" -gt 0 ]; then tail -c "+$((offset + 1))" "$file"; else cat "$file"; fi \
        | grep -F '"cache_read_input_tokens"' \
        | jq -Rr 'fromjson? | select(.type == "assistant" and .message.id != null and .message.usage != null)
            | .message as $m | ($m.usage.cache_read_input_tokens // 0) as $r
            | "\($m.id) \($r) \($r + ($m.usage.input_tokens // 0) + ($m.usage.cache_creation_input_tokens // 0))"'
    } > "$state.tmp.$$" 2>/dev/null && mv -f "$state.tmp.$$" "$state"
    rm -f "$state.tmp.$$"
  fi
  [ -f "$state" ] && awk 'NR > 1 { r[$1] = $2; t[$1] = $3 }
    END { for (i in t) { rs += r[i]; ts += t[i] }; if (ts > 0) print rs * 100 / ts }' "$state"
}

# Build status line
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

# 0. 커스텀 설정 폴더 배지 (CLAUDE_CONFIG_DIR 이 설정되어 있고 기본값 $HOME/.claude 와 다를 때만, 가장 좌측에 표시)
# 해당 설정 폴더의 .claude.json 에서 이메일 ID(@ 앞부분)를 읽어 표시하고, 못 읽으면 CUSTOMED 로 대체한다.
# 노랑 배경 + 진회색 굵은 글씨 (다른 배지와 겹치지 않는 색)
config_dir="${CLAUDE_CONFIG_DIR%/}"
if [ -n "$config_dir" ] && [ "$config_dir" != "${HOME%/}/.claude" ]; then
  custom_email=$(jq -r '.oauthAccount.emailAddress // empty' "$config_dir/.claude.json" 2>/dev/null)
  custom_label="${custom_email%%@*}"
  if [ -z "$custom_label" ]; then
    custom_label="CUSTOMED"
  fi
  add_badge \
    "$(printf '\033[48;2;249;226;175;%s;1m %s \033[0m' "$FG_DARK" "$custom_label")" \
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

# 1. Git branch (민트 배경 + 진회색 글씨)
if [ -n "$git_branch" ] && [ "$git_branch" != "HEAD" ]; then
  add_badge \
    "$(printf '\033[48;2;148;226;213;%sm %s \033[0m' "$FG_DARK" "$git_branch")" \
    " $git_branch "
fi

# 2. 모델 + effort (굵은 글씨, 배경은 effort 강도 색. effort 미지원 모델/세션이면 모델명만 밝은 회색 배경으로 표시)
if [ "$effort_level" = "null" ]; then
  effort_level=""
fi
model_label="${model_name}${effort_level:+ $effort_level}"
model_label="${model_label# }"
if [ -n "$model_label" ]; then
  if [ -n "$effort_level" ]; then
    model_color="$(effort_color "$effort_level")"
  else
    model_color="48;2;186;194;222;$FG_DARK"
  fi
  add_badge \
    "$(printf '\033[%s;1m %s \033[0m' "$model_color" "$model_label")" \
    " $model_label "
fi

# 3. Context usage (파랑 배경 + 진회색 글씨, 사용률 + 컨텍스트 윈도우 크기)
if [ -n "$used_pct" ]; then
  ctx_text="$(printf '%.0f%%' "$used_pct")"
  if [ -n "$ctx_size" ] && [ "$ctx_size" != "null" ]; then
    ctx_text="${ctx_text} @ $(format_size "$ctx_size")"
  fi
  add_badge \
    "$(printf '\033[48;2;137;180;250;%sm %s \033[0m' "$FG_DARK" "$ctx_text")" \
    " $ctx_text "
fi

# 4. 캐시 히트율 (초록 배경 + 진회색 글씨, "<마지막 요청>% / <세션 누적>% hit", 식었을 때는 회색 배경 + 끝에 "COLD", 누적이 없으면 앞의 값만, 둘 다 없으면 생략)
session_hit=$(session_cache_hit "$transcript")
if [ -n "$cache_hit" ] || [ -n "$session_hit" ]; then
  hit_label="-"
  [ -n "$cache_hit" ] && hit_label="$(printf '%.0f%%' "$cache_hit")"
  [ -n "$session_hit" ] && hit_label="$hit_label / $(printf '%.0f%%' "$session_hit")"
  hit_label="$hit_label hit"
  hit_bg='48;2;166;227;161'
  if [ -n "$cache_cold" ]; then
    hit_label="$hit_label COLD"
    hit_bg='48;2;186;194;222'
  fi
  add_badge \
    "$(printf '\033[%s;%sm %s \033[0m' "$hit_bg" "$FG_DARK" "$hit_label")" \
    " $hit_label "
fi

# 5. Rate limit usage (살구 배경 + 진회색 글씨, 5h 사용률 + 리셋까지 남은 시간)
if [ -n "$rate_5h" ] && [ "$rate_5h" != "null" ]; then
  rate_label="$(printf '%.0f' "$rate_5h")%"
  if [ -n "$rate_5h_resets" ] && [ "$rate_5h_resets" != "null" ]; then
    now=$(date +%s)
    remain=$((rate_5h_resets - now))
    if [ "$remain" -gt 0 ] 2>/dev/null; then
      rh=$((remain / 3600))
      rm=$(( (remain % 3600) / 60 ))
      total_min=$((rh * 60 + rm))
      rate_label="${rate_label} / ~${total_min}m"
    fi
  fi
  add_badge \
    "$(printf '\033[48;2;250;179;135;%sm %s \033[0m' "$FG_DARK" "$rate_label")" \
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
