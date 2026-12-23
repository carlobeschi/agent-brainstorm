# Agent configuration and prompts

[Back to the project](../README.md) · [Using the app](USING.md)

## Your own agents and models

The agents come from `app/agents.json`. To change them, copy it to `~/.agent-brainstorm/agents.json` (or point `BRAINSTORM_AGENTS` at a file) and edit it. Each agent has:

- **Commands:**
  - `read`: used for ideas and votes. It may only read files in its folder.
  - `build`: may also edit files, in its own copy only.
  - `research` (optional): read-only. With `"web": true` it may also search and read the web.
- **Placeholders:**
  - `{model}`, filled from `model`. With an empty model, the flag before it is dropped and the tool's default model is used.
  - `{prompt}`. The prompt goes on stdin unless the command has `{prompt}`.
  - `{price}`, filled from `max_price`.
- **Options:**
  - `env`: the environment variables the agent may see, such as an API key. It gets nothing else from your shell.
  - `can_run`: set it if the build sandbox lets the agent run commands.
  - `clean_home`: runs the agent with an empty home folder, so it loads none of your skills or settings.

Commands with flags that loosen permissions (`--dangerously-…`, bypass, yolo, full access, allow-lists, a shell tool) are refused.

As shipped, the agents are restricted as follows:

- **Claude Code:** limited to read, search and edit tools, in safe mode, with no MCP servers.
- **Codex:** read-only to propose and vote; for builds, workspace-write with no network.
- **Antigravity:** sandboxed, with an explicit allow/deny list.
- **Vibe:** file tools only.

## Whose words?

The built-in prompts for every step were written by Claude. An agent may do better with prompts that suit it, so another agent can write a whole set of its own:

```sh
npm run write-prompts -- codex
```

The agent runs read-only in an empty folder. It gets only the purpose of each step and the facts it may use as `{placeholders}`, never the built-in text. Its set is saved in `~/.agent-brainstorm/instructions/codex.json` and offered under **Instructions written by**. Whoever wrote the rest, the app always adds the reply formats it reads.
