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

It prints the ticket, and starts the local-wake-lock server first if it is not running (up to 90 seconds). Remember the ticket, and keep it in any summary of this conversation. If you already hold one that is not returned, keep using it instead.

If it fails, tell the user, carry on with the work without a ticket, and mention it again in your final reply.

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
