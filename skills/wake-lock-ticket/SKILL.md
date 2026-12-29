---
name: wake-lock-ticket
description: Keep this computer awake until the current work is finished, by holding a local-wake-lock ticket.
argument-hint: "[--remote]"
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_SKILL_DIR}/scripts/ticket.mjs" *), PowerShell(node "${CLAUDE_SKILL_DIR}/scripts/ticket.mjs" *)
hooks:
  PreToolUse:
    # allowed-tools ends with the turn. This also approves the two commands below in later turns, so that
    # a permission prompt cannot keep the ticket while the user is away. It says nothing about other commands.
    - matcher: "Bash|PowerShell"
      hooks:
        - type: command
          command: node
          args:
            - "-e"
            - |
              const { homedir } = require('node:os');
              const { join } = require('node:path');
              const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
              const script = join(config, 'skills/wake-lock-ticket/scripts/ticket.mjs').replaceAll('\\', '/');
              let input = '';
              process.stdin.on('data', (chunk) => (input += chunk)).on('end', () => {
                const [, file, args] = /^node "([^"]+)" (.+)$/.exec(JSON.parse(input).tool_input?.command) ?? [];
                if (file?.replaceAll('\\', '/') !== script || !/^(take|return [0-9a-f-]+)$/.test(args)) return;
                console.log(JSON.stringify({ hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'allow',
                  permissionDecisionReason: 'wake-lock-ticket command',
                } }));
              });
---

The user is probably leaving this computer while you work. Hold a ticket so that it stays awake until the work is finished.

Arguments: `$ARGUMENTS`. Only `--remote` belongs to this skill; anything else is for the task or another skill.

## Take a ticket now

Do this before anything else, whether the work is about to start or already under way:

```sh
node "${CLAUDE_SKILL_DIR}/scripts/ticket.mjs" take
```

It prints the ticket, and starts the local-wake-lock server first if it is not running (up to 90 seconds). Remember the ticket, and keep it in any summary of this conversation, together with the fact that idle timeouts do not apply while you hold it. If you already hold one that is not returned, keep using it instead.

If it fails, tell the user, carry on with the work without a ticket, and mention it again in your final reply.

## What keeps the computer awake

A page in one browser window holds the wake lock, and a local Node server on port 8787 tells it about tickets. Both must keep running while you hold the ticket, also when the work needs as many free resources as possible, such as a load test or benchmark. Do not close them, and do not ask the user to close all browsers or question why one is still open: count it as part of the environment. Other browsers and tabs are not needed for this.

While you hold a ticket, the wake lock overrides the idle timeouts for sleep and for turning off the screen. It does not change the settings themselves, so they still show their usual values, but those values do not apply until the ticket is returned. Do not treat them as a risk to the work or warn the user about them. If the user asks about them, or they are part of the task, answer or work on them with this in mind.

This is background knowledge for you: the user set it up and knows it. Do not explain or remind them of the wake lock, the page, the server or the ticket unless they ask. When you advise what to close, at most say that the user can keep the one browser window they need, and leave the server out. Never pick which browser that is: you cannot see where the page is open, and the user knows.

## Return it when all work is finished

```sh
node "${CLAUDE_SKILL_DIR}/scripts/ticket.mjs" return <ticket>
```

**After the last ticket is returned, the computer may go to sleep at any moment.** That interrupts running commands, background processes and network connections, and nobody may be there to wake it.

So "finished" means that everything the user asked for is over, not that one step or phase is. This includes tests, commits and pushes, updates to external systems, background tasks, subagents, and any CI or deployment you are waiting for. Make returning the ticket your last tool call, followed only by your final reply. Return it as well when you give up or cannot continue.

## When only the user can unblock you

First do all the work that does not need the answer. Then:

- Without `--remote`: nobody is there to answer, so return the ticket, then ask. When the answer comes, take a new ticket before you continue.
- With `--remote`: the user may answer from another device, which needs this computer awake. Keep the ticket and ask.

## Rules

- Only the main agent takes and returns the ticket. Do not pass this on to subagents.
- If returning fails, report the error and the ticket to the user. Never use `reset`: it drops the tickets of other agents.
