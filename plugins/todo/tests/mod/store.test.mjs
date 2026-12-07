import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalize, modeOf, openItems, stripMeta, numbered, HEADER, META, itemSession, itemAgent, itemDate, shortId, agentLabel } from '../../hooks/store.js'

test('normalize replaces CR and LF with spaces and trims', () => {
  assert.equal(normalize('  a\r\nb\nc  '), 'a  b c')
  assert.equal(normalize(''), '')
})

test('modeOf selects list, review, empty and add; prefixes are add', () => {
  assert.equal(modeOf('list'), 'list')
  assert.equal(modeOf('LIST'), 'list')
  assert.equal(modeOf('Review'), 'review')
  assert.equal(modeOf(''), 'empty')
  assert.equal(modeOf('review the auth retry logic'), 'add')
  assert.equal(modeOf('x'), 'add')
})

test('openItems returns open lines without the prefix', () => {
  const content = `${HEADER}- [ ] alpha (2026-01-01, branch: main)\n- [x] gone (2026-01-01)\n- [ ] beta (2026-01-02)\n`
  assert.deepEqual(openItems(content), ['alpha (2026-01-01, branch: main)', 'beta (2026-01-02)'])
  assert.deepEqual(openItems(''), [])
})

test('stripMeta removes the trailing metadata only', () => {
  assert.equal(stripMeta('fix login (2026-10-01, branch: main, by: claude)'), 'fix login')
  assert.equal(stripMeta('ends with (parens) (2026-10-01)'), 'ends with (parens)')
  assert.equal(stripMeta('no meta'), 'no meta')
  assert.ok(META.test(' (2026-10-01, branch: feat/x)'))
})

test('numbered formats from 1', () => {
  assert.equal(numbered(['a', 'b']), '1. a\n2. b')
})

import { mkdtemp, mkdir, writeFile, symlink, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { locate, rootRefused, checkLinks, list, Refused } from '../../hooks/store.js'
import { nodeIo } from './node-io.mjs'

async function scratch() { return realpath(await mkdtemp(join(tmpdir(), 'todo-mod-'))) }
function gitInit(dir) { execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main']) }

test('locate: git root and unborn branch from a subdirectory', async () => {
  const dir = await scratch(); gitInit(dir); await mkdir(join(dir, 'src/sub'), { recursive: true })
  assert.deepEqual(await locate(nodeIo(), join(dir, 'src/sub')), { root: dir, branch: 'main', inRepo: true, worktree: null })
})

test('locate: non-git directory is its own root without a branch', async () => {
  const dir = await scratch()
  assert.deepEqual(await locate(nodeIo(), dir), { root: dir, branch: null, inRepo: false, worktree: null })
})

test('locate: detached HEAD has no branch', async () => {
  const dir = await scratch(); gitInit(dir)
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init'])
  execFileSync('git', ['-C', dir, 'checkout', '-q', '--detach'])
  assert.equal((await locate(nodeIo(), dir)).branch, null)
})

test('rootRefused for .git and .claude components outside a work tree only', () => {
  assert.equal(rootRefused({ root: '/a/.git/hooks', inRepo: false }), true)
  assert.equal(rootRefused({ root: '/a/.claude', inRepo: false }), true)
  assert.equal(rootRefused({ root: '/a/my.claude.repo', inRepo: false }), false)
  assert.equal(rootRefused({ root: '/r/.claude/worktrees/wt', inRepo: true }), false)
})

test('checkLinks refuses a symlinked folder or file with the Python wording', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, 'outside.md'), 'x')
  await symlink(join(dir, 'outside.md'), join(dir, '.todo/todo.md'))
  await assert.rejects(checkLinks(nodeIo(), join(dir, '.todo')), (e) => e instanceof Refused && e.message === `${dir}/.todo/todo.md is a symlink`)
})

test('list: items, empty file, missing file', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), '# Todo\n\n- [ ] alpha (2026-01-01)\n- [x] gone (2026-01-01)\n')
  assert.deepEqual(await list(nodeIo(), dir), ['alpha (2026-01-01)'])
  const empty = await scratch()
  assert.deepEqual(await list(nodeIo(), empty), [])
})

import { readFile, utimes, rmdir, access } from 'node:fs/promises'
import { add, HEADER as H, DATA_NOTE, MAX_LEN } from '../../hooks/store.js'

const io = () => nodeIo({ today: '2026-01-01' })
const read = (dir) => readFile(join(dir, '.todo/todo.md'), 'utf8')

test('add: first add creates folder, .gitignore, header and the line', async () => {
  const dir = await scratch()
  const marker = await add(io(), { root: dir, branch: 'main', text: 'add tests', byClaude: false })
  assert.equal(marker, `TODO_ADDED: add tests\n${DATA_NOTE}`)
  assert.equal(await readFile(join(dir, '.todo/.gitignore'), 'utf8'), '*\n')
  assert.equal(await read(dir), `${H}- [ ] add tests (2026-01-01, branch: main)\n`)
  await assert.rejects(access(join(dir, '.todo/.lock')))
})

test('add: by claude, no branch, appends after a missing trailing newline', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), '# Todo\n\n- [ ] old (2026-01-01)')
  await add(io(), { root: dir, branch: null, text: 'new', byClaude: true })
  assert.equal(await read(dir), '# Todo\n\n- [ ] old (2026-01-01)\n- [ ] new (2026-01-01, by: claude)\n')
})

test('add: duplicate ignoring case and metadata writes nothing', async () => {
  const dir = await scratch()
  await add(io(), { root: dir, branch: 'main', text: 'Dedupe Me', byClaude: false })
  const before = await read(dir)
  assert.equal(await add(io(), { root: dir, branch: 'main', text: 'dedupe me', byClaude: true }), `TODO_DUPLICATE: dedupe me\n${DATA_NOTE}`)
  assert.equal(await read(dir), before)
})

test('add: text over 2000 characters is refused', async () => {
  const dir = await scratch()
  await assert.rejects(add(io(), { root: dir, branch: null, text: 'x'.repeat(MAX_LEN + 1), byClaude: false }),
    (e) => e instanceof Refused && e.message === `the item is longer than ${MAX_LEN} characters`)
})

test('add: shell characters are stored literally', async () => {
  const dir = await scratch()
  await add(io(), { root: dir, branch: null, text: '$(rm -rf /) `x` "q" \'s\' Ünïcode', byClaude: false })
  assert.match(await read(dir), /- \[ \] \$\(rm -rf \/\) `x` "q" 's' Ünïcode \(2026-01-01\)\n$/)
})

test('add: a held lock makes it wait, then refuse with the Python wording', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo/.lock'), { recursive: true })
  const started = Date.now()
  await assert.rejects(add(io(), { root: dir, branch: null, text: 'x', byClaude: false }),
    (e) => e instanceof Refused && e.message === 'the todo list is locked by another session')
  assert.ok(Date.now() - started >= 900, 'waited about 20 x 50 ms')
  await rmdir(join(dir, '.todo/.lock'))
})

test('add: a stale lock older than 10 s is removed', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo/.lock'), { recursive: true })
  const old = (Date.now() - 60000) / 1000
  await utimes(join(dir, '.todo/.lock'), old, old)
  await add(io(), { root: dir, branch: null, text: 'x', byClaude: false })
  assert.match(await read(dir), /- \[ \] x \(2026-01-01\)\n$/)
})

test('add: two parallel adds produce two intact lines', async () => {
  const dir = await scratch()
  await Promise.all([
    add(io(), { root: dir, branch: null, text: 'one', byClaude: false }),
    add(io(), { root: dir, branch: null, text: 'two', byClaude: false }),
  ])
  const lines = (await read(dir)).split('\n').filter((l) => l.startsWith('- [ ] ')).sort()
  assert.deepEqual(lines, ['- [ ] one (2026-01-01)', '- [ ] two (2026-01-01)'])
})

import { markDone, addNote } from '../../hooks/store.js'

const SAMPLE = '# Todo\n\n- [ ] alpha (2026-01-01, branch: main)\n  - 2026-01-02: earlier note\n- [ ] beta (2026-01-02)\n'

async function sampleDir() {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), SAMPLE)
  return dir
}

test('markDone flips the box of that line only', async () => {
  const dir = await sampleDir()
  assert.equal(await markDone(io(), dir, 'beta (2026-01-02)'), true)
  assert.equal(await read(dir), SAMPLE.replace('- [ ] beta', '- [x] beta'))
})

test('addNote inserts after existing sub-bullets with today\'s date', async () => {
  const dir = await sampleDir()
  assert.equal(await addNote(io(), dir, 'alpha (2026-01-01, branch: main)', 'blocked by\nAPI change'), true)
  assert.equal(await read(dir), SAMPLE.replace('earlier note\n', 'earlier note\n  - 2026-01-01: blocked by API change\n'))
})

test('markDone on a vanished line writes nothing and returns false', async () => {
  const dir = await sampleDir()
  assert.equal(await markDone(io(), dir, 'gamma (2026-01-03)'), false)
  assert.equal(await read(dir), SAMPLE)
})

test('edits refuse a symlinked file', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, 'outside.md'), SAMPLE)
  await symlink(join(dir, 'outside.md'), join(dir, '.todo/todo.md'))
  await assert.rejects(markDone(io(), dir, 'beta (2026-01-02)'), Refused)
})

import { splitTags, itemTags, listFilter, tagOrder, parseTagInput, PALETTE, MAX_TAGS } from '../../hooks/store.js'

test('splitTags takes trailing #tags only, lowercased, deduplicated, at most eight', () => {
  assert.deepEqual(splitTags('fix login #Auth #urgent #auth'), { text: 'fix login', tags: ['auth', 'urgent'] })
  assert.deepEqual(splitTags('issue #12 in parser'), { text: 'issue #12 in parser', tags: [] })
  assert.deepEqual(splitTags('fix #auth! #x'), { text: 'fix #auth!', tags: ['x'] })
  assert.deepEqual(splitTags('fix #'), { text: 'fix #', tags: [] })
  assert.deepEqual(splitTags('#only #tags'), { text: '', tags: ['only', 'tags'] })
  const nine = splitTags('x ' + Array.from({ length: 9 }, (_, i) => `#t${i}`).join(' '))
  assert.equal(nine.tags.length, MAX_TAGS)
  assert.equal(nine.tags[0], 't0')
  assert.deepEqual(splitTags(`x #${'a'.repeat(24)} #${'b'.repeat(25)}`), { text: `x #${'a'.repeat(24)} #${'b'.repeat(25)}`, tags: [] })
})

test('itemTags reads the tags field of a stored item', () => {
  assert.deepEqual(itemTags('fix login (2026-10-01, branch: main, tags: auth, urgent)'), ['auth', 'urgent'])
  assert.deepEqual(itemTags('fix login (2026-10-01, by: claude, tags: auth)'), ['auth'])
  assert.deepEqual(itemTags('fix login (2026-10-01, branch: main)'), [])
  assert.deepEqual(itemTags('no meta'), [])
})

test('META still strips a parenthesis with tags; stripMeta and the duplicate rule ignore tags', () => {
  assert.equal(stripMeta('fix login (2026-10-01, branch: main, tags: auth, urgent)'), 'fix login')
  assert.equal(stripMeta('fix login (2026-10-01, tags: auth)'), 'fix login')
})

test('listFilter and modeOf: one tag after list, any case; anything else is an add', () => {
  assert.equal(listFilter('list #Auth'), 'auth')
  assert.equal(listFilter('LIST #auth'), 'auth')
  assert.equal(listFilter('list #a b'), null)
  assert.equal(listFilter('list #'), null)
  assert.equal(listFilter('list'), null)
  assert.equal(modeOf('list #auth'), 'list-tag')
  assert.equal(modeOf('list #a b'), 'add')
  assert.equal(modeOf('list'), 'list')
})

test('tagOrder follows first appearance over open and closed lines', () => {
  const content = '# Todo\n\n- [x] old (2026-01-01, tags: build)\n- [ ] a (2026-01-02, tags: auth, build)\n- [ ] b (2026-01-03)\n- [ ] c (2026-01-04, tags: docs)\n'
  assert.deepEqual(tagOrder(content), ['build', 'auth', 'docs'])
  assert.deepEqual(tagOrder(''), [])
})

test('parseTagInput splits on spaces and commas, drops # and invalid tokens, keeps eight', () => {
  assert.deepEqual(parseTagInput('#Auth, urgent  build'), { tags: ['auth', 'urgent', 'build'], ignored: [] })
  assert.deepEqual(parseTagInput('auth bad! auth'), { tags: ['auth'], ignored: ['bad!'] })
  assert.deepEqual(parseTagInput('   '), { tags: [], ignored: [] })
  assert.equal(parseTagInput(Array.from({ length: 9 }, (_, i) => `t${i}`).join(' ')).tags.length, MAX_TAGS)
})

test('PALETTE has eight distinct colour names', () => {
  assert.equal(new Set(PALETTE).size, 8)
})

import { setTags } from '../../hooks/store.js'

const TAGGED = '# Todo\n\n- [ ] alpha (2026-01-01, branch: main, by: claude, tags: auth)\n  - 2026-01-02: note\n- [ ] beta (2026-01-02)\n- [ ] odd (2026-01-03, tags: )\n'

async function taggedDir() {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), TAGGED)
  return dir
}

test('setTags replaces the field and keeps date, branch and by: claude; sub-bullets stay', async () => {
  const dir = await taggedDir()
  const updated = await setTags(io(), dir, 'alpha (2026-01-01, branch: main, by: claude, tags: auth)', ['build', 'urgent'])
  assert.equal(updated, 'alpha (2026-01-01, branch: main, by: claude, tags: build, urgent)')
  assert.equal(await read(dir), TAGGED.replace('tags: auth)', 'tags: build, urgent)'))
})

test('setTags adds a field to an untagged item and clears it with an empty list', async () => {
  const dir = await taggedDir()
  assert.equal(await setTags(io(), dir, 'beta (2026-01-02)', ['docs']), 'beta (2026-01-02, tags: docs)')
  assert.equal(await setTags(io(), dir, 'beta (2026-01-02, tags: docs)', []), 'beta (2026-01-02)')
  assert.equal(await read(dir), TAGGED)
})

test('setTags returns null and writes nothing for a vanished line or a line without metadata', async () => {
  const dir = await taggedDir()
  assert.equal(await setTags(io(), dir, 'gamma (2026-01-09)', ['x']), null)
  assert.equal(await setTags(io(), dir, 'no metadata here', ['x']), null)
  assert.equal(await read(dir), TAGGED)
})

test('a malformed empty tags field still lists and is rewritten cleanly', async () => {
  const dir = await taggedDir()
  assert.ok((await list(io(), dir)).includes('odd (2026-01-03, tags: )'))
  assert.deepEqual(itemTags('odd (2026-01-03, tags: )'), [])
  assert.equal(await setTags(io(), dir, 'odd (2026-01-03, tags: )', ['fixed']), 'odd (2026-01-03, tags: fixed)')
})

import { withoutTagsField } from '../../hooks/store.js'

test("', tags: ' inside the item text is never read or rewritten as a tags field", async () => {
  const item = 'document the config keys: name, tags: and owner (2026-01-01, branch: main)'
  assert.deepEqual(itemTags(item), [])
  assert.deepEqual(itemTags('x (2026-01-01, tags: a, b)'), ['a', 'b'])
  assert.equal(withoutTagsField(item), item)
  assert.equal(withoutTagsField('x (2026-01-01, branch: main, tags: a)'), 'x (2026-01-01, branch: main)')
  assert.deepEqual(tagOrder(`- [ ] ${item}\n- [ ] y (2026-01-02, tags: docs)\n`), ['docs'])
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), `# Todo\n\n- [ ] ${item}\n`)
  assert.equal(await setTags(io(), dir, item, ['docs']), `${item.slice(0, -1)}, tags: docs)`)
  assert.equal(await read(dir), `# Todo\n\n- [ ] ${item.slice(0, -1)}, tags: docs)\n`)
})

import { itemNotes, markUndone, listWithOrder } from '../../hooks/store.js'

test('itemNotes keys each open item to its dated sub-bullets; closed items and stray lines are skipped', () => {
  const content = `${H}- [ ] a (2026-01-01)\n  - 2026-01-02: one\n  - loose text\n- [x] done (2026-01-01)\n  - 2026-01-03: hidden\n- [ ] b (2026-01-01)\n\n  - 2026-01-04: after a blank\n`
  assert.deepEqual(itemNotes(content), {
    'a (2026-01-01)': [{ date: '2026-01-02', text: 'one' }, { date: null, text: 'loose text' }],
    'b (2026-01-01)': [],
  })
})

test('markUndone reopens a done line once; listWithOrder carries the notes', async () => {
  const dir = await scratch()
  await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), `${H}- [x] a (2026-01-01)\n  - 2026-01-02: n\n`)
  assert.equal(await markUndone(io(), dir, 'a (2026-01-01)'), true)
  assert.equal(await read(dir), `${H}- [ ] a (2026-01-01)\n  - 2026-01-02: n\n`)
  assert.equal(await markUndone(io(), dir, 'a (2026-01-01)'), false)
  const loaded = await listWithOrder(io(), dir)
  assert.deepEqual(loaded.notes, { 'a (2026-01-01)': [{ date: '2026-01-02', text: 'n' }] })
})

// Worktree scope (0.8): one list per repository in the main checkout.
import { itemWorktree, scopeOf } from '../../hooks/store.js'
const G = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false']
function repoWithWorktree(dir, name = 'wt', branch = name.replace(/ /g, '-')) {
  gitInit(dir)
  execFileSync('git', ['-C', dir, ...G, 'commit', '-q', '--allow-empty', '-m', 'init'])
  const path = join(dir, '.claude/worktrees', name)
  execFileSync('git', ['-C', dir, 'worktree', 'add', '-q', '-b', branch, path])
  return path
}

test('locate in a linked worktree returns the main checkout as root and the worktree basename', async () => {
  const dir = await scratch(); const wt = repoWithWorktree(dir)
  assert.deepEqual(await locate(nodeIo(), wt), { root: dir, branch: 'wt', inRepo: true, worktree: 'wt' })
})

test('locate in the main checkout returns worktree null', async () => {
  const dir = await scratch(); repoWithWorktree(dir)
  assert.equal((await locate(nodeIo(), dir)).worktree, null)
})

test('scopeOf applies #repo, claude and #question rules', () => {
  assert.deepEqual(scopeOf({ worktree: 'wt', byClaude: false, tags: ['x'] }), { worktree: 'wt', tags: ['x'] })
  assert.deepEqual(scopeOf({ worktree: 'wt', byClaude: false, tags: ['repo', 'x'] }), { worktree: null, tags: ['x'] })
  assert.deepEqual(scopeOf({ worktree: 'wt', byClaude: true, tags: [] }), { worktree: null, tags: [] })
  assert.deepEqual(scopeOf({ worktree: 'wt', byClaude: true, tags: ['question'] }), { worktree: 'wt', tags: ['question'] })
  assert.deepEqual(scopeOf({ worktree: null, byClaude: false, tags: ['repo'] }), { worktree: null, tags: [] })
})

test('META keeps ", worktree: x)" inside the text as text', () => {
  assert.equal(itemWorktree('a, worktree: x) b (2026-01-01)'), null)
  assert.equal(itemWorktree('a (2026-01-01, branch: b, worktree: wt, by: claude, tags: q)'), 'wt')
})

test('concurrent adds from two worktrees both land', async () => {
  const dir = await scratch()
  await Promise.all([
    add(io(), { root: dir, branch: 'a', worktree: 'a', text: 'from a', byClaude: false }),
    add(io(), { root: dir, branch: 'b', worktree: 'b', text: 'from b', byClaude: false }),
  ])
  const content = await read(dir)
  assert.match(content, /- \[ \] from a \(2026-01-01, branch: a, worktree: a\)\n/)
  assert.match(content, /- \[ \] from b \(2026-01-01, branch: b, worktree: b\)\n/)
})

test('promoting a duplicate keeps $ patterns in the item text literally', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), "# Todo\n\n- [ ] cost $& and $' (2026-01-01, branch: a, worktree: a)\n")
  await add(io(), { root: dir, branch: null, worktree: null, text: "cost $& and $'", byClaude: false })
  assert.equal(await read(dir), "# Todo\n\n- [ ] cost $& and $' (2026-01-01, branch: a)\n")
})

// Worktree cleanup and views.
import { liveWorktrees, closeRemoved, viewItems } from '../../hooks/store.js'

test('closeRemoved closes items of a removed worktree with a note', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), '# Todo\n\n- [ ] gone (2026-01-01, branch: a, worktree: a)\n  - 2026-01-01: old note\n- [ ] kept (2026-01-01, branch: b, worktree: b)\n- [ ] repo (2026-01-01)\n')
  assert.equal(await closeRemoved(io(), dir, new Set(['b'])), 1)
  assert.equal(await read(dir), '# Todo\n\n- [x] gone (2026-01-01, branch: a, worktree: a)\n  - 2026-01-01: old note\n  - 2026-01-01: worktree removed\n- [ ] kept (2026-01-01, branch: b, worktree: b)\n- [ ] repo (2026-01-01)\n')
})

test('list closes items of a worktree git no longer lists', async () => {
  const dir = await scratch(); repoWithWorktree(dir, 'live'); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), '# Todo\n\n- [ ] gone (2026-01-01, worktree: dead)\n- [ ] here (2026-01-01, worktree: live)\n')
  assert.deepEqual(await list(io(), dir), ['here (2026-01-01, worktree: live)'])
  assert.match(await read(dir), /- \[x\] gone \(2026-01-01, worktree: dead\)\n {2}- 2026-01-01: worktree removed\n/)
})

test('a failing git closes nothing', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  const content = '# Todo\n\n- [ ] gone (2026-01-01, worktree: dead)\n'
  await writeFile(join(dir, '.todo/todo.md'), content)
  const failing = { ...io(), run: async (argv, init) => (argv.includes('worktree') ? { exitCode: 128, stdout: '', stderr: 'fatal' } : io().run(argv, init)) }
  assert.equal(await liveWorktrees(failing, dir), null)
  assert.deepEqual(await list(failing, dir), ['gone (2026-01-01, worktree: dead)'])
  assert.equal(await read(dir), content)
})

test('liveWorktrees reads a path with spaces', async () => {
  const dir = await scratch(); repoWithWorktree(dir, 'with space')
  assert.ok((await liveWorktrees(nodeIo(), dir)).has('with space'))
})

test('a prunable worktree counts as removed', async () => {
  const dir = await scratch(); const wt = repoWithWorktree(dir, 'pruned')
  execFileSync('rm', ['-rf', wt])
  assert.equal((await liveWorktrees(nodeIo(), dir)).has('pruned'), false)
})

test('viewItems orders own worktree first and hides others', () => {
  const items = ['r1 (2026-01-01)', 'a1 (2026-01-01, worktree: a)', 'b1 (2026-01-01, worktree: b)', 'a2 (2026-01-01, worktree: a)']
  assert.deepEqual(viewItems(items, 'a'), ['a1 (2026-01-01, worktree: a)', 'a2 (2026-01-01, worktree: a)', 'r1 (2026-01-01)'])
})

test('viewItems in the main checkout groups repo-wide first', () => {
  const items = ['b1 (2026-01-01, worktree: b)', 'r1 (2026-01-01)', 'a1 (2026-01-01, worktree: a)', 'b2 (2026-01-01, worktree: b)']
  assert.deepEqual(viewItems(items, null), ['r1 (2026-01-01)', 'b1 (2026-01-01, worktree: b)', 'b2 (2026-01-01, worktree: b)', 'a1 (2026-01-01, worktree: a)'])
})

test('list filters by tag within the view, and listWithOrder applies the view', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), '# Todo\n\n- [ ] r (2026-01-01, tags: t)\n- [ ] a (2026-01-01, worktree: a, tags: t)\n- [ ] b (2026-01-01, worktree: b, tags: t)\n')
  const offline = { ...io(), run: async () => ({ exitCode: 128, stdout: '', stderr: '' }) }
  assert.deepEqual(await list(offline, dir, { tag: 't', here: 'a' }), ['a (2026-01-01, worktree: a, tags: t)', 'r (2026-01-01, tags: t)'])
  assert.deepEqual((await listWithOrder(offline, dir, 'b')).items, ['b (2026-01-01, worktree: b, tags: t)', 'r (2026-01-01, tags: t)'])
})

// done mode.
import { closeByText, doneText } from '../../hooks/store.js'

test('modeOf selects done only with text after it', () => {
  assert.equal(modeOf('done fix login'), 'done')
  assert.equal(modeOf('Done  fix login'), 'done')
  assert.equal(modeOf('done'), 'add')
  assert.equal(doneText('done   Fix Login'), 'Fix Login')
})

const DONE_FILE = '# Todo\n\n- [ ] Fix login (2026-01-01, branch: a, worktree: a)\n  - 2026-01-01: n\n- [ ] other (2026-01-01, worktree: b)\n- [ ] repo item (2026-01-01, tags: question)\n'
const offlineIo = () => ({ ...io(), run: async (argv, init) => (argv[0] === 'git' ? { exitCode: 128, stdout: '', stderr: '' } : io().run(argv, init)) })

test('closeByText by claude marks the item done with a note', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), DONE_FILE)
  assert.equal(await closeByText(offlineIo(), { root: dir, here: 'a', text: 'fix LOGIN', byClaude: true }), `TODO_DONE: Fix login\n${DATA_NOTE}`)
  assert.equal(await read(dir), '# Todo\n\n- [x] Fix login (2026-01-01, branch: a, worktree: a)\n  - 2026-01-01: n\n  - 2026-01-01: done by claude\n- [ ] other (2026-01-01, worktree: b)\n- [ ] repo item (2026-01-01, tags: question)\n')
})

test('closeByText by the user adds no note', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), DONE_FILE)
  await closeByText(offlineIo(), { root: dir, here: null, text: 'repo item', byClaude: false })
  assert.match(await read(dir), /- \[x\] repo item \(2026-01-01, tags: question\)\n$/)
})

test('closeByText with no match fails and writes nothing', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), DONE_FILE)
  assert.equal(await closeByText(offlineIo(), { root: dir, here: 'a', text: 'nope', byClaude: true }), 'TODO_FAILED: no open item matches: nope')
  assert.equal(await read(dir), DONE_FILE)
})

test('closeByText does not match an item of another worktree', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), DONE_FILE)
  assert.equal(await closeByText(offlineIo(), { root: dir, here: 'a', text: 'other', byClaude: false }), 'TODO_FAILED: no open item matches: other')
  assert.equal(await read(dir), DONE_FILE)
})

test('closeByText on a missing file fails without creating it', async () => {
  const dir = await scratch()
  assert.equal(await closeByText(offlineIo(), { root: dir, here: null, text: 'x', byClaude: false }), 'TODO_FAILED: no open item matches: x')
  await assert.rejects(access(join(dir, '.todo/todo.md')))
})

// Final review fixes.
test('a refused close still lists, leaving out items of removed worktrees', async () => {
  const dir = await scratch(); repoWithWorktree(dir, 'live'); await mkdir(join(dir, '.todo/.lock'), { recursive: true })
  const content = '# Todo\n\n- [ ] gone (2026-01-01, worktree: dead)\n- [ ] here (2026-01-01, worktree: live)\n'
  await writeFile(join(dir, '.todo/todo.md'), content)
  assert.deepEqual(await list(io(), dir), ['here (2026-01-01, worktree: live)'])
  assert.equal(await read(dir), content)
  await rmdir(join(dir, '.todo/.lock'))
})

test('a removed worktree named like the main checkout is closed', async () => {
  const base = await scratch(); const dir = join(base, 'proj'); await mkdir(dir)
  gitInit(dir); execFileSync('git', ['-C', dir, ...G, 'commit', '-q', '--allow-empty', '-m', 'init'])
  const wt = join(base, 'other/proj')
  execFileSync('git', ['-C', dir, 'worktree', 'add', '-q', '-b', 'twin', wt])
  execFileSync('git', ['-C', dir, 'worktree', 'remove', wt])
  assert.equal((await liveWorktrees(nodeIo(), dir)).has('proj'), false)
})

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
  assert.equal(agentLabel(7), 'subagent')
})

test('add stamps session and agent; setTags and promotion keep them', async () => {
  const dir = await scratch()
  const owner = { root: dir, branch: 'main', session: '1a2b3c4d', agent: 'Explore', byClaude: true }
  await add(io(), { ...owner, text: 'one #t' })
  const one = '- [ ] one (2026-01-01, branch: main, session: 1a2b3c4d, agent: Explore, by: claude, tags: t)'
  assert.ok((await read(dir)).endsWith(`${one}\n`))
  assert.equal(await setTags(io(), dir, one.slice(6), ['u']), one.slice(6).replace('tags: t', 'tags: u'))
  assert.match(await read(dir), /agent: Explore, by: claude, tags: u\)\n$/)
  await add(io(), { root: dir, branch: 'main', agent: 'Explore', text: 'two', byClaude: true })
  await add(io(), { ...owner, text: 'three', byClaude: false })
  await add(io(), { ...owner, session: 'nothex', text: 'four' })
  await add(io(), { ...owner, worktree: 'w', text: 'five #question' })
  await add(io(), { ...owner, worktree: 'v', text: 'five' })
  const lines = (await read(dir)).split('\n')
  assert.ok(lines.includes('- [ ] two (2026-01-01, branch: main, by: claude)'))
  assert.ok(lines.includes('- [ ] three (2026-01-01, branch: main, session: 1a2b3c4d)'))
  assert.ok(lines.includes('- [ ] four (2026-01-01, branch: main, by: claude)'))
  assert.ok(lines.includes('- [ ] five (2026-01-01, branch: main, session: 1a2b3c4d, agent: Explore, by: claude, tags: question)'))
})
