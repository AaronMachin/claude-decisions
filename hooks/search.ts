/** Read-only tools for finding decisions in any session (spec 11): search, get one, and what is related to one. */

import { isThisSession, readEveryIn, storeDir } from './store'
import type { Decision, State, StoreCtx } from './store'

export const SEARCH_TOOL = 'mcp__decisions__decisions_search'
export const GET_TOOL = 'mcp__decisions__decisions_get'
export const RELATED_TOOL = 'mcp__decisions__decisions_related'

/** The three tools' names, for one `tool.call` matcher. */
export const READ_TOOLS = /^mcp__decisions__decisions_(search|get|related)$/

/** Answers whichever of the three read-only tools was called. */
export function readTool($: StoreCtx, e: { tool: string } & Record<string, any>): Promise<{ result: string } | { deny: string }> {
  if (e.tool === GET_TOOL) {
    return getDecision($, e)
  }
  if (e.tool === RELATED_TOOL) {
    return relatedDecisions($, e)
  }

  return searchDecisions($, e)
}

const STATES: State[] = ['open', 'live', 'ready', 'sent', 'parked', 'superseded', 'withdrawn']

export const SEARCH_DESCRIPTION = `Finds decisions in the decisions pane's store, from every session in this repository, not only this one: what was asked, how it was answered, and in which session. Use it before adding a decision, to check an earlier session hasn't already settled it, and when the person refers to something decided before. Other sessions' decisions are read-only: only the session that added a decision can update or answer it.

text: words to look for, case ignored, in the title, problem, scenario, group, options, recommendation and answer. Ranked by how many of the words match, then newest first. group: an exact group, case ignored. state: states to keep (open, live, ready, sent, parked, superseded, withdrawn). session: any (default) or this. repo: this (default), all, or a repository's name. limit: default 20, at most 100. Give at least one of text, group or state, or get the newest.

Each result is one line: id, state, title, [group], the answer, whose session, and when it last changed. Read one in full with decisions_get, and follow its links with decisions_related.`

export const GET_DESCRIPTION =
  "Reads one decision in full, as JSON, from any session: its options, recommendation, answer, thread and earlier versions. Another session's is marked read-only. id: such as \"d12\". repo: this (default) or a repository's name, as decisions_search shows it."

export const RELATED_DESCRIPTION =
  "Lists the decisions linked to one, from any session in its repository: what it depends on, what depends on it, what it supersedes and what superseded it, others in the same group, and others that share a source file or link. Use it when a decision is revisited, to see what an answer changing would touch. id: such as \"d12\". repo: this (default) or a repository's name."

export const SEARCH_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'Words to look for, case ignored.' },
    group: { type: 'string', description: 'An exact group, case ignored.' },
    state: { type: 'array', items: { type: 'string', enum: STATES }, description: 'States to keep.' },
    session: { type: 'string', enum: ['this', 'any'], description: 'any (default) or this.' },
    repo: { type: 'string', description: 'this (default), all, or a repository name.' },
    limit: { type: 'number', description: 'Default 20, at most 100.' },
  },
}

const ONE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'The decision, such as "d12".' },
    repo: { type: 'string', description: 'this (default) or a repository name.' },
  },
  required: ['id'],
}

export const GET_INPUT_SCHEMA = ONE_INPUT_SCHEMA
export const RELATED_INPUT_SCHEMA = ONE_INPUT_SCHEMA

/** A store folder: where it is and the name people know the repository by. */
type Store = { dir: string; name: string; isHere: boolean }

/** The repository's name from its store folder: the folder less its eight-character hash. */
function nameOf(folder: string): string {
  return folder.replace(/-[0-9a-f]{8}$/, '')
}

/** Folders test runs leave behind, skipped as floatterm skips them. */
function isFromTests(folder: string): boolean {
  return /^(tmp|replay)-/.test(folder)
}

async function stores($: StoreCtx, repo: unknown): Promise<Store[] | string> {
  const here = await storeDir($)
  const hereFolder = here.split('/').pop()!
  const root = here.slice(0, here.length - hereFolder.length - 1)
  if (repo === undefined || repo === 'this' || repo === '') {
    return [{ dir: here, name: nameOf(hereFolder), isHere: true }]
  }
  let folders: string[]
  try {
    folders = (await $.fs.list(root))
      .filter(entry => (entry as { kind?: string }).kind === undefined || (entry as { kind?: string }).kind === 'directory')
      .map(entry => entry.name)
      .filter(name => !isFromTests(name))
  } catch {
    folders = [hereFolder]
  }
  const all = folders.map(folder => ({ dir: `${root}/${folder}`, name: nameOf(folder), isHere: folder === hereFolder }))
  if (repo === 'all') {
    return all
  }
  const wanted = String(repo)
  const found = all.filter(s => s.dir.endsWith(`/${wanted}`) || s.name === wanted)
  if (found.length === 0) {
    return `No repository called ${wanted}. Known: ${[...new Set(all.map(s => s.name))].sort().join(', ')}.`
  }

  return found
}

/** Another session's title, from its session record in the same folder; undefined without one. */
async function sessionTitle($: StoreCtx, dir: string, session: string, titles: Map<string, string | undefined>): Promise<string | undefined> {
  const key = `${dir}|${session}`
  if (!titles.has(key)) {
    try {
      const record = JSON.parse(await $.fs.read(`${dir}/session-${session.replace(/[^A-Za-z0-9_-]/g, '-')}.json`)) as { title?: unknown }
      titles.set(key, typeof record.title === 'string' && record.title.trim() !== '' ? record.title.trim() : undefined)
    } catch {
      titles.set(key, undefined)
    }
  }

  return titles.get(key)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function day(iso: string | undefined): string {
  const date = new Date(iso ?? '')

  return Number.isNaN(date.getTime()) ? '' : `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`
}

function cut(text: string, most: number): string {
  return text.length <= most ? text : `${text.slice(0, most - 1)}…`
}

function answerOf(d: Decision): string | undefined {
  if (!d.answer || (d.state !== 'ready' && d.state !== 'sent')) {
    return undefined
  }
  const option = d.options.find(o => o.id === d.answer?.option)

  return option ? `answered ${option.id} ${cut(option.label, 50)}` : d.answer.text ? `answered "${cut(d.answer.text, 50)}"` : undefined
}

type Found = { d: Decision; store: Store }

async function lineOf($: StoreCtx, f: Found, me: string, titles: Map<string, string | undefined>): Promise<string> {
  const { d, store } = f
  let who = 'this session'
  if (!isThisSession(d, me)) {
    const title = d.session ? await sessionTitle($, store.dir, d.session, titles) : undefined
    who = title ? `another session, "${title}"` : 'another session'
  }
  const parts = [`${store.isHere ? '' : `${store.name} `}${d.id} ${d.state} · ${d.title} [${d.group ?? 'Other'}]`, answerOf(d), who, day(d.updatedAt)]

  return parts.filter(part => part !== undefined && part !== '').join(' · ')
}

function words(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w !== ''))]
}

function haystack(d: Decision): string {
  return [
    d.title,
    d.problem,
    d.scenario,
    d.group,
    ...d.options.flatMap(o => [o.label, o.changes]),
    d.recommendation?.reason,
    d.answer?.text,
    d.answer?.condition,
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
}

const newestFirst = (a: Found, b: Found) => ((b.d.updatedAt ?? '') > (a.d.updatedAt ?? '') ? 1 : (b.d.updatedAt ?? '') < (a.d.updatedAt ?? '') ? -1 : 0)

export async function searchDecisions($: StoreCtx, input: Record<string, any>): Promise<{ result: string } | { deny: string }> {
  if (input.state !== undefined && (!Array.isArray(input.state) || input.state.some((s: unknown) => !STATES.includes(s as State)))) {
    return { deny: `decisions_search refused: state must be some of ${STATES.join(', ')}.` }
  }
  if (input.session !== undefined && input.session !== 'this' && input.session !== 'any') {
    return { deny: 'decisions_search refused: session must be this or any.' }
  }
  const where = await stores($, input.repo)
  if (typeof where === 'string') {
    return { result: where }
  }
  const me = await $.session.id()
  const limit = Math.min(100, Math.max(1, Number.isInteger(input.limit) ? input.limit : 20))
  const wanted = typeof input.text === 'string' ? words(input.text) : []
  const group = typeof input.group === 'string' && input.group.trim() !== '' ? input.group.trim().toLowerCase() : undefined
  const scored: (Found & { score: number })[] = []
  for (const store of where) {
    for (const d of await readEveryIn($, store.dir)) {
      if (group !== undefined && (d.group ?? '').toLowerCase() !== group) {
        continue
      }
      if (input.state !== undefined && !input.state.includes(d.state)) {
        continue
      }
      if (input.session === 'this' && !isThisSession(d, me)) {
        continue
      }
      const text = wanted.length > 0 ? haystack(d) : ''
      const score = wanted.filter(w => text.includes(w)).length
      if (wanted.length > 0 && score === 0) {
        continue
      }
      scored.push({ d, store, score })
    }
  }
  if (scored.length === 0) {
    return { result: 'No decisions match.' }
  }
  scored.sort((a, b) => b.score - a.score || newestFirst(a, b))
  const titles = new Map<string, string | undefined>()
  const lines = await Promise.all(scored.slice(0, limit).map(f => lineOf($, f, me, titles)))
  const more = scored.length > limit ? `\n${scored.length - limit} more; narrow the search or raise limit.` : ''

  return { result: lines.join('\n') + more }
}

/** The one decision `id` names in `repo`, with its store and every decision beside it, or what to say instead. */
async function find($: StoreCtx, input: Record<string, any>): Promise<{ found: Found; all: Decision[] } | string> {
  if (typeof input.id !== 'string' || !/^d\d+$/.test(input.id.trim())) {
    return 'Give id as a decision id, such as "d12".'
  }
  const id = input.id.trim()
  const where = await stores($, input.repo ?? 'this')
  if (typeof where === 'string') {
    return where
  }
  for (const store of where) {
    const all = await readEveryIn($, store.dir)
    const d = all.find(x => x.id === id)
    if (d) {
      return { found: { d, store }, all }
    }
  }

  return `No decision ${id} in ${[...new Set(where.map(s => s.name))].join(', ')}.`
}

export async function getDecision($: StoreCtx, input: Record<string, any>): Promise<{ result: string }> {
  const hit = await find($, input)
  if (typeof hit === 'string') {
    return { result: hit }
  }
  const { d, store } = hit.found
  const me = await $.session.id()
  let head = `${d.id}, this session:`
  if (!isThisSession(d, me)) {
    const title = d.session ? await sessionTitle($, store.dir, d.session, new Map()) : undefined
    head = `${d.id}, another session${title ? ` ("${title}")` : ''}, read-only:`
  }

  return { result: `${store.isHere ? '' : `${store.name} `}${head}\n${JSON.stringify(d, null, 2)}` }
}

export async function relatedDecisions($: StoreCtx, input: Record<string, any>): Promise<{ result: string }> {
  const hit = await find($, input)
  if (typeof hit === 'string') {
    return { result: hit }
  }
  const { found, all } = hit
  const { d, store } = found
  const others = all.filter(x => x.id !== d.id)
  const paths = new Set(d.sources.map(s => s.path))
  const sections: [string, Decision[]][] = [
    ['Depends on', others.filter(x => d.dependsOn.includes(x.id))],
    ['Depended on by', others.filter(x => x.dependsOn.includes(d.id))],
    ['Supersedes', others.filter(x => x.id === d.supersedes || x.supersededBy === d.id)],
    ['Superseded by', others.filter(x => x.id === d.supersededBy || x.supersedes === d.id)],
    ['Same group', d.group === undefined ? [] : others.filter(x => x.group === d.group)],
    ['Shares a source', others.filter(x => x.sources.some(s => paths.has(s.path)))],
  ]
  const me = await $.session.id()
  const titles = new Map<string, string | undefined>()
  const blocks: string[] = []
  for (const [heading, list] of sections) {
    if (list.length === 0) {
      continue
    }
    const sorted = list.map(x => ({ d: x, store })).sort(newestFirst)
    blocks.push(`${heading}:\n${(await Promise.all(sorted.map(f => lineOf($, f, me, titles)))).join('\n')}`)
  }

  return { result: blocks.length === 0 ? `Nothing is linked to ${d.id}.` : blocks.join('\n\n') }
}
