# Study mode: one agent alone, one agent with a process, a group

Study mode runs the same brief three ways and exports the results for a blind comparison by people. It answers an engineering need: a research lab wants to test whether a group of agents makes something better than one agent alone. This mode builds and runs the comparison. It does not choose the cases, the models or the budget, and it does not judge the results.

It lives in `app/study.js`, next to the brainstorm page. The page (`app/server.js`, `app/engine.js`) does not use it and is unchanged; study mode reuses the engine's prompts, parsers and shuffles.

## Why here, and not a separate runner

Two bases could have held it:

- **agent-brainstorm** already runs CLI agents (Claude Code, Codex, agy) with web search in research, file writing in builds and, for some agents, commands. Its group pipeline (research, ideas, anonymous vote, build, cross review, refine, final vote) is exactly the group condition.
- **multi-harness** research mode already has a frozen manifest, per-call records, budget stops and a blind A/B export, but each call is one stateless API request with no tools, and CLI agents are refused on purpose.

The conditions need tools (web, files, sometimes commands), so the runner has to drive the CLI agents: that is agent-brainstorm. What is reused from each:

| From | Reused | How |
|---|---|---|
| agent-brainstorm `engine.js` | every group prompt (research, ideas, vote, build, review, refine, final), the reply formats, the idea, score and review parsers, the anonymised copies of builds, the seeded shuffles and ballots, the voter-mean adjustment, the "nobody to ask" rule | imported as is |
| agent-brainstorm `common.js` | the agent environment filter (an agent sees only the variables its entry lists), the refusal of loosening flags, killing an agent's process tree | imported as is |
| agent-brainstorm `agents.json` | the agent catalogue and its commands | the commands are copied into the manifest when a study is frozen |
| multi-harness research mode | the design, not the code (it is Python): frozen manifest with a hash, no substitutions, unknown cost never counted as zero, resume that never samples a returned call twice, public/private export folders, opaque ids, counterbalanced forms, answers A/B/indifferent, rater codes instead of names, verify with errors (blindness, integrity) and warnings (names inside texts) | re-implemented in Node |

Not reused, and not supported: multi-harness's API adapters, its exact model-id check, its discussion condition and its human coding of what was said. Study mode works only with CLI agents (or any command the catalogue gives it).

The plan to merge agents-wrapper into agent-brainstorm is not affected: study mode is one more file in `app/`, with its own tests.

## The three conditions

**solo_simple.** Agent X gets the brief and makes a package. In the catalogue, an agent's web access is in its read-only `research` command and its file writing in its `build` command, which has no web. So the single pass is two sessions: a look-up (web, read-only; its notes go to the next session) and the making (files, no web). Nothing else is asked of it. `solo_simple.lookup: false` drops the look-up.

**solo_process.** The same X, alone, through explicit steps, each a new process with no memory of the others:

| Step | Sessions | What the session sees |
|---|---|---|
| research | `research_sessions` (default 1) | the brief |
| ideas | `idea_sessions` (default 1), `ideas` in total (default 9) | the brief and all research notes; not the other idea sessions |
| vote | 1 | the brief and every idea, shuffled, with the study's criteria |
| build | `builds` (default 1), each in its own folder | the brief, the notes, the top `top` ideas |
| review | `reviews_per_build` per build (default 2) | a copy of one build (no history, no builder's reply); told it is the same model |
| refine | 1 per build, in that build's folder | its reviews and the numbered suggestions |
| final | 1, only when `builds` > 1 | copies of all builds, shuffled |

The prompts say plainly that the reviewer is the same model in another session. Several calls of one model are not independent reviewers, and the records do not claim they are.

**group.** X, Y and Z through the brainstorm app's own steps and prompts: research (notes shared without names), `ideas_per_agent` ideas each, a vote on the others' ideas only, the top `top` built by every agent in its own folder, each agent reviews the others' builds (copies, no names, shuffled), each refines its own, each scores the others' refined builds. The best average wins. These are the same steps as an app run, not the same run: the original gift run cannot be reproduced.

All three get the same delivery rules (`WHAT TO DELIVER` in every build prompt) and the same rule that nobody can be asked during the run.

## The package

Every condition ends with one folder, copied to `trials/<trial>/package/`:

- `README.md`: a short page that introduces the package (at most `package.max_intro_words`, 400 by default);
- the materials: at least one other file.

Work notes (`BRAINSTORM.md` in the group, `WORKLOG.md` in the solo conditions) stay out of every package alike. Links, special files, odd file names, and files over the limits are not copied and are listed as violations. A package that breaks the schema is never edited: `package.on_violation` says whether it is only flagged (`flag`, default) or left out of the export (`exclude`).

The one renderer, the same for every package: `README.md` turned into a page with a little markdown (headings, lists, code, bold, links), all text escaped, links only to files inside the package, a content security policy that runs no script. HTML pages, SVGs and scripts in a package are listed, never run, and named as rendering notes. A README that is not valid UTF-8, or holds HTML, is noted too.

## The spec

A JSON file. Everything has a default except the brief(s), `study_id`, `x` and (for the group) `group`.

```json
{
  "study_id": "gift-pilot-1",
  "cases": [{ "id": "gift", "brief": "..." }],
  "repetitions": 1,
  "x": "claude",
  "group": ["claude", "codex", "gemini"],
  "conditions": ["solo_simple", "solo_process", "group"],
  "compare": [["solo_simple", "group"], ["solo_process", "group"]],
  "agents": {
    "claude": { "model": "claude-opus-5-5", "report": { "model": "...", "tokens": "..." }, "usd_per_mtok": null }
  },
  "criteria": ["would the person use it", "the facts and prices can be trusted", "it can be made well in the time"],
  "solo_simple": { "lookup": true },
  "solo_process": { "research_sessions": 1, "ideas": 9, "idea_sessions": 1, "top": 1, "builds": 1, "reviews_per_build": 2, "refine": true, "tie": "seeded" },
  "group_params": { "research": true, "ideas_per_agent": 3, "top": 1, "refine": true, "tie": "seeded" },
  "minutes": { "lookup": 10, "make": 30, "research": 10, "ideas": 5, "vote": 5, "build": 20, "review": 10, "refine": 20, "final": 5 },
  "limits": { "max_calls": 200, "max_calls_per_trial": 60, "max_trial_minutes": 240, "max_usd": null, "reserve_usd_per_call": 0, "unknown_cost": "stop", "retries": 0, "resume_interrupted": "incomplete", "build_timeout": "fail", "parallel": true },
  "package": { "max_intro_words": 400, "max_files": 200, "max_file_bytes": 26214400, "max_total_bytes": 104857600, "on_violation": "flag" },
  "seed": "any text"
}
```

- `agents.<id>.model` pins the model; left out, the program's default is used and the manifest says so.
- `agents.<id>.report`: two optional patterns (the first group is read) for the model and the token count the agent prints on its output or errors. Without them the model is "unverifiable" and tokens are "unknown". The patterns for the real CLIs are not given here: they have not been checked against real output.
- `agents.<id>.usd_per_mtok`: a blended price per million tokens, to turn tokens into an estimated cost. Without it the cost is "unknown".
- `access_probe`: optional, the result of a probe of the agents' access (for example the page's "Test the agents first"), attached as is. Without it the manifest says access is declared, not verified.
- Never put a key in the spec: freezing refuses anything that looks like one.

## Commands

```sh
node app/study.js freeze spec.json            # → ~/.agent-brainstorm/studies/<study_id>/ (BRAINSTORM_STUDIES to change)
node app/study.js run <study-dir> --real      # --real is required for any agent that is not a fake
node app/study.js retry <study-dir> --call <call-id> [--restore]       # preview: no call, nothing changed
node app/study.js retry <study-dir> --call <call-id> [--restore] --apply --by <code> --reason "…"
node app/study.js audit <study-dir>          # manifest, logs and every prompt and reply against their hashes
node app/study.js derive <study-dir> new-spec.json   # a new study when the configuration changes
node app/study.js export <study-dir> --forms 2 [--seed s] [--redact] [--partial]
node app/study.js verify <export-dir>
node app/study.js vote <export-dir> --rater r1 --form form-… --item i-… --choice A|B|indifferent [--comment "…"]
node app/study.js votes <export-dir> ballot.csv
node app/study.js results <export-dir>
node app/study.js example                     # the fictional example, offline, fake agents
```

`npm run study -- <command>` works too.

## What is recorded

`manifest.json` (and its sha256), frozen before anything runs: the cases and their hashes, the conditions, a sample of every step's prompt with its hash, X and the group, each agent's commands (with the model filled in), the environment variable names it may see (never values), its declared access, the parameters, minutes, limits and package rules, the seed, the trial plan in its drawn order, the rules (below), what cannot be verified, and the code version (commit, and hashes of `study.js`, `engine.js`, `common.js`). A study is never re-frozen: a changed manifest is refused.

`calls.jsonl`, one start and one end line per attempt (an attempt that was followed by another is an `attempt-end` line; the attempt that counts is the last `end`): the trial, condition, step and agent; the prompt file and its hash; the files in the working folder at the start, with hashes (what the call could see); the earlier calls whose outputs are in the prompt; the reply file and its hash; status (`ok`, `failed`, `timed_out`, `truncated`, `empty`, `stopped`, `interrupted`, `not_started`) and the original reason (exit code, signal, timeout); times; model asked and model reported (or "unverifiable"); tokens and cost (or "unknown"); for builds and refinements, the git commit before and after and every file's hash. Every prompt, reply and error output is in `calls/`.

`results.json`: per trial, its status and reasons, each step with its calls, the agents' decisions (ideas, ballots, votes, ranking, ties, reviews, suggestions, which were taken, final votes and winner), use (calls, tokens, cost, time, models reported) and the package report. A summary per condition, and the differences between conditions (models, access, sessions). The agents' votes are a record of the process, kept apart from people's votes.

## The rules (fixed in every manifest)

- No substitutions: the agents and models are the manifest's; a failed agent is never replaced.
- A required call that fails (error, timeout, empty, cut off, unreadable reply) makes the trial incomplete. Nothing missing is counted as done.
- Retries only up to `limits.retries` (0 by default), only before a build has touched a file. Every attempt is recorded.
- Ties: broken by a seeded shuffle only if the condition's `tie` is `seeded`; with `incomplete`, a tie stops the trial. Recorded either way.
- Budget: before each call, the call counts (counted when calls start, so parallel calls count), the trial's time and the known spending plus reservations are checked. Calls already running can take spending past `max_usd`, and unknown costs can't be added up, so the cap is not absolute.
- With `max_usd` set and `unknown_cost: "stop"`, no call starts once any cost is unknown. With CLI agents that print no token counts, that means the study stops after the first call: use `max_calls` as the cap instead, with `max_usd: null` or `unknown_cost: "continue"`, and say so.
- A failed call is made again only when a person authorises it with `retry --apply` (below). The failed attempt stays in the log as it was, and every attempt counts towards the limits.
- A change of agent, model, command, access, prompt or limits is a derived study (`derive`), not a retry.
- Resume: running a study again reuses every call that returned (its saved reply, if its prompt is the same; a changed prompt is refused). A call that was running when the study stopped is `interrupted` and the trial is incomplete, unless `resume_interrupted` is `rerun`. Reviewers and voters always get copies of the recorded version of each build, so a resumed study shows them what it showed before.
- Packages are never edited, except by `--redact` at export, which is recorded.
- Generated code and pages are never run.

## Retrying a failed call

Running a study again never retries a failure: the failed call is reused as a failure and the trial stays incomplete. To try it again (for example after a provider's 429 quota error), a person looks at the preview, then authorises one new attempt.

1. Preview. Makes no call and changes no file:

   ```sh
   node app/study.js retry <study-dir> --call case-1-r1-group/refine/gemini
   ```

   ```json
   {
     "preview": "no call was made and nothing was changed",
     "ok": true,
     "errors": [],
     "warnings": [],
     "call": { "id": "case-1-r1-group/refine/gemini", "attempt": 1, "status": "failed", "why": "exit 1",
               "model_requested": "…", "model_reported": "…",
               "stderr_tail": "Error: RESOURCE_EXHAUSTED (429): quota exceeded …" },
     "trial": { "id": "case-1-r1-group", "condition": "group", "status": "incomplete", "reasons": ["refine: refine/gemini exit 1"] },
     "steps": [
       { "phase": "research", "calls": [{ "id": "case-1-r1-group/research/claude", "state": "reuse", "attempt": 1 }, "…"] },
       "…",
       { "phase": "refine", "calls": [{ "id": "…/refine/claude", "state": "reuse" }, { "id": "…/refine/gemini", "state": "retry", "attempt": 1 }, "…"] },
       { "phase": "final", "calls": [{ "id": "…/final/claude", "state": "to run" }, "…"] }
     ],
     "folder": { "path": "trials/case-1-r1-group/work/gemini", "head": "d9a7…", "before": "d9a7…", "after": "d9a7…", "failed_attempt_changed_files": false },
     "budget": { "calls_made_in_study": 18, "max_calls": 200, "calls_made_in_trial": 18, "max_calls_per_trial": 60,
                 "calls_left_to_make_at_least": 4, "usd_known": 0.27, "calls_with_unknown_cost": 0, "max_usd": null,
                 "unknown_cost": "stop", "earlier_trial_minutes": 3.1, "max_trial_minutes": 240 },
     "same_study": "The retry uses the frozen manifest … To change any of them, make a derived study (derive).",
     "next": "node app/study.js retry <study-dir> --call case-1-r1-group/refine/gemini --apply --by <your code> --reason \"<why>\""
   }
   ```

   `steps` is the whole rest of the trial: every call that returned and will be reused, the one retried, and every call still to make. A call that failed and is not the one named stays failed: the trial will stop there.

2. Authorise. Records who (a code, never a name), why, and which attempt; makes no call:

   ```sh
   node app/study.js retry <study-dir> --call case-1-r1-group/refine/gemini --apply --by lab1 --reason "429 quota error; quota reset at 10:00"
   ```

   ```json
   { "authorised": "retry-590fbb3e", "call": "case-1-r1-group/refine/gemini", "attempt": 2, "restored": null, "warnings": [],
     "next": "node app/study.js run <study-dir> --real" }
   ```

   It appends to `retries.jsonl` (the authorisation, with the manifest hash, the plan's hash, the limits as they stood, and the warnings shown) and to `trial-history.jsonl` (the trial's result before the retry), and sets the trial to run again.

3. Run. `run` makes attempt 2 of that call only, reuses everything that returned, and goes on with the later steps. The new attempt's lines carry `retry_of` (the failed attempt, its status and reason, the authorisation, who and why), with its own status, times, model asked and reported, tokens and cost (or "unknown").

Refused, with the reason, and nothing changed:

- the call succeeded, was never started (a limit stopped it), or has an unfinished later attempt (run the study once so it is recorded as `interrupted`, then retry that attempt);
- a retry of that attempt is already authorised and not used, or the trial is complete;
- a call to be reused has lost or changed its saved reply, or a build's recorded version is no longer in its folder;
- the failed call's folder holds changes no call recorded, or is not where the failed attempt left it;
- the failed attempt changed files (a build or refinement cut off part way) and `--restore` was not given. With `--restore`, the partial work stays on a branch `study-failed/<attempt>-<call>` in that folder and the folder goes back to the commit before the attempt: nothing is deleted;
- the study has made `max_calls`, the trial `max_calls_per_trial` (every attempt counted), the known spending has reached `max_usd`, or the trial has used its `max_trial_minutes` (time of earlier runs counted);
- with `max_usd` set and `unknown_cost: "stop"`, any call so far has an unknown cost. With `unknown_cost: "continue"` the retry is allowed and the preview warns that unknown costs are not counted as zero.

At run time, the retried call's prompt must be the one recorded: if anything it depends on changed (an input, a file list, a newer version of the app's code), the run stops with an error before making the call. A crash during the retry leaves a start line with no end; the next run records it as `interrupted` and makes no call; a new `retry --apply` for that attempt is needed.

## Derived studies

A retry always uses the frozen manifest. To change an agent, a model, a command, access, a prompt, a limit or anything else in it, make a new study from a new spec:

```sh
node app/study.js derive <study-dir> new-spec.json
```

The new study is frozen like any other, with its own `study_id`, and its manifest has `derived_from`: the parent's id and manifest hash, the parts that changed (`agents`, `limits`, `prompts`, …) and a note that it is not a replica. No call or result is carried over. Whether its results can be compared with the parent's is for the lab to decide; the tool does not claim it.

## Audit

`audit <study-dir>` checks the manifest against its hash, the three logs (`calls.jsonl`, `retries.jsonl`, `trial-history.jsonl`) and every prompt and reply file against the hash in its log line. Each log line carries `prev`, the hash of the line before it, so a changed, removed or inserted line shows. Lines written before chaining (studies from the first version) have no `prev`; they are accepted only at the start of a file, and listed in `notes`.

## The export

`exports/<id>/public/` is for raters; `exports/<id>/private/` (folder 0700, files 0600) holds the key and, later, the answers.

- One item per case, repetition and comparison: by default solo_simple vs group and solo_process vs group. If any comparison has a side that is incomplete (or breaks the schema with `on_violation: exclude`), nothing is exported and the reasons are listed. With `--partial`, only the complete comparisons are exported; the rest are listed in the key under `excluded`, and the key says `partial: true`.
- Before export, `audit` must pass, and each trial's chain is checked: every call the trial needs has an accepted (`ok`) attempt, the final folder is at the commit its last accepted build or refinement left, and every package file equals that commit's file. The chain goes into the private key (`chains`: accepted attempts with their commits and reply hashes, and the failed attempts kept apart); `verify` recomputes it. Conditions never appear on the public side.
- Forms (`--forms`, default 2): in the first, a random half of the items show the first condition as A; every next form flips all positions; item order is shuffled in each. Item and form ids are random (`i-1a2b3c4d`, `form-…`), never derived from conditions.
- An item: `brief.txt`, `A/` and `B/` (the package files), `A.html` and `B.html` (the one renderer). Each form has `form.json` and a `ballot.csv` to fill in.
- The group's package appears in both comparisons. The key lists it under `repeated_packages`, and the raters' `README.txt` tells them a package can repeat. A rater can recognise it.
- All public files get the same date (2000-01-01).
- Before export, every package file is checked against the hash recorded when the package was made; a changed file stops the export. After export, `verify` checks: only opaque names; the export's own files mention no condition, case, trial or study; every public file matches the key's hash; every package file matches the trial's package (or a recorded redaction); dates unchanged. Errors: those, and any home folder path (`/Users/…`, `/home/…`) in any file. Warnings: agent, lab or model names inside texts, for a person to check. Blind as far as names, ids, dates and fields go; style and content can still give a condition away.
- `--redact` replaces home folder paths and agent, lab and model names in text files with neutral words, and records every change (file, hash before and after) in the key. Binary files (PDFs, images) are not redacted: their names are only warned about.

## People's votes

`vote` records one answer (A, B or indifferent, optional comment) from a rater code (letters, digits, `-`, `_`; never a name) in `private/responses.jsonl`. `votes` reads a filled-in ballot CSV (`rater,form,item,choice,comment`; blank choices are skipped and listed). `results` unblinds them into `private/human-results.json`: per comparison, how many chose each condition, how many were indifferent, how many chose position A or B, how many raters; and every answer with its conditions. A rater's last answer for an item counts. No test or weighting: the analysis is the lab's.

## Security

- The agents' commands come from the catalogue and are refused if they loosen permissions, as on the page. Each agent sees only the environment variables its entry lists.
- Each build is its own git folder under the trial; reviewers and voters get copies without history, links or other agents' names. Whether an agent can read outside its working folder depends on its own CLI's sandbox and permission mode, as on the page; study mode does not add a sandbox.
- Nothing generated is executed by study mode. The rendered pages are static, escaped and script-free.
- `run` refuses agents that are not fakes unless `--real` is given: real agents can cost money, and a person must agree the budget first.
- Keys are never in the spec, the manifest or the logs. Agents' outputs, however, can contain anything: check the export's warnings before sharing it.

## Known limits

- A retry needs the agent's CLI and the app's code to produce the same prompt as before. Updating the app between the failure and the retry can change a prompt; the run then stops with an error, and the way on is a derived study.
- If an agent has no pinned model, its CLI's default model can change between attempts; the preview warns, and the served model is only as checkable as the CLI's output (often "unverifiable").
- A call that returned `ok` is never retried, even if a person thinks its answer was poor.
- The chain of logs shows edits to a log; it does not stop someone who rewrites a whole log and its chain. Keep a copy of the hashes (for example the export key) elsewhere.
- Only the failed call is retried. If its trial has another failed call, the trial stops there again; that call needs its own retry after.
- Calls already running when a limit is reached are not stopped, so spending can pass `max_usd`; unknown costs cannot be added up.

## Not verified live

Everything above is tested offline with fake agents (`tests/study.spec.js`, `examples/study/fake-agent.js`, which can fail once with a 429-like error, leave partial files, or print no token count). The retry has not been tried with a real provider's quota error. Not yet checked with the real CLIs: what each prints that a `report` pattern could read; whether the solo prompts work as well with them as the app's prompts do; how long each condition takes and costs; whether access is really equal (Codex can run commands in builds, Claude and Gemini cannot, as the catalogue stands).
