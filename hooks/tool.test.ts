import { expect, test } from 'claude-code/testing'

import { RULE_PHRASES } from './integrate'
import { create, readAll, write } from './store'
import type { StoreCtx } from './store'
import { ADD_DESCRIPTION, ADD_INPUT_SCHEMA, ADD_TOOL, ANSWER_DESCRIPTION, ANSWER_TOOL, LIST_TOOL, UPDATE_DESCRIPTION, UPDATE_INPUT_SCHEMA, addDecision, answerDecision, listDecisions, registerTools, updateDecision, validateAdd, validateUpdate } from './tool'

function fake(): StoreCtx {
  const files = new Map<string, string>()

  return {
    env: { get: async () => '/home/test' },
    session: { cwd: async () => '/work/pantry', id: async () => 'session-1' },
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
        const found = [...files.keys()].filter(p => p.startsWith(dir + '/')).map(p => ({ name: p.slice(dir.length + 1) }))
        if (found.length === 0) {
          throw new Error('ENOENT')
        }
        return found
      },
    },
  }
}

const GOOD = {
  group: 'Config file plan',
  kind: 'choice',
  title: 'Where the config file lives',
  scenario: 'You run the tool from packages/api and it needs its settings.',
  options: [
    { label: 'Project root', changes: 'one file, shared by every package' },
    { label: 'Per package' },
  ],
  recommendation: { option: 1, reason: 'Every other tool reads from the root.' },
}

test('the tool names are the plugin name plus the tool', () => {
  expect(ADD_TOOL).toBe('mcp__decisions__decisions_add')
  expect(LIST_TOOL).toBe('mcp__decisions__decisions_list')
})

test('add refuses a missing scenario, naming it', () => {
  const reason = validateAdd({ ...GOOD, scenario: '  ' }, [])
  expect(reason).toMatch(/^decisions_add refused: scenario is required\. Write a concrete example of what happens and call again\./)
  expect(validateAdd({ ...GOOD, title: undefined }, [])).toMatch(/title is required/)
  expect(validateAdd({ ...GOOD, kind: undefined }, [])).toMatch(/kind is required/)
})

test('add refuses every other malformed shape with a reason', () => {
  expect(validateAdd({ ...GOOD, kind: 'riddle' }, [])).toMatch(/kind must be one of choice, go-ahead, assumption, finding, question/)
  expect(validateAdd({ ...GOOD, options: [] }, [])).toMatch(/options needs 1 to 12\. Split a bigger choice into two decisions/)
  const thirteen = Array.from({ length: 13 }, (_, i) => ({ label: `o${i}` }))
  expect(validateAdd({ ...GOOD, options: thirteen }, [])).toMatch(/options needs 1 to 12/)
  expect(validateAdd({ ...GOOD, options: [{ label: 'a' }, { label: ' ' }] }, [])).toMatch(/option 2 has no label/)
  expect(validateAdd({ ...GOOD, recommendation: undefined }, [])).toMatch(/recommendation\.option must be the number of one of the options/)
  expect(validateAdd({ ...GOOD, recommendation: { option: 3, reason: 'x' } }, [])).toMatch(/recommendation\.option must be the number/)
  expect(validateAdd({ ...GOOD, recommendation: { option: 1, reason: '' } }, [])).toMatch(/recommendation\.reason is required/)
  expect(validateAdd({ ...GOOD, dependsOn: ['d9'] }, ['d1'])).toMatch(/dependsOn d9: no such decision/)
  expect(validateAdd({ ...GOOD, dependsOn: ['d1'] }, ['d1'])).toBeUndefined()
  expect(validateAdd(GOOD, [])).toBeUndefined()
})

test('add stores an open decision with numbered options and says how many are open', async () => {
  const $ = fake()
  expect(await addDecision($, GOOD)).toEqual({ result: 'Added d1 to the pane. 1 open.' })
  expect(await addDecision($, { ...GOOD, title: 'Second' })).toEqual({ result: 'Added d2 to the pane. 2 open.' })
  const first = (await readAll($)).decisions[0]!
  expect(first.options.map(o => o.id)).toEqual([1, 2])
  expect(first.recommendation).toEqual({ option: 1, reason: 'Every other tool reads from the root.' })
  expect(first.state).toBe('open')
})

test('a refused add is returned as a deny and stores nothing', async () => {
  const $ = fake()
  const answer = await addDecision($, { ...GOOD, scenario: '' })
  expect(answer).toHaveProperty('deny')
  expect((await readAll($)).decisions).toHaveLength(0)
})

test('add then list returns it', async () => {
  const $ = fake()
  expect(await listDecisions($)).toEqual({ result: 'No open decisions in the pane.' })
  await addDecision($, GOOD)
  const { result } = await listDecisions($)
  expect(result).toBe(
    [
      'Decisions in the pane: 1 waiting for the person.',
      'd1 [Config file plan] open: Where the config file lives. Options: 1 Project root, 2 Per package. Recommended: 1.',
    ].join('\n'),
  )
})

test('list includes ready and parked decisions and leaves out sent ones', async () => {
  const $ = fake()
  for (const title of ['A', 'B', 'C', 'D']) {
    await addDecision($, { ...GOOD, group: undefined, title })
  }
  const all = (await readAll($)).decisions
  await write($, { ...all[1]!, state: 'ready', answer: { option: 2, answeredAt: 'now' } })
  await write($, { ...all[2]!, state: 'parked', parkedReason: 'waiting on the design review' })
  await write($, { ...all[3]!, state: 'sent' })
  const { result } = await listDecisions($)
  expect(result).toBe(
    [
      'Decisions in the pane: 1 waiting for the person, 1 answered but not sent, 1 parked.',
      'd1 [Other] open: A. Options: 1 Project root, 2 Per package. Recommended: 1.',
      'd2 [Other] ready, answered 2 Per package, not sent yet: B.',
      'd3 [Other] parked (waiting on the design review): C.',
    ].join('\n'),
  )
})

test('the description fits in what reaches Claude and carries the rules', () => {
  expect(ADD_DESCRIPTION.length).toBeLessThanOrEqual(4096)
  expect(ADD_DESCRIPTION).toMatch(/one line in chat/i)
  expect(ADD_DESCRIPTION).toMatch(/decisions_list/)
  expect(ADD_DESCRIPTION).toMatch(/scenario/)
  expect(ADD_DESCRIPTION).toMatch(/recommendation/)
})

test('every tool is registered with its schema, not deferred', async () => {
  const registered: any[] = []
  await registerTools({ tool: { register: async (spec: any) => void registered.push(spec) } })
  expect(registered.map(s => s.name)).toEqual(['decisions_add', 'decisions_list', 'decisions_update', 'decisions_answer', 'decisions_session', 'decisions_search', 'decisions_get', 'decisions_related'])
  expect(registered.every(s => s.isDeferred === false)).toBe(true)
  expect(registered[0].inputSchema.required).toEqual(['kind', 'title', 'scenario'])
})

test('update refuses each bad shape with a reason', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  const d = (await readAll($)).decisions[0]!
  expect(validateUpdate({ id: 'd9' }, undefined)).toMatch(/d9: no such decision/)
  expect(validateUpdate({ id: 'd1', summary: 's', addOptions: [{ label: 'x' }] }, { ...d, state: 'sent' })).toMatch(/d1 is already sent; add a new decision instead/)
  expect(validateUpdate({ id: 'd1', summary: ' ', addOptions: [{ label: 'x' }] }, d)).toMatch(/summary is required/)
  expect(validateUpdate({ id: 'd1', summary: 's' }, d)).toMatch(/nothing to change/)
  expect(validateUpdate({ id: 'd1', summary: 's', addOptions: [{ label: ' ' }] }, d)).toMatch(/option 3 has no label/)
  const many = Array.from({ length: 11 }, (_, i) => ({ label: `o${i}` }))
  expect(validateUpdate({ id: 'd1', summary: 's', addOptions: many }, d)).toMatch(/at most 12 options/)
  expect(validateUpdate({ id: 'd1', summary: 's', recommendation: { option: 3, reason: 'r' } }, d)).toMatch(/recommendation\.option must be the number/)
  expect(validateUpdate({ id: 'd1', summary: 's', addOptions: [{ label: 'x' }], recommendation: { option: 3, reason: 'r' } }, d)).toBeUndefined()
})

test('update adds an option, moves the recommendation, keeps the earlier version and writes the thread line', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  const answer = await updateDecision($, {
    id: 'd1',
    summary: 'Added option 3, Per workspace',
    addOptions: [{ label: 'Per workspace', changes: 'one file per workspace' }],
    recommendation: { option: 3, reason: 'fits a monorepo' },
  })
  expect(answer).toEqual({ result: 'Updated d1: Added option 3, Per workspace. The earlier version is kept in the thread.' })
  const d = (await readAll($)).decisions[0]!
  expect(d.options[2]).toEqual({ id: 3, label: 'Per workspace', changes: 'one file per workspace', fromDiscussion: true })
  expect(d.recommendation).toEqual({ option: 3, reason: 'fits a monorepo' })
  expect(d.revisions).toHaveLength(1)
  expect(d.revisions[0]!.before.options).toHaveLength(2)
  expect(d.revisions[0]!.before.recommendation?.option).toBe(1)
  expect(d.revisions[0]!.before).not.toHaveProperty('thread')
  expect(d.thread).toEqual([expect.objectContaining({ who: 'claude', text: '↻ Added option 3, Per workspace', revision: 0 })])
})

test('update keeps a ready decision\'s answer, and a refusal changes nothing', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  const d = (await readAll($)).decisions[0]!
  await write($, { ...d, state: 'ready', answer: { option: 2, answeredAt: 'now' } })
  await updateDecision($, { id: 'd1', summary: 'Recommendation moved to 2', recommendation: { option: 2, reason: 'simpler' } })
  const after = (await readAll($)).decisions[0]!
  expect(after.answer?.option).toBe(2)
  expect(after.state).toBe('ready')
  expect(await updateDecision($, { id: 'd1', summary: 'x' })).toHaveProperty('deny')
  expect((await readAll($)).decisions[0]!.revisions).toHaveLength(1)
})

test('the update description fits in what reaches Claude and says a pane message is a question', () => {
  expect(UPDATE_DESCRIPTION.length).toBeLessThanOrEqual(4096)
  expect(UPDATE_DESCRIPTION).toMatch(/On decision <n>/)
  expect(UPDATE_DESCRIPTION).toMatch(/not the answer/)
})

const FINDING = { group: 'Search review', kind: 'finding', title: 'Search ranking: exact matches sort low', scenario: 'Searching "lemon" lists "lemonade" first.', recommendation: { option: 1, reason: 'It is a real bug.' } }

test('each kind is accepted and stored with the options the tool fills in', async () => {
  const $ = fake()
  await addDecision($, { ...FINDING })
  await addDecision($, { kind: 'go-ahead', title: 'Push the branch', scenario: 's', recommendation: { option: 1, reason: 'r' } })
  await addDecision($, { kind: 'assumption', title: 'Settings are YAML', scenario: 's', recommendation: { option: 1, reason: 'r' } })
  await addDecision($, { kind: 'question', title: 'Which staging account', scenario: 's' })
  const all = (await readAll($)).decisions
  expect(all.map(d => d.kind)).toEqual(['finding', 'go-ahead', 'assumption', 'question'])
  expect(all[0]!.options.map(o => o.label)).toEqual(['Agree', 'Already decided', 'Disagree', 'Not sure'])
  expect(all[0]!.options.every(o => o.changes)).toBe(true)
  expect(all[1]!.options.map(o => o.label)).toEqual(['Yes', 'No'])
  expect(all[2]!.options.map(o => o.label)).toEqual(['Right', 'Wrong'])
  expect(all[3]!.options).toEqual([])
  expect(all[3]!.recommendation).toBeUndefined()
  expect(all.every(d => d.section === 'needs-you')).toBe(true)
})

test('options on a fixed kind, or a recommendation outside its options, are refused naming the field', () => {
  expect(validateAdd({ ...FINDING, options: [{ label: 'x' }] }, [])).toMatch(/options: the options of a finding are fixed/)
  expect(validateAdd({ ...FINDING, recommendation: { option: 5, reason: 'r' } }, [])).toMatch(/recommendation\.option must be a number from 1 to 4 when kind is finding/)
  expect(validateAdd({ ...FINDING, kind: 'assumption', recommendation: { option: 3, reason: 'r' } }, [])).toMatch(/from 1 to 2 when kind is assumption/)
  expect(validateAdd({ kind: 'question', title: 't', scenario: 's', options: [{ label: 'x' }] }, [])).toMatch(/a question has no options/)
  expect(validateAdd({ kind: 'question', title: 't', scenario: 's', recommendation: { option: 1, reason: 'r' } }, [])).toMatch(/recommendation: a question has none/)
  expect(validateAdd({ kind: 'question', title: 't', scenario: 's' }, [])).toBeUndefined()
})

test('a task is a go-ahead with Done and Cannot do it, no recommendation, always in needs-you', async () => {
  const task = { kind: 'go-ahead', isTask: true, title: 'Sign in to staging', scenario: 'Run the login command.' }
  expect(validateAdd({ ...task, kind: 'finding' }, [])).toMatch(/isTask needs kind go-ahead/)
  expect(validateAdd({ ...task, options: [{ label: 'x' }] }, [])).toMatch(/options: the options of a task are fixed/)
  expect(validateAdd({ ...task, recommendation: { option: 1, reason: 'r' } }, [])).toMatch(/recommendation: a task has none/)
  expect(validateAdd({ ...task, section: 'claudes-call' }, [])).toMatch(/a task is always in needs-you/)
  const $ = fake()
  await addDecision($, task)
  const d = (await readAll($)).decisions[0]!
  expect(d.isTask).toBe(true)
  expect(d.options.map(o => o.label)).toEqual(['Done', "Can't do it"])
})

test('section is checked and stored, and defaults to needs-you', async () => {
  expect(validateAdd({ ...FINDING, section: 'elsewhere' }, [])).toMatch(/section must be one of needs-you, claudes-call, already-decided/)
  const $ = fake()
  await addDecision($, { ...FINDING, section: 'claudes-call' })
  await addDecision($, { ...FINDING, section: 'already-decided' })
  expect((await readAll($)).decisions.map(d => d.section)).toEqual(['claudes-call', 'already-decided'])
})

test('the add description stays under what reaches Claude', () => {
  expect(ADD_DESCRIPTION.length).toBeLessThan(4096)
})

test('update replaces dependsOn and blocks, and refuses unknown ids, itself and a loop', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  await addDecision($, { ...GOOD, title: 'Second' })
  await addDecision($, { ...GOOD, title: 'Third' })
  const all = (await readAll($)).decisions
  expect(validateUpdate({ id: 'd2', summary: 's', dependsOn: ['d9'] }, all[1], all)).toMatch(/dependsOn d9: no such decision/)
  expect(validateUpdate({ id: 'd2', summary: 's', dependsOn: ['d2'] }, all[1], all)).toMatch(/cannot depend on itself/)
  expect(await updateDecision($, { id: 'd2', summary: 'Now depends on d1', dependsOn: ['d1'], blocks: ' the plan ' })).toEqual({
    result: 'Updated d2: Now depends on d1. The earlier version is kept in the thread.',
  })
  const next = (await readAll($)).decisions
  expect(next[1]!.dependsOn).toEqual(['d1'])
  expect(next[1]!.blocks).toBe('the plan')
  expect(next[1]!.revisions).toHaveLength(1)
  expect(next[1]!.thread[0]!.text).toBe('↻ Now depends on d1')
  expect(validateUpdate({ id: 'd1', summary: 's', dependsOn: ['d2'] }, next[0], next)).toMatch(/that would make a loop/)
  expect(validateUpdate({ id: 'd1', summary: 's', dependsOn: ['d3'] }, next[0], next)).toBeUndefined()
  await updateDecision($, { id: 'd2', summary: 'No longer blocks', blocks: '' })
  expect((await readAll($)).decisions[1]!.blocks).toBeUndefined()
})

test('update moves a decision between sections, but not an answered one', async () => {
  const $ = fake()
  await addDecision($, { ...FINDING, section: 'claudes-call' })
  expect(await updateDecision($, { id: 'd1', summary: 'Moved to Needs you', section: 'needs-you' })).toHaveProperty('result')
  const d = (await readAll($)).decisions[0]!
  expect(d.section).toBe('needs-you')
  expect(d.revisions[0]!.before.section).toBe('claudes-call')
  expect(validateUpdate({ id: 'd1', summary: 's', section: 'x' }, d, [d])).toMatch(/section must be one of/)
  expect(validateUpdate({ id: 'd1', summary: 's', section: 'claudes-call' }, { ...d, state: 'ready' }, [d])).toMatch(/already answered/)
  expect(validateUpdate({ id: 'd1', summary: 's' }, d, [d])).toMatch(/nothing to change\. Give addOptions, recommendation, dependsOn, blocks or section/)
})

test('update refuses options on fixed kinds and a recommendation on a question or task', async () => {
  const $ = fake()
  await addDecision($, FINDING)
  await addDecision($, { kind: 'question', title: 'Which account', scenario: 's' })
  await addDecision($, { kind: 'go-ahead', isTask: true, title: 'Sign in', scenario: 's' })
  const [f, q, t] = (await readAll($)).decisions
  expect(validateUpdate({ id: 'd1', summary: 's', addOptions: [{ label: 'x' }] }, f)).toMatch(/addOptions: the options of a finding are fixed/)
  expect(validateUpdate({ id: 'd2', summary: 's', recommendation: { option: 1, reason: 'r' } }, q)).toMatch(/recommendation: a question has none/)
  expect(validateUpdate({ id: 'd3', summary: 's', recommendation: { option: 1, reason: 'r' } }, t)).toMatch(/a task has none/)
  expect(validateUpdate({ id: 'd3', summary: 's', section: 'claudes-call' }, t, [])).toMatch(/a task is always in needs-you/)
})

test('list counts only needs-you as waiting and names the folded ones by id', async () => {
  const $ = fake()
  await addDecision($, FINDING)
  await addDecision($, { ...FINDING, title: 'Search ranking: two', section: 'claudes-call' })
  await addDecision($, { ...FINDING, title: 'Search ranking: three', section: 'claudes-call' })
  await addDecision($, { ...FINDING, title: 'Search ranking: four', section: 'already-decided' })
  await addDecision($, { kind: 'go-ahead', isTask: true, title: 'Sign in', scenario: 's' })
  const { result } = await listDecisions($)
  expect(result).toContain('2 waiting for the person')
  expect(result).toContain("Claude's call (2, not waiting for the person, they can overrule): d2, d3.")
  expect(result).toContain('Already decided (1, not waiting for the person, they can overrule): d4.')
  expect(result).toContain('d5 [Other] open for the person to do: Sign in.')
  expect(result).not.toContain('Search ranking: two')
  const d = (await readAll($)).decisions[0]!
  await write($, { ...d, reopenedBy: { id: 'd9', at: 't' } })
  expect((await listDecisions($)).result).toContain('Reopened because d9 changed.')
})

test('more refusals name their field: blocks type, dependsOn type, a blank reason on a fixed kind, section on a withdrawn decision', async () => {
  const $ = fake()
  await addDecision($, FINDING)
  const d = (await readAll($)).decisions[0]!
  expect(validateUpdate({ id: 'd1', summary: 's', blocks: 5 }, d, [d])).toMatch(/blocks must be a sentence/)
  expect(validateUpdate({ id: 'd1', summary: 's', dependsOn: 'd2' }, d, [d])).toMatch(/dependsOn must be a list/)
  expect(validateAdd({ ...FINDING, recommendation: { option: 1, reason: ' ' } }, [])).toMatch(/recommendation\.reason is required/)
  expect(validateUpdate({ id: 'd1', summary: 's', section: 'claudes-call' }, { ...d, state: 'withdrawn' }, [d])).toMatch(/already withdrawn/)
})

test('the add description stays at or under 4,000 characters and carries every rule', () => {
  expect(ADD_DESCRIPTION.length).toBeLessThanOrEqual(4000)
  for (const phrase of RULE_PHRASES) {
    expect(ADD_DESCRIPTION).toContain(phrase)
  }
  expect(ADD_DESCRIPTION).toMatch(/after \/compact or \/clear/)
  expect(ADD_DESCRIPTION).toMatch(/review finding/)
  expect(UPDATE_DESCRIPTION).toMatch(/subagent/)
})

test('a go-ahead, assumption or finding with no recommendation is accepted; a choice still needs one', () => {
  for (const kind of ['go-ahead', 'assumption', 'finding']) {
    expect(validateAdd({ group: 'Recipe sharing', kind, title: 'Push the share-link branch', scenario: 's' }, [])).toBeUndefined()
  }
  expect(validateAdd({ ...FINDING, recommendation: { option: 5, reason: 'r' } }, [])).toMatch(/from 1 to 4/)
  expect(validateAdd({ ...FINDING, recommendation: { option: 1, reason: '' } }, [])).toMatch(/recommendation\.reason is required/)
  expect(validateAdd({ ...GOOD, recommendation: undefined }, [])).toMatch(/recommendation\.option must be the number of one of the options/)
})

test('the tool text says a question is answered in the pane, in its answer box, not in the discussion', () => {
  const kind = JSON.stringify(ADD_INPUT_SCHEMA.properties.kind)
  for (const text of [ADD_DESCRIPTION, kind]) {
    expect(text).toMatch(/question[^.]*types (the|its) answer in the pane's answer box/)
    expect(text).not.toMatch(/answer in the discussion/)
  }
  expect(ADD_DESCRIPTION.slice(0, 4096)).toContain("answer box")
})

test('an option carries pros, cons and notChosen: stored trimmed, empty ones dropped, on add and on update', async () => {
  const $ = fake()
  const options = [
    { label: 'Project root', changes: 'one file', pros: ['  every tool reads it  ', ''], cons: ['a monorepo wants one per package'] },
    { label: 'Per package', pros: [], cons: '  a copy to keep in step  ', notChosen: '  nothing needs settings that differ ' },
  ]
  expect(await addDecision($, { ...GOOD, options, recommendation: { option: 1, reason: 'one place' } })).toHaveProperty('result')
  const [d] = (await readAll($)).decisions
  expect(d!.options[0]).toMatchObject({ pros: ['every tool reads it'], cons: ['a monorepo wants one per package'] })
  expect(d!.options[0]).not.toHaveProperty('notChosen')
  expect(d!.options[1]).toMatchObject({ cons: ['a copy to keep in step'], notChosen: 'nothing needs settings that differ' })
  expect(d!.options[1]).not.toHaveProperty('pros')
  await updateDecision($, { id: 'd1', summary: 'Added option 3, Both', addOptions: [{ label: 'Both', pros: 'no move needed', cons: ['two places to look'], notChosen: 'more to explain' }] })
  expect((await readAll($)).decisions[0]!.options[2]).toMatchObject({ pros: ['no move needed'], cons: ['two places to look'], notChosen: 'more to explain' })
})

test('an older caller\'s why and whyNot are kept as a pro and a con', async () => {
  const $ = fake()
  const options = [
    { label: 'Project root', why: '  every tool reads it  ', whyNot: 'a monorepo wants one per package', pros: ['one place to look'] },
    { label: 'Per package', why: '', whyNot: '   ' },
  ]
  expect(await addDecision($, { ...GOOD, options, recommendation: { option: 1, reason: 'one place' } })).toHaveProperty('result')
  const [d] = (await readAll($)).decisions
  expect(d!.options[0]).toMatchObject({ pros: ['every tool reads it', 'one place to look'], cons: ['a monorepo wants one per package'] })
  expect(d!.options[0]).not.toHaveProperty('why')
  expect(d!.options[1]).not.toHaveProperty('pros')
  expect(d!.options[1]).not.toHaveProperty('cons')
  await updateDecision($, { id: 'd1', summary: 'Added option 3, Both', addOptions: [{ label: 'Both', why: 'no move needed', whyNot: 'two places to look' }] })
  expect((await readAll($)).decisions[0]!.options[2]).toMatchObject({ pros: ['no move needed'], cons: ['two places to look'] })
})

test('pros and cons must be strings, why, whyNot and notChosen a sentence', async () => {
  const $ = fake()
  expect(validateAdd({ ...GOOD, options: [{ label: 'A', pros: ['fine', 3] }] }, [])).toMatch(/option 1 pros must be a list of short phrases/)
  expect(validateAdd({ ...GOOD, options: [{ label: 'A', cons: { a: 1 } }] }, [])).toMatch(/option 1 cons/)
  expect(validateAdd({ ...GOOD, options: [{ label: 'A', why: 3 }] }, [])).toMatch(/why/)
  expect(validateAdd({ ...GOOD, options: [{ label: 'A', whyNot: ['x'] }] }, [])).toMatch(/whyNot/)
  expect(validateAdd({ ...GOOD, options: [{ label: 'A', notChosen: ['x'] }] }, [])).toMatch(/notChosen/)
  await addDecision($, GOOD)
  expect(await updateDecision($, { id: 'd1', summary: 's', addOptions: [{ label: 'B', why: true }] })).toHaveProperty('deny')
  expect(await updateDecision($, { id: 'd1', summary: 's', addOptions: [{ label: 'B', pros: [null] }] })).toHaveProperty('deny')
  for (const schema of [(ADD_INPUT_SCHEMA.properties.options.items as any).properties, (UPDATE_INPUT_SCHEMA.properties.addOptions.items as any).properties]) {
    expect(schema.pros).toMatchObject({ type: 'array', items: { type: 'string' } })
    expect(schema.cons).toMatchObject({ type: 'array', items: { type: 'string' } })
    expect(schema.notChosen.type).toBe('string')
  }
})

test('the recommended option has no notChosen: refused at add, and on an option an update adds and recommends', async () => {
  const $ = fake()
  const options = [{ label: 'A', notChosen: 'why not' }, { label: 'B' }]
  expect(validateAdd({ ...GOOD, options, recommendation: { option: 1, reason: 'r' } }, [])).toMatch(/option 1 is the recommended one, so it has no notChosen/)
  expect(validateAdd({ ...GOOD, options, recommendation: { option: 2, reason: 'r' } }, [])).toBeUndefined()
  await addDecision($, { ...GOOD, options: [{ label: 'A' }, { label: 'B' }], recommendation: { option: 1, reason: 'r' } })
  expect(await updateDecision($, { id: 'd1', summary: 's', addOptions: [{ label: 'C', notChosen: 'x' }], recommendation: { option: 3, reason: 'r' } })).toHaveProperty('deny')
  expect(await updateDecision($, { id: 'd1', summary: 's', addOptions: [{ label: 'C', notChosen: 'x' }] })).toHaveProperty('result')
})

test('the tool descriptions ask for pros, cons and notChosen on every option', () => {
  expect(ADD_DESCRIPTION).toContain("Give every option pros and cons, and each one you don't recommend notChosen")
  expect(ADD_DESCRIPTION).toContain('not paragraphs')
  expect(UPDATE_DESCRIPTION).toContain('addOptions (optional): [{ label, changes, pros, cons, notChosen }]')
  expect(ADD_INPUT_SCHEMA.properties.options.description).toContain('pros and cons')
})

test('decisions_answer records a chat answer as sent, with the quote in the thread', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  expect(ANSWER_TOOL).toBe('mcp__decisions__decisions_answer')
  const result = await answerDecision($, { id: 'd1', option: 1, quote: 'happy with your recommendations' })
  expect(result).toHaveProperty('result')
  const d = (await readAll($)).decisions[0]!
  expect(d.state).toBe('sent')
  expect(d.sentAt).toBeDefined()
  expect(d.answer).toMatchObject({ option: 1 })
  expect(d.thread.at(-1)).toMatchObject({ who: 'person', text: 'Answered in chat: happy with your recommendations' })
})

test('decisions_answer takes the person\'s own words and a condition', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  await answerDecision($, { id: 'd1', text: 'a config folder', condition: 'it is gitignored', quote: 'put it in a config folder, if gitignored' })
  expect((await readAll($)).decisions[0]!.answer).toMatchObject({ text: 'a config folder', condition: 'it is gitignored' })
})

test('decisions_answer refuses an unknown id, a missing option, neither or both, an empty quote, and a sent or withdrawn decision', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  const deny = async (input: Record<string, unknown>) => ((await answerDecision($, input)) as { deny?: string }).deny
  expect(await deny({ id: 'd9', option: 1, quote: 'yes' })).toMatch(/d9/)
  expect(await deny({ id: 'd1', option: 7, quote: 'yes' })).toMatch(/option/)
  expect(await deny({ id: 'd1', quote: 'yes' })).toMatch(/option or text/)
  expect(await deny({ id: 'd1', option: 1, text: 'x', quote: 'yes' })).toMatch(/option or text/)
  expect(await deny({ id: 'd1', option: 1, quote: '  ' })).toMatch(/quote/)
  await answerDecision($, { id: 'd1', option: 1, quote: 'yes' })
  expect(await deny({ id: 'd1', option: 2, quote: 'no, 2' })).toMatch(/sent/)
  const d = (await readAll($)).decisions[0]!
  await write($, { ...d, state: 'withdrawn' })
  expect(await deny({ id: 'd1', option: 1, quote: 'yes' })).toMatch(/withdrawn/)
})

test('decisions_answer refuses another session\'s decision', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  const other = { ...$, session: { ...$.session, id: async () => 'session-2' } }
  expect(await answerDecision(other, { id: 'd1', option: 1, quote: 'yes' })).toHaveProperty('deny')
})

test('a chat answer that changes an earlier answer reopens its dependents', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  await addDecision($, { ...GOOD, title: 'Second', dependsOn: ['d1'] })
  const [d1, d2] = (await readAll($)).decisions
  await write($, { ...d1!, state: 'ready', answer: { option: 1, answeredAt: 't' } })
  await write($, { ...d2!, state: 'ready', answer: { option: 1, answeredAt: 't' } })
  await answerDecision($, { id: 'd1', option: 2, quote: 'actually per package' })
  expect((await readAll($)).decisions[1]!.state).toBe('open')
})

test('the answer description is short and says to use it only with the person\'s own words', () => {
  expect(ANSWER_DESCRIPTION.length).toBeLessThanOrEqual(1200)
  expect(ANSWER_DESCRIPTION).toMatch(/happy with your recommendations/)
  expect(ANSWER_DESCRIPTION).toMatch(/Never/)
})

test("no tool's description or schema Claude sees names a decision row", async () => {
  const registered: any[] = []
  const $: any = { tool: { register: async (t: any) => (registered.push(t), {}) } }
  await registerTools($)
  expect(registered.length).toBeGreaterThanOrEqual(5)
  for (const t of registered) {
    const text = JSON.stringify([t.description, t.inputSchema])
    expect(text).not.toMatch(/\brows? \d+/)
    expect(text).not.toMatch(/\(\d{3}\)/)
  }
})

test('the ↻ line of an update and a chat answer are marked as seen by the main session, which made them', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  await updateDecision($, { id: 'd1', summary: 'Recommendation moved to 2', recommendation: { option: 2, reason: 'simpler' } })
  expect((await readAll($)).decisions[0]!.thread.at(-1)).toMatchObject({ text: '↻ Recommendation moved to 2', seenByMain: true })
  await answerDecision($, { id: 'd1', option: 1, quote: 'root is fine' })
  expect((await readAll($)).decisions[0]!.thread.at(-1)).toMatchObject({ who: 'person', seenByMain: true })
})

// Supersedes (spec 11): a decision that replaces an earlier one says so, and the earlier one is marked.

test('supersedes marks the earlier decision superseded, with a line saying what replaced it', async () => {
  const $ = fake()
  await addDecision($, GOOD)
  const added = await addDecision($, { ...GOOD, title: 'Where the config file lives now', supersedes: 'd1' })
  expect(added).toEqual({ result: 'Added d2 to the pane. 1 open.' })
  const { decisions } = await readAll($)
  const old = decisions.find(d => d.id === 'd1')!
  expect(old.state).toBe('superseded')
  expect(old.supersededBy).toBe('d2')
  expect(old.thread.at(-1)?.text).toBe('Replaced by d2, Where the config file lives now.')
  expect(decisions.find(d => d.id === 'd2')?.supersedes).toBe('d1')
})

test('supersedes is refused for an unknown id, one already superseded or withdrawn, and another session\'s', async () => {
  const $ = fake()
  expect(await addDecision($, { ...GOOD, supersedes: 'd9' })).toEqual({ deny: 'decisions_add refused: supersedes d9: no such decision in this session.' })
  const first = await create($, { kind: 'choice', title: 't', scenario: 's', options: [{ id: 1, label: 'a' }], sources: [], dependsOn: [] })
  await write($, { ...first, state: 'withdrawn' })
  expect(await addDecision($, { ...GOOD, supersedes: first.id })).toEqual({ deny: `decisions_add refused: supersedes ${first.id}: it is already withdrawn.` })
  const other = await create($, { kind: 'choice', title: 't', scenario: 's', options: [{ id: 1, label: 'a' }], sources: [], dependsOn: [] })
  await write($, { ...other, session: 'session-2' })
  expect(await addDecision($, { ...GOOD, supersedes: other.id })).toEqual({ deny: `decisions_add refused: supersedes ${other.id}: no such decision in this session.` })
  expect((await readAll($)).decisions).toHaveLength(1)
})

test('the add schema offers supersedes, and the description names it', () => {
  expect((ADD_INPUT_SCHEMA.properties as any).supersedes.type).toBe('string')
  expect(ADD_DESCRIPTION).toMatch(/supersedes/)
})
