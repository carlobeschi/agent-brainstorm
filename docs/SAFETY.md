# Safety and settings

[Back to the project](../README.md) · [Using the app](USING.md)

## Safety

- The server listens on 127.0.0.1 only.
- It checks the Host header.
- A fresh key at each start lives only in the link's `#fragment` and is required on every API call.
- POSTs must come from the page itself, and the page cannot be framed.
- Its content security policy runs only its own script.
- Agent text is always shown as text, never as HTML. Links in findings are http(s) only.
- Files are served only from inside a run folder.
- Agents get only the environment variables their entry lists, and each builds in its own copy.

Never put API keys in `agents.json` or the page. Give them through the environment (`env`), or the Keychain on a Mac.

## Settings

| Variable | Default |
|---|---|
| `BRAINSTORM_PORT` | `8795` |
| `BRAINSTORM_VIEW_PORT` | the port plus 100 (`8895`): where **Show me** opens the builds' pages |
| `BRAINSTORM_HOME` | `~/.agent-brainstorm` |
| `BRAINSTORM_OUT` | `~/.agent-brainstorm/runs` |
| `BRAINSTORM_AGENTS` | `~/.agent-brainstorm/agents.json` if present, else `app/agents.json` |
| `BRAINSTORM_INSTRUCTIONS` | `~/.agent-brainstorm/instructions` |
| `BRAINSTORM_OPEN` | open the browser at start (Mac) |
| `BRAINSTORM_STUDIES` | `~/.agent-brainstorm/studies`: where `node app/study.js freeze` puts studies |
| `BRAINSTORM_WEB_PROBE` | the page "Test the agents first" reads (`https://example.com`) |
