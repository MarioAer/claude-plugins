import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localDate } from '../../hooks/io.js'
import * as store from '../../hooks/store.js'
import { nodeIo } from './node-io.mjs'

// The labels exist twice: store.viewItems (the mod, the list, the pane) and hooks/session-start.sh (the
// reminder). The same todo.md, read by both for the same session, must give the same texts in the same order.
const HOOK = join(import.meta.dirname, '../../hooks/session-start.sh')
const ME = '1a2b3c4d'
const OTHER = '9f8e7d6c'
const TODAY = localDate(new Date())

const FILE = [
  '# Todo', '',
  `- [ ] other main (${TODAY}, session: ${OTHER})`,
  `- [ ] gone one (${TODAY}, worktree: dead, session: ${OTHER})`,
  `- [ ] mine one (${TODAY}, branch: a, worktree: a, session: ${ME}, by: claude)`,
  `- [ ] their b (${TODAY}, worktree: b, session: ${OTHER})`,
  `- [ ] their odd (${TODAY}, worktree: cd, session: ${OTHER})`,   // the worktree's folder is "c,d)"
  `- [ ] sub work (${TODAY}, session: ${ME}, agent: Explore, by: claude)`,
  `- [ ] their a (${TODAY}, worktree: a, session: ${OTHER}, tags: x)`,
  `- [ ] stale one (2020-01-01, session: ${OTHER})`,
  '- [ ] noted one (2020-01-01)',
  `  - ${TODAY}: still on it`,
  `- [ ] unowned (${TODAY})`,
  `- [x] closed (${TODAY}, worktree: a, session: ${ME})`,
  '',
].join('\n')

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' })

const work = realpathSync(mkdtempSync(join(tmpdir(), 'todo-agree-')))
const repo = join(work, 'repo')
mkdirSync(repo)
git(repo, 'init', '-q', '-b', 'main')
git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
git(repo, 'worktree', 'add', '-q', '-b', 'a', join(repo, '.claude/worktrees/a'))
git(repo, 'worktree', 'add', '-q', '-b', 'b', join(repo, '.claude/worktrees/b'))
git(repo, 'worktree', 'add', '-q', '-b', 'c', join(repo, '.claude/worktrees/c,d)'))
mkdirSync(join(repo, '.todo'))
writeFileSync(join(repo, '.todo/todo.md'), FILE)
test.after(() => rmSync(work, { recursive: true, force: true }))

// The reminder the bash hook prints for a compact in `cwd`, from "Open todo items:" on.
function reminder(cwd) {
  const input = JSON.stringify({ session_id: `${ME}-0000-4000-8000-000000000000`, hook_event_name: 'SessionStart', source: 'compact', cwd })
  const out = execFileSync('bash', [HOOK], { input, encoding: 'utf8' })
  return JSON.parse(out).hookSpecificOutput.additionalContext.match(/Open todo items.*/)[0]
}

// The same reminder from the store's view: yours (mine, then subagents'), other sessions, forgotten counted.
async function fromStore(cwd) {
  const io = nodeIo({ today: TODAY })
  const located = await store.locate(io, cwd)
  const viewer = await store.viewerOf(io, located.root, { me: ME, here: located.worktree })
  const { entries } = await store.listWithOrder(io, located.root, viewer)
  const texts = (...labels) => entries.filter((e) => labels.includes(e.label)).map((e) => store.stripMeta(e.item))
  const yours = texts('mine', 'agent')
  const others = texts('other')
  const forgotten = entries.filter((e) => e.label === 'forgotten').length
  let n = 0
  const numbered = (list) => list.map((text) => ` ${++n}. ${text}`).join('')
  return `Open todo items: yours (${yours.length}):${numbered(yours)} Other sessions (${others.length}):${numbered(others)} Forgotten: ${forgotten}.`
}

const CASES = [
  ['a worktree', join(repo, '.claude/worktrees/a')],
  ['a worktree with a comma and a parenthesis in its name', join(repo, '.claude/worktrees/c,d)')],
  ['the main checkout', repo],
]
// Identical open lines: a fresh note under either keeps both from being forgotten, for both readers.
const TWINS = [
  '# Todo', '',
  `- [ ] own (${TODAY}, session: ${ME})`,
  '- [ ] twin (2020-01-01)',
  `  - ${TODAY}: the first has the note`,
  '- [ ] twin (2020-01-01)',
  '- [ ] pair (2020-01-02)',
  '- [ ] pair (2020-01-02)',
  `  - ${TODAY}: the second has the note`,
  '- [ ] idle twin (2020-01-03)',
  '- [ ] idle twin (2020-01-03)',
  '',
].join('\n')
const plain = join(work, 'plain')
mkdirSync(join(plain, '.todo'), { recursive: true })
git(plain, 'init', '-q', '-b', 'main')
git(plain, 'commit', '-q', '--allow-empty', '-m', 'init')
writeFileSync(join(plain, '.todo/todo.md'), TWINS)

test('the reminder and the store label identical open lines alike', async () => {
  const want = await fromStore(plain)
  assert.match(want, /yours \(1\): 1\. own Other sessions \(4\): 2\. twin 3\. twin 4\. pair 5\. pair Forgotten: 2\./)
  assert.equal(reminder(plain), want)
})

for (const [name, cwd] of CASES) {
  test(`the reminder and the store label every item alike in ${name}`, async () => {
    const want = await fromStore(cwd)
    assert.match(want, /yours \(2\): 1\. .* Other sessions \(6\): .* Forgotten: 2\./)   // the fixture reaches every label
    assert.equal(reminder(cwd), want)
  })
}
