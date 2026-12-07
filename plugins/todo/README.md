# todo

A Claude Code plugin from the [`marioaer-plugins`](https://github.com/MarioAer/claude-plugins) marketplace.

Records work you want to park while Claude Code keeps working on the current task: deferred tasks, out-of-scope findings and open questions. Each repository has one list, `.todo/todo.md` in the main checkout, shared by every worktree and session. Every session sees and can close every open item, and each item shows whose it is.

## Installation

```
/plugin marketplace add MarioAer/claude-plugins
/plugin install todo@marioaer-plugins
```

## Usage

| Command | Action |
|---|---|
| `/todo <text>` | Add an item, also while Claude is working; Claude's turn continues untouched. Trailing `#tags` (letters, digits, `-`, `_`, up to 8) are stored as tags. |
| `/todo` | Open a one-line input for the item (headless: ask once, then take the next prompt). |
| `/todo list` | Show every open item, grouped by owner, as a numbered list. |
| `/todo list #<tag>` | Only the open items carrying that tag. |
| `/todo done <text>` | Close the open item whose text matches, ignoring case and metadata; any open item, whoever's. With no match nothing is added. |
| `/todo review` | Review the open items one by one: done, note, retag. |
| `/todo … #` | With the mod loaded, typing `#` after `/todo` completes the tags already in the list. |

If another skill or command already uses the name `todo`, use `/todo:capture`.

## Items

```
- [ ] add tests for the parser (2026-10-06, branch: main)
- [ ] fix flaky login test (2026-11-14, branch: feat/x, worktree: feat-x, session: 1a2b3c4d)
- [ ] retry helper swallows errors (2026-11-14, branch: feat/x, session: 1a2b3c4d, agent: Explore, by: claude)
- [x] does the API need pagination? (2026-11-14, branch: feat/x, worktree: feat-x, session: 1a2b3c4d, by: claude, tags: question)
  - 2026-11-20: done by claude, session 9f8e7d6c
```

- The branch is omitted outside git and on a detached HEAD. A `,` or `)` in a branch or worktree name is dropped, so the line stays readable.
- `worktree:` names the linked worktree (its folder name) the item is tied to. It hides nothing; it shows as a detail and is one way an item becomes forgotten.
- `session:` is the first 8 characters of the session that captured the item; `agent:` is the type of the subagent that did, when one did. Items from before 0.9 have neither.
- `by: claude` marks items Claude added on its own: concrete, out-of-scope work found during a task, at most two per task, and questions it parks with `#question`.
- Tags are lowercase names inside the metadata. Two open items with the same text, ignoring case and metadata, are duplicates.
- Notes (`  - <date>: <text>`) sit under their item. Items are never deleted, only closed with `[x]`.

## Ownership

Every view shows every open item, grouped by its relation to the session looking at it, in this order:

| Group | Items |
|---|---|
| Mine | captured by this session |
| My subagents | captured by a subagent of this session |
| Other sessions | any other session's, and items with no `session:` field. Items of this worktree come first (in the main checkout: the items without a worktree) |
| Forgotten | the item's worktree is no longer listed by `git worktree list`, or nothing happened to it for more than 14 days |

- Age counts from the item's date or its newest dated note, so a note keeps an item alive. A session's own items are never forgotten. Whether another session is still running is not known; age stands in for it.
- `/todo list` prints one heading per non-empty group with continuous numbers. Items outside Mine carry their origin in parentheses: the worktree, else the session id, else `unknown session`; for subagents the agent type; for forgotten items the reason. Headings are dropped only when every item is one you captured yourself; a subagent item brings them back.
- Adding the same text from another session is a duplicate: the first owner stays. If the existing item belongs to another worktree, it becomes repo-wide.
- Closing works on any open item. When Claude closes an item of another session, the note reads `done by claude, session <id>`, and Claude is told only to do so when you ask, or when this session did or verified exactly that work. Claude never writes the todo files through Bash; a `Todo failed` result is reported as it is.
- Removing a worktree closes nothing: its items show as forgotten. Items closed by an earlier version stay closed.
- `/clear` keeps your items: the mod notices that the session ended with reason `clear` and, at the next prompt, add or list, moves the session's open items to the new id (a refused write is retried). Nothing is rewritten at the clear itself, so the reminder shown right after it lists those items under other sessions. A branch or a resume leaves the items alone.
- Where a session id cannot be read, items are written without owner fields and nothing is Mine.

Inside a worktree, the scope of a new item:

| Who adds | Scope |
|---|---|
| You, `/todo <text>` | this worktree |
| You, with `#repo` among the trailing tags | repo-wide; `#repo` is not stored |
| Claude on its own | repo-wide: out-of-scope findings outlive the branch |
| Claude on its own, tagged `#question` | this worktree |

Outside git the list is in the session directory. In a repository without a main checkout (a bare repository), each worktree has its own list.

## Reminder after compact, clear and resume

A `SessionStart` hook (`hooks/session-start.sh`) adds two things to Claude's context:

- On every start, a short rule: record out-of-scope findings with the skill instead of only mentioning them; park questions as `#question` items and close them with `done <item text>` once answered or moot; close your own items when their work is done, other sessions' or forgotten ones only when asked, or when this session did or verified exactly that work; never write the todo files through Bash. It also names the session: `Todo session: 1a2b3c4d.`
- After `/compact`, `/clear` and on resume, the open items in ownership order, at most eight texts: `Open todo items: yours (2): 1. … 2. … Other sessions (3): 3. … Forgotten: 4.` Yours are mine and my subagents'; a group the cap leaves without texts, and the forgotten items, are only counted. The hook only reads.

## Mod

The plugin loads a mod (`hooks/mod.js`, a hooks module that runs inside Claude Code). It reads the session id, the agent list and the session-end event, and was tested on Claude Code 2.1.332; older versions are untested. With it:

- `/todo` is an immediate command: a typed add, list or done is handled at once, even mid-turn, without a model turn and without loading skill text. The toast is the confirmation; headless runs print the reply line. Where the engine refuses the registration (another plugin owns `/todo`, or the engine is too old), one toast says so and `/todo:capture` works but waits for the turn to end.
- A bare `/todo` opens a one-line `Add to todo` input above the prompt (Enter adds, empty Enter or Esc cancels), so a message you type to Claude is never taken as the item.
- Claude's own `Skill(todo:capture)` call, an add or a `done`, is answered by the mod: Claude reads one context line instead of the skill text and confirms in one line.
- A turn that added items ends with one line under the answer, such as `Todo: +2 this turn · 7 open`, counting every open item.
- A band above the prompt shows `Todo: 2 mine · 9 open` (`Todo: 9 open` when none is yours) for ten seconds after any todo call and while review is open; mine counts your items and your subagents'.
- `/todo review` opens a pane: every open item, grouped by owner (mine, my subagents, other sessions, forgotten) and, inside each, by tag; a detail card for the item under the cursor shows its origin: session, worktree, subagent type, and the reason an item is forgotten. Keys: `j`/`k` move, `g`/`e` first/last, `d` done, `u` undo the last done, `n` note, `t` tags, `q` close. Each action is written at once. In headless runs, the VS Code extension and the SDK, review falls back to a question loop.

Without the mod (an engine that does not load it, `--safe-mode`, `disableAllHooks`, WSL sessions in the desktop app), Claude performs adds, lists, done and review itself by following `skills/capture/fallback.md` and `review.md`, with the same view and labels. It stamps `session:` from the `Todo session:` line (never `agent:`). That costs a few tool calls; `git rev-parse`, `git worktree list` and `date` may ask for permission. Nothing carries items over a `/clear` there.

## Why `.todo/` and not `.claude/`

- `.todo/.gitignore` contains `*`, so the folder ignores itself. The list stays untracked, survives branch switches and never appears in pull requests, without any change to tracked files.
- Claude Code treats `.claude/` and `.git/` as protected paths: every write there prompts, and allow rules cannot pre-approve it.

## Permissions

- The mod runs with your permissions inside Claude Code, outside the Bash sandbox, as every mod does. It writes only `<root>/.todo/` (`todo.md`, `.gitignore`, a transient `.lock` directory), refuses symlinks, refuses a session directory inside `.git/` (or inside `.claude/` outside a git work tree), and runs only `git rev-parse`, `git worktree list`, `mkdir` and `rmdir` with fixed arguments; item text is never a subprocess argument.
- The mod answers Claude's own `Skill(todo:capture)` call only when the engine's permission decision is not `deny`; a deny rule on `Skill(todo:capture)` is left to the engine, which refuses it. No other tool call is answered or approved.
- A `PreToolUse` hook (`hooks/allow-todo-write.sh`) lets the fallback write exactly two files without a prompt, `<root>/.todo/todo.md` and `<root>/.todo/.gitignore`, where `<root>` is the main checkout; `Write` only when it creates the file. It also allows `Read` of `<root>/.todo/todo.md`, which lies outside a worktree session's working directory. Paths with `..`, symlinks, a `.todo/` anywhere else and every other file get the normal prompt.
- The skill declares no `allowed-tools`: with them, Claude's own `Skill(todo:capture)` call returned only `Execute skill: todo:capture` without the skill body (Claude Code 2.1.286 and 2.1.293).

To block self-initiated captures, add `Skill(todo:capture)` to `permissions.deny`.

## Changes in 0.9

- Every session sees and can close every open item. Before, an item typed in a worktree was hidden from the other worktrees, and `done` answered `no open item matches` for it.
- Items record the session (`session:`) and subagent (`agent:`) that captured them; views group them as mine, my subagents', other sessions' or forgotten.
- Existing items have no `session:` field: they count as other sessions' for 14 days from their last activity, then as forgotten. Most old open items appear as forgotten at once.
- Worktree removal no longer closes items; they become forgotten. Items an earlier version closed stay closed.
- The band reads `Todo: N mine · M open`; the review pane groups by owner instead of by worktree.
- A session that started before the upgrade keeps running 0.8.x until you restart it. It reads a line with `session:` as plain text, so the item shows with its parenthesis and counts as repo-wide; close it from the pane, or restart.

## Changes in 0.8

- geparkt is merged into todo: park a question as an item tagged `#question`; uninstall geparkt.
- One list per repository in the main checkout, with the `worktree:` field, scoped views and cleanup of removed worktrees. A list kept inside a worktree by 0.7 is not migrated; its open items can be re-added from the main checkout.
- `/todo done <text>` closes an item; an argument starting with `done ` is never item text.
- The Python hook (`hooks/todo_hook.py`) is gone; without the mod, the skill performs the steps itself.
- After compact, clear and resume the open items come back as a reminder.

## License

[MIT](LICENSE)
