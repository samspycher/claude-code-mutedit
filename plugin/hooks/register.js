// Draws one summary line in place of the diff for file-editing tool results and Bash file changes;
// /mutedit diff opens a muted change in Zed's diff view
const TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

// Count added and removed lines in structuredPatch hunks; broken parts are skipped
function countLines(patch) {
  let add = 0, del = 0
  if (!Array.isArray(patch)) return { add, del }
  for (const hunk of patch) {
    const lines = hunk?.lines
    if (!Array.isArray(lines)) continue
    for (const line of lines) {
      if (typeof line !== 'string') continue
      if (line[0] === '+') add++
      else if (line[0] === '-') del++
    }
  }
  return { add, del }
}

// Count text lines without copying the text; a final line break opens no new line
function textLines(text) {
  if (typeof text !== 'string' || text === '') return 0
  let n = 1
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++
  return text.endsWith('\n') ? n - 1 : n
}

// Characters that move the cursor, break the line or hide and reorder text:
// C0, DEL, C1, zero-width, line and paragraph separators, bidi controls, BOM, lone surrogates
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
const ESCAPES = { '\n': '\\n', '\r': '\\r', '\t': '\\t' }
const MAX = 1000

function escape(c) {
  const code = c.charCodeAt(0)
  return ESCAPES[c] ?? (code < 0x100 ? '\\x' + code.toString(16).padStart(2, '0') : '\\u' + code.toString(16).padStart(4, '0'))
}

// Move a cut out of the middle of a surrogate pair, toward the cut-out part
const high = code => code >= 0xd800 && code <= 0xdbff
const headEnd = (text, i) => high(text.charCodeAt(i - 1)) ? i - 1 : i
const tailStart = (text, i) => high(text.charCodeAt(i - 1)) ? i + 1 : i

// Show unsafe characters as visible escapes and cut the middle out of a long value,
// so one line stays one line and shows what it really holds
function safe(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(UNSAFE, escape)
  if (text.length <= MAX) return text
  const half = (MAX - 1) / 2
  return text.slice(0, headEnd(text, Math.ceil(half))) + '…' + text.slice(tailStart(text, text.length - Math.floor(half)))
}

function summary(tool, out) {
  const path = safe(out.filePath ?? out.notebook_path)
  if (tool === 'NotebookEdit') return `${safe(out.edit_mode) || 'edit'} cell ${safe(out.cell_id)} · ${path}`
  if (tool === 'Write' && out.type === 'create') return `created · ${path} · ${textLines(out.content)} lines`
  const { add, del } = countLines(out.structuredPatch)
  return `updated · ${path} · +${add} −${del}`
}

// One line per file a Bash command changed, from the bashEditDiff the engine keeps
// for drawing (an internal field: when it is missing or empty, Bash keeps the stock drawing)
function bashSummaries(diff) {
  const files = Array.isArray(diff?.files) ? diff.files.filter(f => f && typeof f === 'object') : []
  const rows = files.map(f => {
    const path = safe(f.filePath)
    const { add, del } = countLines(f.hunks)
    if (f.created === true) return `created · ${path} · ${add} lines`
    if (f.deleted === true) return `deleted · ${path} · ${del} lines`
    return `updated · ${path} · +${add} −${del}`
  })
  // Files changed with no diff to show (too large, binary, mode only): named from changedFiles
  let more = Number.isInteger(diff?.moreFiles) && diff.moreFiles > 0 ? diff.moreFiles : 0
  const shown = new Set(files.map(f => f.filePath))
  const named = Array.isArray(diff?.changedFiles) ? diff.changedFiles : []
  for (const path of new Set(named)) {
    if (more === 0) break
    if (typeof path !== 'string' || shown.has(path)) continue
    rows.push(`changed · ${safe(path)}`)
    more--
  }
  if (more) rows.push(`… ${more} more files`)
  return rows
}

const GUTTER = '  ⎿  '
const PREFIX = 'Muted it: '

// On or off for new rows; read from the store once per session, saved across sessions
const KEY = 'enabled'
let enabled = true
let loaded

// Read the saved state; a resumed session draws its rows before session.start, so drawing waits for this too
function load($, again) {
  if (again || !loaded) {
    loaded = Promise.resolve()
      .then(() => $.store.get(KEY))
      .then(v => { enabled = v !== false }, () => { enabled = true })
  }
  return loaded
}
// What each row showed when first drawn, so a switch changes only rows drawn after it
const shown = new Map()

const HELP = 'Shows one summary line instead of the diff of Edit, Write and NotebookEdit results and of files a Bash command changed. ctrl+o shows the diffs again.'
const USAGE = '/mutedit on|off switches without the dialog. /mutedit diff [n] opens the n-th last change in Zed (1 = last), /mutedit list lists them, /mutedit git opens uncommitted changes, else the last commit.'
const state = () => (enabled ? 'on' : 'off')

// Switch for new rows and save; a failed save keeps the switch for this session
async function turn($, on) {
  await load($)
  enabled = on
  try {
    await $.store.set(KEY, on)
    return state()
  } catch {
    return `${state()} (not saved, this session only)`
  }
}

async function menu($) {
  const was = enabled
  let answer
  try {
    answer = await $.ui.ask(`mutedit is ${was ? 'on' : 'off'}. Turn it on or off?`, { options: ['On', 'Off'], header: 'mutedit' })
  } catch {
    answer = undefined
  }
  let line
  if (answer === 'On' || answer === 'Off') line = await turn($, answer === 'On')
  else if (answer === undefined) line = `${state()} (unchanged)`
  else line = `${state()} (unchanged: '${safe(answer)}' is not On or Off)`
  const what = enabled ? 'New edit results show one line.' : 'New edit results show the full diff.'
  return [line, what, HELP, USAGE].join('\n')
}

// ---- /mutedit diff: the changes of this session, opened in Zed's diff view ----

const KEEP = 30        // changes remembered, newest last
const EDITOR = 'zed'   // run as: zed --existing --diff <before> <after> (in the open window, not a new one)
const changes = []     // { tool, files: [{ path, before, after, lines: { add, del } | null }] }
export const forget = () => { changes.length = 0 }  // for tests

// Undo a file's hunks on its text after the change: the text before, or null where they don't fit
export function unapply(after, hunks) {
  if (typeof after !== 'string' || !Array.isArray(hunks)) return null
  const lines = after.split('\n')
  const out = []
  let at = 0
  for (const h of hunks) {
    if (!h || !Number.isInteger(h.newStart) || !Number.isInteger(h.newLines) || !Array.isArray(h.lines)) return null
    const start = h.newLines === 0 ? h.newStart : h.newStart - 1
    if (start < at || start > lines.length) return null
    for (; at < start; at++) out.push(lines[at])
    for (const l of h.lines) {
      if (typeof l !== 'string') return null
      const text = l.slice(1)
      if (l[0] === ' ') { if (lines[at] !== text) return null; out.push(text); at++ }
      else if (l[0] === '+') { if (lines[at] !== text) return null; at++ }
      else if (l[0] === '-') out.push(text)
      else if (l[0] !== '\\') return null
    }
  }
  for (; at < lines.length; at++) out.push(lines[at])
  return out.join('\n')
}

const dirOf = path => path.slice(0, Math.max(path.lastIndexOf('/'), 0)) || '/'
const nameOf = path => path.slice(path.lastIndexOf('/') + 1)

async function readText($, path) {
  try { return await $.fs.read(path) } catch { return null }
}

// Git as the fallback source: the file before its uncommitted change, or, when it has none,
// before its last commit (the change was committed in the same command). null outside git.
async function gitBefore($, path) {
  const git = argv => $.process.run(['git', ...argv], { cwd: dirOf(path), timeoutMs: 10000 }).catch(() => null)
  const name = './' + nameOf(path)
  const clean = await git(['diff', '--quiet', 'HEAD', '--', name])
  if (!clean || clean.exitCode > 1) return null
  let rev = 'HEAD'
  if (clean.exitCode === 0) {
    const last = await git(['log', '-1', '--format=%H', '--', name])
    if (!last || last.exitCode !== 0 || !last.stdout.trim()) return null
    rev = last.stdout.trim() + '^'
  }
  const shown = await git(['show', `${rev}:${name}`])
  if (!shown) return null
  return shown.exitCode === 0 ? shown.stdout : ''  // not in that commit: the file was new
}

// One file's before and after; null when neither Claude Code nor git can tell
async function bashFile($, f, counted) {
  if (!f || typeof f.filePath !== 'string') return null
  const after = f.deleted === true ? '' : await readText($, f.filePath)
  if (after === null) return null
  let before = f.created === true ? '' : unapply(after, f.hunks)
  if (before === null) before = await gitBefore($, f.filePath)
  if (before === null) return null
  const lines = Array.isArray(f.hunks) && f.hunks.length ? countLines(f.hunks) : counted ?? null
  return { path: f.filePath, before, after, lines }
}

// Lines added and removed as Claude Code counted them for a file it shows no hunks for
function countedLines(diff, path) {
  const i = Array.isArray(diff?.changedFiles) ? diff.changedFiles.indexOf(path) : -1
  const c = i >= 0 && Array.isArray(diff.changedLines) ? diff.changedLines[i] : null
  return c && Number.isInteger(c.added) && Number.isInteger(c.removed) && c.added >= 0 && c.removed >= 0 ? { add: c.added, del: c.removed } : null
}

// Remember what a finished call changed, from its result (Edit, Write: documented fields;
// Bash: Claude Code's internal bashEditDiff, git where a file's hunks are missing or don't fit)
export async function capture($, tool, result) {
  const out = result?.result
  if (!out || typeof out !== 'object' || result.isError || out.staged === true) return
  let files = []
  if (tool === 'Edit' || tool === 'MultiEdit') {
    if (typeof out.filePath !== 'string') return
    const after = await readText($, out.filePath)
    const before = typeof out.originalFile === 'string' ? out.originalFile : after === null ? null : await gitBefore($, out.filePath)
    if (after !== null && before !== null) files.push({ path: out.filePath, before, after, lines: Array.isArray(out.structuredPatch) ? countLines(out.structuredPatch) : null })
  } else if (tool === 'Write') {
    if (typeof out.filePath !== 'string' || typeof out.content !== 'string') return
    const before = typeof out.originalFile === 'string' ? out.originalFile : out.type === 'create' ? '' : await gitBefore($, out.filePath)
    const patched = Array.isArray(out.structuredPatch) && out.structuredPatch.length > 0
    const lines = out.type === 'create' ? { add: textLines(out.content), del: 0 } : patched ? countLines(out.structuredPatch) : before === out.content ? { add: 0, del: 0 } : null
    if (before !== null) files.push({ path: out.filePath, before, after: out.content, lines })
  } else if (tool === 'Bash') {
    const diff = out.bashEditDiff
    const listed = Array.isArray(diff?.files) ? diff.files : []
    const named = Array.isArray(diff?.changedFiles) ? diff.changedFiles.filter(p => typeof p === 'string') : []
    const seen = new Set(listed.map(f => f?.filePath))
    for (const f of [...listed, ...named.filter(p => !seen.has(p)).map(filePath => ({ filePath }))]) {
      const file = await bashFile($, f, countedLines(diff, f?.filePath))
      if (file) files.push(file)
    }
  }
  if (!files.length) return
  changes.push({ tool, files })
  if (changes.length > KEEP) changes.shift()
}

// The path inside the session's folder (the project), or null outside it
function inside(path, cwd) {
  const base = typeof cwd === 'string' ? cwd.replace(/\/+$/, '') : ''
  if (!base || !path.startsWith(base + '/')) return null
  const rel = path.slice(base.length + 1)
  return rel.split('/').some(part => part === '..' || part === '.' || part === '') ? null : rel
}

// Where a file's copies go in the diff folders: its path in the project, else its name
const layout = (path, cwd) => inside(path, cwd) ?? (nameOf(path).replace(/^\.\.?$/, '_') || '_')

// A change as one line: the tool, then each file (relative in the project, else absolute) and its lines
function describe(change, cwd) {
  const file = f => safe(inside(f.path, cwd) ?? f.path) + (f.lines ? ` +${f.lines.add} −${f.lines.del}` : '')
  return `${change.tool} · ${change.files.map(file).join(', ')}`
}

// Write before and after into two folders and open them in Zed (one file: the files themselves).
// Paths inside `root` (the project, or the repository for /mutedit git) keep their folders.
async function openInEditor($, files, root) {
  const { scratchpadDir } = await $.session.info().catch(() => ({}))
  const cwd = root ?? await $.session.cwd().catch(() => '')
  const base = `${scratchpadDir || '/tmp'}/mutedit-diff/${Date.now()}`
  const pairs = []
  try {
    for (const [i, f] of files.entries()) {
      let rel = layout(f.path, cwd)
      if (pairs.includes(rel)) rel = `${i + 1}-${rel}`  // two files of one name from outside the project
      await $.fs.write(`${base}/before/${rel}`, f.before)
      await $.fs.write(`${base}/after/${rel}`, f.after)
      pairs.push(rel)
    }
  } catch (err) {
    return `could not write the copies to ${safe(base)}: ${safe(String(err?.message ?? err).slice(0, 300))}`
  }
  const [a, b] = files.length === 1 ? [`${base}/before/${pairs[0]}`, `${base}/after/${pairs[0]}`] : [`${base}/before`, `${base}/after`]
  const ran = await $.process.run([EDITOR, '--existing', '--diff', a, b], { timeoutMs: 15000 }).catch(err => ({ exitCode: -1, stderr: String(err?.message ?? err) }))
  return ran.exitCode === 0 ? null : `${EDITOR} --existing --diff failed: ${safe(String(ran.stderr || '').trim().slice(0, 300)) || 'exit ' + ran.exitCode}`
}

async function diffCommand($, n) {
  if (!changes.length) return 'no changes remembered in this session yet (Claude Code\'s record missing, or none made); try /mutedit git'
  if (!Number.isInteger(n) || n < 1 || n > changes.length) return `no change ${safe(String(n))}: 1 to ${changes.length}, see /mutedit list`
  const change = changes[changes.length - n]
  const failed = await openInEditor($, change.files)
  return failed ?? `opened in ${EDITOR}: ${describe(change, await $.session.cwd().catch(() => ''))}`
}

async function listCommand($) {
  if (!changes.length) return 'no changes remembered in this session yet'
  const cwd = await $.session.cwd().catch(() => '')
  return changes.map((c, i) => `${changes.length - i} · ${describe(c, cwd)}`).reverse().join('\n')
}

// Uncommitted changes against HEAD, else the last commit against its parent
async function gitCommand($) {
  const git = argv => $.process.run(['git', ...argv], { timeoutMs: 10000 }).catch(() => null)
  const top = await git(['rev-parse', '--show-toplevel'])
  if (!top || top.exitCode !== 0) return 'not in a git repository'
  const root = top.stdout.trim()
  const inRoot = argv => $.process.run(['git', ...argv], { cwd: root, timeoutMs: 10000 }).catch(() => null)
  const names = async argv => ((await inRoot([...argv, '-z']))?.stdout ?? '').split('\0').filter(Boolean)
  let [from, to, what] = ['HEAD', null, 'uncommitted changes']
  let paths = await names(['diff', '--name-only', 'HEAD'])
  if (!paths.length) {
    [from, to, what] = ['HEAD^', 'HEAD', 'the last commit']
    paths = await names(['diff', '--name-only', 'HEAD^', 'HEAD'])
  }
  if (!paths.length) return 'nothing to show: no uncommitted changes and no last commit'
  const show = async (rev, p) => { const r = await inRoot(['show', `${rev}:${p}`]); return r && r.exitCode === 0 ? r.stdout : '' }
  const files = []
  for (const p of paths) {
    const before = await show(from, p)
    const after = to ? await show(to, p) : (await readText($, `${root}/${p}`)) ?? ''
    files.push({ path: `${root}/${p}`, before, after })
  }
  const failed = await openInEditor($, files, root)
  return failed ?? `opened in ${EDITOR}: ${what}, ${files.length} file${files.length === 1 ? '' : 's'}`
}

export function register(on) {
  for (const tool of ['Edit', 'MultiEdit', 'Write', 'Bash']) {
    on('tool.call', { tool }, async ($, e, next) => {
      const result = await next(e)
      await capture($, tool, result).catch(() => {})
      return result
    })
  }

  on('session.start', async ($, e, next) => {
    await load($, true)
    await $.command.register({ name: 'mutedit', description: 'Show or switch mutedit: one line instead of edit diffs; open a change in Zed', argumentHint: '[on|off|diff [n]|list|git]' })
    return next(e)
  })

  on('command.run', { command: 'mutedit' }, async ($, e) => {
    await load($)
    const arg = typeof e.args === 'string' ? e.args.trim().toLowerCase() : ''
    if (arg === '') return { text: await menu($) }
    if (arg === 'on' || arg === 'off') return { text: await turn($, arg === 'on') }
    if (arg === 'list') return { text: await listCommand($) }
    if (arg === 'git') return { text: await gitCommand($) }
    const d = /^diff(?:\s+(\S+))?$/.exec(arg)
    if (d) return { text: await diffCommand($, d[1] === undefined ? 1 : /^\d+$/.test(d[1]) ? Number(d[1]) : d[1]) }
    return { text: `unknown '${safe(e.args.trim())}', use /mutedit on|off|diff [n]|list|git` }
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const { tool_use_id: id, tool, output, isErrored, isExpanded } = e.props ?? {}
    // The expanded view (ctrl+o, --verbose) shows the diff; errors and other tools keep the stock drawing
    if (isExpanded === true || isErrored || !output || typeof output !== 'object') return next(e)
    const bash = tool === 'Bash' ? bashSummaries(output.bashEditDiff) : null
    if (!TOOLS.has(tool) && !bash?.length) return next(e)
    let muted = shown.get(id)
    if (muted === undefined) {
      await load($)
      muted = enabled
      shown.set(id, muted)
    }
    if (!muted) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    // In the terminal a result block opens with the same gutter as the stock one
    const lead = (e.surface === 'terminal' ? GUTTER : '') + PREFIX
    const line = text => Text({ dimColor: true, wrap: 'truncate-middle', children: [lead + text] })
    if (!bash) return line(summary(tool, output))
    // Bash: the stock drawing of the command's output without the diff, then one line per file
    const { bashEditDiff, ...rest } = output
    const stock = await next({ ...e, props: { ...e.props, output: rest } })
    return Box({ flexDirection: 'column', children: [stock, ...bash.map(line)] })
  })
}
