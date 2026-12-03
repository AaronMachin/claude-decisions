import { reopenDependents } from './dependents'
import { SESSION_DESCRIPTION, SESSION_INPUT_SCHEMA } from './session'
import { GET_DESCRIPTION, GET_INPUT_SCHEMA, RELATED_DESCRIPTION, RELATED_INPUT_SCHEMA, SEARCH_DESCRIPTION, SEARCH_INPUT_SCHEMA } from './search'
import { fixedOptionsFor } from './kind-options'
import { problemFields, validateProblem } from './problem'
import { create, readAll, readOne, write } from './store'
import type { Answer, Decision, Kind, Section, StoreCtx } from './store'

export const ADD_TOOL = 'mcp__decisions__decisions_add'
export const LIST_TOOL = 'mcp__decisions__decisions_list'
export const UPDATE_TOOL = 'mcp__decisions__decisions_update'
export const ANSWER_TOOL = 'mcp__decisions__decisions_answer'

export const ADD_DESCRIPTION = `Adds one decision to the decisions pane, where the person answers it. Use it for every question, decision, assumption, go-ahead or review finding you would otherwise put to the person in chat, and never use AskUserQuestion: call this tool instead. Write one line in chat saying what you added (such as "Added 2 decisions to the pane, 1 blocks the plan") and carry on with anything that does not depend on the answer. Never list the decisions in chat.

WHEN TO USE IT
Whenever you are about to ask the person something. If you catch yourself writing "should I", "do you want", "which would you prefer" or a numbered list of questions, call this tool instead. One call per decision. Only the main session calls it: a subagent's call is refused, so a subagent reports back and the main session adds the decisions.

Call decisions_list at the start of a conversation and after /compact or /clear, and check what is already open, answered or parked. Never add a decision that is already there, and never ask again what has been answered or parked. If an earlier answer settles the point, act on it.

REVIEWS: when asked to review, audit, check or find problems (even "tell me what to do about them"), every problem is one finding decision with a recommendation, whether or not you have a question. Your chat reply is only the one line saying how many you added. Do not use it for things you can read in the code, status updates, or cheap choices that are plainly yours: say those in chat.

THE FIELDS
group (always give one): the piece of work, such as "Sharing links" or "Search review". Reuse the exact text for the same work.
kind (required): choice, go-ahead, assumption, finding or question. Only choice takes options; a question has none and the person types its answer in the pane's answer box. section (optional): needs-you (default), claudes-call or already-decided.
title (required): a short plain sentence for someone who has not read the conversation, such as "Where the config file lives". No ticket shorthand, no abbreviations you invented, no function or class names as the headline. A finding's title starts with the area it is about, such as "Image uploads: one user can use another's quota".
scenario (required): a concrete example of what happens today, for someone who was not in the conversation. Not "the lookup could be slow" but "run from a subfolder, it takes eight seconds walking up to the root".
options (choice only, 1 to 12): each is { label, changes, pros, cons, notChosen }. label: a few words. changes: what it would take and what changes if chosen. Give every option pros and cons, and each one you don't recommend notChosen (why not), in short phrases, not paragraphs. Numbered from 1.
recommendation (required for a choice): { option, reason }. option is the NUMBER of the option you would pick, and reason is why, in a sentence. Always give one, even when it is close.
sources, dependsOn (ids to answer first, such as "d2"), blocks (what cannot go on until this is answered) and supersedes (the id this replaces) are optional.

WHAT COMES BACK
Answers do not come back through this tool: they arrive later as a prompt that carries each decision's id, the chosen option, any condition and any discussion you didn't see. Treat a condition as part of the answer; never assume an answer you were not given.

REFUSALS
A decision is refused, with the reason, when a field is missing or blank, an option or recommendation is wrong for the kind, or dependsOn names an unknown id. Fix the field and call again; do not ask in chat instead.

EXAMPLE
group "Config file plan", kind "choice", title "Where the config file lives", scenario "It runs from packages/api and needs settings.", options [{ label "Project root", changes "one file at the root", pros ["one place to look"] }, { label "Per package", changes "a file in each package", cons ["copies drift"], notChosen "no package needs its own" }], recommendation { option 1, reason "other tools read from the root" }.`

export const LIST_DESCRIPTION =
  'Lists the decisions in the decisions pane that are still open, answered but not yet sent, or parked. Call it at the start of a conversation and after /clear or compaction, and before adding a decision, so you never ask again what is already there. Answered and sent decisions are left out.'

/** An option's fields, the same on decisions_add and on decisions_update's addOptions. why and whyNot are still taken from older callers. */
const OPTION_PROPERTIES = {
  label: { type: 'string' },
  changes: { type: 'string', description: 'What it would take and what changes if chosen.' },
  pros: { type: 'array', items: { type: 'string' }, description: 'The case for it: short phrases, one item each. Strongly recommended on every option.' },
  cons: { type: 'array', items: { type: 'string' }, description: 'The case against it: short phrases, one item each. Strongly recommended on every option.' },
  notChosen: {
    type: 'string',
    description: "Why you didn't recommend it, in a sentence. Strongly recommended on every option but the recommended one, where it is refused.",
  },
}

export const ADD_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    group: { type: 'string', description: 'The piece of work this belongs to. Reuse the exact text for the same work.' },
    kind: {
      type: 'string',
      enum: ['choice', 'go-ahead', 'assumption', 'finding', 'question'],
      description:
        'choice: pick between your numbered options. go-ahead: yes or no to an action with side effects (1 Yes, 2 No). assumption: something you assumed and are carrying on with (1 Right, 2 Wrong). finding: one finding of a review, title starting with the area it is about (1 Agree, 2 Already decided, 3 Disagree, 4 Not sure). question: a fact only the person knows, with no options; the person types the answer in the pane\'s answer box. Only choice takes options; the others get theirs from the tool and a call that gives options is refused.',
    },
    section: {
      type: 'string',
      enum: ['needs-you', 'claudes-call', 'already-decided'],
      description:
        'Where it shows in its group. needs-you (default): the person must decide. claudes-call: you have decided and acted unless they overrule you. already-decided: an earlier answer or the code settles it. For a large review put only what needs the person in needs-you. For the other two, recommendation.reason says what you decided or what settles it.',
    },
    isTask: {
      type: 'boolean',
      description:
        'True for something only the person can do (sign in, run a command), shown in a "For you to do" tab. kind must be go-ahead; give no options and no recommendation. The scenario carries the steps. They answer 1 Done or 2 Cannot do it.',
    },
    title: { type: 'string', description: 'Plain title, readable without the conversation.' },
    problem: { type: 'string', description: 'Optional: one line, at most 140 characters, saying what the decision is about; written for you when left out.' },
    scenario: { type: 'string', description: 'A concrete example of what happens, for someone who was not in the conversation.' },
    options: {
      type: 'array',
      minItems: 1,
      maxItems: 12,
      description:
        "Required for choice only; refused for every other kind. Give every option its pros and cons, and every option you don't recommend its notChosen, each as a sentence or short phrases, not paragraphs.",
      items: {
        type: 'object',
        properties: OPTION_PROPERTIES,
        required: ['label'],
      },
    },
    recommendation: {
      type: 'object',
      properties: {
        option: { type: 'number', description: 'The number of the recommended option, 1 for the first.' },
        reason: { type: 'string' },
      },
      required: ['option', 'reason'],
    },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        properties: { label: { type: 'string' }, path: { type: 'string' } },
        required: ['label', 'path'],
      },
    },
    dependsOn: { type: 'array', items: { type: 'string' }, description: 'Ids of decisions to answer first.' },
    blocks: { type: 'string', description: 'What cannot go on until this is answered, in words.' },
    supersedes: {
      type: 'string',
      description:
        'The id of an earlier decision of this session that this one replaces, such as "d4" when the person changed their mind. The earlier one is marked superseded. Find earlier decisions with decisions_search.',
    },
  },
  required: ['kind', 'title', 'scenario'],
}

export const UPDATE_DESCRIPTION = `Revises a decision that is already in the decisions pane: adds an option, or moves the recommendation. The earlier version is kept, and the thread shows a line for the change.

WHEN TO USE IT
The person sometimes asks about a decision from the pane. Their message then starts "On decision <n> · <title>:", where <n> is the decision's number (decision 3 is d3). Answer the question in chat, as you would any question. That message is a question, not the answer: never treat it as the person choosing an option. Call this tool only when your answer means the decision itself should change, for example the question showed a third option nobody had listed, or a different option is now the better pick.

THE FIELDS
id (required): the decision, such as "d3".
summary (required): one plain line for the thread, such as "Added option 3, Per workspace" or "Recommendation moved to 2".
addOptions (optional): [{ label, changes, pros, cons, notChosen }] appended after the existing options, so they take the next numbers. Give each its pros and cons, and notChosen unless this call recommends it, as for decisions_add. A decision has 12 options at most.
recommendation (optional): { option, reason }. option is the option's NUMBER, counting any you add in this call.
Give at least one of addOptions, recommendation, dependsOn, blocks, section (a decision moved to another section, for example into needs-you) and problem.

REFUSALS
Only the main session calls this; a subagent's call is refused. Refused, with the reason in the result, when the id is unknown, the decision is already sent, the summary is blank, nothing is given to change, an added option has no label or there would be more than 12, or the recommendation names an option that does not exist. Fix the named field and call again.`

export const UPDATE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'The decision, such as "d3".' },
    summary: { type: 'string', description: 'One plain line for the thread, such as "Added option 3, Per workspace".' },
    problem: { type: 'string', description: 'Optional: replaces the one line, at most 140 characters, saying what the decision is about.' },
    addOptions: {
      type: 'array',
      items: {
        type: 'object',
        properties: OPTION_PROPERTIES,
        required: ['label'],
      },
    },
    recommendation: {
      type: 'object',
      properties: { option: { type: 'number' }, reason: { type: 'string' } },
      required: ['option', 'reason'],
    },
    dependsOn: { type: 'array', items: { type: 'string' }, description: 'Replaces the list of decisions to answer first (such as "d2"). Refused for an unknown id, itself or a loop.' },
    blocks: { type: 'string', description: 'Replaces what cannot go on until this is answered, in words. Empty clears it.' },
    section: {
      type: 'string',
      enum: ['needs-you', 'claudes-call', 'already-decided'],
      description: 'Moves the decision, for example a finding a discussion showed needs the person. Refused once it is answered.',
    },
  },
  required: ['id', 'summary'],
}

const LIST_INPUT_SCHEMA = { type: 'object', properties: {} }

export const ANSWER_DESCRIPTION = `Records an answer the person gave in the chat instead of the pane. Use it only when their own message answers a decision that is in the pane: for example "happy with your recommendations" answers every open decision you had recommended for, each with its recommended option. Give the option they chose, or text with their answer in their words, an optional condition, and quote: their message, verbatim. The decision is marked sent, since you already have the answer, and the pane shows it with the quote. Never use it to answer on the person's behalf without their words, or for a decision their message doesn't answer.`

export const ANSWER_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'The decision, such as "d3".' },
    option: { type: 'number', description: 'The number of the option they chose. Give this or text.' },
    text: { type: 'string', description: 'Their answer in their own words, when it is not one of the options.' },
    condition: { type: 'string', description: 'Optional: a condition they put on it ("only if ...").' },
    quote: { type: 'string', description: "The person's chat message the answer came from, verbatim." },
  },
  required: ['id', 'quote'],
}

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim() === ''
}

/**
 * The refusal for an option whose case is the wrong shape, or undefined. pros and cons are a list of phrases or one
 * string; why, whyNot and notChosen are a sentence. `recommended` is the option the call recommends, which can't
 * also say why it wasn't picked.
 */
function caseRefusal(tool: string, options: any[], firstNumber: number, recommended?: number): string | undefined {
  for (const [index, option] of options.entries()) {
    const number = firstNumber + index
    for (const field of ['pros', 'cons']) {
      const value = option?.[field]
      if (value === undefined || typeof value === 'string') {
        continue
      }
      if (!Array.isArray(value) || value.some((item: unknown) => typeof item !== 'string')) {
        return `${tool} refused: option ${number} ${field} must be a list of short phrases (strings), or left out.`
      }
    }
    for (const field of ['why', 'whyNot', 'notChosen']) {
      if (option?.[field] !== undefined && typeof option[field] !== 'string') {
        return `${tool} refused: option ${number} ${field} must be a sentence (a string), or left out.`
      }
    }
    if (number === recommended && !isBlank(option?.notChosen)) {
      return `${tool} refused: option ${number} is the recommended one, so it has no notChosen. Leave it out, or give it to the options you didn't recommend.`
    }
  }

  return undefined
}

function phrases(value: unknown): string[] {
  const list = typeof value === 'string' ? [value] : Array.isArray(value) ? value : []

  return list.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim())
}

/** An option's pros, cons and notChosen, trimmed, the empty ones dropped. An older caller's why is a pro, whyNot a con. */
function cases(option: any): { pros?: string[]; cons?: string[]; notChosen?: string } {
  const pros = [...phrases(option?.why), ...phrases(option?.pros)]
  const cons = [...phrases(option?.whyNot), ...phrases(option?.cons)]

  return {
    ...(pros.length > 0 ? { pros } : {}),
    ...(cons.length > 0 ? { cons } : {}),
    ...(isBlank(option?.notChosen) ? {} : { notChosen: String(option.notChosen).trim() }),
  }
}

const KINDS: Kind[] = ['choice', 'go-ahead', 'assumption', 'finding', 'question']
const SECTIONS: Section[] = ['needs-you', 'claudes-call', 'already-decided']

/** The refusal text for a malformed add, or undefined when it's fine. */
export function validateAdd(input: Record<string, any>, existingIds: string[]): string | undefined {
  for (const field of ['title', 'scenario', 'kind']) {
    if (isBlank(input[field])) {
      const how = field === 'scenario' ? 'a concrete example of what happens' : 'it in plain words'
      return `decisions_add refused: ${field} is required. Write ${how} and call again.`
    }
  }
  if (!KINDS.includes(input.kind)) {
    return `decisions_add refused: kind must be one of ${KINDS.join(', ')}.`
  }
  const problem = validateProblem(input.problem, 'decisions_add')
  if (problem !== undefined) {
    return problem
  }
  const kind: Kind = input.kind
  const isTask = input.isTask === true
  if (input.section !== undefined && !SECTIONS.includes(input.section)) {
    return `decisions_add refused: section must be one of ${SECTIONS.join(', ')}.`
  }
  if (isTask && kind !== 'go-ahead') {
    return 'decisions_add refused: isTask needs kind go-ahead. The options are Done and Cannot do it, filled in for you.'
  }
  if (isTask && input.section !== undefined && input.section !== 'needs-you') {
    return 'decisions_add refused: a task is always in needs-you. Leave section out.'
  }
  const fixed = fixedOptionsFor(kind, isTask)
  const options = input.options
  if (fixed !== undefined || kind === 'question') {
    if (options !== undefined) {
      const what = fixed ? `the options of a ${isTask ? 'task' : kind} are fixed (${fixed.map((o, i) => `${i + 1} ${o.label}`).join(', ')})` : 'a question has no options'
      return `decisions_add refused: options: ${what}. Leave options out and call again.`
    }
    if (fixed === undefined || isTask) {
      if (input.recommendation !== undefined) {
        return `decisions_add refused: recommendation: ${isTask ? 'a task' : 'a question'} has none. Leave it out and call again.`
      }
    } else if (input.recommendation !== undefined) {
      const number = input.recommendation?.option
      if (!Number.isInteger(number) || number < 1 || number > fixed.length) {
        return `decisions_add refused: recommendation.option must be a number from 1 to ${fixed.length} when kind is ${kind}.`
      }
      if (isBlank(input.recommendation.reason)) {
        return 'decisions_add refused: recommendation.reason is required. Say why in a sentence and call again.'
      }
    }
  } else {
    if (!Array.isArray(options) || options.length < 1 || options.length > 12) {
      return 'decisions_add refused: options needs 1 to 12. Split a bigger choice into two decisions.'
    }
    for (const [index, option] of options.entries()) {
      if (isBlank(option?.label)) {
        return `decisions_add refused: option ${index + 1} has no label.`
      }
    }
    const badCase = caseRefusal('decisions_add', options, 1, input.recommendation?.option)
    if (badCase !== undefined) {
      return badCase
    }
    const recommendation = input.recommendation
    const number = recommendation?.option
    if (!Number.isInteger(number) || number < 1 || number > options.length) {
      return 'decisions_add refused: recommendation.option must be the number of one of the options.'
    }
    if (isBlank(recommendation.reason)) {
      return 'decisions_add refused: recommendation.reason is required. Say why in a sentence and call again.'
    }
  }
  for (const id of input.dependsOn ?? []) {
    if (!existingIds.includes(id)) {
      return `decisions_add refused: dependsOn ${id}: no such decision.`
    }
  }

  return undefined
}

/** The refusal text for a malformed update, or undefined when it's fine. */
export function validateUpdate(input: Record<string, any>, d: Decision | undefined, all: Decision[] = []): string | undefined {
  if (!d) {
    return `decisions_update refused: ${String(input.id)}: no such decision.`
  }
  if (['sent', 'superseded', 'withdrawn'].includes(d.state)) {
    return `decisions_update refused: ${d.id} is already ${d.state}; add a new decision instead.`
  }
  if (isBlank(input.summary)) {
    return 'decisions_update refused: summary is required. Say what changed in one line.'
  }
  const problem = validateProblem(input.problem, 'decisions_update')
  if (problem !== undefined) {
    return problem
  }
  const added: any[] = input.addOptions ?? []
  // A blank problem counts as not given (row 287), so it is no change on its own.
  const hasProblem = typeof input.problem === 'string' && input.problem.trim() !== ''
  if (added.length === 0 && !hasProblem && ['recommendation', 'dependsOn', 'blocks', 'section'].every(f => input[f] === undefined)) {
    return 'decisions_update refused: nothing to change. Give addOptions, recommendation, dependsOn, blocks or section.'
  }
  const isFixed = fixedOptionsFor(d.kind, d.isTask === true) !== undefined || d.kind === 'question'
  if (added.length > 0 && isFixed) {
    return `decisions_update refused: addOptions: the options of a ${d.isTask ? 'task' : d.kind} are fixed.`
  }
  if (input.recommendation !== undefined && (d.kind === 'question' || d.isTask)) {
    return `decisions_update refused: recommendation: ${d.isTask ? 'a task' : 'a question'} has none.`
  }
  if (input.section !== undefined) {
    if (!SECTIONS.includes(input.section)) {
      return `decisions_update refused: section must be one of ${SECTIONS.join(', ')}.`
    }
    if (d.state === 'ready') {
      return `decisions_update refused: ${d.id} is already answered, so it has left its section.`
    }
    if (d.isTask && input.section !== 'needs-you') {
      return 'decisions_update refused: a task is always in needs-you.'
    }
  }
  if (input.blocks !== undefined && typeof input.blocks !== 'string') {
    return 'decisions_update refused: blocks must be a sentence, or an empty string to clear it.'
  }
  if (input.dependsOn !== undefined) {
    if (!Array.isArray(input.dependsOn)) {
      return 'decisions_update refused: dependsOn must be a list of decision ids.'
    }
    const known = new Map(all.map(x => [x.id, x]))
    for (const id of input.dependsOn) {
      if (id === d.id) {
        return `decisions_update refused: dependsOn ${id}: a decision cannot depend on itself.`
      }
      if (!known.has(id)) {
        return `decisions_update refused: dependsOn ${id}: no such decision.`
      }
    }
    const reaches = (from: string, seen: Set<string>): boolean => {
      if (from === d.id) {
        return true
      }
      if (seen.has(from)) {
        return false
      }
      seen.add(from)

      return (known.get(from)?.dependsOn ?? []).some(next => reaches(next, seen))
    }
    const loop = (input.dependsOn as string[]).find(id => reaches(id, new Set()))
    if (loop !== undefined) {
      return `decisions_update refused: dependsOn ${loop}: that would make a loop, ${loop} already depends on ${d.id}.`
    }
  }
  for (const [index, option] of added.entries()) {
    if (isBlank(option?.label)) {
      return `decisions_update refused: option ${d.options.length + index + 1} has no label.`
    }
  }
  const badCase = caseRefusal('decisions_update', added, d.options.length + 1, input.recommendation?.option)
  if (badCase !== undefined) {
    return badCase
  }
  const total = d.options.length + added.length
  if (total > 12) {
    return 'decisions_update refused: a decision has at most 12 options.'
  }
  if (input.recommendation !== undefined) {
    const number = input.recommendation?.option
    if (!Number.isInteger(number) || number < 1 || number > total) {
      return 'decisions_update refused: recommendation.option must be the number of one of the options.'
    }
    if (isBlank(input.recommendation.reason)) {
      return 'decisions_update refused: recommendation.reason is required. Say why in a sentence and call again.'
    }
  }

  return undefined
}

/** Applies an update: keeps the version it replaces, adds a ↻ line to the thread, writes the file. `onUpdated` gets the decision as written. */
export async function updateDecision(
  $: StoreCtx,
  input: Record<string, any>,
  onUpdated?: (d: Decision) => void,
): Promise<{ result: string } | { deny: string }> {
  const d = typeof input.id === 'string' ? await readOne($, input.id) : undefined
  const reason = validateUpdate(input, d, (await readAll($)).decisions)
  if (reason !== undefined || !d) {
    return { deny: reason ?? 'decisions_update refused: no such decision.' }
  }
  const { revisions: _r, thread: _t, ...before } = d
  const at = new Date().toISOString()
  const summary = String(input.summary).trim()
  const added = ((input.addOptions ?? []) as any[]).map((o, index) => ({
    id: d.options.length + index + 1,
    label: String(o.label).trim(),
    ...(isBlank(o.changes) ? {} : { changes: String(o.changes).trim() }),
    ...cases(o),
    fromDiscussion: true,
  }))
  const next: Decision = {
    ...d,
    ...problemFields(input.problem),
    options: [...d.options, ...added],
    recommendation: input.recommendation
      ? { option: input.recommendation.option, reason: String(input.recommendation.reason).trim() }
      : d.recommendation,
    ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
    ...(input.blocks !== undefined ? (isBlank(input.blocks) ? { blocks: undefined } : { blocks: String(input.blocks).trim() }) : {}),
    ...(input.section !== undefined ? { section: input.section } : {}),
    revisions: [...d.revisions, { at, summary, before }],
    thread: [...d.thread, { who: 'claude', text: `↻ ${summary}`, at, revision: d.revisions.length, seenByMain: true }],
  }
  await write($, next)
  onUpdated?.(next)

  return { result: `Updated ${d.id}: ${summary}. The earlier version is kept in the thread.` }
}

/** The refusal text for a chat answer, or undefined when it's fine. */
export function validateAnswer(input: Record<string, any>, d: Decision | undefined): string | undefined {
  if (!d) {
    return `decisions_answer refused: ${String(input.id)}: no such decision.`
  }
  if (['sent', 'superseded', 'withdrawn'].includes(d.state)) {
    return `decisions_answer refused: ${d.id} is already ${d.state}.`
  }
  if ((input.option === undefined) === isBlank(input.text)) {
    return 'decisions_answer refused: give an option or text, one of them.'
  }
  if (input.option !== undefined && !d.options.some(o => o.id === input.option)) {
    return `decisions_answer refused: option ${String(input.option)} is not one of ${d.id}'s options.`
  }
  if (input.condition !== undefined && typeof input.condition !== 'string') {
    return 'decisions_answer refused: condition must be a sentence, or left out.'
  }
  if (isBlank(input.quote)) {
    return "decisions_answer refused: quote is required: the person's chat message, verbatim."
  }

  return undefined
}

/** A chat answer (row 263): the answer, sent at once since Claude already has it, the quote in the thread, and dependents reopened as for any changed answer. */
export async function answerDecision($: StoreCtx, input: Record<string, any>): Promise<{ result: string } | { deny: string }> {
  const d = typeof input.id === 'string' ? await readOne($, input.id) : undefined
  const reason = validateAnswer(input, d)
  if (reason !== undefined || !d) {
    return { deny: reason ?? 'decisions_answer refused: no such decision.' }
  }
  const at = new Date().toISOString()
  const condition = isBlank(input.condition) ? undefined : String(input.condition).trim()
  const answer: Answer = {
    ...(input.option !== undefined ? { option: input.option as number } : { text: String(input.text).trim() }),
    ...(condition !== undefined ? { condition } : {}),
    answeredAt: at,
  }
  const previous = d.answer
  const next: Decision = {
    ...d,
    state: 'sent',
    sentAt: at,
    answer,
    thread: [...d.thread, { who: 'person', text: `Answered in chat: ${String(input.quote).trim()}`, at, seenByMain: true }],
  }
  await write($, next)
  const changed = previous !== undefined && (previous.option !== answer.option || previous.text !== answer.text || previous.condition !== condition)
  const reopened = changed ? (await reopenDependents($, next, previous)).reopened : []

  return { result: `Recorded ${d.id} as answered in chat and sent.${reopened.length > 0 ? ` Reopened ${reopened.join(', ')}.` : ''}` }
}

const WAITING = ['open', 'live']

/** Adds a decision. `onAdded` gets the decision as written. */
/** Why `supersedes` can't name that decision, or undefined when it can. Only this session's, and only one still standing. */
function supersedesRefusal(id: unknown, decisions: Decision[]): string | undefined {
  if (id === undefined) {
    return undefined
  }
  const d = decisions.find(x => x.id === id)
  if (typeof id !== 'string' || d === undefined) {
    return `decisions_add refused: supersedes ${String(id)}: no such decision in this session.`
  }
  if (d.state === 'superseded' || d.state === 'withdrawn') {
    return `decisions_add refused: supersedes ${id}: it is already ${d.state}.`
  }

  return undefined
}

export async function addDecision(
  $: StoreCtx,
  input: Record<string, any>,
  onAdded?: (d: Decision) => void,
): Promise<{ result: string } | { deny: string }> {
  const { decisions } = await readAll($)
  const reason = validateAdd(input, decisions.map(d => d.id)) ?? supersedesRefusal(input.supersedes, decisions)
  if (reason !== undefined) {
    return { deny: reason }
  }
  const replaced = decisions.find(d => d.id === input.supersedes)
  const kind: Kind = input.kind
  const isTask = input.isTask === true
  const fixed = fixedOptionsFor(kind, isTask)
  const options = fixed
    ? fixed.map((o, index) => ({ id: index + 1, label: o.label, changes: o.changes }))
    : kind === 'question'
      ? []
      : input.options.map((o: any, index: number) => ({
          id: index + 1,
          label: o.label.trim(),
          ...(isBlank(o.changes) ? {} : { changes: o.changes.trim() }),
          ...cases(o),
        }))
  const made = await create($, {
    group: isBlank(input.group) ? undefined : String(input.group).trim(),
    kind,
    title: input.title.trim(),
    ...problemFields(input.problem),
    scenario: input.scenario.trim(),
    options,
    ...(input.recommendation ? { recommendation: { option: input.recommendation.option, reason: input.recommendation.reason.trim() } } : {}),
    sources: input.sources ?? [],
    dependsOn: input.dependsOn ?? [],
    ...(isBlank(input.blocks) ? {} : { blocks: input.blocks.trim() }),
    ...(isTask ? { isTask: true } : {}),
    ...(replaced ? { supersedes: replaced.id } : {}),
  }, input.section ?? 'needs-you')
  if (replaced) {
    const at = new Date().toISOString()
    await write($, {
      ...replaced,
      state: 'superseded',
      supersededBy: made.id,
      thread: [...replaced.thread, { who: 'claude', text: `Replaced by ${made.id}, ${made.title}.`, at }],
    })
  }
  onAdded?.(made)
  const open = decisions.filter(d => WAITING.includes(d.state) && d.id !== replaced?.id).length + 1

  return { result: `Added ${made.id} to the pane. ${open} open.` }
}

function line(d: Decision): string {
  const group = `[${d.group ?? 'Other'}]`
  const chosen = d.options.find(o => o.id === d.answer?.option)

  if (d.state === 'ready') {
    return `${d.id} ${group} ready, answered ${chosen ? `${chosen.id} ${chosen.label}` : 'with text'}, not sent yet: ${d.title}.`
  }
  if (d.state === 'parked') {
    return `${d.id} ${group} parked (${d.parkedReason ?? 'no reason given'}): ${d.title}.`
  }
  const options = d.options.length > 0 ? ` Options: ${d.options.map(o => `${o.id} ${o.label}`).join(', ')}.` : ''
  const recommended = d.recommendation ? ` Recommended: ${d.recommendation.option}.` : ''
  const reopened = d.reopenedBy ? ` Reopened because ${d.reopenedBy.id} changed.` : ''
  const kind = d.isTask ? ' for the person to do' : d.kind === 'choice' ? '' : ` ${d.kind}`

  return `${d.id} ${group} ${d.state}${kind}: ${d.title}.${options}${recommended}${reopened}`
}

const FOLDED: { section: Section; name: string }[] = [
  { section: 'claudes-call', name: "Claude's call" },
  { section: 'already-decided', name: 'Already decided' },
]

export async function listDecisions($: StoreCtx): Promise<{ result: string }> {
  const { decisions } = await readAll($)
  const isOpen = (d: Decision) => WAITING.includes(d.state)
  const waiting = decisions.filter(d => isOpen(d) && d.section === 'needs-you')
  const folded = FOLDED.map(f => ({ ...f, ids: decisions.filter(d => isOpen(d) && d.section === f.section).map(d => d.id) }))
  const ready = decisions.filter(d => d.state === 'ready')
  const parked = decisions.filter(d => d.state === 'parked')

  if (waiting.length + ready.length + parked.length + folded.reduce((n, f) => n + f.ids.length, 0) === 0) {
    return { result: 'No open decisions in the pane.' }
  }
  const parts = [
    waiting.length > 0 ? `${waiting.length} waiting for the person` : '',
    ready.length > 0 ? `${ready.length} answered but not sent` : '',
    parked.length > 0 ? `${parked.length} parked` : '',
  ].filter(Boolean)
  const foldedLines = folded
    .filter(f => f.ids.length > 0)
    .map(f => `${f.name} (${f.ids.length}, not waiting for the person, they can overrule): ${f.ids.join(', ')}.`)
  const head = parts.length > 0 ? `Decisions in the pane: ${parts.join(', ')}.` : 'Nothing is waiting for the person.'

  return { result: [head, ...[...waiting, ...ready, ...parked].map(line), ...foldedLines].join('\n') }
}

export async function registerTools($: { tool: { register: (spec: any) => Promise<unknown> } }): Promise<void> {
  await $.tool.register({
    name: 'decisions_add',
    description: ADD_DESCRIPTION,
    inputSchema: ADD_INPUT_SCHEMA,
    isDeferred: false,
  })
  await $.tool.register({
    name: 'decisions_list',
    description: LIST_DESCRIPTION,
    inputSchema: LIST_INPUT_SCHEMA,
    isDeferred: false,
  })
  await $.tool.register({
    name: 'decisions_update',
    description: UPDATE_DESCRIPTION,
    inputSchema: UPDATE_INPUT_SCHEMA,
    isDeferred: false,
  })
  await $.tool.register({
    name: 'decisions_answer',
    description: ANSWER_DESCRIPTION,
    inputSchema: ANSWER_INPUT_SCHEMA,
    isDeferred: false,
  })
  await $.tool.register({
    name: 'decisions_session',
    description: SESSION_DESCRIPTION,
    inputSchema: SESSION_INPUT_SCHEMA,
    isDeferred: false,
  })
  await $.tool.register({ name: 'decisions_search', description: SEARCH_DESCRIPTION, inputSchema: SEARCH_INPUT_SCHEMA, isDeferred: false })
  await $.tool.register({ name: 'decisions_get', description: GET_DESCRIPTION, inputSchema: GET_INPUT_SCHEMA, isDeferred: false })
  await $.tool.register({ name: 'decisions_related', description: RELATED_DESCRIPTION, inputSchema: RELATED_INPUT_SCHEMA, isDeferred: false })
}
