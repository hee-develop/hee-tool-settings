#!/bin/sh
set -eu

# 1. Parse stdin JSON in a single jq invocation
eval "$(/usr/bin/jq -r '
  def clean: gsub("[[:cntrl:]]"; " ") | gsub("^\\s+|\\s+$"; "");
  "CONV_ID=" + ((.conversation_id // "") | @sh),
  "JSON_TITLE=" + ((.conversation_title // "" | clean) | @sh),
  "FALLBACK=" + (
    ((.workspace.current_dir // .cwd // "") | sub("/+$"; "") | split("/") | last // "" | clean) as $dir
    | (if ($dir | length) > 0 then $dir else "Antigravity" end) | @sh
  )
')"

TITLE=""

# 2. Read live title from annotations/<conversation_id>.pbtxt using shell built-ins (0 extra forks)
case "$CONV_ID" in
  ""|*[!A-Za-z0-9_-]*) ;;
  *)
    ANN_FILE="$HOME/.gemini/antigravity-cli/annotations/$CONV_ID.pbtxt"
    if [ -r "$ANN_FILE" ]; then
      while IFS= read -r LINE || [ -n "$LINE" ]; do
        LINE=${LINE#"${LINE%%[![:space:]]*}"}
        case "$LINE" in
          title:*)
            RAW=${LINE#title:}
            ;;
          *[[:space:]]title:*)
            RAW=${LINE#*[[:space:]]title:}
            ;;
          *)
            continue
            ;;
        esac
        RAW=${RAW#"${RAW%%[![:space:]]*}"}
        case "$RAW" in
          \"*)
            REST=${RAW#\"}
            FIRST=${REST%%\"*}
            case "$FIRST" in
              *\\*|*[[:cntrl:]]*)
                USE_JQ=1
                ;;
              *)
                if [ "$FIRST" != "$REST" ]; then
                  USE_JQ=0
                else
                  USE_JQ=1
                fi
                ;;
            esac
            if [ "$USE_JQ" = 0 ]; then
              TITLE=$FIRST
              TITLE=${TITLE#"${TITLE%%[![:space:]]*}"}
              TITLE=${TITLE%"${TITLE##*[![:space:]]}"}
            else
              TITLE=$(printf '%s' "$RAW" | /usr/bin/jq -Rr '
                (if test("^\"([^\"\\\\]|\\\\.)*\"") then match("^\"([^\"\\\\]|\\\\.)*\"").string else . end)
                | (try fromjson catch (
                    gsub("\\\\(?<c>.)"; if .c == "'"'"'" then "'"'"'" else "\\\(.c)" end)
                    | try fromjson catch (sub("^\""; "") | sub("\"$"; ""))
                  ))
                | gsub("[[:cntrl:]]"; " ")
                | gsub("^\\s+|\\s+$"; "")
              ' 2>/dev/null || true)
            fi
            ;;
          *\\*|*[[:cntrl:]]*)
            TITLE=$(printf '%s' "$RAW" | /usr/bin/jq -Rr '
              (try fromjson catch .)
              | gsub("[[:cntrl:]]"; " ")
              | gsub("^\\s+|\\s+$"; "")
            ' 2>/dev/null || true)
            ;;
          *)
            TITLE=$RAW
            TITLE=${TITLE%"${TITLE##*[![:space:]]}"}
            ;;
        esac
        break
      done < "$ANN_FILE"
    fi
    ;;
esac

# 3. Fallbacks: stdin conversation_title -> workspace dir -> "Antigravity"
if [ -z "$TITLE" ]; then
  TITLE=$JSON_TITLE
fi
if [ -z "$TITLE" ]; then
  TITLE=$FALLBACK
fi

# 4. Emit OSC 1 (iTerm2 tab title) to /dev/tty only when the title actually changes for this agy PID
CACHE_FILE="${TMPDIR:-/tmp}/agy-title-${PPID}"
LAST_TITLE=""
if [ -r "$CACHE_FILE" ]; then
  IFS= read -r LAST_TITLE < "$CACHE_FILE" || true
fi
if [ "$TITLE" != "$LAST_TITLE" ]; then
  if printf '\033]1;%s\007' "$TITLE" > /dev/tty 2>/dev/null; then
    printf '%s\n' "$TITLE" > "$CACHE_FILE" 2>/dev/null || true
  fi
fi

printf '%s\n' "$TITLE"
