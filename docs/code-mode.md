# Code mode

> [!NOTE]
> Code mode is a Labs feature. Each account turns it on in **Settings → Labs**, or a
> self-hosted server turns it on for everyone with `CODE_MODE_ENABLED=true` on the API and
> worker. **Code first** is a second Labs switch, with `CODE_FIRST_ENABLED=true` for everyone;
> it only applies while Code mode is on. See [Configuration](./self-host-configuration.md).

Code mode lets a bot do a whole lookup in one step. Instead of calling a tool, reading its result
and calling the next, the bot writes one short TypeScript snippet that makes the calls it needs and
returns only what matters.

## What Code mode does

The bot writes a snippet and calls the tools it already has as `codemode.<tool name>({ ... })`.
Top-level `await` and `return` work, and `console.log` or `return` gives the bot text or JSON. The
run hands back the snippet's result, so a hundred records can become ten numbers before the model
reads them. That keeps long tool output out of the conversation and saves the round trip of asking
for each call in turn.

Every tool call a snippet makes goes through the same checks as a direct call. A call that changes
something is approved exactly like a direct call; the snippet cannot approve anything itself, and
the tools a bot does not have are not reachable from a script.

## Code first

With **Code mode** and **Code first** both on, the bot's tool list collapses to `code_mode` plus the
few tools a script cannot stand in for: the ones that talk to you (questions, messages, saved
credentials, calls), skill lookup, `shell`, whose long and streaming work does not fit a script's
clock, and tools that return images, which a script cannot hand back. Everything else is reached
through a snippet.

A shorter tool list is easier for a model to choose from, especially when a Space connects many
apps. Turn both on when bots keep picking the wrong tool from a long list; leave Code first off if
you want the bot to call everyday tools directly.

## Saved commands

A snippet worth repeating can be saved as a command. Any bot in the Space can then find it with
`codemode.search` and call it as `codemode.cmd.<name>(args)`, and `codemode.describe` returns a
command's description, arguments and code. `command_save` saves or replaces one, and
`command_delete` removes it for every bot in the Space.

A command's code is the body of an async function with `args` in scope. It can call tools, but not
other commands. Give it a name of lowercase letters, digits and underscores, a description that says
when to use it (search matches on it), and a JSON Schema for its arguments when it takes any. Saving
a command checks its syntax before storing it and warns about tool names it does not know.

A [routine](./routines.md#run-a-command-first) can run a saved command before its bot starts. That
run reaches read-only tools only: `{ skip: true }` ends it without a model call, `{ post: "text" }`
posts the text as the bot's reply, and anything else is handed to the bot with the instruction.

## Turn-end execution receipt

A turn that used Code mode ends with a **Code result** card in the chat. It shows the value the
snippet returned (or its printed output), how many calls it made and how many changed data, the
tools and saved commands it used, and how long it took.

A status summarizes the turn:

- **ok**: the snippet finished.
- **error**: the snippet threw or a call failed, and the card names the error.
- **paused**: a call needed your approval, so the snippet stopped there and the run waited for you.
- **truncated**: the output was longer than the cap, and the card shows the beginning.

One approval covers one call, not the whole snippet. After you approve a paused call, the bot makes
that call again and continues from there instead of re-running everything before it.

## Limits and safety

- A snippet runs for at most 60 seconds, makes at most 32 tool calls, and makes at most 8 calls that
  change something.
- A `shell` command started inside a snippet stops after 45 seconds, and one still running ends the
  snippet. Run long commands directly instead.
- The snippet runs in an isolated sandbox with no network, files or imports. Its only reach is the
  tools offered in that run.
- Output is capped at 20,000 characters per turn.
- Every write is approved and recorded as if the bot called the tool directly, so a snippet never
  gets around an approval or a permission.
