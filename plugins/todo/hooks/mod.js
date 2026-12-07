// Todo mod: answers typed /todo commands and Claude's own Skill call inside Claude Code, and
// draws a toast, a transient band and a review pane. Loads on Claude Code 2.1.292 or later; where it
// does not load, the skill performs the steps itself (skills/capture/fallback.md). Item text never
// reaches a shell: subprocesses take argument vectors and the text is never one of them.
import * as store from './store.js'
import { localDate } from './io.js'

const SKILL = 'todo:capture'
const INSIDE = 'TODO_FAILED: the session directory is inside .git or .claude'

// The mod's own /todo, registered as immediate so it runs while Claude is mid-turn. A skill may
// not share a registered command's name, which is why the skill is named capture.
const COMMAND = 'todo'
const ARGUMENT_HINT = '[<task text> | list | review | done <text>]'

// A bare /todo remembers the session's cwd; the next prompt typed by the person is the item.
const CAPTURE_MS = 10 * 60 * 1000
const CAPTURE_ORIGINS = new Set(['composer', 'sdk', 'bridge'])
let capture = null
// The fallback toast for a refused registration is shown once per mod load.
let warned = false
// Items added since the current turn started, for the line under its answer.
let turnAdds = 0

// The main session's short id as last read (null when unknown), and the ids a /clear ended under whose
// items are not yet carried over to the new one, oldest first. Subagents' items are stamped with the
// main session's id.
let mainSession = null
let cleared = []

export function resetCapture() { capture = null; warned = false; turnAdds = 0; mainSession = null; cleared = [] }

// What the band and the pane draw from. Written only from events, never while drawing.
const BAND_MS = 10000
const EMPTY_VIEW = { root: null, here: null, me: null, owners: {}, items: [], order: [], notes: {}, bandUntil: 0, pane: null, capture: null }

async function getView($) {
  const { value } = await $.state.get({ plugin: 'todo', key: 'view' })
  return value ?? EMPTY_VIEW
}

async function setView($, change) {
  const { value, version } = await $.state.get({ plugin: 'todo', key: 'view' })
  const next = change(value ?? EMPTY_VIEW)
  await $.state.set({ plugin: 'todo', key: 'view' }, next, { ifVersion: version })
  return next
}

// Open items in display order: one group per tag in `order`, each item under its first tag,
// untagged items last; empty groups are dropped. Exported for tests.
export function arrange(items, order) {
  const groups = order.map((tag) => ({ tag, items: [] }))
  const untagged = { tag: null, items: [] }
  for (const item of items) {
    const first = store.itemTags(item)[0]
    const group = first === undefined ? undefined : groups.find((g) => g.tag === first)
    ;(group ?? untagged).items.push(item)
  }
  return [...groups, untagged].filter((g) => g.items.length > 0)
}

export function colorOf(tag, order) {
  const index = Math.max(order.indexOf(tag), 0)
  return store.PALETTE[index % store.PALETTE.length]
}

// An item's label for the viewing session; one a view stored by 0.8.x has no owner for counts as another session's.
const labelOf = (item, owners) => owners[item]?.label ?? 'other'

// The view's items in display order: one block per non-empty label (mine, my subagents, other sessions,
// forgotten), each grouped by tag with the store's order kept inside a group; one block without a label
// when every item is mine. Exported for tests.
export function scopeBlocks(items, order, owners) {
  const blocks = store.LABELS.map((label) => ({ label, items: items.filter((item) => labelOf(item, owners) === label) })).filter((block) => block.items.length > 0)
  if (blocks.every((block) => block.label === 'mine')) return [{ label: undefined, groups: arrange(items, order) }]
  return blocks.map((block) => ({ label: block.label, groups: arrange(block.items, order) }))
}

// The view's items (display order), their owners, tag order and notes from a fresh read: every open item, whoever's.
async function loadView(io, root, { me, here }) {
  const viewer = await store.viewerOf(io, root, { me, here })
  const { entries, order, notes } = await store.listWithOrder(io, root, viewer)
  const owners = Object.fromEntries(entries.map(({ item, label, reason }) => [item, { label, reason }]))
  const items = entries.map((entry) => entry.item)
  return { items: scopeBlocks(items, order, owners).flatMap((b) => b.groups.flatMap((g) => g.items)), owners, order, notes }
}

export function summary(pane) {
  return `Review: ${pane.done} done, ${pane.notes} notes, ${pane.retagged} retagged`
}

// The session a stored view is drawn for: the id read last, which a /clear changes while the view is
// kept; the view's own after a reload, until the next read.
const meOf = (view) => mainSession ?? view.me ?? null

// Refreshes the open items and shows the band for BAND_MS; a timer redraws once it lapses.
async function showBand($, root, here) {
  let loaded = { items: [], owners: {}, order: [], notes: {} }
  try { loaded = await loadView(modsIo($), root, { me: mainSession, here }) } catch { /* the refusal was already reported */ }
  // An open pane keeps its cursor, clamped to the fresh list; an emptied list ends the review.
  const before = await getView($)
  const pane = before.pane && loaded.items.length > 0 ? { ...before.pane, index: Math.min(before.pane.index, loaded.items.length - 1) } : null
  await setView($, (current) => ({ ...current, root, here, me: mainSession, ...loaded, bandUntil: Date.now() + BAND_MS, pane }))
  if (before.pane !== null && pane === null) {
    await $.ui.close({ id: PANE })
    $.ui.toast(summary(before.pane))
  }
  $.ui.invalidate('ui.render')
  $.clock.after(BAND_MS + 100, () => $.ui.invalidate('ui.render'))
}

async function renderBand($, e, next) {
  const view = await getView($)
  const shown = view.pane !== null || view.bandUntil > Date.now()
  if (!shown || view.items.length === 0) return next(e)
  const { Box, Text, Button } = $.ui.resolve(e)
  const mine = view.items.filter((item) => ['mine', 'agent'].includes(labelOf(item, view.owners ?? {}))).length
  return Box({ gap: 1, children: [
    Text({ dimColor: true, children: mine === 0 ? `Todo: ${view.items.length} open` : `Todo: ${mine} mine · ${view.items.length} open` }),
    Button({ key: 'review', label: 'review', hotkey: 'r', plain: true, onPress: () => openPane($, view.root, view.here, meOf(view)) }),
  ] })
}

const PANE = 'todo-review'
// List rows (headings and items) drawn around the cursor; the rest are counted above and below.
const WINDOW = 10
// Below this many columns the detail card goes first and shows only the latest note.
const NARROW = 60

async function openPane($, root, here, me) {
  const loaded = await loadView(modsIo($), root, { me, here })
  const pane = { index: 0, noteFor: null, tagsFor: null, draft: null, lastDone: null, done: 0, notes: 0, retagged: 0 }
  await setView($, (view) => ({ ...view, root, here, me, ...loaded, pane }))
  await $.ui.open({ id: PANE, title: 'Todo review', focus: true, closeOnEscape: true })
}

// Re-reads the list after an action and keeps the cursor on `keep` at its new position, else
// clamps the old index, so a done item hands the cursor to the one below it. `counts` merges into
// the pane. An emptied list ends the review.
async function refreshPane($, keep, counts = {}) {
  const view = await getView($)
  if (view.pane === null) return
  let loaded = { items: view.items, owners: view.owners ?? {}, order: view.order, notes: view.notes }
  const me = meOf(view)
  try { loaded = await loadView(modsIo($), view.root, { me, here: view.here }) } catch { /* keep what was shown */ }
  const pane = { ...view.pane, ...counts, noteFor: null, tagsFor: null, draft: null }
  if (loaded.items.length === 0) {
    await setView($, (v) => ({ ...v, me, ...loaded, pane: null }))
    await $.ui.close({ id: PANE })
    $.ui.toast(summary(pane))
    return
  }
  const found = keep === null ? -1 : loaded.items.indexOf(keep)
  const index = found >= 0 ? found : Math.min(view.pane.index, loaded.items.length - 1)
  await setView($, (v) => ({ ...v, me, ...loaded, pane: { ...pane, index } }))
}

// j, k, g and e: the new index from the old one and the list length, clamped, never wrapping.
async function move($, to) {
  await setView($, (v) => v.pane === null || v.items.length === 0 ? v
    : { ...v, pane: { ...v.pane, index: Math.max(0, Math.min(v.items.length - 1, to(v.pane.index, v.items.length))) } })
}

async function doneAction($) {
  const view = await getView($)
  if (view.pane === null) return
  const item = view.items[view.pane.index]
  try {
    const ok = await store.markDone(modsIo($), view.root, item)
    $.ui.toast(ok ? `Done: ${store.stripMeta(item)}` : `Todo item changed on disk: ${store.stripMeta(item)}`)
    await refreshPane($, null, ok ? { done: view.pane.done + 1, lastDone: item } : {})
  } catch (error) {
    if (!(error instanceof store.Refused)) throw error
    $.ui.toast(`Todo failed: ${error.message}`)
    await refreshPane($, item)
  }
}

// Reopens the item last marked done in this review and puts the cursor back on it.
async function undoAction($) {
  const view = await getView($)
  if (view.pane === null) return
  const item = view.pane.lastDone
  if (item === null) {
    $.ui.toast('Nothing to undo')
    return
  }
  try {
    const ok = await store.markUndone(modsIo($), view.root, item)
    $.ui.toast(ok ? `Reopened: ${store.stripMeta(item)}` : `Todo item changed on disk: ${store.stripMeta(item)}`)
    await refreshPane($, ok ? item : null, ok ? { done: view.pane.done - 1, lastDone: null } : { lastDone: null })
  } catch (error) {
    if (!(error instanceof store.Refused)) throw error
    $.ui.toast(`Todo failed: ${error.message}`)
  }
}

// A saved note stays on its item, so the card shows it at once.
async function noteAction($, value) {
  const view = await getView($)
  if (view.pane === null || view.pane.noteFor === null) return
  const item = view.pane.noteFor
  const note = store.normalize(value)
  if (note === '') {
    await setView($, (v) => ({ ...v, pane: { ...v.pane, noteFor: null, draft: null } }))
    return
  }
  try {
    const ok = await store.addNote(modsIo($), view.root, item, note)
    $.ui.toast(ok ? `Noted: ${store.stripMeta(item)}` : `Todo item changed on disk: ${store.stripMeta(item)}`)
    await refreshPane($, ok ? item : null, ok ? { notes: view.pane.notes + 1 } : {})
  } catch (error) {
    if (!(error instanceof store.Refused)) throw error
    $.ui.toast(`Todo failed: ${error.message}`)
    await refreshPane($, item)
  }
}

// The text typed into the note or tags field so far. A redraw re-applies an Input's value, and the
// band timer redraws ten seconds after any add, so the field must be drawn from the draft.
async function setDraft($, value) {
  await setView($, (v) => ({ ...v, pane: v.pane && { ...v.pane, draft: value } }))
}

async function tagsAction($, value) {
  const view = await getView($)
  if (view.pane === null || view.pane.tagsFor === null) return
  const item = view.pane.tagsFor
  const { tags, ignored } = store.parseTagInput(value)
  for (const token of ignored) $.ui.toast(`Ignored tag: ${token}`)
  try {
    const updated = await store.setTags(modsIo($), view.root, item, tags)
    if (updated === null) {
      $.ui.toast(`Todo item changed on disk: ${store.stripMeta(item)}`)
      await refreshPane($, null)
      return
    }
    $.ui.toast(`Tagged: ${store.stripMeta(item)}`)
    await refreshPane($, updated, { retagged: view.pane.retagged + 1 })
  } catch (error) {
    if (!(error instanceof store.Refused)) throw error
    $.ui.toast(`Todo failed: ${error.message}`)
    await refreshPane($, item)
  }
}

// The date and branch of an item's metadata, for the detail card.
export function itemMeta(item) {
  const match = store.META.exec(item)
  if (!match) return { date: null, branch: null }
  const { date, branch } = match.groups
  return { date, branch: branch ? branch.slice(', branch: '.length) : null }
}

// The card's origin line: where the item came from (`store.originOf`), its session and its worktree,
// each once; empty for a mine item with neither. Exported for tests.
export function originLine(item, owner) {
  const session = store.itemSession(item)
  const worktree = store.itemWorktree(item)
  const parts = [store.originOf(item, owner), session && `session ${session}`, worktree && `worktree ${worktree}`]
  return [...new Set(parts.filter(Boolean))].join(' · ')
}

// List entries in display order, headings included, and the cursor's entry. Exported for tests.
export function listEntries(items, order, owners = {}) {
  const entries = []
  let position = 0
  for (const block of scopeBlocks(items, order, owners)) {
    if (block.label !== undefined) entries.push({ ownerHeading: block.label })
    for (const group of block.groups) {
      entries.push({ heading: group.tag })
      for (const item of group.items) entries.push({ item, index: position++ })
    }
  }
  return entries
}

// Splits list entries into the groups the pane draws as one Box each. A heading opens a new group
// unless the open one holds no item yet (an owner heading over its first tag heading); rows a
// window starts on mid-group form a group without a heading; headings a window ends on, cut off
// from their rows, are dropped (the "more" count below already counts those rows). Exported for tests.
export function groupEntries(entries) {
  const hasItem = (group) => group.some((member) => member.item !== undefined)
  const groups = []
  for (const entry of entries) {
    const opens = entry.item === undefined && groups.length > 0 && hasItem(groups.at(-1))
    if (opens || groups.length === 0) groups.push([])
    groups.at(-1).push(entry)
  }
  if (groups.length > 0 && !hasItem(groups.at(-1))) groups.pop()
  return groups
}

// The slice of entries drawn around the cursor's entry, and how many items are left out each side.
export function windowOf(entries, cursor, size = WINDOW) {
  const at = entries.findIndex((entry) => entry.index === cursor)
  const start = Math.max(0, Math.min(at - Math.floor(size / 2), entries.length - size))
  const end = Math.min(entries.length, start + size)
  const count = (list) => list.filter((entry) => entry.item !== undefined).length
  return { shown: entries.slice(start, end), above: count(entries.slice(0, start)), below: count(entries.slice(end)) }
}

async function renderPane($, e, next) {
  const view = await getView($)
  const pane = view.pane
  if (pane === null) return next(e)
  const { Box, Text, Button, Input } = $.ui.resolve(e)
  const focused = e.props?.isFocused === true
  const narrow = (e.props?.bodyColumns ?? NARROW) < NARROW
  // Desktop and the phones lay out in points and get room between blocks. Every other surface
  // (the terminal and VS Code draw in character cells, where a step is whole blank rows and a
  // percentage rounds up to whole cells, or one this code doesn't know) keeps its density, so the
  // keys and help still fit.
  const graphical = e.surface === 'desktop' || e.surface === 'mobile'
  const cells = !graphical
  const apart = cells ? 0 : 'md'
  const total = view.items.length
  const current = view.items[pane.index]
  const chips = (item) => store.itemTags(item).map((tag) => Text({ color: colorOf(tag, view.order), children: `#${tag}` }))

  // The list: a header with the focus badge, then the rows around the cursor, one Box per group.
  // Spacing uses step names: a graphical surface gives rows and groups room, the terminal draws
  // `sm` as no row and `md` as one, so it keeps its density.
  const { shown, above, below } = windowOf(listEntries(view.items, view.order, view.owners ?? {}), pane.index)
  const row = (entry) => {
    if (entry.ownerHeading !== undefined) return Text({ bold: true, children: store.HEADINGS[entry.ownerHeading] })
    if (entry.item === undefined) {
      return entry.heading === null
        ? Text({ bold: true, dimColor: true, children: 'untagged' })
        : Text({ bold: true, color: colorOf(entry.heading, view.order), children: `#${entry.heading}` })
    }
    const isCursor = entry.index === pane.index
    const mark = isCursor ? (focused ? '▶' : '▷') : ' '
    // The focused cursor: a cell surface inverts the text; a graphical one draws the pointer and
    // text in the accent color, as Claude Code marks a selected row, with no fill under the chips.
    const highlight = isCursor && focused
    const look = cells ? { inverse: highlight } : highlight ? { color: 'suggestion' } : {}
    return Box({ gap: 1, children: [
      Text({ bold: isCursor, ...look, wrap: 'truncate', children: `${mark} ${entry.index + 1}. ${store.stripMeta(entry.item)}` }),
      ...chips(entry.item),
    ] })
  }
  const groups = groupEntries(shown)
  const list = Box({ flexDirection: 'column', borderStyle: 'single', paddingX: 1, ...(focused ? { borderColor: 'cyan' } : { borderDimColor: true }), children: [
    Box({ justifyContent: 'space-between', gap: 2, marginBottom: apart, children: [
      Text({ bold: true, children: `Todo · ${total} open · ${pane.done} done` }),
      focused ? Text({ color: 'green', children: '● keys active' }) : Text({ dimColor: true, children: '○ not focused' }),
    ] }),
    ...(above > 0 ? [Text({ dimColor: true, children: `▲ ${above} more` })] : []),
    Box({ flexDirection: 'column', gap: apart, children: groups.map((group) => Box({ flexDirection: 'column', rowGap: 'sm', children: group.map(row) })) }),
    ...(below > 0 ? [Text({ dimColor: true, children: `▼ ${below} more` })] : []),
  ] })

  // The card: everything about the cursor's item, its notes included.
  const { date, branch } = itemMeta(current)
  const notes = view.notes?.[current] ?? []
  const origin = originLine(current, view.owners?.[current] ?? { label: 'other', reason: null })
  const noteLine = (note) => Text({ wrap: 'wrap', children: `· ${note.date ? note.date.slice(5) : '     '}  ${note.text}` })
  const noteRows = notes.length === 0
    ? [Text({ dimColor: true, children: 'No notes yet. n adds one.' })]
    : narrow
      ? [noteLine(notes.at(-1)), ...(notes.length > 1 ? [Text({ dimColor: true, children: `+${notes.length - 1} earlier` })] : [])]
      : notes.map(noteLine)
  const card = Box({ flexDirection: 'column', borderStyle: 'round', paddingX: 1, gap: apart, ...(focused ? {} : { borderDimColor: true }), children: [
    Box({ flexDirection: 'column', rowGap: 'xs', children: [
      Text({ bold: true, wrap: 'wrap', children: store.stripMeta(current) }),
      Text({ dimColor: true, children: [date && `added ${date}`, branch && `branch ${branch}`].filter(Boolean).join(' · ') || 'no metadata' }),
      ...(origin === '' ? [] : [Text({ dimColor: true, wrap: 'wrap', children: origin })]),
      ...(store.itemTags(current).length > 0 ? [Box({ gap: 1, children: chips(current) })] : []),
    ] }),
    Box({ flexDirection: 'column', rowGap: 'xs', children: [
      Text({ bold: true, children: `Notes (${notes.length})` }),
      ...noteRows,
    ] }),
  ] })

  // Plain buttons draw as "d: done", the shape of Claude Code's own survey rows, so each key is visible.
  const noting = pane.noteFor !== null
  const tagging = !noting && pane.tagsFor !== null
  let controls
  let help
  if (noting) {
    controls = [Input({ key: 'note', label: 'Note', placeholder: 'empty cancels', value: pane.draft ?? '', submitLabel: 'save', autoFocus: true, onInput: (value) => setDraft($, value), onSubmit: (value) => noteAction($, value) })]
    help = 'Enter saves the note, empty Enter cancels, Esc returns to the prompt.'
  } else if (tagging) {
    controls = [
      Input({ key: 'tags', label: 'Tags', value: pane.draft ?? '', placeholder: 'space separated, empty clears', submitLabel: 'save', autoFocus: true, onInput: (value) => setDraft($, value), onSubmit: (value) => tagsAction($, value) }),
      Text({ dimColor: true, wrap: 'wrap', children: view.order.length > 0 ? `known: ${view.order.map((tag) => `#${tag}`).join(' ')}` : 'no tags yet' }),
    ]
    help = 'Enter replaces the tags, empty Enter clears them, Esc returns to the prompt.'
  } else {
    // Movement keys on one row, actions on the next. A wide desktop pane lines them up in equal
    // columns; a cell surface, a phone or a narrow pane lets them flow, as a fixed fifth would clip there.
    const columns = e.surface === 'desktop' && !narrow
    const key = (name, label, hotkey, onPress, dim = false) => Box({ ...(columns ? { width: '20%' } : {}), children: [
      Button({ key: name, label, hotkey, plain: true, ...(dim || !focused ? { dimColor: true } : {}), onPress }),
    ] })
    const keyRow = (children) => Box({ flexWrap: 'wrap', ...(columns ? {} : { columnGap: 2 }), children })
    controls = [
      keyRow([
        key('down', 'down', 'j', () => move($, (i) => i + 1)),
        key('up', 'up', 'k', () => move($, (i) => i - 1)),
        key('top', 'top', 'g', () => move($, () => 0)),
        key('end', 'end', 'e', () => move($, (_, n) => n - 1)),
      ]),
      keyRow([
        key('done', 'done', 'd', () => doneAction($)),
        key('undo', 'undo', 'u', () => undoAction($), pane.lastDone === null),
        key('note', 'note', 'n', () => setView($, (v) => ({ ...v, pane: v.pane && { ...v.pane, noteFor: v.items[v.pane.index] ?? null, draft: '' } }))),
        key('tags', 'tags', 't', () => setView($, (v) => ({ ...v, pane: v.pane && { ...v.pane, tagsFor: v.items[v.pane.index] ?? null, draft: store.itemTags(v.items[v.pane.index] ?? '').join(' ') } }))),
        key('close', 'close', 'q', () => $.ui.close({ id: PANE })),
      ]),
    ]
    help = focused
      ? 'Tab moves between keys, Enter presses, Esc returns to the prompt.'
      : 'ctrl+x tab to focus · keys go to the prompt'
  }
  return Box({ flexDirection: 'column', gap: 1, children: [
    ...(narrow ? [card, list] : [list, card]),
    Box({ flexDirection: 'column', rowGap: 'sm', children: controls }),
    Text({ dimColor: true, wrap: 'wrap', children: help }),
  ] })
}

// Closing by q, Esc or ctrl+x x ends the review with its summary.
async function closePane($, e, next) {
  const view = await getView($)
  if (view.pane !== null) $.ui.toast(summary(view.pane))
  await setView($, (v) => ({ ...v, pane: null }))
  return next(e)
}

// A bare /todo opens a one-line input instead of taking the next prompt, which mid-turn would be
// the person's steering message to Claude. Headless runs keep the next-prompt capture.
const CAPTURE_PANE = 'todo-capture'

async function openCapture($, cwd) {
  await setView($, (v) => ({ ...v, capture: { cwd, draft: '' } }))
  await $.ui.open({ id: CAPTURE_PANE, title: 'Add to todo', focus: true, closeOnEscape: true })
}

async function captureSubmit($, value) {
  const view = await getView($)
  if (view.capture === null) return
  const text = store.normalize(value)
  await $.ui.close({ id: CAPTURE_PANE })
  if (text === '') return
  const { root, here, marker } = await performAdd($, view.capture.cwd, text, false, undefined)
  $.ui.toast(replyFor(marker))
  await showBand($, root, here)
}

// The input is drawn from the draft, so a redraw (the band timer) keeps what was typed.
async function renderCapture($, e, next) {
  const view = await getView($)
  if (view.capture === null) return next(e)
  const { Input } = $.ui.resolve(e)
  return Input({ key: 'capture', label: 'Todo', placeholder: 'empty cancels', value: view.capture.draft, submitLabel: 'add', autoFocus: true,
    onInput: (value) => setView($, (v) => ({ ...v, capture: v.capture && { ...v.capture, draft: value } })),
    onSubmit: (value) => captureSubmit($, value) })
}

async function closeCapture($, e, next) {
  await setView($, (v) => ({ ...v, capture: null }))
  return next(e)
}

// The store's io interface over the mods API, declared here because the validator follows $ only
// into functions of this file. fs.read and fs.stat reject when the path is missing; the store wants
// null there. fs.write creates parent directories, as the store relies on.
function modsIo($) {
  return {
    async read(path) {
      try { return await $.fs.read(path) } catch { return null }
    },
    write: (path, text) => $.fs.write(path, text),
    async stat(path) {
      try { return await $.fs.stat(path, { resolve: true }) } catch { return null }
    },
    run: (argv, init) => $.process.run(argv, init),
    sleep: (ms) => $.clock.sleep(ms),
    today: () => localDate(new Date()),
  }
}

// The first marker line to the user-facing reply.
export function replyFor(marker) {
  const first = marker.split('\n')[0]
  if (first.startsWith('TODO_ADDED: ')) return `Added to todo list: ${first.slice('TODO_ADDED: '.length)}`
  if (first.startsWith('TODO_DUPLICATE: ')) return `Already on todo list: ${first.slice('TODO_DUPLICATE: '.length)}`
  if (first.startsWith('TODO_DONE: ')) return `Done: ${first.slice('TODO_DONE: '.length)}`
  return `Todo failed: ${first.replace(/^TODO_FAILED: /, '')}`
}

// The answer to a typed /todo add. Another plugin's $.command.run reads the marker; headless runs
// draw no toast, so they get the reply line; otherwise the toast is the only output, so a mid-turn
// add puts nothing into the transcript.
export function answerAdd(marker, originKind, hasSurface) {
  if (originKind === 'plugin') return { text: marker.split('\n')[0] }
  if (!hasSurface) return { text: replyFor(marker) }
  return {}
}

// What Claude reads after its own Skill call instead of the skill body: the marker SKILL.md
// section 0 documents, the one-line reply to give, and the data note.
export function contextFor(marker) {
  const lines = marker.split('\n')
  const other = lines.includes(store.OTHER_NOTE) ? `${store.OTHER_NOTE} ` : ''
  return `${lines[0]}\nRecorded by the todo plugin; the skill text was not loaded. Reply with exactly one line: ${replyFor(marker)}. Then resume the current task without further comment. ${other}${store.DATA_NOTE}`
}

// The main loop's events carry no agentId; a subagent's do.
const inSubagent = (e) => e?.agentId != null

// The session's short id as the host answers it now; null when the read fails or the id is not hex.
async function readId($) {
  try { return store.shortId(await $.session.id()) } catch { return null }
}

// Reads the main session's short id into mainSession (null when the read fails or the id is not hex).
// After a /clear the first read under the new id carries the open items over to it, in one locked
// write per old id; a refusal (a lock held too long, a symlinked list) leaves them as they were and the
// next read retries. An id the session still answers stays waiting until it changes.
async function refreshSession($) {
  mainSession = await readId($)
  const to = mainSession
  const due = to === null ? [] : cleared.filter((id) => id !== to)
  if (due.length === 0) return to
  cleared = cleared.filter((id) => id === to)
  try {
    const io = modsIo($)
    const located = await store.locate(io, await $.session.cwd())
    if (store.rootRefused(located)) return to
    while (due.length > 0) {
      await store.restamp(io, located.root, due[0], to)
      due.shift()
    }
  } catch (error) {
    cleared = [...new Set([...due, ...cleared])]
    if (!(error instanceof store.Refused)) throw error
  }
  return to
}

// refreshSession for the hooks that only keep the id current: a failing refresh (the session's cwd, git)
// never breaks them, and the carry-over stays armed for the next read.
async function tryRefresh($) {
  try { await refreshSession($) } catch { /* the next read retries */ }
}

// The session an event's items belong to: the main session's. Inside a subagent the id kept from the
// main loop is used, so the item carries it whatever `$.session.id()` answers in that loop; with none
// kept, the id is read for this one item only: a subagent's event never sets mainSession or carries items over.
async function sessionFor($, e) {
  if (!inSubagent(e)) return refreshSession($)
  return mainSession ?? readId($)
}

// The subagent type an event's items are labelled with; null on the main loop, 'subagent' when the
// loop is not in the agent list.
async function agentFor($, e) {
  if (!inSubagent(e)) return null
  let type
  try { type = (await $.agent.list()).find((agent) => agent.id === e.agentId)?.type } catch { /* labelled below */ }
  return store.agentLabel(type)
}

// Adds text, or closes the item a `done <text>` names, under the session's root; every refusal
// becomes a TODO_FAILED marker. here is the session's worktree, null in the main checkout. e is the
// event that caused the add, undefined where there is none.
async function performAdd($, cwd, text, byClaude, e) {
  const io = modsIo($)
  const located = await store.locate(io, cwd)
  const { root, branch, worktree: here } = located
  if (store.rootRefused(located)) return { root, here, marker: INSIDE }
  const me = await sessionFor($, e)
  try {
    if (store.modeOf(text) === 'done') {
      // Only a done needs the view (which worktrees are live): an add starts no git worktree list.
      const viewer = await store.viewerOf(io, root, { me, here })
      return { root, here, marker: await store.closeByText(io, { root, viewer, text: store.doneText(text), byClaude }) }
    }
    const marker = await store.add(io, { root, branch, worktree: here, session: me, agent: await agentFor($, e), text, byClaude })
    if (marker.startsWith('TODO_ADDED: ')) turnAdds++
    return { root, here, marker }
  } catch (error) {
    if (error instanceof store.Refused) return { root, here, marker: `TODO_FAILED: ${error.message}` }
    throw error
  }
}

async function listText($, cwd, tag = null) {
  const io = modsIo($)
  const located = await store.locate(io, cwd)
  const { root, worktree: here } = located
  if (store.rootRefused(located)) return { root, here, text: replyFor(INSIDE) }
  // The one read that writes: the first list or review after a /clear carries the items over to the
  // new id (sessionFor -> refreshSession -> store.restamp), the write the clear deferred. Keep it.
  const viewer = await store.viewerOf(io, root, { me: await sessionFor($), here })
  try {
    const entries = await store.list(io, root, { tag, viewer })
    return { root, here, viewer, entries, items: entries.map((entry) => entry.item), text: store.formatList(entries) }
  } catch (error) {
    if (error instanceof store.Refused) return { root, here, viewer, text: `Todo failed: ${error.message}` }
    throw error
  }
}

async function runCommand($, e, next) {
  const text = store.normalize(e.args)
  const mode = store.modeOf(text)
  const cwd = await $.session.cwd()
  if (mode === 'empty') {
    if ((await $.session.surfaces()).length > 0) {
      await openCapture($, cwd)
      return {}
    }
    capture = { cwd, until: Date.now() + CAPTURE_MS }
    return { text: 'What should go on the todo list?' }
  }
  if (mode === 'review') {
    if ((await $.session.surfaces()).length === 0) return next(e)
    const listed = await listText($, cwd)
    if (!listed.items) return { text: listed.text }
    if (listed.items.length === 0) return { text: 'Todo list is empty.' }
    await openPane($, listed.root, listed.here, listed.viewer.me)
    return { text: 'Todo review opened.' }
  }
  if (mode === 'list' || mode === 'list-tag') {
    const listed = await listText($, cwd, mode === 'list-tag' ? store.listFilter(text) : null)
    await showBand($, listed.root, listed.here)
    return { text: listed.text }
  }
  const { root, here, marker } = await performAdd($, cwd, text, false, e)
  const line = replyFor(marker)
  const kind = e.origin?.kind
  if (kind !== 'plugin') $.ui.toast(line)
  await showBand($, root, here)
  if (e.command !== COMMAND && kind !== 'plugin') return { text: line }
  if (mode === 'done' && kind !== 'plugin') return { text: line }
  return answerAdd(marker, kind, (await $.session.surfaces()).length > 0)
}

// Known tags completing a #prefix typed after /todo or /todo:capture, at most MAX_TAGS, in the
// file's tag order. Any other prompt gets none. Exported for tests.
const TAG_TOKEN = /^#[a-z0-9_-]*$/
export function tagSuggestions(text, token, order) {
  if (!/^\/todo(:capture)? /.test(text) || !TAG_TOKEN.test(token)) return []
  const prefix = token.slice(1)
  return order.filter((tag) => tag.startsWith(prefix)).slice(0, store.MAX_TAGS).map((tag) => ({ text: `#${tag}`, label: `#${tag}` }))
}

async function autocomplete($, e, next) {
  if (!/^\/todo(:capture)? /.test(e.text) || !TAG_TOKEN.test(e.token)) return next(e)
  const io = modsIo($)
  const located = await store.locate(io, await $.session.cwd())
  if (store.rootRefused(located)) return next(e)
  try {
    const order = await store.tagOrderOf(io, located.root)
    const suggestions = tagSuggestions(e.text, e.token, order)
    return suggestions.length > 0 ? { suggestions } : next(e)
  } catch (error) {
    if (error instanceof store.Refused) return next(e)
    throw error
  }
}

// A subagent's turn, should the engine start one, neither resets the count nor reads the session id.
async function turnStart($, e, next) {
  if (inSubagent(e)) return next(e)
  turnAdds = 0
  await tryRefresh($)
  return next(e)
}

// The line beneath an answer, after the hooks behind this one: next(e) resolves to the answer, or
// to a line another mod set, which is kept above this one.
export function withLine(result, answer, line) {
  const set = result.text !== undefined && result.text !== answer ? result.text : null
  return { ...result, text: set === null ? line : `${set}\n${line}` }
}

// One line under an answer, only when the turn added items, so unchanged turns stay quiet. A
// subagent's turn ends without a turn.start of its own and leaves the count to the main turn.
async function turnComplete($, e, next) {
  if (inSubagent(e) || turnAdds === 0) return next(e)
  const result = await next(e)
  const added = turnAdds
  turnAdds = 0
  let open = ''
  const io = modsIo($)
  const located = await store.locate(io, await $.session.cwd())
  if (!store.rootRefused(located)) {
    try {
      const viewer = await store.viewerOf(io, located.root, { me: mainSession, here: located.worktree })
      open = ` · ${(await store.list(io, located.root, { viewer })).length} open`
    } catch (error) { if (!(error instanceof store.Refused)) throw error }
  }
  return withLine(result, e.answer, `Todo: +${added} this turn${open}`)
}

// Registers the immediate /todo. A refusal (an older engine, or a name taken by another plugin)
// leaves /todo:capture, which waits for the turn to end; one toast says so.
async function startSession($, e, next) {
  await tryRefresh($)
  try {
    await $.command.register({ name: COMMAND, description: 'Add to the todo list, also while Claude is working', argumentHint: ARGUMENT_HINT, immediate: true })
  } catch {
    if (!warned) $.ui.toast('Mid-turn /todo is unavailable here; use /todo:capture')
    warned = true
  }
  return next(e)
}

async function callSkill($, e, next) {
  if (e.skill !== SKILL) return next(e)
  const text = store.normalize(e.args)
  const mode = store.modeOf(text)
  if (mode !== 'add' && mode !== 'done') return next(e)
  // A tool.call answer would precede the permission rules; a deny rule on this call must still win.
  const { decision } = await $.tool.check({ tool: 'Skill', input: { skill: e.skill, args: e.args } })
  if (decision === 'deny') return next(e)
  const { root, here, marker } = await performAdd($, await $.session.cwd(), text, true, e)
  $.ui.toast(replyFor(marker))
  await showBand($, root, here)
  return { result: { success: true, commandName: SKILL, status: 'inline' }, context: [contextFor(marker)] }
}

async function submitPrompt($, e, next) {
  if (capture === null) return next(e)
  // A notification or a peer's message is not the person's answer: it passes by, the capture stays.
  if (!CAPTURE_ORIGINS.has(e.origin?.kind)) return next(e)
  const pending = capture
  capture = null
  if (Date.now() > pending.until) return next(e)
  const text = store.normalize(e.text)
  if (text === '' || text.startsWith('/')) return next(e)
  const { root, here, marker } = await performAdd($, pending.cwd, text, false, e)
  const line = replyFor(marker)
  $.ui.toast(line)
  await showBand($, root, here)
  return { drop: line }
}

// A /clear ends the conversation under its old id and continues the process under a new one: the id
// the event names (else the last one read) is kept until the next read of the session id (turn.start, or
// any add or list) carries the items over to the new one. Every id still waiting is kept, so a carry-over
// that was refused is not lost to the next /clear. No session.load hook: Claude Code 2.1.332 has no such event and
// refuses a module that registers it.
async function endSession($, e, next) {
  // Any other end (a /resume around the clear) drops the carry-overs still waiting.
  if (e.reason !== 'clear') cleared = []
  else {
    const id = store.shortId(e.sessionId) ?? mainSession
    if (id !== null && !cleared.includes(id)) cleared.push(id)
  }
  return next(e)
}

export const register = (on) => {
  on('session.start', startSession)
  on('session.end', endSession)
  on('command.run', { command: SKILL }, runCommand)
  on('command.run', { command: COMMAND }, runCommand)
  on('tool.call', { tool: 'Skill' }, callSkill)
  on('prompt.submit', submitPrompt)
  on('prompt.autocomplete', autocomplete)
  on('turn.start', turnStart)
  on('turn.complete', turnComplete)
  on('ui.render', { component: 'AbovePrompt' }, renderBand)
  on('ui.render', { component: 'Pane', requestId: 'todo-review' }, renderPane)
  on('ui.close', { id: 'todo-review' }, closePane)
  on('ui.render', { component: 'Pane', requestId: 'todo-capture' }, renderCapture)
  on('ui.close', { id: 'todo-capture' }, closeCapture)
}
