#!/bin/bash

# Antigravity CLI custom statusline (stack_with_default: true 유지)
# Git 브랜치 / 모델+effort / 컨텍스트 / 캐시 히트율 / 5시간 쿼터 (+ heka 경보)를 배지로 표시

# Read JSON input directly via single jq invocation for performance
JQ_BIN="${JQ_BIN:-$(command -v jq 2>/dev/null || echo /usr/bin/jq)}"
model_name=""
effort_level=""
cwd=""
ctx_text=""
quota_label=""
vcs_branch=""
term_width=""
cache_hit=""
transcript=""
conv_id=""

if [ -x "$JQ_BIN" ]; then
  parsed=$("$JQ_BIN" -r '
    def str: if type == "string" then . else "" end;

    def fmt_size:
      if . >= 1000000 then
        ((. / 100000) | round) as $d
        | if ($d % 10) == 0 then "\($d / 10 | floor)M" else "\($d / 10 | floor).\($d % 10)M" end
      elif . >= 1000 then
        ((. / 1000) | round | tostring) + "K"
      else
        (. | floor | tostring)
      end;

    def fmt_reset:
      floor as $rem
      | if $rem <= 0 then ""
        elif $rem >= 86400 then
          ($rem / 86400 | floor) as $rd
          | (($rem % 86400) / 3600 | floor) as $rh
          | if $rh > 0 then " / ~\($rd)d\($rh)h" else " / ~\($rd)d" end
        else
          (($rem / 60 | floor) | if . <= 0 then 1 else . end) as $tm
          | " / ~\($tm)m"
        end;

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

    (try (.model.display_name // "") catch "" | str) as $raw_model
    | (try ((.effort.level // .model.effort // "" | tostring | ascii_downcase) as $raw_effort
        | if ($raw_effort | test("^(low|medium|high|xhigh|extra|max)$")) then $raw_effort
          elif ($raw_model | test("\\((low|medium|high|xhigh|extra|max)\\)\\s*$"; "i")) then
            ($raw_model | capture("\\((?<e>low|medium|high|xhigh|extra|max)\\)\\s*$"; "i") | .e | ascii_downcase)
          else "" end) catch "") as $effort
    | (try ($raw_model | sub(" *\\(.*\\)$"; "")) catch "") as $model_name
    | (try pick_quota($raw_model) catch null) as $q
    | (try (if .context_window.used_percentage != null then
         "\(.context_window.used_percentage | round)%\(if (.context_window.context_window_size // 0) > 0 then " @ " + (.context_window.context_window_size | fmt_size) else "" end)"
       else "" end) catch "") as $ctx_text
    | (try (if $q != null then
         (((1 - $q.value.remaining_fraction) * 100 | if . < 0 then 0 elif . > 100 then 100 else . end | round | tostring) + "%")
         + (if $q.value.reset_in_seconds != null then ($q.value.reset_in_seconds | fmt_reset) else "" end)
       else "" end) catch "") as $quota_label
    # 마지막 요청의 캐시 히트율(%). input_tokens 는 캐시에서 읽은 토큰을 뺀 값이다. 첫 응답 전에는 current_usage 가 null
    | (try ((.context_window.current_usage // {}) as $u
        | ($u.cache_read_input_tokens // 0) as $read
        | ($read + ($u.input_tokens // 0) + ($u.cache_creation_input_tokens // 0)) as $total
        | if $total > 0 then ($read * 100 / $total | round | tostring) else "" end) catch "") as $cache_hit
    | "model_name=" + ($model_name | str | @sh),
      "effort_level=" + ($effort | str | @sh),
      "cwd=" + ((try (.workspace.current_dir // .cwd // "") catch "") | str | @sh),
      "ctx_text=" + ($ctx_text | str | @sh),
      "quota_label=" + ($quota_label | str | @sh),
      "vcs_branch=" + ((try (.vcs.branch // "") catch "") | str | @sh),
      "term_width=" + ((try (if (.terminal_width // 0) > 0 then (.terminal_width | tostring) else "" end) catch "") | str | @sh),
      "cache_hit=" + ($cache_hit | str | @sh),
      "transcript=" + ((try (.transcript_path // "") catch "") | str | @sh),
      "conv_id=" + ((try (.conversation_id // "") catch "") | str | @sh)
  ' 2>/dev/null)
  if [ -n "$parsed" ]; then
    eval "$parsed"
  fi
fi

# git 브랜치 (JSON의 vcs.branch 우선, 없으면 .git/HEAD 직접 조회)
read_git_branch() {
  local dir="$1" parent="" head_file="" gitdir="" head_line=""
  git_branch=""
  [ -n "$dir" ] && [ -d "$dir" ] || return 0
  while :; do
    if [ -d "$dir/.git" ]; then
      head_file="$dir/.git/HEAD"
      break
    elif [ -f "$dir/.git" ]; then
      IFS= read -r gitdir < "$dir/.git" 2>/dev/null || true
      gitdir="${gitdir%$'\r'}"
      case "$gitdir" in
        "gitdir: "*)
          gitdir="${gitdir#gitdir: }"
          case "$gitdir" in
            /*) head_file="$gitdir/HEAD" ;;
            *) head_file="$dir/$gitdir/HEAD" ;;
          esac
          ;;
      esac
      break
    fi
    parent="${dir%/*}"
    [ -z "$parent" ] && parent="/"
    [ "$parent" = "$dir" ] && return 0
    dir="$parent"
  done
  [ -r "$head_file" ] || return 0
  IFS= read -r head_line < "$head_file" 2>/dev/null || true
  case "$head_line" in
    "ref: refs/heads/.invalid")
      git_branch=$(git -C "$1" rev-parse --abbrev-ref HEAD 2>/dev/null || true)
      ;;
    "ref: refs/heads/"*)
      git_branch="${head_line#ref: refs/heads/}"
      ;;
    *)
      git_branch=""
      ;;
  esac
}

git_branch="$vcs_branch"
if [ -z "$git_branch" ]; then
  read_git_branch "$cwd"
fi

# Effort level color helper (강도가 높을수록 진한 파랑. Claude의 보라 계열 및 기존 AGY 배지와 구분)
EFFORT_COLOR=""
set_effort_color() {
  case "$1" in
    max) EFFORT_COLOR='48;2;37;99;235;38;2;248;248;242' ;;        # 가장 진한 파랑 + 흰 글씨
    xhigh|extra) EFFORT_COLOR='48;2;82;139;245;38;2;248;248;242' ;; # 진한 파랑 + 흰 글씨
    high) EFFORT_COLOR='48;2;137;180;250;38;2;30;30;46' ;;        # 중간 파랑 + 진회색 글씨
    medium) EFFORT_COLOR='48;2;175;204;252;38;2;30;30;46' ;;      # 옅은 파랑 + 진회색 글씨
    low) EFFORT_COLOR='48;2;210;227;254;38;2;30;30;46' ;;         # 가장 옅은 파랑 + 진회색 글씨
    *) EFFORT_COLOR='48;2;186;194;222;38;2;30;30;46' ;;           # 밝은 회색 + 진회색 글씨
  esac
}

# 세션 누적 캐시 히트율(%)을 전역 변수 session_hit 에 저장한다. 값이 없으면 빈 문자열.
# transcript 전체를 매번 읽지 않고, 지난번 이후 추가된 부분만 읽어 상태 파일에 이어 붙인다.
# 상태 파일: 첫 줄은 "읽은바이트수 캐시히트율(%)", 나머지는 "step_index 읽은토큰 전체토큰".
# 같은 step 이 다시 기록될 수 있으므로 step_index 마다 마지막 값만 합산한다.
session_hit=""
session_cache_hit() {
  local file="$1" id="$2" dir="$HOME/.gemini/antigravity-cli/cache/statusline-hit" state offset=0 cached_hit="" size need_update=0 new_offset
  session_hit=""
  [ -r "$file" ] || return 0
  case "$id" in ''|*[!A-Za-z0-9_-]*) return 0 ;; esac
  state="$dir/$id.txt"
  size=$(/usr/bin/stat -f %z "$file" 2>/dev/null || wc -c < "$file")
  size=$((size))
  if [ -f "$state" ]; then
    IFS=' ' read -r offset cached_hit < "$state"
    case "$offset" in ''|*[!0-9]*) offset=0; cached_hit="" ;; esac
    if [ "$offset" -gt "$size" ]; then
      offset=0
      cached_hit=""
    fi
  else
    [ -d "$dir" ] || mkdir -p "$dir"
    find "$dir" -type f \( -mtime +30 -o -name '*.tmp.*' -mmin +60 \) -delete 2>/dev/null
  fi
  if [ "$size" -eq "$offset" ] && [ -n "$cached_hit" ]; then
    [ "$cached_hit" != "-" ] && session_hit="$cached_hit"
    return 0
  fi
  # 마지막 줄이 아직 쓰이는 중(개행 없음)이면 이번에는 건너뛴다
  if [ "$size" -gt "$offset" ] && [ -z "$(tail -c 1 "$file")" ]; then
    need_update=1
  fi
  if [ "$need_update" -eq 1 ] || { [ -f "$state" ] && [ -z "$cached_hit" ]; }; then
    new_offset="$offset"
    [ "$need_update" -eq 1 ] && new_offset="$size"
    local jq_filter='
      ($prev | split("\n") | .[1:] | reduce .[] as $line ({};
        ($line | split(" ")) as $p
        | if ($p | length) >= 3 then .[$p[0]] = [($p[1] | tonumber), ($p[2] | tonumber)] else . end
      )) as $init
      | (if $upd == 1 then
          reduce (inputs | select(contains("\"input_tokens\"")) | fromjson?
            | select((.input_tokens | type) == "number" and .step_index != null)) as $item ($init;
            ($item.cache_read_tokens // 0) as $r
            | .[($item.step_index | tostring)] = [$r, ($r + $item.input_tokens)]
          )
        else $init end) as $map
      | ($map | to_entries) as $entries
      | ($entries | map(.value[0]) | add // 0) as $rs
      | ($entries | map(.value[1]) | add // 0) as $ts
      | (if $ts > 0 then ($rs * 100 / $ts | round | tostring) else "-" end) as $pct
      | "\($sz) \($pct)",
        ($entries[] | "\(.key) \(.value[0]) \(.value[1])")
    '
    local prev_args=(--arg prev "")
    [ "$offset" -gt 0 ] && [ -f "$state" ] && prev_args=(--rawfile prev "$state")
    if {
      if [ "$need_update" -eq 1 ]; then
        if [ "$offset" -gt 0 ]; then
          tail -c "+$((offset + 1))" "$file" | "$JQ_BIN" -Rrn "${prev_args[@]}" --argjson upd 1 --argjson sz "$new_offset" "$jq_filter"
        else
          "$JQ_BIN" -Rrn "${prev_args[@]}" --argjson upd 1 --argjson sz "$new_offset" "$jq_filter" < "$file"
        fi
      else
        "$JQ_BIN" -Rrn "${prev_args[@]}" --argjson upd 0 --argjson sz "$new_offset" "$jq_filter" < /dev/null
      fi
    } > "$state.tmp.$$" 2>/dev/null && mv -f "$state.tmp.$$" "$state"; then
      IFS=' ' read -r _ cached_hit < "$state"
    else
      rm -f "$state.tmp.$$"
    fi
  fi
  [ -n "$cached_hit" ] && [ "$cached_hit" != "-" ] && session_hit="$cached_hit"
}

# Build status line (Catppuccin 파스텔 톤 — Claude Code 상태줄과 같은 계열이지만 항목별 색 배치를 달리해 구분)
# 각 항목은 밝은 배경색 박스로 구분됩니다.
# 폰트색: 밝은 배경엔 진회색(FG_DARK), 어두운 배경엔 흰색(FG_LIGHT)
FG_DARK='38;2;30;30;46'

# 배지를 (렌더링_문자열, 가시적_너비) 쌍으로 배열에 누적
badge_rendered=()
badge_width=()

add_badge() {
  local rendered label=" $2 "
  printf -v rendered '\033[%sm%s\033[0m' "$1" "$label"
  badge_rendered+=("$rendered")
  badge_width+=("${#label}")
}

# 0. heka 건강 경보 (~/heka-vault/store/health.line 에 문구가 있을 때만, 진빨강 배경 + 흰 굵은 글씨)
heka_health_file="${HEKA_VAULT:-$HOME/heka-vault}/store/health.line"
if [ -s "$heka_health_file" ]; then
  heka_health=""
  IFS= read -r heka_health < "$heka_health_file" 2>/dev/null || true
  heka_health="${heka_health#heka 점검 필요:}"
  while [ "${heka_health# }" != "$heka_health" ]; do heka_health="${heka_health# }"; done
  heka_health="${heka_health%%,*}"
  heka_health="${heka_health:0:28}"
  if [ -n "$heka_health" ]; then
    add_badge "48;2;210;15;57;38;2;248;248;242;1" "heka ✗ $heka_health"
  fi
fi

# 1. Git branch (피치 배경 + 진회색 글씨)
if [ -n "$git_branch" ] && [ "$git_branch" != "HEAD" ]; then
  add_badge "48;2;250;179;135;$FG_DARK" "$git_branch"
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
    set_effort_color "$effort_level"
    model_color="$EFFORT_COLOR"
  else
    model_color="48;2;186;194;222;$FG_DARK"
  fi
  add_badge "$model_color;1" "$model_label"
fi

# 3. Context usage (민트 그린 배경 + 진회색 글씨, 사용률 + 컨텍스트 윈도우 크기)
if [ -n "$ctx_text" ]; then
  add_badge "48;2;166;227;161;$FG_DARK" "$ctx_text"
fi

# 3. 캐시 히트율 (하늘색 배경 + 진회색 글씨, "<마지막 요청>% / <세션 누적>% hit", 누적이 없으면 앞의 값만, 둘 다 없으면 생략)
session_cache_hit "$transcript" "$conv_id"
if [ -n "$cache_hit" ] || [ -n "$session_hit" ]; then
  hit_label="-"
  [ -n "$cache_hit" ] && hit_label="${cache_hit}%"
  [ -n "$session_hit" ] && hit_label="$hit_label / ${session_hit}%"
  hit_label="$hit_label hit"
  add_badge "48;2;137;220;235;$FG_DARK" "$hit_label"
fi

# 4. Quota usage — 5시간 기준 (버터 옐로우 배경 + 진회색 글씨, 사용률 + 리셋까지 남은 시간)
if [ -n "$quota_label" ]; then
  add_badge "48;2;249;226;175;$FG_DARK" "$quota_label"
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
