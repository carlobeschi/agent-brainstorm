// @ts-check
// Study mode: one brief, three ways of working on it, and a blind comparison of
// what comes out. Built for a research lab that wants to know whether a group of
// agents makes something better than one agent alone. This file only builds and
// runs the comparison; choosing cases, models and budgets, and judging the
// results, is the lab's job. The brainstorm page (server.js, engine.js) is not
// changed by it and never goes through it.
//
// The three conditions, on the same brief:
//
//   solo_simple   agent X gets the brief and makes a package. The agent catalogue
//                 gives each agent a read-only command that may use the web and a
//                 build command that may write files but has no web, so this is two
//                 sessions: an optional look-up (web, read-only), then the making.
//                 Nothing else is imposed.
//   solo_process  the same X goes alone through explicit steps: research, ideas,
//                 a scoring of its own ideas, one or more builds, reviews of each
//                 build in fresh sessions, refinement, and a final choice when there
//                 is more than one build. Several calls of one model are not
//                 independent reviewers: the records say so.
//   group         X, Y and Z go through the brainstorm app's own steps and prompts
//                 (research, ideas, anonymous vote, a build each, cross review,
//                 refinement, final vote). Same steps, not the same run.
//
// Every condition ends with a package: README.md (a short page that introduces it)
// plus the materials. Work notes (BRAINSTORM.md, WORKLOG.md) stay out of it, in all
// conditions alike.
//
// Commands (node app/study.js <command>):
//   freeze <spec.json> [--out dir]      the spec becomes a manifest (manifest.json + sha256), never changed again
//   run <study-dir> [--real]            runs every trial in the plan; again, it resumes. --real is needed for any
//                                       agent that is not a fake: real agents can cost money
//   export <study-dir> [--forms 2] [--seed n] [--redact]
//                                       blind A/B package (public/) and its key (private/)
//   verify <export-dir>                 checks the export: opaque names, nothing about conditions, hashes
//   vote <export-dir> --rater r1 --form f-.. --item i-.. --choice A|B|indifferent [--comment text]
//   votes <export-dir> <file.csv>       many votes at once: rater,form,item,choice,comment
//   results <export-dir>                unblinds the people's votes (agents' votes stay in the study's results)
//   example [--out dir]                 the fictional example, offline, with fake agents
//
// Folder: <out>/<study_id>/ manifest.json, manifest.sha256, calls.jsonl, calls/ (every prompt,
// reply and error), trials/<trial>/ (work/ the builds as git repos, review/ and final/ the copies
// readers saw, package/ the delivered package), results.json, exports/<id>/{public,private}.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const { NAMES, agentEnv, killTree, stripAnsi, refuseLoose, anonymise, parseIdeas, parseScores, tally, ballot, shuffled } = require('./common');
const E = require('./engine');

const SCHEMA = 'agent-brainstorm-study/1';
const KINDS = ['solo_simple', 'solo_process', 'group'];
const PHASES = ['lookup', 'make', 'research', 'ideas', 'vote', 'build', 'review', 'refine', 'final'];
const MAX_OUT = 1024 * 1024;
const NOTE_FILES = ['BRAINSTORM.md', 'WORKLOG.md'];
const OPTIONS = ['A', 'B', 'indifferent'];
const FIXED_TIME = new Date('2000-01-01T00:00:00Z');
const BOT = ['-c', 'user.name=study', '-c', 'user.email=study@users.noreply.github.com', '-c', 'commit.gpgsign=false'];

class StudyError extends Error {}
class Halt extends Error {}

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const now = () => new Date().toISOString();
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const privDir = d => { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); try { fs.chmodSync(d, 0o700); } catch {} return d; };
const writePriv = (f, text) => { fs.writeFileSync(f, text, { mode: 0o600 }); };
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const opaque = p => `${p}-${crypto.randomBytes(4).toString('hex')}`;

// Every file under a folder (no .git), with its hash. Links are listed, never followed.
function listFiles(dir) {
  const out = [];
  const walk = (d, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((x, y) => x.name.localeCompare(y.name))) {
      if (e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name, f = path.join(d, e.name);
      if (e.isSymbolicLink()) out.push({ path: r, symlink: true });
      else if (e.isDirectory()) walk(f, r);
      else if (e.isFile()) { const b = fs.readFileSync(f); out.push({ path: r, bytes: b.length, sha256: sha256(b) }); }
      else out.push({ path: r, special: true });
    }
  };
  walk(dir, '');
  return out;
}

// ---- The spec ----

const DEFAULTS = {
  repetitions: 1,
  minutes: { lookup: 10, make: 30, research: 10, ideas: 5, vote: 5, build: 20, review: 10, refine: 20, final: 5 },
  solo_simple: { lookup: true },
  solo_process: { research_sessions: 1, ideas: 9, idea_sessions: 1, top: 1, builds: 1, reviews_per_build: 2, refine: true, tie: 'seeded' },
  group: { research: true, ideas_per_agent: 3, top: 1, refine: true, tie: 'seeded' },
  criteria: [],
  max_words: 0,
  limits: { max_calls: 200, max_calls_per_trial: 60, max_trial_minutes: 240, max_usd: null, reserve_usd_per_call: 0, unknown_cost: 'stop', retries: 0, resume_interrupted: 'incomplete', build_timeout: 'fail', parallel: true },
  package: { intro: 'README.md', max_intro_words: 400, max_files: 200, max_file_bytes: 25 * 1024 * 1024, max_total_bytes: 100 * 1024 * 1024, on_violation: 'flag' },
};
const SECRETISH = /(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|xox[bp]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY)/;
const SECRET_NAME = /(?:^|[_-])(?:api[_-]?key|secret|password|token|bearer|authorization)$/i;

const merge = (base, over) => ({ ...base, ...(over || {}) });
const oneOf = (v, list, what) => { if (!list.includes(v)) throw new StudyError(`${what} must be one of ${list.join(', ')}`); return v; };
const posInt = (v, what, max = 1000) => { if (!Number.isInteger(v) || v < 1 || v > max) throw new StudyError(`${what} must be a whole number from 1 to ${max}`); return v; };
const nonNeg = (v, what) => { if (v != null && (typeof v !== 'number' || !(v >= 0))) throw new StudyError(`${what} must be a number, 0 or more`); return v; };

// The agents as the manifest keeps them: the catalogue entry, the spec's model and report patterns, no values of the environment.
function studyAgent(cat, over) {
  const a = { ...cat, ...(over && typeof over.model === 'string' ? { model: over.model } : {}) };
  for (const m of ['read', 'build', 'research']) if (a[m]) refuseLoose(a[m], `agent ${a.id} ${m}`);
  const report = (over && over.report) || a.report || {};
  for (const k of ['model', 'tokens']) if (report[k] != null) { try { new RegExp(report[k]); } catch { throw new StudyError(`agent ${a.id}: report.${k} is not a valid pattern`); } }
  const price = over && over.usd_per_mtok != null ? nonNeg(over.usd_per_mtok, `agent ${a.id} usd_per_mtok`) : null;
  return {
    id: a.id, label: a.label || a.id, fake: !!a.fake,
    model_requested: a.model || null,
    commands: { read: E.commandFor(a, 'read'), research: E.commandFor(a, 'research'), build: E.commandFor(a, 'build') },
    env_names: Array.isArray(a.env) ? a.env.filter(n => typeof n === 'string') : [],
    clean_home: !!a.clean_home,
    // What its commands are declared to allow. Declared, not verified: see access.verified.
    access: {
      research_web: !!(a.research && a.web),
      read_files: 'its working folder, as its read command allows',
      write_files: 'its own build folder, in build and refine steps, as its build command allows',
      run_commands: !!a.can_run,
      network_while_building: 'none declared',
    },
    report: { model: report.model || null, tokens: report.tokens || null },
    usd_per_mtok: price,
  };
}

/** @param {any} spec @param {{ catalogue: any[], out: string, derivedFrom?: any }} o */
function freezeSpec(spec, { catalogue, out, derivedFrom = null }) {
  if (!spec || typeof spec !== 'object') throw new StudyError('the spec must be a JSON object');
  const text = JSON.stringify(spec);
  if (SECRETISH.test(text)) throw new StudyError('the spec seems to hold a key or a secret; keys go in the environment, never in the spec');
  const walk = (o, where) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (SECRET_NAME.test(k) && typeof v === 'string' && v) throw new StudyError(`${where}.${k} looks like a secret; leave it out`); walk(v, `${where}.${k}`); } };
  walk(spec, 'spec');
  const id = String(spec.study_id || '');
  if (!/^[a-z0-9][a-z0-9-]{2,47}$/.test(id)) throw new StudyError('study_id: 3 to 48 lowercase letters, digits or -');
  const cases = Array.isArray(spec.cases) ? spec.cases : spec.brief ? [{ id: 'case-1', brief: spec.brief }] : [];
  if (!cases.length) throw new StudyError('give a "brief", or "cases": [{ "id", "brief" }]');
  const seenCase = new Set();
  const frozenCases = cases.map((c, k) => {
    const cid = String(c.id || `case-${k + 1}`);
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(cid) || seenCase.has(cid)) throw new StudyError(`case id "${cid}": lowercase letters, digits, -, and unique`);
    seenCase.add(cid);
    const brief = String(c.brief || '').trim();
    if (brief.length < 10) throw new StudyError(`case ${cid}: the brief is missing or too short`);
    return { id: cid, brief, brief_sha256: sha256(brief) };
  });
  const conditions = spec.conditions || KINDS;
  if (!Array.isArray(conditions) || !conditions.length) throw new StudyError('conditions: a list');
  for (const c of conditions) oneOf(c, KINDS, 'each condition');
  if (new Set(conditions).size !== conditions.length) throw new StudyError('a condition is listed twice');
  const x = String(spec.x || '');
  const group = Array.isArray(spec.group) ? spec.group.map(String) : [];
  if (conditions.includes('group')) {
    if (group.length < 2) throw new StudyError('group: at least two agents');
    if (!group.includes(x)) throw new StudyError('group: X must be one of the group, or the comparison is not about X');
    if (new Set(group).size !== group.length) throw new StudyError('group: an agent is listed twice (copies of one agent are not supported)');
  }
  const used = [...new Set([x, ...(conditions.includes('group') ? group : [])])];
  const agents = {};
  for (const aid of used) {
    const cat = catalogue.find(a => a.id === aid);
    if (!cat) throw new StudyError(`no agent "${aid}" in the catalogue`);
    agents[aid] = studyAgent(cat, (spec.agents || {})[aid]);
  }
  const minutes = merge(DEFAULTS.minutes, spec.minutes);
  for (const [k, v] of Object.entries(minutes)) if (!(typeof v === 'number' && v > 0 && v <= 600)) throw new StudyError(`minutes.${k}: more than 0, at most 600`);
  const simple = merge(DEFAULTS.solo_simple, spec.solo_simple);
  const proc = merge(DEFAULTS.solo_process, spec.solo_process);
  for (const k of ['ideas', 'idea_sessions', 'top', 'builds', 'reviews_per_build']) posInt(proc[k], `solo_process.${k}`, 50);
  if (!(Number.isInteger(proc.research_sessions) && proc.research_sessions >= 0 && proc.research_sessions <= 10)) throw new StudyError('solo_process.research_sessions: 0 to 10');
  if (proc.top > proc.ideas) throw new StudyError('solo_process.top is more than its ideas');
  if (proc.idea_sessions > proc.ideas) throw new StudyError('solo_process.idea_sessions is more than its ideas');
  oneOf(proc.tie, ['seeded', 'incomplete'], 'solo_process.tie');
  const grp = merge(DEFAULTS.group, spec.group_params);
  posInt(grp.ideas_per_agent, 'group_params.ideas_per_agent', 20); posInt(grp.top, 'group_params.top', 20);
  oneOf(grp.tie, ['seeded', 'incomplete'], 'group_params.tie');
  const limits = merge(DEFAULTS.limits, spec.limits);
  posInt(limits.max_calls, 'limits.max_calls', 100000); posInt(limits.max_calls_per_trial, 'limits.max_calls_per_trial', 10000);
  nonNeg(limits.max_usd, 'limits.max_usd'); nonNeg(limits.reserve_usd_per_call, 'limits.reserve_usd_per_call'); nonNeg(limits.max_trial_minutes, 'limits.max_trial_minutes');
  oneOf(limits.unknown_cost, ['stop', 'continue'], 'limits.unknown_cost');
  oneOf(limits.resume_interrupted, ['incomplete', 'rerun'], 'limits.resume_interrupted');
  oneOf(limits.build_timeout, ['fail', 'keep'], 'limits.build_timeout');
  if (!(Number.isInteger(limits.retries) && limits.retries >= 0 && limits.retries <= 3)) throw new StudyError('limits.retries: 0 to 3');
  const pkg = merge(DEFAULTS.package, spec.package);
  oneOf(pkg.on_violation, ['flag', 'exclude'], 'package.on_violation');
  if (pkg.intro !== 'README.md') throw new StudyError('package.intro: only README.md for now');
  const criteria = (spec.criteria || DEFAULTS.criteria).map(c => String(c).trim()).filter(Boolean).slice(0, 6);
  const repetitions = posInt(spec.repetitions ?? DEFAULTS.repetitions, 'repetitions', 100);
  const seed = spec.seed != null ? String(spec.seed) : crypto.randomBytes(6).toString('hex');
  const compare = (spec.compare || [['solo_simple', 'group'], ['solo_process', 'group']]).filter(p => p.every(c => conditions.includes(c)));
  for (const p of compare) if (!Array.isArray(p) || p.length !== 2 || p[0] === p[1]) throw new StudyError('compare: pairs of two different conditions');
  // The plan: every trial, in an order drawn from the seed so that no condition always runs first.
  const plan = shuffled(frozenCases.flatMap(c => Array.from({ length: repetitions }, (_, r) => conditions.map(k => ({ trial_id: `${c.id}-r${r + 1}-${k}`, case: c.id, rep: r + 1, condition: k })))).flat(), `${seed}:plan`);
  const roles = { x, group: conditions.includes('group') ? group : [] };
  const manifest = {
    schema: SCHEMA, study_id: id, created: now(), seed, derived_from: derivedFrom,
    code: codeVersion(),
    cases: frozenCases, repetitions, conditions, compare, roles, agents,
    params: { solo_simple: simple, solo_process: proc, group: grp, criteria, max_words: Number(spec.max_words) || 0 },
    minutes, limits, package: { ...pkg, excluded_from_package: NOTE_FILES, schema: 'README.md (a short page introducing the package, at most max_intro_words words) plus at least one other file: the materials' },
    access: accessReport(agents, roles, spec.access_probe),
    prompts: promptSamples({ conditions, roles, agents, params: { solo_simple: simple, solo_process: proc, group: grp, criteria, max_words: Number(spec.max_words) || 0 }, package: pkg }),
    real_calls: Object.values(agents).some(a => !a.fake),
    plan,
    rules: RULES,
    not_verifiable: [
      'For CLI agents, the model version actually served and any hidden system prompt cannot be checked from here. A model is recorded as reported only if the agent prints it and report.model reads it; otherwise "unverifiable".',
      'Tokens and costs are recorded only if the agent prints them and report.tokens reads them, with a price given in the spec; otherwise "unknown".',
      'Access is declared from the commands in the catalogue. It is verified only if a probe result is attached (access_probe).',
    ],
  };
  const dir = path.join(out, id);
  if (fs.existsSync(path.join(dir, 'manifest.json'))) throw new StudyError(`a study "${id}" already exists in ${out}: a frozen study is never changed; use a new study_id`);
  privDir(dir);
  const body = JSON.stringify(manifest, null, 2) + '\n';
  writePriv(path.join(dir, 'manifest.json'), body);
  writePriv(path.join(dir, 'manifest.sha256'), sha256(body) + '\n');
  return { dir, manifest, digest: sha256(body) };
}

// The rules fixed before anything runs. Copied into every manifest.
const RULES = [
  'No substitutions: the agents and models are the manifest\'s; a failed agent is never replaced by another.',
  'A required call that fails (error, timeout, empty, cut off, unreadable reply) makes the trial incomplete; it is never counted as done.',
  'Failed calls are retried only up to limits.retries times (0 by default), and only before a build has touched any file; every attempt is recorded.',
  'A tie is broken by a seeded shuffle only if the condition\'s "tie" rule is "seeded"; with "incomplete", a tie makes the trial incomplete. Ties are recorded either way.',
  'Budget: before each call the counts and known spending are checked against the limits. Calls running in parallel, and costs that are unknown, can take spending past max_usd: the cap is not absolute.',
  'With max_usd set and unknown_cost "stop", no call starts once any cost is unknown.',
  'Resume: a call that returned is never made again; its saved reply is reused if its prompt is the same. A call that was running when the study stopped is "interrupted": the trial is incomplete unless resume_interrupted is "rerun".',
  'A failed call is made again only when a person authorises it for that call and attempt (retry --apply, with who and why). The failed attempt stays in the log as it was; the new attempt is linked to it, and every attempt counts towards the limits.',
  'A change of agent, model, prompt, access or limits is never a retry: it is a derived study, with its own manifest and a record of where it comes from.',
  'A package that breaks the schema is flagged ("flag") or left out of the export ("exclude"), as package.on_violation says. It is never edited, except by an explicit --redact at export, which is recorded.',
  'Generated code and pages are never run by the study. The only page it makes is its own rendering of each README.md, as text, with no script.',
];

function codeVersion() {
  const files = ['study.js', 'engine.js', 'common.js'].map(f => ({ file: `app/${f}`, sha256: sha256(fs.readFileSync(path.join(__dirname, f))) }));
  let commit = null, dirty = null;
  try { commit = git(path.join(__dirname, '..'), 'rev-parse', 'HEAD'); dirty = !!git(path.join(__dirname, '..'), 'status', '--porcelain', '--', 'app'); } catch {}
  return { commit, app_changed_since_commit: dirty, files };
}

// What each agent may do, as declared, and where X and the others differ.
function accessReport(agents, roles, probe) {
  const keys = ['research_web', 'run_commands'];
  const diffs = [];
  const x = agents[roles.x];
  for (const id of roles.group) {
    if (id === roles.x) continue;
    for (const k of keys) if (agents[id].access[k] !== x.access[k]) diffs.push(`${k}: X (${x.id}) ${x.access[k]}, ${id} ${agents[id].access[k]}`);
    if (!!agents[id].model_requested !== !!x.model_requested) diffs.push(`model pinned: X ${!!x.model_requested}, ${id} ${!!agents[id].model_requested}`);
  }
  for (const a of Object.values(agents)) if (!a.model_requested) diffs.push(`${a.id}: no model pinned; the program's default is used and may change`);
  /** @type {any} */
  let verified = 'not verified: no probe result attached';
  if (probe && typeof probe === 'object') verified = { probe, note: 'as attached to the spec; check it was made with these same commands' };
  return { declared: Object.fromEntries(Object.values(agents).map(a => [a.id, a.access])), differences: diffs, equal_declared: !diffs.some(d => /^(research_web|run_commands)/.test(d)), verified,
    between_conditions: 'X uses the same commands in every condition. The group adds the other agents\' tools, listed above.' };
}

// ---- Prompts ----
// The group condition uses the brainstorm app's own prompts (engine.js). The solo prompts
// below follow them step by step, worded for one agent working alone. All conditions get
// the same delivery rules (DELIVERY) and the same "nobody to ask" rule (E.ALONE).

function delivery(P, noteFile) {
  return ['', 'WHAT TO DELIVER',
    'Whatever you make goes to the person as a package: this folder as you leave it. It must hold:',
    `- README.md: a short page that introduces the package: what it is, what is in it, how to use it (at most ${P.max_intro_words} words).`,
    '- the materials themselves: the files someone can use straight away.',
    `Keep everything inside this folder. ${noteFile} is for your own notes on the work; it is not part of the package.`].join('\n');
}
const canRunLine = canRun => canRun ? '- You can run commands in this folder, with no network.' : '- You cannot run commands, so read carefully before you change things.';

function lookupPrompt(brief) {
  return ['You are an AI agent. A person has asked you, alone, for the following. Right after this, in a second session, you will make it.',
    '', 'THE REQUEST', brief, '',
    'In this session you can search the web and read web pages, and you cannot change anything. Look up whatever you will need to make a good result. Write down what you found, with links, in whatever form will help you most. Your notes are passed to you in the next session; nothing else is.'].join('\n');
}
function makePrompt(brief, notes, canRun, P) {
  return ['You are an AI agent. A person has asked you, alone, for the following.',
    '', 'THE REQUEST', brief, '',
    ...(notes != null ? ['YOUR NOTES (from a look-up you made in an earlier session, with web access)', notes || '(none)', ''] : []),
    'Decide yourself what to make, and make it. The current folder is empty and only for you.',
    'Rules:', '- Work only on files in this folder. No network, nothing installed.', canRunLine(canRun),
    delivery(P, 'WORKLOG.md'), '',
    'When you are done, reply with:', 'WHAT I BUILT: a few sentences', 'HOW TO SEE IT: which files to open', 'NOT DONE: anything you left out, or "nothing"'].join('\n');
}

const SOLO_SELF = 'You are an AI agent working alone on a problem, in a series of separate sessions. You do not remember earlier sessions; whatever you need from them is given below.';

function soloResearchPrompt(brief, web) {
  return [SOLO_SELF, 'In this session: research the problem.', '', 'THE PROBLEM', brief, '',
    web ? 'You can search the web and read web pages. You cannot change anything.' : 'You cannot browse the web here: use what you know.', '',
    'Bring back at most 6 findings that would help come up with good ideas: facts, numbers, examples of what others have done, what the people concerned need, known pitfalls. Prefer specific and checkable to general. Then one surprise: what you found that most people working on this would not expect.',
    'Your notes will be given to you in the next sessions.', '', ...E.FORMAT.research()].join('\n');
}
const notesBlock = notes => notes.length ? ['YOUR RESEARCH (from earlier sessions)', ...notes.map((n, k) => `--- Notes ${k + 1} ---\n${n}`), ''] : [];
function soloIdeasPrompt(brief, notes, n, total, P) {
  return [SOLO_SELF, 'In this session: propose ideas.', '', 'THE PROBLEM', brief, '', ...notesBlock(notes),
    `Propose exactly ${n} distinct idea${n > 1 ? 's' : ''}. Each should address the problem well, and be something one AI agent can develop in one session by working on files in a folder (a prototype, a document, code), with no network.`,
    `Later, in a separate session, all ${total} ideas from this stage will be scored, and the ${P.top} best developed.`, '',
    ...E.FORMAT.ideas({ max_words: P.max_words })].join('\n');
}
function soloVotePrompt(brief, shown, P) {
  const criteria = P.criteria;
  return [SOLO_SELF, 'In this session: score ideas.', '', 'THE PROBLEM', brief, '',
    `Here are ${shown.length} ideas proposed in earlier sessions of this study, by the agent working alone on this problem (you, in other sessions). They are in a random order.`, '',
    ...shown.map((i, k) => `I${k + 1}. ${i.title}\n    What: ${i.what}\n    Why: ${i.why}`), '',
    ...(criteria.length ? [
      'Score every idea on each of these criteria, from 1 (poor) to 10 (excellent), with one sentence on why:',
      ...criteria.map((c, k) => `C${k + 1}. ${c}`),
      `An idea's score is the average of its criteria; the ${P.top} with the best average will be developed.`,
      ...E.FORMAT.vote({ criteria }),
    ] : [
      `Score every idea from 1 (would not develop it) to 10 (must develop it): how well it addresses the problem, how much it adds, and whether one agent can develop it well in one session. The ${P.top} best will be developed.`,
      ...E.FORMAT.vote({ criteria: [] }),
    ])].join('\n');
}
const winnerLines = winners => winners.map((i, k) => `${k + 1}. ${i.title}\n   What: ${i.what}\n   Why: ${i.why}`);
function soloBuildPrompt(brief, notes, winners, canRun, P, builds) {
  return [SOLO_SELF, 'In this session: build.', '', 'THE PROBLEM', brief, '', ...notesBlock(notes),
    `In an earlier session the ideas were scored, and ${winners.length > 1 ? 'these came' : 'this came'} top. Develop ${winners.length > 1 ? 'all of them' : 'it'}:`,
    ...winnerLines(winners), '',
    `The current folder is a git branch only for this build. It is empty: create the files your work needs.${builds > 1 ? ` There are ${builds} builds of the same idea${winners.length > 1 ? 's' : ''}, each made in its own session; you will not see the others now.` : ''}`,
    'Rules:', '- Work only on files in this folder. No network, nothing installed.', canRunLine(canRun),
    delivery(P, 'WORKLOG.md'), '', ...E.FORMAT.build()].join('\n');
}
function soloReviewPrompt(brief, winners, dir) {
  return [SOLO_SELF, 'In this session: review a build.', '', 'THE PROBLEM', brief, '',
    `${winners.length > 1 ? 'These ideas were' : 'This idea was'} built in an earlier session of this study:`, ...winners.map((i, k) => `${k + 1}. ${i.title}\n   What: ${i.what}`), '',
    'The current folder holds that build in the folder build-1. It was made by the agent working alone on this problem: the same model as you, in another session. You are not an independent reviewer, and nobody claims you are.',
    ...(dir ? ['', 'The files in it:', `build-1: ${listFiles(path.join(dir, 'build-1')).map(f => f.path).slice(0, 60).join(', ') || '(empty)'}`] : []), '',
    'Review it as you would review a colleague\'s work before it ships: open the files, read the code, and check whether it does what the idea asks and whether it would work for the people it is for. You cannot change anything.',
    `Then suggest changes the builder could make in one more session: concrete, one change per line, the most useful first, at most ${E.MAX_SUGGEST}.`, '',
    'Reply exactly like this, and nothing else:', 'BUILD 1', 'WORKS: what works well, in one or two sentences', 'PROBLEMS: bugs, gaps, what is hard to use, in one to three sentences', 'SUGGEST: one concrete change, in one sentence', 'SUGGEST: another change'].join('\n');
}
function soloRefinePrompt(brief, winners, canRun, reviews, list, P) {
  return [SOLO_SELF, 'In this session: improve your build after its reviews.', '', 'THE PROBLEM', brief, '',
    `In an earlier session you built ${winners.length > 1 ? 'these ideas' : 'this idea'}, in the current folder (your own git branch; the work is there as you left it):`, ...ideasLines(winners), '',
    `Then ${reviews.length === 1 ? 'a review was' : `${reviews.length} reviews were`} written in separate sessions, by the same model as you:`,
    ...reviews.map((r, k) => `--- Review ${k + 1} ---\nWorks: ${r.works || '(nothing said)'}\nProblems: ${r.problems || '(nothing said)'}`), '',
    list.length ? 'Here are all the suggested changes. Decide which to make: take what makes the build better for the people it is for, and leave what you disagree with or what would make it worse.' : 'Nobody suggested a change. Fix what the reviews show is broken, if anything.',
    ...list.map((x, k) => `S${k + 1}. ${x.text}`), '',
    'Rules:', '- Work only on files in this folder. No network, nothing installed.', '- Update WORKLOG.md: say what you changed in this round.', canRunLine(canRun),
    delivery(P, 'WORKLOG.md'), '',
    'When you are done, reply with:', 'WHAT I CHANGED: a few sentences', 'TOOK: the numbers of the suggestions you made, like S1, S3 (or "none")', 'LEFT: the numbers you did not make, each with a reason in a few words (or "none")', 'NOT DONE: anything you left out, or "nothing"'].join('\n');
}
const ideasLines = winners => winners.map((i, k) => `${k + 1}. ${i.title}\n   What: ${i.what}`);
function soloFinalPrompt(brief, winners, count, dir) {
  return [SOLO_SELF, 'In this session: choose the final build.', '', 'THE PROBLEM', brief, '',
    `${count} builds of ${winners.length > 1 ? 'these ideas' : 'this idea'} were made and improved in earlier sessions, by the agent working alone (the same model as you):`, ...ideasLines(winners), '',
    `The current folder holds them in build-1 to build-${count}, in a random order.`,
    ...(dir ? ['', 'The files in each folder:', ...Array.from({ length: count }, (_, k) => `build-${k + 1}: ${listFiles(path.join(dir, `build-${k + 1}`)).map(f => f.path).slice(0, 60).join(', ') || '(empty)'}`)] : []), '',
    'Open each one and score it from 1 (poor) to 10 (excellent): does it develop the idea well, does it work, and is it good for the people it is for. You cannot change anything. The best one goes to the person.', '',
    'Reply with one line per build and nothing else, like this:', 'B1: 7 - why, in one sentence'].join('\n');
}

// The group's prompts, from the app, with the delivery rules added to builds and refinements.
const groupState = (brief, ids, G, P, research) => ({ problem: brief, context: '', context_kind: 'none', agents: ids.map(id => ({ id })),
  research_mode: G.research ? 'shared' : 'off', research: research || null, ideas_per_agent: G.ideas_per_agent, top: G.top,
  criteria: P.criteria, max_words: P.max_words, play: false, instruction_set: null });

// One sample of every prompt, with placeholders where the run fills in what came before. Frozen in the manifest.
function promptSamples({ conditions, roles, agents, params, package: pkg }) {
  const brief = '<<THE BRIEF>>', P = { ...params, ...params.solo_process, max_intro_words: pkg.max_intro_words, criteria: params.criteria, max_words: params.max_words };
  const idea = { title: '<<IDEA TITLE>>', what: '<<WHAT>>', why: '<<WHY>>' };
  const x = agents[roles.x];
  const out = {};
  const add = (cond, phase, text) => { (out[cond] = out[cond] || {})[phase] = { text, sha256: sha256(text) }; };
  if (conditions.includes('solo_simple')) {
    if (params.solo_simple.lookup) add('solo_simple', 'lookup', lookupPrompt(brief) + E.ALONE);
    add('solo_simple', 'make', makePrompt(brief, params.solo_simple.lookup ? '<<NOTES>>' : null, x.access.run_commands, { ...P, max_intro_words: pkg.max_intro_words }) + E.ALONE);
  }
  if (conditions.includes('solo_process')) {
    add('solo_process', 'research', soloResearchPrompt(brief, x.access.research_web) + E.ALONE);
    add('solo_process', 'ideas', soloIdeasPrompt(brief, ['<<NOTES>>'], Math.ceil(P.ideas / P.idea_sessions), P.ideas, P) + E.ALONE);
    add('solo_process', 'vote', soloVotePrompt(brief, [idea], P) + E.ALONE);
    add('solo_process', 'build', soloBuildPrompt(brief, ['<<NOTES>>'], [idea], x.access.run_commands, P, P.builds) + E.ALONE);
    add('solo_process', 'review', soloReviewPrompt(brief, [idea], null) + E.ALONE);
    add('solo_process', 'refine', soloRefinePrompt(brief, [idea], x.access.run_commands, [{ works: '<<WORKS>>', problems: '<<PROBLEMS>>' }], [{ text: '<<SUGGESTION>>' }], P) + E.ALONE);
    if (P.builds > 1) add('solo_process', 'final', soloFinalPrompt(brief, [idea], P.builds, null) + E.ALONE);
  }
  if (conditions.includes('group')) {
    const G = params.group, S = groupState(brief, roles.group, G, params, { a: '<<NOTES>>' });
    const GP = { max_intro_words: pkg.max_intro_words };
    if (G.research) add('group', 'research', E.researchPrompt(S, true) + E.ALONE);
    add('group', 'ideas', E.ideasPrompt(S, 'a', 'sample') + E.ALONE);
    add('group', 'vote', E.votePrompt(S, [idea]) + E.ALONE);
    add('group', 'build', E.buildPrompt(S, [idea], true, 'a', 'sample') + delivery(GP, 'BRAINSTORM.md') + E.ALONE);
    add('group', 'review', E.reviewPrompt(S, [idea], 2, null) + E.ALONE);
    add('group', 'refine', E.refinePrompt(S, [idea], true, [{ works: '<<WORKS>>', problems: '<<PROBLEMS>>' }], [{ text: '<<SUGGESTION>>' }], null) + delivery(GP, 'BRAINSTORM.md') + E.ALONE);
    add('group', 'final', E.finalPrompt(S, [idea], 2, null) + E.ALONE);
  }
  return out;
}

// ---- Running ----

function loadStudy(dir) {
  const mf = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mf)) throw new StudyError(`no study in ${dir}`);
  const body = fs.readFileSync(mf, 'utf8');
  const want = fs.readFileSync(path.join(dir, 'manifest.sha256'), 'utf8').trim();
  if (sha256(body) !== want) throw new StudyError('manifest.json does not match manifest.sha256: it was changed after freezing');
  const m = JSON.parse(body);
  if (m.schema !== SCHEMA) throw new StudyError(`unknown study schema ${m.schema}`);
  return { manifest: m, digest: want };
}

// One agent process. Nothing is retried here.
function exec(agent, mode, prompt, cwd, ms, children) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const cmd = agent.commands[mode].slice();
    const viaArg = cmd.some(s => s.includes('{prompt}'));
    const [bin, ...args] = cmd.map(s => s.split('{prompt}').join(prompt));
    const r = { stdout: '', stderr: '', code: null, signal: null, timedOut: false, spawnError: null, truncated: false, ms: 0 };
    let child;
    try {
      const env = agentEnv(agent.env_names);
      if (agent.clean_home) { env.HOME = path.join(os.tmpdir(), `study-home-${agent.id}`); fs.mkdirSync(env.HOME, { recursive: true, mode: 0o700 }); }
      child = spawn(bin, args, { cwd, env, shell: false, detached: true, stdio: [viaArg ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
      if (!viaArg && child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(prompt); }
    } catch (e) { r.spawnError = e.message; return resolve(r); }
    children.add(child);
    const timer = setTimeout(() => { r.timedOut = true; killTree(child); }, ms);
    child.stdout.on('data', c => { if (r.stdout.length + c.length > MAX_OUT) { r.truncated = true; r.stdout += String(c).slice(0, Math.max(0, MAX_OUT - r.stdout.length)); } else r.stdout += c; });
    child.stderr.on('data', c => { r.stderr = (r.stderr + c).slice(-256000); });
    child.on('error', e => { r.spawnError = e.message; });
    child.on('close', (code, signal) => { clearTimeout(timer); children.delete(child); r.code = code; r.signal = signal; r.ms = Date.now() - t0; resolve(r); });
  });
}

// A copy of one recorded version of a build, as readers see it (no history, names taken out): the
// version, not the folder as it is now, so a resumed study shows readers exactly what they saw before.
function copyAt(folder, commit, dest) {
  const tmpd = fs.mkdtempSync(path.join(os.tmpdir(), 'study-copy-'));
  try {
    const tar = execFileSync('git', ['archive', '--format=tar', commit], { cwd: folder, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('tar', ['-x', '-C', tmpd], { input: tar, stdio: ['pipe', 'ignore', 'pipe'] });
    E.snapshot(tmpd, dest);
  } finally { fs.rmSync(tmpd, { recursive: true, force: true }); }
}
const commitOf = r => r.record.artifact && r.record.artifact.after_commit;

const matchFirst = (re, text) => { if (!re) return null; const m = new RegExp(re, 'm').exec(text); return m ? (m[1] ?? m[0]).trim() : null; };

class Study {
  /** @param {string} dir @param {{ real?: boolean }} [opts] */
  constructor(dir, opts = {}) {
    const { manifest, digest } = loadStudy(dir);
    this.dir = dir; this.M = manifest; this.digest = digest; this.opts = opts;
    this.children = new Set();
    this.callsFile = path.join(dir, 'calls.jsonl');
    this.ends = new Map(); this.starts = new Map();
    this.spent = { calls: 0, usd_known: 0, usd_unknown_calls: 0, reserved: 0 };
    // Every attempt counts towards the limits: the accepted ones ("end") and the earlier ones ("attempt-end").
    for (const r of readLog(this.callsFile)) {
      if (r.type === 'start') this.starts.set(r.id, r);
      if (r.type === 'end') this.ends.set(r.id, r);
      if (r.type === 'end' || r.type === 'attempt-end') this.count(r);
    }
    this.launched = this.spent.calls;
    // Retries a person authorised (node app/study.js retry ... --apply), oldest first.
    this.auths = readLog(path.join(dir, 'retries.jsonl')).filter(r => r.type === 'retry-authorised');
    const rf = path.join(dir, 'results.json');
    this.R = fs.existsSync(rf) ? readJson(rf) : { schema: SCHEMA, study_id: manifest.study_id, manifest_sha256: digest, trials: {} };
    if (this.R.manifest_sha256 !== digest) throw new StudyError('results.json belongs to another manifest');
  }

  count(r) {
    if (!r.made) return;
    this.spent.calls++;
    if (typeof r.usd === 'number') this.spent.usd_known += r.usd; else this.spent.usd_unknown_calls++;
  }

  save() { writePriv(path.join(this.dir, 'results.json'), JSON.stringify(this.R, null, 2) + '\n'); }
  log(rec) { appendChained(this.callsFile, rec); }

  // An authorised retry of this call's attempt that has not been used yet.
  pendingRetry(fullId, attempt) {
    const s = this.starts.get(fullId);
    return this.auths.filter(a => a.call === fullId && a.for_attempt === attempt && !(s && s.attempt > attempt)).pop() || null;
  }

  // Why a new call may not start, or null.
  budgetStop(T) {
    const L = this.M.limits;
    // Counted when a call starts, so calls running in parallel count too.
    if (this.launched >= L.max_calls) return `the study reached max_calls (${L.max_calls})`;
    if (T.launched >= L.max_calls_per_trial) return `the trial reached max_calls_per_trial (${L.max_calls_per_trial})`;
    if (L.max_trial_minutes && Date.now() - T.t0 + (T.earlier_wall_ms || 0) > L.max_trial_minutes * 60000) return `the trial passed max_trial_minutes (${L.max_trial_minutes})`;
    if (L.max_usd != null) {
      if (this.spent.usd_unknown_calls && L.unknown_cost === 'stop') return 'a cost is unknown, and with max_usd set the rule is to stop';
      if (this.spent.usd_known + this.spent.reserved + (L.reserve_usd_per_call || 0) > L.max_usd) return `known spending plus reservations would pass max_usd (${L.max_usd})`;
    }
    return null;
  }

  // One call, recorded in full. Returns { ok, text, why, record }.
  async call(T, { id, phase, agentId, mode, prompt, cwd, inputs = [], build = false }) {
    const fullId = `${T.trial_id}/${id}`;
    const agent = this.M.agents[agentId];
    const minutes = this.M.minutes[phase];
    const promptSha = sha256(prompt);
    T.calls.push(fullId);
    // Resume: a call that returned is never made again. Its latest attempt is in "ends"; a later start
    // without an end means the study stopped while that attempt was running.
    let prior = this.ends.get(fullId);
    const lastStart = this.starts.get(fullId);
    let attempt = 1, retryOf = null;
    if (lastStart && (!prior || lastStart.attempt > prior.attempt)) {
      const rec = { type: 'end', id: fullId, attempt: lastStart.attempt, phase, agent: agentId, status: 'interrupted', why: 'the study stopped while this call was running', made: true, tokens: 'unknown', usd: 'unknown', prompt_sha256: lastStart.prompt_sha256, retry_of: lastStart.retry_of || null, t: now() };
      if (this.M.limits.resume_interrupted !== 'rerun' || lastStart.prompt_sha256 !== promptSha) {
        this.log(rec); this.ends.set(fullId, rec); this.count(rec); this.addUsage(T, rec); T.launched++; this.launched++;
        return { ok: false, why: rec.why, text: '', record: rec };
      }
      this.log({ ...rec, type: 'attempt-end' }); this.count(rec); this.addUsage(T, rec); T.launched++; this.launched++;
      attempt = lastStart.attempt + 1;
      prior = null;
    }
    if (prior) {
      if (prior.prompt_sha256 !== promptSha) throw new StudyError(`resume: the prompt of ${fullId} is not the one recorded (something it depends on changed); this would not be the same study`);
      const auth = prior.status !== 'ok' ? this.pendingRetry(fullId, prior.attempt) : null;
      if (!auth) {
        if (prior.status === 'ok') {
          const reply = path.join(this.dir, prior.reply_file);
          if (!fs.existsSync(reply) || sha256(fs.readFileSync(reply)) !== prior.output_sha256) throw new StudyError(`resume: the saved reply of ${fullId} is missing or changed`);
          if (build && prior.artifact) {
            // The folder must still hold that version (later steps may have added to it).
            let kept = false; try { git(cwd, 'merge-base', '--is-ancestor', prior.artifact.after_commit, 'HEAD'); kept = true; } catch {}
            if (!kept) throw new StudyError(`resume: ${fullId}'s folder no longer holds the version it recorded`);
          }
        }
        this.addUsage(T, prior);
        if (prior.made) T.launched++;
        return { ok: prior.status === 'ok', why: prior.why, text: prior.status === 'ok' ? stripAnsi(fs.readFileSync(path.join(this.dir, prior.reply_file), 'utf8')).trim() : '', record: prior, reused: true };
      }
      // A retry a person authorised: the failed attempt stays in the log as it was; this is a new one.
      this.addUsage(T, prior); if (prior.made) T.launched++;
      if (build) {
        const want = auth.restored_to || (prior.artifact && prior.artifact.after_commit);
        let head = null; try { head = git(cwd, 'rev-parse', 'HEAD'); } catch {}
        if (want && head !== want) throw new StudyError(`retry: ${fullId}'s folder is at ${head}, not at ${want} as the retry was authorised; nothing was run`);
      }
      attempt = prior.attempt + 1;
      retryOf = { attempt: prior.attempt, status: prior.status, why: prior.why, authorised: auth.id, by: auth.by, reason: auth.reason };
    }
    if (build) {
      const dirty = git(cwd, 'status', '--porcelain');
      if (dirty) throw new StudyError(`${fullId}: its folder holds changes that no call recorded; nothing was run, nothing overwritten:\n${dirty.split('\n').slice(0, 10).join('\n')}`);
    }
    for (;;) {
      const stop = this.budgetStop(T);
      if (stop) {
        const rec = { type: 'end', id: fullId, attempt, phase, agent: agentId, status: 'not_started', why: `budget: ${stop}`, made: false, prompt_sha256: promptSha, t: now() };
        this.log(rec); this.ends.set(fullId, rec);
        return { ok: false, why: rec.why, text: '', record: rec };
      }
      const r = await this.once(T, { fullId, attempt, phase, agent, mode, prompt, promptSha, cwd, minutes, inputs, build, retryOf });
      retryOf = null;
      const retryable = r.record.status !== 'ok' && !['timed_out', 'truncated', 'stopped'].includes(r.record.status) && (!build || !r.record.artifact || !r.record.artifact.changed);
      if (r.record.status === 'ok' || !retryable || attempt > this.M.limits.retries || this.stopped) {
        this.ends.set(fullId, r.record);
        this.log(r.record);
        return r;
      }
      this.log({ ...r.record, type: 'attempt-end' });
      attempt++;
    }
  }

  addUsage(T, rec) {
    if (!rec.made) return;
    T.usage.calls++;
    if (typeof rec.tokens === 'number') T.usage.tokens_known += rec.tokens; else T.usage.tokens_unknown_calls++;
    if (typeof rec.usd === 'number') T.usage.usd_known = Math.round((T.usage.usd_known + rec.usd) * 1e6) / 1e6; else T.usage.usd_unknown_calls++;
    if (rec.ms) T.usage.agent_ms += rec.ms;
    const m = rec.model_reported || 'unverifiable';
    T.usage.models[rec.agent || '?'] = [...new Set([...(T.usage.models[rec.agent || '?'] || []), m])];
  }

  async once(T, { fullId, attempt, phase, agent, mode, prompt, promptSha, cwd, minutes, inputs, build, retryOf = null }) {
    const base = path.join('calls', fullId.replace(/[^\w.-]+/g, '_') + (attempt > 1 ? `.a${attempt}` : ''));
    privDir(path.join(this.dir, 'calls'));
    writePriv(path.join(this.dir, base + '.prompt.md'), prompt);
    const visible = listFiles(cwd);
    const before = build ? git(cwd, 'rev-parse', 'HEAD') : null;
    const L = this.M.limits;
    this.spent.reserved += L.reserve_usd_per_call || 0;
    this.launched++; T.launched++;
    this.log({ type: 'start', id: fullId, attempt, phase, agent: agent.id, mode, prompt_sha256: promptSha, retry_of: retryOf, t: now() });
    this.starts.set(fullId, { attempt, prompt_sha256: promptSha, retry_of: retryOf });
    const t0 = now();
    const r = await exec(agent, mode, prompt, cwd, minutes * 60000, this.children);
    this.spent.reserved -= L.reserve_usd_per_call || 0;
    const text = stripAnsi(r.stdout).trim();
    const both = `${r.stdout}\n${r.stderr}`;
    const tokensRaw = matchFirst(agent.report.tokens, both);
    const tokens = tokensRaw && /^[\d,.\s]+$/.test(tokensRaw) ? Number(tokensRaw.replace(/[,.\s]/g, '')) : 'unknown';
    const usd = typeof tokens === 'number' && agent.usd_per_mtok != null ? Math.round(tokens * agent.usd_per_mtok / 1e6 * 1e6) / 1e6 : 'unknown';
    let status = 'ok', why = null;
    if (this.stopped) { status = 'stopped'; why = 'the study was stopped'; }
    else if (r.spawnError) { status = 'failed'; why = `could not start: ${r.spawnError}`; }
    else if (r.timedOut) { status = 'timed_out'; why = `timed out after ${minutes} min`; }
    else if (r.truncated) { status = 'truncated'; why = `reply longer than ${MAX_OUT} bytes, cut`; }
    else if (r.code !== 0) { status = 'failed'; why = r.signal ? `killed by ${r.signal}` : `exit ${r.code}`; }
    else if (!text) { status = 'empty'; why = 'empty reply'; }
    let artifact = null;
    if (build) {
      git(cwd, 'add', '-A');
      const changed = !!git(cwd, 'status', '--porcelain');
      if (changed) git(cwd, ...BOT, 'commit', '-q', '-m', `study: ${fullId} attempt ${attempt}`);
      artifact = { before_commit: before, after_commit: git(cwd, 'rev-parse', 'HEAD'), changed, files: listFiles(cwd) };
      // A build that ran out of time is kept only if the rule says so, and stays marked.
      if (status === 'timed_out' && this.M.limits.build_timeout === 'keep' && changed) { status = 'ok'; why = 'timed out; kept by the build_timeout rule'; }
    }
    writePriv(path.join(this.dir, base + '.reply.md'), r.stdout);
    if (r.stderr) writePriv(path.join(this.dir, base + '.stderr.txt'), r.stderr);
    const rec = {
      type: 'end', id: fullId, attempt, trial: T.trial_id, condition: T.condition, phase, agent: agent.id, mode,
      session: 'a new process: no memory of other calls',
      cwd: path.relative(this.dir, cwd), visible, inputs,
      prompt_file: base + '.prompt.md', prompt_sha256: promptSha,
      reply_file: base + '.reply.md', output_sha256: sha256(r.stdout), output_bytes: Buffer.byteLength(r.stdout),
      stderr_file: r.stderr ? base + '.stderr.txt' : null,
      started: t0, ended: now(), ms: r.ms, status, why, exit_code: r.code, signal: r.signal, truncated: r.truncated,
      model_requested: agent.model_requested, model_reported: matchFirst(agent.report.model, both) || 'unverifiable',
      tokens, usd, made: true, artifact, retry_of: retryOf, t: now(),
    };
    this.count(rec); this.addUsage(T, rec);
    return { ok: status === 'ok', why, text, record: rec };
  }

  stop() { this.stopped = true; for (const c of this.children) killTree(c); }

  async run() {
    if (this.M.real_calls && !this.opts.real) throw new StudyError('this study uses real agents, which can cost money: run it with --real once a person has agreed the budget');
    for (const p of this.M.plan) {
      if (this.stopped) break;
      const T0 = this.R.trials[p.trial_id];
      if (T0 && ['complete', 'incomplete'].includes(T0.status)) continue;
      await this.trial(p);
    }
    this.R.summary = summary(this.M, this.R);
    this.save();
    return this.R;
  }

  async trial(p) {
    const tdir = privDir(path.join(this.dir, 'trials', p.trial_id));
    const brief = this.M.cases.find(c => c.id === p.case).brief;
    const before = this.R.trials[p.trial_id];
    const T = { ...p, status: 'running', reasons: [], started: now(), ended: null, t0: Date.now(), launched: 0, calls: [], phases: [], decisions: {},
      // Time spent in earlier runs of this trial (before a retry) counts towards max_trial_minutes.
      earlier_wall_ms: before && before.earlier_wall_ms != null ? before.earlier_wall_ms : 0,
      retries: this.auths.filter(a => a.trial === p.trial_id).map(a => a.id),
      usage: { calls: 0, tokens_known: 0, tokens_unknown_calls: 0, usd_known: 0, usd_unknown_calls: 0, agent_ms: 0, models: {} }, final: null, package: null };
    this.R.trials[p.trial_id] = T; this.save();
    try {
      const folder = await (p.condition === 'solo_simple' ? this.soloSimple(T, brief, tdir) : p.condition === 'solo_process' ? this.soloProcess(T, brief, tdir) : this.group(T, brief, tdir));
      T.final = { folder: path.relative(this.dir, folder), commit: git(folder, 'rev-parse', 'HEAD') };
      T.package = makePackage(folder, path.join(tdir, 'package'), this.M.package);
      T.status = 'complete';
    } catch (e) {
      if (!(e instanceof Halt)) { if (e instanceof StudyError) throw e; T.reasons.push(`error: ${String(e && e.message || e).split('\n')[0]}`); }
      T.status = 'incomplete';
    }
    T.ended = now(); T.wall_ms = Date.now() - T.t0; delete T.t0; delete T.launched;
    this.save();
  }

  halt(T, why) { T.reasons.push(why); throw new Halt(why); }

  // Runs a step's calls (in parallel if allowed) and stops the trial if any required one failed.
  async phase(T, name, jobs) {
    const ph = { phase: name, status: 'running', calls: [] };
    T.phases.push(ph); this.save();
    const results = [];
    if (this.M.limits.parallel) results.push(...await Promise.all(jobs.map(j => j())));
    else for (const j of jobs) results.push(await j());
    ph.calls = results.map(r => r.record.id);
    const bad = results.filter(r => !r.ok);
    ph.status = bad.length ? 'failed' : 'done';
    this.save();
    if (bad.length) this.halt(T, `${name}: ${bad.map(b => `${b.record.id.split('/').slice(1).join('/')} ${b.why}`).join('; ')}`);
    return results;
  }

  newFolder(d) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    fs.mkdirSync(d, { recursive: true });
    git(d, 'init', '-q');
    git(d, ...BOT, 'commit', '-q', '--allow-empty', '-m', 'study: empty folder');
    return d;
  }
  scratch(T, tdir, name) { const d = path.join(tdir, 'scratch', name.replace(/[^\w.-]+/g, '_')); fs.mkdirSync(d, { recursive: true }); return d; }
  P() { const pr = this.M.params; return { ...pr.solo_process, criteria: pr.criteria, max_words: pr.max_words, max_intro_words: this.M.package.max_intro_words }; }

  async soloSimple(T, brief, tdir) {
    const x = this.M.roles.x, A = this.M.agents[x];
    let notes = null;
    if (this.M.params.solo_simple.lookup) {
      const [r] = await this.phase(T, 'lookup', [() => this.call(T, { id: 'lookup', phase: 'lookup', agentId: x, mode: 'research', prompt: lookupPrompt(brief) + E.ALONE, cwd: this.scratch(T, tdir, 'lookup') })]);
      notes = r.text;
    }
    const wt = this.newFolder(path.join(tdir, 'work', 'make'));
    await this.phase(T, 'make', [() => this.call(T, { id: 'make', phase: 'make', agentId: x, mode: 'build', prompt: makePrompt(brief, notes, A.access.run_commands, { max_intro_words: this.M.package.max_intro_words }) + E.ALONE, cwd: wt, inputs: notes != null ? [`${T.trial_id}/lookup`] : [], build: true })]);
    return wt;
  }

  async soloProcess(T, brief, tdir) {
    const x = this.M.roles.x, A = this.M.agents[x], P = this.P(), seed = `${this.M.seed}:${T.trial_id}`;
    const D = T.decisions;
    // Research: separate sessions, each sees only the brief.
    const res = await this.phase(T, 'research', Array.from({ length: P.research_sessions }, (_, k) => () =>
      this.call(T, { id: `research/${k + 1}`, phase: 'research', agentId: x, mode: 'research', prompt: soloResearchPrompt(brief, A.access.research_web) + E.ALONE, cwd: this.scratch(T, tdir, `research-${k + 1}`) })));
    const notes = res.map(r => anonymiseNot(r.text));
    const noteIds = res.map(r => r.record.id);
    // Ideas: sessions that do not see each other.
    const per = Array.from({ length: P.idea_sessions }, (_, k) => Math.floor(P.ideas / P.idea_sessions) + (k < P.ideas % P.idea_sessions ? 1 : 0));
    const ir = await this.phase(T, 'ideas', per.map((n, k) => () =>
      this.call(T, { id: `ideas/${k + 1}`, phase: 'ideas', agentId: x, mode: 'read', prompt: soloIdeasPrompt(brief, notes, n, P.ideas, P) + E.ALONE, cwd: this.scratch(T, tdir, `ideas-${k + 1}`), inputs: noteIds })));
    const ideas = [];
    ir.forEach((r, k) => parseIdeas(r.text).slice(0, per[k]).forEach((i, j) => ideas.push({ key: ideas.length, id: `s${k + 1}-${j + 1}`, session: k + 1, lab: x, ...i, words: E.wordsOf(i) })));
    D.ideas = ideas; D.ideas_asked = P.ideas;
    if (ideas.length < P.ideas) D.ideas_short = `asked for ${P.ideas}, read ${ideas.length}`;
    if (ideas.length < P.top) this.halt(T, `ideas: only ${ideas.length} readable, fewer than the ${P.top} to build`);
    // Scoring: one fresh session sees every idea, shuffled.
    const shown = shuffled(ideas, `${seed}:vote`);
    D.ballot = shown.map(i => i.id);
    const [vr] = await this.phase(T, 'vote', [() => this.call(T, { id: 'vote', phase: 'vote', agentId: x, mode: 'read', prompt: soloVotePrompt(brief, shown, P) + E.ALONE, cwd: this.scratch(T, tdir, 'vote'), inputs: ir.map(r => r.record.id) })]);
    const got = P.criteria.length ? E.parseCriteriaScores(vr.text, shown.length, P.criteria.length) : parseScores(vr.text, 'I', shown.length);
    const votes = { [x]: Object.fromEntries(Object.entries(got).map(([n, s]) => [shown[Number(n) - 1].key, s])) };
    if (!Object.keys(votes[x]).length) this.halt(T, 'vote: no score could be read');
    D.votes = votes; D.unscored = shown.filter(i => !(i.key in votes[x])).map(i => i.id);
    const ranked = tally(shuffled(ideas, `${seed}:ties`), votes);
    D.ranking = ranked.map(r => ({ id: r.id, title: r.title, mean: r.mean, n: r.n }));
    D.tie_at_cut = ranked.length > P.top && ranked[P.top - 1].mean === ranked[P.top].mean;
    if (D.tie_at_cut && P.tie === 'incomplete') this.halt(T, 'vote: a tie at the cut, and the tie rule is "incomplete"');
    const winners = ranked.slice(0, P.top);
    D.winners = winners.map(w => w.id);
    // Builds: each in its own folder and session.
    const folders = Array.from({ length: P.builds }, (_, k) => this.newFolder(path.join(tdir, 'work', `build-${k + 1}`)));
    const br = await this.phase(T, 'build', folders.map((wt, k) => () =>
      this.call(T, { id: `build/${k + 1}`, phase: 'build', agentId: x, mode: 'build', prompt: soloBuildPrompt(brief, notes, winners, A.access.run_commands, P, P.builds) + E.ALONE, cwd: wt, inputs: [...noteIds, vr.record.id], build: true })));
    D.builds = br.map((r, k) => ({ build: k + 1, report: r.text, commit: r.record.artifact && r.record.artifact.after_commit }));
    if (!this.M.params.solo_process.refine) return this.soloFinal(T, brief, tdir, winners, folders, br.map(commitOf), seed);
    // Reviews: fresh sessions, each sees one copy of one build (no names), never the builder's session.
    const jobs = [];
    folders.forEach((wt, k) => { for (let v = 1; v <= P.reviews_per_build; v++) jobs.push({ k, v }); });
    const rr = await this.phase(T, 'review', jobs.map(({ k, v }) => () => {
      const d = path.join(tdir, 'review', `build-${k + 1}-reviewer-${v}`);
      fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true });
      copyAt(folders[k], commitOf(br[k]), path.join(d, 'build-1'));
      return this.call(T, { id: `review/${k + 1}-${v}`, phase: 'review', agentId: x, mode: 'read', prompt: soloReviewPrompt(brief, winners, d) + E.ALONE, cwd: d, inputs: [br[k].record.id] });
    }));
    D.reviews = {};
    rr.forEach((r, i) => { const { k, v } = jobs[i]; const got2 = E.parseReviews(r.text, 1)[1]; if (!got2) this.halt(T, `review: ${r.record.id} could not be read`); (D.reviews[k + 1] = D.reviews[k + 1] || {})[v] = got2; });
    // Refinement: a new session in each build's folder, with its reviews.
    D.suggestions = {}; D.took = {};
    const fr = await this.phase(T, 'refine', folders.map((wt, k) => () => {
      const revs = Object.entries(D.reviews[k + 1] || {}).map(([v, r]) => ({ v, ...r }));
      const list = revs.flatMap(r => r.suggestions.map((t, j) => ({ id: `${k + 1}/${r.v}/${j + 1}`, text: t })));
      D.suggestions[k + 1] = list;
      return this.call(T, { id: `refine/${k + 1}`, phase: 'refine', agentId: x, mode: 'build', prompt: soloRefinePrompt(brief, winners, A.access.run_commands, revs, list, P) + E.ALONE, cwd: wt, inputs: rr.filter((_, i) => jobs[i].k === k).map(r => r.record.id), build: true });
    }));
    fr.forEach((r, k) => { D.took[k + 1] = E.tookOf(r.text).filter(n => n >= 1 && n <= D.suggestions[k + 1].length).map(n => D.suggestions[k + 1][n - 1].id); });
    return this.soloFinal(T, brief, tdir, winners, folders, fr.map(commitOf), seed);
  }

  async soloFinal(T, brief, tdir, winners, folders, commits, seed) {
    const D = T.decisions, x = this.M.roles.x, P = this.P();
    if (folders.length === 1) { D.final = { chosen: 1, how: 'one build only: no choice to make' }; return folders[0]; }
    const items = folders.map((f, k) => ({ key: k + 1, id: k + 1, lab: '' }));
    const shown = shuffled(items, `${seed}:final`);
    const d = path.join(tdir, 'final', 'chooser');
    fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true });
    shown.forEach((b, k) => copyAt(folders[b.key - 1], commits[b.key - 1], path.join(d, `build-${k + 1}`)));
    const [r] = await this.phase(T, 'final', [() => this.call(T, { id: 'final', phase: 'final', agentId: x, mode: 'read', prompt: soloFinalPrompt(brief, winners, folders.length, d) + E.ALONE, cwd: d })]);
    const got = parseScores(r.text, 'B', shown.length);
    const votes = { [x]: Object.fromEntries(Object.entries(got).map(([n, s]) => [shown[Number(n) - 1].key, s])) };
    if (!Object.keys(votes[x]).length) this.halt(T, 'final: no score could be read');
    const ranked = tally(shuffled(items, `${seed}:final-ties`), votes);
    const tie = ranked.length > 1 && ranked[0].mean === ranked[1].mean;
    D.final = { ballot: shown.map(b => b.key), votes, ranking: ranked.map(r2 => ({ build: r2.key, mean: r2.mean })), tie };
    if (tie && P.tie === 'incomplete') this.halt(T, 'final: a tie, and the tie rule is "incomplete"');
    D.final.chosen = ranked[0].key; D.final.how = tie ? 'tie, broken by the seeded order' : 'best score';
    return folders[ranked[0].key - 1];
  }

  async group(T, brief, tdir) {
    const G = this.M.params.group, ids = this.M.roles.group, seed = `${this.M.seed}:${T.trial_id}`, D = T.decisions;
    const ag = id => this.M.agents[id];
    const GP = { max_intro_words: this.M.package.max_intro_words };
    const S = groupState(brief, ids, G, this.M.params, null);
    let noteIds = [];
    if (G.research) {
      const rr = await this.phase(T, 'research', ids.map(id => () => this.call(T, { id: `research/${id}`, phase: 'research', agentId: id, mode: 'research', prompt: E.researchPrompt(S, ag(id).access.research_web) + E.ALONE, cwd: this.scratch(T, tdir, `research-${id}`) })));
      S.research = Object.fromEntries(ids.map((id, k) => [id, rr[k].text]));
      noteIds = rr.map(r => r.record.id);
    }
    const ir = await this.phase(T, 'ideas', ids.map(id => () => this.call(T, { id: `ideas/${id}`, phase: 'ideas', agentId: id, mode: 'read', prompt: E.ideasPrompt(S, id, seed) + E.ALONE, cwd: this.scratch(T, tdir, `ideas-${id}`), inputs: noteIds })));
    const ideas = [];
    ids.forEach((id, k) => {
      const got = parseIdeas(ir[k].text).slice(0, G.ideas_per_agent);
      if (!got.length) this.halt(T, `ideas: no idea could be read from ${id}`);
      got.forEach((i, j) => ideas.push({ key: ideas.length, id: `${id}-${j + 1}`, agent: id, lab: id, ...i, words: E.wordsOf(i) }));
    });
    D.ideas = ideas;
    if (ideas.length < G.top) this.halt(T, `ideas: only ${ideas.length}, fewer than the ${G.top} to build`);
    D.ballots = {};
    const vr = await this.phase(T, 'vote', ids.map(id => () => {
      const shown = ballot(ideas, id, seed);
      D.ballots[id] = shown.map(i => i.id);
      return this.call(T, { id: `vote/${id}`, phase: 'vote', agentId: id, mode: 'read', prompt: E.votePrompt(S, shown) + E.ALONE, cwd: this.scratch(T, tdir, `vote-${id}`), inputs: ir.map(r => r.record.id) });
    }));
    D.votes = {};
    ids.forEach((id, k) => {
      const shown = D.ballots[id].map(iid => ideas.find(i => i.id === iid));
      const got = S.criteria.length ? E.parseCriteriaScores(vr[k].text, shown.length, S.criteria.length) : parseScores(vr[k].text, 'I', shown.length);
      if (!Object.keys(got).length) this.halt(T, `vote: no score could be read from ${id}`);
      D.votes[id] = Object.fromEntries(Object.entries(got).map(([n, s]) => [shown[Number(n) - 1].key, s]));
    });
    const ranked = tally(ballot(ideas, '', `${seed}:ties`), D.votes);
    D.ranking = E.adjust(ranked).rows.map(r => ({ id: r.id, agent: r.agent, title: r.title, mean: r.mean, adj: r.adj, n: r.n }));
    D.tie_at_cut = ranked.length > G.top && ranked[G.top - 1].mean === ranked[G.top].mean && ranked[G.top - 1].n === ranked[G.top].n;
    if (D.tie_at_cut && G.tie === 'incomplete') this.halt(T, 'vote: a tie at the cut, and the tie rule is "incomplete"');
    const winners = ranked.slice(0, G.top);
    D.winners = winners.map(w => w.id);
    const folders = Object.fromEntries(ids.map(id => [id, this.newFolder(path.join(tdir, 'work', id))]));
    const br = await this.phase(T, 'build', ids.map(id => () => this.call(T, { id: `build/${id}`, phase: 'build', agentId: id, mode: 'build', prompt: E.buildPrompt(S, winners, ag(id).access.run_commands, id, seed) + delivery(GP, 'BRAINSTORM.md') + E.ALONE, cwd: folders[id], inputs: [...noteIds, ...vr.map(r => r.record.id)], build: true })));
    D.builds = Object.fromEntries(ids.map((id, k) => [id, { report: br[k].text, commit: br[k].record.artifact && br[k].record.artifact.after_commit }]));
    const items = ids.map(id => ({ key: id, lab: id, id }));
    const commits = Object.fromEntries(ids.map((id, k) => [id, commitOf(br[k])]));
    const copies = (kind, who, list) => {
      const d = path.join(tdir, kind, who);
      fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true });
      list.forEach((b, k) => copyAt(folders[b.lab], commits[b.lab], path.join(d, `build-${k + 1}`)));
      return d;
    };
    if (G.refine) {
      D.review_ballots = {};
      const rr = await this.phase(T, 'review', ids.map(id => () => {
        const shown = ballot(items, id, `${seed}:review`);
        D.review_ballots[id] = shown.map(b => b.id);
        const d = copies('review', id, shown);
        return this.call(T, { id: `review/${id}`, phase: 'review', agentId: id, mode: 'read', prompt: E.reviewPrompt(S, winners, shown.length, d) + E.ALONE, cwd: d, inputs: br.filter((_, k) => ids[k] !== id).map(r => r.record.id) });
      }));
      D.reviews = {};
      ids.forEach((id, k) => {
        const got = E.parseReviews(rr[k].text, D.review_ballots[id].length);
        if (Object.keys(got).length < D.review_ballots[id].length) this.halt(T, `review: ${id}'s review could not be read for every build`);
        for (const [n, r] of Object.entries(got)) (D.reviews[D.review_ballots[id][Number(n) - 1]] = D.reviews[D.review_ballots[id][Number(n) - 1]] || {})[id] = r;
      });
      D.suggestions = {}; D.took = {};
      const fr = await this.phase(T, 'refine', ids.map(id => () => {
        const by = D.reviews[id] || {};
        const reviews = shuffled(Object.entries(by).map(([rid, r]) => ({ id: rid, ...r })), `${seed}:rev:${id}`).map(r => ({ works: anonymise(r.works), problems: anonymise(r.problems) }));
        const list = shuffled(Object.keys(by).map(r => ({ id: r })), `${seed}:sugg:${id}`).flatMap(({ id: r }) => by[r].suggestions.map((t, k) => ({ id: `${id}/${r}/${k + 1}`, reviewer: r, text: anonymise(t) })));
        D.suggestions[id] = list;
        return this.call(T, { id: `refine/${id}`, phase: 'refine', agentId: id, mode: 'build', prompt: E.refinePrompt(S, winners, ag(id).access.run_commands, reviews, list, null) + delivery(GP, 'BRAINSTORM.md') + E.ALONE, cwd: folders[id], inputs: rr.filter((_, k) => ids[k] !== id).map(r => r.record.id), build: true });
      }));
      ids.forEach((id, k) => { commits[id] = commitOf(fr[k]); D.took[id] = E.tookOf(fr[k].text).filter(n => n >= 1 && n <= D.suggestions[id].length).map(n => D.suggestions[id][n - 1].id); });
    }
    D.final_ballots = {};
    const fv = await this.phase(T, 'final', ids.map(id => () => {
      const shown = ballot(items, id, `${seed}:final`);
      D.final_ballots[id] = shown.map(b => b.id);
      const d = copies('final', id, shown);
      return this.call(T, { id: `final/${id}`, phase: 'final', agentId: id, mode: 'read', prompt: E.finalPrompt(S, winners, shown.length, d) + E.ALONE, cwd: d });
    }));
    D.final_votes = {};
    ids.forEach((id, k) => {
      const got = parseScores(fv[k].text, 'B', D.final_ballots[id].length);
      if (!Object.keys(got).length) this.halt(T, `final: no score could be read from ${id}`);
      D.final_votes[id] = Object.fromEntries(Object.entries(got).map(([n, s]) => [D.final_ballots[id][Number(n) - 1], s]));
    });
    const fr = tally(shuffled(items, `${seed}:final-ties`), D.final_votes);
    D.final_ranking = fr.map(r => ({ agent: r.id, mean: r.mean, n: r.n }));
    D.final_tie = fr.length > 1 && fr[0].mean === fr[1].mean && fr[0].n === fr[1].n;
    if (D.final_tie && G.tie === 'incomplete') this.halt(T, 'final: a tie, and the tie rule is "incomplete"');
    D.final_winner = fr[0].id; D.final_how = D.final_tie ? 'tie, broken by the seeded order' : 'best average of the other agents\' scores';
    return folders[fr[0].id];
  }
}
const anonymiseNot = t => t; // the solo agent's own notes are shown as written

// ---- Logs that are only ever appended to ----
// Each line carries the hash of the line before it ("prev"), so a changed or removed line shows.
// Lines written before this existed have no "prev"; they are accepted only at the start of a file.

function readLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}
// The hash of the file's last line is read every time, so a file changed by anything else
// is never chained from a stale value.
function appendChained(file, rec) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  const line = JSON.stringify({ ...rec, prev: lines.length ? sha256(lines[lines.length - 1]) : null });
  fs.appendFileSync(file, line + '\n', { mode: 0o600 });
}
function checkChain(file) {
  const errors = [];
  if (!fs.existsSync(file)) return { lines: 0, unchained: 0, errors };
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  let prev = null, chained = false, unchained = 0;
  lines.forEach((l, k) => {
    let r; try { r = JSON.parse(l); } catch { errors.push(`${path.basename(file)} line ${k + 1}: not JSON`); return; }
    if (!('prev' in r)) { if (chained) errors.push(`${path.basename(file)} line ${k + 1}: unchained line after chained ones`); unchained++; }
    else { if (r.prev !== prev) errors.push(`${path.basename(file)} line ${k + 1}: does not follow the line before (a line was changed, removed or inserted)`); chained = true; }
    prev = sha256(l);
  });
  return { lines: lines.length, unchained, errors };
}

// The audit: manifest, both logs, and every prompt and reply file against its recorded hash.
function audit(dir) {
  const errors = [], notes = [];
  try { loadStudy(dir); } catch (e) { errors.push(e.message); }
  for (const f of ['calls.jsonl', 'retries.jsonl', 'trial-history.jsonl']) {
    const c = checkChain(path.join(dir, f));
    errors.push(...c.errors);
    if (c.unchained) notes.push(`${f}: the first ${c.unchained} line(s) were written before lines were chained; they are not checked against each other`);
  }
  for (const r of readLog(path.join(dir, 'calls.jsonl'))) {
    if (!(r.type === 'end' || r.type === 'attempt-end') || !r.reply_file) continue;
    const p = path.join(dir, r.prompt_file), o = path.join(dir, r.reply_file);
    if (!fs.existsSync(p) || sha256(fs.readFileSync(p)) !== r.prompt_sha256) errors.push(`${r.id} attempt ${r.attempt}: prompt file missing or changed`);
    if (!fs.existsSync(o) || sha256(fs.readFileSync(o)) !== r.output_sha256) errors.push(`${r.id} attempt ${r.attempt}: reply file missing or changed`);
  }
  return { errors, notes };
}

// ---- Retrying a failed call, by a person's explicit decision ----

// Every call a trial makes when it runs to the end, step by step, from the manifest.
function expectedCalls(M, condition) {
  const out = [];
  const add = (phase, ids) => out.push({ phase, ids });
  if (condition === 'solo_simple') { if (M.params.solo_simple.lookup) add('lookup', ['lookup']); add('make', ['make']); return out; }
  if (condition === 'solo_process') {
    const P = M.params.solo_process, n = k => Array.from({ length: k }, (_, i) => i + 1);
    if (P.research_sessions) add('research', n(P.research_sessions).map(k => `research/${k}`));
    add('ideas', n(P.idea_sessions).map(k => `ideas/${k}`)); add('vote', ['vote']);
    add('build', n(P.builds).map(k => `build/${k}`));
    if (P.refine) { add('review', n(P.builds).flatMap(k => n(P.reviews_per_build).map(v => `review/${k}-${v}`))); add('refine', n(P.builds).map(k => `refine/${k}`)); }
    if (P.builds > 1) add('final', ['final']);
    return out;
  }
  const G = M.params.group, ids = M.roles.group;
  for (const ph of ['research', 'ideas', 'vote', 'build', 'review', 'refine', 'final']) {
    if (ph === 'research' && !G.research) continue;
    if ((ph === 'review' || ph === 'refine') && !G.refine) continue;
    add(ph, ids.map(id => `${ph}/${id}`));
  }
  return out;
}

const FAILED = ['failed', 'timed_out', 'truncated', 'empty', 'stopped', 'interrupted'];
const CODE = /^[A-Za-z0-9_-]{1,32}$/;

// What a retry would do, with no call made: the plan of the trial, the checks, the limits.
function retryPlan(dir, callId, { restore = false } = {}) {
  const st = new Study(dir);
  const M = st.M, errors = [], warnings = [];
  const rec = st.ends.get(callId);
  const trialId = String(callId).split('/')[0];
  const p = M.plan.find(x => x.trial_id === trialId);
  if (!p) return { ok: false, errors: [`no trial "${trialId}" in this study`] };
  if (!rec) errors.push(`no finished call "${callId}" in the log`);
  else if (rec.status === 'ok') errors.push(`${callId} succeeded (attempt ${rec.attempt}); a call that returned is never made again`);
  else if (rec.status === 'not_started') errors.push(`${callId} was never started (${rec.why}); the frozen limits would stop it again`);
  else if (!FAILED.includes(rec.status)) errors.push(`${callId} has status ${rec.status}, which cannot be retried`);
  const s = st.starts.get(callId);
  if (rec && s && s.attempt > rec.attempt) errors.push(`attempt ${s.attempt} of ${callId} was started and never finished; run the study once so it is recorded as interrupted, then retry that`);
  if (rec && st.pendingRetry(callId, rec.attempt)) errors.push(`a retry of attempt ${rec.attempt} is already authorised and not used yet: run the study`);
  const T = st.R.trials[trialId];
  if (T && T.status === 'complete') errors.push(`trial ${trialId} is complete`);
  if (T && T.status === 'running') warnings.push(`trial ${trialId} is marked running: an earlier run stopped part way`);
  // Every call the trial needs: done (reused), the retry, or still to make.
  const steps = expectedCalls(M, p.condition).map(({ phase, ids }) => ({ phase, calls: ids.map(id => {
    const full = `${trialId}/${id}`, e = st.ends.get(full);
    const state = full === callId ? 'retry' : !e ? 'to run' : e.status === 'ok' ? 'reuse' : `failed (${e.status}), no retry authorised: the trial will stop here`;
    return { id: full, state, attempt: e ? e.attempt : null };
  }) }));
  // Reused calls must still have their reply and, for builds, their version.
  for (const step of steps) for (const c of step.calls) {
    if (c.state !== 'reuse') continue;
    const e = st.ends.get(c.id);
    const reply = path.join(dir, e.reply_file || '');
    if (!e.reply_file || !fs.existsSync(reply) || sha256(fs.readFileSync(reply)) !== e.output_sha256) errors.push(`${c.id}: its saved reply is missing or changed, so it cannot be reused`);
    if (e.artifact) {
      const folder = path.join(dir, e.cwd);
      let ok = false; try { git(folder, 'cat-file', '-e', `${e.artifact.after_commit}^{commit}`); ok = true; } catch {}
      if (!ok) errors.push(`${c.id}: the version it recorded (${e.artifact.after_commit}) is not in ${e.cwd}`);
    }
  }
  // The folder of a failed build or refinement: what the failed attempt left, and whether anything else changed it.
  /** @type {any} */
  let folder = null;
  if (rec && rec.artifact) {
    const f = path.join(dir, rec.cwd);
    let head = null, dirty = '';
    try { head = git(f, 'rev-parse', 'HEAD'); dirty = git(f, 'status', '--porcelain'); } catch { errors.push(`${rec.cwd}: not a git folder any more`); }
    folder = { path: rec.cwd, head, before: rec.artifact.before_commit, after: rec.artifact.after_commit, failed_attempt_changed_files: rec.artifact.changed };
    if (dirty) errors.push(`${rec.cwd} holds changes no call recorded:\n${dirty.split('\n').slice(0, 10).join('\n')}`);
    else if (head && head !== rec.artifact.after_commit) errors.push(`${rec.cwd} is at ${head}, not where the failed attempt left it (${rec.artifact.after_commit}): something else changed it`);
    else if (rec.artifact.changed && !restore) errors.push(`the failed attempt changed files in ${rec.cwd} (commit ${rec.artifact.after_commit}). A retry would start from that partial work. To start from the version before it, add --restore: the partial work is kept on a branch, nothing is deleted`);
    if (rec.artifact.changed && restore) folder.restore = { keep_on_branch: `study-failed/${rec.attempt}-${safeRef(callId)}`, back_to: rec.artifact.before_commit };
  }
  // Limits, counting every attempt so far.
  const L = M.limits;
  const remaining = steps.reduce((n, s2) => n + s2.calls.filter(c => c.state !== 'reuse').length, 0);
  const trialMade = readLog(st.callsFile).filter(r => (r.type === 'end' || r.type === 'attempt-end') && r.made && String(r.id).startsWith(trialId + '/')).length;
  const budget = { calls_made_in_study: st.launched, max_calls: L.max_calls, calls_made_in_trial: trialMade, max_calls_per_trial: L.max_calls_per_trial, calls_left_to_make_at_least: remaining,
    usd_known: Math.round(st.spent.usd_known * 1e6) / 1e6, calls_with_unknown_cost: st.spent.usd_unknown_calls, max_usd: L.max_usd, unknown_cost: L.unknown_cost,
    earlier_trial_minutes: T ? Math.round(((T.earlier_wall_ms || 0) + (T.wall_ms || 0)) / 600) / 100 : 0, max_trial_minutes: L.max_trial_minutes };
  if (st.launched >= L.max_calls) errors.push(`the study has made ${st.launched} calls, its max_calls is ${L.max_calls}`);
  if (trialMade >= L.max_calls_per_trial) errors.push(`the trial has made ${trialMade} calls, its max_calls_per_trial is ${L.max_calls_per_trial}`);
  else if (trialMade + remaining > L.max_calls_per_trial) warnings.push(`${trialMade} calls made + at least ${remaining} to go > max_calls_per_trial ${L.max_calls_per_trial}: the trial will stop at the limit, incomplete`);
  if (st.launched + remaining > L.max_calls) warnings.push(`the study would pass max_calls (${L.max_calls}) before this trial ends`);
  if (L.max_usd != null && st.spent.usd_unknown_calls && L.unknown_cost === 'stop') errors.push(`${st.spent.usd_unknown_calls} call(s) have an unknown cost, and the frozen rule with max_usd is to stop: no new call may start`);
  else if (L.max_usd != null && st.spent.usd_known >= L.max_usd) errors.push(`known spending ${budget.usd_known} has reached max_usd ${L.max_usd}`);
  if (st.spent.usd_unknown_calls && !(L.max_usd != null && L.unknown_cost === 'stop')) warnings.push(`${st.spent.usd_unknown_calls} call(s) so far have an unknown cost; they are not counted as zero, and ${L.max_usd == null ? 'there is no money cap' : 'the rule "continue" lets calls go on'}`);
  if (L.max_trial_minutes && budget.earlier_trial_minutes >= L.max_trial_minutes) errors.push(`the trial has used ${budget.earlier_trial_minutes} of its ${L.max_trial_minutes} minutes`);
  const agent = rec && M.agents[rec.agent];
  if (agent && !agent.model_requested) warnings.push(`${agent.id} has no pinned model: the retry may be served by another version than the failed attempt, and it cannot be checked`);
  if (rec && rec.model_reported === 'unverifiable') warnings.push('the model served to the failed attempt is unverifiable');
  return { ok: !errors.length, errors, warnings, call: rec ? { id: rec.id, attempt: rec.attempt, status: rec.status, why: rec.why, agent: rec.agent, model_requested: rec.model_requested, model_reported: rec.model_reported, stderr_tail: tailOf(dir, rec) } : null,
    trial: { id: trialId, condition: p.condition, status: T ? T.status : 'not run', reasons: T ? T.reasons : [] }, steps, folder, budget,
    same_study: 'The retry uses the frozen manifest: same agent, model setting, commands, prompts and limits. To change any of them, make a derived study (derive).' };
}
const safeRef = s => String(s).replace(/[^\w.-]+/g, '_').slice(0, 120);
function tailOf(dir, rec) { try { return rec.stderr_file ? fs.readFileSync(path.join(dir, rec.stderr_file), 'utf8').trim().split('\n').slice(-3).join('\n') : null; } catch { return null; } }

// Records the authorisation (who, why, which attempt), keeps the trial's earlier result, and
// sets the trial to run again. Makes no call: `run` does that, reusing everything that returned.
function applyRetry(dir, callId, { reason, by, restore = false }) {
  if (!CODE.test(String(by || ''))) throw new StudyError('--by: a short code for the person who decides (letters, digits, - or _), never a name');
  if (!String(reason || '').trim()) throw new StudyError('--reason: say why the call is retried (for example the provider\'s quota error)');
  const plan = retryPlan(dir, callId, { restore });
  if (!plan.ok) throw new StudyError(`retry refused:\n- ${plan.errors.join('\n- ')}`);
  const st = new Study(dir);
  const rec = st.ends.get(callId);
  let restored = null;
  if (plan.folder && plan.folder.restore) {
    const f = path.join(dir, rec.cwd);
    git(f, 'branch', plan.folder.restore.keep_on_branch, rec.artifact.after_commit);
    git(f, 'reset', '-q', '--hard', rec.artifact.before_commit);
    restored = { kept_on_branch: plan.folder.restore.keep_on_branch, partial_commit: rec.artifact.after_commit, back_to: rec.artifact.before_commit };
  }
  const T = st.R.trials[plan.trial.id];
  const id = `retry-${crypto.randomBytes(4).toString('hex')}`;
  const auth = { type: 'retry-authorised', id, t: now(), call: callId, trial: plan.trial.id, for_attempt: rec.attempt, failed_status: rec.status, failed_why: rec.why,
    by, reason: String(reason).slice(0, 2000), manifest_sha256: st.digest, restored, restored_to: restored ? restored.back_to : null,
    plan_sha256: sha256(JSON.stringify(plan.steps)), budget_at_authorisation: plan.budget, warnings: plan.warnings };
  if (T) appendChained(path.join(dir, 'trial-history.jsonl'), { type: 'trial-before-retry', t: now(), retry: id, trial: T });
  appendChained(path.join(dir, 'retries.jsonl'), auth);
  if (T) {
    st.R.trials[plan.trial.id] = { ...T, status: 'running', resumed_by: id, earlier_wall_ms: (T.earlier_wall_ms || 0) + (T.wall_ms || 0) };
    st.save();
  }
  return { authorised: auth, plan };
}

// A new study made from another, when something substantial changes (model, agent, prompt, limits...).
// It is frozen like any study, says where it comes from and what differs, and starts from nothing.
function deriveStudy(parentDir, spec, { catalogue, out }) {
  const { manifest: parent, digest } = loadStudy(parentDir);
  if (!spec.study_id || spec.study_id === parent.study_id) throw new StudyError('a derived study needs its own study_id');
  const probe = freezeSpec({ ...spec, study_id: spec.study_id }, { catalogue, out: fs.mkdtempSync(path.join(os.tmpdir(), 'study-derive-')) }).manifest;
  const keys = ['cases', 'repetitions', 'conditions', 'compare', 'roles', 'agents', 'params', 'minutes', 'limits', 'package', 'prompts', 'access', 'code'];
  const changed = keys.filter(k => JSON.stringify(probe[k]) !== JSON.stringify(parent[k]));
  const derived = { study_id: parent.study_id, manifest_sha256: digest, changed,
    note: 'A new study, not a replica of the parent: no call or result is carried over, and nothing here is comparable to the parent until checked.' };
  return freezeSpec(spec, { catalogue, out, derivedFrom: derived });
}

// The versions behind a trial's package: every call it needed accepted, failed attempts kept apart,
// and the final folder at the commit its last accepted build or refinement left.
function trialChain(dir, T, M, all) {
  const errors = [], accepted = [];
  const ends = new Map();
  for (const r of all) if (r.type === 'end') ends.set(r.id, r);
  for (const { ids } of expectedCalls(M, T.condition)) for (const id of ids) {
    const full = `${T.trial_id}/${id}`, e = ends.get(full);
    if (!e || e.status !== 'ok') { errors.push(`${full}: ${e ? e.status : 'never run'}`); continue; }
    accepted.push({ id: full, attempt: e.attempt, commit: e.artifact ? e.artifact.after_commit : null, output_sha256: e.output_sha256, retry_of: e.retry_of || null });
  }
  // Every earlier attempt that failed, kept apart from the accepted ones.
  const failed = all.filter(r => (r.type === 'end' || r.type === 'attempt-end') && String(r.id).startsWith(T.trial_id + '/') && r.status !== 'ok' && ends.get(r.id) !== r)
    .map(r => ({ id: r.id, attempt: r.attempt, status: r.status, why: r.why }));
  if (T.final) {
    const folder = path.join(dir, T.final.folder);
    const last = [...accepted].reverse().find(a => a.commit && ends.get(a.id).cwd === T.final.folder);
    if (!last || last.commit !== T.final.commit) errors.push(`the final folder's commit ${T.final.commit} is not the one its last accepted call left (${last ? last.commit : 'none'})`);
    for (const f of (T.package && T.package.files) || []) {
      let h = null; try { h = sha256(execFileSync('git', ['show', `${T.final.commit}:${f.path}`], { cwd: folder, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })); } catch {}
      if (h !== f.sha256) errors.push(`${f.path} in the package is not the file of commit ${T.final.commit}`);
    }
  } else errors.push('no final folder');
  return { accepted, failed, errors };
}

// ---- The package ----

const SAFE_NAME = /^[\w][\w .()+,@=-]{0,120}$/;
function makePackage(src, dest, rules) {
  fs.rmSync(dest, { recursive: true, force: true });
  privDir(dest);
  const violations = [], skipped = [], files = [];
  let total = 0;
  for (const f of listFiles(src)) {
    if (!f.path.includes('/') && NOTE_FILES.includes(f.path)) { skipped.push({ path: f.path, why: 'work notes: not part of the package (same rule in every condition)' }); continue; }
    if (f.symlink) { violations.push(`${f.path}: a link; not copied`); continue; }
    if (f.special) { violations.push(`${f.path}: not a regular file; not copied`); continue; }
    if (!f.path.split('/').every(p => SAFE_NAME.test(p) && p !== '..')) { violations.push(`${f.path}: unusual file name; not copied`); continue; }
    if (f.bytes > rules.max_file_bytes) { violations.push(`${f.path}: over max_file_bytes; not copied`); continue; }
    if (files.length >= rules.max_files) { violations.push(`more than max_files (${rules.max_files}); ${f.path} not copied`); continue; }
    total += f.bytes;
    if (total > rules.max_total_bytes) { violations.push(`over max_total_bytes; ${f.path} not copied`); continue; }
    fs.mkdirSync(path.dirname(path.join(dest, f.path)), { recursive: true });
    fs.copyFileSync(path.join(src, f.path), path.join(dest, f.path));
    files.push({ path: f.path, bytes: f.bytes, sha256: f.sha256 });
  }
  const intro = files.find(f => f.path === 'README.md');
  let introWords = null;
  if (!intro) violations.push('no README.md: the package has no introduction');
  else {
    introWords = fs.readFileSync(path.join(dest, 'README.md'), 'utf8').split(/\s+/).filter(w => /\w/.test(w)).length;
    if (introWords > rules.max_intro_words) violations.push(`README.md has ${introWords} words, more than ${rules.max_intro_words}`);
  }
  if (!files.some(f => f.path !== 'README.md')) violations.push('no materials besides README.md');
  const render = renderPackage(dest, files, '');
  return { files, skipped, violations, schema_ok: !violations.length, intro_words: introWords, render_errors: render.errors, rendered_sha256: sha256(render.html), sha256: sha256(JSON.stringify(files.map(f => [f.path, f.sha256]))) };
}

// The one renderer, for every condition alike: README.md as text with a little markdown, no HTML from
// the agent, no script, links only to files inside the package. Pages in the package are listed, never run.
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] || c);
function inline(s, prefix, files) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, href) => {
      const h = href.replace(/&amp;/g, '&');
      const local = !/^[a-z][\w+.-]*:/i.test(h) && !h.startsWith('/') && !h.split('/').includes('..') && files.has(decodeURIComponentSafe(h.split('#')[0]));
      return local ? `<a href="${esc(prefix + h)}">${text}</a>` : `${text} (${esc(h)})`;
    });
}
const decodeURIComponentSafe = s => { try { return decodeURIComponent(s); } catch { return s; } };
function mdToHtml(md, prefix, files) {
  const out = [];
  let list = null, code = null, para = [];
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '), prefix, files)}</p>`); para = []; } if (list) { out.push(`</${list}>`); list = null; } };
  for (const line of md.split('\n')) {
    if (code !== null) { if (/^```/.test(line)) { out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); code = null; } else code.push(line); continue; }
    if (/^```/.test(line)) { flush(); code = []; continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { flush(); out.push(`<h${h[1].length}>${inline(h[2], prefix, files)}</h${h[1].length}>`); continue; }
    const li = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) { if (para.length) flush(); const kind = li[1] ? 'ol' : 'ul'; if (list !== kind) { if (list) out.push(`</${list}>`); out.push(`<${kind}>`); list = kind; } out.push(`<li>${inline(li[2], prefix, files)}</li>`); continue; }
    if (!line.trim()) { flush(); continue; }
    if (list) { out.push(`</${list}>`); list = null; }
    para.push(line.trim());
  }
  if (code !== null) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
  flush();
  return out.join('\n');
}
function renderPackage(dir, files, prefix) {
  const errors = [];
  const names = new Set(files.map(f => f.path));
  let body = '<p><em>This package has no README.md.</em></p>';
  if (names.has('README.md')) {
    const buf = fs.readFileSync(path.join(dir, 'README.md'));
    const text = buf.toString('utf8');
    if (text.includes('�')) errors.push('README.md is not valid UTF-8: shown with replacement characters');
    if (/<\/?[a-z][^>]*>/i.test(text)) errors.push('README.md holds HTML: shown as text, not as HTML');
    body = mdToHtml(text, prefix, names);
  }
  const pages = files.filter(f => /\.(html?|svg|js)$/i.test(f.path)).map(f => f.path);
  if (pages.length) errors.push(`pages or scripts in the package, not run by this page: ${pages.join(', ')}`);
  const html = ['<!doctype html>', '<html lang="en"><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'self\'">',
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Package</title>',
    '<style>body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#222}pre{background:#f4f4f4;padding:.6rem;overflow:auto}.files{border-top:1px solid #ccc;margin-top:2rem;padding-top:1rem;font-size:.9rem}</style></head><body>',
    `<main>${body}</main>`,
    `<section class="files"><h2>Files</h2><ul>${files.map(f => `<li><a href="${esc(prefix + f.path.split('/').map(encodeURIComponent).join('/'))}">${esc(f.path)}</a> (${f.bytes} bytes)</li>`).join('')}</ul>`,
    '<p>Pages and scripts in the package are listed here but not run by this page. Open them yourself if you choose to.</p></section>',
    '</body></html>', ''].join('\n');
  return { html, errors };
}

// ---- Summary of the study ----

function summary(M, R) {
  const by = {};
  for (const T of Object.values(R.trials)) {
    const s = by[T.condition] = by[T.condition] || { trials: 0, complete: 0, incomplete: 0, calls: 0, tokens_known: 0, tokens_unknown_calls: 0, usd_known: 0, usd_unknown_calls: 0, agent_ms: 0, wall_ms: 0, phases: new Set(), agents: new Set(), models_reported: new Set(), schema_violations: 0 };
    s.trials++; s[T.status === 'complete' ? 'complete' : 'incomplete']++;
    for (const k of ['calls', 'tokens_known', 'tokens_unknown_calls', 'usd_known', 'usd_unknown_calls', 'agent_ms']) s[k] = Math.round((s[k] + T.usage[k]) * 1e6) / 1e6;
    s.wall_ms += T.wall_ms || 0;
    T.phases.forEach(p => s.phases.add(p.phase));
    Object.entries(T.usage.models).forEach(([a, ms]) => { s.agents.add(a); ms.forEach(m => s.models_reported.add(`${a}: ${m}`)); });
    if (T.package && !T.package.schema_ok) s.schema_violations++;
  }
  for (const s of Object.values(by)) { s.phases = [...s.phases]; s.agents = [...s.agents]; s.models_reported = [...s.models_reported]; }
  return {
    by_condition: by,
    differences: {
      models_requested: Object.fromEntries(Object.values(M.agents).map(a => [a.id, a.model_requested || 'program default (not pinned)'])),
      access: M.access.differences, access_verified: M.access.verified,
      sessions: 'every call is a new process; no condition keeps a session between steps',
      note: 'Calls, tokens, time and cost differ by condition by design. Matching them is a later research choice.',
    },
    agents_votes_note: 'The agents\' votes and choices are in each trial\'s decisions. They are a record of the process, never a judgement of quality, and never mixed with people\'s votes.',
  };
}

// ---- The blind export ----

const README_PUBLIC = (forms, repeated) => [
  'How to judge',
  '',
  `There ${forms === 1 ? 'is one form' : `are ${forms} forms`}: one folder each. In a form, every item is a request (brief.txt) and two packages made for it, A and B.`,
  'Open A.html and B.html: each shows a package\'s own introduction and its files. Then open the files you need.',
  'Pages and scripts inside the packages are not run by A.html or B.html. Open them yourself only if you choose to.',
  'For each item, answer A, B or indifferent: which would you rather receive? Add a short comment if you like.',
  'Write your answers in the ballot file of your form (one line per item), and give it back. Use the code you were given, never your name.',
  repeated ? 'The same package can appear in more than one item. Judge each item on its own.' : '',
  '',
].filter((l, k, a) => l || a[k - 1]).join('\n');

// Strings that must never appear in names or metadata of the public side; and names that, in contents, a person must check.
function forbidden(M, R) {
  const hard = [M.study_id, ...M.plan.map(p => p.trial_id), ...M.cases.map(c => c.id), ...KINDS, 'solo', 'group', 'condition', 'trial', 'manifest'];
  const soft = new Set();
  for (const a of Object.values(M.agents)) { soft.add(a.id); soft.add(a.label); if (a.model_requested) soft.add(a.model_requested); }
  for (const T of Object.values(R.trials)) for (const ms of Object.values(T.usage.models || {})) ms.filter(m => m !== 'unverifiable').forEach(m => soft.add(m));
  return { hard: hard.filter(Boolean), soft: [...soft].filter(s => s && s.length > 1) };
}
const HOME_PATH = /(?:\/Users\/[^/\s"'<>]+|\/home\/[^/\s"'<>]+|[A-Z]:\\Users\\[^\\\s"'<>]+)/g;
const wordRe = s => new RegExp(`(?<![A-Za-z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi');
const isText = b => !b.includes(0);

function exportStudy(dir, { forms = 2, seed = null, redact = false, partial = false } = {}) {
  const { manifest: M, digest } = loadStudy(dir);
  const R = readJson(path.join(dir, 'results.json'));
  if (R.manifest_sha256 !== digest) throw new StudyError('results.json belongs to another manifest');
  if (!(Number.isInteger(forms) && forms >= 1 && forms <= 20)) throw new StudyError('forms: 1 to 20');
  const sd = seed != null ? String(seed) : crypto.randomBytes(6).toString('hex');
  const rng = rngOf(`${sd}:export`);
  const { hard, soft } = forbidden(M, R);
  const excluded = [], items = [];
  // Integrity first: the logs, then every package file against the hash recorded when it was made,
  // and the chain of versions behind it.
  const au = audit(dir);
  if (au.errors.length) throw new StudyError(`integrity: the study's records do not check out:\n- ${au.errors.join('\n- ')}`);
  const all = readLog(path.join(dir, 'calls.jsonl'));
  const chains = {};
  for (const T of Object.values(R.trials)) if (T.status === 'complete') {
    const c = trialChain(dir, T, M, all);
    if (c.errors.length) throw new StudyError(`integrity: ${T.trial_id}:\n- ${c.errors.join('\n- ')}`);
    chains[T.trial_id] = { accepted: c.accepted, failed_attempts: c.failed };
  }
  const pkgDir = T => path.join(dir, 'trials', T.trial_id, 'package');
  for (const T of Object.values(R.trials)) if (T.status === 'complete') for (const f of T.package.files) {
    const p = path.join(pkgDir(T), f.path);
    if (!fs.existsSync(p) || sha256(fs.readFileSync(p)) !== f.sha256) throw new StudyError(`integrity: ${T.trial_id} ${f.path} is not what was recorded`);
  }
  for (const c of M.cases) for (let rep = 1; rep <= M.repetitions; rep++) for (const [first, second] of M.compare) {
    const t = k => R.trials[`${c.id}-r${rep}-${k}`];
    const a = t(first), b = t(second);
    const why = [first, second].filter((k, i) => ![a, b][i] || [a, b][i].status !== 'complete').map(k => `${k} not complete`);
    if (M.package.on_violation === 'exclude') [a, b].forEach((x, i) => { if (x && x.status === 'complete' && !x.package.schema_ok) why.push(`${[first, second][i]} breaks the package schema`); });
    if (why.length) { excluded.push({ case: c.id, rep, compare: [first, second], why }); continue; }
    items.push({ case: c, rep, pair: [first, second], trials: [a, b], item: opaque('i') });
  }
  if (!items.length) throw new StudyError('nothing to export: no case has both conditions of a pair complete');
  if (excluded.length && !partial) throw new StudyError(`the study is not complete, so nothing is exported:\n- ${excluded.map(e => `${e.case} r${e.rep} ${e.compare.join(' vs ')}: ${e.why.join(', ')}`).join('\n- ')}\nWith --partial, only the complete pairs are exported and the rest are listed in the key.`);
  const exportId = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${crypto.randomBytes(3).toString('hex')}`;
  const base = privDir(path.join(privDir(path.join(dir, 'exports')), exportId));
  const pub = path.join(base, 'public'); fs.mkdirSync(pub, { recursive: true });
  const priv = privDir(path.join(base, 'private'));
  // Half the items (drawn) show the first condition as A in the first form; each next form flips them all.
  const half = items.map((_, k) => k < Math.floor(items.length / 2) + (items.length % 2 ? Math.floor(rng() * 2) : 0));
  const flips = shuffledWith(half, rng);
  const seen = new Map(); // a package can appear in several items (the group's, in both comparisons)
  const key = { export_id: exportId, created: now(), study_id: M.study_id, manifest_sha256: digest, seed: sd, forms: {}, excluded, partial: excluded.length > 0, chains, redactions: [], repeated_packages: [], public_files: {},
    counterbalancing: 'In the first form a random half of the items show the first condition of their pair as A; every next form flips all positions. Item order is shuffled in each form.',
    leaks: { errors: [], warnings: [] } };
  for (let f = 0; f < forms; f++) {
    const formId = opaque('form');
    const fdir = path.join(pub, formId); fs.mkdirSync(fdir);
    const order = shuffledWith(items.map((_, k) => k), rng);
    const map = [];
    for (const k of order) {
      const it = items[k];
      const firstA = flips[k] !== (f % 2 === 1);
      const [ta, tb] = firstA ? it.trials : [it.trials[1], it.trials[0]];
      const idir = path.join(fdir, it.item); fs.mkdirSync(idir);
      fs.writeFileSync(path.join(idir, 'brief.txt'), it.case.brief + '\n');
      const sides = {};
      for (const [side, T] of [['A', ta], ['B', tb]]) {
        const out = path.join(idir, side);
        const files = copyPackage(pkgDir(T), T.package.files, out, { redact, soft, key, where: `${formId}/${it.item}/${side}` });
        fs.writeFileSync(path.join(idir, `${side}.html`), renderPackage(out, files, `${side}/`).html);
        sides[side] = { condition: T.condition, trial_id: T.trial_id, package_sha256: T.package.sha256, files: files.map(x => ({ path: x.path, sha256: x.sha256, original_sha256: x.original_sha256 })) };
        const n = (seen.get(T.trial_id) || 0) + 1; seen.set(T.trial_id, n);
      }
      map.push({ item: it.item, case: it.case.id, rep: it.rep, pair: it.pair, A: sides.A, B: sides.B });
    }
    fs.writeFileSync(path.join(fdir, 'form.json'), JSON.stringify({ form: formId, options: OPTIONS, comment: 'optional', items: map.map(m => ({ item: m.item, brief: `${m.item}/brief.txt`, A: `${m.item}/A.html`, B: `${m.item}/B.html` })) }, null, 2) + '\n');
    fs.writeFileSync(path.join(fdir, 'ballot.csv'), ['rater,form,item,choice,comment', ...map.map(m => `,${formId},${m.item},,`)].join('\n') + '\n');
    key.forms[formId] = { position: f, items: map };
  }
  key.repeated_packages = [...seen.entries()].filter(([, n]) => n > forms).map(([trial, n]) => ({ trial, appearances: n, note: 'the same package is in more than one item of a form: a rater can recognise it' }));
  fs.writeFileSync(path.join(pub, 'README.txt'), README_PUBLIC(forms, key.repeated_packages.length > 0));
  // Fixed times on every public file, so dates do not tell which package was made when.
  const stampAll = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) stampAll(p); fs.utimesSync(p, FIXED_TIME, FIXED_TIME); } };
  stampAll(pub);
  for (const f of listFiles(pub)) key.public_files[f.path] = f.sha256;
  const report = verifyExport(base, { M, R, key, hard, soft });
  key.leaks = report;
  writePriv(path.join(priv, 'key.json'), JSON.stringify(key, null, 2) + '\n');
  if (report.errors.length) throw new StudyError(`the export failed its checks (kept in ${base} for inspection):\n- ${report.errors.join('\n- ')}`);
  return { dir: base, key, report };
}

// Copies a package; with redact, agent and model names and home folders in text files become neutral words, each change recorded.
function copyPackage(src, files, dest, { redact, soft, key, where }) {
  const out = [];
  for (const f of files) {
    const from = path.join(src, f.path), to = path.join(dest, f.path);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    let buf = fs.readFileSync(from);
    const rec = { path: f.path, sha256: f.sha256, original_sha256: f.sha256, bytes: buf.length };
    if (redact && isText(buf)) {
      let t = buf.toString('utf8');
      const before = t;
      t = t.replace(HOME_PATH, '~');
      for (const s of soft) t = t.replace(wordRe(s), 'an agent');
      t = t.replace(NAMES, 'an agent');
      if (t !== before) { buf = Buffer.from(t); rec.sha256 = sha256(buf); key.redactions.push({ where: `${where}/${f.path}`, original_sha256: f.sha256, redacted_sha256: rec.sha256 }); }
    }
    fs.writeFileSync(to, buf);
    out.push(rec);
  }
  return out;
}

function verifyExport(base, ctx = {}) {
  const pub = path.join(base, 'public');
  const key = ctx.key || readJson(path.join(base, 'private', 'key.json'));
  const studyDir = path.dirname(path.dirname(base));
  const M = ctx.M || loadStudy(studyDir).manifest;
  const R = ctx.R || readJson(path.join(studyDir, 'results.json'));
  const { hard, soft } = ctx.hard ? ctx : forbidden(M, R);
  const errors = [], warnings = [];
  // The chain of versions: the study's records must still give the accepted attempts the key lists.
  const au = audit(studyDir);
  errors.push(...au.errors.map(e => `records: ${e}`));
  const all = readLog(path.join(studyDir, 'calls.jsonl'));
  for (const [tid, ch] of Object.entries(key.chains || {})) {
    const T = R.trials[tid];
    if (!T) { errors.push(`${tid}: in the key, not in the results`); continue; }
    const now2 = trialChain(studyDir, T, M, all);
    errors.push(...now2.errors.map(e => `${tid}: ${e}`));
    if (JSON.stringify(now2.accepted) !== JSON.stringify(ch.accepted)) errors.push(`${tid}: the accepted attempts are not the ones recorded at export`);
  }
  for (const form of Object.values(key.forms)) for (const it of form.items) for (const side of ['A', 'B']) if (!(key.chains || {})[it[side].trial_id]) errors.push(`${it.item} ${side}: no chain of versions in the key`);
  const files = listFiles(pub);
  const want = new Set(Object.keys(key.public_files));
  for (const f of files) {
    if (f.symlink || f.special) { errors.push(`${f.path}: not a regular file`); continue; }
    if (!want.has(f.path)) errors.push(`${f.path}: not in the key`);
    else if (key.public_files[f.path] !== f.sha256) errors.push(`${f.path}: changed since export`);
    want.delete(f.path);
    const segs = f.path.split('/');
    const inPackage = segs.length > 3;
    const named = f.path === 'README.txt' || (/^form-[0-9a-f]{8}$/.test(segs[0]) && (segs.length === 2 ? /^(form\.json|ballot\.csv)$/.test(segs[1])
      : /^i-[0-9a-f]{8}$/.test(segs[1]) && (segs.length === 3 ? /^(brief\.txt|A\.html|B\.html)$/.test(segs[2]) : /^(A|B)$/.test(segs[2]))));
    if (!named) errors.push(`${f.path}: a name that is not opaque`);
    // Names inside a package are the agent's own, checked like its contents. Names the export made must be clean.
    for (const h of hard) if (wordRe(h).test(segs.slice(0, 3).join('/'))) errors.push(`${f.path}: the name mentions ${h}`);
    const buf = fs.readFileSync(path.join(pub, f.path));
    const text = isText(buf) ? buf.toString('utf8') : buf.toString('latin1');
    // Files the export wrote itself (not the brief, not a package or its rendering) must say nothing about the study.
    if (f.path === 'README.txt' || segs.length === 2) for (const h of hard) if (wordRe(h).test(text)) errors.push(`${f.path}: mentions ${h}`);
    const homes = text.match(HOME_PATH);
    if (homes) errors.push(`${f.path}: holds a home folder path; export again with --redact, or check by hand`);
    for (const s of soft) if (wordRe(s).test(text)) warnings.push(`${f.path}: mentions "${s}": check by hand whether it gives the source away`);
    const labs = text.match(NAMES);
    if (labs) warnings.push(`${f.path}: mentions ${[...new Set(labs.map(l => l.toLowerCase()))].join(', ')}: check by hand whether it gives the source away`);
    for (const id of [M.study_id, ...M.plan.map(p => p.trial_id)]) if (wordRe(id).test(text)) errors.push(`${f.path}: holds the internal id ${id}`);
    if (inPackage) {
      const inner = segs.slice(3).join('/');
      const form = key.forms[segs[0]], it = form && form.items.find(x => x.item === segs[1]);
      const rec = it && it[segs[2]] && it[segs[2]].files.find(x => x.path === inner);
      if (!rec) errors.push(`${f.path}: not a file of the package`);
      else if (rec.sha256 !== f.sha256) errors.push(`${f.path}: differs from the package`);
    }
    if (fs.statSync(path.join(pub, f.path)).mtime.getTime() !== FIXED_TIME.getTime()) warnings.push(`${f.path}: its date was changed after export`);
  }
  for (const missing of want) errors.push(`${missing}: in the key but missing`);
  // Every package in the export is the package the trial made (or its recorded redaction).
  for (const form of Object.values(key.forms)) for (const it of form.items) for (const side of ['A', 'B']) {
    const T = R.trials[it[side].trial_id];
    if (!T || T.package.sha256 !== it[side].package_sha256) errors.push(`${it.item} ${side}: not the package the trial made`);
    else for (const f of it[side].files) {
      const orig = T.package.files.find(x => x.path === f.path);
      if (!orig || orig.sha256 !== f.original_sha256) errors.push(`${it.item} ${side} ${f.path}: not in the trial's package`);
      if (f.sha256 !== f.original_sha256 && !key.redactions.some(r => r.redacted_sha256 === f.sha256 && r.original_sha256 === f.original_sha256)) errors.push(`${it.item} ${side} ${f.path}: changed without a recorded redaction`);
    }
  }
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)].sort(), limits: 'Blind as far as names, ids, dates and fields go. Style and content can still give a condition away, and the group\'s package can be recognised where it appears twice.' };
}

function rngOf(seed) {
  let x = parseInt(sha256(seed).slice(0, 8), 16) || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}
function shuffledWith(list, rng) { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---- People's votes ----

function recordVote(base, { rater, form, item, choice, comment = '' }) {
  const key = readJson(path.join(base, 'private', 'key.json'));
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(String(rater || ''))) throw new StudyError('rater: a short code (letters, digits, - or _), never a name');
  if (!key.forms[form]) throw new StudyError(`no form ${form} in this export`);
  if (!key.forms[form].items.some(i => i.item === item)) throw new StudyError(`no item ${item} in form ${form}`);
  const c = { a: 'A', b: 'B', indifferent: 'indifferent' }[String(choice || '').trim().toLowerCase()];
  if (!c) throw new StudyError('choice: A, B or indifferent');
  const row = { t: now(), rater, form, item, choice: c, comment: String(comment || '').slice(0, 2000) || null };
  fs.appendFileSync(path.join(base, 'private', 'responses.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 });
  return row;
}

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; continue; }
    if (ch === '"') q = true; else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
function recordVotesCsv(base, file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8')).filter(r => r.some(c => c.trim()));
  const head = rows.shift().map(h => h.trim().toLowerCase());
  const col = n => head.indexOf(n);
  if (['rater', 'form', 'item', 'choice'].some(n => col(n) < 0)) throw new StudyError('the CSV needs the columns rater, form, item, choice (and comment)');
  const done = [], skipped = [];
  for (const r of rows) {
    if (!r[col('choice')] || !r[col('choice')].trim()) { skipped.push(r[col('item')]); continue; }
    done.push(recordVote(base, { rater: r[col('rater')].trim(), form: r[col('form')].trim(), item: r[col('item')].trim(), choice: r[col('choice')], comment: col('comment') >= 0 ? r[col('comment')] : '' }));
  }
  return { recorded: done.length, left_blank: skipped };
}

// The people's votes, unblinded: which condition each choice went to. Agents' votes are not here.
function humanResults(base) {
  const key = readJson(path.join(base, 'private', 'key.json'));
  const f = path.join(base, 'private', 'responses.jsonl');
  const votes = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  // The last answer of a rater for an item in a form counts; earlier ones are kept in the file.
  const last = new Map();
  for (const v of votes) last.set(`${v.rater}|${v.form}|${v.item}`, v);
  const by = {};
  const rows = [];
  for (const v of last.values()) {
    const it = key.forms[v.form].items.find(i => i.item === v.item);
    const pair = it.pair.join(' vs ');
    const s = by[pair] = by[pair] || { votes: 0, indifferent: 0, chose: {}, chose_position: { A: 0, B: 0 }, raters: new Set() };
    s.votes++; s.raters.add(v.rater);
    if (v.choice === 'indifferent') s.indifferent++;
    else { const cond = it[v.choice].condition; s.chose[cond] = (s.chose[cond] || 0) + 1; s.chose_position[v.choice]++; }
    rows.push({ rater: v.rater, form: v.form, item: v.item, case: it.case, rep: it.rep, pair: it.pair, choice: v.choice, chose_condition: v.choice === 'indifferent' ? null : it[v.choice].condition, A: it.A.condition, B: it.B.condition, comment: v.comment });
  }
  for (const s of Object.values(by)) s.raters = s.raters.size;
  const out = { export_id: key.export_id, counted: rows.length, superseded: votes.length - rows.length, by_pair: by, rows,
    note: 'People\'s votes only. No significance test, no weighting: the analysis is the lab\'s. The group\'s package appears in both pairs, so the two pairs are not independent.' };
  writePriv(path.join(base, 'private', 'human-results.json'), JSON.stringify(out, null, 2) + '\n');
  return out;
}

// ---- The fictional example, offline ----

function example(out) {
  const ex = path.join(__dirname, '..', 'examples', 'study');
  const fake = path.join(ex, 'fake-agent.js');
  const mk = id => ({ id, label: `Fake ${id}`, fake: true, web: true, can_run: false, read: ['node', fake, 'read', id], research: ['node', fake, 'research', id], build: ['node', fake, 'build', id] });
  const catalogue = ['x', 'y', 'z'].map(mk);
  const spec = readJson(path.join(ex, 'fictional.json'));
  spec.study_id = `${spec.study_id}-${crypto.randomBytes(2).toString('hex')}`;
  return freezeSpec(spec, { catalogue, out });
}

// ---- Command line ----

const HELP = `node app/study.js freeze <spec.json> [--out dir] | run <study-dir> [--real] | retry <study-dir> --call <id> [--restore] [--apply --by code --reason text] | audit <study-dir> | derive <study-dir> <spec.json> [--out dir] | export <study-dir> [--forms 2] [--seed n] [--redact] [--partial] | verify <export-dir> | vote <export-dir> --rater r --form f --item i --choice A|B|indifferent [--comment text] | votes <export-dir> <file.csv> | results <export-dir> | example [--out dir]`;
function flags(argv) { const o = { _: [] }; for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a.startsWith('--')) { const k = a.slice(2); if (['real', 'redact', 'apply', 'restore', 'partial'].includes(k)) o[k] = true; else o[k] = argv[++i]; } else o._.push(a); } return o; }
const OUT = () => process.env.BRAINSTORM_STUDIES || path.join(E.HOME(), 'studies');

async function main(argv) {
  const [cmd, ...rest] = argv;
  const o = flags(rest);
  const print = x => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
  if (cmd === 'freeze') {
    const spec = readJson(o._[0]);
    const f = freezeSpec(spec, { catalogue: E.loadAgents(), out: o.out || OUT() });
    return print({ study: f.dir, manifest_sha256: f.digest, real_calls: f.manifest.real_calls, trials: f.manifest.plan.length, access_differences: f.manifest.access.differences });
  }
  if (cmd === 'run') {
    const s = new Study(path.resolve(o._[0]), { real: !!o.real });
    process.on('SIGINT', () => { s.stop(); });
    const R = await s.run();
    return print({ trials: Object.fromEntries(Object.values(R.trials).map(T => [T.trial_id, T.status === 'complete' ? 'complete' : `incomplete: ${T.reasons.join('; ')}`])), summary: R.summary.by_condition });
  }
  if (cmd === 'export') {
    const r = exportStudy(path.resolve(o._[0]), { forms: o.forms ? Number(o.forms) : 2, seed: o.seed, redact: !!o.redact, partial: !!o.partial });
    return print({ export: r.dir, public: path.join(r.dir, 'public'), private: path.join(r.dir, 'private'), excluded: r.key.excluded, warnings: r.report.warnings });
  }
  if (cmd === 'verify') return print(verifyExport(path.resolve(o._[0])));
  if (cmd === 'retry') {
    const dir = path.resolve(o._[0]);
    if (!o.call) throw new StudyError('--call <id>: the failed call, as in calls.jsonl (for example case-1-r1-group/refine/gemini)');
    if (!o.apply) { const plan = retryPlan(dir, o.call, { restore: !!o.restore }); print({ preview: 'no call was made and nothing was changed', ...plan, next: plan.ok ? `node app/study.js retry ${o._[0]} --call ${o.call}${o.restore ? ' --restore' : ''} --apply --by <your code> --reason "<why>"` : 'fix the errors above first' }); return plan; }
    const r = applyRetry(dir, o.call, { reason: o.reason, by: o.by, restore: !!o.restore });
    return print({ authorised: r.authorised.id, call: o.call, attempt: r.authorised.for_attempt + 1, restored: r.authorised.restored, warnings: r.plan.warnings, next: `node app/study.js run ${o._[0]}${r.plan.call && Object.values(new Study(dir).M.agents).some(a => !a.fake) ? ' --real' : ''}` });
  }
  if (cmd === 'audit') return print(audit(path.resolve(o._[0])));
  if (cmd === 'derive') {
    const f = deriveStudy(path.resolve(o._[0]), readJson(o._[1]), { catalogue: E.loadAgents(), out: o.out || OUT() });
    return print({ study: f.dir, manifest_sha256: f.digest, derived_from: f.manifest.derived_from });
  }
  if (cmd === 'vote') return print(recordVote(path.resolve(o._[0]), { rater: o.rater, form: o.form, item: o.item, choice: o.choice, comment: o.comment }));
  if (cmd === 'votes') return print(recordVotesCsv(path.resolve(o._[0]), o._[1]));
  if (cmd === 'results') return print(humanResults(path.resolve(o._[0])));
  if (cmd === 'example') {
    const f = example(o.out || fs.mkdtempSync(path.join(os.tmpdir(), 'study-example-')));
    const R = await new Study(f.dir).run();
    const x = exportStudy(f.dir, { forms: 2 });
    return print({ study: f.dir, trials: Object.fromEntries(Object.values(R.trials).map(T => [T.trial_id, T.status])), export: x.dir, warnings: x.report.warnings.length });
  }
  print(HELP);
  return null;
}

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error(e instanceof StudyError ? e.message : (e && e.stack) || e); process.exit(1); });

module.exports = { appendChained, retryPlan, applyRetry, deriveStudy, audit, checkChain, trialChain, expectedCalls, readLog, SCHEMA, KINDS, PHASES, RULES, StudyError, freezeSpec, loadStudy, Study, makePackage, renderPackage, mdToHtml, exportStudy, verifyExport, recordVote, recordVotesCsv, humanResults, parseCsv, listFiles, promptSamples, lookupPrompt, makePrompt, soloResearchPrompt, soloIdeasPrompt, soloVotePrompt, soloBuildPrompt, soloReviewPrompt, soloRefinePrompt, soloFinalPrompt, example, main, sha256 };
