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

const VIEWER = { me: null, here: null, live: null, today: '2026-01-01' }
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
  const items = async (d) => (await list(nodeIo(), d, { viewer: VIEWER })).map((e) => e.item)
  assert.deepEqual(await items(dir), ['alpha (2026-01-01)'])
  const empty = await scratch()
  assert.deepEqual(await items(empty), [])
})

import { readFile, utimes, rmdir, access } from 'node:fs/promises'
import { add, fieldValue, worktreeName, HEADER as H, DATA_NOTE, MAX_LEN } from '../../hooks/store.js'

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

test('add: a comma or closing parenthesis in the branch is dropped, so the line still parses', async () => {
  const dir = await scratch()
  await add(io(), { root: dir, branch: 'feat(todo),x', session: '1a2b3c4d', text: 'odd branch', byClaude: false })
  const line = (await read(dir)).trimEnd().split('\n').at(-1)
  assert.equal(line, '- [ ] odd branch (2026-01-01, branch: feat(todox, session: 1a2b3c4d)')
  assert.equal(itemSession(line.slice(6)), '1a2b3c4d')
  await add(io(), { root: dir, branch: '),', text: 'no branch left', byClaude: false })
  assert.match(await read(dir), /- \[ \] no branch left \(2026-01-01\)\n$/)
})

test('fieldValue and worktreeName: one field value, whatever the name holds', () => {
  assert.equal(fieldValue('a,b)c\n'), 'abc')
  assert.equal(fieldValue(null), '')
  assert.equal(worktreeName('/repo/.claude/worktrees/w,t)'), 'wt')
  assert.equal(agentLabel('),'), 'subagent')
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
  assert.ok((await list(io(), dir, { viewer: VIEWER })).some((e) => e.item === 'odd (2026-01-03, tags: )'))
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

test('itemNotes: two identical open lines share the notes under either', () => {
  const content = `${H}- [ ] twin (2026-01-01)\n  - 2026-01-02: first\n- [ ] twin (2026-01-01)\n- [ ] pair (2026-01-01)\n- [ ] pair (2026-01-01)\n  - 2026-01-03: second\n`
  assert.deepEqual(itemNotes(content), {
    'twin (2026-01-01)': [{ date: '2026-01-02', text: 'first' }],
    'pair (2026-01-01)': [{ date: '2026-01-03', text: 'second' }],
  })
})

test('markUndone reopens a done line once; listWithOrder carries the notes', async () => {
  const dir = await scratch()
  await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), `${H}- [x] a (2026-01-01)\n  - 2026-01-02: n\n`)
  assert.equal(await markUndone(io(), dir, 'a (2026-01-01)'), true)
  assert.equal(await read(dir), `${H}- [ ] a (2026-01-01)\n  - 2026-01-02: n\n`)
  assert.equal(await markUndone(io(), dir, 'a (2026-01-01)'), false)
  const loaded = await listWithOrder(io(), dir, VIEWER)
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
import { liveWorktrees } from '../../hooks/store.js'

test('a failing git lists the item and writes nothing', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  const content = '# Todo\n\n- [ ] gone (2026-01-01, worktree: dead)\n'
  await writeFile(join(dir, '.todo/todo.md'), content)
  const failing = { ...io(), run: async (argv, init) => (argv.includes('worktree') ? { exitCode: 128, stdout: '', stderr: 'fatal' } : io().run(argv, init)) }
  assert.equal(await liveWorktrees(failing, dir), null)
  assert.deepEqual((await list(failing, dir, { viewer: VIEWER })).map((e) => e.item), ['gone (2026-01-01, worktree: dead)'])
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

// done mode.
import { closeByText, doneText, restamp, OTHER_NOTE } from '../../hooks/store.js'

test('modeOf selects done only with text after it', () => {
  assert.equal(modeOf('done fix login'), 'done')
  assert.equal(modeOf('Done  fix login'), 'done')
  assert.equal(modeOf('done'), 'add')
  assert.equal(doneText('done   Fix Login'), 'Fix Login')
})

const DONE_FILE = '# Todo\n\n- [ ] Fix login (2026-01-01, branch: a, worktree: a)\n  - 2026-01-01: n\n- [ ] other (2026-01-01, worktree: b)\n- [ ] repo item (2026-01-01, tags: question)\n'
const DONE_VIEWER = { me: null, here: 'a', live: null, today: '2026-01-01' }

test('closeByText by claude marks the item done with a note', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), DONE_FILE)
  assert.equal(await closeByText(io(), { root: dir, viewer: DONE_VIEWER, text: 'fix LOGIN', byClaude: true }), `TODO_DONE: Fix login\n${DATA_NOTE}`)
  assert.equal(await read(dir), '# Todo\n\n- [x] Fix login (2026-01-01, branch: a, worktree: a)\n  - 2026-01-01: n\n  - 2026-01-01: done by claude\n- [ ] other (2026-01-01, worktree: b)\n- [ ] repo item (2026-01-01, tags: question)\n')
})

test('closeByText by the user adds no note', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), DONE_FILE)
  await closeByText(io(), { root: dir, viewer: { ...DONE_VIEWER, here: null }, text: 'repo item', byClaude: false })
  assert.match(await read(dir), /- \[x\] repo item \(2026-01-01, tags: question\)\n$/)
})

test('closeByText with no match fails and writes nothing', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), DONE_FILE)
  assert.equal(await closeByText(io(), { root: dir, viewer: DONE_VIEWER, text: 'nope', byClaude: true }), 'TODO_FAILED: no open item matches: nope')
  assert.equal(await read(dir), DONE_FILE)
})

test('closeByText on a missing file fails without creating it', async () => {
  const dir = await scratch()
  assert.equal(await closeByText(io(), { root: dir, viewer: DONE_VIEWER, text: 'x', byClaude: false }), 'TODO_FAILED: no open item matches: x')
  await assert.rejects(access(join(dir, '.todo/todo.md')))
})

test('closeByText by claude closes an item of another worktree and session, and says so', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), '# Todo\n\n- [ ] other (2026-01-01, worktree: b, session: aaaaaaaa)\n')
  const viewer = { me: 'bbbbbbbb', here: 'a', live: new Set(['a', 'b']), today: '2026-01-01' }
  assert.equal(await closeByText(io(), { root: dir, viewer, text: 'other', byClaude: true }), `TODO_DONE: other\n${OTHER_NOTE}\n${DATA_NOTE}`)
  assert.equal(await read(dir), '# Todo\n\n- [x] other (2026-01-01, worktree: b, session: aaaaaaaa)\n  - 2026-01-01: done by claude, session bbbbbbbb\n')
})

test('closeByText by claude without a session id of its own notes only done by claude', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), '# Todo\n\n- [ ] other (2026-01-01, session: aaaaaaaa)\n')
  assert.equal(await closeByText(io(), { root: dir, viewer: DONE_VIEWER, text: 'other', byClaude: true }), `TODO_DONE: other\n${OTHER_NOTE}\n${DATA_NOTE}`)
  assert.equal(await read(dir), '# Todo\n\n- [x] other (2026-01-01, session: aaaaaaaa)\n  - 2026-01-01: done by claude\n')
})

test('closeByText closes an item whose label is forgotten', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  await writeFile(join(dir, '.todo/todo.md'), '# Todo\n\n- [ ] old (2026-01-01, session: aaaaaaaa)\n')
  const viewer = { me: 'bbbbbbbb', here: null, live: null, today: '2026-03-01' }
  assert.equal(await closeByText(io(), { root: dir, viewer, text: 'old', byClaude: false }), `TODO_DONE: old\n${DATA_NOTE}`)
  assert.equal(await read(dir), '# Todo\n\n- [x] old (2026-01-01, session: aaaaaaaa)\n')
})

test('closeByText by the user closes an item of another worktree with no note and no warning', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo')); await writeFile(join(dir, '.todo/todo.md'), DONE_FILE)
  assert.equal(await closeByText(io(), { root: dir, viewer: DONE_VIEWER, text: 'other', byClaude: false }), `TODO_DONE: other\n${DATA_NOTE}`)
  assert.match(await read(dir), /- \[x\] other \(2026-01-01, worktree: b\)\n- \[ \] repo item/)
})

test('closeByText closes my item before an unowned one of the same text', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  const file = '# Todo\n\n- [ ] same (2026-01-01, branch: x)\n- [ ] same (2026-01-01, session: aaaaaaaa)\n'
  await writeFile(join(dir, '.todo/todo.md'), file)
  const viewer = { me: 'aaaaaaaa', here: null, live: null, today: '2026-01-01' }
  assert.equal(await closeByText(io(), { root: dir, viewer, text: 'same', byClaude: true }), `TODO_DONE: same\n${DATA_NOTE}`)
  assert.equal(await read(dir), '# Todo\n\n- [ ] same (2026-01-01, branch: x)\n- [x] same (2026-01-01, session: aaaaaaaa)\n  - 2026-01-01: done by claude\n')
})

test('restamp moves the open lines of one session to another and nothing else', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  const file = '# Todo\n\n- [ ] a (2026-01-01, worktree: w, session: aaaaaaaa, agent: Explore, by: claude, tags: t)\n  - 2026-01-01: n\n- [x] b (2026-01-01, session: aaaaaaaa)\n- [ ] c (2026-01-01, session: aaaaaaaa)\n- [ ] says session: aaaaaaaa (2026-01-01, session: cccccccc)\n- [ ] d (2026-01-01)\n'
  await writeFile(join(dir, '.todo/todo.md'), file)
  assert.equal(await restamp(io(), dir, 'aaaaaaaa', 'bbbbbbbb'), 2)
  assert.equal(await read(dir), file.replace('worktree: w, session: aaaaaaaa', 'worktree: w, session: bbbbbbbb').replace('- [ ] c (2026-01-01, session: aaaaaaaa)', '- [ ] c (2026-01-01, session: bbbbbbbb)'))
})

test('restamp writes nothing for a null or equal id or when nothing matches', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  const file = '# Todo\n\n- [ ] a (2026-01-01, session: aaaaaaaa)\n'
  await writeFile(join(dir, '.todo/todo.md'), file)
  const writes = []
  const spy = { ...io(), write: async (path, text) => { writes.push(path); return io().write(path, text) } }
  assert.equal(await restamp(spy, dir, null, 'bbbbbbbb'), 0)
  assert.equal(await restamp(spy, dir, 'aaaaaaaa', null), 0)
  assert.equal(await restamp(spy, dir, 'aaaaaaaa', 'aaaaaaaa'), 0)
  assert.equal(await restamp(spy, dir, 'cccccccc', 'bbbbbbbb'), 0)
  assert.deepEqual(writes, [])
  assert.equal(await read(dir), file)
})

test('restamp with a non-hex id returns 0 and writes nothing', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo'))
  const file = '# Todo\n\n- [ ] a (2026-01-01, session: aaaaaaaa)\n'
  await writeFile(join(dir, '.todo/todo.md'), file)
  const writes = []
  const spy = { ...io(), write: async (path, text) => { writes.push(path); return io().write(path, text) } }
  assert.equal(await restamp(spy, dir, 'aaaaaaaa', 'XYZ'), 0)
  assert.equal(await restamp(spy, dir, 'XYZ', 'bbbbbbbb'), 0)
  assert.deepEqual(writes, [])
  assert.equal(await read(dir), file)
})

test('restamp under a held lock refuses and leaves the file unchanged', async () => {
  const dir = await scratch(); await mkdir(join(dir, '.todo/.lock'), { recursive: true })
  const file = '# Todo\n\n- [ ] a (2026-01-01, session: aaaaaaaa)\n'
  await writeFile(join(dir, '.todo/todo.md'), file)
  await assert.rejects(restamp(io(), dir, 'aaaaaaaa', 'bbbbbbbb'), (e) => e instanceof Refused)
  assert.equal(await read(dir), file)
  await rmdir(join(dir, '.todo/.lock'))
})

test('restamp on a missing file returns 0 and creates nothing', async () => {
  const dir = await scratch()
  assert.equal(await restamp(io(), dir, 'aaaaaaaa', 'bbbbbbbb'), 0)
  await assert.rejects(access(join(dir, '.todo')))
})

test('a removed worktree named like the main checkout is not live', async () => {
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
  assert.equal(agentLabel('Ex\r\nplore'), 'Explore')
  assert.equal(agentLabel('\n'), 'subagent')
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

// Ownership label and the shared view.
import { ownerOf, originOf, lastActivity, viewItems, formatList, viewerOf, STALE_DAYS, SESSION_ID } from '../../hooks/store.js'

const viewer = { me: 'aaaaaaaa', here: 'w', live: new Set(['w', 'v', 'w2']), today: '2026-12-07' }
const own = (line, notes = []) => ownerOf(line, notes, viewer)

test('STALE_DAYS is 14 and SESSION_ID is the one 8-hex rule', () => {
  assert.equal(STALE_DAYS, 14)
  assert.ok(SESSION_ID.test('1a2b3c4d'))
  assert.ok(!SESSION_ID.test('1A2B3C4D') && !SESSION_ID.test('1a2b3c4d5'))
})

test('ownerOf follows the label table row by row', () => {
  assert.deepEqual(own('a (2026-01-01, session: aaaaaaaa)'), { label: 'mine', reason: null })
  assert.equal(own('a (2026-12-01, session: aaaaaaaa, agent: Explore, by: claude)').label, 'agent')
  assert.deepEqual(own('a (2026-12-06, worktree: gone, session: bbbbbbbb)'), { label: 'forgotten', reason: 'worktree removed' })
  assert.deepEqual(own('a (2026-11-22, session: bbbbbbbb)'), { label: 'forgotten', reason: 'idle 15 days' })
  assert.equal(own('a (2026-11-23, session: bbbbbbbb)').label, 'other')
  assert.equal(own('a (2026-10-01)', [{ date: '2026-12-05', text: 'n' }]).label, 'other')
  assert.equal(ownerOf('a (2026-12-06, worktree: gone)', [], { ...viewer, live: null }).label, 'other')
  assert.equal(own('a (2026-13-40)').label, 'other')
  assert.equal(own('a (2027-01-01)').label, 'other')
  assert.equal(own('no metadata at all').label, 'other')
  assert.equal(own('a (2026-01-01, session: bbbbbbbb, branch: main)').label, 'other')
  assert.equal(ownerOf('a (2026-12-07, session: aaaaaaaa)', [], { ...viewer, me: null }).label, 'other')
})

test('a worktree that is live keeps the item with its owner, and my removed-worktree item stays mine', () => {
  assert.equal(own('a (2026-12-06, worktree: w, session: bbbbbbbb)').label, 'other')
  assert.equal(own('a (2026-12-06, worktree: gone, session: aaaaaaaa)').label, 'mine')
})

test('lastActivity is the later of the date and the newest dated note', () => {
  assert.equal(lastActivity('a (2026-01-01)', []), '2026-01-01')
  assert.equal(lastActivity('a (2026-01-01)', [{ date: '2026-02-01', text: 'x' }, { date: null, text: 'y' }, { date: '2026-01-15', text: 'z' }]), '2026-02-01')
  assert.equal(lastActivity('a (2026-03-01)', [{ date: '2026-02-01', text: 'x' }]), '2026-03-01')
  assert.equal(lastActivity('a (2026-13-40)', []), null)
  assert.equal(lastActivity('no metadata', []), null)
})

test('originOf names the worktree, the session or the reason', () => {
  assert.equal(originOf('a (2026-12-07, session: aaaaaaaa)', own('a (2026-12-07, session: aaaaaaaa)')), null)
  const sub = 'a (2026-12-07, session: aaaaaaaa, agent: Explore)'
  assert.equal(originOf(sub, own(sub)), 'Explore')
  const wt = 'a (2026-12-07, worktree: w2, session: bbbbbbbb)'
  assert.equal(originOf(wt, own(wt)), 'worktree w2')
  const ses = 'a (2026-12-07, session: bbbbbbbb)'
  assert.equal(originOf(ses, own(ses)), 'session bbbbbbbb')
  assert.equal(originOf('a (2026-12-07)', own('a (2026-12-07)')), 'unknown session')
  const old = 'a (2026-10-01)'
  assert.equal(originOf(old, own(old)), 'idle 67 days')
})

const FILE = [
  'o1 (2026-12-01, session: cccccccc)',
  'f1 (2026-10-01, session: dddddddd)',
  'x1 (2026-12-06, worktree: v, session: bbbbbbbb)',
  'm1 (2026-12-07, session: aaaaaaaa)',
  'x2 (2026-12-06, worktree: w, session: eeeeeeee)',
  's1 (2026-12-07, session: aaaaaaaa, agent: Explore, by: claude)',
  'm2 (2026-11-01, session: aaaaaaaa, tags: t)',
]

test('viewItems orders mine, subagents, other (own worktree first), forgotten', () => {
  const entries = viewItems(FILE, {}, viewer)
  assert.deepEqual(entries.map((e) => e.item.split(' ')[0]), ['m1', 'm2', 's1', 'x2', 'o1', 'x1', 'f1'])
  assert.deepEqual(entries.map((e) => e.label), ['mine', 'mine', 'agent', 'other', 'other', 'other', 'forgotten'])
  assert.equal(entries[6].reason, 'idle 67 days')
})

test('viewItems in the main checkout puts items without a worktree first among other sessions', () => {
  const items = ['b (2026-12-06, worktree: v, session: bbbbbbbb)', 'r (2026-12-06, session: cccccccc)']
  const entries = viewItems(items, {}, { ...viewer, here: null })
  assert.deepEqual(entries.map((e) => e.item[0]), ['r', 'b'])
})

test('viewItems reads each item its own notes', () => {
  const items = ['n (2026-10-01, session: bbbbbbbb)', 'q (2026-10-01, session: bbbbbbbb)']
  const entries = viewItems(items, { [items[0]]: [{ date: '2026-12-05', text: 'x' }] }, viewer)
  assert.deepEqual(entries.map((e) => e.label), ['other', 'forgotten'])
})

test('a session in worktree w sees a worktree w item of another session first among the others', () => {
  const items = ['x (2026-12-06, session: bbbbbbbb)', 'y (2026-12-06, worktree: w, session: aaaaaaaa)']
  const entries = viewItems(items, {}, { ...viewer, me: 'cccccccc' })
  assert.deepEqual(entries.map((e) => e.item[0]), ['y', 'x'])
})

test('formatList: the spec example, all-mine, and empty', () => {
  const items = [
    'fix flaky login test (2026-12-07, session: aaaaaaaa)',
    'retry helper swallows errors (2026-12-07, session: aaaaaaaa, agent: Explore)',
    'rename config key (2026-12-07, session: 9f8e7d6c)',
    'check pagination (2026-12-07, worktree: open-google-doc, session: 7a7a7a7a)',
    'update README badges (2026-10-14, session: 1b1b1b1b)',
  ]
  const text = formatList(viewItems(items, {}, { ...viewer, here: null, live: new Set(['w', 'open-google-doc']) }))
  assert.equal(text, [
    'Mine', '1. fix flaky login test',
    'My subagents', '2. retry helper swallows errors (Explore)',
    'Other sessions', '3. rename config key (session 9f8e7d6c)', '4. check pagination (worktree open-google-doc)',
    'Forgotten', '5. update README badges (idle 54 days)',
  ].join('\n'))
  const mine = ['a (2026-01-01, session: aaaaaaaa)', 'b (2026-12-07, session: aaaaaaaa, tags: t, u)']
  assert.equal(formatList(viewItems(mine, {}, viewer)), '1. a\n2. b #t #u')
  assert.equal(formatList([]), 'Todo list is empty.')
})

test('viewerOf reads the live worktrees and today from io', async () => {
  const dir = await scratch(); repoWithWorktree(dir, 'live')
  const v = await viewerOf(nodeIo({ today: '2026-12-07' }), dir, { me: 'aaaaaaaa', here: 'live' })
  assert.deepEqual([v.me, v.here, v.today, [...v.live]], ['aaaaaaaa', 'live', '2026-12-07', ['live']])
  const failing = { ...io(), run: async () => ({ exitCode: 128, stdout: '', stderr: '' }) }
  assert.equal((await viewerOf(failing, dir, { me: null, here: null })).live, null)
})

test('list filters by tag inside the view; list and listWithOrder never write', async () => {
  const dir = await scratch(); repoWithWorktree(dir, 'live'); await mkdir(join(dir, '.todo'))
  const content = '# Todo\n\n- [ ] r (2026-12-06, session: bbbbbbbb, tags: t)\n- [ ] gone (2026-12-06, worktree: dead, session: bbbbbbbb, tags: t)\n- [ ] u (2026-12-06, session: aaaaaaaa)\n  - 2026-12-06: n\n'
  await writeFile(join(dir, '.todo/todo.md'), content)
  const v = await viewerOf(nodeIo({ today: '2026-12-07' }), dir, { me: 'aaaaaaaa', here: null })
  const entries = await list(io(), dir, { tag: 't', viewer: v })
  assert.deepEqual(entries.map((e) => [e.item.split(' ')[0], e.label, e.reason]), [['r', 'other', null], ['gone', 'forgotten', 'worktree removed']])
  const loaded = await listWithOrder(io(), dir, v)
  assert.deepEqual(loaded.entries.map((e) => e.label), ['mine', 'other', 'forgotten'])
  assert.deepEqual(loaded.order, ['t'])
  assert.deepEqual(loaded.notes['u (2026-12-06, session: aaaaaaaa)'], [{ date: '2026-12-06', text: 'n' }])
  assert.equal(await read(dir), content)
})
