// @ts-check
// Study mode (app/study.js) against fake agents (examples/study/fake-agent.js):
// the three conditions, what each call could see, limits and failures, the
// package and its renderer, resume, and the blind export with people's votes.
// No model is called, and no browser is needed.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const S = require('../app/study');

const FAKE = path.join(__dirname, '..', 'examples', 'study', 'fake-agent.js');
const REPORT = { model: '^model: (\\S+)', tokens: '^tokens used: ([\\d,]+)' };
const agent = (id, behaviours = '', extra = {}) => ({ id, label: `Fake ${id}`, fake: true, web: true,
  read: ['node', FAKE, 'read', id, behaviours], research: ['node', FAKE, 'research', id, behaviours], build: ['node', FAKE, 'build', id, behaviours], ...extra });
const BRIEF = 'Find a present for a fictional nine-year-old who likes the outdoors; no screens, about 40 euros.';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'study-test-'));
const fast = { lookup: 0.2, make: 0.2, research: 0.2, ideas: 0.2, vote: 0.2, build: 0.2, review: 0.2, refine: 0.2, final: 0.2 };
let n = 0;
function spec(over = {}) {
  return { study_id: `t-${process.pid}-${++n}`, brief: BRIEF, x: 'x', group: ['x', 'y', 'z'], seed: 'seed-1', minutes: fast,
    agents: { x: { model: 'fake-x-1', report: REPORT, usd_per_mtok: 10 }, y: { model: 'fake-y-1', report: REPORT, usd_per_mtok: 10 }, z: { model: 'fake-z-1', report: REPORT, usd_per_mtok: 10 } },
    solo_process: { ideas: 6, idea_sessions: 2, top: 1, builds: 2, reviews_per_build: 2 },
    group_params: { ideas_per_agent: 2, top: 1 }, limits: { unknown_cost: 'continue' }, ...over };
}
const cat = (b = {}) => ['x', 'y', 'z'].map(id => agent(id, b[id] || '', (b.extra || {})[id]));
async function runStudy(over = {}, behaviours = {}) {
  const out = tmp();
  const f = S.freezeSpec(spec(over), { catalogue: cat(behaviours), out });
  const st = new S.Study(f.dir);
  const R = await st.run();
  return { dir: f.dir, M: f.manifest, R, st };
}
const calls = dir => fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const ends = dir => calls(dir).filter(c => c.type === 'end');
const prompt = (dir, id) => fs.readFileSync(path.join(dir, ends(dir).find(c => c.id === id).prompt_file), 'utf8');

test('three conditions run offline, each with its own steps in order', async () => {
  const { dir, R, M } = await runStudy();
  const T = R.trials;
  expect(Object.values(T).map(t => t.status)).toEqual(['complete', 'complete', 'complete']);
  expect(T['case-1-r1-solo_simple'].phases.map(p => p.phase)).toEqual(['lookup', 'make']);
  expect(T['case-1-r1-solo_process'].phases.map(p => p.phase)).toEqual(['research', 'ideas', 'vote', 'build', 'review', 'refine', 'final']);
  expect(T['case-1-r1-group'].phases.map(p => p.phase)).toEqual(['research', 'ideas', 'vote', 'build', 'review', 'refine', 'final']);
  // Calls: 2; 1+2+1+2+4+2+1 = 13; 7 steps x 3 agents = 21.
  expect([T['case-1-r1-solo_simple'].usage.calls, T['case-1-r1-solo_process'].usage.calls, T['case-1-r1-group'].usage.calls]).toEqual([2, 13, 21]);
  // Only X in the solo conditions; X, Y and Z in the group.
  expect(Object.keys(T['case-1-r1-solo_process'].usage.models)).toEqual(['x']);
  expect(Object.keys(T['case-1-r1-group'].usage.models).sort()).toEqual(['x', 'y', 'z']);
  // Every call: its prompt, reply, hashes, times, model asked and reported, tokens and cost.
  for (const c of ends(dir)) {
    expect(c.status).toBe('ok');
    expect(c.prompt_sha256).toBe(S.sha256(fs.readFileSync(path.join(dir, c.prompt_file), 'utf8')));
    expect(c.output_sha256).toBe(S.sha256(fs.readFileSync(path.join(dir, c.reply_file), 'utf8')));
    expect(c.model_reported).toBe(c.model_requested);
    expect(typeof c.tokens).toBe('number');
    expect(c.session).toMatch(/new process/);
  }
  // The manifest froze every step's prompt, the plan and the rules; nothing secret.
  expect(Object.keys(M.prompts.group)).toEqual(['research', 'ideas', 'vote', 'build', 'review', 'refine', 'final']);
  expect(M.plan).toHaveLength(3);
  expect(M.rules.join(' ')).toMatch(/No substitutions/);
  expect(fs.readFileSync(path.join(dir, 'manifest.sha256'), 'utf8').trim()).toBe(S.sha256(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')));
  // The summary keeps cost and time by condition, and keeps agents' votes apart.
  expect(Object.keys(R.summary.by_condition).sort()).toEqual(['group', 'solo_process', 'solo_simple']);
  expect(R.summary.agents_votes_note).toMatch(/never mixed with people's votes/);
});

test('each call sees only what its step allows', async () => {
  const { dir, R } = await runStudy();
  const E = ends(dir);
  // Solo simple: the making session gets its own look-up notes, and an empty folder.
  expect(prompt(dir, 'case-1-r1-solo_simple/make')).toContain('Notes by x: a shop sells kites');
  expect(E.find(c => c.id === 'case-1-r1-solo_simple/make').visible).toEqual([]);
  expect(E.find(c => c.id === 'case-1-r1-solo_simple/make').inputs).toEqual(['case-1-r1-solo_simple/lookup']);
  // Solo process: idea sessions do not see each other; a reviewer sees one copy of one build, never the builder's reply.
  expect(prompt(dir, 'case-1-r1-solo_process/ideas/2')).not.toContain('x idea 1');
  const rev = E.find(c => c.id === 'case-1-r1-solo_process/review/1-1');
  expect(rev.visible.map(f => f.path).sort()).toEqual(['build-1/README.md', 'build-1/WORKLOG.md', 'build-1/plan.md']);
  expect(prompt(dir, 'case-1-r1-solo_process/review/1-1')).not.toContain('WHAT I BUILT');
  expect(prompt(dir, 'case-1-r1-solo_process/review/1-1')).toMatch(/same model as you/);
  expect(prompt(dir, 'case-1-r1-solo_process/final')).toContain('build-2');
  // Group: a voter never sees its own ideas, a reviewer never its own build, names are taken out.
  const D = R.trials['case-1-r1-group'].decisions;
  for (const id of ['x', 'y', 'z']) {
    expect(D.ballots[id].every(i => !i.startsWith(`${id}-`))).toBe(true);
    expect(D.review_ballots[id]).not.toContain(id);
    expect(D.final_ballots[id]).not.toContain(id);
    expect(E.find(c => c.id === `case-1-r1-group/review/${id}`).visible.every(f => /^build-[12]\//.test(f.path))).toBe(true);
  }
  // Every condition gets the same delivery rules.
  for (const id of ['case-1-r1-solo_simple/make', 'case-1-r1-solo_process/build/1', 'case-1-r1-group/build/x']) expect(prompt(dir, id)).toContain('WHAT TO DELIVER');
});

test('access: declared per agent, differences shown, never called verified without a probe', () => {
  const out = tmp();
  const f = S.freezeSpec(spec(), { catalogue: cat({ extra: { y: { can_run: true }, z: { web: false } } }), out });
  expect(f.manifest.access.verified).toMatch(/not verified/);
  expect(f.manifest.access.equal_declared).toBe(false);
  expect(f.manifest.access.differences.join('\n')).toMatch(/run_commands: X \(x\) false, y true/);
  expect(f.manifest.access.differences.join('\n')).toMatch(/research_web: X \(x\) true, z false/);
  // Unpinned models are named as a difference too.
  const g = S.freezeSpec({ ...spec(), agents: {} }, { catalogue: cat(), out });
  expect(g.manifest.access.differences.join('\n')).toMatch(/no model pinned/);
  // Loosening flags, secrets and a group without X are refused.
  expect(() => S.freezeSpec(spec(), { catalogue: [agent('x', '', { build: ['codex', '--dangerously-bypass-approvals-and-sandbox'] }), agent('y'), agent('z')], out })).toThrow(/refused/);
  expect(() => S.freezeSpec({ ...spec(), api_key: 'sk-abcdefghijklmnopqrstuvwxyz' }, { catalogue: cat(), out })).toThrow(/secret/);
  expect(() => S.freezeSpec({ ...spec(), group: ['y', 'z'] }, { catalogue: cat(), out })).toThrow(/X must be one of the group/);
  // A frozen study is never overwritten.
  const s1 = spec();
  S.freezeSpec(s1, { catalogue: cat(), out });
  expect(() => S.freezeSpec(s1, { catalogue: cat(), out })).toThrow(/already exists/);
});

test('builds live in their own folders, and every version is kept', async () => {
  const { dir, R } = await runStudy();
  const E = ends(dir);
  const folders = E.filter(c => c.mode === 'build').map(c => c.cwd);
  // One folder per build: refine goes back to its own build's folder, nobody else's.
  expect(new Set(folders.filter((_, k) => E.filter(c => c.mode === 'build')[k].phase !== 'refine')).size).toBe(1 + 2 + 3);
  const b = E.find(c => c.id === 'case-1-r1-group/build/y'), r = E.find(c => c.id === 'case-1-r1-group/refine/y');
  expect(r.cwd).toBe(b.cwd);
  expect(r.artifact.before_commit).toBe(b.artifact.after_commit);
  expect(r.artifact.after_commit).not.toBe(b.artifact.after_commit);
  const log = execFileSync('git', ['log', '--format=%s'], { cwd: path.join(dir, b.cwd), encoding: 'utf8' });
  expect(log).toContain('build/y'); expect(log).toContain('refine/y');
  // Copies for reviewers have no git history.
  expect(fs.existsSync(path.join(dir, 'trials', 'case-1-r1-group', 'review', 'x', 'build-1', '.git'))).toBe(false);
  // The package leaves the work notes out, in every condition alike.
  for (const T of Object.values(R.trials)) {
    expect(T.package.files.map(f => f.path)).not.toContain('WORKLOG.md');
    expect(T.package.files.map(f => f.path)).not.toContain('BRAINSTORM.md');
    expect(T.package.schema_ok).toBe(true);
  }
});

test('a cut reply, no reply, a failure or a timeout leave the trial incomplete, and nobody stands in', async () => {
  const { R, dir } = await runStudy({ conditions: ['group', 'solo_simple'] }, { y: 'fail:build', x: 'huge:make' });
  const G = R.trials['case-1-r1-group'];
  expect(G.status).toBe('incomplete');
  expect(G.reasons.join(' ')).toMatch(/build: .*build\/y exit 2/);
  expect(G.phases.map(p => p.phase)).toEqual(['research', 'ideas', 'vote', 'build']);
  expect(G.decisions.final_winner).toBeUndefined();
  expect(ends(dir).filter(c => c.agent === 'y' && c.phase === 'build')).toHaveLength(1);
  const SS = R.trials['case-1-r1-solo_simple'];
  expect(SS.status).toBe('incomplete');
  expect(SS.reasons.join(' ')).toMatch(/truncated|cut/);
  expect(ends(dir).find(c => c.id === 'case-1-r1-solo_simple/make').truncated).toBe(true);

  const r2 = await runStudy({ conditions: ['solo_process'] }, { x: 'empty:vote' });
  expect(r2.R.trials['case-1-r1-solo_process'].reasons.join(' ')).toMatch(/vote: .*empty reply/);
  const r3 = await runStudy({ conditions: ['solo_process'] }, { x: 'garbled:vote' });
  expect(r3.R.trials['case-1-r1-solo_process'].reasons.join(' ')).toMatch(/vote: no score could be read/);
  const r4 = await runStudy({ conditions: ['solo_simple'], minutes: { ...fast, make: 0.02 } }, { x: 'slow:make' });
  expect(r4.R.trials['case-1-r1-solo_simple'].reasons.join(' ')).toMatch(/timed out/);
});

test('retries only as declared, each attempt recorded', async () => {
  const { dir, R } = await runStudy({ conditions: ['solo_simple'], limits: { retries: 1, unknown_cost: 'continue' } }, { x: 'fail:lookup' });
  expect(R.trials['case-1-r1-solo_simple'].status).toBe('incomplete');
  const all = calls(dir).filter(c => String(c.id).startsWith('case-1-r1-solo_simple/lookup'));
  expect(all.filter(c => c.type === 'start')).toHaveLength(2);
  expect(all.find(c => c.type === 'attempt-end').attempt).toBe(1);
  expect(all.find(c => c.type === 'end').attempt).toBe(2);
});

test('limits: calls, and unknown costs with a money cap, stop before the next call', async () => {
  const a = await runStudy({ conditions: ['group'], limits: { max_calls_per_trial: 4, unknown_cost: 'continue' } });
  expect(a.R.trials['case-1-r1-group'].reasons.join(' ')).toMatch(/budget: the trial reached max_calls_per_trial/);
  expect(a.R.trials['case-1-r1-group'].usage.calls).toBe(4);
  // z prints no tokens, so its cost is unknown; with max_usd and "stop", nothing starts after it.
  const b = await runStudy({ conditions: ['group'], limits: { max_usd: 5, unknown_cost: 'stop', parallel: false },
    agents: { x: { model: 'fake-x-1', report: REPORT, usd_per_mtok: 10 }, y: { model: 'fake-y-1', report: REPORT, usd_per_mtok: 10 }, z: { model: 'fake-z-1', report: { model: REPORT.model } } } });
  const T = b.R.trials['case-1-r1-group'];
  expect(T.status).toBe('incomplete');
  expect(T.reasons.join(' ')).toMatch(/a cost is unknown/);
  expect(T.usage.usd_unknown_calls).toBe(1);
  expect(ends(b.dir).find(c => c.status === 'not_started').made).toBe(false);
  // Known spending past the cap also stops.
  const c = await runStudy({ conditions: ['solo_process'], limits: { max_usd: 0.03, unknown_cost: 'stop', parallel: false } });
  expect(c.R.trials['case-1-r1-solo_process'].reasons.join(' ')).toMatch(/would pass max_usd/);
});

test('ties follow the rule fixed in advance', async () => {
  const a = await runStudy({ conditions: ['solo_process'] }, { x: 'tie:final' });
  expect(a.R.trials['case-1-r1-solo_process'].decisions.final).toMatchObject({ tie: true, how: /seeded/ });
  const b = await runStudy({ conditions: ['solo_process'], solo_process: { ideas: 6, idea_sessions: 2, top: 1, builds: 2, reviews_per_build: 1, tie: 'incomplete' } }, { x: 'tie:final' });
  expect(b.R.trials['case-1-r1-solo_process'].status).toBe('incomplete');
  expect(b.R.trials['case-1-r1-solo_process'].reasons.join(' ')).toMatch(/tie rule is "incomplete"/);
});

test('resume: what returned is reused, an interrupted call is not quietly made again', async () => {
  const { dir } = await runStudy({ conditions: ['solo_process'] });
  const before = calls(dir).filter(c => c.type === 'start').length;
  // Pretend the study stopped during the last call: its end is lost, the trial still running.
  const lines = fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean);
  const lastEnd = lines.map(l => JSON.parse(l)).filter(c => c.type === 'end').pop();
  fs.writeFileSync(path.join(dir, 'calls.jsonl'), lines.filter(l => JSON.parse(l) !== lastEnd && !(JSON.parse(l).type === 'end' && JSON.parse(l).id === lastEnd.id)).join('\n') + '\n');
  const res = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
  res.trials['case-1-r1-solo_process'].status = 'running';
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(res));
  const R = await new S.Study(dir).run();
  expect(calls(dir).filter(c => c.type === 'start').length).toBe(before);
  expect(R.trials['case-1-r1-solo_process'].status).toBe('incomplete');
  expect(ends(dir).find(c => c.id === lastEnd.id).status).toBe('interrupted');
  // With "rerun" fixed in advance, the same situation makes the call again, as attempt 2.
  const two = await runStudy({ conditions: ['solo_simple'], limits: { resume_interrupted: 'rerun', unknown_cost: 'continue' } });
  const l2 = fs.readFileSync(path.join(two.dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean);
  fs.writeFileSync(path.join(two.dir, 'calls.jsonl'), l2.slice(0, -1).join('\n') + '\n');
  execFileSync('git', ['reset', '-q', '--hard', 'HEAD~1'], { cwd: path.join(two.dir, 'trials', 'case-1-r1-solo_simple', 'work', 'make') });
  const r2 = JSON.parse(fs.readFileSync(path.join(two.dir, 'results.json'), 'utf8'));
  r2.trials['case-1-r1-solo_simple'].status = 'running';
  fs.writeFileSync(path.join(two.dir, 'results.json'), JSON.stringify(r2));
  const R2 = await new S.Study(two.dir).run();
  expect(R2.trials['case-1-r1-solo_simple'].status).toBe('complete');
  expect(ends(two.dir).find(c => c.id === 'case-1-r1-solo_simple/make').attempt).toBe(2);
  // A manifest changed after freezing is refused.
  fs.appendFileSync(path.join(dir, 'manifest.json'), ' ');
  expect(() => new S.Study(dir)).toThrow(/changed after freezing/);
});

test('real agents need --real', async () => {
  const out = tmp();
  const f = S.freezeSpec(spec(), { catalogue: cat({ extra: { z: { fake: false } } }), out });
  expect(f.manifest.real_calls).toBe(true);
  await expect(new S.Study(f.dir).run()).rejects.toThrow(/--real/);
});

test('the package: schema problems are flagged, links and odd files are not copied, pages are never run', async () => {
  const { R } = await runStudy({ conditions: ['solo_simple'] }, { x: 'noreadme,html,symlink,oddname' });
  const P = R.trials['case-1-r1-solo_simple'].package;
  expect(P.schema_ok).toBe(false);
  expect(P.violations.join('\n')).toMatch(/no README\.md/);
  expect(P.violations.join('\n')).toMatch(/hosts-link: a link; not copied/);
  expect(P.violations.join('\n')).toMatch(/unusual file name/);
  expect(P.render_errors.join('\n')).toMatch(/not run by this page: page\.html/);
  // The renderer: text only, no script, links only to the package's own files.
  const html = S.mdToHtml('# Hi\n\n<script>alert(1)</script> [ok](plan.md) [out](https://x.example) [up](../secret)', 'A/', new Set(['plan.md']));
  expect(html).toContain('&lt;script&gt;');
  expect(html).toContain('<a href="A/plan.md">ok</a>');
  expect(html).not.toContain('href="https');
  expect(html).not.toContain('href="A/../');
});

test('export: blind, counterbalanced, checked, and people\'s votes unblinded only from the key', async () => {
  const { dir } = await runStudy();
  const x = S.exportStudy(dir, { forms: 2, seed: 'e1' });
  const pub = path.join(x.dir, 'public'), priv = path.join(x.dir, 'private');
  expect(fs.statSync(priv).mode & 0o777).toBe(0o700);
  expect(fs.statSync(path.join(priv, 'key.json')).mode & 0o777).toBe(0o600);
  expect(fs.existsSync(path.join(pub, 'key.json'))).toBe(false);
  // Nothing in the public side's own files or names says which condition is which.
  const files = S.listFiles(pub);
  for (const f of files) expect(f.path).not.toMatch(/solo|group|simple|process|case-1/);
  for (const f of files.filter(f => /^(README\.txt|form-[^/]+\/(form\.json|ballot\.csv))$/.test(f.path))) expect(fs.readFileSync(path.join(pub, f.path), 'utf8')).not.toMatch(/solo|group|simple_|process|condition|fake-/i);
  expect(S.verifyExport(x.dir).errors).toEqual([]);
  // Two pairs per case; positions flip between the two forms.
  const key = x.key, forms = Object.values(key.forms);
  expect(forms[0].items.map(i => i.pair.join('/')).sort()).toEqual(['solo_process/group', 'solo_simple/group']);
  for (const it of forms[0].items) {
    const other = forms[1].items.find(i => i.item === it.item);
    expect(other.A.condition).toBe(it.B.condition);
  }
  // The group's package is in both pairs: recorded, and raters are told a package can repeat.
  expect(key.repeated_packages).toEqual([expect.objectContaining({ trial: 'case-1-r1-group', appearances: 4 })]);
  expect(fs.readFileSync(path.join(pub, 'README.txt'), 'utf8')).toMatch(/same package can appear in more than one item/);
  // Dates are all the same.
  for (const f of files) expect(fs.statSync(path.join(pub, f.path)).mtime.toISOString()).toBe('2000-01-01T00:00:00.000Z');
  // A file changed after export is caught.
  const some = files.find(f => /\/A\/plan\.md$/.test(f.path));
  fs.appendFileSync(path.join(pub, some.path), 'changed');
  expect(S.verifyExport(x.dir).errors.join('\n')).toMatch(/changed since export/);
  // Votes: A, B or indifferent, from a code, never a name; unblinded only in results.
  const [f0] = Object.keys(key.forms);
  const [i0, i1] = key.forms[f0].items;
  S.recordVote(x.dir, { rater: 'r1', form: f0, item: i0.item, choice: 'a', comment: 'clearer' });
  S.recordVote(x.dir, { rater: 'r1', form: f0, item: i1.item, choice: 'indifferent' });
  expect(() => S.recordVote(x.dir, { rater: 'Jane Doe', form: f0, item: i0.item, choice: 'A' })).toThrow(/never a name/);
  expect(() => S.recordVote(x.dir, { rater: 'r1', form: f0, item: i0.item, choice: 'maybe' })).toThrow(/A, B or indifferent/);
  const csv = path.join(tmp(), 'votes.csv');
  fs.writeFileSync(csv, `rater,form,item,choice,comment\nr2,${f0},${i0.item},B,"long, with a comma"\nr2,${f0},${i1.item},,\n`);
  expect(S.recordVotesCsv(x.dir, csv)).toEqual({ recorded: 1, left_blank: [i1.item] });
  const H = S.humanResults(x.dir);
  expect(H.counted).toBe(3);
  const row = H.rows.find(r => r.rater === 'r1' && r.item === i0.item);
  expect(row.chose_condition).toBe(i0.A.condition);
  expect(H.rows.find(r => r.rater === 'r2').comment).toBe('long, with a comma');
  expect(H.note).toMatch(/not independent/);
});

test('export refuses when nothing is comparable, a package was changed, or a home folder leaks', async () => {
  const a = await runStudy({ conditions: ['solo_simple', 'group'] }, { y: 'fail:review' });
  expect(() => S.exportStudy(a.dir)).toThrow(/nothing to export/);
  const b = await runStudy({ conditions: ['solo_simple', 'group'] });
  fs.appendFileSync(path.join(b.dir, 'trials', 'case-1-r1-group', 'package', 'plan.md'), 'edited');
  expect(() => S.exportStudy(b.dir)).toThrow(/integrity/);
  const c = await runStudy({ conditions: ['solo_simple', 'group'] }, { x: 'leak' });
  expect(() => S.exportStudy(c.dir)).toThrow(/home folder path/);
  const r = S.exportStudy(c.dir, { redact: true });
  expect(r.report.errors).toEqual([]);
  expect(r.key.redactions.length).toBeGreaterThan(0);
  const readme = S.listFiles(path.join(r.dir, 'public')).find(f => /\/README\.md$/.test(f.path) && /an agent/.test(fs.readFileSync(path.join(r.dir, 'public', f.path), 'utf8')));
  expect(readme).toBeTruthy();
  expect(S.verifyExport(r.dir).errors).toEqual([]);
});

test('the fictional example runs offline from the command line', async () => {
  const out = tmp();
  const log = [];
  const orig = console.log;
  console.log = s => log.push(s);
  try { await S.main(['example', '--out', out]); } finally { console.log = orig; }
  const res = JSON.parse(log.join('\n'));
  expect(Object.values(res.trials)).toEqual(['complete', 'complete', 'complete']);
  expect(fs.existsSync(path.join(res.export, 'public', 'README.txt'))).toBe(true);
});

// ---- Retrying a failed call, only by a person's decision (the lab's 429 at refine) ----

const G = 'case-1-r1-group';
const raw = dir => fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8');
const starts = dir => calls(dir).filter(c => c.type === 'start');

test('a 429 at refine: preview, authorised retry, later steps run, nothing earlier is made again', async () => {
  const { dir, R } = await runStudy({ conditions: ['solo_simple', 'group'] }, { z: 'once429:refine' });
  const failed = `${G}/refine/z`;
  expect(R.trials[G].status).toBe('incomplete');
  const f1 = ends(dir).find(c => c.id === failed);
  expect(f1.status).toBe('failed');
  // Running again does not retry by itself: the failure stays the answer.
  const n0 = starts(dir).length;
  expect((await new S.Study(dir).run()).trials[G].status).toBe('incomplete');
  expect(starts(dir).length).toBe(n0);
  // Preview: no call, no file changed; the whole plan, what is reused, retried and still to run.
  const before = raw(dir), resBefore = fs.readFileSync(path.join(dir, 'results.json'), 'utf8');
  const plan = S.retryPlan(dir, failed);
  expect(plan.errors).toEqual([]);
  expect(raw(dir)).toBe(before);
  expect(fs.readFileSync(path.join(dir, 'results.json'), 'utf8')).toBe(resBefore);
  expect(fs.existsSync(path.join(dir, 'retries.jsonl'))).toBe(false);
  const state = Object.fromEntries(plan.steps.flatMap(s => s.calls.map(c => [c.id.slice(G.length + 1), c.state])));
  expect(state).toMatchObject({ 'research/x': 'reuse', 'build/z': 'reuse', 'review/y': 'reuse', 'refine/x': 'reuse', 'refine/z': 'retry', 'final/x': 'to run', 'final/z': 'to run' });
  expect(plan.call).toMatchObject({ id: failed, attempt: 1, status: 'failed' });
  expect(plan.call.stderr_tail).toMatch(/RESOURCE_EXHAUSTED/);
  expect(plan.budget.calls_made_in_trial).toBe(18);
  // The CLI preview says nothing was done.
  const log = []; const orig = console.log; console.log = s => log.push(s);
  try { await S.main(['retry', dir, '--call', failed]); } finally { console.log = orig; }
  expect(JSON.parse(log.join('\n')).preview).toMatch(/no call was made/);
  expect(raw(dir)).toBe(before);
  // Authorising needs a code (never a name) and a reason; it makes no call.
  expect(() => S.applyRetry(dir, failed, { by: 'Jane Doe', reason: '429' })).toThrow(/never a name/);
  expect(() => S.applyRetry(dir, failed, { by: 'lab1', reason: ' ' })).toThrow(/--reason/);
  const a = S.applyRetry(dir, failed, { by: 'lab1', reason: 'provider quota error 429; quota reset' });
  expect(raw(dir)).toBe(before);
  expect(a.authorised).toMatchObject({ call: failed, for_attempt: 1, failed_status: 'failed', by: 'lab1' });
  // Asking twice is refused.
  expect(() => S.applyRetry(dir, failed, { by: 'lab1', reason: 'again' })).toThrow(/already authorised/);
  // The run: one new attempt of refine/z, then the final vote; nothing else is made again.
  const R2 = await new S.Study(dir).run();
  expect(R2.trials[G].status).toBe('complete');
  expect(R2.trials[G].retries).toEqual([a.authorised.id]);
  const newStarts = starts(dir).slice(n0).map(s => `${s.id.slice(G.length + 1)}#${s.attempt}`);
  expect(newStarts.sort()).toEqual(['final/x#1', 'final/y#1', 'final/z#1', 'refine/z#2']);
  // The log is only added to: the earlier lines are there, byte for byte, the failed attempt included.
  expect(raw(dir).startsWith(before)).toBe(true);
  const att = calls(dir).filter(c => c.id === failed && c.type === 'end');
  expect(att.map(c => [c.attempt, c.status])).toEqual([[1, 'failed'], [2, 'ok']]);
  expect(att[1].retry_of).toMatchObject({ attempt: 1, status: 'failed', authorised: a.authorised.id, by: 'lab1', reason: /429/ });
  expect(att[1]).toMatchObject({ model_requested: 'fake-z-1', model_reported: 'fake-z-1' });
  expect(typeof att[1].tokens).toBe('number');
  expect(att[1].started && att[1].ended).toBeTruthy();
  // Every attempt counts: 18 + 1 + 3 calls in the trial.
  expect(R2.trials[G].usage.calls).toBe(22);
  expect(S.audit(dir).errors).toEqual([]);
  // A call that has now succeeded cannot be retried.
  expect(() => S.applyRetry(dir, failed, { by: 'lab1', reason: 'again' })).toThrow(/succeeded \(attempt 2\)/);
  // The export: the key holds the chain of accepted versions, with the failed attempt apart.
  const x = S.exportStudy(dir, { seed: 'r1' });
  expect(x.key.chains[G].accepted.find(c => c.id === failed)).toMatchObject({ attempt: 2, retry_of: expect.objectContaining({ attempt: 1 }) });
  expect(x.key.chains[G].failed_attempts).toEqual([expect.objectContaining({ id: failed, attempt: 1, status: 'failed' })]);
  expect(S.verifyExport(x.dir).errors).toEqual([]);
  for (const f of S.listFiles(path.join(x.dir, 'public'))) expect(f.path).not.toMatch(/group|solo/);
});

test('a crash during the retry is recorded as interrupted, and only a new authorisation tries again', async () => {
  const { dir } = await runStudy({ conditions: ['group'] }, { z: 'once429:refine' });
  const failed = `${G}/refine/z`;
  const a = S.applyRetry(dir, failed, { by: 'lab1', reason: '429' });
  // The process dies right after attempt 2 started: a start line, no end.
  const f1 = ends(dir).find(c => c.id === failed);
  S.appendChained(path.join(dir, 'calls.jsonl'), { type: 'start', id: failed, attempt: 2, phase: 'refine', agent: 'z', mode: 'build', prompt_sha256: f1.prompt_sha256, retry_of: { attempt: 1, authorised: a.authorised.id }, t: new Date().toISOString() });
  expect(S.retryPlan(dir, failed).errors.join('\n')).toMatch(/started and never finished/);
  const n0 = starts(dir).length;
  const R = await new S.Study(dir).run();
  expect(R.trials[G].status).toBe('incomplete');
  expect(starts(dir).length).toBe(n0);
  expect(ends(dir).filter(c => c.id === failed).pop()).toMatchObject({ attempt: 2, status: 'interrupted' });
  // Running again still makes no call.
  await new S.Study(dir).run();
  expect(starts(dir).length).toBe(n0);
  // A new authorisation, for attempt 2, gives attempt 3.
  const b = S.applyRetry(dir, failed, { by: 'lab1', reason: 'crash during the retry' });
  expect(b.authorised.for_attempt).toBe(2);
  expect((await new S.Study(dir).run()).trials[G].status).toBe('complete');
  expect(calls(dir).filter(c => c.id === failed && c.type === 'end').map(c => [c.attempt, c.status])).toEqual([[1, 'failed'], [2, 'interrupted'], [3, 'ok']]);
  expect(S.audit(dir).errors).toEqual([]);
  expect(S.readLog(path.join(dir, 'retries.jsonl')).map(r => r.for_attempt)).toEqual([1, 2]);
  expect(S.readLog(path.join(dir, 'trial-history.jsonl'))).toHaveLength(2);
});

test('a failed build that left files: refused until --restore, which keeps them on a branch', async () => {
  const { dir } = await runStudy({ conditions: ['group'] }, { z: 'partial429:refine' });
  const failed = `${G}/refine/z`;
  const f1 = ends(dir).find(c => c.id === failed);
  expect(f1.artifact.changed).toBe(true);
  const folder = path.join(dir, f1.cwd);
  expect(execFileSync('git', ['show', '--name-only', '--format=', f1.artifact.after_commit], { cwd: folder, encoding: 'utf8' })).toMatch(/partial\.md/);
  expect(S.retryPlan(dir, failed).errors.join('\n')).toMatch(/changed files .* add --restore/s);
  const p = S.retryPlan(dir, failed, { restore: true });
  expect(p.errors).toEqual([]);
  expect(p.folder.restore.back_to).toBe(f1.artifact.before_commit);
  // Something else in the folder: refused, with or without --restore, and nothing overwritten.
  fs.writeFileSync(path.join(folder, 'stray.txt'), 'by hand');
  expect(S.retryPlan(dir, failed, { restore: true }).errors.join('\n')).toMatch(/changes no call recorded[\s\S]*stray\.txt/);
  expect(() => S.applyRetry(dir, failed, { by: 'lab1', reason: '429', restore: true })).toThrow(/retry refused/);
  expect(fs.readFileSync(path.join(folder, 'stray.txt'), 'utf8')).toBe('by hand');
  fs.unlinkSync(path.join(folder, 'stray.txt'));
  const a = S.applyRetry(dir, failed, { by: 'lab1', reason: '429', restore: true });
  expect(a.authorised.restored).toMatchObject({ partial_commit: f1.artifact.after_commit, back_to: f1.artifact.before_commit });
  const git = (...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim();
  expect(git('rev-parse', 'HEAD')).toBe(f1.artifact.before_commit);
  expect(git('rev-parse', a.authorised.restored.kept_on_branch)).toBe(f1.artifact.after_commit);
  expect((await new S.Study(dir).run()).trials[G].status).toBe('complete');
  expect(fs.existsSync(path.join(folder, 'partial.md'))).toBe(false);
  expect(S.audit(dir).errors).toEqual([]);
});

test('retry refused: a reused reply changed, a version missing, a prompt that changed', async () => {
  const one = await runStudy({ conditions: ['group'] }, { z: 'once429:refine' });
  const failed = `${G}/refine/z`;
  const rev = ends(one.dir).find(c => c.id === `${G}/review/x`);
  fs.appendFileSync(path.join(one.dir, rev.reply_file), 'edited');
  expect(S.retryPlan(one.dir, failed).errors.join('\n')).toMatch(/review\/x: its saved reply is missing or changed/);
  expect(S.audit(one.dir).errors.join('\n')).toMatch(/review\/x attempt 1: reply file missing or changed/);
  // A build folder that lost its history.
  const two = await runStudy({ conditions: ['group'] }, { z: 'once429:refine' });
  const bx = ends(two.dir).find(c => c.id === `${G}/build/x`);
  fs.rmSync(path.join(two.dir, bx.cwd, '.git'), { recursive: true, force: true });
  expect(S.retryPlan(two.dir, failed).errors.join('\n')).toMatch(/build\/x: the version it recorded .* is not in/);
  // A prompt that would differ from the one recorded (here: forced; in practice, new app code).
  const three = await runStudy({ conditions: ['group'] }, { z: 'once429:refine' });
  S.applyRetry(three.dir, failed, { by: 'lab1', reason: '429' });
  const before = raw(three.dir);
  const orig = S.Study.prototype.call;
  S.Study.prototype.call = function (T, o) { return orig.call(this, T, o.id === 'refine/z' ? { ...o, prompt: o.prompt + '\nchanged' } : o); };
  try { await expect(new S.Study(three.dir).run()).rejects.toThrow(/something it depends on changed/); } finally { S.Study.prototype.call = orig; }
  expect(raw(three.dir)).toBe(before);
});

test('retry refused by the limits, every attempt counted; an unknown cost is never zero', async () => {
  const a = await runStudy({ conditions: ['group'], limits: { max_calls_per_trial: 18, unknown_cost: 'continue' } }, { z: 'once429:refine' });
  expect(S.retryPlan(a.dir, `${G}/refine/z`).errors.join('\n')).toMatch(/made 18 calls, its max_calls_per_trial is 18/);
  const b = await runStudy({ conditions: ['group'], limits: { max_calls_per_trial: 20, unknown_cost: 'continue' } }, { z: 'once429:refine' });
  const pb = S.retryPlan(b.dir, `${G}/refine/z`);
  expect(pb.errors).toEqual([]);
  expect(pb.warnings.join('\n')).toMatch(/18 calls made \+ at least 4 to go > max_calls_per_trial 20/);
  // The failed call printed no token count: its cost is unknown. With a money cap and the rule "stop", no retry.
  const c = await runStudy({ conditions: ['group'], limits: { max_usd: 5, unknown_cost: 'stop' } }, { z: 'notokens:refine,once429:refine' });
  expect(ends(c.dir).find(e => e.id === `${G}/refine/z`).usd).toBe('unknown');
  expect(S.retryPlan(c.dir, `${G}/refine/z`).errors.join('\n')).toMatch(/unknown cost, and the frozen rule with max_usd is to stop/);
  expect(() => S.applyRetry(c.dir, `${G}/refine/z`, { by: 'lab1', reason: '429' })).toThrow(/retry refused/);
  // With "continue", allowed, and the preview says the cost is not counted as zero.
  const d = await runStudy({ conditions: ['group'], limits: { max_usd: 5, unknown_cost: 'continue' } }, { z: 'notokens:refine,once429:refine' });
  const pd = S.retryPlan(d.dir, `${G}/refine/z`);
  expect(pd.errors).toEqual([]);
  expect(pd.warnings.join('\n')).toMatch(/unknown cost; they are not counted as zero/);
  expect(pd.budget.calls_with_unknown_cost).toBe(1);
  // A changed manifest stops everything.
  fs.appendFileSync(path.join(d.dir, 'manifest.json'), ' ');
  expect(() => S.retryPlan(d.dir, `${G}/refine/z`)).toThrow(/changed after freezing/);
  expect(S.audit(d.dir).errors.join('\n')).toMatch(/changed after freezing/);
});

test('a change of configuration is a derived study, with where it comes from and what changed', async () => {
  const { dir, M } = await runStudy({ conditions: ['group'] }, { z: 'once429:refine' });
  const out = tmp();
  const s = spec({ conditions: ['group'] });
  s.agents.z = { ...s.agents.z, model: 'fake-z-2' };
  expect(() => S.deriveStudy(dir, { ...s, study_id: M.study_id }, { catalogue: cat(), out })).toThrow(/its own study_id/);
  const f = S.deriveStudy(dir, s, { catalogue: cat(), out });
  expect(f.manifest.derived_from).toMatchObject({ study_id: M.study_id, manifest_sha256: fs.readFileSync(path.join(dir, 'manifest.sha256'), 'utf8').trim(), changed: ['agents'] });
  expect(f.manifest.derived_from.note).toMatch(/not a replica/);
  expect(fs.existsSync(path.join(f.dir, 'calls.jsonl'))).toBe(false);
});

test('an incomplete study is not exported, unless --partial; the logs show any edit', async () => {
  const { dir } = await runStudy({ compare: [['solo_simple', 'solo_process'], ['solo_simple', 'group']] }, { z: 'once429:refine' });
  expect(() => S.exportStudy(dir)).toThrow(/not complete, so nothing is exported[\s\S]*solo_simple vs group/);
  const x = S.exportStudy(dir, { partial: true, seed: 'p' });
  expect(x.key.partial).toBe(true);
  expect(x.key.excluded).toEqual([expect.objectContaining({ compare: ['solo_simple', 'group'] })]);
  expect(Object.keys(x.key.chains).sort()).toEqual(['case-1-r1-solo_process', 'case-1-r1-solo_simple']);
  expect(S.verifyExport(x.dir).errors).toEqual([]);
  // Changing, removing or inserting a log line shows.
  expect(S.audit(dir).errors).toEqual([]);
  const file = path.join(dir, 'calls.jsonl');
  const lines = raw(dir).split('\n').filter(Boolean);
  fs.writeFileSync(file, [...lines.slice(0, 4), JSON.stringify({ ...JSON.parse(lines[4]), t: 'earlier' }), ...lines.slice(5)].join('\n') + '\n');
  expect(S.audit(dir).errors.join('\n')).toMatch(/line 6: does not follow/);
  fs.writeFileSync(file, [...lines.slice(0, 4), ...lines.slice(5)].join('\n') + '\n');
  expect(S.audit(dir).errors.join('\n')).toMatch(/line 5: does not follow/);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  expect(S.audit(dir).errors).toEqual([]);
});
