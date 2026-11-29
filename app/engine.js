// @ts-check
// The brainstorm engine. A person writes a
// problem, picks the agents, how many ideas each brings and how many of the
// best go forward. Then, with no one in the loop:
//
//   research (optional) every agent researches the problem alone (the web,
//           if its research command allows it, read-only; else what it
//           knows) and brings a few findings with sources and one surprise.
//           "shared": every agent then sees everyone's notes, without names;
//           "own": each sees only its own (to compare the two).
//   ideas   every agent proposes N ideas, alone, after reading the context
//           folder if there is one, and the research notes it may see.
//           With "play", the person proposes ideas too, at the same time; the
//           agents are told so, and vote on them like on the others.
//   vote    every agent scores the other agents' ideas from 1 to 10, without
//           names and in its own shuffled order; it never sees its own.
//   build   every agent develops the top K ideas, alone, in its own git branch
//           (brainstorm/<agent>) of a copy of the context, and says what it did.
//
// Then a second round on the builds (on unless "refine" is off):
//
//   review  every agent reviews the other agents' builds (copies, without names,
//           in a shuffled order), like a code review: what works, what doesn't,
//           and up to 5 changes for each. With "review_by_me", the person
//           reviews them too, and the run waits for it.
//   refine  every builder reads the reviews and decides which changes to make,
//           in its own branch, and says which it took and which it left.
//   final   every agent scores the other agents' refined builds, without names.
//           The best average wins; with "final_decide: me", the person picks the
//           winner after seeing the scores. The person's own scores are kept apart.
//
// Agents read files to propose and vote, and also edit them to build, only in
// their own folder inside the run folder (commands in app/agents.json).
// Nothing is pushed or published: the branches stay in the run folder.
//
// Run folder: <out>/<stamp>-<words>/ : state.json (everything the page shows),
// repo/ (the copy of the context), build/<agent>/ (each agent's branch),
// patches/<agent>.patch, steps/ (every prompt and reply).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { agentEnv, fill, stamp, killTree, stripAnsi, refuseLoose, parseIdeas, parseScores, tally, ballot, shuffled, anonymise } = require('./common');

// Your own settings live in ~/.agent-brainstorm (BRAINSTORM_HOME): agents.json, instructions/, runs/.
const HOME = () => process.env.BRAINSTORM_HOME || path.join(os.homedir(), '.agent-brainstorm');
const AGENTS_FILE = () => process.env.BRAINSTORM_AGENTS
  || [path.join(HOME(), 'agents.json')].find(f => fs.existsSync(f))
  || path.join(__dirname, 'agents.json');

const PHASES = ['research', 'ideas', 'vote', 'build', 'review', 'refine', 'final'];
const MAX_REPLY = 200000;

// ---- Agents ----

function onPath(cmd) {
  if (!cmd) return false;
  if (cmd.includes('/')) return fs.existsSync(cmd);
  return (process.env.PATH || '').split(path.delimiter).some(dir => {
    try { fs.accessSync(path.join(dir, cmd), fs.constants.X_OK); return true; } catch { return false; }
  });
}

// The agents of the catalogue, with their model and whether their program is installed.
function loadAgents(file = AGENTS_FILE()) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(raw.agents)) throw new Error(`${file}: "agents" must be a list`);
  return raw.agents.map(a => {
    if (!a || typeof a.id !== 'string' || !/^[\w-]{1,40}$/.test(a.id)) throw new Error(`${file}: every agent needs an "id" of letters, digits, - or _`);
    for (const m of ['read', 'build']) {
      if (!Array.isArray(a[m]) || !a[m].length) throw new Error(`${file}: agent ${a.id} has no "${m}" command`);
      refuseLoose(a[m], `agent ${a.id} ${m}`);
    }
    if (a.research != null) {
      if (!Array.isArray(a.research) || !a.research.length) throw new Error(`${file}: agent ${a.id}: "research" must be a command`);
      refuseLoose(a.research, `agent ${a.id} research`);
    }
    return { ...a, label: a.label || a.id, model: typeof a.model === 'string' ? a.model : '', env: Array.isArray(a.env) ? a.env : [], web: !!(a.research && a.web), available: onPath(a.read[0]) };
  });
}

// The command, with {model} (or the flag before it dropped when there is none) and {price} filled in.
function commandFor(agent, mode) {
  const cmd = (agent[mode] || (mode === 'research' ? agent.read : null)).slice();
  if (!agent.model) for (let i = cmd.length - 1; i > 0; i--) if (cmd[i] === '{model}') { cmd.splice(i - 1, 2); i--; }
  return fill(cmd.map(s => String(s).split('{price}').join(String(agent.max_price ?? 2))), '{prompt}', agent.model);
}

// ---- One agent call ----

// live: { out, err } updated as the agent writes, for the page. children: to stop them.
function runOnce(agent, mode, prompt, cwd, ms, live, children) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const cmd = commandFor(agent, mode);
    const viaArg = cmd.some(s => s.includes('{prompt}'));
    const [bin, ...args] = cmd.map(s => s.split('{prompt}').join(prompt));
    const cur = { out: '', err: '', timedOut: false, spawnError: '' };
    let child;
    try {
      // "clean_home": the agent gets an empty home folder of its own, so it loads none of
      // the user's skills, plugins or settings (Vibe reads ~/.agents/skills, for one).
      const env = agentEnv(agent.env);
      if (agent.clean_home) { env.HOME = path.join(os.tmpdir(), `brainstorm-home-${agent.id}`); fs.mkdirSync(env.HOME, { recursive: true, mode: 0o700 }); }
      child = spawn(bin, args, { cwd, env, shell: false, detached: true, stdio: [viaArg ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
      if (!viaArg && child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(prompt); }
    } catch (e) { return resolve({ text: '', why: e.message, err: '', ms: 0 }); }
    children.add(child);
    const timer = setTimeout(() => { cur.timedOut = true; killTree(child); }, ms);
    child.stdout.on('data', c => { if (cur.out.length < MAX_REPLY) cur.out += c; live.out = stripAnsi(cur.out).slice(-6000); });
    child.stderr.on('data', c => { cur.err = (cur.err + c).slice(-64000); live.err = stripAnsi(cur.err).slice(-3000); });
    child.on('error', e => { cur.spawnError = e.message; });
    child.on('close', code => {
      clearTimeout(timer);
      children.delete(child);
      const text = stripAnsi(cur.out).trim();
      const why = cur.spawnError || (cur.timedOut ? 'timed out' : code !== 0 ? `exit ${code}` : !text ? 'empty reply' : null);
      resolve({ text, why, err: cur.err, ms: Date.now() - t0 });
    });
  });
}

// ---- Prompts ----

const contextLine = (S, where) => S.context
  ? `The ${where} holds material for this (${S.context_kind === 'git' ? 'a copy of a git repository' : 'a copy of a folder'}). Read what you need of it.`
  : `The ${where} is empty: there is no material beyond the problem above.`;

const MAX_NOTES = 6000;

// ---- Instruction sets ----
// The prompts below were written by Claude (this app's author). Another agent can
// write its own set (write-prompts.js), from the purpose of each step only: a JSON
// file with one template per step, using {placeholders}. The reply format each step
// needs (so the app can read the replies) is always added by the app, below the template.

const INSTR_DIR = () => process.env.BRAINSTORM_INSTRUCTIONS || path.join(HOME(), 'instructions');
const STEPS = {
  research: ['problem', 'agents', 'context', 'web', 'sharing'],
  ideas: ['problem', 'agents', 'context', 'notes', 'ideas_per_agent', 'top'],
  vote: ['problem', 'context', 'ideas', 'count', 'top', 'criteria'],
  build: ['problem', 'notes', 'winners', 'folder', 'can_run'],
};
const NEEDED = { research: ['problem'], ideas: ['problem', 'notes', 'ideas_per_agent'], vote: ['problem', 'ideas'], build: ['problem', 'notes', 'winners'] };

// Throws if a set lacks a step or a placeholder the step cannot do without.
function checkInstructions(set) {
  if (!set || typeof set !== 'object') throw new Error('not an object');
  for (const [step, need] of Object.entries(NEEDED)) {
    if (typeof set[step] !== 'string' || set[step].trim().length < 40) throw new Error(`"${step}" is missing or too short`);
    for (const v of need) if (!set[step].includes(`{${v}}`)) throw new Error(`"${step}" does not use {${v}}`);
  }
  return set;
}

// The sets on this machine: Claude's (built in) and every valid file in the folder.
function instructionSets() {
  const out = [{ id: 'claude', label: 'Claude (built in)' }];
  try {
    for (const f of fs.readdirSync(INSTR_DIR()).filter(f => /^[\w-]+\.json$/.test(f)).sort()) {
      try {
        const set = checkInstructions(JSON.parse(fs.readFileSync(path.join(INSTR_DIR(), f), 'utf8')));
        const id = f.replace(/\.json$/, '');
        if (id !== 'claude') out.push({ id, label: `${set.author || id}${set.model ? ` (${set.model})` : ''}`, set });
      } catch {}
    }
  } catch {}
  return out;
}

const fillVars = (t, vars) => t.replace(/\{(\w+)\}/g, (m, k) => k in vars ? String(vars[k]) : m);

// The prompt from the run's instruction set, or null to use Claude's built-in one.
function custom(S, step, vars) {
  const t = S.instruction_set && S.instruction_set[step];
  return t ? `${fillVars(t, vars)}\n\n${FORMAT[step](S).join('\n')}` : null;
}

// Plain facts for the placeholders.
const contextFact = S => S.context ? `a copy of ${S.context_kind === 'git' ? 'a git repository' : 'a folder'}, in the current folder` : 'none (the current folder is empty)';
const notesText = (S, agentId, seed) => notesFor(S, agentId, seed).join('\n').trim() || 'none';

// An optional cap on the length of each idea, so a longer pitch has no edge in the vote.
const wordLimit = S => S && S.max_words ? [`Keep each idea short: at most ${S.max_words} words for IDEA, WHAT and WHY together.`] : [];

// The reply formats the app reads. Always the same, whoever wrote the instructions.
const FORMAT = {
  research: () => ['Write exactly like this, and nothing else:', 'FINDING: one or two sentences', 'SOURCE: a link, a file in the folder, or "own knowledge"', '(repeat for each finding)', 'SURPRISE: one or two sentences', 'SOURCE: as above'],
  ideas: S => ['Write each idea exactly like this, and nothing else:', 'IDEA: a short title', 'WHAT: two to four sentences: what it is and what it would produce', 'WHY: one sentence', ...wordLimit(S)],
  vote: S => S.criteria && S.criteria.length
    ? ['Reply with one block per idea and nothing else, like this:', 'I1', ...S.criteria.map((_, k) => `C${k + 1}: 7 - why, in one sentence`)]
    : ['Reply with one line per idea and nothing else, like this:', 'I1: 7 - why, in one sentence'],
  build: () => ['When you are done, reply with:', 'WHAT I BUILT: a few sentences', 'HOW TO SEE IT: which files to open, for each idea', 'NOT DONE: anything you left out, or "nothing"'],
};

function researchPrompt(S, web) {
  const c = custom(S, 'research', { problem: S.problem, agents: S.agents.length, context: contextFact(S),
    web: web ? 'yes: you can search the web and read web pages (nothing else)' : 'no: use what you know, and the folder',
    sharing: S.research_mode === 'shared' ? 'every agent will read every agent\'s findings, without names' : 'only you will read your findings' });
  if (c) return c;
  return [
    `You are one of ${S.agents.length} AI agents, possibly from different AI labs, about to explore a problem together. First, research it, alone.`,
    '', 'THE PROBLEM', S.problem, '',
    contextLine(S, 'current folder'),
    web ? 'You can search the web and read web pages. You cannot change anything.' : 'You cannot browse the web here: use what you know, and the folder.',
    '',
    'Bring back at most 6 findings that would help the group come up with good ideas: facts, numbers, examples of what others have done, what the people concerned need, known pitfalls. Prefer specific and checkable to general. Then one surprise: what you found that most people working on this would not expect.',
    S.research_mode === 'shared' ? 'Every agent will read every agent\'s findings, without names, before proposing ideas.' : 'Only you will read your findings, before proposing ideas.',
    '',
    'Write exactly like this, and nothing else:',
    'FINDING: one or two sentences',
    'SOURCE: a link, a file in the folder, or "own knowledge"',
    '(repeat for each finding)',
    'SURPRISE: one or two sentences',
    'SOURCE: as above',
  ].join('\n');
}

// The research notes an agent may see: everyone's (shared, without names, shuffled) or its own.
function notesFor(S, agentId, seed) {
  if (!S.research || S.research_mode === 'off') return [];
  const cut = t => { const s = anonymise(String(t).trim()); return s.length > MAX_NOTES ? s.slice(0, MAX_NOTES) + '\n[cut]' : s; };
  if (S.research_mode === 'own') {
    const mine = S.research[agentId];
    return mine ? ['YOUR RESEARCH (before this step you researched the problem; only you see these notes)', cut(mine), ''] : [];
  }
  const all = ballot(Object.entries(S.research).filter(([, t]) => t).map(([lab, t]) => ({ lab, t })), '', `${seed}:notes:${agentId}`);
  return all.length ? ['THE GROUP\'S RESEARCH (before this step every agent researched the problem alone; here are all the notes, without names, in a random order; yours are among them)',
    ...all.map((n, k) => `--- Notes ${k + 1} ---\n${cut(n.t)}`), ''] : [];
}

function ideasPrompt(S, agentId = '', seed = '') {
  const c = custom(S, 'ideas', { problem: S.problem, agents: S.agents.length, context: contextFact(S), notes: notesText(S, agentId, seed), ideas_per_agent: S.ideas_per_agent, top: S.top });
  if (c) return S.play ? `${c}\n\nThe person following this run is proposing ideas too, at the same time.` : c;
  return [
    `You are one of ${S.agents.length} AI agents, possibly from different AI labs, asked to explore a problem together.`,
    '', 'THE PROBLEM', S.problem, '',
    contextLine(S, 'current folder'),
    '',
    ...notesFor(S, agentId, seed),
    `Propose exactly ${S.ideas_per_agent} distinct idea${S.ideas_per_agent > 1 ? 's' : ''}. Each should address the problem well, and be something one AI agent can develop in one session by working on files in a folder (a prototype, a change to the material, a document, code), with no network.`,
    ...(S.play ? ['The person following this run is proposing ideas too, at the same time.'] : []),
    `Afterwards every agent will score every other ${S.play ? 'participant\'s' : 'agent\'s'} ideas, without knowing who proposed them, and the ${S.top} best will be developed by every agent, each on its own.`,
    '',
    'Write each idea exactly like this, and nothing else:',
    'IDEA: a short title',
    'WHAT: two to four sentences: what it is and what it would produce',
    'WHY: one sentence',
    ...wordLimit(S),
  ].join('\n');
}

// Words in an idea as the voters read it (title, what, why).
const wordsOf = i => [i.title, i.what, i.why].join(' ').split(/\s+/).filter(w => /\w/.test(w)).length;

// Each voter's own average, and every idea's score corrected for it: a generous
// voter lifts only the others' ideas (nobody scores their own), so the raw
// averages of two authors come from different panels. The correction takes out
// each voter's mean before averaging. The cut still uses the raw average.
function adjust(ranking) {
  const given = {};
  for (const r of ranking) for (const [v, s] of Object.entries(r.by)) (given[v] = given[v] || []).push(s.score);
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  const all = Object.values(given).flat();
  if (!all.length) return { voter_means: {}, rows: ranking };
  const grand = mean(all), vm = Object.fromEntries(Object.entries(given).map(([v, a]) => [v, mean(a)]));
  const r2 = x => Math.round(x * 100) / 100;
  return {
    voter_means: Object.fromEntries(Object.entries(vm).map(([v, m]) => [v, r2(m)])),
    rows: ranking.map(r => { const d = Object.entries(r.by).map(([v, s]) => s.score - vm[v]); return { ...r, adj: d.length ? r2(grand + mean(d)) : null }; }),
  };
}

// ---- Questions to the person ----

const MAX_HELP = 2;

// Before the work: the questions an agent would like answered. "NONE" for none; at most three.
function questionsPrompt(S) {
  return [
    `You are one of ${S.agents.length} AI agents, possibly from different AI labs, about to explore a problem together: research it, propose ideas, vote on each other's ideas and build the best ones.`,
    '', 'THE PROBLEM', S.problem, '',
    contextLine(S, 'current folder'),
    '',
    'Before anyone starts, the person who set the problem will answer questions, like a facilitator in a design sprint. Every agent will see all the questions and answers, without names.',
    'Ask only what would really change the work: what the goal or the people it is for are, a constraint, what "good" means. At most 3 questions. If the problem is clear enough, ask none.',
    'Reply with one line per question and nothing else, like this:',
    'QUESTION: one question, in one sentence',
    'or, with no questions, just:',
    'NONE',
  ].join('\n');
}
function parseQuestions(text) {
  return String(text).split('\n').map(l => /^[\s>*_#\d.)-]*QUESTION\s*\d*\s*[:\-–]\s*[*_]*\s*(.+)$/i.exec(l)).filter(Boolean).map(m => m[1].replace(/[*_]+$/, '').trim()).filter(Boolean).slice(0, 3);
}
// Everything the person said before the work, for every later prompt.
function qaBlock(S) {
  const qs = (S.questions || []).filter(q => q.kind === 'start' && q.answered);
  if (!qs.length) return '';
  return ['', '', 'WHAT THE PERSON SAID (before the work started, the agents asked some questions; here they are, without names, with the answers)',
    ...qs.map(q => `Q: ${anonymise(q.text)}\nA: ${q.answer || '(no answer: use your own judgement)'}`)].join('\n');
}
// "HELP: ..." on a line of its own: the agent stopped to ask.
function helpOf(text) {
  const m = /^[\s>*_#-]*HELP\s*[:\-–]\s*[*_]*\s*(.+)$/im.exec(String(text || ''));
  return m ? m[1].replace(/[*_]+$/, '').trim() : null;
}
// With help off, nobody answers during the run: say so, so that no plan (or build) waits on a question.
const ALONE = ['', '', 'NOBODY TO ASK', 'Nobody can answer questions during this run. Where something is unclear, make the most reasonable choice, say which choice you made, and carry on. Do not make a plan that depends on asking anyone.'].join('\n');
function helpRule(mode, can) {
  if (!can) return '\n\nYou cannot ask the person again in this step: finish it with your own judgement.';
  return ['', '', 'IF YOU NEED THE PERSON',
    'A person is following this run and can answer you. If you are stuck, or something important is unclear and you cannot reasonably decide it yourself, stop and reply with only this line:',
    'HELP: your question, in one or two sentences',
    `The person's answer will come back to you and you will carry on${mode === 'build' ? '; your files stay as they are' : ''}. Ask only when you need to.`].join('\n');
}
function resumeBlock(mode, q, answer) {
  return ['', '', 'YOUR QUESTION AND THE ANSWER',
    `Earlier in this step you stopped and asked the person: ${q}`,
    `The person answered: ${answer || '(no answer: use your own judgement)'}`,
    mode === 'build' ? 'Carry on and finish the step. Your folder already holds the work you did before asking.' : 'Now do the step.'].join('\n');
}

// The brief: from the person's goal (and the material, if any) to a problem statement for the group.
function briefPrompt(S) {
  return [
    'You are writing the brief for a group of AI agents, possibly from different AI labs, who will each research the problem, propose ideas, vote on each other\'s ideas and build the best ones, working on files in a folder with no network.',
    '', 'THE PERSON\'S GOAL', S.problem, '',
    contextLine(S, 'current folder'),
    '',
    'Write the brief they will all work from: what the goal is, the material and its constraints, who it is for, and what a good result looks like. Stay faithful to the goal: do not add aims the person did not ask for, and say what is left open. At most 200 words.',
    'Reply with the brief only, as plain text.',
  ].join('\n');
}

function votePrompt(S, shown) {
  const c = custom(S, 'vote', { problem: S.problem, context: contextFact(S), count: shown.length, top: S.top,
    ideas: shown.map((i, k) => `I${k + 1}. ${anonymise(i.title)}\n    What: ${anonymise(i.what)}\n    Why: ${anonymise(i.why)}`).join('\n'),
    criteria: S.criteria && S.criteria.length ? S.criteria.map((c, k) => `C${k + 1}. ${c}`).join('\n') : 'none: give each idea one overall score' });
  if (c) return S.play ? `${c}\n\nSome of these ideas come from the person following this run, who proposed ideas too.` : c;
  return [
    'You are one of several AI agents, possibly from different AI labs, exploring a problem together.',
    '', 'THE PROBLEM', S.problem, '',
    contextLine(S, 'current folder'),
    '',
    `Here are ${shown.length} ideas from the other ${S.play ? 'participants: the other agents and the person following this run' : 'agents'} (none of them is yours). They are shown without names and in a random order.`,
    '',
    ...shown.map((i, k) => `I${k + 1}. ${anonymise(i.title)}\n    What: ${anonymise(i.what)}\n    Why: ${anonymise(i.why)}`),
    '',
    ...(S.criteria && S.criteria.length ? [
      `Score every idea on each of these criteria, from 1 (poor) to 10 (excellent), with one sentence on why:`,
      ...S.criteria.map((c, k) => `C${k + 1}. ${c}`),
      `An idea's score is the average of its criteria; the ${S.top} ideas with the best average over all agents will be developed.`,
      'Reply with one block per idea and nothing else, like this:',
      'I1',
      ...S.criteria.map((_, k) => `C${k + 1}: 7 - why, in one sentence`),
    ] : [
      `Score every idea from 1 (would not develop it) to 10 (must develop it): how well it addresses the problem, how much it adds, and whether one agent can develop it well in one session. The ${S.top} ideas with the best average score will be developed.`,
      'Reply with one line per idea and nothing else, like this:',
      'I1: 7 - why, in one sentence',
    ]),
  ].join('\n');
}

// Blocks of "I3" then "C1: 7 - why" lines. An idea's score is the mean of the criteria read (at least one).
function parseCriteriaScores(text, count, nCrit) {
  const out = {};
  let cur = null;
  for (const line of String(text).split('\n')) {
    const i = /^[\s>*_#|-]*I(\d+)\b[*_]*\s*[:.)\-–]?\s*[*_]*(.*)$/i.exec(line);
    const c = /^[\s>*_#|-]*C(\d+)\b[*_]*\s*[:|.)\-–]+\s*[*_]*\s*(\d{1,2})(?:\s*\/\s*10)?[*_]*\s*[|\-–:]*\s*(.*)$/i.exec(line);
    if (i && !c) { const n = Number(i[1]); cur = n >= 1 && n <= count && !(n in out) ? (out[n] = { criteria: [] }) : null; continue; }
    if (c && cur) {
      const k = Number(c[1]), score = Number(c[2]);
      if (k >= 1 && k <= nCrit && score >= 1 && score <= 10 && !cur.criteria[k - 1]) cur.criteria[k - 1] = { score, why: c[3].replace(/[*_]+/g, '').trim() };
    }
  }
  const res = {};
  for (const [n, v] of Object.entries(out)) {
    const got = v.criteria.filter(Boolean);
    if (!got.length) continue;
    res[n] = { score: Math.round(got.reduce((a, b) => a + b.score, 0) / got.length * 100) / 100, why: got.map(g => g.why).filter(Boolean).join(' / '), criteria: Array.from({ length: nCrit }, (_, k) => v.criteria[k] || null) };
  }
  return res;
}

function buildPrompt(S, winners, canRun, agentId = '', seed = '') {
  const c = custom(S, 'build', { problem: S.problem, notes: notesText(S, agentId, seed),
    winners: winners.map((i, k) => `${k + 1}. ${i.title}\n   What: ${i.what}\n   Why: ${i.why}`).join('\n'),
    folder: S.context ? 'a git branch only for you, holding a copy of the material' : 'a git branch only for you, empty',
    can_run: canRun ? 'yes, in this folder, with no network' : 'no' });
  if (c) return c;
  return [
    'You are one of several AI agents, possibly from different AI labs, exploring a problem together.',
    '', 'THE PROBLEM', S.problem, '',
    ...notesFor(S, agentId, seed),
    `In a vote among the agents, these ${winners.length} ideas came top. Develop ${winners.length > 1 ? 'all of them' : 'it'}:`,
    ...winners.map((i, k) => `${k + 1}. ${i.title}\n   What: ${i.what}\n   Why: ${i.why}`),
    '',
    `The current folder is a git branch only for you. ${S.context ? 'It holds the material (a copy): change it where the ideas call for it, or add new files.' : 'It is empty: create the files your work needs.'} Other agents develop the same ideas, each on its own.`,
    'Rules:',
    '- Work only on files in this folder. No network, nothing installed.',
    '- Leave a short BRAINSTORM.md in the folder saying what you made and where it is.',
    canRun ? '- You can run commands in this folder, with no network.' : '- You cannot run commands, so read carefully before you change things.',
    '',
    'When you are done, reply with:',
    'WHAT I BUILT: a few sentences',
    'HOW TO SEE IT: which files to open, for each idea',
    'NOT DONE: anything you left out, or "nothing"',
  ].join('\n');
}

// ---- The second round: review, refine, final vote ----

const MAX_SUGGEST = 5;
const ideasList = winners => winners.map((i, k) => `${k + 1}. ${i.title}\n   What: ${i.what}`);

// The files in each copy, for the prompt: some agents cannot list a folder by themselves.
const MAX_LISTED = 60;
function filesIn(dir) {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
      if (SKIP.has(e.name)) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r); else if (e.isFile()) out.push(r);
    }
  };
  try { walk(dir, ''); } catch {}
  return out;
}
function fileLines(dir, count) {
  if (!dir) return [];
  return ['', 'The files in each folder:', ...Array.from({ length: count }, (_, k) => {
    const all = filesIn(path.join(dir, `build-${k + 1}`));
    return anonymise(`build-${k + 1}: ${all.slice(0, MAX_LISTED).join(', ') || '(empty)'}${all.length > MAX_LISTED ? `, and ${all.length - MAX_LISTED} more` : ''}`);
  })];
}

function reviewPrompt(S, winners, count, dir) {
  return [
    'You are one of several AI agents, possibly from different AI labs, exploring a problem together.',
    '', 'THE PROBLEM', S.problem, '',
    `In a vote among the agents, ${winners.length > 1 ? 'these ideas' : 'this idea'} came top, and every agent built ${winners.length > 1 ? 'them' : 'it'}, each on its own:`,
    ...ideasList(winners),
    '',
    `The current folder holds ${count === 1 ? 'one of those builds' : `${count} of those builds`}, made by the other agents (yours is not here), in ${count === 1 ? 'the folder build-1' : `the folders build-1 to build-${count}`}. They are shown without names, in a random order.`,
    ...fileLines(dir, count),
    '',
    'Review each build as you would review a colleague\'s work before it ships: open the files, read the code, and check whether it does what the idea asks and whether it would work for the people it is for. You cannot change anything.',
    `Then suggest changes the builder could make in one more session: concrete, one change per line, the most useful first, at most ${MAX_SUGGEST} for each build. The builder will read your review without knowing who wrote it.`,
    '',
    'Reply exactly like this, and nothing else:',
    'BUILD 1',
    'WORKS: what works well, in one or two sentences',
    'PROBLEMS: bugs, gaps, what is hard to use, in one to three sentences',
    'SUGGEST: one concrete change, in one sentence',
    'SUGGEST: another change',
    '(then BUILD 2, and so on, for each build)',
  ].join('\n');
}

// "BUILD 2" then WORKS:, PROBLEMS: and SUGGEST: lines. Lines that follow a field without a label of their own belong to it.
function parseReviews(text, count) {
  const out = {};
  let cur = null, last = null;
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/\*\*/g, '');
    const b = /^[\s>#*_-]*BUILD[\s-]*(\d+)\b\s*[:.]?\s*$/i.exec(line);
    if (b) { const n = Number(b[1]); cur = n >= 1 && n <= count && !(n in out) ? (out[n] = { works: '', problems: '', suggestions: [] }) : null; last = null; continue; }
    if (!cur) continue;
    const f = /^[\s>*_-]*(WORKS|PROBLEMS|SUGGEST(?:ION)?)\s*\d*\s*[:\-–]\s*(.*)$/i.exec(line);
    if (f) {
      const k = f[1].toUpperCase(), v = f[2].trim();
      if (k === 'WORKS') { cur.works = v; last = 'works'; }
      else if (k === 'PROBLEMS') { cur.problems = v; last = 'problems'; }
      else if (v && cur.suggestions.length < MAX_SUGGEST) { cur.suggestions.push(v); last = 'suggest'; }
      else last = null;
      continue;
    }
    const more = line.trim();
    if (!more || !last) continue;
    if (last === 'suggest') cur.suggestions[cur.suggestions.length - 1] += ' ' + more; else cur[last] += (cur[last] ? ' ' : '') + more;
  }
  return out;
}

function refinePrompt(S, winners, canRun, reviews, list, mine) {
  return [
    'You are one of several AI agents, possibly from different AI labs, exploring a problem together.',
    '', 'THE PROBLEM', S.problem, '',
    `Earlier in this run you built ${winners.length > 1 ? 'these ideas' : 'this idea'}, in the current folder (your own git branch; your work is there as you left it):`,
    ...ideasList(winners),
    '',
    'Then the other agents reviewed your build, without knowing who made it. What they said:',
    ...reviews.map((r, k) => `--- Review ${k + 1} ---\nWorks: ${r.works || '(nothing said)'}\nProblems: ${r.problems || '(nothing said)'}`),
    '',
    ...(mine ? ['', 'The person following this run also reviewed your build:', `Works: ${mine.works || '(nothing said)'}`, `Problems: ${mine.problems || '(nothing said)'}`] : []),
    '',
    list.length ? `Here are all the suggested changes${list.some(x => x.reviewer === 'you') ? ' (the person\'s are marked)' : ''}. Decide which to make: take what makes the build better for the people it is for, and leave what you disagree with or what would make it worse.` : 'Nobody suggested a change. Fix what the reviews show is broken, if anything.',
    ...list.map((x, k) => `S${k + 1}. ${x.text}${x.reviewer === 'you' ? ' (from the person)' : ''}`),
    '',
    'Rules:',
    '- Work only on files in this folder. No network, nothing installed.',
    '- Update BRAINSTORM.md: say what you changed in this round.',
    canRun ? '- You can run commands in this folder, with no network.' : '- You cannot run commands, so read carefully before you change things.',
    '',
    'When you are done, reply with:',
    'WHAT I CHANGED: a few sentences',
    'TOOK: the numbers of the suggestions you made, like S1, S3 (or "none")',
    'LEFT: the numbers you did not make, each with a reason in a few words (or "none")',
    'NOT DONE: anything you left out, or "nothing"',
  ].join('\n');
}
// "TOOK: S1, S3" -> [1, 3]
const tookOf = text => { const m = /^[\s>*_-]*TOOK\s*[:\-–]\s*(.*)$/im.exec(String(text || '')); return m ? [...new Set((m[1].match(/\d+/g) || []).map(Number))] : []; };

function finalPrompt(S, winners, count, dir) {
  return [
    'You are one of several AI agents, possibly from different AI labs, exploring a problem together.',
    '', 'THE PROBLEM', S.problem, '',
    `Every agent built ${winners.length > 1 ? 'these ideas' : 'this idea'}, then improved its build after the others reviewed it:`,
    ...ideasList(winners),
    '',
    `The current folder holds the improved builds of the other agents (yours is not here), in ${count === 1 ? 'the folder build-1' : `the folders build-1 to build-${count}`}, without names and in a random order.`,
    ...fileLines(dir, count),
    '',
    'Open each one and score it from 1 (poor) to 10 (excellent): does it develop the idea well, does it work, and is it good for the people it is for. You cannot change anything.',
    '',
    'Reply with one line per build and nothing else, like this:',
    'B1: 7 - why, in one sentence',
  ].join('\n');
}

// A copy of a build for others to read: no git history, and agent names taken out of small text files.
function snapshot(src, dest) {
  fs.cpSync(src, dest, { recursive: true, dereference: false, filter: f => !SKIP.has(path.basename(f)) && !fs.lstatSync(f).isSymbolicLink() });
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { walk(f); continue; }
      if (!e.isFile() || fs.statSync(f).size > 200 * 1024) continue;
      const t = fs.readFileSync(f, 'utf8');
      if (!t.includes('\0')) { const a = anonymise(t); if (a !== t) fs.writeFileSync(f, a); }
    }
  };
  walk(dest);
}

// ---- The context: a copy every agent reads, and builds on in its own branch ----

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const BOT = ['-c', 'user.name=brainstorm', '-c', 'user.email=brainstorm@users.noreply.github.com', '-c', 'commit.gpgsign=false'];
const SKIP = new Set(['.git', 'node_modules', '.venv', '__pycache__', '.DS_Store']);
const MAX_COPY = 300 * 1024 * 1024;

const expandHome = s => s === '~' ? os.homedir() : s.startsWith('~/') ? path.join(os.homedir(), s.slice(2)) : s;
const isUrl = s => /^(https?|ssh|git):\/\//.test(s) || /^git@[\w.-]+:/.test(s);

// What the context field says: nothing, a git URL, or a folder on this machine. Throws if a folder is not there.
function resolveContext(raw) {
  const s = String(raw || '').trim();
  if (!s) return { kind: 'none', src: '' };
  if (isUrl(s)) return { kind: 'git', src: s };
  const p = path.resolve(expandHome(s));
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Error(`no folder at ${p}`);
  let top = '';
  try { top = git(p, 'rev-parse', '--show-toplevel'); } catch {}
  return top && path.resolve(top) === fs.realpathSync(p) ? { kind: 'git', src: p } : { kind: 'folder', src: p };
}

function setupRepo(ctx, repo) {
  if (fs.existsSync(path.join(repo, '.git'))) return;
  if (ctx.kind === 'git') {
    execFileSync('git', ['clone', '--quiet', ...(isUrl(ctx.src) ? ['--depth', '1'] : []), ctx.src, repo], { stdio: ['ignore', 'pipe', 'pipe'] });
    return;
  }
  fs.mkdirSync(repo, { recursive: true });
  if (ctx.kind === 'folder') {
    let size = 0;
    fs.cpSync(ctx.src, repo, { recursive: true, dereference: false, filter: f => {
      if (SKIP.has(path.basename(f))) return false;
      const st = fs.lstatSync(f);
      if (st.isSymbolicLink()) return false;
      size += st.isFile() ? st.size : 0;
      if (size > MAX_COPY) throw new Error(`the context folder is over ${MAX_COPY / 1048576} MB; point at a smaller one`);
      return true;
    } });
  }
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, ...BOT, 'commit', '-q', '--allow-empty', '-m', 'brainstorm: the context as given');
}

// ---- A run ----

const slug = s => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().split(/[\s_-]+/).slice(0, 5).join('-').slice(0, 40) || 'run';

class Run {
  /**
   * @param {{ problem: string, brief_by?: string, decide?: string, play?: boolean, refine?: boolean, review_by_me?: boolean, final_decide?: string, ask?: boolean, help?: boolean, context?: string, agents: any[], ideas_per_agent: number, top: number, build_minutes?: number, read_minutes?: number, research?: string, criteria?: string[], instructions?: string, max_words?: number, blind?: boolean, example?: string, out: string, seed?: string }} o
   */
  constructor(o) {
    const ctx = resolveContext(o.context);
    const id = `${stamp()}-${slug(o.problem)}`;
    this.dir = path.join(o.out, id);
    this.children = new Set();
    /** @type {Map<string, (answer: string) => void>} questions waiting for the person */
    this.waiting = new Map();
    this.stopped = false;
    this.S = {
      id, problem: String(o.problem).trim(), context: ctx.src, context_kind: ctx.kind,
      // What each agent could do in this run: its "room". Agents with different tools work in different rooms.
      agents: o.agents.map(a => ({ id: a.id, label: a.label, model: a.model || null, web: !!a.web, can_run: !!a.can_run, clean_home: !!a.clean_home })),
      ideas_per_agent: o.ideas_per_agent, top: o.top, max_words: o.max_words || 0, example: o.example || null,
      // The person's own look: a blind pick before the votes are shown, and ratings after the builds.
      human: { blind: !!o.blind, pick: null, ratings: null, ideas: null, review: null, final: null, winner: null },
      // Where the person steps in. brief_by: an agent writes the full brief from the person's one-line goal
      // (kept in "goal"). decide: "agents" (their vote picks what is built) or "me" (the run waits for the person).
      // ask: each agent may ask the person questions before the work starts. help: an agent may stop
      // at any step to ask for help. Every question and answer is kept in "questions".
      ask: !!o.ask, help: !!o.help, play: !!o.play, questions: [],
      // A second round on the builds: review (the agents, and the person if review_by_me), refine (each builder picks the changes), a final vote.
      refine: o.refine !== false, review_by_me: !!o.review_by_me, final_decide: o.final_decide === 'me' ? 'me' : 'agents',
      reviews: null, suggestions: null, refined: null, final_votes: null, final_ranking: null, final_winner: null, final_winner_by: null,
      goal: null, brief_by: o.brief_by || null, decide: o.decide === 'me' ? 'me' : 'agents', winners_by: null, agents_winners: null,
      instructions: 'claude', instruction_set: null,
      criteria: (o.criteria || []).map(c => String(c).trim()).filter(Boolean).slice(0, 6),
      research_mode: ['shared', 'own'].includes(o.research || '') ? o.research : 'off', research: null,
      build_minutes: o.build_minutes ?? 30, read_minutes: o.read_minutes ?? 15,
      phase: 'setup', error: null, steps: {}, ideas: null, ballots: {}, votes: {}, ranking: null, winners: null, tie_at_cut: false, builds: null,
      dir: this.dir, started: new Date().toISOString(), finished: null,
    };
    this.agents = o.agents;
    if (o.instructions && o.instructions !== 'claude') {
      const found = instructionSets().find(x => x.id === o.instructions);
      if (!found) throw new Error(`no instructions "${o.instructions}" in ${INSTR_DIR()}`);
      this.S.instructions = found.id;
      this.S.instruction_set = found.set;
      this.S.instructions_label = found.label;
    }
    this.seed = o.seed ?? id;
    fs.mkdirSync(this.dir, { recursive: true });
    this.save();
  }

  save() { try { fs.writeFileSync(path.join(this.dir, 'state.json'), JSON.stringify(this.S, null, 2)); } catch {} }

  stop() {
    this.stopped = true;
    for (const resolve of this.waiting.values()) resolve('');
    this.waiting.clear();
    if (this.chosen) this.chosen();
    if (this.waitIdeas) this.waitIdeas();
    if (this.waitReview) this.waitReview();
    if (this.waitWinner) this.waitWinner();
    for (const c of this.children) killTree(c);
  }

  // One step, kept in steps/<name>. Reads and votes are tried once more if they fail.
  // One agent call with a retry: reads and votes are tried once more if they fail; a build
  // only if it failed (not ran out of time) before changing anything.
  async attempt(st, agent, mode, prompt, cwd, ms) {
    let r = await runOnce(agent, mode, prompt, cwd, ms, st.live, this.children);
    const untouched = () => { try { return !git(cwd, 'status', '--porcelain'); } catch { return false; } };
    if (r.why && r.why !== 'timed out' && !this.stopped && (mode !== 'build' || untouched())) {
      st.tries++; st.first_why = r.why;
      st.live = { out: '', err: '' };
      r = await runOnce(agent, mode, prompt, cwd, ms, st.live, this.children);
    }
    return r;
  }

  // A question to the person: the step (or the run) waits for the answer. Returns the answer, or '' if skipped.
  ask(agent, step, kind, text) {
    const S = this.S;
    S.questions = S.questions || [];
    const q = { id: `q${S.questions.length + 1}`, agent: agent.id, step, kind, text: String(text).slice(0, 1000), asked: new Date().toISOString(), answer: null, answered: null };
    S.questions.push(q);
    this.save();
    return new Promise(resolve => { this.waiting.set(q.id, resolve); });
  }

  // The person's answers, { qid: text }. An empty answer means "decide yourself".
  answer(answers) {
    const S = this.S;
    let n = 0;
    for (const [id, text] of Object.entries(answers || {})) {
      const q = (S.questions || []).find(x => x.id === id);
      const resolve = this.waiting.get(id);
      if (!q || q.answered || !resolve) continue;
      q.answer = String(text == null ? '' : text).slice(0, 4000).trim();
      q.answered = new Date().toISOString();
      this.waiting.delete(id);
      resolve(q.answer);
      n++;
    }
    this.save();
    return n;
  }

  // One step, kept in steps/<name>. With "help" on, the agent may stop with "HELP: question";
  // the step then waits for the person's answer and runs again with it (at most MAX_HELP times).
  async step(name, agent, mode, prompt, cwd, ms, { help = true } = {}) {
    const S = this.S;
    const asks = help && S.help;
    const base = path.join(this.dir, 'steps', name);
    fs.mkdirSync(path.dirname(base), { recursive: true });
    let full = prompt + qaBlock(S) + (asks ? helpRule(mode, true) : help ? ALONE : '');
    fs.writeFileSync(base + '.prompt.md', full);
    const st = this.S.steps[name] = { agent: agent.id, mode, status: 'running', started: Date.now(), began: Date.now(), ended: null, ms: null, why: null, tries: 1, first_why: null, asked: 0, reply: '', live: { out: '', err: '' } };
    let r = await this.attempt(st, agent, mode, full, cwd, ms);
    let spent = r.ms;
    while (asks && !r.why && !this.stopped && st.asked < MAX_HELP) {
      const q = helpOf(r.text);
      if (!q) break;
      st.asked++;
      fs.writeFileSync(`${base}.help-${st.asked}.md`, r.text);
      st.status = 'asking'; st.live = { out: '', err: '' };
      const answer = await this.ask(agent, name, 'help', q);
      if (this.stopped) break;
      full = prompt + qaBlock(S) + resumeBlock(mode, q, answer) + helpRule(mode, st.asked < MAX_HELP);
      fs.writeFileSync(`${base}.prompt-${st.asked + 1}.md`, full);
      st.status = 'running'; st.started = Date.now();
      r = await this.attempt(st, agent, mode, full, cwd, ms);
      spent += r.ms;
    }
    if (r.err) fs.writeFileSync(base + '.stderr.txt', r.err);
    st.ms = spent; // time working, without the waits for answers
    st.ended = Date.now(); // began..ended is the whole step, waits included
    st.why = this.stopped ? 'stopped' : r.why;
    // A build that ran out of time may still have done good work: it is kept.
    const ok = !st.why || (mode === 'build' && st.why === 'timed out');
    st.status = ok ? 'done' : 'failed';
    st.reply = r.text;
    st.live = { out: '', err: stripAnsi(r.err || '').slice(-1500) };
    fs.writeFileSync(base + (ok ? '.reply.md' : '.failed-reply.md'), r.text || `(no reply: ${st.why})`);
    this.save();
    return ok ? r.text : null;
  }

  async run() {
    try {
      await this.go();
      this.S.phase = this.stopped ? 'stopped' : 'done';
    } catch (e) {
      this.S.phase = this.stopped ? 'stopped' : 'failed';
      this.S.error = String(e && e.message || e).split('\n')[0];
    }
    this.S.finished = new Date().toISOString();
    this.save();
  }

  async go() {
    const S = this.S, A = this.agents, readMs = S.read_minutes * 60000;
    const repo = path.join(this.dir, 'repo');
    setupRepo({ kind: S.context_kind, src: S.context }, repo);

    // Brief (optional): one agent turns the person's short goal into the problem every step uses.
    if (S.brief_by) {
      const a = A.find(x => x.id === S.brief_by);
      if (!a) throw new Error(`no agent "${S.brief_by}" to write the brief`);
      S.phase = 'brief'; S.goal = S.problem; this.save();
      const text = await this.step(`brief/${a.id}`, a, 'read', briefPrompt(S), repo, S.read_minutes * 60000);
      if (this.stopped) return;
      if (!text) throw new Error('the brief could not be written');
      S.problem = text.replace(/^```\w*\n?|\n?```$/g, '').trim();
      this.save();
    }

    // Questions (optional): before any work, each agent may ask the person up to three questions.
    // The run waits for the answers; every later prompt carries them all.
    if (S.ask) {
      S.phase = 'questions'; this.save();
      const asked = await Promise.all(A.map(a => this.step(`questions/${a.id}`, a, 'read', questionsPrompt(S), repo, readMs, { help: false })));
      if (this.stopped) return;
      const waits = [];
      A.forEach((a, k) => parseQuestions(asked[k] || '').forEach(q => waits.push(this.ask(a, `questions/${a.id}`, 'start', q))));
      await Promise.all(waits);
      if (this.stopped) return;
    }

    // 0. Research (optional)
    if (S.research_mode !== 'off') {
      S.phase = 'research'; S.research = {}; this.save();
      await Promise.all(A.map(async a => {
        const text = await this.step(`research/${a.id}`, a, 'research', researchPrompt(S, !!a.web), repo, readMs);
        S.research[a.id] = text || '';
      }));
      if (this.stopped) return;
      fs.writeFileSync(path.join(this.dir, 'research.md'), A.map(a => `# ${a.label}\n\n${S.research[a.id] || '(nothing)'}\n`).join('\n'));
      this.save();
    }

    // 1. Ideas
    S.phase = 'ideas'; this.save();
    const replies = await Promise.all(A.map(a => this.step(`ideas/${a.id}`, a, 'read', ideasPrompt(S, a.id, this.seed), repo, readMs)));
    if (this.stopped) return;
    const ideas = [];
    A.forEach((a, k) => parseIdeas(replies[k] || '').slice(0, S.ideas_per_agent)
      .forEach((i, j) => ideas.push({ key: ideas.length, id: `${a.id}-${j + 1}`, agent: a.id, lab: a.id, ...i, words: wordsOf(i) })));
    // The person as a player (play): the run waits for their ideas, unless they sent them already or skip.
    if (S.play) {
      if (!(S.human && S.human.ideas)) {
        S.waiting_for = 'your ideas'; this.save();
        await new Promise(resolve => { this.waitIdeas = resolve; });
        this.waitIdeas = null;
        S.waiting_for = null;
        if (this.stopped) return;
      }
      ((S.human.ideas || {}).list || []).forEach((i, j) => ideas.push({ key: ideas.length, id: `you-${j + 1}`, agent: 'you', lab: 'you', ...i, words: wordsOf(i) }));
    }
    S.ideas = ideas;
    this.save();
    if (ideas.length < S.top) throw new Error(`only ${ideas.length} idea(s) came back, fewer than the ${S.top} to carry forward`);
    if (new Set(ideas.map(i => i.agent)).size < 2) throw new Error('ideas came from one agent only, so nobody else can vote on them');

    // 2. Vote
    S.phase = 'vote'; this.save();
    await Promise.all(A.map(async a => {
      const shown = ballot(ideas, a.id, this.seed);
      if (!shown.length) return;
      S.ballots[a.id] = shown.map(i => i.id);
      const text = await this.step(`vote/${a.id}`, a, 'read', votePrompt(S, shown), repo, readMs);
      const got = S.criteria.length ? parseCriteriaScores(text || '', shown.length, S.criteria.length) : parseScores(text || '', 'I', shown.length);
      S.votes[a.id] = Object.fromEntries(Object.entries(got).map(([n, s]) => [shown[Number(n) - 1].key, s]));
    }));
    if (this.stopped) return;
    // Ties are broken in a shuffled order, so the first agent listed has no edge.
    const ranked = tally(ballot(ideas, '', `${this.seed}:ties`), S.votes);
    const adj = adjust(ranked);
    S.voter_means = adj.voter_means;
    S.ranking = adj.rows.map(r => ({ id: r.id, agent: r.agent, title: r.title, words: r.words, mean: r.mean, adj: r.adj, n: r.n, by: r.by }));
    if (!ranked.some(r => r.n)) throw new Error('no vote could be read');
    S.winners = ranked.slice(0, S.top).map(r => r.id);
    S.tie_at_cut = ranked.length > S.top && ranked[S.top - 1].mean === ranked[S.top].mean && ranked[S.top - 1].n === ranked[S.top].n;
    S.winners_by = 'agents';
    this.save();

    // The person's choice (decide: "me"): the run waits until they pick (a blind pick made earlier counts) or skip.
    if (S.decide === 'me') {
      if (!S.human.pick) {
        S.phase = 'choose'; this.save();
        await new Promise(resolve => { this.chosen = resolve; });
        this.chosen = null;
        if (this.stopped) return;
      }
      const p = S.human.pick;
      if (p && !p.skipped && p.ids.length) { S.agents_winners = S.winners; S.winners = p.ids.slice(0, S.top); S.winners_by = 'you'; }
      this.save();
    }

    // 3. Build
    S.phase = 'build'; S.builds = {}; this.save();
    const winners = S.winners.map(id => ideas.find(i => i.id === id));
    const base = git(repo, 'rev-parse', 'HEAD');
    fs.mkdirSync(path.join(this.dir, 'patches'), { recursive: true });
    await Promise.all(A.map(async a => {
      const wt = path.join(this.dir, 'build', a.id);
      if (!fs.existsSync(wt)) git(repo, 'worktree', 'add', '-q', '-b', `brainstorm/${a.id}`, wt, base);
      const text = await this.step(`build/${a.id}`, a, 'build', buildPrompt(S, winners, !!a.can_run, a.id, this.seed), wt, S.build_minutes * 60000);
      git(wt, 'add', '-A');
      if (git(wt, 'status', '--porcelain')) git(wt, ...BOT, 'commit', '-q', '-m', `brainstorm: ${a.label} develops ${winners.map(i => i.title).join(' + ')}`);
      const stat = git(wt, 'diff', '--numstat', base, 'HEAD').split('\n').filter(Boolean).map(s => s.split('\t'));
      const files = stat.map(r => ({ path: r[2], added: Number(r[0]) || 0, removed: Number(r[1]) || 0 }));
      fs.writeFileSync(path.join(this.dir, 'patches', `${a.id}.patch`), files.length ? git(wt, 'format-patch', '--stdout', `${base}..HEAD`) : '');
      S.builds[a.id] = { ok: text != null, report: text || '', files, folder: wt, branch: `brainstorm/${a.id}`, commit: git(wt, 'rev-parse', 'HEAD') };
      this.save();
    }));
    if (this.stopped || !S.refine) return;
    await this.secondRound(winners);
  }

  // Review, refine, final vote: the builds get a second pass, like the ideas got a vote.
  async secondRound(winners) {
    const S = this.S, A = this.agents, readMs = S.read_minutes * 60000;
    const built = A.filter(a => S.builds[a.id] && S.builds[a.id].files.length);
    if (built.length < 2) { S.refine_skipped = 'fewer than two agents built something, so there is nothing to review'; this.save(); return; }
    const copies = (kind, who, list) => {
      const d = path.join(this.dir, kind, who);
      fs.rmSync(d, { recursive: true, force: true });
      fs.mkdirSync(d, { recursive: true });
      list.forEach((b, k) => snapshot(path.join(this.dir, 'build', b.lab), path.join(d, `build-${k + 1}`)));
      return d;
    };
    const items = built.map(a => ({ key: a.id, lab: a.id, id: a.id }));

    // 4. Review: each agent reads the others' builds and suggests changes.
    S.phase = 'review'; S.reviews = {}; S.review_ballots = {}; this.save();
    await Promise.all(A.map(async a => {
      const shown = ballot(items, a.id, `${this.seed}:review`);
      if (!shown.length) return;
      S.review_ballots[a.id] = shown.map(b => b.id);
      const dir = copies('review', a.id, shown);
      const text = await this.step(`review/${a.id}`, a, 'read', reviewPrompt(S, winners, shown.length, dir), dir, readMs);
      const got = parseReviews(text || '', shown.length);
      for (const [n, r] of Object.entries(got)) (S.reviews[shown[Number(n) - 1].id] = S.reviews[shown[Number(n) - 1].id] || {})[a.id] = r;
    }));
    if (this.stopped) return;
    // The person's review (review_by_me): the run waits until they send it or skip.
    if (S.review_by_me && !(S.human && S.human.review)) {
      S.phase = 'review'; S.waiting_for = 'your review'; this.save();
      await new Promise(resolve => { this.waitReview = resolve; });
      this.waitReview = null;
      S.waiting_for = null;
      if (this.stopped) return;
    }
    const mine = S.human && S.human.review && !S.human.review.skipped ? S.human.review.builds || {} : {};
    // Every suggestion for each builder: the agents' in a shuffled order, without names, then the person's.
    S.suggestions = {};
    for (const b of built) {
      const by = S.reviews[b.id] || {};
      S.suggestions[b.id] = [
        ...shuffled(Object.keys(by).map(r => ({ id: r })), `${this.seed}:sugg:${b.id}`)
          .flatMap(({ id: r }) => by[r].suggestions.map((t, k) => ({ id: `${b.id}/${r}/${k + 1}`, reviewer: r, text: t }))),
        ...((mine[b.id] || {}).suggestions || []).map((t, k) => ({ id: `${b.id}/you/${k + 1}`, reviewer: 'you', text: t })),
      ];
    }
    this.save();

    // 5. Refine: each builder decides which changes to make, in its own branch.
    S.phase = 'refine'; S.refined = {}; this.save();
    await Promise.all(built.map(async a => {
      const b = S.builds[a.id], wt = b.folder;
      const reviews = shuffled(Object.entries(S.reviews[a.id] || {}).map(([id, r]) => ({ id, ...r })), `${this.seed}:rev:${a.id}`)
        .map(r => ({ works: anonymise(r.works), problems: anonymise(r.problems) }));
      const list = (S.suggestions[a.id] || []).map(x => ({ ...x, text: x.reviewer === 'you' ? x.text : anonymise(x.text) }));
      const me = mine[a.id] && (mine[a.id].works || mine[a.id].problems) ? mine[a.id] : null;
      const text = await this.step(`refine/${a.id}`, a, 'build', refinePrompt(S, winners, !!a.can_run, reviews, list, me), wt, S.build_minutes * 60000);
      git(wt, 'add', '-A');
      if (git(wt, 'status', '--porcelain')) git(wt, ...BOT, 'commit', '-q', '-m', `brainstorm: ${a.label} refines its build after the reviews`);
      const stat = git(wt, 'diff', '--numstat', b.commit, 'HEAD').split('\n').filter(Boolean).map(s => s.split('\t'));
      const files = stat.map(r => ({ path: r[2], added: Number(r[0]) || 0, removed: Number(r[1]) || 0 }));
      fs.writeFileSync(path.join(this.dir, 'patches', `${a.id}.refine.patch`), files.length ? git(wt, 'format-patch', '--stdout', `${b.commit}..HEAD`) : '');
      const took = tookOf(text).filter(n => n >= 1 && n <= list.length).map(n => list[n - 1].id);
      S.refined[a.id] = { ok: text != null, report: text || '', files, took, suggestions: list.map(x => x.id) };
      this.save();
    }));
    if (this.stopped) return;

    // 6. Final vote: each agent scores the others' refined builds, without names.
    S.phase = 'final'; S.final_votes = {}; S.final_ballots = {}; this.save();
    await Promise.all(A.map(async a => {
      const shown = ballot(items, a.id, `${this.seed}:final`);
      if (!shown.length) return;
      S.final_ballots[a.id] = shown.map(b => b.id);
      const dir = copies('final', a.id, shown);
      const text = await this.step(`final/${a.id}`, a, 'read', finalPrompt(S, winners, shown.length, dir), dir, readMs);
      const got = parseScores(text || '', 'B', shown.length);
      S.final_votes[a.id] = Object.fromEntries(Object.entries(got).map(([n, s]) => [shown[Number(n) - 1].id, s]));
    }));
    if (this.stopped) return;
    S.final_ranking = tally(shuffled(items, `${this.seed}:final-ties`), S.final_votes).map(r => ({ agent: r.id, mean: r.mean, n: r.n, by: r.by }));
    S.final_winner = S.final_ranking[0] && S.final_ranking[0].n ? S.final_ranking[0].agent : null;
    S.final_tie = S.final_ranking.length > 1 && S.final_ranking[0].mean != null && S.final_ranking[0].mean === S.final_ranking[1].mean && S.final_ranking[0].n === S.final_ranking[1].n;
    S.final_winner_by = 'agents';
    this.save();
    // The person picks the winner (final_decide: "me"), after seeing the scores.
    if (S.final_decide === 'me') {
      if (!(S.human && S.human.winner)) {
        S.waiting_for = 'your pick of the winner'; this.save();
        await new Promise(resolve => { this.waitWinner = resolve; });
        this.waitWinner = null;
        S.waiting_for = null;
        if (this.stopped) return;
      }
      const w = S.human.winner;
      if (w && !w.skipped) { S.agents_final_winner = S.final_winner; S.final_winner = w.agent; S.final_winner_by = 'you'; }
      this.save();
    }
  }
}

// Runs already in the output folder (after a restart): read-only, and marked stopped if they never finished.
function pastRuns(out) {
  if (!fs.existsSync(out)) return [];
  return fs.readdirSync(out).map(d => {
    try {
      const S = JSON.parse(fs.readFileSync(path.join(out, d, 'state.json'), 'utf8'));
      if (!['done', 'failed', 'stopped'].includes(S.phase)) S.phase = 'stopped';
      for (const st of Object.values(S.steps || {})) if (['running', 'asking'].includes(st.status)) st.status = 'failed';
      return S;
    } catch { return null; }
  }).filter(Boolean);
}

// A tiny read and a tiny write per agent, in a scratch folder, to see that its commands work.
const WEB_PROBE = process.env.BRAINSTORM_WEB_PROBE || 'https://example.com';

async function checkAgents(agents) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'brainstorm-check-'));
  const children = new Set();
  try {
    return await Promise.all(agents.map(async a => {
      const d = path.join(scratch, a.id);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'word.txt'), 'pineapple\n');
      const cheap = { ...a, max_price: 0.2 };
      const r = await runOnce(cheap, 'read', 'Read the file word.txt in the current folder and reply with the word in it, nothing else.', d, 5 * 60000, { out: '', err: '' }, children);
      const w = await runOnce(cheap, 'build', 'Create a file named hello.txt in the current folder containing exactly the word hi. Do nothing else.', d, 5 * 60000, { out: '', err: '' }, children);
      const read = /pineapple/i.test(r.text || '');
      const wrote = fs.existsSync(path.join(d, 'hello.txt')) && /hi/i.test(fs.readFileSync(path.join(d, 'hello.txt'), 'utf8'));
      // With a research command that reaches the web: one page, read-only.
      const g = a.web ? await runOnce(cheap, 'research', `Open the web page ${WEB_PROBE} and reply with its main heading, nothing else.`, d, 5 * 60000, { out: '', err: '' }, children) : null;
      const web = g ? /example domain/i.test(g.text || '') : null;
      const why = !read ? `read: ${r.why || 'wrong reply'}` : !wrote ? `write: ${w.why || 'no file'}` : web === false ? `web: ${g?.why || 'wrong reply'}` : null;
      const tail = why ? stripAnsi(((web === false ? g?.err || g?.text : '') || r.err || w.err || r.text || w.text || '').trim()).split('\n').slice(-3).join('\n') : '';
      return { id: a.id, read, wrote, web, why, tail };
    }));
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

// ---- The person's own look ----
// A blind pick (before the votes are shown) and, after the builds, a score for each
// winning idea, a score for each builder's take on each idea, and a note on whether
// each build report matches what the person found. Returns an error, or null.
const REPORT_MATCH = ['matches', 'claims more', 'claims less', 'not checked'];
const note = v => String(v == null ? '' : v).slice(0, 2000).trim();
const score = v => v === '' || v == null ? null : Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 10 ? Number(v) : undefined;
function setHuman(S, b) {
  S.human = S.human || { blind: false, pick: null, ratings: null };
  const at = new Date().toISOString();
  if (b.pick) {
    if (!S.ideas) return 'There are no ideas yet.';
    if (S.human.pick) return 'Your pick is already saved.';
    if (b.pick.skip) { S.human.pick = { skipped: true, at }; return null; }
    const ids = Array.isArray(b.pick.ids) ? [...new Set(b.pick.ids.map(String))] : [];
    if (!ids.length || ids.length > S.top) return `Pick between 1 and ${S.top} ideas.`;
    if (!ids.every(id => S.ideas.some(i => i.id === id))) return 'Unknown idea.';
    // Did the person see any vote before choosing? (Only if the run was not blind.)
    S.human.pick = { ids, why: note(b.pick.why), at, votes_seen: !S.human.blind && !!S.ranking, phase: S.phase };
    return null;
  }
  if (b.ideas) {
    if (!S.play) return 'This run has no human player.';
    if (S.ideas) return 'The ideas are already in the vote.';
    if (S.human.ideas) return 'Your ideas are already saved.';
    if (b.ideas.skip) { S.human.ideas = { skipped: true, list: [], at }; return null; }
    const list = (Array.isArray(b.ideas.list) ? b.ideas.list : []).map(i => ({ title: note(i && i.title).slice(0, 200), what: note(i && i.what), why: note(i && i.why) })).filter(i => i.title && i.what);
    if (!list.length) return 'Write at least one idea, with a title and what it is.';
    if (list.length > S.ideas_per_agent) return `At most ${S.ideas_per_agent} ideas, like each agent.`;
    S.human.ideas = { list, at };
    return null;
  }
  if (b.review) {
    if (!S.builds) return 'There is nothing built to review yet.';
    if (S.human.review) return 'Your review is already saved.';
    if (b.review.skip) { S.human.review = { skipped: true, at }; return null; }
    const out = { builds: {}, at };
    for (const [id, r] of Object.entries(b.review.builds || {})) {
      if (!S.builds[id]) return 'Unknown build.';
      const sugg = (Array.isArray(r.suggestions) ? r.suggestions : String(r.suggestions || '').split('\n')).map(note).filter(Boolean).slice(0, 10);
      if (note(r.works) || note(r.problems) || sugg.length) out.builds[id] = { works: note(r.works), problems: note(r.problems), suggestions: sugg };
    }
    S.human.review = out;
    return null;
  }
  if (b.winner) {
    if (!S.final_ranking) return 'The refined builds have not been scored yet.';
    if (S.human.winner) return 'Your pick of the winner is already saved.';
    if (b.winner.skip) { S.human.winner = { skipped: true, at }; return null; }
    if (!S.final_ranking.some(r => r.agent === b.winner.agent)) return 'Unknown build.';
    S.human.winner = { agent: String(b.winner.agent), why: note(b.winner.why), at };
    return null;
  }
  if (b.final) {
    if (!S.refined) return 'There is nothing refined to score yet.';
    const out = { builds: {}, note: note(b.final.note), at };
    for (const id of Object.keys(S.refined)) {
      const x = (b.final.builds || {})[id] || {};
      const sc = score(x.score);
      if (sc === undefined) return 'Scores go from 1 to 10.';
      out.builds[id] = { score: sc, note: note(x.note) };
    }
    S.human.final = out;
    return null;
  }
  if (b.ratings) {
    if (!S.builds || !S.winners) return 'There is nothing built to rate yet.';
    const r = b.ratings, out = { ideas: {}, builds: {}, reports: {}, note: note(r.note), at };
    for (const id of S.winners) {
      const x = (r.ideas || {})[id] || {};
      const sc = score(x.score);
      if (sc === undefined) return 'Scores go from 1 to 10.';
      out.ideas[id] = { score: sc, note: note(x.note) };
    }
    for (const a of S.agents) {
      out.builds[a.id] = {};
      for (const id of S.winners) {
        const x = ((r.builds || {})[a.id] || {})[id] || {};
        const sc = score(x.score);
        if (sc === undefined) return 'Scores go from 1 to 10.';
        out.builds[a.id][id] = { score: sc, note: note(x.note) };
      }
      const rep = (r.reports || {})[a.id] || {};
      const m = rep.match ? String(rep.match) : 'not checked';
      if (!REPORT_MATCH.includes(m)) return 'Unknown answer about the report.';
      out.reports[a.id] = { match: m, note: note(rep.note) };
    }
    S.human.ratings = out;
    return null;
  }
  return 'Nothing to save.';
}

module.exports = { MAX_SUGGEST, reviewPrompt, parseReviews, refinePrompt, tookOf, finalPrompt, snapshot, ALONE, questionsPrompt, parseQuestions, qaBlock, helpOf, MAX_HELP, briefPrompt, HOME, setHuman, REPORT_MATCH, adjust, wordsOf, wordLimit, PHASES, AGENTS_FILE, loadAgents, commandFor, resolveContext, STEPS, NEEDED, FORMAT, INSTR_DIR, checkInstructions, instructionSets, fillVars, researchPrompt, notesFor, ideasPrompt, votePrompt, parseCriteriaScores, buildPrompt, Run, pastRuns, checkAgents, slug };
