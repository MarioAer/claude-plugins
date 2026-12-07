# Todo: one list every session sees, with ownership per item

Date: 2026-12-07. Status: draft for approval. Target release: todo 0.9.0.

## Intent

Several Claude sessions often work in one repository at once, some in linked worktrees, some in the same checkout. Since 0.8.0 the list is one file in the main checkout, but two things still go wrong:

- **Items are hidden.** An item typed in a worktree is stamped `worktree: <name>` and left out of every other worktree's view. Only the main checkout sees everything.
- **Items cannot be closed.** `done` matches only the items of the session's own view, so another worktree's item answers `no open item matches`. Claude then tries to edit the file by hand through Bash, which the sandbox blocks for a path outside the session directory, and gives up.

Beyond that, the list records where an item was captured (worktree, branch) but not which session captured it, so two sessions in one checkout cannot tell their items apart.

Goal: every session reads and can close the whole list, and every item shows its relation to the session looking at it: **mine**, **my subagent's**, **another session's**, or **forgotten**.

## Goals

1. Every open item is visible from every session of the repository.
2. Every open item can be closed from every session, through the plugin, without a hand edit.
3. Each item records the session that captured it, and the subagent when one did.
4. Each view groups items by their relation to the viewer: mine, my subagents, other sessions, forgotten.
5. Reads never write the file.

## Non-goals

- No liveness tracking. Whether another session is still running is not known; age stands in for it.
- No parent link between separate sessions (a session started from another one is simply another session). "Subsession" means a subagent inside the session.
- No migration of existing items. An item without a `session:` field has no owner and counts as another session's until it is forgotten.
- No automatic closing of forgotten items, no bulk action on them, no setting for the age limit.
- No change to tags, notes, the lock, the file location or the allow hook.

## Anti-goals

- An open item that some session cannot see or cannot close.
- Claude closing another session's items as routine housekeeping.
- Claude writing the todo files through Bash.
- A read (list, band, pane, reminder, turn line) that changes the file.

## Constraints

- A mod reads its session id with `$.session.id()` (the transcript file's name, a UUID). The `SessionStart` command hook receives the same value as `session_id`.
- A call made inside a subagent's loop carries `agentId` on the mod's `tool.call` event; the main loop carries none. `$.agent.list()` gives that agent's `type` (`Explore`, `general-purpose`, a plugin's own).
- `/clear` ends the conversation and continues the process under a new session id. No `session.start` fires for it; `session.end` fires with reason `clear`, and `session.load` resolves to the new id.
- Mods write outside the Bash sandbox (checked: an add or done from a linked worktree takes and releases the lock in the main checkout). The manual fallback writes with Edit and Write, kept silent by `allow-todo-write.sh`.
- Sessions that started before the upgrade keep running 0.8.x until they restart. Their parser does not know the new fields.

## Approaches considered

- **A. Session id on the item line; forgotten by age or removed worktree.** One new metadata field (two with the subagent), the label computed per viewer from the line alone. Cost: a session that ended an hour ago still reads as "other session" until the age limit.
- **B. A, plus a liveness record.** Each session writes a last-seen time on every turn, so "other session" means running now. More accurate, but a write per turn, a second file to keep consistent, and the bash reminder and the manual fallback would have to read it too.
- **C. Ownership in a sidecar file** keyed by item text, leaving `todo.md` lines unchanged. A hand edit of the list silently breaks the link.

**Chosen: A**, by the user. "Very old forgotten" is an age rule, and A needs no new machinery.

## Design

### Identity

- **Session**: the first 8 characters of the session id, lowercase, for example `1a2b3c4d`. Called `me` below.
- **Subagent**: when the capture comes from a call with an `agentId`, the item also records that agent's type from `$.agent.list()`, with `,` and `)` removed. An agent no list names (a workflow's) is recorded as `subagent`.
- Where the session id cannot be read (an engine without `$.session.id`, or a failure), the item is written without owner fields. Nothing else changes for that session; nothing is "mine" in its views. (Builder's call.)
- **To verify first:** that `$.session.id()` answers the main session's id when the hook runs inside a subagent's loop. The API describes a subagent's transcript as lying under the main session's folder, which suggests it does, but this is not tested. If it answers a different id there, the mod reads the id on main-loop events only (`session.start`, `turn.start`, a clear) and uses that kept value for subagent calls. Either way the item carries the main session's id. (Builder's call.)

### Item format

Two optional fields after `worktree:`:

```
- [ ] fix flaky login test (2026-12-07, branch: feat/x, worktree: feat-x-1a2b3c, session: 1a2b3c4d)
- [ ] retry helper swallows errors (2026-12-07, branch: feat/x, session: 1a2b3c4d, agent: Explore, by: claude)
- [ ] rename config key (2026-12-07, branch: main, session: 9f8e7d6c, tags: cleanup)
```

- Order: date, `branch:`, `worktree:`, `session:`, `agent:`, `by: claude`, `tags:`.
- `by: claude` keeps its meaning (Claude wrote it, not the person). An item with `agent:` always has `by: claude`.
- The `worktree:` field keeps today's rules: set for an item the person types in a linked worktree and for Claude's `#question` items; absent for Claude's other findings, for `#repo`, and in the main checkout. It no longer hides anything. It now means "tied to that worktree's work", shown as a detail, and it is one of the two ways an item becomes forgotten.

### Ownership label

Computed for the viewer from the item line, its notes, `me`, the live worktrees and today's date. First match wins:

| # | Condition | Label |
|---|---|---|
| 1 | `session:` equals `me`, no `agent:` | mine |
| 2 | `session:` equals `me`, with `agent:` | my subagent's |
| 3 | `worktree:` names a worktree git no longer lists | forgotten (worktree removed) |
| 4 | no activity for more than 14 days | forgotten (idle N days) |
| 5 | anything else | other session |

- Activity is the item's date or the date of its newest dated note, whichever is later. A note therefore keeps an item from being forgotten.
- My own items are never forgotten, whatever their age.
- Rule 3 applies only when `git worktree list` succeeds; on failure it is skipped.
- 14 days is one constant in `store.js`.

### Views

Every view holds every open item, in this order: mine, my subagents, other sessions, forgotten. Inside "other sessions", items of the viewer's own worktree come first; for a viewer in the main checkout, those are the items without a `worktree:` field. File order is kept inside each group.

- **`/todo list`**: one heading per non-empty group, numbering continuous across groups. Items outside "mine" carry a short origin: the worktree when there is one, else the session id, else `unknown session`; forgotten items carry the reason.

  ```
  Mine
   1. fix flaky login test
  My subagents
   2. retry helper swallows errors
  Other sessions
   3. rename config key (session 9f8e7d6c)
   4. check pagination (worktree open-google-doc)
  Forgotten
   5. update README badges (idle 54 days)
  ```

  `list #tag` filters the same view. A view with only "mine" items prints no headings, as today.
- **Review pane**: the ownership groups replace the worktree groups as the outer blocks; tag grouping inside each block stays. The card shows the origin: session, worktree, subagent type, and the forgotten reason.
- **Band**: `Todo: 2 mine · 9 open`, where "mine" counts my own and my subagents' items. **Turn line**: unchanged, counting every open item.
- **Reminder after resume, clear and compact**: mine and my subagents' first, then other sessions', at most eight texts in total; forgotten items are only counted. Example: `Open todo items: yours (2): 1. … 2. … Other sessions (3): 3. … Forgotten: 4.`

### Writing

- **Add** stamps `session:` and, from a subagent, `agent:`. Duplicate detection is unchanged (any open item, ignoring metadata and case). A duplicate keeps its first owner; the existing rule that drops `worktree:` when the new add comes from another scope stays.
- **Done** (`/todo done <text>`, Claude's `done <text>`, the pane's `d`) matches any open item. Texts are normally unique among open items. A session still on 0.8.x can add a second one, because it does not recognise the new line format; `done <text>` then closes the first match in view order (mine first) and leaves the other open. (Builder's call.) Claude's close adds the note `done by claude`; when the item's session is not `me`, the note is `done by claude, session <me>`, so a cross-session close is traceable.
- **Notes and tags** from the pane work on any item.
- **Worktree removal no longer closes items.** `closeRemoved` and the write inside the read path are removed; such items show as forgotten. Items an earlier version already closed stay closed.
- **`/clear` keeps ownership.** After a clear the same window continues under a new id, and its items would turn into "other session". On a clear the mod rewrites `session: <old>` to `session: <new>` on the open items, in one locked write. Only for `/clear`: a branch or a resume leaves the lines alone, because the earlier conversation still exists. Where the mod does not load, or the reminder hook runs before the rewrite, those items show as "other session" from this worktree. (Builder's call; the user may prefer no carry-over.)

### What Claude is told

- The `SessionStart` context gains the session's short id (`Todo session: 1a2b3c4d.`) on every source, so the manual fallback can stamp and compare it.
- Two new rules:
  - Close your own items when their work is done. Close another session's or a forgotten item only when the person asks, or when this session did or verified exactly that work.
  - Never write the todo files through Bash. A `Todo failed` result is reported to the person as it is, not worked around.
- The rules go into the `SessionStart` rule text, because that is the only text Claude sees in every session: when the mod answers a Skill call, the skill body is never loaded. `SKILL.md` repeats them for the fallback. (Builder's call.)
- The rules are advisory; the mod never refuses a close, since goal 2 says every session can close every item. When Claude closes an item whose session is not `me`, the context line it reads back says so (`closed another session's item`), next to the traceable note. (Builder's call.)
- `fallback.md` follows the new format and view: stamp `session:` from the context line (omit it when unknown, never `agent:`), list in ownership groups, and match `done` against every open item.

### Upgrade behaviour

- Existing items have no `session:` field: "other session" for 14 days from their last activity, then forgotten. Most existing open items are older and appear as forgotten at once.
- A session still on 0.8.x reads a line with `session:` as text without metadata: the item shows with its parenthesis, counts as repo-wide and is visible there. It can be closed from the pane; `done <text>` from that session needs the full line. Accepted; a restart fixes it.
- The state contract (`types/index.d.ts`) gains the viewer's session id; a view stored by 0.8.x lacks it and must read as "unknown".

### Tests

- `store` pure tests: parsing and writing the two fields in every field combination; the label table row by row, including the note-activity rule and a failed worktree listing; view order; `done` across sessions and its note; the clear rewrite.
- The read path writes nothing (replaces the `closeRemoved` tests).
- `session-start.sh`: the id line, grouping and the eight-item cap.
- Kit tests: pane headings and card origin, band text.
- `fixtures/store.json` and `tests/scenarios.md` follow.

## Left to the builder

- Function boundaries in `store.js` and `mod.js`; named groups for the metadata pattern.
- Which event detects a clear (`session.end` with reason `clear`, or `session.load` without an id).
- Exact wording of headings, origins, the reminder and the two new rules.
- How the pane draws the ownership headings and the card's origin line.
- README text: current behaviour, with a short "Changes in 0.9" section.
