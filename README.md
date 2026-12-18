# agent-brainstorm

A small local web page where AI coding agents from different labs (Claude Code, Codex, Gemini through Antigravity, Mistral through Vibe, or your own) work on one problem together, without talking to each other:

1. **Research** (optional). Each agent looks into the problem alone and brings back a few findings with sources, plus one surprise.
2. **Ideas.** Each agent proposes its own ideas, alone.
3. **Vote.** Each agent scores the *other* agents' ideas from 1 to 10, with a reason. The ideas are shown without names and in a shuffled order, and an agent never sees its own.
4. **Build.** The best ideas go forward, and *every* agent builds *all* of them, alone, on its own git branch of a copy of your material.
5. **Review.** Each agent reviews the other agents' builds, without names, like a code review: what works, what doesn't, and up to five changes for each.
6. **Refine.** Each builder reads the reviews of its own build and decides which changes to make, then says which it took and which it left.
7. **Final vote.** Each agent scores the other agents' refined builds. The best average wins, or you pick the winner.

Steps 5 to 7 are on by default and can be turned off, for a single round that ends with the builds. You can also take part as a player: propose your own ideas alongside the agents (they are told, and vote on yours without knowing which they are) and review the builds with them.

You watch it live: ideas as they come, every score with its reason, each build side by side with its files and patch, the reviews, what each builder changed, and the final scores. Nothing is pushed or published; everything stays in a run folder on your computer.

It is a way to see what several agents come up with for the same problem, how they judge each other's ideas when they can't see who wrote them, and how the same idea turns out in different hands.

You choose how much to take part. The lean default runs on its own: press Start and watch (an agent can even write the brief from a one-line goal). Optional layers make it interactive: you can choose which ideas get built, judge the results, and act as a facilitator whom the agents can ask questions before they start or whenever they need help. **[docs/USING.md](docs/USING.md)** explains what the app is good for and each place where you can step in.

**[Watch a replay online](https://carlobeschi.github.io/agent-brainstorm/demo/)**: three real runs with Claude and Codex, a few slides each, then the run itself sped up. Nothing runs there; it replays saved runs.

## Run it

You need Node.js 18 or newer, git, and at least two agent command-line tools installed and signed in, for example [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`), [Codex](https://github.com/openai/codex) (`codex`), Antigravity (`agy`) or Mistral Vibe (`vibe`).

```sh
git clone https://github.com/carlobeschi/agent-brainstorm.git
cd agent-brainstorm
npm start
```

Open the link it prints: it carries a one-time key, so only you can use the page. On a Mac, `bash scripts/start-mac.sh` does the same, opens the browser, and takes any API keys an agent needs from the Keychain.

The agents that are not installed are greyed out. Click **Test the agents first** to check that each ticked agent can read a file, write a file and, if it researches on the web, read a web page.

The page's title links to **How it works** (`app/how.html`): the reasoning behind the process (design sprints, the double diamond, three rounds of opening and closing), the steps, where a person can step in and the rules the app keeps.

## The form

The form shows only what every run needs: the problem, the context, the agents, and **Start**. It starts empty each time. You write the problem; **Help me write it**, under it, opens the ready-made examples and the choice of an agent that writes the brief from a short goal. A line above Start lists the steps the run will take. Everything else is in one **Customize run** panel, in three groups: *The steps* (research, sizes, criteria, round 2), *Where you step in* (all off by default) and *Prompts*. While it is closed, the panel lists each setting that differs from the default. Choosing an example sets everything in the panel back to its default first, and **Back to the defaults** does the same. The page remembers whether you left the panel open.

| Setting | What it does |
|---|---|
| **Start from an example** | Fills in the form with one of six ready-made software scenarios (below). |
| **The problem** | What the agents should explore, in your own words. |
| **Who writes the brief?** | You (what you typed is the problem), or one of the agents, from what you typed as a short goal. |
| **Context** | A folder on your computer or a git link. The agents read it; each builds on its own copy, and the original is never changed. Leave empty for no material. |
| **Agents** | Who takes part (at least two, since nobody scores its own ideas). |
| **I propose ideas alongside the agents** | You write as many ideas as each agent, while they write theirs. The run waits for yours. The agents are told that the person proposes ideas too, and score yours like the others, without knowing which they are. Their ideas stay hidden on the page until you have sent yours. |
| **Research first?** | No; yes and everyone reads everyone's findings (without names); or yes and each keeps its own. Research is read-only. Agents whose research command allows it may search and read the web. |
| **Voting criteria** | Optional, one per line. Each agent then scores every idea on each criterion, with a sentence why, and an idea's score is their average. |
| **Instructions written by** | Who wrote the prompts for every step (see *Whose words?* below). |
| **Ideas per agent / to carry forward / minutes to build** | The size of the run. One idea goes forward by default, so each agent builds one thing; with two, each agent builds both. |
| **Words per idea, at most** | Optional cap, to test whether longer pitches win votes. |
| **Who decides what gets built?** | The agents' vote, or you: the run waits after the vote until you choose (or hand it back to the vote). |
| **Agents may ask me questions before they start** | After the brief, each agent may ask you up to three questions. The run waits for your answers; every agent then sees all of them, without names. |
| **Agents may stop and ask me for help at any step** | An agent with a doubt stops and asks you. A box appears at the top of the page, and the agent's step starts again with your answer (at most twice per step). |
| **Round 2: review and refine the builds** | On by default. After the build: the reviews, then each builder refines its build, then the final vote. Off: the run ends after the build. |
| **I review the builds too** | The run waits for your review (what works, problems, changes you suggest, for each build). The builders see your suggestions marked as yours. The agents' reviews stay hidden until you have sent yours. |
| **Who picks the winner?** | The agents' final vote, or you: the run waits after their vote for your pick, and you can score the refined builds too. Their scores stay hidden until you have picked. |
| **Pick blind** | Hides authors, votes and builds until you have picked your own favourite ideas and said why (or skipped). Your pick is saved with the run; if you decide what gets built, it is your choice. |

## What you see, and what is saved

The run page has a small summary that stays at the top: the title, one status line, the steps as pills (each opens its step), any questions waiting for you, and four views.

- **Now** (while the run goes on): a line per agent saying what it is doing, with its last line of output, and the detail of the step under way. Each agent's *room* is shown too: whether it had the web, could edit files, could run commands, and any step that failed or had to be retried. Agents with different tools are working in different rooms, which limits what a run says about the models themselves.
- **Your turn** (when you take part): everything you do, in one place. That means your ideas, your pick or choice, your review, your pick of the winner, and at the end **Your look at the results**, with a list of what you have sent. When the run starts to wait for you, this view opens by itself and its tab shows a ●.
- **Result** (where a finished run opens): the winning build (when there is a second round), the winning ideas, what each agent built, your pick next to theirs, and how each agent worked. At the end, the agents' rooms fold away; retries and failures stay in view.
- **Steps**: a list of the steps, grouped into round 1 and round 2, with one line each on how it went. Pick one to see only its detail:
- **Research**: findings with their sources and the surprise.
- **Ideas**, with their length in words (yours too, if you played along).
- **Vote**: every score and reason, the plain average and an *adjusted* average. Nobody scores its own ideas, so each author is judged by a different panel, and a generous voter lifts only the others. The adjusted score takes out each voter's own mean. The cut uses the plain average, ties broken by lot.
- **Build**: each agent's report (what it built, how to see it, what it left out), the files it changed (open them, or compare the same file across two agents) and the whole patch.
- **Review**: for each build, what each reviewer said and every suggested change, marked *taken* or *left* by its builder.
- **Refine**: what each builder changed, the suggestions it left out and why, its files and the patch of this round.
- **Final vote**: every score and reason for the refined builds, and your own scores, kept apart.
- **Your look at the results** (in Your turn): one form to score each winning idea apart from each agent's execution of it (the refined builds, when there was a second round). Also note whether each build report matches what you found ("claims more", "claims less"): a gap, not a verdict, since the agent may not have noticed.

When a build made a web page, **Show me** opens it in a new tab, as the agent left it. The page comes from a second port (`BRAINSTORM_VIEW_PORT`), so it runs in its own space and cannot reach the app or its key. Files open in a drawer over the page, two side by side; **Esc** closes it. The online demo replays runs through the same page, read-only: it has no Your turn view, no forms and no stop button, and it covers round 2 too.

Each run is a folder in `~/.agent-brainstorm/runs/<date>-<words>/`:

- `state.json`: everything the page shows, including your pick, your ratings, and the agents' questions with your answers;
- `steps/`: every prompt and reply;
- `research.md`;
- `repo/`: the copy of the context;
- `build/<agent>/`: each agent's git branch `brainstorm/<agent>`;
- `patches/<agent>.patch` (the build) and `patches/<agent>.refine.patch` (the refinement);
- `review/<agent>/` and `final/<agent>/`: the copies of the other builds that agent read, numbered, without git history and with agent names taken out of small text files.

## Examples

**Start from an example** offers four kinds of software work, and two harder bugs:

| Example | Context | What it shows |
|---|---|---|
| A small interface improvement | this app's own page (`@app`) | Whether a change is understandable, and whether what worked still works. |
| An unfamiliar bug | `app/examples/shop-totals`: a tiny shop whose clues are spread across code, data, a changelog and an order log, with a red herring | Whether agents gain from sharing what they find, not just ideas. |
| A constrained feature | `app/examples/notes-cli`: a small notes tool with tests and a file format other scripts read | How ideas survive a real codebase and its rules. |
| An open brief | this app (`@app`): "make it easier for a first-time user" | Whether different agents notice different problems before proposing solutions. |

Two harder ones are on the same menu:

| Example | Context | What it shows |
|---|---|---|
| Reminders, time zones and clock changes | `app/examples/reminders` | A bug that is hard to fix completely. A few edge cases follow rules only you know, so agents allowed to ask may stop and ask. |
| A messy CSV export with duplicates | `app/examples/contacts-import` | Quotes, line breaks, Excel marks and duplicate people. The rule for duplicates is yours to give. |

Each example project's own tests run with `node --test` in its folder.

## End-to-end scenarios

`npm run scenarios` plays whole runs through the app, with a script in the person's place. It answers the agents' questions and makes the person's pick, as each scenario in `scenarios/scenarios.json` says.

```sh
npm run scenarios -- --agents claude,codex                  # all scenarios, real agents
npm run scenarios -- --agents claude,codex --only lean-bug  # one scenario
npm run scenarios -- --fake                                 # the tests' fake agents: free and offline
```

| Scenario | Task | Settings it tries |
|---|---|---|
| `lean-bug` | the shop-totals bug | the lean default: nobody at the screen |
| `facilitated-feature` | tags in notes-cli | questions before the start and help at any step; the tag syntax is known only to the person |
| `person-decides-blind` | the shop-totals bug, from a one-line goal | brief by an agent, shared research, criteria, a word limit, and the person's blind choice of what gets built |

`--set more` runs six scenarios of different kinds. Each one says, before it runs, what it should teach us:

| Scenario | Kind | Hidden check |
|---|---|---|
| `more-calc` | technical: a calculator that must follow an exact spec | 12 graded cases, including error positions |
| `more-speed` | technical: make a slow function fast | same output on every case, and a whole book in under 2 seconds |
| `more-chart` | build: a chart for a report printed in black and white | a self-contained SVG that names every region, tells them apart without colour and points out the dip in the data; a picture of each chart |
| `more-animation` | build, open-ended: explain the blind vote to a 12-year-old | a self-contained page that moves and runs without errors; three frames of each |
| `more-decision` | think and document: a decision record | at most 500 words, the asked sections, every file and function it names exists |
| `more-guide` | open-ended document, with questions first: a guide to this app for a new contributor | every file and function it names exists |

The pictures need Playwright's Chromium (`npx playwright install chromium`); without it they are skipped.

`--set hard` runs the harder tasks instead (reminders and contacts-import). Each runs twice: once with help allowed, once with nobody to ask. Comparing the hidden tests of the two runs shows what asking changed. `--set all` runs everything.

Each scenario gets two kinds of checks:

- **Flow** (the app): did the run do what its settings say? For example: every agent built the winners, the answers reached every agent, the person's choice was built. A failed flow check makes the command exit with 1.
- **Outcome** (the agents): each build's own tests, plus hidden tests from `scenarios/checks/` that the agents never see. The untouched copy is tested too, as a baseline.

The outcome step runs the code each agent wrote, with `node --test` in a scratch copy, an empty home and only `PATH`. Add `--no-outcome` to skip it.

The report (Markdown and JSON) is saved next to the runs, and the runs themselves show up on the page as usual. Cost is not measured: with subscriptions a run uses quota, not money.

## Study mode

For research: the same brief done three ways (one agent alone in one pass; the same agent alone through research, ideas, scoring, build, reviews in fresh sessions, refinement and a final choice; a group through this app's own steps), then a blind A/B export for people to judge. A frozen manifest, a record of every call (what it saw, what it replied, time, tokens and cost or "unknown"), limits that stop a study, resume, a failed call retried only when a person authorises it (with a preview first, every attempt kept and counted), an audit of the logs, derived studies when the setup changes, one renderer for every package, and people's votes kept apart from the agents'. Command line only: `node app/study.js`. It never runs real agents without `--real`. Try it offline with fake agents: `node app/study.js example`. Everything is in [docs/STUDY.md](docs/STUDY.md).

## An online demo

Nothing runs online: the agents need your computer. What can go online is a replay. `scripts/build-demo.js` turns a few saved runs into a static page: a short set of slides for each run, then the app's own page replaying the run, sped up to about a minute and a half. Nothing on it can start, answer or stop anything.

```
node scripts/build-demo.js demo/demo.json docs/demo
```

`demo/demo.json` names the run folders and the slides (`title`, `text`, an optional `image`). Home folder paths are taken out of everything copied, and the script then lists every line that still looks personal (a path, an email address, a key, or a word you add under `watch`), for you to read before you publish the folder, for example with GitHub Pages. The replay linked at the top is `docs/demo/`, built this way.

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

## Develop

```sh
npm ci
npx playwright install chromium
npm run check   # lint, type check, tests
```

The tests drive the real app and page against fake agents (`tests/fixtures/brainstorm/fake.js`); study mode's tests use `examples/study/fake-agent.js` and need no browser. They never call a model, so they are free and offline.

## Origin

This app began inside [agents-wrapper](https://github.com/carlobeschi/agents-wrapper), a set of experiments on how AI agents from different labs work together. There, a "game jam" had several agents improve a small game; this page makes that loop general, for any problem. The shared helpers in `app/common.js` come from there.

## Licence

GPL-3.0-only, like agents-wrapper. See [LICENSE](LICENSE).
