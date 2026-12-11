import type { ModelCompleteResult, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const DAY_MS = 24 * 60 * 60 * 1000
const BAND = {
  plugin: 'needs-you',
  surface: 'desktop',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const TURN = {
  answer: 'Plan is ready. Should I go ahead and push it?',
  durationMs: 1000,
  isAborted: false,
  turnId: 't1',
  reason: 'answer',
} as const

type World = { marks: boolean[]; verdict: { needsUser: boolean; reason: string } }

// Everything beneath the mod: the model's verdict, the sidebar, the session.
const world = (on: On): World => {
  const held: World = {
    marks: [],
    verdict: { needsUser: true, reason: 'Approve the push' },
  }
  on('model.complete', () => ({
    value: {
      isAnswered: true,
      text: JSON.stringify(held.verdict),
    } as ModelCompleteResult,
  }))
  on('mcp.call', (_, e) => {
    held.marks.push(e.args.unread === true)

    return { value: { content: [], isError: false } }
  })
  on('command.register', () => ({ value: { command: 'needs-you' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('prompt.submit', (_, e) => ({ text: e.text, origin: e.origin }))

  return held
}

test('a turn that asks something marks the chat unread and says why', async ($, on) => {
  mock.clock(on, { now: 1000 })
  const held = world(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.complete(TURN)

  expect(held.marks).toEqual([true])
  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /Approve the push/ }))?.text).toContain(
    'Needs you:',
  )
  await ui.unmount()
})

test('a finished turn leaves the chat alone', async ($, on) => {
  mock.clock(on, { now: 1000 })
  const held = world(on)
  held.verdict = { needsUser: false, reason: '' }

  await $.turn.complete({ ...TURN, answer: 'All done, tests pass.' })

  expect(held.marks).toEqual([])
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('marking read for 24h holds for a day, then the dot comes back', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  const held = world(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.complete(TURN)
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'snooze-24h' })
  expect(held.marks).toEqual([true, false])
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()

  await clock.advance(DAY_MS - 5 * 60 * 1000)
  expect(held.marks).toEqual([true, false])

  await clock.advance(10 * 60 * 1000)
  expect(held.marks.at(-1)).toBe(true)
  expect(held.marks.length).toBeGreaterThan(2)
})

test('marking read until the next message outlasts a day and ends at the next turn', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  const held = world(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.complete(TURN)
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'snooze-next' })
  await ui.unmount()

  await clock.advance(3 * DAY_MS)
  expect(held.marks).toEqual([true, false])

  await $.turn.complete({ ...TURN, turnId: 't2' })
  expect(held.marks).toEqual([true, false, true])
})

test('answering the chat clears what was owed', async ($, on) => {
  const clock = mock.clock(on, { now: 1000 })
  const held = world(on)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.complete(TURN)
  await $.prompt.submit({
    text: 'yes, push it',
    wait: false,
    origin: { kind: 'composer' },
  })
  await clock.advance(10 * 60 * 1000)

  expect(held.marks).toEqual([true])
})

test('a subagent finishing is not a message to the person', async ($, on) => {
  mock.clock(on, { now: 1000 })
  const held = world(on)

  await $.turn.complete({ ...TURN, agentId: 'a1' })

  expect(held.marks).toEqual([])
})
