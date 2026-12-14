// /mutedit diff, list and git: changes remembered from tool calls, listed, opened in Zed;
// ctrl+o draws the stock diff. Behaviour, broken input, control characters, speed.
import { test, describe, expect, mock } from 'claude-code/testing'
import { unapply, forget } from '../../plugin/hooks/register.js'

const STOCK = 'STOCK DRAWING'
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } }
type Answer = { exitCode: number; stdout?: string; stderr?: string } | undefined
type Git = (argv: string[], cwd?: string) => Answer
type World = { writes: Record<string, string>; runs: string[][]; reads: string[] }

// The host beneath the mod: the project folder /w, files, writes, commands run
// (git answered by `git`, else "not a repository"; zed exits 0 unless `zed` says otherwise)
function world(on: any, files: Record<string, string>, git: Git = () => undefined, zed: () => Answer | 'reject' = () => undefined): World {
  const w: World = { writes: {}, runs: [], reads: [] }
  on('session.start', async (_$: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', async (_$: any, e: any) => ({ value: { command: e.name } }))
  on('session.info', async () => ({ value: { scratchpadDir: '/s' } }))
  on('session.cwd', async () => ({ value: '/w' }))
  on('fs.read', async (_$: any, e: any) => {
    w.reads.push(e.path)
    if (e.path in files) return { value: files[e.path] }
    throw new Error('ENOENT')
  })
  on('fs.write', async (_$: any, e: any) => { w.writes[e.path] = e.text; return { value: undefined } })
  on('process.run', async (_$: any, e: any) => {
    w.runs.push([...e.argv])
    if (e.argv[0] === 'zed') {
      const z = zed()
      if (z === 'reject') throw new Error('spawn zed ENOENT')
      return { value: { stdout: '', stderr: '', ...(z ?? { exitCode: 0 }) } }
    }
    const a = git(e.argv.slice(1), e.init?.cwd)
    return { value: { stdout: '', stderr: '', ...(a ?? { exitCode: 128, stderr: 'not a git repository' }) } }
  })
  mock.store(on)
  return w
}
const start = ($: any) => $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
const cmd = async ($: any, args: string) => (await $.command.run({ command: 'mutedit', args, ...RUN })).text as string
// Every tool call of `tool` answered beneath the mod by `answer(input)`
const answers = (on: any, tool: string, answer: (e: any) => unknown) =>
  on('tool.call', { tool }, async (_$: any, e: any) => answer(e))
const ok = (result: unknown) => () => ({ result })
const zedRuns = (w: World) => w.runs.filter(r => r[0] === 'zed')
// The before and after the last zed call was handed
function opened(w: World) {
  const [a, b] = zedRuns(w).at(-1)!.slice(-2)
  return { a, b, before: w.writes[a], after: w.writes[b] }
}
// Several files opened as folders: the copies by their path in the folder
function folders(w: World) {
  const [a, b] = zedRuns(w).at(-1)!.slice(-2)
  const pick = (dir: string) => Object.fromEntries(Object.entries(w.writes).filter(([k]) => k.startsWith(dir + '/')).map(([k, v]) => [k.slice(dir.length + 1), v]))
  return { a, b, before: pick(a), after: pick(b) }
}
const hunk = (newStart: number, newLines: number, ...lines: string[]) => ({ oldStart: newStart, oldLines: 1, newStart, newLines, lines })
const bash = (diff: unknown) => ({ stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, bashEditDiff: diff })
const edit = (filePath: string, originalFile: unknown, structuredPatch: unknown = [hunk(1, 1, '-a', '+b')]) =>
  ({ filePath, oldString: 'a', newString: 'b', originalFile, structuredPatch, userModified: false, replaceAll: false })
async function call($: any, tool: string, extra: Record<string, unknown> = {}) {
  const input = tool === 'Bash' ? { command: 'x', ...extra } : tool === 'Write' ? { file_path: '/w/x', content: '', ...extra } : { file_path: '/w/x', old_string: 'a', new_string: 'b', ...extra }
  return $.tool.call({ tool, ...input }).catch(() => undefined)
}
const EMPTY = 'no changes remembered in this session yet'

describe('unapply', () => {
  const cases: [string, string, unknown[], string | null][] = [
    ['changed line and added end', 'a\nB\nc\nd\n', [hunk(2, 1, '-b', '+B'), { oldStart: 4, oldLines: 0, newStart: 4, newLines: 1, lines: ['+d'] }], 'a\nb\nc\n'],
    ['deleted line', 'a\nc', [{ oldStart: 2, oldLines: 1, newStart: 1, newLines: 0, lines: ['-b'] }], 'a\nb\nc'],
    ['deleted first line', 'b\n', [{ oldStart: 1, oldLines: 1, newStart: 0, newLines: 0, lines: ['-a'] }], 'a\nb\n'],
    ['context lines', 'x\ny\nNEW\nz\n', [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, lines: [' x', ' y', '+NEW', ' z'] }], 'x\ny\nz\n'],
    ['two hunks far apart', '1\n2\nX\n4\n5\n6\n7\nY\n', [hunk(3, 1, '-3', '+X'), hunk(8, 1, '-8', '+Y')], '1\n2\n3\n4\n5\n6\n7\n8\n'],
    ['all new', 'p\nq\n', [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: ['+p', '+q'] }], ''],
    ['all deleted', '', [{ oldStart: 1, oldLines: 2, newStart: 0, newLines: 0, lines: ['-p', '-q'] }], 'p\nq\n'],
    ['no newline marker', 'a\nb', [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' a', '-c', '\\ No newline at end of file', '+b', '\\ No newline at end of file'] }], 'a\nc'],
    ['CRLF lines kept', 'a\r\nB\r\n', [hunk(2, 1, '-b\r', '+B\r')], 'a\r\nb\r\n'],
    ['context does not match', 'a\nb\n', [hunk(1, 1, ' q')], null],
    ['added line does not match', 'a\n', [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ['+z'] }], null],
    ['hunk past the end', 'a\n', [hunk(9, 1, '+a')], null],
    ['hunks out of order', 'a\nb\nc\n', [hunk(3, 1, ' c'), hunk(1, 1, ' a')], null],
    ['unknown line kind', 'a', [hunk(1, 1, '?a')], null],
    ['no hunks', 'same', [], 'same'],
  ]
  for (const [name, after, hunks, want] of cases) {
    test(name, () => { expect(unapply(after, hunks as any)).toBe(want) })
  }
  const broken: [string, unknown, unknown][] = [
    ['text is null', null, []], ['text is a number', 5, []], ['hunks not a list', 'a', 'x'], ['hunk null', 'a', [null]],
    ['newStart missing', 'a', [{ newLines: 1, lines: [' a'] }]], ['newStart a string', 'a', [{ newStart: '1', newLines: 1, lines: [' a'] }]],
    ['newStart fractional', 'a', [{ newStart: 1.5, newLines: 1, lines: [' a'] }]], ['lines not a list', 'a', [{ newStart: 1, newLines: 1, lines: ' a' }]],
    ['a line not text', 'a', [{ newStart: 1, newLines: 1, lines: [7] }]], ['negative start', 'a', [{ newStart: -5, newLines: 1, lines: [' a'] }]],
  ]
  for (const [name, after, hunks] of broken) {
    test(`broken: ${name} gives null`, () => { expect(unapply(after as any, hunks as any)).toBe(null) })
  }
})

describe('remembered from tool calls', () => {
  test('nothing yet: list and diff say so, diff points to git', async ($, on) => {
    forget(); world(on, {}); await start($)
    expect(await cmd($, 'list')).toBe(EMPTY)
    expect(await cmd($, 'diff')).toBe("no changes remembered in this session yet (Claude Code's record missing, or none made); try /mutedit git")
  })

  test('Edit: before from the result, after read from the file right after the call', async ($, on) => {
    forget()
    const files = { '/w/src/a.ts': 'new\n' }
    const w = world(on, files)
    answers(on, 'Edit', ok(edit('/w/src/a.ts', 'old\n', [hunk(1, 1, '-old', '+new')])))
    await start($)
    await call($, 'Edit')
    files['/w/src/a.ts'] = 'changed later\n'
    expect(await cmd($, 'list')).toBe('1 · Edit · src/a.ts +1 −1')
    expect(await cmd($, 'diff')).toBe('opened in zed: Edit · src/a.ts +1 −1')
    const o = opened(w)
    expect([o.before, o.after]).toEqual(['old\n', 'new\n'])
    expect(zedRuns(w)[0].slice(0, 3)).toEqual(['zed', '--existing', '--diff'])
    expect(o.a).toMatch(/^\/s\/mutedit-diff\/\d+\/before\/src\/a\.ts$/)
    expect(o.b).toMatch(/^\/s\/mutedit-diff\/\d+\/after\/src\/a\.ts$/)
  })

  test('MultiEdit counts every hunk', async ($, on) => {
    forget(); world(on, { '/w/m.js': 'x' })
    answers(on, 'MultiEdit', ok(edit('/w/m.js', 'y', [hunk(1, 1, '-a', '+b'), hunk(5, 2, '+c', '+d', '-e')])))
    await start($)
    await call($, 'MultiEdit', { edits: [] })
    expect(await cmd($, 'list')).toBe('1 · MultiEdit · m.js +3 −2')
  })

  const writes: [string, unknown, string][] = [
    ['new file: +lines, empty before', { type: 'create', filePath: '/w/n.md', content: 'a\nb\n', structuredPatch: [], originalFile: null }, '1 · Write · n.md +2 −0'],
    ['over a file: patch counts', { type: 'update', filePath: '/w/n.md', content: 'b\n', structuredPatch: [hunk(1, 1, '-a', '+b')], originalFile: 'a\n' }, '1 · Write · n.md +1 −1'],
    ['same content: +0 −0', { type: 'update', filePath: '/w/n.md', content: 'a', structuredPatch: [], originalFile: 'a' }, '1 · Write · n.md +0 −0'],
    ['no patch stored: no counts', { type: 'update', filePath: '/w/n.md', content: 'b', structuredPatch: [], originalFile: 'a' }, '1 · Write · n.md'],
  ]
  for (const [name, result, want] of writes) {
    test(`Write, ${name}`, async ($, on) => {
      forget(); world(on, {}); answers(on, 'Write', ok(result)); await start($)
      await call($, 'Write')
      expect(await cmd($, 'list')).toBe(want)
    })
  }

  test('Write over a file too large for Claude Code: before from git', async ($, on) => {
    forget()
    const w = world(on, {}, argv => {
      if (argv[0] === 'diff') return { exitCode: 1 }
      if (argv.join(' ') === 'show HEAD:./big.json') return { exitCode: 0, stdout: 'OLD' }
    })
    answers(on, 'Write', ok({ type: 'update', filePath: '/w/big.json', content: 'NEW', structuredPatch: [], originalFile: null }))
    await start($)
    await call($, 'Write')
    await cmd($, 'diff')
    expect([opened(w).before, opened(w).after]).toEqual(['OLD', 'NEW'])
  })

  test('Bash: before rebuilt from the hunks; created, deleted; several files open as folders', async ($, on) => {
    forget()
    const w = world(on, { '/w/a.txt': 'one\nTWO\n', '/w/d/n.txt': 'x\n' })
    answers(on, 'Bash', ok(bash({ files: [
      { filePath: '/w/a.txt', hunks: [hunk(2, 1, '-two', '+TWO')] },
      { filePath: '/w/d/n.txt', hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: ['+x'] }], created: true },
      { filePath: '/w/gone', hunks: [{ oldStart: 1, oldLines: 2, newStart: 0, newLines: 0, lines: ['-p', '-q'] }], deleted: true },
    ], moreFiles: 0 })))
    await start($)
    await call($, 'Bash')
    expect(await cmd($, 'list')).toBe('1 · Bash · a.txt +1 −1, d/n.txt +1 −0, gone +0 −2')
    expect(await cmd($, 'diff')).toBe('opened in zed: Bash · a.txt +1 −1, d/n.txt +1 −0, gone +0 −2')
    const f = folders(w)
    expect(f.a.endsWith('/before') && f.b.endsWith('/after')).toBe(true)
    expect(f.before).toEqual({ 'a.txt': 'one\ntwo\n', 'd/n.txt': '', gone: 'p\nq\n' })
    expect(f.after).toEqual({ 'a.txt': 'one\nTWO\n', 'd/n.txt': 'x\n', gone: '' })
  })

  test('Bash: hunks that do not fit fall back to git; edited and committed in one command: before its last commit', async ($, on) => {
    forget()
    const w = world(on, { '/w/d/a.txt': 'new\n' }, (argv, cwd) => {
      expect(cwd).toBe('/w/d')
      if (argv[0] === 'diff') return { exitCode: 0 }
      if (argv[0] === 'log') return { exitCode: 0, stdout: 'abc123\n' }
      if (argv.join(' ') === 'show abc123^:./a.txt') return { exitCode: 0, stdout: 'old\n' }
    })
    answers(on, 'Bash', ok(bash({ files: [{ filePath: '/w/d/a.txt', hunks: [hunk(1, 1, '-zzz', '+nope')] }], moreFiles: 0 })))
    await start($)
    await call($, 'Bash')
    await cmd($, 'diff')
    expect(opened(w).before).toBe('old\n')
    expect(await cmd($, 'list')).toBe('1 · Bash · d/a.txt +1 −1')
  })

  test('Bash: committed as a new file: empty before', async ($, on) => {
    forget()
    const w = world(on, { '/w/n.txt': 'n' }, argv => {
      if (argv[0] === 'diff') return { exitCode: 0 }
      if (argv[0] === 'log') return { exitCode: 0, stdout: 'abc\n' }
      if (argv[0] === 'show') return { exitCode: 128, stderr: 'does not exist' }
    })
    answers(on, 'Bash', ok(bash({ files: [], moreFiles: 1, changedFiles: ['/w/n.txt'] })))
    await start($)
    await call($, 'Bash')
    await cmd($, 'diff')
    expect([opened(w).before, opened(w).after]).toEqual(['', 'n'])
  })

  test('Bash: file without hunks, uncommitted: before is HEAD, counts from changedLines', async ($, on) => {
    forget()
    const w = world(on, { '/w/big.json': 'B' }, argv => {
      if (argv[0] === 'diff') return { exitCode: 1 }
      if (argv.join(' ') === 'show HEAD:./big.json') return { exitCode: 0, stdout: 'A' }
    })
    answers(on, 'Bash', ok(bash({ files: [], moreFiles: 1, changedFiles: ['/w/big.json'], changedLines: [{ added: 40, removed: 12 }] })))
    await start($)
    await call($, 'Bash')
    expect(await cmd($, 'list')).toBe('1 · Bash · big.json +40 −12')
    await cmd($, 'diff')
    expect([opened(w).before, opened(w).after]).toEqual(['A', 'B'])
  })

  test('Bash: changedLines missing or broken: no counts', async ($, on) => {
    forget()
    world(on, { '/w/a': 'B', '/w/b': 'B', '/w/c': 'B' }, argv => (argv[0] === 'diff' ? { exitCode: 1 } : { exitCode: 0, stdout: 'A' }))
    answers(on, 'Bash', ok(bash({ files: [], moreFiles: 3, changedFiles: ['/w/a', '/w/b', '/w/c'], changedLines: [null, { added: -1, removed: 2 }] })))
    await start($)
    await call($, 'Bash')
    expect(await cmd($, 'list')).toBe('1 · Bash · a, b, c')
  })

  test('Bash: a file that can\'t be read, or outside git when needed, is left out', async ($, on) => {
    forget()
    world(on, { '/w/ok': 'y\n', '/w/nogit': 'z' })
    answers(on, 'Bash', ok(bash({ files: [
      { filePath: '/w/ok', hunks: [hunk(1, 1, '-x', '+y')] },
      { filePath: '/w/unreadable', hunks: [hunk(1, 1, '-x', '+y')] },
      { filePath: '/w/nogit', hunks: [hunk(1, 1, '-q', '+r')] },
    ], moreFiles: 0 })))
    await start($)
    await call($, 'Bash')
    expect(await cmd($, 'list')).toBe('1 · Bash · ok +1 −1')
  })

  test('Bash without Claude Code\'s record, or with none of its files usable: nothing remembered', async ($, on) => {
    forget(); world(on, { '/w/a': 'x' })
    answers(on, 'Bash', e => ({ result: e.command === 'plain' ? bash(undefined) : bash({ files: [{ filePath: '/w/a', hunks: [hunk(1, 1, '-q', '+r')] }], moreFiles: 0 }) }))
    await start($)
    await call($, 'Bash', { command: 'plain' })
    await call($, 'Bash', { command: 'no git' })
    expect(await cmd($, 'list')).toBe(EMPTY)
  })

  test('staged, errored and refused calls are not remembered', async ($, on) => {
    forget(); world(on, { '/w/a': 'x' })
    answers(on, 'Edit', e =>
      e.file_path === '/w/staged' ? { result: { ...edit('/w/a', 'y'), staged: true } }
        : e.file_path === '/w/err' ? { result: edit('/w/a', 'y'), isError: true }
          : { deny: 'no' })
    await start($)
    for (const f of ['/w/staged', '/w/err', '/w/deny']) await call($, 'Edit', { file_path: f })
    expect(await cmd($, 'list')).toBe(EMPTY)
  })

  test('the tool result reaches the model unchanged', async ($, on) => {
    forget(); world(on, { '/w/a': 'b' })
    const result = edit('/w/a', 'a')
    answers(on, 'Edit', ok(result))
    await start($)
    const got = await call($, 'Edit')
    expect(got.result).toEqual(result)
  })
})

describe('list', () => {
  test('numbered newest first; keeps the last 30', async ($, on) => {
    forget()
    const files: Record<string, string> = {}
    for (let i = 1; i <= 32; i++) files[`/w/f${i}`] = `${i}`
    const w = world(on, files)
    answers(on, 'Edit', e => ({ result: edit(e.file_path, '') }))
    await start($)
    for (let i = 1; i <= 32; i++) await call($, 'Edit', { file_path: `/w/f${i}` })
    const list = (await cmd($, 'list')).split('\n')
    expect(list.length).toBe(30)
    expect(list[0]).toBe('1 · Edit · f32 +1 −1')
    expect(list[29]).toBe('30 · Edit · f3 +1 −1')
    await cmd($, 'diff 3')
    expect(opened(w).after).toBe('30')
  })

  test('relative inside the project only; outside it the full path', async ($, on) => {
    forget()
    world(on, { '/w/sub/a': 'x', '/elsewhere/b': 'x', '/w2/c': 'x' })
    answers(on, 'Edit', e => ({ result: edit(e.file_path, '') }))
    await start($)
    for (const f of ['/w/sub/a', '/elsewhere/b', '/w2/c']) await call($, 'Edit', { file_path: f })
    expect(await cmd($, 'list')).toBe('1 · Edit · /w2/c +1 −1\n2 · Edit · /elsewhere/b +1 −1\n3 · Edit · sub/a +1 −1')
  })

  test('paths with . or .. segments stay full, also in the diff folders', async ($, on) => {
    forget()
    // the host resolves . and .. when it reads: the file is found under its real path
    const w = world(on, { '/w/../etc/x': 'n', '/etc/x': 'n', '/w/./y': 'n', '/w/y': 'n' })
    answers(on, 'Edit', e => ({ result: edit(e.file_path, 'o') }))
    await start($)
    await call($, 'Edit', { file_path: '/w/../etc/x' })
    await call($, 'Edit', { file_path: '/w/./y' })
    expect(await cmd($, 'list')).toBe('1 · Edit · /w/./y +1 −1\n2 · Edit · /w/../etc/x +1 −1')
    await cmd($, 'diff 2')
    expect(opened(w).a).toMatch(/\/before\/x$/)
    for (const path of Object.keys(w.writes)) expect(path.split('/')).not.toContain('..')
  })
})

describe('diff', () => {
  test('one file outside the project: copies named by the file name', async ($, on) => {
    forget()
    const w = world(on, {})
    answers(on, 'Write', ok({ type: 'create', filePath: '/elsewhere/n.md', content: 'hi\n', structuredPatch: [], originalFile: null }))
    await start($)
    await call($, 'Write')
    expect(await cmd($, 'diff 1')).toBe('opened in zed: Write · /elsewhere/n.md +1 −0')
    const o = opened(w)
    expect([o.before, o.after]).toEqual(['', 'hi\n'])
    expect(o.b.endsWith('/after/n.md')).toBe(true)
  })

  test('two files of one name from outside the project both kept', async ($, on) => {
    forget()
    const w = world(on, { '/p/x/a.txt': '1\n', '/q/y/a.txt': '2\n' })
    answers(on, 'Bash', ok(bash({ files: [{ filePath: '/p/x/a.txt', hunks: [hunk(1, 1, '-0', '+1')] }, { filePath: '/q/y/a.txt', hunks: [hunk(1, 1, '-0', '+2')] }], moreFiles: 0 })))
    await start($)
    await call($, 'Bash')
    await cmd($, 'diff')
    expect(folders(w).after).toEqual({ 'a.txt': '1\n', '2-a.txt': '2\n' })
  })

  const refused: [string, string][] = [
    ['diff 2', 'no change 2: 1 to 1, see /mutedit list'],
    ['diff 0', 'no change 0: 1 to 1, see /mutedit list'],
    ['diff -1', 'no change -1: 1 to 1, see /mutedit list'],
    ['diff x', 'no change x: 1 to 1, see /mutedit list'],
    ['diff 1.5', 'no change 1.5: 1 to 1, see /mutedit list'],
    ['diff 99999999999999999999', 'no change 100000000000000000000: 1 to 1, see /mutedit list'],
  ]
  for (const [args, want] of refused) {
    test(`/mutedit ${args}: refused, nothing opened`, async ($, on) => {
      forget()
      const w = world(on, { '/w/a': 'x' })
      answers(on, 'Edit', ok(edit('/w/a', 'y')))
      await start($)
      await call($, 'Edit')
      expect(await cmd($, args)).toBe(want)
      expect(zedRuns(w)).toEqual([])
    })
  }

  test('upper case and spaces: /mutedit " DIFF  1 " works', async ($, on) => {
    forget(); const w = world(on, { '/w/a': 'x' }); answers(on, 'Edit', ok(edit('/w/a', 'y'))); await start($)
    await call($, 'Edit')
    expect(await cmd($, ' DIFF  1 ')).toBe('opened in zed: Edit · a +1 −1')
    expect(zedRuns(w).length).toBe(1)
  })

  test('/mutedit diff 1 2: unknown', async ($, on) => {
    forget(); world(on, {}); await start($)
    expect(await cmd($, 'diff 1 2')).toBe("unknown 'diff 1 2', use /mutedit on|off|diff [n]|list|git")
  })

  const failures: [string, () => Answer | 'reject', string][] = [
    ['zed exits non-zero', () => ({ exitCode: 1, stderr: 'zed: no window\n' }), 'zed --existing --diff failed: zed: no window'],
    ['zed exits without a message', () => ({ exitCode: 3 }), 'zed --existing --diff failed: exit 3'],
    ['zed not started', () => 'reject', 'zed --existing --diff failed: no implementation for process.run'],
    ['message escaped and cut', () => ({ exitCode: 1, stderr: '\x1b[31m' + 'e'.repeat(5000) }), 'zed --existing --diff failed: \\x1b[31m' + 'e'.repeat(295)],
  ]
  for (const [name, zed, want] of failures) {
    test(`${name}: reported`, async ($, on) => {
      forget(); world(on, { '/w/a': 'x' }, undefined, zed); answers(on, 'Edit', ok(edit('/w/a', 'y'))); await start($)
      await call($, 'Edit')
      expect(await cmd($, 'diff')).toBe(want)
    })
  }
})

describe('git', () => {
  const repo = (map: Record<string, Answer>): Git => (argv, cwd) => {
    const c = argv.join(' ')
    if (c === 'rev-parse --show-toplevel') return { exitCode: 0, stdout: '/r\n' }
    expect(cwd).toBe('/r')
    return map[c]
  }

  test('uncommitted changes against HEAD, a new file empty before; folders as in the repository', async ($, on) => {
    forget()
    const w = world(on, { '/r/d/a.txt': 'now' }, repo({
      'diff --name-only HEAD -z': { exitCode: 0, stdout: 'd/a.txt\0new.txt\0' },
      'show HEAD:d/a.txt': { exitCode: 0, stdout: 'then' },
      'show HEAD:new.txt': { exitCode: 128 },
    }))
    await start($)
    expect(await cmd($, 'git')).toBe('opened in zed: uncommitted changes, 2 files')
    const f = folders(w)
    expect(f.before).toEqual({ 'd/a.txt': 'then', 'new.txt': '' })
    expect(f.after).toEqual({ 'd/a.txt': 'now', 'new.txt': '' })
  })

  test('nothing uncommitted: the last commit', async ($, on) => {
    forget()
    const w = world(on, {}, repo({
      'diff --name-only HEAD -z': { exitCode: 0, stdout: '' },
      'diff --name-only HEAD^ HEAD -z': { exitCode: 0, stdout: 'x.md\0' },
      'show HEAD^:x.md': { exitCode: 0, stdout: 'v1' },
      'show HEAD:x.md': { exitCode: 0, stdout: 'v2' },
    }))
    await start($)
    expect(await cmd($, 'git')).toBe('opened in zed: the last commit, 1 file')
    expect([opened(w).before, opened(w).after]).toEqual(['v1', 'v2'])
  })

  test('names with spaces, quotes and umlauts arrive whole (-z)', async ($, on) => {
    forget()
    const name = 'a "b" ä c.txt'
    const w = world(on, { [`/r/${name}`]: 'now' }, repo({
      'diff --name-only HEAD -z': { exitCode: 0, stdout: `${name}\0` },
      [`show HEAD:${name}`]: { exitCode: 0, stdout: 'then' },
    }))
    await start($)
    await cmd($, 'git')
    expect([opened(w).before, opened(w).after]).toEqual(['then', 'now'])
  })

  test('nothing at all: a repository without commits', async ($, on) => {
    forget(); world(on, {}, repo({})); await start($)
    expect(await cmd($, 'git')).toBe('nothing to show: no uncommitted changes and no last commit')
  })

  test('outside git', async ($, on) => {
    forget(); world(on, {}); await start($)
    expect(await cmd($, 'git')).toBe('not in a git repository')
  })
})

describe('control characters never reach the screen', () => {
  const paths = ['/w/esc\x1b[31mred.txt', '/w/line\nbreak.txt', '/w/evil‮cod.sh', '/w/zw​sp x.txt', '/abs/\x07bell']
  const want = ['esc\\x1b[31mred.txt', 'line\\nbreak.txt', 'evil\\u202ecod.sh', 'zw\\u200bsp\\u2028x.txt', '/abs/\\x07bell']
  for (const [i, path] of paths.entries()) {
    test(`list and diff: ${JSON.stringify(path)}`, async ($, on) => {
      forget(); world(on, { [path]: 'x' }); answers(on, 'Edit', ok(edit(path, 'y'))); await start($)
      await call($, 'Edit')
      expect(await cmd($, 'list')).toBe(`1 · Edit · ${want[i]} +1 −1`)
      expect(await cmd($, 'diff')).toBe(`opened in zed: Edit · ${want[i]} +1 −1`)
    })
  }
})

describe('broken results: no throw, nothing remembered', () => {
  const results: [string, string, unknown][] = [
    ['Edit', 'result null', null],
    ['Edit', 'result a string', 'x'],
    ['Edit', 'filePath a number', { filePath: 5, originalFile: 'a' }],
    ['Edit', 'no original, outside git', { filePath: '/w/a', originalFile: null }],
    ['Edit', 'file gone', { filePath: '/w/missing', originalFile: 'a' }],
    ['Write', 'content missing', { type: 'create', filePath: '/w/a' }],
    ['Write', 'update, no original, outside git', { type: 'update', filePath: '/w/a', content: 'x', originalFile: null, structuredPatch: [] }],
    ['Bash', 'bashEditDiff null', bash(null)],
    ['Bash', 'bashEditDiff a string', bash('x')],
    ['Bash', 'files not a list', bash({ files: 'x', moreFiles: 0 })],
    ['Bash', 'files of junk', bash({ files: [null, 5, 'x', { filePath: 7 }], moreFiles: 0 })],
    ['Bash', 'changedFiles of junk', bash({ files: [], moreFiles: 2, changedFiles: [null, 3] })],
    ['Bash', 'unavailable', bash({ files: [], moreFiles: 0, unavailable: true })],
  ]
  for (const [tool, name, result] of results) {
    test(`${tool}: ${name}`, async ($, on) => {
      forget(); world(on, { '/w/a': 'x' }); answers(on, tool, ok(result)); await start($)
      await call($, tool)
      expect(await cmd($, 'list')).toBe(EMPTY)
    })
  }

  test('the host failing (writes, info, cwd): reported, not thrown', async ($, on) => {
    forget()
    on('session.start', async (_$: any, e: any) => ({ cwd: e.cwd }))
    on('command.register', async (_$: any, e: any) => ({ value: { command: e.name } }))
    on('session.info', async () => { throw new Error('no info') })
    on('session.cwd', async () => { throw new Error('no cwd') })
    on('fs.read', async () => ({ value: 'after' }))
    on('fs.write', async () => { throw new Error('disk full') })
    on('process.run', async () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
    mock.store(on)
    answers(on, 'Edit', ok(edit('/w/a', 'before')))
    await start($)
    await call($, 'Edit')
    expect(await cmd($, 'list')).toBe('1 · Edit · /w/a +1 −1')
    expect(await cmd($, 'diff')).toMatch(/^could not write the copies to \/tmp\/mutedit-diff\/\d+: /)
  })
})

describe('ctrl+o', () => {
  async function text($: any, tool: string, output: unknown, isExpanded: boolean | undefined, id: string) {
    const props = { tool_use_id: id, tool, output, isErrored: false, ...(isExpanded === undefined ? {} : { isExpanded }) }
    const ui = await $.ui.mount({ plugin: 'mutedit', surface: 'terminal', component: 'ToolResult', requestId: id, props })
    const tree = await ui.drawn()
    await ui.unmount()
    return JSON.stringify(tree)
  }
  function stock(on: any) {
    mock.store(on)
    on('session.start', async (_$: any, e: any) => ({ cwd: e.cwd }))
    on('command.register', async (_$: any, e: any) => ({ value: { command: e.name } }))
    on('ui.render', { component: 'ToolResult' }, async ($$: any, e: any) => $$.ui.resolve(e).Text({ children: [STOCK + (e.props.output?.bashEditDiff ? ' with diff' : '')] }))
  }
  const editOut = { filePath: 'a.ts', structuredPatch: [{ lines: ['+a'] }] }
  const bashOut = bash({ files: [{ filePath: 'b', hunks: [hunk(1, 1, '+x')] }], moreFiles: 0 })

  test('Edit: expanded draws the stock diff, folded or unsaid one line', async ($, on) => {
    stock(on); await start($)
    expect(await text($, 'Edit', editOut, true, 'e1')).toContain(STOCK)
    expect(await text($, 'Edit', editOut, false, 'e2')).toContain('Muted it: updated · a.ts · +1 −0')
    expect(await text($, 'Edit', editOut, undefined, 'e3')).toContain('Muted it: updated · a.ts · +1 −0')
  })

  test('Bash: expanded keeps the stock drawing with its diff', async ($, on) => {
    stock(on); await start($)
    expect(await text($, 'Bash', bashOut, true, 'b1')).toContain(STOCK + ' with diff')
    const folded = await text($, 'Bash', bashOut, false, 'b2')
    expect(folded).toContain('Muted it: updated · b · +1 −0')
    expect(folded).not.toContain('with diff')
  })

  test('one row: folded, expanded, folded again', async ($, on) => {
    stock(on); await start($)
    expect(await text($, 'Edit', editOut, false, 'r')).toContain('Muted it')
    expect(await text($, 'Edit', editOut, true, 'r')).toContain(STOCK)
    expect(await text($, 'Edit', editOut, false, 'r')).toContain('Muted it')
  })

  test('switched off: expanded and folded both stock', async ($, on) => {
    stock(on); await start($)
    await cmd($, 'off')
    expect(await text($, 'Edit', editOut, false, 'o1')).toContain(STOCK)
    expect(await text($, 'Edit', editOut, true, 'o2')).toContain(STOCK)
  })
})

describe('speed', () => {
  const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`)
  test('unapply: 100 000 lines with 1 000 hunks under 100 ms', () => {
    const after = lines(100000, 'l')
    const hunks = Array.from({ length: 1000 }, (_, k) => {
      const at = k * 100
      after[at] = `NEW${k}`
      return hunk(at + 1, 1, `-l${at}`, `+NEW${k}`)
    })
    const t = performance.now()
    const before = unapply(after.join('\n'), hunks)
    const ms = performance.now() - t
    expect(before).toBe(lines(100000, 'l').join('\n'))
    expect(ms).toBeLessThan(100)
  })

  test('a Bash call over 50 files: remembering adds under 200 ms', async ($, on) => {
    forget()
    const files: Record<string, string> = {}
    const listed = []
    for (let i = 0; i < 50; i++) {
      const after = lines(2000, 'x')
      after[10] = 'CHANGED'
      files[`/w/f${i}`] = after.join('\n')
      listed.push({ filePath: `/w/f${i}`, hunks: [hunk(11, 1, '-x10', '+CHANGED')] })
    }
    world(on, files)
    answers(on, 'Bash', ok(bash({ files: listed, moreFiles: 0 })))
    await start($)
    const t = performance.now()
    await call($, 'Bash')
    const ms = performance.now() - t
    expect((await cmd($, 'list')).split(', ').length).toBe(50)
    expect(ms).toBeLessThan(200)
  })
})
