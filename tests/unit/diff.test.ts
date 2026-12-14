// /mutedit diff, list and git: changes remembered from tool calls, opened in Zed; ctrl+o shows the stock diff
import { test, describe, expect, mock } from 'claude-code/testing'
import { unapply, forget } from '../../plugin/hooks/register.js'

const STOCK = 'STOCK DRAWING'
const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } }
type Git = (argv: readonly string[], cwd?: string) => { exitCode: number; stdout?: string; stderr?: string } | undefined

// The host beneath the mod: files, writes, commands run (git answered by `git`, zed exits 0)
function world(on: any, files: Record<string, string>, git: Git = () => undefined, zedFails = false) {
  const writes: Record<string, string> = {}
  const runs: string[][] = []
  on('session.start', async (_$: any, e: any) => ({ cwd: e.cwd }))
  on('command.register', async (_$: any, e: any) => ({ value: { command: e.name } }))
  on('session.info', async () => ({ value: { scratchpadDir: '/s' } }))
  on('session.cwd', async () => ({ value: '/w' }))
  on('fs.read', async (_$: any, e: any) => {
    if (e.path in files) return { value: files[e.path] }
    throw new Error('ENOENT')
  })
  on('fs.write', async (_$: any, e: any) => { writes[e.path] = e.text; return { value: undefined } })
  on('process.run', async (_$: any, e: any) => {
    runs.push([...e.argv])
    if (e.argv[0] === 'zed') return { value: zedFails ? { exitCode: 1, stdout: '', stderr: 'zed: not found\n' } : { exitCode: 0, stdout: '', stderr: '' } }
    const a = git(e.argv.slice(1), e.init?.cwd)
    return { value: { stdout: '', stderr: '', ...(a ?? { exitCode: 128, stderr: 'not a git repository' }) } }
  })
  mock.store(on)
  return { writes, runs }
}
const start = ($: any) => $.session.start({ cwd: '/w', surface: 'terminal', isInteractive: true })
const cmd = async ($: any, args: string) => (await $.command.run({ command: 'mutedit', args, ...RUN })).text as string
// A tool call answered beneath the mod with `result`
function answers(on: any, tool: string, result: unknown) {
  on('tool.call', { tool }, async () => ({ result }))
}
const zed = (w: { runs: string[][] }) => w.runs.filter(r => r[0] === 'zed')
// The before and after the last zed call was handed, by the path's tail
function opened(w: { writes: Record<string, string>; runs: string[][] }) {
  const [a, b] = zed(w).at(-1)!.slice(-2)
  return { before: w.writes[a], after: w.writes[b], a, b }
}

describe('unapply', () => {
  const cases: [string, string, unknown[], string | null][] = [
    ['changed line and added end', 'a\nB\nc\nd\n', [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, lines: ['-b', '+B'] }, { oldStart: 4, oldLines: 0, newStart: 4, newLines: 1, lines: ['+d'] }], 'a\nb\nc\n'],
    ['deleted line', 'a\nc', [{ oldStart: 2, oldLines: 1, newStart: 1, newLines: 0, lines: ['-b'] }], 'a\nb\nc'],
    ['context lines', 'x\ny\nNEW\nz\n', [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4, lines: [' x', ' y', '+NEW', ' z'] }], 'x\ny\nz\n'],
    ['no newline marker', 'a\nb', [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' a', '-c', '\\ No newline at end of file', '+b', '\\ No newline at end of file'] }], 'a\nc'],
    ['context does not match', 'a\nb\n', [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [' q'] }], null],
    ['added line does not match', 'a\n', [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ['+z'] }], null],
    ['broken hunk', 'a', [null], null],
    ['hunks out of order', 'a\nb\nc\n', [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: [' c'] }, { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [' a'] }], null],
    ['unknown line kind', 'a', [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['?a'] }], null],
    ['no hunks', 'same', [], 'same'],
  ]
  for (const [name, after, hunks, want] of cases) {
    test(name, () => { expect(unapply(after, hunks as any)).toBe(want) })
  }
  test('not text or not a list', () => {
    expect(unapply(null as any, [])).toBe(null)
    expect(unapply('a', 'x' as any)).toBe(null)
  })
})

describe('diff', () => {
  test('nothing remembered: says so and points to git', async ($, on) => {
    forget(); world(on, {}); await start($)
    expect(await cmd($, 'diff')).toContain('no changes remembered')
    expect(await cmd($, 'list')).toBe('no changes remembered in this session yet')
  })

  test('Edit: original from the result, after from the file; one file opened as files', async ($, on) => {
    forget()
    const w = world(on, { '/w/src/a.ts': 'new\n' })
    answers(on, 'Edit', { filePath: '/w/src/a.ts', oldString: 'old', newString: 'new', originalFile: 'old\n', structuredPatch: [], userModified: false, replaceAll: false })
    await start($)
    await $.tool.call({ tool: 'Edit', file_path: '/w/src/a.ts', old_string: 'old', new_string: 'new' })
    expect(await cmd($, 'diff')).toBe('opened in zed: Edit · /w/src/a.ts')
    const o = opened(w)
    expect([o.before, o.after]).toEqual(['old\n', 'new\n'])
    expect(zed(w)[0].slice(0, 3)).toEqual(['zed', '--existing', '--diff'])
    expect(o.a).toMatch(/^\/s\/mutedit-diff\/\d+\/before\/src\/a\.ts$/)
    expect(o.b).toMatch(/^\/s\/mutedit-diff\/\d+\/after\/src\/a\.ts$/)
  })

  test('Write: new file has an empty before; outside the folder keeps its name', async ($, on) => {
    forget()
    const w = world(on, {})
    answers(on, 'Write', { type: 'create', filePath: '/elsewhere/n.md', content: 'hi\n', structuredPatch: [], originalFile: null })
    await start($)
    await $.tool.call({ tool: 'Write', file_path: '/elsewhere/n.md', content: 'hi\n' })
    await cmd($, 'diff 1')
    const o = opened(w)
    expect([o.before, o.after]).toEqual(['', 'hi\n'])
    expect(o.b.endsWith('/after/n.md')).toBe(true)
  })

  test('staged, errored and denied calls are not remembered', async ($, on) => {
    forget(); world(on, { '/w/a': 'x' })
    on('tool.call', { tool: 'Edit' }, async (_$: any, e: any) =>
      e.file_path === '/w/staged' ? { result: { filePath: '/w/a', originalFile: 'y', staged: true } }
        : e.file_path === '/w/err' ? { result: { filePath: '/w/a', originalFile: 'y' }, isError: true }
          : { deny: 'no' })
    await start($)
    for (const f of ['/w/staged', '/w/err', '/w/deny']) await $.tool.call({ tool: 'Edit', file_path: f, old_string: 'a', new_string: 'b' }).catch(() => {})
    expect(await cmd($, 'list')).toBe('no changes remembered in this session yet')
  })

  const bash = (diff: unknown) => ({ stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, bashEditDiff: diff })
  const hunk = (newStart: number, newLines: number, ...lines: string[]) => ({ oldStart: newStart, oldLines: 1, newStart, newLines, lines })

  test('Bash: before rebuilt from the hunks, several files open as folders', async ($, on) => {
    forget()
    const w = world(on, { '/w/a.txt': 'one\nTWO\n', '/w/n.txt': 'x\n' })
    answers(on, 'Bash', bash({ files: [{ filePath: '/w/a.txt', hunks: [hunk(2, 1, '-two', '+TWO')] }, { filePath: '/w/n.txt', hunks: [hunk(1, 1, '+x')], created: true }, { filePath: '/w/gone', hunks: [], deleted: true }], moreFiles: 0 }))
    await start($)
    await $.tool.call({ tool: 'Bash', command: 'edit things' })
    expect(await cmd($, 'diff')).toBe('opened in zed: Bash · /w/a.txt, /w/n.txt, /w/gone')
    const [a, b] = zed(w)[0].slice(-2)
    expect(a.endsWith('/before') && b.endsWith('/after')).toBe(true)
    expect(w.writes[`${a}/a.txt`]).toBe('one\ntwo\n')
    expect(w.writes[`${b}/a.txt`]).toBe('one\nTWO\n')
    expect(w.writes[`${a}/n.txt`]).toBe('')
    expect(w.writes[`${b}/gone`]).toBe('')
  })

  test('Bash: hunks that do not fit fall back to git; committed in the same command: before its last commit', async ($, on) => {
    forget()
    const w = world(on, { '/w/d/a.txt': 'new\n' }, (argv, cwd) => {
      expect(cwd).toBe('/w/d')
      if (argv[0] === 'diff') return { exitCode: 0 }  // no uncommitted change
      if (argv[0] === 'log') return { exitCode: 0, stdout: 'abc123\n' }
      if (argv.join(' ') === 'show abc123^:./a.txt') return { exitCode: 0, stdout: 'old\n' }
    })
    answers(on, 'Bash', bash({ files: [{ filePath: '/w/d/a.txt', hunks: [hunk(1, 1, '-zzz', '+nope')] }], moreFiles: 0 }))
    await start($)
    await $.tool.call({ tool: 'Bash', command: 'edit and commit' })
    await cmd($, 'diff')
    expect(opened(w).before).toBe('old\n')
  })

  test('Bash: a file named without hunks, uncommitted: before is HEAD', async ($, on) => {
    forget()
    const w = world(on, { '/w/big.json': 'B' }, argv => {
      if (argv[0] === 'diff') return { exitCode: 1 }  // has an uncommitted change
      if (argv.join(' ') === 'show HEAD:./big.json') return { exitCode: 0, stdout: 'A' }
    })
    answers(on, 'Bash', bash({ files: [], moreFiles: 1, changedFiles: ['/w/big.json'] }))
    await start($)
    await $.tool.call({ tool: 'Bash', command: 'regen' })
    await cmd($, 'diff')
    expect([opened(w).before, opened(w).after]).toEqual(['A', 'B'])
  })

  test('Bash without Claude Code\'s record, or outside git: nothing remembered', async ($, on) => {
    forget(); world(on, { '/w/a': 'x' })
    on('tool.call', { tool: 'Bash' }, async (_$: any, e: any) =>
      ({ result: e.command === 'plain' ? bash(undefined) : bash({ files: [{ filePath: '/w/a', hunks: [hunk(1, 1, '-q', '+r')] }], moreFiles: 0 }) }))
    await start($)
    await $.tool.call({ tool: 'Bash', command: 'plain' })
    await $.tool.call({ tool: 'Bash', command: 'no git' })
    expect(await cmd($, 'list')).toBe('no changes remembered in this session yet')
  })

  test('list is numbered newest first; out of range and words refused; keeps the last 30', async ($, on) => {
    forget()
    const files: Record<string, string> = {}
    for (let i = 1; i <= 32; i++) files[`/w/f${i}`] = `${i}`
    const w = world(on, files)
    on('tool.call', { tool: 'Edit' }, async (_$: any, e: any) => ({ result: { filePath: e.file_path, originalFile: '' } }))
    await start($)
    for (let i = 1; i <= 32; i++) await $.tool.call({ tool: 'Edit', file_path: `/w/f${i}`, old_string: '', new_string: `${i}` })
    const list = (await cmd($, 'list')).split('\n')
    expect(list.length).toBe(30)
    expect(list[0]).toBe('1 · Edit · /w/f32')
    expect(list[29]).toBe('30 · Edit · /w/f3')
    expect(await cmd($, 'diff 31')).toBe('no change 31: 1 to 30, see /mutedit list')
    expect(await cmd($, 'diff x\u001b')).toBe("no change x\\x1b: 1 to 30, see /mutedit list")
    expect(await cmd($, 'diff 0')).toContain('no change 0')
    await cmd($, 'diff 3')
    expect(opened(w).after).toBe('30')
  })

  test('zed failing is reported', async ($, on) => {
    forget()
    world(on, { '/w/a': 'x' }, undefined, true)
    answers(on, 'Write', { type: 'update', filePath: '/w/a', content: 'x', structuredPatch: [], originalFile: 'w' })
    await start($)
    await $.tool.call({ tool: 'Write', file_path: '/w/a', content: 'x' })
    expect(await cmd($, 'diff')).toBe('zed --existing --diff failed: zed: not found')
  })
})

describe('git', () => {
  test('uncommitted changes against HEAD', async ($, on) => {
    forget()
    const w = world(on, { '/r/a.txt': 'now' }, (argv, cwd) => {
      if (argv.join(' ') === 'rev-parse --show-toplevel') return { exitCode: 0, stdout: '/r\n' }
      expect(cwd).toBe('/r')
      if (argv.join(' ') === 'diff --name-only HEAD') return { exitCode: 0, stdout: 'a.txt\nnew.txt\n' }
      if (argv.join(' ') === 'show HEAD:a.txt') return { exitCode: 0, stdout: 'then' }
      if (argv.join(' ') === 'show HEAD:new.txt') return { exitCode: 128 }
    })
    await start($)
    expect(await cmd($, 'git')).toBe('opened in zed: uncommitted changes, 2 files')
    const [a, b] = zed(w)[0].slice(-2)
    expect([w.writes[`${a}/a.txt`], w.writes[`${b}/a.txt`], w.writes[`${a}/new.txt`], w.writes[`${b}/new.txt`]]).toEqual(['then', 'now', '', ''])
  })

  test('nothing uncommitted: the last commit', async ($, on) => {
    forget()
    const w = world(on, {}, argv => {
      const c = argv.join(' ')
      if (c === 'rev-parse --show-toplevel') return { exitCode: 0, stdout: '/r\n' }
      if (c === 'diff --name-only HEAD') return { exitCode: 0, stdout: '' }
      if (c === 'diff --name-only HEAD^ HEAD') return { exitCode: 0, stdout: 'x.md\n' }
      if (c === 'show HEAD^:x.md') return { exitCode: 0, stdout: 'v1' }
      if (c === 'show HEAD:x.md') return { exitCode: 0, stdout: 'v2' }
    })
    await start($)
    expect(await cmd($, 'git')).toBe('opened in zed: the last commit, 1 file')
    expect([opened(w).before, opened(w).after]).toEqual(['v1', 'v2'])
  })

  test('outside git', async ($, on) => {
    forget(); world(on, {}); await start($)
    expect(await cmd($, 'git')).toBe('not in a git repository')
  })
})

describe('ctrl+o', () => {
  test('the expanded view draws the stock diff, the folded view one line', async ($, on) => {
    mock.store(on)
    on('session.start', async (_$: any, e: any) => ({ cwd: e.cwd }))
    on('command.register', async (_$: any, e: any) => ({ value: { command: e.name } }))
    on('ui.render', { component: 'ToolResult' }, async ($$: any, e: any) => $$.ui.resolve(e).Text({ children: [STOCK] }))
    await start($)
    const output = { filePath: 'a.ts', structuredPatch: [{ lines: ['+a'] }] }
    const text = async (isExpanded: boolean | undefined, id: string) => {
      const ui = await $.ui.mount({ plugin: 'mutedit', surface: 'terminal', component: 'ToolResult', requestId: id, props: { tool_use_id: id, tool: 'Edit', output, isErrored: false, ...(isExpanded === undefined ? {} : { isExpanded }) } })
      const tree = await ui.drawn()
      await ui.unmount()
      return (tree.children ?? []).join('')
    }
    expect(await text(true, 'x1')).toBe(STOCK)
    expect(await text(false, 'x2')).toBe('  ⎿  Muted it: updated · a.ts · +1 −0')
    expect(await text(undefined, 'x3')).toBe('  ⎿  Muted it: updated · a.ts · +1 −0')
    // the same row, folded first, then expanded and folded again
    expect(await text(false, 'x4')).toContain('Muted it')
    expect(await text(true, 'x4')).toBe(STOCK)
    expect(await text(false, 'x4')).toContain('Muted it')
  })
})
