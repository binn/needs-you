import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Status } from '../types'

const COMMAND = 'needs-you'
const SIDEBAR = 'ccd_sidebar'
const DAY_MS = 24 * 60 * 60 * 1000
const TICK_MS = 60 * 1000

/**
 * The rule for "this chat still needs me". Edit this text to change what
 * keeps a chat unread: it is the whole policy, read by a small model.
 */
const RULES = `You decide whether a chat between a person and a coding assistant is still waiting on the person.
You are given the person's last message and the assistant's final reply of the turn.
Answer needsUser true when ANY of these hold:
- the assistant asked a question, or asked for a choice, approval or go-ahead;
- the assistant left a step only the person can do (sign in, run, test, review, merge, provide a file or a key);
- the work the person asked for is not finished, is blocked, or failed.
Answer needsUser false when the work is done and nothing is asked of the person. A polite offer of optional extras ("let me know if you want more") does not count.
Reply with JSON only: {"needsUser": boolean, "reason": string}. reason is at most 12 words, says what the person has to do, and is "" when needsUser is false.`

const VERDICT = {
  type: 'object',
  properties: {
    needsUser: { type: 'boolean' },
    reason: { type: 'string' },
  },
  required: ['needsUser', 'reason'],
  additionalProperties: false,
}

const IDLE: Status = {
  isNeeded: false,
  reason: '',
  judgedAt: 0,
  snoozeUntil: null,
  isSnoozedUntilNext: false,
  markError: null,
}

const status = atom({ plugin: 'needs-you', key: 'status' } as const, IDLE, {
  shape: 'status-1',
})

// A turn started by one of these is the person answering the chat.
const PERSON = ['composer', 'bridge', 'sdk', 'slack-ping', 'auto-continuation']

type Dollar = EngineInterface

type Verdict = { needsUser: boolean; reason: string }

const clip = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most)}…` : text

const isSnoozed = (now: number, held: Status) =>
  held.isSnoozedUntilNext ||
  (held.snoozeUntil !== null && now < held.snoozeUntil)

/** Whether the sidebar should show this chat unread right now. */
export const isDue = (now: number, held: Status) =>
  held.isNeeded && !isSnoozed(now, held)

const parse = (text: string): Verdict | undefined => {
  try {
    const found = /\{[\s\S]*\}/.exec(text)?.[0] ?? ''
    const { needsUser, reason } = JSON.parse(found) as Partial<Verdict>

    return typeof needsUser === 'boolean'
      ? { needsUser, reason: typeof reason === 'string' ? reason : '' }
      : undefined
  } catch {
    return undefined
  }
}

const judge = async ($: Dollar, ask: string, answer: string) => {
  // With no model verdict, a reply that ends on a question still counts.
  const guess: Verdict = /\?\s*$/.test(answer.trim())
    ? { needsUser: true, reason: 'Claude asked you a question' }
    : { needsUser: false, reason: '' }

  try {
    const reply = await $.model.complete({
      model: 'haiku',
      system: RULES,
      prompt: `Person's last message:\n${clip(ask, 2000)}\n\nAssistant's final reply:\n${clip(answer, 6000)}`,
      schema: VERDICT,
      maxTokens: 200,
      effort: 'low',
      timeoutMs: 20000,
    })

    return (reply.isAnswered ? parse(reply.text) : undefined) ?? guess
  } catch {
    return guess
  }
}

const mark = async ($: Dollar, isUnread: boolean) => {
  let failure: string | null = null

  try {
    const done = await $.mcp.call(SIDEBAR, 'set_unread', {
      session_id: 'self',
      unread: isUnread,
    })
    failure = done.isError ? 'the app refused to mark this chat' : null
  } catch (thrown) {
    failure = clip(thrown instanceof Error ? thrown.message : 'failed', 80)
  }

  const held = await read($, status)

  if (held.markError !== failure) {
    await update($, status, now => ({ ...now, markError: failure }), {
      lasts: 'transcript',
    })
  }
}

const snooze = async ($: Dollar, how: '24h' | 'next') => {
  const now = await $.clock.now()
  await update(
    $,
    status,
    held => ({
      ...held,
      snoozeUntil: how === '24h' ? now + DAY_MS : null,
      isSnoozedUntilNext: how === 'next',
    }),
    { lasts: 'transcript' },
  )
  await mark($, false)
}

const sweep = async ($: Dollar) => {
  const [now, held] = [await $.clock.now(), await read($, status)]

  if (isDue(now, held)) {
    await mark($, true)
  }
}

let isTicking = false

const tick = ($: Dollar) => {
  if (!isTicking) {
    isTicking = true
    // Opening the chat clears the dot; this puts it back within a minute,
    // and brings a chat back when its 24 hours are up.
    $.clock.every(TICK_MS, () => void sweep($))
  }
}

export const register: Register = on => {
  let lastAsk = ''
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description:
        'Show whether this chat still needs you, or mark it read: 24h | next',
    })
    tick($)
    void sweep($)

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const isPerson =
      !e.isMeta && PERSON.includes(e.origin.kind) && e.command?.name !== COMMAND

    if (isPerson) {
      lastAsk = e.text
      // The person answered: nothing is owed until the next turn is judged.
      await update($, status, held => ({ ...IDLE, markError: held.markError }), {
        lasts: 'transcript',
      })
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const isMainAnswer = e.agentId === undefined && !e.isAborted

    if (isMainAnswer) {
      tick($)
      const verdict =
        e.reason === 'error'
          ? { needsUser: true, reason: 'The turn stopped on an error' }
          : await judge($, lastAsk, e.answer)
      const now = await $.clock.now()
      // A new message ends either snooze: it is judged afresh.
      await update(
        $,
        status,
        held => ({
          ...IDLE,
          isNeeded: verdict.needsUser,
          reason: clip(verdict.reason, 90),
          judgedAt: now,
          markError: held.markError,
        }),
        { lasts: 'transcript' },
      )

      if (verdict.needsUser) {
        await mark($, true)
      }
    }

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const how = e.args.trim().toLowerCase()

    if (how === '24h' || how === 'next') {
      await snooze($, how)

      return {
        text:
          how === '24h'
            ? 'Marked read for 24 hours, or until the next message.'
            : 'Marked read until the next message.',
        isTextDisplayOnly: true,
      }
    }

    const [now, held] = [await $.clock.now(), await read($, status)]
    const state = !held.isNeeded
      ? 'Nothing is waiting on you here.'
      : isSnoozed(now, held)
        ? `Marked read (${held.isSnoozedUntilNext ? 'until the next message' : 'for 24 hours'}): ${held.reason}`
        : `Needs you: ${held.reason}`
    const trouble = held.markError ? `\nSidebar: ${held.markError}` : ''

    return {
      text: `${state}${trouble}\nMark read with /${COMMAND} 24h or /${COMMAND} next.`,
      isTextDisplayOnly: true,
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const held = await read($, status)
    const now = await $.clock.now()
    const isQuiet = e.props.hasSurvey || e.props.isWorking || !isDue(now, held)

    if (isQuiet) {
      return next(e)
    }

    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        <Text>
          <Text bold>Needs you:</Text> {held.reason || 'this chat is waiting on you'}
        </Text>
        <Box>
          <Button
            key="snooze-24h"
            label="Mark read for 24h"
            onPress={() => snooze($, '24h')}
          />
          <Text> </Text>
          <Button
            key="snooze-next"
            label="Mark read until next message"
            onPress={() => snooze($, 'next')}
          />
        </Box>
        {held.markError !== null && (
          <Text dimColor>Could not mark the sidebar: {held.markError}</Text>
        )}
      </Box>
    )
  })
}
