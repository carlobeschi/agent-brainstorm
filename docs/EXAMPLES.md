# Examples and scenarios

[Back to the project](../README.md) · [Using the app](USING.md)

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
