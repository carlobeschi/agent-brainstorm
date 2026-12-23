# Using agent-brainstorm

This guide covers what the app is good for, and how you choose where *you* step in: from pressing Start and watching, to taking every key decision yourself, to facilitating the agents as they work.

## What it is good for

The app lets several AI agents, usually from different labs, explore one problem side by side, judge each other's ideas without knowing who wrote them, and each build the ideas that came out on top. That makes it useful for:

- **Getting a wider spread of ideas.** Different models notice different things. With research turned on, each one brings its own findings and sources before proposing anything.
- **Seeing the same idea in different hands.** Every agent builds every winning idea, so you can compare implementations of one plan instead of one implementation of several plans.
- **Choosing a tool or model for a kind of work.** Run the same problem with different agents, instructions or settings and compare what comes out.
- **Studying how agents judge and collaborate.** You can see which ideas win blind votes, and whether winning ideas are the ones that turn out well. You can also check whether longer pitches win, whether a generous voter skews the result, and whether a report matches the work.
- **Small real tasks.** An interface tweak, a bug hunt with clues spread across files and logs, a feature with constraints in an existing project, or an open brief such as "make this easier for a first-time user". The **Start from an example** menu has one of each.

What it is not: a way to ship code without looking. Every build stays on its own branch in a run folder on your computer; nothing is pushed, merged or published.

## Where you can step in

The app has a lean flow and optional interactive layers.

- **Lean (the default).** Every check-in below is left to the agents. You press Start and the run goes from start to finish on its own, with nobody at the screen.
- **Interactive.** Each setting you turn on adds one place where the run stops and waits for you. You can add one, several or all of them.

A run has several moments where a person can take part, plus two ways for the agents to come to you. Each has a setting on the start form.

| Moment | Leave it to the agents | Do it yourself | Setting |
|---|---|---|---|
| **1. The brief** | One agent turns a short goal ("a nicer cat game") into the full problem every step works from. You can read it on the run page. | You write the full problem yourself. | **Who writes the brief?** |
| **2. Research** | Each agent researches alone and shares its findings, or keeps them. | Put what you know into the problem or the context folder, and turn research off. | **Research first?** and **Context** |
| **3. Judging the ideas** | Agents score each other's ideas (never their own), on your criteria if you give any. | Write the criteria they must use. Add your own blind pick to compare with theirs. | **Voting criteria**, **Pick blind** |
| **4. What gets built** | The ideas with the best average go forward. | The run stops after the vote and waits for you to choose, before or after seeing the vote. | **Who decides what gets built?** (with **Pick blind** to choose without seeing authors or votes) |
| **Questions before the start** | Each agent works from the brief as it is. | Each agent may ask you up to three questions before any work starts. You answer each one, or let the agents decide. Every agent then sees all the questions and answers, without names. | **Agents may ask me questions before they start** |
| **Help at any step** | An agent with a doubt decides by itself. | An agent with a doubt stops and asks you. A box appears at the top of the run page, and the tab title shows how many questions are waiting. When you answer, the agent's step starts again with your answer. | **Agents may stop and ask me for help at any step** |
| **Your own ideas** | Only the agents propose ideas. | You propose ideas too, at the same time. The agents are told, and vote on yours like on each other's, without knowing which are yours. | **I propose ideas alongside the agents** |
| **5. Reviewing the builds** | Each agent reviews the other agents' builds, without names, and suggests changes. Each builder decides which to make. | You review the builds too. The builders see your suggestions, marked as yours, and still decide which to make. | **I review the builds too** |
| **6. The winner** | The agents score the refined builds; the best average wins. | The run waits after their vote, and you pick the winner. You can also add your own scores, kept apart from theirs. Their scores and their winner stay hidden until you have picked. | **Who picks the winner?** |
| **7. The final judgement** | Nothing more. | Score each idea apart from its execution, and note whether each report matches what you found. | **Your look at the results**, in the run page's **Your turn** view |

Every setting in this table except the context is in the form's **Customize run** panel, under *Where you step in* or *The steps*. On the run page, everything you do is in the **Your turn** view, which opens by itself when the run waits for you.

Two more settings shape a run without being check-ins: **Instructions written by** (whose words the agents follow at every step) and **Words per idea, at most**.

### The levels in practice

**Level 0: press go and watch.**

- Pick an example, or type a one-line goal and let an agent write the brief.
- Leave "Who decides" on the agents' vote, and press Start.
- Watch it live in **Now**, or come back later: a finished run opens on its **Result**, with the winning ideas, each agent's build, and the files it changed. **Steps** has every step's detail.

**Level 1: you set the frame.**

- Write the brief yourself, give the context folder, and add two or three voting criteria that say what "good" means to you.
- From there, the agents run the rest.

**Level 2: you choose what gets built.**

- Set **Who decides what gets built?** to *Me*. After the vote, the run stops with "Your turn" at the top, and the **Your turn** view opens with the ideas to choose from.
- You see every score with its reason, choose the ideas to build, and press **Build these**. Or let the vote decide.
- Your choice is saved, with what the agents would have picked.

**Level 3: you choose blind.** Also tick **Pick blind**.

- While the agents vote, you see only the ideas: shuffled, without authors, with their length in words.
- You choose first. Then the authors and the vote appear, and the run builds what you chose.
- This keeps your judgement free of the agents' scores, and shows you afterwards where you and they disagreed.

**Facilitator: the agents can come to you.** Tick one or both of the boxes for questions.

- Before the start, the run shows the agents' questions in a box at the top of the page and waits. Answer each one, or press **Let it decide**.
- With help on, any agent can stop during research, ideas, the vote or the build to ask you something. Only the agent that asked hears your answer.
- Every question and answer is kept in the run, in **Questions** under **Steps** on the run page, and in `state.json`.
- This is the role of a facilitator in a design sprint: you don't do the work, you remove the doubts that would send it the wrong way.

Two limits to know:

- An agent cannot be interrupted in the middle of its work. It stops itself by ending its turn with a question, and then its step starts again with your answer. A build keeps the files it had already changed.
- An agent can ask for help at most twice in one step. After that it must decide alone. While a question waits, the run waits too, so leave these boxes off when nobody is watching.

**Level 4: you judge the end result too.**

- When the run is done, fill in **Your look at the results** in **Your turn** (one form, one Save):
  - a score for each idea;
  - a score for each agent's take on it (each refined build, when there was a second round);
  - whether each report "matches", "claims more" or "claims less" than you found.
- Over several runs, this tells you whether the ideas that win votes are the ones that turn out well.

You can mix levels, for example an agent-written brief with your choice of what gets built, or questions before the start with no other check-in.

## A few tips

- **Two or three agents, two or three ideas each,** is plenty to start with. Every agent builds every winning idea, so the build step grows with both numbers.
- **Give a context.** Agents propose better ideas when they can read the material: a folder or a git link. They each work on a copy; your original is never touched.
- **Criteria make votes readable.** Without them each vote is one score and a sentence. With them you see why an idea won or lost, criterion by criterion. Too many criteria tend to make all the scores look alike.
- **Mind the rooms.** An agent that cannot search the web or run commands is working in a different room from one that can. The run page shows this under each agent. Keep it in mind before concluding that one model is better.
- **The vote is not a verdict.** Each author is judged by a different set of voters, since nobody scores their own ideas. Look at the adjusted average next to the plain one, and try a word limit if one agent writes much longer pitches.
- **Everything is saved.** Every prompt, reply, score, patch, your pick and your ratings go in the run folder (`~/.agent-brainstorm/runs/`), so you can come back to a run or compare several.

## The seven steps

1. **Research** (optional). Each agent looks into the problem alone and brings back a few findings with sources, plus one surprise.
2. **Ideas.** Each agent proposes its own ideas, alone.
3. **Vote.** Each agent scores the *other* agents' ideas from 1 to 10, with a reason. The ideas are shown without names and in a shuffled order, and an agent never sees its own.
4. **Build.** The best ideas go forward, and *every* agent builds *all* of them, alone, on its own git branch of a copy of your material.
5. **Review.** Each agent reviews the other agents' builds, without names, like a code review: what works, what doesn't, and up to five changes for each.
6. **Refine.** Each builder reads the reviews of its own build and decides which changes to make, then says which it took and which it left.
7. **Final vote.** Each agent scores the other agents' refined builds. The best average wins, or you pick the winner.

Steps 5 to 7 are on by default and can be turned off, for a single round that ends with the builds. You can also take part as a player: propose your own ideas alongside the agents (they are told, and vote on yours without knowing which they are) and review the builds with them.

You watch it live: ideas as they come, every score with its reason, each build side by side with its files and patch, the reviews, what each builder changed, and the final scores. The app saves runs locally without publishing them. See [Safety](SAFETY.md) for the limits of local execution.

It is a way to see what several agents come up with for the same problem, how they judge each other's ideas when they can't see who wrote them, and how the same idea turns out in different hands.

## The form

The form shows only what every run needs: the problem, the context, the agents, and **Start**. It starts empty each time. You write the problem; **Help me write it**, under it, opens the ready-made examples and the choice of an agent that writes the brief from a short goal. A line above Start lists the steps the run will take. Everything else is in one **Customize run** panel, in three groups: *The steps* (research, sizes, criteria, round 2), *Where you step in* (all off by default) and *Prompts*. While it is closed, the panel lists each setting that differs from the default. Choosing an example sets everything in the panel back to its default first, and **Back to the defaults** does the same. The page remembers whether you left the panel open.

| Setting | What it does |
|---|---|
| **Start from an example** | Fills in the form with one of six ready-made [software scenarios](EXAMPLES.md). |
| **The problem** | What the agents should explore, in your own words. |
| **Who writes the brief?** | You (what you typed is the problem), or one of the agents, from what you typed as a short goal. |
| **Context** | A folder on your computer or a git link. The agents read it; each builds on its own copy, and the original is never changed. Leave empty for no material. |
| **Agents** | Who takes part (at least two, since nobody scores its own ideas). |
| **I propose ideas alongside the agents** | You write as many ideas as each agent, while they write theirs. The run waits for yours. The agents are told that the person proposes ideas too, and score yours like the others, without knowing which they are. Their ideas stay hidden on the page until you have sent yours. |
| **Research first?** | No; yes and everyone reads everyone's findings (without names); or yes and each keeps its own. Research is read-only. Agents whose research command allows it may search and read the web. |
| **Voting criteria** | Optional, one per line. Each agent then scores every idea on each criterion, with a sentence why, and an idea's score is their average. |
| **Instructions written by** | Who wrote the prompts for every step (see [Whose words?](CONFIGURATION.md#whose-words)). |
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
