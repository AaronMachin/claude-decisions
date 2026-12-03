export type Kind = 'choice' | 'go-ahead' | 'assumption' | 'finding' | 'question'

export type State = 'open' | 'live' | 'ready' | 'sent' | 'parked' | 'superseded' | 'withdrawn'

export type Section = 'needs-you' | 'claudes-call' | 'already-decided'

export type Option = {
  /** 1-based, never reused; what the person types. */
  id: number
  label: string
  /** What it would take and what changes if chosen. */
  changes?: string
  /** The case for it, short phrases, each drawn `+ …` under its changes (decision 303). */
  pros?: string[]
  /** The case against it, each drawn `− …` under its changes. */
  cons?: string[]
  /** On an option other than the recommended one: why Claude didn't recommend it, drawn `Not picked: …`. */
  notChosen?: string
  /** Older decisions: one sentence for it, read as a pro (row 260). New ones are written with `pros`. */
  why?: string
  /** Older decisions: one sentence against it, read as a con. */
  whyNot?: string
  fromDiscussion?: boolean
}

/** `path` is a file path or a URL. */
export type Source = { label: string; path: string }

export type Answer = {
  option?: number
  text?: string
  condition?: string
  answeredAt: string
}

export type ThreadEntry = {
  /** `receipt`: the first line of Claude's reply to the turn that carried this decision's answer (row 252, extra 4). */
  who: 'person' | 'claude' | 'fork' | 'quick' | 'receipt'
  text: string
  at: string
  /** On a ↻ line: the index into `Decision.revisions` of the version it replaced. */
  revision?: number
  /** On a `quick` reply: the small model answered it under `auto` (question triage), so the pane offers the main session instead. */
  via?: 'triage'
  /**
   * The main session saw this entry: a question handed to it, its own reply, a ↻ line from its decisions_update, its
   * receipt. The answers prompt leaves these out and says a discussion took place (decision 304). Entries written
   * before this existed have none, so they count as unseen and are still sent.
   */
  seenByMain?: true
}

export type Revision = {
  at: string
  summary: string
  before: Omit<Decision, 'revisions' | 'thread'>
}

export type Decision = {
  version: 1
  /** "d7"; the file is d7.json. */
  id: string
  number: number
  group?: string
  section: Section
  kind: Kind
  title: string
  /** One line, at most 140 characters, saying what the decision is about. */
  problem?: string
  /** Who wrote `problem`: Claude through a tool, or the small model. The model never replaces Claude's. */
  problemBy?: 'claude' | 'model'
  scenario: string
  options: Option[]
  recommendation?: { option: number; reason: string }
  sources: Source[]
  /** Ids of decisions that have to be answered first. */
  dependsOn: string[]
  /** What cannot go on until this is answered, in words. */
  blocks?: string
  /** The id of an earlier decision of this session that this one replaces (spec 11). */
  supersedes?: string
  /** On a superseded decision: the id of the one that replaced it. */
  supersededBy?: string
  /** "For you to do": something the person does themselves. Kind is go-ahead; the options are Done and Can't do it. */
  isTask?: boolean
  /** Set when a decision this one depends on changed its answer. Shown only while this decision is open or live. */
  reopenedBy?: { id: string; at: string; was?: Answer }
  state: State
  parkedReason?: string
  /** When it was parked; unparking removes it. */
  parkedAt?: string
  answer?: Answer
  thread: ThreadEntry[]
  revisions: Revision[]
  createdAt: string
  updatedAt: string
  sentAt?: string
  /**
   * The id of the session that added it (`$.session.id()`). The pane, the status line,
   * `decisions_list`, sending and the session note show only the current session's;
   * a decision stored without one (before 10 November) is never shown.
   */
  session?: string
  /** The session id it was stored under before a resumed conversation took it over (row 291). */
  movedFrom?: string
}

/** The part of `$` the store uses, so tests can hand it a fake. */
export type StoreCtx = {
  env: { get: (name: string) => Promise<string | undefined> }
  session: { cwd: () => Promise<string>; id: () => Promise<string> }
  process: { run: (argv: string[]) => Promise<{ exitCode: number; stdout: string }> }
  fs: {
    read: (path: string) => Promise<any>
    write: (path: string, text: string) => Promise<void>
    exists: (path: string) => Promise<boolean>
    /** The engine's listing also gives each file's `size` and `mtimeMs`; a fake may leave them out. */
    list: (path: string) => Promise<{ name: string; size?: number; mtimeMs?: number }[]>
  }
}

export type NewDecision = Omit<
  Decision,
  'id' | 'number' | 'version' | 'createdAt' | 'updatedAt' | 'state' | 'thread' | 'revisions' | 'section' | 'session'
>

/** Whether a stored decision belongs to the session reading it. */
export function isThisSession(d: Pick<Decision, 'session'>, session: string): boolean {
  return d.session !== undefined && d.session !== '' && d.session === session
}

/** A folder name for a repository, from its git common directory (absolute). */
export async function repoKey(commonDir: string): Promise<string> {
  const trimmed = commonDir.replace(/\/+$/, '')
  const parent = trimmed.endsWith('/.git') ? trimmed.slice(0, -5) : trimmed
  const name = (parent.split('/').pop() ?? 'repo').replace(/[^A-Za-z0-9_-]/g, '-')
  const bytes = new TextEncoder().encode(trimmed)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(digest.slice(0, 4), b => b.toString(16).padStart(2, '0')).join('')

  return `${name}-${hex}`
}

const knownDirs = new Map<string, string>()

/**
 * The folder this repository's decisions live in, shared by all its worktrees. The answer for a
 * working folder is remembered once git has given it: the pane reads on every redraw, and a
 * redraw that a newer one replaces aborts the git call, which showed in the conversation as a
 * "ui.render hook skipped" line.
 */
export async function storeDir($: StoreCtx): Promise<string> {
  const home = (await $.env.get('HOME')) ?? ''
  const cwd = await $.session.cwd()
  const remembered = knownDirs.get(`${home}|${cwd}`)
  if (remembered !== undefined) {
    return remembered
  }
  const run = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  const isKnown = run.exitCode === 0 && run.stdout.trim() !== ''
  const dir = `${home}/.claude/decisions/${await repoKey(isKnown ? run.stdout.trim() : cwd)}`
  if (isKnown) {
    knownDirs.set(`${home}|${cwd}`, dir)
  }

  return dir
}

function fileOf(dir: string, id: string): string {
  return `${dir}/${id}.json`
}

async function names($: StoreCtx, dir: string): Promise<string[]> {
  try {
    return (await $.fs.list(dir)).map(entry => entry.name)
  } catch {
    return []
  }
}

type Cached = { size: number; mtimeMs: number; decision?: Decision }

/** Each decision file this process has read, with the size and time it had then; no `decision` when it didn't parse. */
const cached = new Map<string, Cached>()
/** A read of a folder that is running, so reads that start meanwhile share it. */
const running = new Map<string, Promise<{ decisions: Decision[]; unreadable: number }>>()

/**
 * Every decision in a folder, and how many files couldn't be read. A file is read again only when the listing
 * gives it a size or time other than the one cached. A listing without them, or with 0 (the engine's answer for
 * anything but a regular file, and what the test fakes give), means read it every time.
 */
function readFolder($: StoreCtx, dir: string): Promise<{ decisions: Decision[]; unreadable: number }> {
  const inFlight = running.get(dir)
  if (inFlight) {
    return inFlight
  }
  const run = scan($, dir).finally(() => {
    if (running.get(dir) === run) {
      running.delete(dir)
    }
  })
  running.set(dir, run)

  return run
}

async function scan($: StoreCtx, dir: string): Promise<{ decisions: Decision[]; unreadable: number }> {
  let entries: { name: string; size?: number; mtimeMs?: number }[]
  try {
    entries = await $.fs.list(dir)
  } catch {
    return { decisions: [], unreadable: 0 }
  }
  const files = entries.filter(entry => /^d\d+\.json$/.test(entry.name))
  const present = new Set<string>()
  const found = await Promise.all(
    files.map(async (entry): Promise<Cached> => {
      const path = `${dir}/${entry.name}`
      present.add(path)
      const isKnown = (entry.mtimeMs ?? 0) > 0 && (entry.size ?? 0) > 0
      const hit = cached.get(path)
      if (isKnown && hit && hit.mtimeMs === entry.mtimeMs && hit.size === entry.size) {
        return hit
      }
      const fresh: Cached = { size: entry.size ?? -1, mtimeMs: entry.mtimeMs ?? -1 }
      try {
        fresh.decision = JSON.parse(await $.fs.read(path)) as Decision
      } catch {
        // Counted as unreadable until the file changes.
      }
      if (isKnown) {
        cached.set(path, fresh)
      } else {
        cached.delete(path)
      }

      return fresh
    }),
  )
  for (const path of cached.keys()) {
    if (path.startsWith(`${dir}/`) && !present.has(path)) {
      cached.delete(path)
    }
  }
  const decisions = found.flatMap(f => (f.decision ? [f.decision] : []))

  return { decisions, unreadable: found.length - decisions.length }
}

/** This process changed a file: forget what was cached for it, and any read that may have missed it. */
function forget(dir: string, path: string): void {
  cached.delete(path)
  running.delete(dir)
}

/** This session's decisions, oldest first, and how many files couldn't be read. Other sessions' decisions, and ones stored with no session, are left out. */
export async function readAll($: StoreCtx): Promise<{ decisions: Decision[]; unreadable: number }> {
  const dir = await storeDir($)
  const session = await $.session.id()
  const { decisions, unreadable } = await readFolder($, dir)

  return { decisions: decisions.filter(d => isThisSession(d, session)).sort((a, b) => a.number - b.number), unreadable }
}

/** Every decision in this repository's store, whichever session added it, oldest first. */
export async function readEvery($: StoreCtx): Promise<Decision[]> {
  return readEveryIn($, await storeDir($))
}

/** Every decision in a store folder, oldest first: this repository's or, for search, another's. */
export async function readEveryIn($: StoreCtx, dir: string): Promise<Decision[]> {
  return [...(await readFolder($, dir)).decisions].sort((a, b) => a.number - b.number)
}

/** One of this session's decisions by id; undefined for another session's, or one that can't be read. */
export async function readOne($: StoreCtx, id: string): Promise<Decision | undefined> {
  try {
    const d = JSON.parse(await $.fs.read(fileOf(await storeDir($), id))) as Decision

    return isThisSession(d, await $.session.id()) ? d : undefined
  } catch {
    return undefined
  }
}

/** Replaces a decision's file, stamping `updatedAt`. */
export async function write($: StoreCtx, decision: Decision): Promise<void> {
  const stamped = { ...decision, updatedAt: new Date().toISOString() }
  const dir = await storeDir($)
  const path = fileOf(dir, decision.id)
  forget(dir, path)
  await $.fs.write(path, JSON.stringify(stamped, null, 2))
  forget(dir, path)
}

let queue: Promise<unknown> = Promise.resolve()

async function isOurs($: StoreCtx, path: string, decision: Decision): Promise<boolean> {
  try {
    const back = JSON.parse(await $.fs.read(path)) as Partial<Decision>

    return back.session === decision.session && back.createdAt === decision.createdAt
  } catch {
    return true
  }
}

/** Allocates the next id and writes the decision; adds in one session run one at a time. */
export function create($: StoreCtx, input: NewDecision, section: Section = 'needs-you'): Promise<Decision> {
  const run = queue.then(() => allocate($, input, section))
  queue = run.catch(() => undefined)

  return run
}

async function allocate($: StoreCtx, input: NewDecision, section: Section): Promise<Decision> {
  const dir = await storeDir($)
  const taken = (await names($, dir)).map(name => /^d(\d+)\.json$/.exec(name)?.[1]).filter(Boolean).map(Number)
  let number = Math.max(0, ...taken) + 1

  for (let attempt = 0; attempt < 5; attempt++, number++) {
    const id = `d${number}`
    if (await $.fs.exists(fileOf(dir, id))) {
      continue
    }
    const now = new Date().toISOString()
    const decision: Decision = {
      ...input,
      session: await $.session.id(),
      version: 1,
      id,
      number,
      section,
      state: 'open',
      thread: [],
      revisions: [],
      createdAt: now,
      updatedAt: now,
    }
    const path = fileOf(dir, id)
    forget(dir, path)
    await $.fs.write(path, JSON.stringify(decision, null, 2))
    forget(dir, path)
    // No exclusive create in the engine: another session may have written this number too. Reading it back catches
    // a clash whenever their write landed first; theirs is left alone and this one takes the next number.
    if (!(await isOurs($, path, decision))) {
      continue
    }

    return decision
  }

  throw new Error('could not allocate a decision id after five tries')
}
