// @ts-check
// The brainstorm app (app/) against fake agents: the guards on the
// server, the agent catalogue's permission checks, and a whole run driven from
// the page (ideas, anonymous vote, a branch each). No model is called.
const { test, expect } = require('@playwright/test');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadAgents, commandFor, resolveContext, ideasPrompt, notesFor, parseCriteriaScores, adjust, wordsOf, setHuman, FORMAT } = require('../app/engine');

const FAKE = path.join(__dirname, 'fixtures', 'brainstorm', 'fake.js');
const PORT = 8796;
const BASE = `http://127.0.0.1:${PORT}`;
let server, key, home, out, ctx;

const fake = id => ({ id, label: `Agent ${id.toUpperCase()}`, read: ['node', FAKE, 'read', id], research: ['node', FAKE, 'research', id], web: true, build: ['node', FAKE, 'build', id] });

test.beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'brainstorm-home-'));
  out = path.join(home, 'runs');
  ctx = path.join(home, 'context');
  fs.mkdirSync(ctx);
  fs.writeFileSync(path.join(ctx, 'notes.md'), 'some notes\n');
  fs.writeFileSync(path.join(home, 'agents.json'), JSON.stringify({ agents: [fake('a'), { ...fake('b'), clean_home: true }, fake('c'), fake('bad'), { id: 'gone', read: ['no-such-agent-binary'], build: ['no-such-agent-binary'] }] }));
  server = spawn('node', [path.join(__dirname, '..', 'app', 'server.js')], {
    env: { ...process.env, BRAINSTORM_INSTRUCTIONS: path.join(home, 'instr'), BRAINSTORM_PORT: String(PORT), BRAINSTORM_OUT: out, BRAINSTORM_AGENTS: path.join(home, 'agents.json'), BRAINSTORM_HOME: home },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  key = await new Promise((resolve, reject) => {
    server.stdout.on('data', d => { const m = /#k=(\w+)/.exec(String(d)); if (m) resolve(m[1]); });
    server.on('exit', code => reject(new Error(`server exited ${code}`)));
  });
});

test.afterAll(() => { if (server) server.kill(); });

const api = (p, opts = {}) => fetch(BASE + p, { ...opts, headers: { 'X-Brainstorm-Key': key, 'Content-Type': 'application/json', ...(opts.headers || {}) } });

// The page: the form's "Customize run" panel (everything past problem, context and agents),
// the run's views (Now, Your turn, Result, Steps), and one step's detail in Steps.
const customize = async page => { const d = page.locator('details.custom'); if (await d.getAttribute('open') === null) await d.locator('summary').click(); };
const helpWrite = async page => { const d = page.locator('details.helpwrite'); if (await d.getAttribute('open') === null) await d.locator('summary').click(); };
const tab = (page, v) => page.locator(`[data-f="tab:${v}"]`).click();
const step = async (page, n) => { await tab(page, 'steps'); await page.locator(`[data-f="step:${n}"]`).click(); };

test('the server wants its key, its own host and origin, and serves run files only from inside the run', async () => {
  expect((await fetch(`${BASE}/api/agents`)).status).toBe(401);
  expect((await fetch(`${BASE}/api/agents`, { headers: { 'X-Brainstorm-Key': 'x'.repeat(48) } })).status).toBe(401);
  expect((await api('/api/runs', { method: 'POST', body: '{}', headers: { Origin: 'https://evil.example' } })).status).toBe(403);
  const page = await fetch(`${BASE}/`);
  expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
  expect(page.headers.get('x-frame-options')).toBe('DENY');
  const agents = await (await api('/api/agents')).json();
  expect(agents.agents.map(a => [a.id, a.available])).toEqual([['a', true], ['b', true], ['c', true], ['bad', true], ['gone', false]]);
  const bad = async body => (await (await api('/api/runs', { method: 'POST', body: JSON.stringify(body) })).json()).error;
  expect(await bad({ problem: '', agents: ['a', 'b'] })).toMatch(/problem/);
  expect(await bad({ problem: 'x', agents: ['a'] })).toMatch(/two agents/);
  expect(await bad({ problem: 'x', agents: ['a', 'gone'] })).toMatch(/Not installed/);
  expect(await bad({ problem: 'x', agents: ['a', 'b'], context: path.join(home, 'nope') })).toMatch(/no folder/);
});

test('the catalogue refuses loosening flags, drops an empty model, and the real one keeps agents to files', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bs-cat-')), 'a.json');
  fs.writeFileSync(f, JSON.stringify({ agents: [{ id: 'x', read: ['codex', 'exec', '--dangerously-bypass-approvals-and-sandbox'], build: ['codex'] }] }));
  expect(() => loadAgents(f)).toThrow(/refused/);
  fs.writeFileSync(f, JSON.stringify({ agents: [{ id: 'x', read: ['vibe', '--enabled-tools', 'bash'], build: ['vibe'] }] }));
  expect(() => loadAgents(f)).toThrow(/refused|shell/);
  const real = loadAgents(path.join(__dirname, '..', 'app', 'agents.json'));
  expect(real.map(a => a.id)).toEqual(['claude', 'codex', 'gemini', 'mistral']);
  const claude = real.find(a => a.id === 'claude');
  expect(claude.read.join(' ')).toContain('--tools Read,Glob,Grep --permission-mode dontAsk');
  expect(claude.build.join(' ')).toContain('--tools Read,Edit,Write,Glob,Grep --permission-mode acceptEdits');
  for (const a of real) for (const m of ['read', 'build']) expect(a[m]).not.toContain('--allowedTools');
  expect(commandFor({ ...real.find(a => a.id === 'codex'), model: '' }, 'read')).not.toContain('-m');
  expect(commandFor({ ...real.find(a => a.id === 'codex'), model: 'm1' }, 'build').join(' ')).toContain('-s workspace-write --skip-git-repo-check --ignore-user-config --ignore-rules -c sandbox_workspace_write.network_access=false -m m1');
  expect(commandFor({ ...real.find(a => a.id === 'mistral'), model: '' }, 'build').join(' ')).toContain('--max-price 2');
  // Research: read-only plus the web, nothing else; an agent without a research command researches with its read command.
  expect(claude.research.join(' ')).toContain('--tools Read,Glob,Grep,WebSearch,WebFetch --permission-mode dontAsk');
  for (const a of real.filter(x => x.research)) expect(a.research.join(' ')).not.toMatch(/Edit|Write\b|Bash|write_file\(\*\)"\]|workspace-write|command\(\*\)"?,?"?\]?"allow/);
  expect(real.find(a => a.id === 'codex').research).toContain('read-only');
  expect(JSON.parse(real.find(a => a.id === 'gemini').research[real.find(a => a.id === 'gemini').research.indexOf('--settings') + 1]).permissions.deny).toEqual(expect.arrayContaining(['write_file(*)', 'command(*)', 'execute_url(*)', 'download_url(*)']));
  expect(commandFor({ ...real.find(a => a.id === 'mistral'), model: '' }, 'research')).toEqual(commandFor({ ...real.find(a => a.id === 'mistral'), model: '' }, 'read'));
  expect(resolveContext('')).toEqual({ kind: 'none', src: '' });
  expect(resolveContext('https://github.com/o/r').kind).toBe('git');
  expect(ideasPrompt({ agents: [{}, {}], problem: 'P?', context: '', ideas_per_agent: 1, top: 1 })).toContain('Propose exactly 1 distinct idea.');
});

test('a whole brainstorm from the page: ideas, anonymous vote, every agent builds the winners in its own branch', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto(`${BASE}/#k=${key}`);
  await page.fill('#problem', 'How could a small team share one agent?');
  await page.fill('#context', ctx);
  await page.locator('.agent', { hasText: 'Agent C' }).locator('input').uncheck();
  await page.locator('.agent', { hasText: 'bad' }).locator('input').uncheck();
  // The advanced settings wait in one closed panel, which lists what differs from the defaults.
  await expect(page.locator('details.custom')).not.toHaveAttribute('open', '');
  await expect(page.locator('#ideas')).toBeHidden();
  await customize(page);
  await page.fill('#ideas', '2');
  await page.fill('#top', '2');
  await page.selectOption('#research', 'shared');
  await expect(page.locator('details.custom .chip')).toContainText(['research, shared', '2 ideas each']);
  await page.getByRole('button', { name: 'Start' }).click();
  // At the end the page turns to the Result by itself, and Now is gone.
  await expect(page.locator('.ph.past', { hasText: /^\W*Done/ })).toBeVisible({ timeout: 60000 });
  await expect(page.locator('[data-f="tab:result"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-f="tab:now"]')).toHaveCount(0);
  await expect(page.locator('#sec-results')).toBeVisible();
  // Steps: one step's detail at a time.
  await step(page, 'ideas');
  await expect(page.locator('.idea b').first()).toContainText('(read notes.md)');
  await expect(page.locator('#sec-vote')).toHaveCount(0);
  await step(page, 'research');
  await expect(page.locator('h2', { hasText: 'Research' })).toBeVisible();
  await expect(page.locator('summary', { hasText: '2 findings' })).toHaveCount(2);
  // a idea 2 and b idea 2 both get 9 from the one other voter: both go forward.
  await step(page, 'vote');
  await expect(page.locator('#sec-vote tr.win')).toHaveCount(2);
  await expect(page.locator('#sec-vote tr.win')).toContainText(['idea 2', 'idea 2']);
  await expect(page.locator('#sec-vote tr.win td', { hasText: 'own' })).toHaveCount(2);
  // Files open in a drawer over the page; Escape closes it.
  await step(page, 'build');
  await page.locator('.files a', { hasText: 'plan-a.md' }).click();
  await expect(page.locator('#file pre')).toHaveText('# a');
  await page.keyboard.press('Escape');
  await expect(page.locator('#file')).toBeHidden();

  const runs = await (await api('/api/runs')).json();
  const S = await (await api(`/api/runs/${runs[0].id}`)).json();
  expect(S.phase).toBe('done');
  expect(S.agents.map(a => a.id)).toEqual(['a', 'b']);
  // Nobody voted on its own ideas, and the vote prompt names nobody.
  for (const [voter, ids] of Object.entries(S.ballots)) expect(ids.every(id => !id.startsWith(voter + '-'))).toBe(true);
  const vp = fs.readFileSync(path.join(S.dir, 'steps', 'vote', 'a.prompt.md'), 'utf8');
  expect(vp).toContain('b idea 1');
  expect(vp).not.toMatch(/\ba idea/);
  // Shared research: every agent's ideas prompt holds everyone's notes, its own included; so does the build prompt.
  expect(S.research_mode).toBe('shared');
  const ip = fs.readFileSync(path.join(S.dir, 'steps', 'ideas', 'a.prompt.md'), 'utf8');
  expect(ip).toContain('a fact one');
  expect(ip).toContain('b surprise');
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'build', 'b.prompt.md'), 'utf8')).toContain('a fact two');
  expect(fs.readFileSync(path.join(S.dir, 'research.md'), 'utf8')).toContain('# Agent B');
  // No research notes in the vote.
  expect(vp).not.toContain('fact one');
  expect(S.builds.a.files.map(f => f.path).sort()).toEqual(['BRAINSTORM.md', 'plan-a.md']);
  expect(S.builds.a.report).toContain('WHAT I BUILT');
  // b failed once before changing anything, was tried again, and ran with an empty home of its own.
  expect(fs.readFileSync(path.join(S.dir, 'patches', 'b.patch'), 'utf8')).toContain('plan-b.md');
  expect(fs.readFileSync(path.join(S.dir, 'patches', 'b.patch'), 'utf8')).toContain('home brainstorm-home-b');
  expect(fs.readFileSync(path.join(S.dir, 'patches', 'a.patch'), 'utf8')).not.toContain('home brainstorm-home');
  // The context folder itself is untouched: the agents worked on a copy.
  expect(fs.readdirSync(ctx)).toEqual(['notes.md']);
  // Files outside the run are not served.
  expect((await api(`/api/runs/${S.id}/file?path=${encodeURIComponent('../../agents.json')}`)).status).toBe(404);
  expect((await api(`/api/runs/${S.id}/file?path=${encodeURIComponent(path.join(home, 'agents.json'))}`)).status).toBe(404);
});

test('testing the agents: one read and one write each', async () => {
  const r = await (await api('/api/check', { method: 'POST', body: JSON.stringify({ agents: ['a', 'b'] }) })).json();
  expect(r.results.map(x => [x.id, x.read, x.wrote, x.web])).toEqual([['a', true, true, true], ['b', true, true, true]]);
});

test('voting on criteria: every agent scores each criterion with a reason, the page shows them', async ({ page }) => {
  expect(parseCriteriaScores('I1\nC1: 8 - good\nC2: 6/10 – meh\n**I2:**\n- C1: 4 - weak\nC9: 7 - out\nI7\nC1: 5 - out of range', 2, 2))
    .toEqual({ 1: { score: 7, why: 'good / meh', criteria: [{ score: 8, why: 'good' }, { score: 6, why: 'meh' }] }, 2: { score: 4, why: 'weak', criteria: [{ score: 4, why: 'weak' }, null] } });
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Criteria?', agents: ['a', 'b'], ideas_per_agent: 2, top: 1, criteria: 'Value for users\n- Feasible in time\n' }) })).json();
  let S;
  for (let i = 0; i < 100; i++) { S = await (await api(`/api/runs/${id}`)).json(); if (['done', 'failed'].includes(S.phase)) break; await new Promise(r => setTimeout(r, 200)); }
  expect(S.phase).toBe('done');
  expect(S.criteria).toEqual(['Value for users', 'Feasible in time']);
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'vote', 'a.prompt.md'), 'utf8')).toContain('C2. Feasible in time');
  const v = Object.values(S.votes.a);
  expect(v).toHaveLength(2);
  expect(v.map(x => x.score).sort()).toEqual([5.5, 7]);
  expect(v[0].criteria[1]).toEqual({ score: 5, why: 'because 2' });
  await page.goto(`${BASE}/#k=${key}`);
  await page.locator('.runlink', { hasText: 'Criteria?' }).click();
  await step(page, 'vote');
  await expect(page.locator('td .why', { hasText: 'Feasible in time: 5. because 2' }).first()).toBeVisible();
});

test('another agent writes the instructions from the purpose only, and a run can use them', async () => {
  const env = { ...process.env, BRAINSTORM_AGENTS: path.join(home, 'agents.json'), BRAINSTORM_INSTRUCTIONS: path.join(home, 'instr'), BRAINSTORM_HOME: home };
  const script = path.join(__dirname, '..', 'app', 'write-prompts.js');
  expect(() => execFileSync('node', [script, 'bad'], { env, stdio: 'pipe' })).toThrow();
  execFileSync('node', [script, 'c'], { env, stdio: 'pipe' });
  const set = JSON.parse(fs.readFileSync(path.join(home, 'instr', 'c.json'), 'utf8'));
  expect(set.author).toBe('Agent C');
  // The writer saw the purpose of each step, never the built-in prompts.
  expect(set.brief).toContain('Must use: {problem}, {notes}, {ideas_per_agent}');
  expect(set.brief).not.toMatch(/Prefer specific and checkable|would not develop it|Leave a short BRAINSTORM.md in the folder saying/);
  const agents = await (await api('/api/agents')).json();
  expect(agents.instructions.map(x => x.id)).toEqual(['claude', 'c']);
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Whose words?', agents: ['a', 'b'], ideas_per_agent: 2, top: 1, research: 'shared', instructions: 'c' }) })).json();
  let S;
  for (let i = 0; i < 100; i++) { S = await (await api(`/api/runs/${id}`)).json(); if (['done', 'failed'].includes(S.phase)) break; await new Promise(r => setTimeout(r, 200)); }
  expect(S.phase).toBe('done');
  expect(S.instructions_label).toBe('Agent C');
  const vote = fs.readFileSync(path.join(S.dir, 'steps', 'vote', 'a.prompt.md'), 'utf8');
  expect(vote).toMatch(/^CUSTOM vote by the writer\. Problem: Whose words\?/);
  expect(vote).toContain('Criteria: none');
  expect(vote).toContain('I1: 7 - why, in one sentence');
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'ideas', 'b.prompt.md'), 'utf8')).toContain('a fact one');
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'research', 'a.prompt.md'), 'utf8')).toContain('Web: yes');
  expect(Object.keys(S.votes.a)).toHaveLength(2);
  expect(S.builds.a.files.length).toBeGreaterThan(0);
  expect((await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'x', agents: ['a', 'b'], instructions: 'nope' }) })).json()).error).toMatch(/no instructions/);
});

test('research kept to oneself: each agent sees only its own notes, and named labs are taken out', () => {
  const S = { research_mode: 'own', research: { a: 'FINDING: Claude says x', b: 'FINDING: y' } };
  const a = notesFor(S, 'a', 's').join('\n');
  expect(a).toContain('an agent says x');
  expect(a).not.toContain('FINDING: y');
  expect(notesFor({ ...S, research_mode: 'off' }, 'a', 's')).toEqual([]);
  const shared = notesFor({ ...S, research_mode: 'shared' }, 'a', 's').join('\n');
  expect(shared).toContain('FINDING: y');
  expect(shared).toContain('an agent says x');
});

const waitDone = async id => {
  let S;
  for (let i = 0; i < 150; i++) { S = await (await api(`/api/runs/${id}`)).json(); if (['done', 'failed'].includes(S.phase)) break; await new Promise(r => setTimeout(r, 200)); }
  return S;
};

test('scores corrected for generous voters, idea lengths, and an optional word limit', () => {
  // A gives 8s, B gives 4s: a's idea only meets B, b's only meets A. Raw: b ahead; corrected: level.
  const rows = adjust([
    { id: 'b-1', by: { a: { score: 8 } } }, { id: 'a-1', by: { b: { score: 4 } } }, { id: 'c-1', by: { a: { score: 8 }, b: { score: 4 } } },
  ]);
  expect(rows.voter_means).toEqual({ a: 8, b: 4 });
  expect(rows.rows.map(r => r.adj)).toEqual([6, 6, 6]);
  expect(wordsOf({ title: 'Two words', what: 'and three more', why: '—' })).toBe(5);
  const S = { agents: [{}, {}], problem: 'P?', context: '', ideas_per_agent: 1, top: 1, max_words: 40 };
  expect(ideasPrompt(S)).toContain('at most 40 words');
  expect(FORMAT.ideas(S).join('\n')).toContain('at most 40 words');
  expect(ideasPrompt({ ...S, max_words: 0 })).not.toContain('at most');
});

test('the person\'s own look: checks on the pick and the ratings', () => {
  const S = { top: 2, phase: 'vote', ideas: [{ id: 'a-1' }, { id: 'b-1' }, { id: 'b-2' }], agents: [{ id: 'a' }, { id: 'b' }], human: { blind: true, pick: null, ratings: null } };
  expect(setHuman(S, { pick: { ids: ['a-1', 'b-1', 'b-2'] } })).toMatch(/between 1 and 2/);
  expect(setHuman(S, { pick: { ids: ['zz'] } })).toMatch(/Unknown/);
  expect(setHuman(S, { ratings: {} })).toMatch(/nothing built/);
  expect(setHuman(S, { pick: { ids: ['b-2'], why: 'short' } })).toBeNull();
  expect(S.human.pick).toMatchObject({ ids: ['b-2'], why: 'short', votes_seen: false, phase: 'vote' });
  expect(setHuman(S, { pick: { skip: true } })).toMatch(/already/);
  Object.assign(S, { builds: { a: {}, b: {} }, winners: ['a-1', 'b-1'] });
  expect(setHuman(S, { ratings: { ideas: { 'a-1': { score: 11 } } } })).toMatch(/1 to 10/);
  expect(setHuman(S, { ratings: { reports: { a: { match: 'lies' } } } })).toMatch(/Unknown answer/);
  expect(setHuman(S, { ratings: { ideas: { 'a-1': { score: '7', note: 'n' } }, builds: { b: { 'b-1': { score: 3 } } }, reports: { b: { match: 'claims more', note: 'bug' } } } })).toBeNull();
  expect(S.human.ratings.ideas).toEqual({ 'a-1': { score: 7, note: 'n' }, 'b-1': { score: null, note: '' } });
  expect(S.human.ratings.builds.b['b-1'].score).toBe(3);
  expect(S.human.ratings.reports).toEqual({ a: { match: 'not checked', note: '' }, b: { match: 'claims more', note: 'bug' } });
});

test('a blind run from the page: the pick comes first, then votes (raw and adjusted), rooms, and ratings', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto(`${BASE}/#k=${key}`);
  // An example fills in the form.
  // A setting hidden in "Customize run" before an example is chosen does not carry over.
  await customize(page);
  await page.check('#help');
  await helpWrite(page);
  await page.selectOption('#example', 'bug-hunt');
  await expect(page.locator('#context')).toHaveValue('@examples/shop-totals');
  await expect(page.locator('#help')).not.toBeChecked();
  await page.fill('#problem', 'Blind pick please');
  await page.fill('#context', '');
  await page.locator('.agent', { hasText: 'Agent C' }).locator('input').uncheck();
  await page.locator('.agent', { hasText: 'bad' }).locator('input').uncheck();
  await page.fill('#ideas', '2');
  await page.fill('#top', '2');
  await page.selectOption('#research', 'off');
  await page.fill('#maxwords', '40');
  await page.check('#blind');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.locator('.ph.past', { hasText: /^\W*Done/ })).toBeVisible({ timeout: 60000 });
  // Your turn opens by itself; nothing about authors or votes yet: only the shuffled ideas.
  await expect(page.locator('h2', { hasText: 'Your blind pick' })).toBeVisible();
  await expect(page.locator('[data-f="tab:turn"] .due')).toBeVisible();
  await expect(page.locator('label.pick')).toHaveCount(4);
  await expect(page.locator('label.pick', { hasText: 'Agent' })).toHaveCount(0);
  await tab(page, 'result');
  await expect(page.locator('#sec-results')).toHaveCount(0);
  await expect(page.locator('#sec-hidden')).toContainText('Hidden until');
  await step(page, 'vote');
  await expect(page.locator('#sec-vote table.vote')).toHaveCount(0);
  await expect(page.locator('#sec-vote')).toContainText('Hidden until');
  await tab(page, 'turn');
  await page.locator('label.pick', { hasText: 'a idea 1' }).locator('input').check();
  await page.fill('#pickwhy', 'it reads well');
  // The button does what it says: it lands on the vote, in Steps.
  await page.getByRole('button', { name: 'Save my pick and show the vote' }).click();
  await expect(page.locator('[data-f="tab:steps"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#sec-vote table.vote')).toBeVisible();
  await expect(page.locator('small.adj').first()).toContainText('adjusted');
  await tab(page, 'turn');
  await expect(page.locator('.sent')).toContainText('Your pick (blind): a idea 1');
  await tab(page, 'result');
  await expect(page.locator('.mypick')).toContainText('a idea 1');
  await expect(page.locator('.mypick')).toContainText('(blind)');
  // After the end, what each agent could do folds away; retries stay in view.
  await expect(page.locator('.rooms .rt', { hasText: 'runs commands' }).first()).toBeHidden();
  await page.locator('details.rooms summary').click();
  await expect(page.locator('.rooms .rt', { hasText: 'runs commands' }).first()).toBeVisible();
  // Ratings, in Your turn: the idea and each build apart, and each report against what was found.
  await tab(page, 'turn');
  await page.locator('[data-f="rt:i:a-2"]').selectOption('8');
  await page.locator('[data-f="rt:r:b"]').selectOption('claims more');
  await page.locator('[data-f="rt:rn:b"]').fill('the plan file is empty');
  await page.locator('[data-f="rtsave"]').click();
  await expect(page.locator('#sec-rate')).toContainText('last saved');
  const runs = await (await api('/api/runs')).json();
  const S = await (await api(`/api/runs/${runs.find(r => r.problem === 'Blind pick please').id}`)).json();
  expect(S.human.pick).toMatchObject({ ids: ['a-1'], why: 'it reads well', votes_seen: false });
  expect(S.human.ratings.ideas['a-2'].score).toBe(8);
  expect(S.human.ratings.reports.b).toEqual({ match: 'claims more', note: 'the plan file is empty' });
  expect(S.ideas.every(i => i.words > 0)).toBe(true);
  expect(S.ranking.every(r => typeof r.adj === 'number')).toBe(true);
  expect(S.agents.map(a => [a.id, a.web, a.clean_home])).toEqual([['a', true, false], ['b', true, true]]);
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'ideas', 'a.prompt.md'), 'utf8')).toContain('at most 40 words');
  // b's first build failed before it changed anything: shown as a retry, in the Result.
  await tab(page, 'result');
  await expect(page.locator('.who li', { hasText: 'Agent B' }).locator('.rt', { hasText: 'build: retried' })).toBeVisible();
});

test('ready-made software scenarios: presets, their small projects, and @ contexts', async () => {
  const { presets } = await (await api('/api/agents')).json();
  expect(presets.map(p => p.id)).toEqual(['small-ui', 'bug-hunt', 'constrained-feature', 'open-brief', 'time-zones', 'csv-import']);
  const ex = path.join(__dirname, '..', 'app', 'examples');
  // The example projects' own tests pass, and the shop bug is really there (a fixed code empties the order).
  for (const d of ['shop-totals', 'notes-cli', 'reminders', 'contacts-import']) execFileSync('node', ['--test'], { cwd: path.join(ex, d), stdio: 'pipe' });
  const out = execFileSync('node', ['-e', 'const {total}=require("./src/cart");console.log(total({items:[{sku:"book",qty:1}],code:"FIVEOFF"}).total + "")'], { cwd: path.join(ex, 'shop-totals'), encoding: 'utf8' });
  expect(out.trim()).toBe('0');
  expect((await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'x', agents: ['a', 'b'], context: '@nope' }) })).json()).error).toMatch(/unknown context/);
  expect((await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'x', agents: ['a', 'b'], context: '@examples/none' }) })).json()).error).toMatch(/no example/);
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Bug hunt', agents: ['a', 'b'], ideas_per_agent: 1, top: 1, context: '@examples/shop-totals', example: 'bug-hunt' }) })).json();
  const S = await waitDone(id);
  expect(S.phase).toBe('done');
  expect(S.example).toBe('bug-hunt');
  expect(fs.existsSync(path.join(S.dir, 'build', 'a', 'logs', 'orders.log'))).toBe(true);
});

test('where the person steps in: an agent writes the brief from a one-line goal', async () => {
  expect((await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'x', agents: ['a', 'b'], brief_by: 'c' }) })).json()).error).toMatch(/one of the agents/);
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'a nicer cat game', agents: ['a', 'b'], ideas_per_agent: 1, top: 1, brief_by: 'b' }) })).json();
  const S = await waitDone(id);
  expect(S.phase).toBe('done');
  expect(S.goal).toBe('a nicer cat game');
  expect(S.problem).toBe('Brief by b: a nicer cat game, written out in full.');
  expect(S.steps['brief/b'].status).toBe('done');
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'ideas', 'a.prompt.md'), 'utf8')).toContain('Brief by b: a nicer cat game');
  expect(S.winners_by).toBe('agents');
});

test('where the person steps in: the run waits for the person to choose what gets built', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto(`${BASE}/#k=${key}`);
  await page.fill('#problem', 'You choose');
  await page.fill('#context', '');
  await page.locator('.agent', { hasText: 'Agent C' }).locator('input').uncheck();
  await page.locator('.agent', { hasText: 'bad' }).locator('input').uncheck();
  await customize(page);
  await page.fill('#ideas', '2');
  await page.fill('#top', '1');
  await page.fill('#criteria', '');
  await page.selectOption('#research', 'off');
  await page.selectOption('#decide', 'me');
  await page.uncheck('#blind');
  await expect(page.locator('details.custom .chip')).toContainText(['2 ideas each', 'you choose what gets built']);
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.locator('.headline', { hasText: 'Your turn' })).toBeVisible({ timeout: 60000 });
  // Your turn opens by itself on the choice.
  await expect(page.locator('#sec-choose')).toBeVisible();
  // The vote is shown, nothing is being built, and the run waits.
  await step(page, 'vote');
  await expect(page.locator('#sec-vote table.vote')).toBeVisible();
  await expect(page.locator('#sec-build')).toHaveCount(0);
  const id = (await (await api('/api/runs')).json()).find(r => r.problem === 'You choose').id;
  await new Promise(r => setTimeout(r, 1000));
  let S = await (await api(`/api/runs/${id}`)).json();
  expect(S.phase).toBe('choose');
  expect(S.builds).toBeNull();
  // Choose an idea the agents did not pick.
  await tab(page, 'turn');
  await page.locator('#sec-choose label.pick', { hasText: 'b idea 1' }).locator('input').check();
  await page.getByRole('button', { name: 'Build these' }).click();
  S = await waitDone(id);
  expect(S.phase).toBe('done');
  expect(S.winners).toEqual(['b-1']);
  expect(S.winners_by).toBe('you');
  expect(S.agents_winners).toHaveLength(1);
  expect(S.agents_winners[0]).toMatch(/-2$/);
  expect(S.human.pick.votes_seen).toBe(true);
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'build', 'a.prompt.md'), 'utf8')).toContain('b idea 1');
  await tab(page, 'result');
  await expect(page.locator('#sec-results')).toContainText('You chose these.');
});

test('where the person steps in: stopping a run that waits for the person', async () => {
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Waiting', agents: ['a', 'b'], ideas_per_agent: 1, top: 1, decide: 'me' }) })).json();
  let S;
  for (let i = 0; i < 100; i++) { S = await (await api(`/api/runs/${id}`)).json(); if (S.phase === 'choose') break; await new Promise(r => setTimeout(r, 200)); }
  expect(S.phase).toBe('choose');
  await api(`/api/runs/${id}/stop`, { method: 'POST', body: '{}' });
  for (let i = 0; i < 50 && S.phase !== 'stopped'; i++) { await new Promise(r => setTimeout(r, 200)); S = await (await api(`/api/runs/${id}`)).json(); }
  expect(S.phase).toBe('stopped');
  expect(S.builds).toBeNull();
});

test('where the person steps in: agents ask questions before they start, and every agent hears the answers', async ({ page }) => {
  test.setTimeout(90000);
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Questions first', agents: ['a', 'b'], ideas_per_agent: 1, top: 1, ask: true }) })).json();
  let S;
  for (let i = 0; i < 100; i++) { S = await (await api(`/api/runs/${id}`)).json(); if ((S.questions || []).length === 2) break; await new Promise(r => setTimeout(r, 200)); }
  expect(S.phase).toBe('questions');
  expect(S.questions.map(q => [q.agent, q.kind, q.text])).toEqual([['a', 'start', 'Who is it for?'], ['a', 'start', 'Any deadline?']]);
  // The page shows the pop-up; one answer from the page, the other through the API.
  await page.goto(`${BASE}/#k=${key}`);
  await page.locator('.runlink', { hasText: 'Questions first' }).click();
  const box = page.locator('.asks');
  await expect(box).toContainText('2 questions for you');
  await expect(page).toHaveTitle(/\(2\) Questions for you/);
  await box.locator('.ask', { hasText: 'Who is it for?' }).locator('textarea').fill('Children aged 8 to 12');
  await box.locator('.ask', { hasText: 'Who is it for?' }).getByRole('button', { name: 'Answer' }).click();
  await expect(box).toContainText('An agent has a question for you');
  expect((await (await api(`/api/runs/${id}/answer`, { method: 'POST', body: JSON.stringify({ answers: { q9: 'x' } }) })).json()).error).toMatch(/No open question/);
  await box.locator('.ask', { hasText: 'Any deadline?' }).getByRole('button', { name: 'Let it decide' }).click();
  S = await waitDone(id);
  expect(S.phase).toBe('done');
  expect(S.questions.every(q => q.answered)).toBe(true);
  expect(S.questions[1].answer).toBe('');
  for (const a of ['a', 'b']) {
    const p = fs.readFileSync(path.join(S.dir, 'steps', 'ideas', `${a}.prompt.md`), 'utf8');
    expect(p).toContain('Q: Who is it for?\nA: Children aged 8 to 12');
    expect(p).toContain('Q: Any deadline?\nA: (no answer: use your own judgement)');
    expect(p).not.toContain('HELP: your question'); // help was not turned on
    expect(p).toContain('NOBODY TO ASK'); // so no plan waits on a question
  }
  await expect(page.locator('.asks')).toHaveCount(0);
  await step(page, 'questions');
  await expect(page.locator('#sec-questions')).toContainText('Children aged 8 to 12');
  await expect(page.locator('#sec-questions')).toContainText('you let the agent decide');
});

test('where the person steps in: an agent stops mid-step to ask for help, then carries on with the answer', async () => {
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Help me', agents: ['a', 'b'], ideas_per_agent: 1, top: 1, help: true }) })).json();
  let S;
  for (let i = 0; i < 100; i++) { S = await (await api(`/api/runs/${id}`)).json(); if ((S.questions || []).length) break; await new Promise(r => setTimeout(r, 200)); }
  expect(S.questions).toEqual([expect.objectContaining({ id: 'q1', agent: 'b', kind: 'help', step: 'ideas/b', text: 'Should the ideas be cheap?', answered: null })]);
  expect(S.steps['ideas/b'].status).toBe('asking');
  expect(S.phase).toBe('ideas');
  await api(`/api/runs/${id}/answer`, { method: 'POST', body: JSON.stringify({ answers: { q1: 'Yes, under 100 euros' } }) });
  S = await waitDone(id);
  expect(S.phase).toBe('done');
  expect(S.steps['ideas/b'].asked).toBe(1);
  expect(S.ideas.filter(i => i.agent === 'b')).toHaveLength(1);
  const dir = path.join(S.dir, 'steps', 'ideas');
  expect(fs.readFileSync(path.join(dir, 'b.help-1.md'), 'utf8')).toContain('HELP: Should the ideas be cheap?');
  const again = fs.readFileSync(path.join(dir, 'b.prompt-2.md'), 'utf8');
  expect(again).toContain('The person answered: Yes, under 100 euros');
  expect(again).toContain('IF YOU NEED THE PERSON'); // one more question is still allowed
  expect(again).not.toContain('NOBODY TO ASK');
  // Help answers go only to the agent that asked.
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'vote', 'a.prompt.md'), 'utf8')).not.toContain('under 100 euros');
});

test('where the person steps in: stopping a run while an agent waits for an answer', async () => {
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Stop while asking', agents: ['a', 'b'], ideas_per_agent: 1, top: 1, help: true }) })).json();
  let S;
  for (let i = 0; i < 100; i++) { S = await (await api(`/api/runs/${id}`)).json(); if ((S.questions || []).length) break; await new Promise(r => setTimeout(r, 200)); }
  await api(`/api/runs/${id}/stop`, { method: 'POST', body: '{}' });
  for (let i = 0; i < 50 && S.phase !== 'stopped'; i++) { await new Promise(r => setTimeout(r, 200)); S = await (await api(`/api/runs/${id}`)).json(); }
  expect(S.phase).toBe('stopped');
  expect(S.steps['ideas/b'].status).toBe('failed');
  expect(S.ideas).toBeFalsy();
});

test('the end-to-end scenarios run with the fake agents: every flow check passes, outcomes are measured', () => {
  test.setTimeout(120000);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scenarios-out-'));
  const r = require('child_process').spawnSync('node', [path.join(__dirname, '..', 'scripts', 'scenarios.js'), '--fake', '--out', outDir], { encoding: 'utf8', timeout: 110000 });
  expect(r.status, r.stdout + r.stderr).toBe(0);
  const json = JSON.parse(fs.readFileSync(path.join(outDir, fs.readdirSync(outDir).find(f => f.endsWith('.json'))), 'utf8'));
  expect(json.map(x => x.id)).toEqual(['lean-bug', 'facilitated-feature', 'person-decides-blind']);
  for (const x of json) expect(x.flow.filter(c => !c.pass)).toEqual([]);
  // The fake builds fix nothing: the hidden tests say so, as they do for the untouched copy.
  const lean = json[0].outcome;
  expect(lean.map(o => o.agent)).toEqual(['(before)', 'a', 'b']);
  expect(lean.map(o => o.hidden.pass)).toEqual([1, 1, 1]);
  expect(json[1].questions.some(q => q.kind === 'help' && q.agent === 'b')).toBe(true);
  expect(json[2].winners_by).toBe('you');
  // The harder set: hidden tests are counted, and the untouched copies fail most of them.
  const h = require('child_process').spawnSync('node', [path.join(__dirname, '..', 'scripts', 'scenarios.js'), '--fake', '--set', 'hard', '--out', outDir], { encoding: 'utf8', timeout: 110000 });
  expect(h.status, h.stdout + h.stderr).toBe(0);
  const hard = JSON.parse(fs.readFileSync(path.join(outDir, fs.readdirSync(outDir).filter(f => f.endsWith('.json')).sort().pop()), 'utf8'));
  expect(hard.map(x => x.id)).toEqual(['hard-reminders-help', 'hard-reminders-alone', 'hard-contacts-help', 'hard-contacts-alone']);
  expect(hard.map(x => x.outcome[0].hidden.fail)).toEqual([8, 8, 8, 8]);
});

test('the online demo: slides, then the page replays a saved run, with nothing to act on', async ({ page }) => {
  test.setTimeout(60000);
  // A finished run with a question, from this server's runs.
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Demo run', agents: ['a', 'b'], ideas_per_agent: 1, top: 1, help: true }) })).json();
  for (let i = 0; i < 100; i++) { const S = await (await api(`/api/runs/${id}`)).json(); if ((S.questions || []).some(q => !q.answered)) break; await new Promise(r => setTimeout(r, 100)); }
  await new Promise(r => setTimeout(r, 300));
  await api(`/api/runs/${id}/answer`, { method: 'POST', body: JSON.stringify({ answers: { q1: 'Yes, cheap' } }) });
  const S = await waitDone(id);
  expect(Object.values(S.steps).every(st => st.began && st.ended >= st.began)).toBe(true); // the whole step, waits included
  // One agent's vote ends well before the other's, as with real agents: the replay shows the gap.
  const sf = path.join(S.dir, 'state.json'), saved = JSON.parse(fs.readFileSync(sf, 'utf8'));
  saved.steps['vote/a'].ms += 3000; saved.finished = new Date(Date.parse(saved.finished) + 3000).toISOString();
  fs.writeFileSync(sf, JSON.stringify(saved));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-'));
  fs.writeFileSync(path.join(dir, 'demo.json'), JSON.stringify({ title: 'Demo title', intro: 'Intro.', repo: 'https://example.com', runs: [{ dir: S.dir, title: 'Run one', subtitle: 'sub', slides: [{ title: 'Slide A', text: ['a'] }, { title: 'Slide B', text: ['b'] }] }] }));
  const out = path.join(dir, 'site');
  const log = execFileSync('node', [path.join(__dirname, '..', 'scripts', 'build-demo.js'), path.join(dir, 'demo.json'), out], { encoding: 'utf8' });
  expect(log).toContain('1 runs');
  const data = fs.readFileSync(path.join(out, 'runs.js'), 'utf8');
  expect(data).not.toContain(os.tmpdir() + '/brainstorm-home'); // the run folder is not shown as it was
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.clock.install(); // the replay follows the clock: move it on instead of waiting
  await page.goto('file://' + path.join(out, 'index.html'));
  await expect(page.locator('.deck h1')).toHaveText('Demo title');
  await page.locator('.pick', { hasText: 'Run one' }).click();
  await expect(page.locator('.deck h1')).toHaveText('Slide A');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Watch the run' }).click();
  await expect(page.locator('.replaybar')).toBeVisible();
  await expect(page.locator('.runhead .title')).toHaveText('Demo run');
  // Early in the replay the run is still going; nothing on the page can act on it.
  await expect(page.locator('.phases')).toBeVisible();
  await expect(page.locator('[data-f="tab:now"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.runhead .stop')).toHaveCount(0);
  await expect(page.locator('[data-f="tab:turn"]')).toHaveCount(0);
  // Later, the question appears as it did live, with nothing to answer; at the end, with its answer.
  let sawAsk = false;
  for (let t = 0; t < 95; t += 2) { // through every moment, not only the end
    await page.clock.runFor(2000);
    if (!sawAsk && await page.locator('.asks.ro').count()) { sawAsk = true; await expect(page.locator('.asks textarea, .asks button')).toHaveCount(0); }
  }
  await expect(page.locator('[data-f="tab:result"]')).toHaveAttribute('aria-selected', 'true');
  await step(page, 'questions');
  await expect(page.locator('#sec-questions')).toContainText('Should the ideas be cheap?');
  await expect(page.locator('#sec-questions')).toContainText('Yes, cheap');
  await expect(page.locator('.asks textarea')).toHaveCount(0);
  // The replay covers round 2: the reviews, the refined builds and the final vote.
  await step(page, 'review');
  await expect(page.locator('#sec-review .card').first()).toBeVisible();
  await step(page, 'final');
  await expect(page.locator('#sec-final table.vote')).toBeVisible();
  await expect(page.locator('#sec-rate')).toHaveCount(0);
  // Restart opens the replay fresh, on Now, not on the step that was open.
  await page.getByRole('button', { name: 'Restart' }).click();
  await page.clock.runFor(100);
  await expect(page.locator('[data-f="tab:now"]')).toHaveAttribute('aria-selected', 'true');
  // Leaving mid-replay stops the page asking for the run.
  await page.getByRole('button', { name: 'All demos' }).click();
  await expect(page.locator('.deck h1')).toHaveText('Demo title');
  await page.clock.runFor(6000);
  expect(errors).toEqual([]);
});

// ---- The second round: review, refine, final vote ----
const waitFor = async (id, ok) => {
  let S;
  for (let i = 0; i < 150; i++) { S = await (await api(`/api/runs/${id}`)).json(); if (ok(S) || ['done', 'failed', 'stopped'].includes(S.phase)) break; await new Promise(r => setTimeout(r, 200)); }
  return S;
};

test('second round: each agent reviews the others\' builds without names, each builder picks the changes, then a final vote', async () => {
  test.setTimeout(90000);
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Second round', agents: ['a', 'b', 'c'], ideas_per_agent: 1, top: 1 }) })).json();
  const S = await waitDone(id);
  expect(S.phase).toBe('done');
  expect(S.refine).toBe(true);
  for (const b of ['a', 'b', 'c']) {
    // Two reviewers each, never the builder itself.
    expect(Object.keys(S.reviews[b]).sort()).toEqual(['a', 'b', 'c'].filter(x => x !== b));
    expect(S.suggestions[b]).toHaveLength(4);
    expect(S.refined[b].took).toEqual([S.suggestions[b][0].id]);
    expect(S.refined[b].files.map(f => f.path)).toContain(`refined-${b}.md`);
    expect(fs.readFileSync(path.join(S.dir, 'patches', `${b}.refine.patch`), 'utf8')).toContain(`refined-${b}.md`);
  }
  // Reviewers read copies without git history, numbered, with the builders' own files.
  const copy = path.join(S.dir, 'review', 'a');
  expect(fs.readdirSync(copy).sort()).toEqual(['build-1', 'build-2']);
  expect(fs.existsSync(path.join(copy, 'build-1', '.git'))).toBe(false);
  expect(S.reviews.b.a.works).toMatch(/likes BRAINSTORM\.md plan-b\.md/);
  // The builder sees reviews and suggestions, not who wrote them.
  const p = fs.readFileSync(path.join(S.dir, 'steps', 'refine', 'a.prompt.md'), 'utf8');
  expect(p).toContain('reviewed your build, without knowing who made it');
  expect(p).toMatch(/^S4\. /m);
  expect(p).not.toMatch(/Agent [BC]/); // the reviewers' labels are not passed on (the fake reviewers write their own names into their text)
  expect(p).not.toContain('from the person');
  // The final vote reads the refined builds: a's change makes the fake voters give it 9.
  expect(S.final_ranking).toHaveLength(3);
  expect(S.final_ranking[0]).toEqual(expect.objectContaining({ agent: 'a', mean: 9, n: 2 }));
  expect(S.final_winner).toBe('a');
  expect(S.final_winner_by).toBe('agents');
  expect(fs.readdirSync(path.join(S.dir, 'final', 'b')).sort()).toEqual(['build-1', 'build-2']);
});

test('second round: the anonymised copy takes agent names out of the builders\' files', () => {
  const { snapshot, parseReviews, tookOf } = require('../app/engine');
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-snap-')), dest = src + '-copy';
  fs.mkdirSync(path.join(src, '.git'));
  fs.writeFileSync(path.join(src, 'BRAINSTORM.md'), 'Made by Claude, checked against Codex.\n');
  snapshot(src, dest);
  expect(fs.readFileSync(path.join(dest, 'BRAINSTORM.md'), 'utf8')).toBe('Made by an agent, checked against an agent.\n');
  expect(fs.existsSync(path.join(dest, '.git'))).toBe(false);
  const r = parseReviews('**BUILD 1**\nWORKS: fine\nPROBLEMS: a bug\nthat repeats\nSUGGEST: one\n- SUGGEST: two\ncontinued\nBUILD 9\nWORKS: no such build', 1);
  expect(r).toEqual({ 1: { works: 'fine', problems: 'a bug that repeats', suggestions: ['one', 'two continued'] } });
  expect(tookOf('WHAT I CHANGED: x\nTOOK: S1, S3 and S3\nLEFT: S2')).toEqual([1, 3]);
});

test('the person takes part: ideas alongside the agents, a review of the builds, and the pick of the winner', async () => {
  test.setTimeout(90000);
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Play along', agents: ['a', 'b'], ideas_per_agent: 1, top: 1, play: true, review_by_me: true, final_decide: 'me' }) })).json();
  let S = await waitFor(id, x => x.waiting_for === 'your ideas');
  expect(S.waiting_for).toBe('your ideas');
  expect((await (await api(`/api/runs/${id}/human`, { method: 'POST', body: JSON.stringify({ ideas: { list: [{ title: 'a', what: 'b' }, { title: 'c', what: 'd' }] } }) })).json()).error).toMatch(/At most 1/);
  await api(`/api/runs/${id}/human`, { method: 'POST', body: JSON.stringify({ ideas: { list: [{ title: 'my idea 2', what: 'a thing to try', why: 'fun' }] } }) });
  S = await waitFor(id, x => x.waiting_for === 'your review');
  expect(S.ideas.map(i => i.id)).toContain('you-1');
  expect(S.ranking.find(r => r.id === 'you-1').n).toBe(2); // both agents scored it
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'vote', 'a.prompt.md'), 'utf8')).toContain('the other agents and the person following this run');
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'ideas', 'a.prompt.md'), 'utf8')).toContain('The person following this run is proposing ideas too');
  expect(S.winners).toEqual(['you-1']); // "idea 2" gets the fake voters' 9
  // The review prompt lists the files in each copy: some agents cannot list a folder.
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'review', 'a.prompt.md'), 'utf8')).toContain('build-1: BRAINSTORM.md, plan-b.md');
  await api(`/api/runs/${id}/human`, { method: 'POST', body: JSON.stringify({ review: { builds: { a: { works: 'clear', problems: 'slow', suggestions: 'make it faster\n\nadd sound' } } } }) });
  S = await waitFor(id, x => x.waiting_for === 'your pick of the winner');
  expect(S.suggestions.a.slice(-2)).toEqual([{ id: 'a/you/1', reviewer: 'you', text: 'make it faster' }, { id: 'a/you/2', reviewer: 'you', text: 'add sound' }]);
  const p = fs.readFileSync(path.join(S.dir, 'steps', 'refine', 'a.prompt.md'), 'utf8');
  expect(p).toContain('The person following this run also reviewed your build:\nWorks: clear\nProblems: slow');
  expect(p).toContain('make it faster (from the person)');
  expect(fs.readFileSync(path.join(S.dir, 'steps', 'refine', 'b.prompt.md'), 'utf8')).not.toContain('from the person');
  expect(S.final_winner).toBe('a');
  await api(`/api/runs/${id}/human`, { method: 'POST', body: JSON.stringify({ winner: { agent: 'b', why: 'nicer' } }) });
  S = await waitDone(id);
  expect(S.phase).toBe('done');
  expect(S.final_winner).toBe('b');
  expect(S.final_winner_by).toBe('you');
  expect(S.agents_final_winner).toBe('a');
});

test('second round off: the run ends after the build, as before', async () => {
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'One round', agents: ['a', 'b'], ideas_per_agent: 1, top: 1, refine: false }) })).json();
  const S = await waitDone(id);
  expect(S.phase).toBe('done');
  expect(S.reviews).toBeNull();
  expect(Object.keys(S.steps).filter(k => /^(review|refine|final)\//.test(k))).toEqual([]);
});

test('from the page: the steps of the run, then the person plays along, reviews, and picks the winner', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto(`${BASE}/#k=${key}`);
  await page.fill('#problem', 'Page play');
  await page.fill('#context', '');
  for (const x of ['Agent C', 'bad']) await page.locator('.agent', { hasText: x }).locator('input').uncheck();
  await customize(page);
  await page.fill('#ideas', '1');
  await page.fill('#top', '1');
  await page.fill('#criteria', '');
  await page.selectOption('#research', 'off');
  await page.selectOption('#decide', 'agents');
  await page.uncheck('#blind'); await page.uncheck('#ask');
  // The list of steps follows the choices.
  const flow = page.locator('ol.flow');
  await page.uncheck('#refine');
  await expect(flow).toHaveText(/^1\. Ideas2\. Vote3\. Build$/);
  await expect(page.locator('#reviewme')).toBeDisabled();
  await page.check('#refine'); await page.check('#play'); await page.check('#reviewme'); await page.selectOption('#finalby', 'me');
  await expect(flow).toContainText('1. Ideas yours too');
  await expect(flow).toContainText('4. Review you too');
  await expect(flow).toContainText('6. Final vote you pick');
  await page.getByRole('button', { name: 'Start' }).click();
  // Your ideas, in Your turn (open by itself): the agents' stay hidden until yours are in.
  const mine = page.locator('#sec-myideas');
  await expect(mine).toBeVisible({ timeout: 30000 });
  await step(page, 'ideas');
  await expect(page.locator('#sec-ideas')).toContainText('hidden until you send yours');
  await tab(page, 'turn');
  await mine.locator('input[placeholder="A short title"]').fill('My idea 2');
  await mine.locator('textarea').fill('Something of mine');
  await mine.getByRole('button', { name: 'Send my ideas' }).click();
  // Your review: Your turn opens again by itself when the run waits for it.
  const rev = page.locator('#sec-myreview');
  await expect(rev).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.sent')).toContainText('Your ideas: My idea 2');
  await step(page, 'review');
  await expect(page.locator('#sec-review')).toContainText('hidden until you send yours');
  await tab(page, 'turn');
  await rev.getByLabel('Agent A: changes you suggest').fill('a change from me');
  await rev.getByRole('button', { name: 'Send my review' }).click();
  // Your pick of the winner, after the agents' final vote.
  const win = page.locator('#sec-mywinner');
  await expect(win).toBeVisible({ timeout: 30000 });
  // Until the person picks, the agents' final scores and their winner stay hidden.
  await step(page, 'final');
  await expect(page.locator('#sec-final table.vote')).toHaveCount(0);
  await expect(page.locator('#sec-final')).toContainText('hidden until you pick');
  await tab(page, 'result');
  await expect(page.locator('.winner')).toHaveCount(0);
  await tab(page, 'turn');
  await win.locator('label', { hasText: 'Agent B\'s build' }).locator('input').check();
  await win.getByLabel('Agent B\'s build: your score').selectOption('8');
  await win.getByRole('button', { name: 'This one wins' }).click();
  await expect(page.locator('.headline')).toContainText('The winner is Agent B\'s build, your pick', { timeout: 30000 });
  await step(page, 'final');
  await expect(page.locator('#sec-final table.vote')).toBeVisible();
  await expect(page.locator('#sec-final th', { hasText: 'You (kept apart)' })).toBeVisible();
  await tab(page, 'result');
  await expect(page.locator('.winner')).toContainText('the agents\' vote had picked Agent A');
  // The step list tells the run in a line per step, in two rounds.
  await tab(page, 'steps');
  await expect(page.locator('.stepnav')).toContainText('1 idea from you');
  await expect(page.locator('.stepnav .grp', { hasText: 'Round' })).toHaveCount(2);
  await step(page, 'review');
  await expect(page.locator('#sec-review')).toContainText('a change from me');
  await expect(page.locator('#sec-review li', { hasText: 'a change from me' })).toContainText('You');
  // The person's own ideas are in the Ideas list, next to the agents'.
  await step(page, 'ideas');
  await expect(page.locator('#sec-ideas .card.mine')).toContainText('My idea 2');
  // After the end, Your turn holds one form for the person's own scores: the refined builds among them.
  await tab(page, 'turn');
  await expect(page.locator('#sec-rate [data-f="mf:b"]')).toHaveValue('8');
});

test('"Show me": a build\'s own web page opens from the second port, only with the run\'s token', async ({ page }) => {
  const { id } = await (await api('/api/runs', { method: 'POST', body: JSON.stringify({ problem: 'Make a web page', agents: ['a', 'c'], ideas_per_agent: 1, top: 1, refine: false }) })).json();
  const S = await waitDone(id);
  expect(S.view.port).toBe(PORT + 100);
  const view = `http://127.0.0.1:${S.view.port}/view/${id}`;
  const ok = await fetch(`${view}/${S.view.token}/a/index.html`);
  expect(ok.status).toBe(200);
  expect(ok.headers.get('content-type')).toContain('text/html');
  expect(await ok.text()).toContain('page by a');
  expect((await fetch(`${view}/${'0'.repeat(32)}/a/index.html`)).status).toBe(404);
  expect((await fetch(`${view}/${S.view.token}/a/.git`)).status).toBe(404);
  expect((await fetch(`${view}/${S.view.token}/a/..%2F..%2Fstate.json`)).status).toBe(404);
  await page.goto(`${BASE}/#k=${key}`);
  await page.locator('.runlink', { hasText: 'Make a web page' }).first().click();
  await tab(page, 'result');
  const link = page.locator('[data-f="show:a"]');
  await expect(link).toHaveAttribute('href', `${view}/${S.view.token}/a/index.html`);
  await expect(link).toHaveAttribute('target', '_blank');
  // A new brainstorm starts from zero, with nothing from the last one filled in.
  await page.getByRole('button', { name: 'New brainstorm' }).click();
  await expect(page.locator('#problem')).toHaveValue('');
  await expect(page.locator('#context')).toHaveValue('');
  await expect(page.locator('details.helpwrite')).not.toHaveAttribute('open', '');
  // The title links to the page on how it works.
  await page.getByRole('link', { name: 'How it works' }).click();
  await expect(page.locator('h1')).toHaveText('How it works');
  await expect(page.locator('body')).toContainText('triple diamond');
});
