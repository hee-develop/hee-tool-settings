#!/bin/bash

# Antigravity CLI custom statusline (stack_with_default: true 유지)
# Git 브랜치 / 모델+effort / 컨텍스트 / 캐시 히트율 / 5시간 쿼터 (+ heka 경보)를 배지로 표시

# Read JSON input from stdin
input=$(cat)

# Default values
model_name=""
effort_level=""
cwd=""
used_pct=""
ctx_size=""
quota_rem=""
quota_reset=""
vcs_branch=""
term_width=""
cache_hit=""
transcript=""
conv_id=""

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
    | (.effort.level // .model.effort // "" | tostring | ascii_downcase) as $raw_effort
    | (if ($raw_effort | test("^(low|medium|high|xhigh|extra|max)$")) then $raw_effort
       elif ($raw_model | test("\\((low|medium|high|xhigh|extra|max)\\)\\s*$"; "i")) then
         ($raw_model | capture("\\((?<e>low|medium|high|xhigh|extra|max)\\)\\s*$"; "i") | .e | ascii_downcase)
       else "" end) as $effort
    | ($raw_model | sub(" *\\(.*\\)$"; "")) as $model_name
    | pick_quota($raw_model) as $q
    # 마지막 요청의 캐시 히트율(%). input_tokens 는 캐시에서 읽은 토큰을 뺀 값이다. 첫 응답 전에는 current_usage 가 null
    | (.context_window.current_usage // {}) as $u
    | ($u.cache_read_input_tokens // 0) as $read
    | ($read + ($u.input_tokens // 0) + ($u.cache_creation_input_tokens // 0)) as $total
    | "model_name=" + ($model_name | @sh),
      "effort_level=" + ($effort | @sh),
      "cwd=" + ((.workspace.current_dir // .cwd // "") | @sh),
      "used_pct=" + ((if .context_window.used_percentage != null then (.context_window.used_percentage | tostring) else "" end) | @sh),
      "ctx_size=" + ((if (.context_window.context_window_size // 0) > 0 then (.context_window.context_window_size | tostring) else "" end) | @sh),
      "quota_rem=" + ((if $q != null then ($q.value.remaining_fraction | tostring) else "" end) | @sh),
      "quota_reset=" + ((if ($q != null and $q.value.reset_in_seconds != null) then ($q.value.reset_in_seconds | tostring) else "" end) | @sh),
      "vcs_branch=" + ((.vcs.branch // "") | @sh),
      "term_width=" + ((if (.terminal_width // 0) > 0 then (.terminal_width | tostring) else "" end) | @sh),
      "cache_hit=" + ((if $total > 0 then ($read * 100 / $total | tostring) else "" end) | @sh),
      "transcript=" + ((.transcript_path // "") | @sh),
      "conv_id=" + ((.conversation_id // "") | @sh)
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

# Effort level color helper (강도가 높을수록 진한 파랑. Claude의 보라 계열 및 기존 AGY 배지와 구분)
effort_color() {
  case "$1" in
    max) printf '48;2;37;99;235;38;2;248;248;242' ;;        # 가장 진한 파랑 + 흰 글씨
    xhigh|extra) printf '48;2;82;139;245;38;2;248;248;242' ;; # 진한 파랑 + 흰 글씨
    high) printf '48;2;137;180;250;38;2;30;30;46' ;;        # 중간 파랑 + 진회색 글씨
    medium) printf '48;2;175;204;252;38;2;30;30;46' ;;      # 옅은 파랑 + 진회색 글씨
    low) printf '48;2;210;227;254;38;2;30;30;46' ;;         # 가장 옅은 파랑 + 진회색 글씨
    *) printf '48;2;186;194;222;38;2;30;30;46' ;;           # 밝은 회색 + 진회색 글씨
  esac
}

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

# 세션 누적 캐시 히트율(%)을 출력한다. 값이 없으면 아무것도 출력하지 않는다.
# transcript 전체를 매번 읽지 않고, 지난번 이후 추가된 부분만 읽어 상태 파일에 이어 붙인다.
# 상태 파일: 첫 줄은 읽은 바이트 수, 나머지는 "step_index 읽은토큰 전체토큰".
# 같은 step 이 다시 기록될 수 있으므로 step_index 마다 마지막 값만 합산한다.
session_cache_hit() {
  local file="$1" id="$2" dir="$HOME/.gemini/antigravity-cli/cache/statusline-hit" state offset=0 size
  [ -r "$file" ] || return 0
  case "$id" in ''|*[!A-Za-z0-9_-]*) return 0 ;; esac
  state="$dir/$id.txt"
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
      # 처음에는 cat 으로 읽는다 (macOS tail 은 큰 파일을 처음부터 내보낼 때 몇 배 느리다)
      if [ "$offset" -gt 0 ]; then tail -c "+$((offset + 1))" "$file"; else cat "$file"; fi \
        | grep -F '"input_tokens"' \
        | "$JQ_BIN" -Rr 'fromjson? | select((.input_tokens | type) == "number" and .step_index != null)
            | (.cache_read_tokens // 0) as $r | "\(.step_index) \($r) \($r + .input_tokens)"'
    } > "$state.tmp.$$" 2>/dev/null && mv -f "$state.tmp.$$" "$state"
    rm -f "$state.tmp.$$"
  fi
  [ -f "$state" ] && LC_NUMERIC=C awk 'NR > 1 { r[$1] = $2; t[$1] = $3 }
    END { for (i in t) { rs += r[i]; ts += t[i] }; if (ts > 0) print rs * 100 / ts }' "$state"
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

# 2. 모델 + effort (굵은 글씨, 배경은 effort 강도별 파랑 농도. effort 미지원 모델/세션이면 모델명만 밝은 회색 배경)
if [ "$model_name" = "null" ]; then
  model_name=""
fi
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

# 3. Context usage (민트 그린 배경 + 진회색 글씨, 사용률 + 컨텍스트 윈도우 크기)
if [ -n "$used_pct" ] && [ "$used_pct" != "null" ]; then
  ctx_text="$(LC_NUMERIC=C printf '%.0f%%' "$used_pct")"
  if [ -n "$ctx_size" ] && [ "$ctx_size" != "null" ]; then
    ctx_text="${ctx_text} @ $(format_size "$ctx_size")"
  fi
  add_badge \
    "$(printf '\033[48;2;166;227;161;%sm %s \033[0m' "$FG_DARK" "$ctx_text")" \
    " $ctx_text "
fi

# 3. 캐시 히트율 (하늘색 배경 + 진회색 글씨, "<마지막 요청>% / <세션 누적>% hit", 누적이 없으면 앞의 값만, 둘 다 없으면 생략)
session_hit=$(session_cache_hit "$transcript" "$conv_id")
if [ -n "$cache_hit" ] || [ -n "$session_hit" ]; then
  hit_label="-"
  [ -n "$cache_hit" ] && hit_label="$(LC_NUMERIC=C printf '%.0f%%' "$cache_hit")"
  [ -n "$session_hit" ] && hit_label="$hit_label / $(LC_NUMERIC=C printf '%.0f%%' "$session_hit")"
  hit_label="$hit_label hit"
  add_badge \
    "$(printf '\033[48;2;137;220;235;%sm %s \033[0m' "$FG_DARK" "$hit_label")" \
    " $hit_label "
fi

# 4. Quota usage — 5시간 기준 (버터 옐로우 배경 + 진회색 글씨, 사용률 + 리셋까지 남은 시간)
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
