import { expect, test } from 'claude-code/testing'

import { getDecision, relatedDecisions, searchDecisions as search } from './search'
import { repoKey } from './store'
import type { Decision, StoreCtx } from './store'

const HOME = '/home/search'

/** The search's text; a refusal fails the test. */
async function searchDecisions(ctx: StoreCtx, input: Record<string, any>): Promise<{ result: string }> {
  const answer = await search(ctx, input)
  if ('deny' in answer) {
    throw new Error(answer.deny)
  }
  return answer
}
const ROOT = `${HOME}/.claude/decisions`

/** Three stores: this repository's, another's, and one a test run left. */
async function world(): Promise<{ ctx: StoreCtx; here: string; there: string; files: Map<string, string> }> {
  const files = new Map<string, string>()
  const here = `${ROOT}/${await repoKey('/work/pantry/.git')}`
  const there = `${ROOT}/${await repoKey('/work/garden/.git')}`
  const ctx: StoreCtx = {
    env: { get: async () => HOME },
    session: { cwd: async () => '/work/pantry', id: async () => 'me' },
    process: { run: async () => ({ exitCode: 0, stdout: '/work/pantry/.git\n' }) },
    fs: {
      read: async (path: string) => {
        const text = files.get(path)
        if (text === undefined) {
          throw new Error('ENOENT')
        }
        return text
      },
      write: async (path: string, text: string) => void files.set(path, text),
      exists: async (path: string) => files.has(path),
      list: async (dir: string) => {
        const names = new Map<string, string>()
        for (const p of files.keys()) {
          if (p.startsWith(dir + '/')) {
            const rest = p.slice(dir.length + 1)
            const first = rest.split('/')[0]!
            names.set(first, rest.includes('/') ? 'directory' : 'file')
          }
        }
        if (names.size === 0) {
          throw new Error('ENOENT')
        }
        return [...names].map(([name, kind]) => ({ name, kind }))
      },
    },
  }
  const put = (dir: string, d: Partial<Decision> & { id: string }) =>
    files.set(
      `${dir}/${d.id}.json`,
      JSON.stringify({
        version: 1,
        number: Number(d.id.slice(1)),
        section: 'needs-you',
        kind: 'choice',
        scenario: '',
        options: [],
        sources: [],
        dependsOn: [],
        state: 'open',
        thread: [],
        revisions: [],
        createdAt: '2026-11-01T09:00:00.000Z',
        updatedAt: '2026-11-01T09:00:00.000Z',
        ...d,
      }),
    )
  put(here, {
    id: 'd1',
    session: 'me',
    group: 'Sharing links',
    title: 'How long a shared link lasts',
    scenario: 'A link sent on Monday still opens in a month.',
    options: [{ id: 1, label: 'Seven days' }, { id: 2, label: 'Until revoked' }],
    state: 'sent',
    answer: { option: 1, answeredAt: '2026-11-02T09:00:00.000Z' },
    sources: [{ label: 'links', path: 'src/links.ts' }],
    updatedAt: '2026-11-02T09:00:00.000Z',
  })
  put(here, { id: 'd2', session: 'earlier', group: 'Sharing links', title: 'Who can revoke a shared link', dependsOn: ['d1'], updatedAt: '2026-11-03T09:00:00.000Z' })
  put(here, { id: 'd3', session: 'earlier', group: 'Search', title: 'Where the search box sits', sources: [{ label: 'links', path: 'src/links.ts' }], state: 'superseded', supersededBy: 'd4' })
  put(here, { id: 'd4', session: 'me', group: 'Search', title: 'Where the search box sits now', supersedes: 'd3', updatedAt: '2026-11-05T09:00:00.000Z' })
  files.set(`${here}/session-earlier.json`, JSON.stringify({ version: 1, session: 'earlier', title: 'Link sharing build' }))
  put(there, { id: 'd1', session: 'gardener', group: 'Beds', title: 'When a shared link to the planting plan expires' })
  put(`${ROOT}/tmp-abc12345`, { id: 'd1', session: 'test', title: 'A shared link from a test run' })

  return { ctx, here, there, files }
}

test('search finds by words across this repository\'s sessions, most words first, and says whose each is', async () => {
  const { ctx } = await world()
  const { result } = await searchDecisions(ctx, { text: 'revoke shared link' })
  const lines = result.split('\n')
  expect(lines[0]).toMatch(/^d2 open · Who can revoke a shared link \[Sharing links\] · another session, "Link sharing build" · 3 Nov/)
  expect(lines[1]).toMatch(/^d1 sent · How long a shared link lasts \[Sharing links\] · answered 1 Seven days · this session · 2 Nov/)
  expect(result).not.toMatch(/planting|test run/)
})

test('search narrows by group, state and session, and matches option labels and the scenario', async () => {
  const { ctx } = await world()
  expect((await searchDecisions(ctx, { group: 'search' })).result.split('\n').map(l => l.split(' ')[0])).toEqual(['d4', 'd3'])
  expect((await searchDecisions(ctx, { group: 'Sharing links', session: 'this' })).result).toMatch(/^d1 /)
  expect((await searchDecisions(ctx, { group: 'Sharing links', session: 'this' })).result).not.toMatch(/d2/)
  expect((await searchDecisions(ctx, { state: ['superseded'] })).result).toMatch(/^d3 superseded/)
  expect((await searchDecisions(ctx, { text: 'revoked' })).result).toMatch(/^d1 /)
  expect((await searchDecisions(ctx, { text: 'monday' })).result).toMatch(/^d1 /)
})

test('search reaches another repository by name, with or without its hash, or all of them, never a test run\'s', async () => {
  const { ctx, there } = await world()
  const byName = (await searchDecisions(ctx, { text: 'planting', repo: 'garden' })).result
  expect(byName).toMatch(/^garden d1 open · When a shared link to the planting plan expires/)
  expect((await searchDecisions(ctx, { text: 'planting', repo: there.split('/').pop() })).result).toBe(byName)
  const all = (await searchDecisions(ctx, { text: 'shared link', repo: 'all' })).result
  expect(all).toMatch(/garden d1/)
  expect(all).toMatch(/^d\d/m)
  expect(all).not.toMatch(/test run/)
  expect((await searchDecisions(ctx, { text: 'x', repo: 'nowhere' })).result).toBe('No repository called nowhere. Known: garden, pantry.')
})

test('search with nothing found, or a bad field, says so', async () => {
  const { ctx } = await world()
  expect((await searchDecisions(ctx, { text: 'zebra' })).result).toBe('No decisions match.')
  expect(await search(ctx, { state: ['finished'] })).toEqual({ deny: 'decisions_search refused: state must be some of open, live, ready, sent, parked, superseded, withdrawn.' })
  expect(await search(ctx, { session: 'mine' })).toEqual({ deny: 'decisions_search refused: session must be this or any.' })
})

test('get gives the whole decision, marked read-only when another session\'s', async () => {
  const { ctx } = await world()
  const mine = (await getDecision(ctx, { id: 'd1' })).result
  expect(mine.split('\n')[0]).toBe('d1, this session:')
  expect(JSON.parse(mine.slice(mine.indexOf('\n') + 1)).title).toBe('How long a shared link lasts')
  expect((await getDecision(ctx, { id: 'd2' })).result.split('\n')[0]).toBe('d2, another session ("Link sharing build"), read-only:')
  expect((await getDecision(ctx, { id: 'd1', repo: 'garden' })).result).toMatch(/planting plan/)
  expect((await getDecision(ctx, { id: 'd9' })).result).toBe('No decision d9 in pantry.')
})

test('related lists what it depends on, what depends on it, supersedes both ways, the same group and a shared source', async () => {
  const { ctx } = await world()
  const one = (await relatedDecisions(ctx, { id: 'd1' })).result
  expect(one).toMatch(/Depended on by:\nd2 open · Who can revoke/)
  expect(one).toMatch(/Same group:\nd2 /)
  expect(one).toMatch(/Shares a source:\nd3 superseded/)
  const three = (await relatedDecisions(ctx, { id: 'd3' })).result
  expect(three).toMatch(/Superseded by:\nd4 /)
  const four = (await relatedDecisions(ctx, { id: 'd4' })).result
  expect(four).toMatch(/Supersedes:\nd3 /)
  const two = (await relatedDecisions(ctx, { id: 'd2' })).result
  expect(two).toMatch(/Depends on:\nd1 /)
  expect((await relatedDecisions(ctx, { id: 'd9' })).result).toBe('No decision d9 in pantry.')
})
