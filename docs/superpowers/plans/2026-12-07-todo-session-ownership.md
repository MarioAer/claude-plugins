# Todo Session Ownership Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every session of a repository sees and can close every open todo item, and each item is labelled mine, my subagent's, other session's or forgotten.

**Architecture:** Each new item line records the capturing session (and subagent type). The label is a pure function of the line, its notes and the viewer, computed in `store.js` and reused by the mod; `session-start.sh` repeats the read-only part in bash. Worktree scoping stops hiding items, and no read writes the file.

**Tech Stack:** Plain ES modules on the Claude Code mods API (`hooks/mod.js`, `hooks/store.js`), bash hooks, `bun test` for `tests/mod/`, `claude plugin test` for `tests/kit/`, `tests/run.sh` as the one entry point.

**Spec:** `docs/superpowers/specs/2026-12-07-todo-session-ownership-design.md`

## Global Constraints

- All paths below are relative to `plugins/todo/` unless they start with `docs/`.
- Run everything with `bash plugins/todo/tests/run.sh` from the repository root; it must end with `0 failed` and exit 0 after Tasks 1 and 4 to 7. Tasks 2 and 3 change store signatures the mod still calls the old way until Task 4, so they are checked with the store and fixture tests alone.
- Field order on a line: date, `branch:`, `worktree:`, `session:`, `agent:`, `by: claude`, `tags:`.
- Session id on a line: exactly 8 lowercase hex characters. Anything else is not written.
- Forgotten limit: 14 days, one constant `STALE_DAYS` in `store.js`; the bash hook repeats the number once.
- Ownership order everywhere: mine, my subagents, other sessions, forgotten.
- No read path may write `todo.md`. Never delete a line.
- Item text never reaches a shell. No Python. `SKILL.md` stays within 4500 bytes.
- The `worktree:` scope rules (`scopeOf`, `#repo`) and the duplicate rule are unchanged.
- Version becomes 0.9.0.

## Review Focus

1. Item text that itself contains `, session: 1a2b3c4d` or ends with `(…, agent: x)`-like text: it stays text and is never read or rewritten as a field (Task 1).
2. A hand-edited line with a malformed or future date, or fields in another order: no crash; it has no owner, is "other session", and is never forgotten by age (Task 2).
3. Two sessions in the same linked worktree: each sees the other's items as "other session", listed first in that group (Task 2).
4. A session id that is not hex (an SDK or test host): items are written without owner fields and nothing is "mine" (Task 1, Task 4).
5. The clear rewrite meets a held lock or a missing file: the hook does not throw, nothing is written, and the items read as "other session" (Task 3, Task 4).

---

### Task 1: Owner fields on the item line

**Files:**
- Modify: `hooks/store.js` (`META`, the `item*` helpers, `add`)
- Modify: `hooks/mod.js` (`itemMeta` only, to the named groups)
- Test: `tests/mod/store.test.mjs`, `tests/fixtures/store.json`, `tests/mod/fixtures.test.mjs`

**Interfaces:**
- Produces:
  - `META` with named groups `date`, `branch`, `worktree`, `session`, `agent`, `by`, `tags`, `taglist`; `session` is `, session: [0-9a-f]{8}`, `agent` is `, agent: [^,)]*`.
  - `shortId(id: unknown): string | null`: the first 8 characters, lowercased, when they are hex; else `null`.
  - `agentLabel(type: unknown): string`: `,` and `)` removed, trimmed; empty or not a string gives `'subagent'`.
  - `itemSession(item): string | null`, `itemAgent(item): string | null`, `itemDate(item): string | null`.
  - `add(io, { root, branch, worktree, session = null, agent = null, text, byClaude })`: writes `session:` when `session` is set, and `agent:` only when `session` and `agent` are set and `byClaude` is true, so an item with `agent:` always has `by: claude`.

- [ ] **Step 1: Write the failing tests** in `tests/mod/store.test.mjs`

```js
test('owner fields parse in the fixed order and keep text-like fields as text', () => {
  const full = 'fix it (2026-12-07, branch: f/x, worktree: w, session: 1a2b3c4d, agent: Explore, by: claude, tags: a, b)'
  assert.equal(itemSession(full), '1a2b3c4d')
  assert.equal(itemAgent(full), 'Explore')
  assert.equal(itemDate(full), '2026-12-07')
  assert.equal(itemWorktree(full), 'w')
  assert.deepEqual(itemTags(full), ['a', 'b'])
  assert.equal(stripMeta(full), 'fix it')
  const inText = 'note, session: 1a2b3c4d (2026-12-07)'
  assert.equal(itemSession(inText), null)
  assert.equal(stripMeta(inText), 'note, session: 1a2b3c4d')
  assert.equal(itemSession('x (2026-12-07, session: XYZ)'), null)
})
test('shortId and agentLabel', () => {
  assert.equal(shortId('1A2B3C4D-aaaa'), '1a2b3c4d')
  assert.equal(shortId('1a2b3c4d-5e6f-7a8b'), '1a2b3c4d')
  assert.equal(shortId('t'), null)
  assert.equal(shortId(undefined), null)
  assert.equal(agentLabel('impeccable:reviewer'), 'impeccable:reviewer')
  assert.equal(agentLabel('a, b)'), 'a b')
  assert.equal(agentLabel(''), 'subagent')
})
test('add stamps session and agent; setTags and promotion keep them', async () => { /* see step 3 */ })
```

  The third test adds `one #t` with `{ session: '1a2b3c4d', agent: 'Explore', byClaude: true, branch: 'main' }` and asserts the line `- [ ] one (<today>, branch: main, session: 1a2b3c4d, agent: Explore, by: claude, tags: t)`; then `setTags(…, ['u'])` gives the same line with `tags: u`; then an add of `two` with `agent: 'Explore'` and no session writes no owner field, and an add of `three` with a session, `agent: 'Explore'` and `byClaude: false` writes `session:` without `agent:`; then a duplicate add from another worktree drops only `worktree:`.

- [ ] **Step 2: Run** `bun test plugins/todo/tests/mod/store.test.mjs`. Expected: FAIL, `itemSession` is not exported.
- [ ] **Step 3: Implement** the Produces list. Convert every `match[n]` in `store.js` and `mod.js` `itemMeta` to the named groups.
- [ ] **Step 4: Add two fixture cases** to `tests/fixtures/store.json` (add with session; add with session and agent by Claude) and pass `session` and `agent` through in `fixtures.test.mjs`.
- [ ] **Step 5: Run** `bash plugins/todo/tests/run.sh`. Expected: `0 failed`.
- [ ] **Step 6: Commit** `feat(todo): record the capturing session and subagent on each item`

### Task 2: Ownership label and the shared view

**Files:**
- Modify: `hooks/store.js` (replace `viewItems`, `list`, `listWithOrder`; delete `closeRemoved`, `freshContent`, `removed`)
- Test: `tests/mod/store.test.mjs`, `tests/mod/fixtures.test.mjs`

**Interfaces:**
- Consumes: Task 1's `itemSession`, `itemAgent`, `itemDate`.
- Produces:
  - `STALE_DAYS = 14`.
  - `Viewer = { me: string | null, here: string | null, live: Set<string> | null, today: string }`.
  - `viewerOf(io, root, { me, here }): Promise<Viewer>` (calls `liveWorktrees` and `io.today()`).
  - `lastActivity(item, notes): string | null`: the later of the item date and its newest dated note; `null` without a valid date.
  - `ownerOf(item, notes, viewer): { label: 'mine' | 'agent' | 'other' | 'forgotten', reason: string | null }`, the spec's table row by row; reasons are `'worktree removed'` and `` `idle ${n} days` ``.
  - `originOf(item, owner): string | null`: `null` for mine; the agent type for agent; for other `worktree <name>`, else `session <id>`, else `unknown session`; for forgotten the reason.
  - `viewItems(items, notes, viewer): Entry[]` with `Entry = { item, label, reason }`, in ownership order; inside `other`, items whose `itemWorktree` equals `viewer.here` first (`null === null` in the main checkout); file order otherwise.
  - `formatList(entries): string`: `Todo list is empty.` for none; a plain numbered list when every entry is mine; otherwise headings `Mine`, `My subagents`, `Other sessions`, `Forgotten` over continuously numbered rows. A row is `N. <text>`, then ` #<tag>` per tag, then ` (<origin>)` when `originOf` gives one. `<text>` is the item without its metadata, as the spec's example shows; this replaces today's rows, which print the raw metadata. (The mod keeps its own `listText($, cwd, tag)`, which calls this.)
  - `list(io, root, { tag = null, viewer }): Promise<Entry[]>` and `listWithOrder(io, root, viewer): Promise<{ entries, order, notes }>`.

- [ ] **Step 1: Write the failing tests.** One test per row of the spec's label table, with `viewer = { me: 'aaaaaaaa', here: 'w', live: new Set(['w']), today: '2026-12-07' }`:

```js
const own = (line, notes = []) => ownerOf(line, notes, viewer)
assert.deepEqual(own('a (2026-01-01, session: aaaaaaaa)'), { label: 'mine', reason: null })          // old, still mine
assert.deepEqual(own('a (2026-12-01, session: aaaaaaaa, agent: Explore, by: claude)').label, 'agent')
assert.deepEqual(own('a (2026-12-06, worktree: gone, session: bbbbbbbb)'), { label: 'forgotten', reason: 'worktree removed' })
assert.deepEqual(own('a (2026-11-22, session: bbbbbbbb)'), { label: 'forgotten', reason: 'idle 15 days' })
assert.equal(own('a (2026-11-23, session: bbbbbbbb)').label, 'other')                                  // exactly 14 days
assert.equal(own('a (2026-10-01)', [{ date: '2026-12-05', text: 'n' }]).label, 'other')                // a note is activity
assert.equal(ownerOf('a (2026-12-06, worktree: gone)', [], { ...viewer, live: null }).label, 'other')  // git failed
assert.equal(own('a (2026-13-40)').label, 'other')                                                     // malformed date
assert.equal(own('a (2027-01-01)').label, 'other')                                                     // future date
assert.equal(own('no metadata at all').label, 'other')
assert.equal(own('a (2026-01-01, session: bbbbbbbb, branch: main)').label, 'other')                    // fields out of order: all text, no date
assert.equal(ownerOf('a (2026-12-07, session: aaaaaaaa)', [], { ...viewer, me: null }).label, 'other')
```

  Further tests: `viewItems` order (mine, agent, other with `worktree: w` before other, forgotten); `formatList` for the spec's five-row example (expected string written out in full), for an all-mine list with one tagged item (no headings, ` #tag` after the text) and for none; a session in worktree `w` with `me: 'cccccccc'` sees a `worktree: w, session: aaaaaaaa` item first in "Other sessions"; `list` filters by tag inside the view; **`list` and `listWithOrder` leave `todo.md` byte-identical when an open item names a removed worktree.**

- [ ] **Step 2: Run** `bun test plugins/todo/tests/mod/store.test.mjs`. Expected: FAIL, `ownerOf` is not exported.
- [ ] **Step 3: Implement** the Produces list; delete `closeRemoved`, `freshContent`, `removed`.
- [ ] **Step 4: Replace the old tests.** Delete the `closeRemoved`, "list closes items of a worktree", "a refused close still lists" and "a removed worktree named like the main checkout" tests and the two old `viewItems` tests. In `fixtures.test.mjs` compare `(await list(io, dir, { tag, viewer })).map((e) => e.item)` with a viewer of `{ me: null, here: null, live: null, today: TODAY }`.
- [ ] **Step 5: Run** `bun test plugins/todo/tests/mod/store.test.mjs plugins/todo/tests/mod/fixtures.test.mjs`. Expected: PASS. The tests that load `mod.js` are fixed in Task 4.
- [ ] **Step 6: Commit** `feat(todo): label every item by its relation to the viewing session`

### Task 3: Close across sessions, and the clear rewrite

**Files:**
- Modify: `hooks/store.js` (`closeByText`, new `restamp`)
- Test: `tests/mod/store.test.mjs`

**Interfaces:**
- Consumes: Task 2's `viewItems`, `itemNotes`, `Viewer`.
- Produces:
  - `OTHER_NOTE = "Closed another session's item."`
  - `closeByText(io, { root, viewer, text, byClaude }): Promise<string>`: the first entry of the whole view whose text matches; marker `TODO_DONE: <text>\n<DATA_NOTE>`, or `TODO_DONE: <text>\n<OTHER_NOTE>\n<DATA_NOTE>` when `byClaude` and `itemSession(item) !== viewer.me`. Claude's note is `done by claude`, or `done by claude, session <me>` in that second case (`done by claude` when `me` is null).
  - `restamp(io, root, from, to): Promise<number>`: inside the lock, rewrites the `session:` field from `from` to `to` on open lines only and resolves to the number changed; `0` without writing when either id is null, they are equal, the file is missing or nothing matches. A `Refused` propagates.

- [ ] **Step 1: Write the failing tests**: closing an item of another worktree and session by Claude (line closed, note `done by claude, session aaaaaaaa`, marker carries `OTHER_NOTE`); the same by the user (no note, no `OTHER_NOTE`); two open items with the same text, one mine and one unowned: the mine one closes, the other stays open; `restamp` changes two open lines, leaves a closed line and an item whose text contains `session: aaaaaaaa` alone, and returns `2`; `restamp` with a held lock rejects with `Refused` and leaves the file unchanged; `restamp` on a missing file returns `0` and creates nothing.
- [ ] **Step 2: Run** the store tests. Expected: FAIL, `restamp` is not exported.
- [ ] **Step 3: Implement.** Update the existing `closeByText` tests to pass `viewer`; delete "closeByText does not match an item of another worktree".
- [ ] **Step 4: Run** `bun test plugins/todo/tests/mod/store.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(todo): close any open item and carry ownership over a clear`

### Task 4: Mod identity and wiring

**Files:**
- Modify: `hooks/mod.js` (`performAdd`, `listText`, `runCommand`, `callSkill`, `submitPrompt`, `captureSubmit`, `autocomplete`, `turnStart`, `turnComplete`, `startSession`, `contextFor`, `register`)
- Modify: `tests/kit/host.ts` (answer `session.id` and `agent.list`), `tests/kit/events.test.ts`, `tests/mod/pure.test.mjs`

**Interfaces:**
- Consumes: Tasks 1 to 3.
- Produces (module-private unless noted):
  - `let mainSession: string | null` and `let clearedFrom: string | null`, both reset by `resetCapture()`.
  - `refreshSession($): Promise<string | null>`: reads `store.shortId(await $.session.id())` (any throw gives `null`), stores it in `mainSession`, then, when `clearedFrom` is set and differs from it, calls `store.restamp` under the located root and clears `clearedFrom`; a `Refused` there is swallowed.
  - `sessionFor($, e): Promise<string | null>`: `refreshSession($)` on the main loop (`e?.agentId === undefined`); inside a subagent `mainSession ?? refreshSession($)`. This makes the item carry the main session's id whatever `$.session.id()` answers inside a subagent.
  - `agentFor($, e): Promise<string | null>`: `null` on the main loop; else `store.agentLabel` of the `type` of the `$.agent.list()` entry whose `id` is `e.agentId` (a failed or empty lookup gives `'subagent'`).
  - `performAdd($, cwd, text, byClaude, e)` and `listText($, cwd, tag)` build a `Viewer` with `store.viewerOf` and return it as `viewer` next to `root`. `e` is the event that caused the add, `undefined` where there is none (the capture pane). `listText` answers `store.formatList(entries)`.
  - `loadView(io, root, viewer)` maps the store's `entries` to the `items` it returns today, so the band and the pane keep working unchanged until Task 5.
  - `contextFor(marker)` (exported): unchanged, plus `store.OTHER_NOTE` before the data note when the marker carries it.
  - Hooks: `session.start` and `turn.start` call `refreshSession`; `session.end` with `e.reason === 'clear'` sets `clearedFrom = mainSession`; `session.load` awaits `next(e)`, then calls `refreshSession`. Both new hooks always return `next(e)`'s result.

- [ ] **Step 1: Extend the kit host.** `HostOptions` gains `sessionId?: string` (default `'1a2b3c4d-0000-4000-8000-000000000000'`) and `agents?: { id: string, type: string }[]`; the host answers `session.id` and `agent.list` from them and lets a test change the id mid-run (`h.sessionId`).
- [ ] **Step 2: Write the failing kit tests** in `tests/kit/events.test.ts`:
  - a typed add writes `session: 1a2b3c4d`; with `sessionId: 't'` it writes no owner field;
  - Claude's Skill add carrying `agentId: 'ag1'` with `agents: [{ id: 'ag1', type: 'Explore' }]` writes `session: 1a2b3c4d, agent: Explore, by: claude`; an unlisted `agentId` writes `agent: subagent`;
  - with the host answering another id inside the subagent call, the line still carries the id read at `session.start`;
  - from worktree `a`, `/todo list` shows an item of worktree `b` under `Other sessions`, and `/todo done <its text>` closes it;
  - Claude's `done` of another session's item answers a context that contains `Closed another session's item.`;
  - `session.end` with reason `clear`, then a new host id, then `turn.start`: the open item's field changes to the new id; the same with a lock held: no throw, the field is unchanged;
  - `session.end` with reason `resume` and a new id: the field is unchanged;
  - the turn line still counts every open item.
- [ ] **Step 3: Run** `claude plugin test plugins/todo`. Expected: the new tests FAIL.
- [ ] **Step 4: Implement** the Produces list and adapt the existing tests whose expected lines now carry `session: 1a2b3c4d`. Add the `contextFor` case to `tests/mod/pure.test.mjs`.
- [ ] **Step 5: Run** `claude plugin validate plugins/todo` and `bash plugins/todo/tests/run.sh`. Expected: no refusal; `0 failed`.
- [ ] **Step 6: Commit** `feat(todo): stamp items from the mod and show every session's items`

### Task 5: Ownership in the band and the review pane

**Files:**
- Modify: `hooks/mod.js` (`EMPTY_VIEW`, `loadView`, `scopeBlocks`, `listEntries`, `showBand`, `renderBand`, `openPane`, `refreshPane`, `renderPane`)
- Modify: `types/index.d.ts`
- Test: `tests/mod/pure.test.mjs`, `tests/kit/ui.test.ts`

**Interfaces:**
- Consumes: Task 2's `Entry`, `originOf`; Task 4's viewer.
- Produces:
  - `types/index.d.ts`: `export type Owner = { label: 'mine' | 'agent' | 'other' | 'forgotten', reason: string | null }`; `View` gains `me: string | null` and `owners: Record<string, Owner>`. `here` stays. `me` is kept next to `root` and `here` so the band and the pane can rebuild the viewer on a refresh; a stored view without it reads as `null`.
  - `loadView(io, root, { me, here })` resolves to `{ items, owners, order, notes }`, `items` in display order.
  - `scopeBlocks(items, order, owners)` (exported): one block per non-empty label in ownership order, each `{ label, groups }` with `arrange`'s tag groups; a single block with `label: undefined` when every item is mine. An item missing from `owners` (a view stored by 0.8.x) counts as `other`.
  - `listEntries(items, order, owners)` (exported): as today, with `{ ownerHeading: label }` in place of `{ worktreeHeading }`.
  - Headings drawn: `Mine`, `My subagents`, `Other sessions`, `Forgotten`.
  - Card: a dim origin line under the date line, `store.originOf` plus the session id and worktree when present; absent for a mine item with neither.
  - Band text: `` `Todo: ${mine} mine · ${total} open` `` where `mine` counts labels `mine` and `agent`; `Todo: ${total} open` when `mine` is 0.

- [ ] **Step 1: Write the failing tests**: `scopeBlocks` and `listEntries` for a mixed list, an all-mine list and an empty `owners`; kit tests that the pane draws the four headings in order with tag headings beneath, that the card of another session's item shows `session 9f8e7d6c`, that a forgotten item's card shows its reason, and both band texts.
- [ ] **Step 2: Run** `bash plugins/todo/tests/run.sh`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Replace the worktree-heading tests in `pure.test.mjs` and `ui.test.ts` with the ownership ones.
- [ ] **Step 4: Run** `claude plugin validate plugins/todo` and `bash plugins/todo/tests/run.sh`. Expected: no refusal; `0 failed`.
- [ ] **Step 5: Commit** `feat(todo): group the band and review pane by ownership`

### Task 6: Session-start hook

**Files:**
- Modify: `hooks/session-start.sh`
- Test: `tests/run.sh` (the reminder block)

**Interfaces:**
- Produces, in `additionalContext`:
  - The rule, extended by exactly these two sentences: `Close your own todo items when their work is done; close another session's or a forgotten item only when the user asks or this session did or verified exactly that work. Never write the todo files through Bash; report a "Todo failed" result as it is.`
  - On every source, when `session_id` starts with 8 lowercase hex characters: ` Todo session: <8 chars>.`
  - On `resume|clear|compact`, the reminder: `` Open todo items: yours (N): 1. … Other sessions (M): 3. … Forgotten: K.`` Groups with no items are left out; numbering is continuous; at most eight texts in total, yours first; `N`, `M` and `K` are the full counts. "Yours" is every open item whose `session:` is this session's, subagent items included. Forgotten follows the spec's rules 3 and 4, with the newest dated note as activity and the cutoff from `date -v-14d +%F` or, failing that, `date -d '14 days ago' +%F`; when neither works, nothing is forgotten by age.

- [ ] **Step 1: Rewrite the reminder checks** in `tests/run.sh`: `session_start` takes a session id; cases for the id line on `startup`; a compact in worktree `a` with one item of each label (expected string written out in full); other sessions' items of worktree `a` before others; nine own items list eight with `yours (9)`; an old item kept out of forgotten by a note dated today; a non-hex `session_id` (no id line, nothing "yours"); the file unchanged; both new rule sentences present; valid JSON throughout.
- [ ] **Step 2: Run** `bash plugins/todo/tests/run.sh`. Expected: the new checks FAIL.
- [ ] **Step 3: Implement.** Extend `META` in the hook to the new field order.
- [ ] **Step 4: Run** `bash plugins/todo/tests/run.sh` and `shellcheck plugins/todo/hooks/session-start.sh`. Expected: `0 failed`; no findings.
- [ ] **Step 5: Commit** `feat(todo): tell each session its id and group the reminder by ownership`

### Task 7: Skill texts, README, release

**Files:**
- Modify: `skills/capture/SKILL.md`, `skills/capture/fallback.md`, `skills/capture/review.md`, `README.md`, `.claude-plugin/plugin.json`, `tests/run.sh` (text checks), `tests/e2e.sh`, `tests/scenarios.md`

- [ ] **Step 1: Add text checks** to `tests/run.sh`: `fallback.md` contains `, session: ` and `Todo session:` and no longer the phrase `Among the open items of the view`; `SKILL.md` contains `through Bash`; `README.md` contains `## Changes in 0.9`; `plugin.json` version is `0.9.0`. Run: they FAIL.
- [ ] **Step 2: `SKILL.md`**: add the two rules from Task 6 to its Rules section, shortened to stay within 4500 bytes.
- [ ] **Step 3: `fallback.md`**: the view is every open item in ownership order, with the label rules stated as in the spec's table; Add inserts `, session: <id>` after the worktree field, using the id from the `Todo session:` context line, omitted when that line is absent, and never writes `agent:`; List prints the grouped form `store.formatList` produces (text without metadata, tags, origin); Done matches every open item, first match in view order, and a self-initiated close of an item whose session differs writes `done by claude, session <id>`. `review.md` follows the same view.
- [ ] **Step 4: `README.md`**: describe current behaviour (replace the Worktrees section with an Ownership section, update Items and Reminder), add `## Changes in 0.9` with the upgrade notes from the spec, and bump `plugin.json` to `0.9.0`.
- [ ] **Step 5: `tests/e2e.sh` and `tests/scenarios.md`**: line checks accept an optional `, session: [0-9a-f]{8}` field; add one scenario: an item added in one worktree is listed and closed from a second.
- [ ] **Step 6: Run** `bash plugins/todo/tests/run.sh` and `bash tests/validate.sh`. Expected: `0 failed`; validation passes.
- [ ] **Step 7: Check in a real session**, from a linked worktree with the plugin loaded by `--plugin-dir`: add an item, have a subagent add one, list from a second worktree, close the first item there, `/clear` and list again. Record the five observed lines in the pull request description. This is the only check of `$.session.id()` inside a real subagent.
- [ ] **Step 8: Commit** `chore(todo): document ownership and release 0.9.0`
