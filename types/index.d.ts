export type Status = {
  /** The last finished turn left something for the person to do. */
  isNeeded: boolean
  /** One short line saying what is owed; empty when nothing is. */
  reason: string
  /** When the turn was judged, in epoch milliseconds; 0 before any. */
  judgedAt: number
  /** Marked read until this time, in epoch milliseconds; null when not. */
  snoozeUntil: number | null
  /** Marked read until the next message from Claude. */
  isSnoozedUntilNext: boolean
  /** Why the sidebar could not be marked, when it could not. */
  markError: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'needs-you': { status: Shaped<Status> }
  }
}
