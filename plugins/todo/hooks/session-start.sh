#!/usr/bin/env bash
# SessionStart hook: a skill description alone does not make Claude record out-of-scope findings
# while it works on another task; this short context instruction does. It also tells the session its
# short id. After compact, clear and resume it lists the open items by ownership (the labels of the
# store's ownerOf), so parked work comes back into context. Read-only: it never writes the todo
# file. Needs only bash and git; any failure leaves the rule alone.
set -u

RULE='The todo plugin is installed. When you notice a concrete defect or follow-up outside the scope of the current task, record it with the Skill tool (skill "todo:capture", args: the item text) instead of only mentioning it in your reply, then continue the current task. At most two such items per task. Park a question or topic for later as a todo item tagged #question; when it is answered or moot, close it with args "done <item text>". Close your own todo items when their work is done; close another session'\''s or a forgotten item only when the user asks or this session did or verified exactly that work. Never write the todo files through Bash; report a "Todo failed" result as it is.'
MAX_SHOWN=8
STALE_DAYS=14
# The trailing metadata of a stored item: group 1 is the text, 2 the date, 4 the worktree field,
# 5 the session field, 6 the agent field.
META='^(.*) \(([0-9]{4}-[0-9]{2}-[0-9]{2})(, branch: [^,)]*)?(, worktree: [^,)]*)?(, session: [0-9a-f]{8})?(, agent: [^,)]*)?(, by: claude)?(, tags: [^)]*)?\)$'

json_escape() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\t'/\\t}
  printf '%s' "$s" | tr -d '\000-\010\013-\037'
}

# valid_date <YYYY-MM-DD>: succeeds for a real calendar date (the store's isDate).
valid_date() {
  [[ "$1" =~ ^([0-9]{4})-([0-9]{2})-([0-9]{2})$ ]] || return 1
  local y=$((10#${BASH_REMATCH[1]})) m=$((10#${BASH_REMATCH[2]})) d=$((10#${BASH_REMATCH[3]})) dim
  case "$m" in
  1 | 3 | 5 | 7 | 8 | 10 | 12) dim=31 ;;
  4 | 6 | 9 | 11) dim=30 ;;
  2) if [ $((y % 4)) = 0 ] && { [ $((y % 100)) != 0 ] || [ $((y % 400)) = 0 ]; }; then dim=29; else dim=28; fi ;;
  *) return 1 ;;
  esac
  [ "$d" -ge 1 ] && [ "$d" -le "$dim" ]
}

# reminder <cwd> <me>: prints " Open todo items: yours (N): 1. … Other sessions (M): 3. … Forgotten: K."
# for the session's view (me: its 8-character id, empty when unknown), or nothing.
reminder() {
  local cwd=$1 me=$2 top common root here file live line text
  [ -d "$cwd" ] || return 0
  if top=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null) &&
    common=$(git -C "$cwd" rev-parse --path-format=absolute --git-common-dir 2>/dev/null); then
    case "$common" in
    */.git) root=${common%/.git} ;;
    *) root=$top ;;
    esac
    # A worktree's name is its folder name without the characters a metadata field cannot hold.
    here=
    [ "$top" != "$root" ] && here=${top##*/} && here=${here//[,)]/}
  else
    case "/$cwd/" in
    */.claude/* | */.git/*) return 0 ;;
    esac
    root=$cwd here=
  fi
  file=$root/.todo/todo.md
  [ -f "$file" ] && [ ! -L "$file" ] && [ ! -L "$root/.todo" ] || return 0

  # Linked worktrees git still lists (prunable ones and the main checkout are not); unknown when git
  # fails, so no worktree is judged removed.
  local known=0 live_names=$'\n'
  if live=$(git -C "$root" worktree list --porcelain 2>/dev/null); then
    known=1
    local path='' prunable=0
    # Entries are separated by blank lines; the extra newline flushes the last one.
    while IFS= read -r line; do
      case "$line" in
      'worktree '*) path=${line#worktree } prunable=0 ;;
      prunable*) prunable=1 ;;
      '')
        if [ -n "$path" ] && [ "$prunable" = 0 ] && [ "$path" != "$root" ]; then
          path=${path##*/}
          live_names+="${path//[,)]/}"$'\n'
        fi
        path=''
        ;;
      esac
    done <<<"$live"$'\n'
  fi

  # The date STALE_DAYS back (BSD date, then GNU date); empty when neither works: nothing is forgotten by age.
  local cutoff
  cutoff=$(date -v-${STALE_DAYS}d +%F 2>/dev/null || date -d "$STALE_DAYS days ago" +%F 2>/dev/null) || cutoff=
  valid_date "$cutoff" || cutoff=

  # Per open item: its text, session id, agent field, worktree ("=name"; empty for none) and activity
  # (the item date or the newest dated note under it). A note line belongs to the item above it.
  # Two identical open lines are one item to every reader (the mod keys items by their line): the notes
  # under either count for both, so the later one points at the first (same) and takes its activity.
  local -a texts=() sessions=() agents=() wts=() acts=() fulls=() same=()
  local count=0 cur=-1 date j seen=$'\n'
  local note='^  - ([0-9]{4}-[0-9]{2}-[0-9]{2}): '
  while IFS= read -r line; do
    case "$line" in
    '- [ ] '*) ;;
    '  - '*)
      if [ "$cur" -ge 0 ] && [[ "$line" =~ $note ]]; then
        date=${BASH_REMATCH[1]}
        valid_date "$date" && [[ "$date" > "${acts[$cur]}" ]] && acts[cur]=$date
      fi
      continue
      ;;
    *)
      cur=-1
      continue
      ;;
    esac
    line=${line#- \[ \] }
    same[count]=-1
    if [[ "$seen" == *$'\n'"$line"$'\n'* ]]; then
      for ((j = 0; j < count; j++)); do
        [ "${fulls[j]}" = "$line" ] && same[count]=$j && break
      done
    fi
    seen+="$line"$'\n'
    fulls[count]=$line
    if [[ "$line" =~ $META ]]; then
      text=${BASH_REMATCH[1]} date=${BASH_REMATCH[2]}
      sessions[count]=${BASH_REMATCH[5]#, session: }
      agents[count]=${BASH_REMATCH[6]}
      wts[count]=
      [ -n "${BASH_REMATCH[4]}" ] && wts[count]="=${BASH_REMATCH[4]#, worktree: }"
    else
      text=$line date=
      sessions[count]='' agents[count]='' wts[count]=''
    fi
    texts[count]=$text
    if valid_date "$date"; then acts[count]=$date; else acts[count]=; fi
    cur=$count
    [ "${same[count]}" -ge 0 ] && cur=${same[count]}
    count=$((count + 1))
  done <"$file"
  [ "$count" -gt 0 ] || return 0
  local i
  for ((i = 0; i < count; i++)); do
    [ "${same[i]}" -ge 0 ] && acts[i]=${acts[${same[i]}]}
  done

  # Labels: m mine, a my subagent's, f forgotten (worktree removed, or idle), o other session.
  local -a labels=()
  for ((i = 0; i < count; i++)); do
    if [ -n "$me" ] && [ "${sessions[i]}" = "$me" ]; then
      if [ -n "${agents[i]}" ]; then labels[i]=a; else labels[i]=m; fi
    elif [ "$known" = 1 ] && [ -n "${wts[i]}" ] && [[ "$live_names" != *$'\n'"${wts[i]#=}"$'\n'* ]]; then
      labels[i]=f
    elif [ -n "$cutoff" ] && [ -n "${acts[i]}" ] && [[ "${acts[i]}" < "$cutoff" ]]; then
      labels[i]=f
    else
      labels[i]=o
    fi
  done

  # The view's order: mine, my subagents, other sessions (the session's own worktree first; in the
  # main checkout, the items without a worktree), file order inside each; forgotten ones are only counted.
  local here_key=
  [ -n "$here" ] && here_key="=$here"
  local -a yours=() others=()
  local pass forgotten=0
  for pass in m a; do
    for ((i = 0; i < count; i++)); do
      [ "${labels[i]}" = "$pass" ] && yours+=("${texts[i]}")
    done
  done
  for pass in own rest; do
    for ((i = 0; i < count; i++)); do
      [ "${labels[i]}" = o ] || continue
      if [ "${wts[i]}" = "$here_key" ]; then
        [ "$pass" = own ] && others+=("${texts[i]}")
      else
        [ "$pass" = rest ] && others+=("${texts[i]}")
      fi
    done
  done
  for ((i = 0; i < count; i++)); do
    [ "${labels[i]}" = f ] && forgotten=$((forgotten + 1))
  done

  local out=" Open todo items:" shown=0
  if [ "${#yours[@]}" -gt 0 ]; then
    out+=" yours (${#yours[@]}):"
    for text in "${yours[@]}"; do
      [ "$shown" -ge "$MAX_SHOWN" ] && break
      shown=$((shown + 1))
      out+=" $shown. $text"
    done
  fi
  if [ "${#others[@]}" -gt 0 ]; then
    if [ "$shown" -ge "$MAX_SHOWN" ]; then
      # The cap left this group no texts: only count it, as with Forgotten, instead of a bare heading.
      out+=" Other sessions: ${#others[@]}."
    else
      out+=" Other sessions (${#others[@]}):"
      for text in "${others[@]}"; do
        [ "$shown" -ge "$MAX_SHOWN" ] && break
        shown=$((shown + 1))
        out+=" $shown. $text"
      done
    fi
  fi
  [ "$forgotten" -gt 0 ] && out+=" Forgotten: $forgotten."
  printf '%s' "$out"
}

input=$(cat)
context=$RULE
me=
if [[ "$input" =~ \"session_id\"[[:space:]]*:[[:space:]]*\"([0-9a-fA-F]{8}) ]]; then
  # Lowercase, as the mod stamps it (bash 3.2 has no ${var,,}).
  me=$(printf '%s' "${BASH_REMATCH[1]}" | tr 'A-F' 'a-f')
  context+=" Todo session: $me."
fi
if [[ "$input" =~ \"source\"[[:space:]]*:[[:space:]]*\"(resume|clear|compact)\" ]] &&
  [[ "$input" =~ \"cwd\"[[:space:]]*:[[:space:]]*\"([^\"\\]+)\" ]]; then
  context+=$(reminder "${BASH_REMATCH[1]}" "$me")
fi
printf '{"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": "%s"}}\n' "$(json_escape "$context")"
