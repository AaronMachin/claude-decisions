import { forgetFields } from './pane/field'
import { arrowTarget, drawnStops, focusMove } from './pane/arrows'
import { followResume } from './resume'
import type { Register } from 'claude-code'

import { renderBand } from './band'
import { configureFocusKey } from './focus-key'
import { changed, followFocus, isTabKey, openFocused, openForNewDecision, refreshStatus, renderPane } from './pane/render'
import { configure, onTurnComplete, onTurnStart } from './discuss'
import { addContextBlock, addRulesSection, answerAskUserQuestion, noteAtSessionStart, noteOnSubmit, nudgeAfterTurn, onCompact, refuseSubagent } from './integrate'
import { PANE_ID, dropWanted, isLanding, readView } from './pane/decision'
import { startProblem } from './problem'
import { isStandingDown, refusal, setStandingDown, standingDown } from './stand-down'
import { dropRefresh } from './pane/session-tab'
import { SESSION_TOOL, addCapturedLinks, captureLinks, carryOver, sessionTool } from './session'
import { READ_TOOLS, readTool } from './search'
import { ADD_TOOL, ANSWER_TOOL, LIST_TOOL, UPDATE_TOOL, addDecision, answerDecision, listDecisions, registerTools, updateDecision } from './tool'

const adoptedFor = new Set<string>()

/** Follows a resume once per session id: adopts the earlier session's decisions and redraws. */
async function adoptFromConversation($: any): Promise<void> {
  try {
    const id = await $.session.id()
    if (adoptedFor.has(id)) {
      return
    }
    const from = await followResume($)
    let seen = 0
    try {
      seen = (await $.session.messages()).length
    } catch {
      seen = 0
    }
    if (seen > 0) {
      adoptedFor.add(id)
    }
    if (from.length > 0) {
      await changed($)
    }
  } catch {
    // Following a resume is best effort; the pane still offers other sessions when it is empty.
  }
}

export const register: Register = (on, options) => {
  configure(options)
  configureFocusKey((options as { focusKey?: unknown } | undefined)?.focusKey)

  // The one hook that always runs: it works out, each session, whether to stand down. Every other hook passes the event on while it is set.
  on('session.start', async ($, e, next) => {
    const standing = await standingDown($)
    setStandingDown(standing)
    if (standing) {
      return next(e)
    }
    await $.command.register({ name: 'decisions', description: 'Open the decisions pane' })
    await registerTools($)
    await refreshStatus($).catch(() => undefined)
    await noteAtSessionStart($).catch(() => undefined)
    // A resume in a new process comes back under a new session id: take over the decisions the
    // conversation already has (row 291). The conversation may not be loaded yet, so the first
    // turn tries again.
    $.clock.after(1000, () => void adoptFromConversation($))

    return next(e)
  })

  on('command.run', { command: 'decisions' }, ($, e, next) => (isStandingDown() ? next(e) : openFocused($)))

  on('tool.call', { tool: ADD_TOOL }, async ($, e) => {
    if (isStandingDown()) {
      return refusal(ADD_TOOL)
    }
    const refused = refuseSubagent(e)
    if (refused) {
      return refused
    }
    const answer = await addDecision($, e, d => startProblem($, d))
    if ('result' in answer) {
      await openForNewDecision($)
    }

    return answer
  }).catch(() => ({ deny: 'decisions_add failed: the decisions could not be read or written. Say so in chat instead of retrying.' }))

  on('tool.call', { tool: LIST_TOOL }, $ => (isStandingDown() ? refusal(LIST_TOOL) : listDecisions($))).catch(() => ({ deny: 'decisions_list failed: the decisions could not be read.' }))

  // Read-only, so a subagent may search too (spec 11). One matcher for the three: the API's own list of tool names
  // is written when the mod loads, so it can lag behind tools the mod has just added.
  on('tool.call', { tool: READ_TOOLS }, ($, e) => (isStandingDown() ? refusal((e as any).tool) : readTool($, e as any))).catch(() => ({ deny: 'The decisions could not be read.' }))

  on('tool.call', { tool: UPDATE_TOOL }, async ($, e) => {
    if (isStandingDown()) {
      return refusal(UPDATE_TOOL)
    }
    const refused = refuseSubagent(e)
    if (refused) {
      return refused
    }
    const answer = await updateDecision($, e, d => startProblem($, d))
    if ('result' in answer) {
      await changed($)
    }

    return answer
  }).catch(() => ({ deny: 'decisions_update failed: the decision could not be read or written. Say so in chat instead of retrying.' }))

  on('tool.call', { tool: ANSWER_TOOL }, async ($, e) => {
    if (isStandingDown()) {
      return refusal(ANSWER_TOOL)
    }
    const refused = refuseSubagent(e)
    if (refused) {
      return refused
    }
    const answer = await answerDecision($, e)
    if ('result' in answer) {
      await changed($)
    }

    return answer
  }).catch(() => ({ deny: 'decisions_answer failed: the decision could not be read or written. Say so in chat instead of retrying.' }))

  // A decisions_session call redraws the pane but never opens it (my call): writing a summary is no reason to push it open.
  on('tool.call', { tool: SESSION_TOOL }, async ($, e) => {
    if (isStandingDown()) {
      return refusal(SESSION_TOOL)
    }
    const refused = refuseSubagent(e)
    if (refused) {
      return refused
    }
    const answer = await sessionTool($, e)
    if ('result' in answer) {
      await changed($)
    }

    return answer
  }).catch(() => ({ deny: 'decisions_session failed: the session record could not be written. Carry on without it.' }))

  // Links the session made (row 253): a published artifact, a pull request from gh pr create. Subagents' calls count too.
  on('tool.call', { tool: 'Artifact' }, async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    const done = await next(e)
    if (await addCapturedLinks($, captureLinks('Artifact', e, done)).catch(() => false)) {
      await changed($).catch(() => undefined)
    }

    return done
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    const done = await next(e)
    if (await addCapturedLinks($, captureLinks('Bash', e, done)).catch(() => false)) {
      await changed($).catch(() => undefined)
    }

    return done
  })

  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    const refused = refuseSubagent(e)
    if (refused) {
      return refused
    }
    const answer = await answerAskUserQuestion($, e)
    if ('result' in answer) {
      await openForNewDecision($)
    }

    return answer
  }).catch(() => ({ deny: 'The decisions pane could not be written. Ask in chat this once.' }))

  on('prompt.compose', async ($, e, next) => (isStandingDown() ? next(e) : addRulesSection(await next(e))))

  on('prompt.context', async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    const context = await next(e)

    return addContextBlock($, context).catch(() => context)
  })

  on('prompt.submit', async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    await noteOnSubmit($).catch(() => undefined)

    return next(e)
  })

  on('session.compact', (_$, e, next) => (isStandingDown() ? next(e) : onCompact(e, next)))

  // After /clear (or an in-process /resume) the process goes on under a new session id, which has no decisions of its own yet,
  // and no session.start fires: redraw once the new id is in place so the pane and status line follow.
  // The session record follows the new id too (my call), so the Session page keeps showing the same work.
  on('session.end', async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    const from = await $.session.id().catch(() => undefined)
    const done = await next(e)
    if (e.reason === 'clear' || e.reason === 'resume') {
      await dropRefresh($).catch(() => undefined)
      $.clock.after(250, () => {
        void (async () => {
          const to = await $.session.id()
          if (from !== undefined && to !== from) {
            await carryOver($, from, to)
          }
          await changed($)
        })().catch(() => undefined)
      })
    }

    return done
  })

  on('turn.start', async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    if ((e as { agentId?: string }).agentId === undefined) {
      void adoptFromConversation($)
    }

    return onTurnStart($, e, next)
  })

  on('turn.complete', async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    const done = await onTurnComplete($, e, next)
    await nudgeAfterTurn($, e).catch(() => undefined)

    return done
  })

  // An arrow on a long decision or list scrolled the pane, or lost the ring, instead of moving between options or rows (rows 293, 296).
  on('ui.scroll', async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    if (e.requestId !== PANE_ID) {
      return next(e)
    }
    const view = await readView($)
    const drawnNow = drawnStops()
    // Stops noted by another screen are stale: the list's rows are no use on a decision, and the other way round.
    const target = drawnNow.screen === view.screen ? arrowTarget(e, view, drawnNow.stops) : undefined
    if (target === undefined) {
      return next(e)
    }
    dropWanted()
    const moved = await $.ui.focus({ requestId: PANE_ID, key: target }).catch(() => ({ deny: 'failed' }))
    if (moved.deny !== undefined) {
      return next(e)
    }
    await $.ui.scroll({ in: PANE_ID, to: { key: target }, block: 'nearest' }).catch(() => undefined)

    return {}
  })

  on('ui.focus', async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    if (e.requestId !== PANE_ID) {
      return next(e)
    }
    if (e.origin.kind === 'person' && isTabKey(e.element)) {
      return {}
    }
    if (!isLanding(e.element)) {
      // The ring is moving somewhere else: a move still waiting for a draw mustn't pull it back.
      dropWanted()
    }
    const { stops, isScrolling, screen } = drawnStops()
    const view = await readView($)
    const move = screen === view.screen ? focusMove(e, view, stops, isScrolling) : { kind: 'allow' as const }
    if (move.kind === 'stay') {
      await $.ui.scroll({ in: PANE_ID, to: move.scrollTo }).catch(() => undefined)
      return {}
    }
    if (move.kind === 'redirect') {
      const moved = await next({ ...e, element: move.element })
      if (moved.deny === undefined) {
        await followFocus($, move.element)
        await $.ui.scroll({ in: PANE_ID, to: { key: move.element }, block: 'nearest' }).catch(() => undefined)
      }
      return moved
    }
    const moved = await next(e)
    if (moved.deny === undefined) {
      await followFocus($, e.element)
    }

    return moved
  })

  // A field opened again after the pane closes takes the saved draft (row 299).
  on('ui.close', async ($, e, next) => {
    if (isStandingDown()) {
      return next(e)
    }
    if (e.id === PANE_ID) {
      forgetFields()
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, ($, e, next) => (isStandingDown() ? next(e) : renderPane($, e)))

  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => (isStandingDown() ? next(e) : renderBand($, e, next)))
}
