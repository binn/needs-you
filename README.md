# needs-you

A Claude Code mod that keeps a chat marked unread in the desktop app's sidebar for as long as it is still waiting on you.

When a turn ends, a small model reads your last message and Claude's final reply and decides whether something is owed: a question to answer, an approval to give, a step only you can do, or work that is unfinished or failed. If so, the chat gets its unread dot, and the dot comes back within a minute of you opening the chat, until you reply.

A row above the prompt says what is owed and lets you mark the chat read:

- **Mark read for 24h**: quiet for a day, or until Claude's next message.
- **Mark read until next message**: quiet until Claude writes again.

The same from the prompt: `/needs-you` shows the state, `/needs-you 24h` and `/needs-you next` mark it read.

Replying clears it. A chat whose work is done is left alone.

## Install

At the prompt of a terminal session:

```
/plugin install needs-you --marketplace binn/needs-you
```

From a shell:

```
claude plugin install needs-you --marketplace binn/needs-you
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `binn/needs-you`, then Add plugin.

## Notes

- The sidebar dot is the Claude desktop app's; in a terminal session the row above the prompt still shows, and the dot does not.
- Each judged turn costs one small model call.
- What counts as "needs you" is the `RULES` text at the top of `hooks/register.tsx`. Edit it to taste.

## License

MIT
