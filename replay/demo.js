// The online demo: the app's own page, replaying runs saved on someone's computer.
// Nothing runs here: no agents, no server. This file loads before page.js, answers
// its /api/ calls from the saved runs (demo/runs.js sets window.DEMO), and shows a
// few slides before each replay. Agent text is always set as text, never as HTML.
(() => {
  const DEMO = window.DEMO || { runs: [] };
  window.DEMO = DEMO;
  // Read-only: page.js draws no "Your turn" view, no forms, no stop button, and
  // speaks of "the person" rather than "you".
  DEMO.readonly = true;
  if (!location.hash.includes('k=')) location.hash = 'k=demo';
  const single = location.pathname.endsWith('/watch.html');
  const backLabel = single ? 'Back to choices' : 'Back to games';
  const backUrl = single ? 'index.html' : '../pocket-tide.html';
  const LENGTH = 90000; // a whole run replays in about a minute and a half, at 1x
  let playing = null; // { run, t0, speed }

  // ---- The saved run as it was at a moment of the replay ----
  const PHASES = ['brief', 'questions', 'research', 'ideas', 'vote', 'choose', 'build', 'review', 'refine', 'final'];
  function stateAt(run, now) {
    const S = run.state, start = Date.parse(S.started), end = Date.parse(S.finished || S.started);
    const speed = Math.max(1e-3, (end - start) / LENGTH) * playing.speed;
    const r = start + (now - playing.t0) * speed; // the moment of the real run we are at
    const wall = t => playing.t0 + (t - start) / speed; // that moment on this screen's clock
    const over = r >= end;
    const X = JSON.parse(JSON.stringify(S));
    X.started = new Date(wall(start)).toISOString();
    X.finished = over ? new Date(wall(end)).toISOString() : null;
    X.replay = Math.round(speed);
    // A step that waited for an answer restarted its clock: began..ended is the whole step.
    // Runs saved before "ended" was kept: the step ended no later than the next phase began,
    // and began no later than its first question.
    const asked = n => (S.questions || []).filter(q => q.step === n).map(q => Date.parse(q.asked));
    const later = n => Object.entries(S.steps).filter(([m]) => PHASES.indexOf(m.split('/')[0]) > PHASES.indexOf(n.split('/')[0])).map(([, x]) => x.began || x.started);
    const t0 = (st, n) => st.began || Math.min(st.started, ...asked(n));
    const t1 = (st, n) => st.ended || Math.min(st.started + (st.ms || 0), ...later(n));
    const done = n => { const st = S.steps[n]; return st && t1(st, n) <= r; };
    X.steps = {};
    for (const [n, st] of Object.entries(S.steps)) {
      if (!st.started || t0(st, n) > r) continue;
      X.steps[n] = done(n) ? { ...st, started: wall(st.started) } : { ...st, status: 'running', started: wall(Math.min(st.started, r)), ms: null, why: null, reply: '', live: { out: '', err: '' } };
    }
    const allDone = p => S.agents.every(a => !S.steps[`${p}/${a.id}`] || done(`${p}/${a.id}`)) && S.agents.some(a => S.steps[`${p}/${a.id}`]);
    let phase = 'setup';
    for (const p of PHASES) if (Object.keys(X.steps).some(k => k.startsWith(p + '/'))) phase = p;
    if (S.decide === 'me' && allDone('vote') && !Object.keys(X.steps).some(k => k.startsWith('build/'))) phase = 'choose';
    X.phase = over ? S.phase : phase;
    const shownBy = p => a => done(`${p}/${a}`);
    const at = x => !!(x && x.at && Date.parse(x.at) <= r); // the person had sent it by now
    const begun = p => Object.keys(X.steps).some(k => k.startsWith(p + '/'));
    const reached = p => PHASES.indexOf(phase) >= PHASES.indexOf(p);
    if (S.research) X.research = Object.fromEntries(Object.entries(S.research).filter(([a]) => shownBy('research')(a)));
    // The person's own ideas (play along) show once they had sent them.
    X.ideas = S.ideas && S.ideas.filter(i => i.agent === 'you' ? over || at((S.human || {}).ideas) : shownBy('ideas')(i.agent));
    if (X.ideas && !X.ideas.length) X.ideas = null;
    if (!(over || allDone('vote'))) {
      // Each agent's scores show once its vote is in, as live; the totals only after the last.
      X.votes = Object.fromEntries(Object.entries(S.votes || {}).filter(([a]) => shownBy('vote')(a)));
      for (const k of ['ranking', 'winners', 'voter_means', 'agents_winners', 'tie_at_cut']) X[k] = null;
    }
    if (!over && X.winners_by) X.winners_by = allDone('vote') && reached('build') ? S.winners_by : null;
    X.builds = S.builds && (over || reached('build')) ? Object.fromEntries(Object.entries(S.builds).filter(([a]) => over || done(`build/${a}`))) : null;
    // Round 2, as it was live: each review, refinement and final score once its step is done,
    // the suggestions when the refining starts, the final ranking after the last final vote.
    if (!over) {
      const by = (obj, p) => Object.fromEntries(Object.entries(obj).filter(([a]) => done(`${p}/${a}`)));
      X.reviews = S.reviews && begun('review') ? Object.fromEntries(Object.entries(S.reviews).map(([b, rv]) => [b, by(rv, 'review')])) : null;
      X.suggestions = S.suggestions && begun('refine') ? S.suggestions : null;
      X.refined = S.refined && begun('refine') ? by(S.refined, 'refine') : null;
      X.final_votes = S.final_votes && begun('final') ? by(S.final_votes, 'final') : null;
      if (!allDone('final')) for (const k of ['final_ranking', 'final_winner', 'final_tie', 'final_winner_by', 'agents_final_winner']) X[k] = null;
      if (!(begun('build') && allDone('build'))) X.refine_skipped = null;
    }
    const iso = t => new Date(wall(Date.parse(t))).toISOString();
    X.questions = (S.questions || []).filter(q => Date.parse(q.asked) <= r).map(q => q.answered && Date.parse(q.answered) <= r ? { ...q, asked: iso(q.asked), answered: iso(q.answered) } : { ...q, asked: iso(q.asked), answer: null, answered: null });
    // An agent waiting for an answer shows as asking, as it did live.
    for (const q of X.questions) if (!q.answered && X.steps[q.step]) X.steps[q.step].status = 'asking';
    if (X.human) {
      const H = X.human;
      if (H.pick && !at(H.pick)) H.pick = null;
      if (!over) {
        H.ratings = null;
        for (const k of ['ideas', 'review', 'final']) if (H[k] && !at(H[k])) H[k] = null;
        if (H.winner && !at(H.winner)) {
          H.winner = null;
          // Until the person picked, the agents' final vote held.
          if (X.final_ranking && S.final_winner_by === 'you') { X.final_winner = S.agents_final_winner; X.final_winner_by = 'agents'; X.agents_final_winner = null; }
        }
      }
    }
    // Where the run waited for the person, as it did live.
    if (!over) {
      const H = X.human || {};
      X.waiting_for = S.play && allDone('ideas') && !begun('vote') && !H.ideas ? 'your ideas'
        : S.review_by_me && allDone('review') && !begun('refine') && !H.review ? 'your review'
          : S.final_decide === 'me' && allDone('final') && !H.winner ? 'your pick of the winner' : null;
      X.error = null;
    }
    return X;
  }

  // ---- The API page.js calls ----
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts = {}) => {
    const u = new URL(url, location.href);
    if (!u.pathname.startsWith('/api/') && !u.pathname.includes('/api/')) return realFetch(url, opts);
    const p = u.pathname.slice(u.pathname.indexOf('/api/') + 5).split('/').filter(Boolean).map(decodeURIComponent);
    if ((opts.method || 'GET') !== 'GET') return json({ error: 'This is a demo: it replays a saved run. Install the app to run your own.' }, 400);
    if (p[0] === 'agents') return json({ file: 'demo', out: 'demo', presets: [], instructions: [{ id: 'claude', label: 'Claude' }], agents: [] });
    if (p[0] !== 'runs') return json({ error: 'not in the demo' }, 404);
    if (!playing) return p.length === 1 ? json([]) : json({ error: 'No replay is playing.' }, 404);
    const S = stateAt(playing.run, Date.now());
    if (p.length === 1) return json([{ id: S.id, problem: S.problem.slice(0, 160), phase: S.phase, started: S.started, agents: S.agents.map(a => a.label) }]);
    if (p[2] === 'file') {
      const f = playing.run.files[u.searchParams.get('path') || ''];
      return f != null ? new Response(f, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }) : json({ error: 'This file is not part of the demo. In the app, every file of the run can be opened.' }, 404);
    }
    return json(S);
  };

  // ---- Slides, then the replay ----
  const h = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) k.startsWith('on') ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
    for (const c of kids.flat()) if (c != null) e.append(c instanceof Node ? c : String(c));
    return e;
  };
  const deck = h('div', { class: 'deck', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Demo' });
  const bar = h('div', { class: 'replaybar', hidden: '' });

  function home() {
    if (DEMO.close) DEMO.close(); // the page stops polling before the replay goes away
    playing = null; bar.hidden = true; deck.hidden = false;
    deck.replaceChildren(h('div', { class: 'slide' },
      h('h1', {}, DEMO.title || 'agent-brainstorm, a demo'),
      h('p', {}, DEMO.intro || ''),
      h('div', { class: 'cards' }, DEMO.runs.map((run, k) => h('button', { class: 'pick', onclick: () => slides(k, 0) }, h('b', {}, run.title), h('span', {}, run.subtitle || '')))),
      h('p', { class: 'small' }, 'Everything here is a replay of runs made on a laptop with real agents. ', h('a', { href: DEMO.repo || '#' }, 'Get the app'), ' to run your own.')));
  }
  function slides(k, i) {
    const run = DEMO.runs[k], s = run.slides[i];
    deck.replaceChildren(h('div', { class: 'slide' },
      h('p', { class: 'small' }, `${run.title} · ${i + 1} of ${run.slides.length}`),
      h('h1', {}, s.title),
      ...(s.text || []).map(t => h('p', {}, t)),
      s.image ? h('img', { src: s.image, alt: s.alt || '' }) : null,
      h('div', { class: 'nav' },
        h('button', { onclick: () => (i ? slides(k, i - 1) : home()) }, i ? 'Back' : 'All demos'),
        i + 1 < run.slides.length ? h('button', { class: 'go', onclick: () => slides(k, i + 1) }, 'Next') : h('button', { class: 'go', onclick: () => play(k) }, 'Watch the run'))));
  }
  function play(k, speed = 1) {
    DEMO.close();
    const run = DEMO.runs[k];
    playing = { run, t0: Date.now(), speed };
    deck.hidden = true; bar.hidden = false;
    const start = Date.parse(run.state.started);
    const duration = Date.parse(run.state.finished) - start;
    const times = [...new Set(Object.values(run.state.steps).map(st =>
      Math.ceil((st.started - start) * LENGTH / duration)))].sort((a,b) => a-b);
    const elapsed = () => Math.min(LENGTH, (Date.now() - playing.t0) * speed);
    const label = h('span', {});
    const progress = h('progress', {max: LENGTH, 'aria-label':'Replay progress'});
    const faster = h('button', { onclick: () => {
      const t = elapsed();
      playing.speed = speed = speed === 1 ? 4 : 1;
      playing.t0 = Date.now() - t / speed;
      faster.textContent = speed === 1 ? 'Faster' : 'Normal speed';
    }}, speed === 1 ? 'Faster' : 'Normal speed');
    const next = h('button', { onclick: () => {
      const t = elapsed();
      const target = times.find(x => x > t + 50) || LENGTH;
      playing.t0 = Date.now() - target / speed;
      DEMO.open(run.state.id);
      update();
    }}, 'Next stage');
    function update() {
      const t = elapsed();
      progress.value = t;
      label.textContent = t >= LENGTH ? run.title + ' · Replay complete' :
        run.title + ' · ' + Math.floor(t / 1000) + ' / 90s';
      next.disabled = faster.disabled = t >= LENGTH;
    }
    const session = playing;
    function tick() {
      if (playing !== session) return;
      update();
      if (elapsed() < LENGTH) setTimeout(tick, 200);
    }
    bar.replaceChildren(label, progress, next, faster,
      h('button', { onclick: () => play(k, speed) }, 'Restart'),
      h('a', { href: backUrl }, backLabel));
    tick();
    DEMO.open(run.state.id);
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.body.append(deck, bar);
    const n = document.getElementById('new');
    n.textContent = backLabel;
    n.addEventListener('click', e => {
      e.stopImmediatePropagation();
      location.href = backUrl;
    }, true);
    if (DEMO.runs.length === 1) play(0);
    else home();
  });
})();
