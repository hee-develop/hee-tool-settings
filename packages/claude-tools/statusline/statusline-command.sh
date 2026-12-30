#!/bin/bash

# Single jq invocation for stdin parsing, formatting, and rate-limits cache preparation
JQ_BIN="${JQ_BIN:-$(command -v jq 2>/dev/null || echo /usr/bin/jq)}"
model_name=""
effort_level=""
cwd=""
ctx_text=""
cache_hit=""
transcript=""
rate_label=""
custom_email=""
rate_cache_json=""
account_cache_json=""

custom_dir="${CLAUDE_CONFIG_DIR%/}"
need_custom=0
if [ -n "$custom_dir" ] && [ "$custom_dir" != "${HOME%/}/.claude" ]; then
  need_custom=1
fi

cfg_file="${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json"
account_dir="$HOME/.claude/state/rate-limits-by-account"
cfg_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
cfg_dir="${cfg_dir%/}"
account_key="${cfg_dir##*/}"
prev_file="$account_dir/$account_key.json"

if [ -x "$JQ_BIN" ]; then
  jq_file_args=()
  if [ -r "$cfg_file" ]; then
    jq_file_args+=(--rawfile cfg "$cfg_file")
  else
    jq_file_args+=(--arg cfg "")
  fi
  if [ -r "$prev_file" ]; then
    jq_file_args+=(--rawfile prev "$prev_file")
  else
    jq_file_args+=(--arg prev "")
  fi

  parsed=$("$JQ_BIN" -r "${jq_file_args[@]}" --argjson need_custom "$need_custom" '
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

    def newer($a; $b):
      ($a.resets_at // 0) as $x | ($b.resets_at // 0) as $y
      | if $x > $y + 60 then true
        elif $x < $y - 60 then false
        else ($a.used_percentage // 0) >= ($b.used_percentage // 0)
        end;

    ((.rate_limits | type) == "object") as $has_rl
    | (if ($need_custom == 1 or $has_rl) then
         (try ($cfg | fromjson | .oauthAccount.emailAddress // "") catch "")
       else "" end) as $email
    | (now | floor) as $now
    | (try (.model.display_name // "" | sub(" *\\(.*\\)$"; "")) catch "") as $model_name
    | (try (if .context_window.used_percentage != null then
         "\(.context_window.used_percentage | round)%\(if (.context_window.context_window_size // 0) > 0 then " @ " + (.context_window.context_window_size | fmt_size) else "" end)"
       else "" end) catch "") as $ctx_text
    | (try ((.context_window.current_usage // null) as $u
         | if $u != null then
             ($u.cache_read_input_tokens // 0) as $r
             | ($r + ($u.input_tokens // 0) + ($u.cache_creation_input_tokens // 0)) as $t
             | if $t > 0 then ($r * 100 / $t | round | tostring) else "" end
           else "" end) catch "") as $cache_hit
    | (try (if .rate_limits.five_hour.used_percentage != null then
         "\(.rate_limits.five_hour.used_percentage | round)%\(if .rate_limits.five_hour.resets_at != null then
           ((.rate_limits.five_hour.resets_at - $now) | floor) as $rem
           | if $rem > 0 then " / ~\($rem / 60 | floor)m" else "" end
         else "" end)"
       else "" end) catch "") as $rate_label
    | (try (if $has_rl then
         (if $email == "" then null else $email end) as $acc
         | (.rate_limits + {updated_at: $now, account: $acc} | tojson) as $rc
         | (try ($prev | fromjson) catch null | if type == "object" then . else null end) as $pv
         | (if $pv != null and $pv.account == $acc then $pv else {} end) as $p
         | .rate_limits as $r
         | newer($r.five_hour; $p.five_hour) as $h
         | newer($r.seven_day; $p.seven_day) as $w
         | ($r + {
             five_hour: (if $h then $r.five_hour else $p.five_hour end),
             seven_day: (if $w then $r.seven_day else $p.seven_day end),
             updated_at: (if $h and $w then $now else ($p.updated_at // $now) end),
             account: $acc
           } | tojson) as $ac
         | [$rc, $ac]
       else ["", ""] end) catch ["", ""]) as $caches
    | "model_name=" + ($model_name | str | @sh),
      "effort_level=" + ((try (.effort.level // "") catch "") | str | @sh),
      "cwd=" + ((try (.workspace.current_dir // "") catch "") | str | @sh),
      "ctx_text=" + ($ctx_text | str | @sh),
      "cache_hit=" + ($cache_hit | str | @sh),
      "transcript=" + ((try (.transcript_path // "") catch "") | str | @sh),
      "rate_label=" + ($rate_label | str | @sh),
      "custom_email=" + ($email | str | @sh),
      "rate_cache_json=" + ($caches[0] | str | @sh),
      "account_cache_json=" + ($caches[1] | str | @sh)
  ' 2>/dev/null)
  if [ -n "$parsed" ]; then
    eval "$parsed"
  fi
fi

# Herdr 상단 바(mem-bar mod)가 읽도록 사용량 한도를 캐시 파일로 남긴다 (rate_limits 가 있을 때만, 원자적 쓰기)
rate_cache="$HOME/.claude/state/rate-limits.json"
if [ -n "$rate_cache_json" ]; then
  [ -d "$account_dir" ] || mkdir -p "$account_dir"
  if printf '%s\n' "$rate_cache_json" > "$rate_cache.tmp.$$" 2>/dev/null; then
    mv -f "$rate_cache.tmp.$$" "$rate_cache" || rm -f "$rate_cache.tmp.$$"
  else
    rm -f "$rate_cache.tmp.$$"
  fi
  if printf '%s\n' "$account_cache_json" > "$prev_file.tmp.$$" 2>/dev/null; then
    mv -f "$prev_file.tmp.$$" "$prev_file" || rm -f "$prev_file.tmp.$$"
  else
    rm -f "$prev_file.tmp.$$"
  fi
fi

# git 브랜치 (워크스페이스 기준 .git/HEAD 직접 조회, 없으면 빈 값)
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

read_git_branch "$cwd"

# Effort level color helper (강도가 높을수록 진한 보라. 빨강은 heka 경보 전용으로 남긴다)
EFFORT_COLOR=""
set_effort_color() {
  case "$1" in
    max) EFFORT_COLOR='48;2;133;72;220;38;2;248;248;242' ;;    # 가장 진한 보라 + 흰 글씨
    xhigh) EFFORT_COLOR='48;2;176;127;240;38;2;30;30;46' ;;    # 진한 보라 + 진회색 글씨
    high) EFFORT_COLOR='48;2;203;166;247;38;2;30;30;46' ;;     # 중간 보라 + 진회색 글씨
    medium) EFFORT_COLOR='48;2;217;200;249;38;2;30;30;46' ;;   # 옅은 보라 + 진회색 글씨
    low) EFFORT_COLOR='48;2;230;221;248;38;2;30;30;46' ;;      # 가장 옅은 보라 + 진회색 글씨
    *) EFFORT_COLOR='48;2;186;194;222;38;2;30;30;46' ;;        # 밝은 회색 + 진회색 글씨
  esac
}

# 세션 누적 캐시 히트율(%)을 전역 변수 session_hit 에 저장한다. 값이 없으면 빈 문자열.
# transcript 는 수백 MB 까지 커지므로 매번 다 읽지 않고, 지난번 이후 추가된 부분만 읽어 상태 파일에 이어 붙인다.
# 상태 파일: 첫 줄은 "읽은바이트수 캐시히트율(%)", 나머지는 "message.id 읽은토큰 전체토큰".
# 한 응답이 여러 줄로 기록되며 usage 가 반복되므로 message.id 마다 마지막 값만 합산한다.
session_hit=""
session_cache_hit() {
  local file="$1" dir="$HOME/.claude/state/cache-hit" name state offset=0 cached_hit="" size need_update=0 new_offset
  session_hit=""
  [ -r "$file" ] || return 0
  name="${file##*/}"
  state="$dir/${name%.jsonl}.txt"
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
          reduce (inputs | select(contains("\"cache_read_input_tokens\"")) | fromjson?
            | select(.type == "assistant" and .message.id != null and .message.usage != null)) as $item ($init;
            $item.message as $m
            | ($m.usage.cache_read_input_tokens // 0) as $r
            | .[$m.id] = [$r, ($r + ($m.usage.input_tokens // 0) + ($m.usage.cache_creation_input_tokens // 0))]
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

# Build status line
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

# 0. 커스텀 설정 폴더 배지 (CLAUDE_CONFIG_DIR 이 설정되어 있고 기본값 $HOME/.claude 와 다를 때만, 가장 좌측에 표시)
# 해당 설정 폴더의 .claude.json 에서 이메일 ID(@ 앞부분)를 읽어 표시하고, 못 읽으면 CUSTOMED 로 대체한다.
# 노랑 배경 + 진회색 굵은 글씨 (다른 배지와 겹치지 않는 색)
if [ "$need_custom" -eq 1 ]; then
  custom_label="${custom_email%%@*}"
  if [ -z "$custom_label" ]; then
    custom_label="CUSTOMED"
  fi
  add_badge "48;2;249;226;175;$FG_DARK;1" "$custom_label"
fi

# 0-1. heka 건강 경보 (세션 시작 훅이 ~/heka-vault/store/health.line 에 쓴 문구가 있을 때만, 빨간 배경 + 흰 굵은 글씨)
# 정상이면 파일이 비어 있어 아무것도 표시하지 않는다. 문구가 길면 첫 항목만 잘라 보여준다(전체는 파일에 있다).
heka_health_file="${HEKA_VAULT:-$HOME/heka-vault}/store/health.line"
if [ -s "$heka_health_file" ]; then
  heka_health=""
  IFS= read -r heka_health < "$heka_health_file" 2>/dev/null || true
  heka_health="${heka_health#heka 점검 필요:}"
  while [ "${heka_health# }" != "$heka_health" ]; do heka_health="${heka_health# }"; done
  heka_health="${heka_health%%,*}"
  heka_health="${heka_health:0:28}"
  if [ -n "$heka_health" ]; then
    add_badge "48;2;200;30;30;38;2;248;248;242;1" "heka ✗ $heka_health"
  fi
fi

# 1. Git branch (민트 배경 + 진회색 글씨)
if [ -n "$git_branch" ] && [ "$git_branch" != "HEAD" ]; then
  add_badge "48;2;148;226;213;$FG_DARK" "$git_branch"
fi

# 2. 모델 + effort (굵은 글씨, 배경은 effort 강도 색. effort 미지원 모델/세션이면 모델명만 밝은 회색 배경으로 표시)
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

# 3. Context usage (파랑 배경 + 진회색 글씨, 사용률 + 컨텍스트 윈도우 크기)
if [ -n "$ctx_text" ]; then
  add_badge "48;2;137;180;250;$FG_DARK" "$ctx_text"
fi

# 4. 캐시 히트율 (초록 배경 + 진회색 글씨, "<마지막 요청>% / <세션 누적>% hit", 누적이 없으면 앞의 값만, 둘 다 없으면 생략)
session_cache_hit "$transcript"
if [ -n "$cache_hit" ] || [ -n "$session_hit" ]; then
  hit_label="-"
  [ -n "$cache_hit" ] && hit_label="${cache_hit}%"
  [ -n "$session_hit" ] && hit_label="$hit_label / ${session_hit}%"
  hit_label="$hit_label hit"
  add_badge "48;2;166;227;161;$FG_DARK" "$hit_label"
fi

# 5. Rate limit usage (살구 배경 + 진회색 글씨, 5h 사용률 + 리셋까지 남은 시간)
if [ -n "$rate_label" ]; then
  add_badge "48;2;250;179;135;$FG_DARK" "$rate_label"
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
