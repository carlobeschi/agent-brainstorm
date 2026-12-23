# agent-brainstorm

## What happens if you ask a group of AI agents to brainstorm?

A while ago, I came across some of Ethan Mollick's writing about brainstorming with AI. I started experimenting and found myself wondering what would happen if, instead of asking one agent, I asked several.

Would I get better ideas? More diverse ones? More of the same?

What if they evaluated each other's ideas? What if I joined in? Would we agree on what was worth pursuing?

I'm particularly interested in open-ended problems, where figuring out what constitutes a good solution is itself part of the challenge.

I've spent much of the past twenty years helping groups of people work together. Inevitably, some of that experience finds its way into these experiments.

Human collaboration is a useful source of inspiration. Possibly also a limitation of our imagination.

**agent-brainstorm is a little playground for exploring these questions.**

**[Play, Watch, Run](https://carlobeschi.github.io/agent-brainstorm/)** · Try three experiments in your browser. Pick a game or a business idea before you see who made it, watch the agents work through the brief, or download the setup to run it with your own agents.

## How it works

Give several coding agents the same brief in a local web app. They work independently, then see selected contributions from the others at each stage.

```mermaid
flowchart TD
    A[Shared brief] --> B[Optional research]
    A --> C[Independent ideas]
    B --> C
    C --> D[Anonymous vote]
    D --> E[Each agent builds all selected ideas]
    E --> F[Peer review]
    F --> G[Refinement]
    G --> H[Final vote]
    E --> I[Stop after one round]
```

The first vote hides the authors, shuffles the ideas and excludes each agent's own proposals. Once the ideas are chosen, you can compare how different agents implemented the same plan. Each works on a separate branch in its own copy.

## Where do you come in?

You can just watch. Or you can put your own ideas into the mix, answer questions, decide what gets built and review the results. If you choose the winner yourself, the app hides the agents' scores until you've picked.

Try the **open brief** in [the examples](docs/EXAMPLES.md). Ask the agents to make this app easier for a first-time user. Which change would you keep? Did the agents pick the same one?

[Where you can step in](docs/USING.md#where-you-can-step-in) · [What happens at each step](docs/USING.md#the-seven-steps)

## What does the group add?

If several agents come up with a better solution, how much of that is down to the process itself?

[Study mode](docs/STUDY.md#the-three-conditions) lets you run the same brief three ways. One agent gets a single pass, one goes through a structured process, and a group works through the app's steps. People can then compare the results blind.

Try the study workflow offline with fake agents using `node app/study.js example`.

## Run it

You need Node.js 18 or newer, git, and at least two agent command-line tools installed and signed in, for example [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`), [Codex](https://github.com/openai/codex) (`codex`), Antigravity (`agy`) or Mistral Vibe (`vibe`).

```sh
git clone https://github.com/carlobeschi/agent-brainstorm.git
cd agent-brainstorm
npm start
```

Keep the startup link private. Runs are saved locally, but agent CLIs can send material to providers and use paid credits. Start with an example you can share. Keep keys out of the page and configuration files. [Read the safety notes](docs/SAFETY.md) before using your own files.

Open the link it prints: it carries a one-time key, so only you can use the page. On a Mac, `bash scripts/start-mac.sh` does the same, opens the browser, and takes any API keys an agent needs from the Keychain.

The agents that are not installed are greyed out. Click **Test the agents first** to check that each ticked agent can read a file, write a file and, if it researches on the web, read a web page.

The page's title links to **How it works** (`app/how.html`): the reasoning behind the process (design sprints, the double diamond, three rounds of opening and closing), the steps, where a person can step in and the rules the app keeps.

## Documentation

- [Using the app](docs/USING.md) · [Examples and scenarios](docs/EXAMPLES.md)
- [Agents, models and prompts](docs/CONFIGURATION.md) · [Safety and settings](docs/SAFETY.md)
- [Study mode](docs/STUDY.md) · [Building a static replay](docs/DEMO.md)
- [Development and tests](docs/DEVELOPMENT.md)

Claude wrote the built-in prompts. You can also [ask another agent to write its own](docs/CONFIGURATION.md#whose-words).

## Origin

This app began inside [agents-wrapper](https://github.com/carlobeschi/agents-wrapper), a set of experiments on how AI agents from different labs work together. There, a "game jam" had several agents improve a small game; this page makes that loop general, for any problem. The shared helpers in `app/common.js` come from there.

## Licence

GPL-3.0-only, like agents-wrapper. See [LICENSE](LICENSE).
