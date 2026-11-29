// The brainstorm page (app/server.js). Agent text is always set as
// text, never as HTML.
(() => {
  const KEY = new URLSearchParams(location.hash.slice(1)).get('k') || '';
  const $ = s => document.querySelector(s);
  const view = $('#view');
  let current = null, timer = null, info = null, seq = 0;

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
    return e;
  }

  async function call(method, url, body) {
    const r = await fetch(url, { method, headers: { 'X-Brainstorm-Key': KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const type = r.headers.get('content-type') || '';
    const data = type.includes('json') ? await r.json() : await r.text();
    if (!r.ok) throw new Error(data && data.error || `HTTP ${r.status}`);
    return data;
  }

  const PH = { setup: 'Getting ready', brief: 'Brief', questions: 'Questions', choose: 'Your choice', research: 'Research', ideas: 'Ideas', vote: 'Vote', build: 'Build', review: 'Review', refine: 'Refine', final: 'Final vote', done: 'Done', failed: 'Stopped by an error', stopped: 'Stopped' };
  const ENDED = ['done', 'failed', 'stopped'];
  // A duration, short and readable: 12 s, 4.5 min, 23 min, 1 h 5 min.
  const dur = ms => {
    if (ms == null || !isFinite(ms)) return '';
    ms = Math.max(0, ms);
    if (ms < 60000) return `${Math.round(ms / 1000)} s`;
    if (ms < 600000) return `${Math.round(ms / 6000) / 10} min`;
    if (ms < 3600000) return `${Math.round(ms / 60000)} min`;
    return `${Math.floor(ms / 3600000)} h ${Math.round(ms % 3600000 / 60000)} min`;
  };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // ---- Runs list ----
  async function loadRuns() {
    let list = [];
    try { list = await call('GET', '/api/runs'); } catch (e) { if (!current) view.replaceChildren(h('p', { class: 'msg' }, e.message)); return; }
    $('#runs').replaceChildren(...list.map(r => h('button', { class: 'runlink' + (current === r.id ? ' on' : ''), onclick: () => openRun(r.id) },
      r.problem.split('\n')[0].slice(0, 70), h('small', {}, h('i', { class: 'dot ' + r.phase, 'aria-hidden': 'true' }), `${PH[r.phase] || r.phase} · ${r.agents.join(', ')} · ${r.started.slice(0, 16).replace('T', ' ')}`))));
  }

  // ---- New run form ----
  async function form() {
    current = null; seq++; clearTimeout(timer); loadRuns();
    try { info = await call('GET', '/api/agents'); } catch (e) { view.replaceChildren(h('p', { class: 'msg' }, e.message)); return; }
    const saved = (() => { try { return JSON.parse(localStorage.getItem('brainstorm-form') || '{}'); } catch { return {}; } })();
    const problem = h('textarea', { id: 'problem', placeholder: 'What should the agents explore? Describe the problem, the goal, and what a good result looks like.' });
    problem.value = saved.problem || '';
    const context = h('input', { type: 'text', id: 'context', placeholder: '~/projects/my-app  or  https://github.com/owner/repo  (optional)' });
    context.value = saved.context || '';
    const boxes = info.agents.map(a => {
      const cb = h('input', { type: 'checkbox', value: a.id, disabled: !a.available });
      cb.checked = a.available && (saved.agents ? saved.agents.includes(a.id) : true);
      return h('label', { class: 'agent' + (a.available ? '' : ' off') }, cb, h('span', {}, a.label, ' ', h('small', {}, a.available ? `${a.model || 'default model'}${a.web ? ' · web' : ''}` : 'not installed')));
    });
    const num = (id, v, min, max) => { const i = h('input', { type: 'number', id, min, max }); i.value = String(v); return i; };
    const ideas = num('ideas', saved.ideas_per_agent || 3, 1, 10), top = num('top', saved.top || 2, 1, 10), mins = num('mins', saved.build_minutes || 30, 1, 180);
    const research = h('select', { id: 'research' },
      h('option', { value: 'off' }, 'No: start from the ideas'),
      h('option', { value: 'shared' }, 'Yes, and everyone reads everyone\'s findings'),
      h('option', { value: 'own' }, 'Yes, but each agent keeps its own findings'));
    research.value = saved.research || 'off';
    const instr = h('select', { id: 'instructions' }, info.instructions.map(x => h('option', { value: x.id }, x.label)));
    instr.value = info.instructions.some(x => x.id === saved.instructions) ? saved.instructions : 'claude';
    const criteria = h('textarea', { id: 'criteria', rows: '3', style: 'min-height:80px', placeholder: 'One per line, for example:\nValue for the people who will use it\nCan be built well in the time given\nOriginality' });
    criteria.value = saved.criteria || '';
    const maxWords = num('maxwords', saved.max_words || 0, 0, 500);
    const briefBy = h('select', { id: 'brief' }, h('option', { value: '' }, 'I do: what I write above is the brief'),
      info.agents.filter(a => a.available).map(a => h('option', { value: a.id }, `${a.label} writes it from what I write above (a goal, even one line)`)));
    briefBy.value = info.agents.some(a => a.available && a.id === saved.brief_by) ? saved.brief_by : '';
    const decide = h('select', { id: 'decide' }, h('option', { value: 'agents' }, 'The agents\' vote'), h('option', { value: 'me' }, 'Me: the run waits for my choice after the vote'));
    decide.value = saved.decide === 'me' ? 'me' : 'agents';
    const blind = h('input', { type: 'checkbox', id: 'blind' });
    blind.checked = !!saved.blind;
    const ask = h('input', { type: 'checkbox', id: 'ask' }), help = h('input', { type: 'checkbox', id: 'help' });
    ask.checked = !!saved.ask; help.checked = !!saved.help;
    const playMe = h('input', { type: 'checkbox', id: 'play' }), refine = h('input', { type: 'checkbox', id: 'refine' }), reviewMe = h('input', { type: 'checkbox', id: 'reviewme' });
    playMe.checked = !!saved.play; refine.checked = saved.refine !== false; reviewMe.checked = !!saved.review_by_me;
    const finalBy = h('select', { id: 'finalby' }, h('option', { value: 'agents' }, 'The agents\' final vote'), h('option', { value: 'me' }, 'Me: the run waits for my pick after their vote'));
    finalBy.value = saved.final_decide === 'me' ? 'me' : 'agents';
    let example = saved.example || '';
    const presets = info.presets || [];
    const exSel = h('select', { id: 'example' }, h('option', { value: '' }, 'None: write your own'), presets.map(x => h('option', { value: x.id }, x.label)));
    exSel.value = presets.some(x => x.id === example) ? example : '';
    const exWhy = h('small', { class: 'note' }, (presets.find(x => x.id === exSel.value) || {}).why || '');
    exSel.addEventListener('change', () => {
      const x = presets.find(p => p.id === exSel.value);
      example = x ? x.id : '';
      exWhy.textContent = x ? x.why || '' : '';
      if (!x) return;
      problem.value = x.problem; context.value = x.context || ''; research.value = x.research || 'off';
      criteria.value = (x.criteria || []).join('\n'); ideas.value = String(x.ideas_per_agent || 3); top.value = String(x.top || 2); mins.value = String(x.build_minutes || 30);
    });
    const msg = h('span', { class: 'msg' }), checkOut = h('div', { class: 'note' });
    const read = () => ({ problem: problem.value, context: context.value, agents: boxes.map(b => b.querySelector('input')).filter(i => i.checked).map(i => i.value),
      ideas_per_agent: Number(ideas.value), top: Number(top.value), build_minutes: Number(mins.value), research: research.value, criteria: criteria.value, instructions: instr.value,
      max_words: Number(maxWords.value) || 0, blind: blind.checked, example, brief_by: briefBy.value, decide: decide.value, ask: ask.checked, help: help.checked,
      play: playMe.checked, refine: refine.checked, review_by_me: refine.checked && reviewMe.checked, final_decide: finalBy.value });
    const go = h('button', { class: 'go', onclick: async () => {
      const body = read();
      try { localStorage.setItem('brainstorm-form', JSON.stringify(body)); } catch {}
      go.disabled = true; msg.textContent = '';
      try { const { id } = await call('POST', '/api/runs', body); openRun(id); } catch (e) { msg.textContent = e.message; go.disabled = false; }
    } }, 'Start');
    const test = h('button', { onclick: async () => {
      test.disabled = true; checkOut.textContent = 'Asking each agent to read one file and write one file… (up to a few minutes)';
      try {
        const { results } = await call('POST', '/api/check', { agents: read().agents });
        checkOut.replaceChildren(...results.map(r => h('div', {}, `${r.id}: ${r.why ? '✗ ' + r.why : `✓ reads and writes${r.web ? ', and reads the web' : ''}`}`, r.tail ? h('pre', {}, r.tail) : null)));
      } catch (e) { checkOut.textContent = e.message; }
      test.disabled = false;
    } }, 'Test the agents first');
    // The steps this run will take, drawn again whenever a choice changes.
    const flow = h('ol', { class: 'flow', 'aria-label': 'The steps of this run' });
    const drawFlow = () => {
      const me = t => h('small', {}, t);
      const steps = [
        briefBy.value ? ['Brief', me('an agent writes it')] : null,
        ask.checked ? ['Questions', me('to you')] : null,
        research.value !== 'off' ? ['Research', null] : null,
        ['Ideas', playMe.checked ? me('yours too') : null],
        ['Vote', decide.value === 'me' ? me('you choose') : null],
        ['Build', null],
        refine.checked ? ['Review', reviewMe.checked ? me('you too') : null] : null,
        refine.checked ? ['Refine', null] : null,
        refine.checked ? ['Final vote', finalBy.value === 'me' ? me('you pick') : null] : null,
      ].filter(Boolean);
      flow.replaceChildren(...steps.map(([t, sub], k) => h('li', {}, h('b', {}, `${k + 1}. ${t}`), sub ? ' ' : null, sub)));
      reviewMe.disabled = !refine.checked; finalBy.disabled = !refine.checked;
    };
    [briefBy, ask, research, playMe, decide, refine, reviewMe, finalBy].forEach(e => e.addEventListener('change', drawFlow));
    drawFlow();
    const stage = (n, title, sub, ...kids) => h('fieldset', { class: 'stage' }, h('legend', {}, h('span', { class: 'sn' }, n), title, sub ? h('small', {}, ' ' + sub) : null), kids);
    view.replaceChildren(
      h('div', { class: 'flowbox' }, h('p', { class: 'note' }, 'What this run will do. Optional steps appear here when you turn them on below.'), flow),
      stage('1', 'The problem', '',
        ...(presets.length ? [h('label', { for: 'example' }, 'Start from an example ', h('small', {}, 'ready-made software scenarios; they fill in the fields below, which you can still change')), exSel, exWhy] : []),
        h('label', { for: 'problem' }, 'The problem ', h('small', {}, 'what you want explored')), problem,
        h('label', { for: 'brief' }, 'Who writes the brief? ', h('small', {}, 'an agent can turn a short goal into the full problem every step works from')), briefBy,
        h('label', { for: 'context' }, 'Context ', h('small', {}, 'a folder on this computer or a git link the agents can read; they work on a copy')), context),
      stage('2', 'Who takes part', '',
        h('label', {}, 'Agents ', h('small', {}, `from ${info.file}`)), h('div', { class: 'agents' }, boxes),
        h('label', { class: 'check' }, playMe, ' Me too: I propose ideas alongside the agents ', h('small', {}, 'the agents are told; they vote on your ideas without knowing which ones are yours, as they do with each other\'s'))),
      stage('3', 'Before the ideas', 'optional',
        h('label', { for: 'research' }, 'Research first? ', h('small', {}, 'each agent looks into the problem alone (the web where it can, read-only) and brings a few findings with sources')), research,
        h('label', { class: 'check' }, ask, ' Agents may ask me questions before they start ', h('small', {}, 'each can ask up to three; every agent then sees all the questions and your answers, without names'))),
      stage('4', 'Ideas and vote', '',
        h('div', { class: 'row' },
          h('div', {}, h('label', { for: 'ideas' }, 'Ideas per agent'), ideas),
          h('div', {}, h('label', { for: 'maxwords' }, 'Words per idea, at most ', h('small', {}, '0 = no limit')), maxWords),
          h('div', {}, h('label', { for: 'top' }, 'Ideas to build'), top)),
        h('label', { for: 'criteria' }, 'Voting criteria ', h('small', {}, 'optional: each agent scores every idea on each one; leave empty for a single score with a reason')), criteria,
        h('label', { for: 'decide' }, 'Who decides what gets built? ', h('small', {}, 'the agents always vote; with "Me" you choose from their ideas')), decide,
        h('label', { class: 'check' }, blind, ' Let me pick my favourite ideas blind, before I see the votes ', h('small', {}, 'the page hides authors, votes and builds until you have picked or skipped'))),
      stage('5', 'Build', 'every agent builds the chosen ideas, alone, in its own copy',
        h('div', { class: 'row' }, h('div', {}, h('label', { for: 'mins' }, 'Minutes to build ', h('small', {}, 'also for refining')), mins))),
      stage('6', 'Review, refine, final vote', 'on by default',
        h('label', { class: 'check' }, refine, ' Review and refine the builds ', h('small', {}, 'each agent reviews the others\' builds without names and suggests changes; each builder decides which to make; then everyone votes on the refined builds')),
        h('label', { class: 'check sub' }, reviewMe, ' I review the builds too ', h('small', {}, 'the run waits for your review; the builders see your suggestions marked as yours')),
        h('label', { for: 'finalby' }, 'Who picks the winner? '), finalBy),
      h('details', { class: 'stage more' }, h('summary', {}, 'More options'),
        h('label', { class: 'check' }, help, ' Agents may stop and ask me for help at any step ', h('small', {}, 'an agent with a doubt stops and asks; its step starts again with your answer (at most twice per step)')),
        h('label', { for: 'instructions' }, 'Instructions written by ', h('small', {}, 'which agent wrote the prompts for the first round; add one with: npm run write-prompts -- <agent>')), instr),
      h('div', { class: 'actions' }, go, test, msg),
      checkOut,
      h('p', { class: 'note' }, `Each agent reads (and later edits) only a copy in the run folder: ${info.out}. Nothing is pushed or published.`));
  }

  // ---- A run ----
  // The view holds three parts: a notice line, the run (rebuilt when the state
  // changes) and the file viewer (kept as it is, so its scroll survives).
  const notice = h('p', { class: 'msg', hidden: true });
  const runRoot = h('div', { id: 'run' });
  const fileBox = h('div', { id: 'file' });
  let lastJSON = '', openFiles = [], lastSay = '';
  // What the person is typing in the run's own forms, kept across redraws.
  const drafts = new Map();

  async function openRun(id) {
    const fresh = current !== id;
    const my = ++seq;
    current = id; clearTimeout(timer);
    if (fresh) {
      lastJSON = ''; openFiles = []; fileBox.replaceChildren(); drafts.clear();
      runRoot.replaceChildren(h('p', { class: 'note' }, 'Loading…'));
    }
    if (!view.contains(runRoot)) view.replaceChildren(notice, runRoot, fileBox);
    if (fresh) window.scrollTo(0, 0);
    loadRuns();
    let S;
    try { S = await call('GET', `/api/runs/${encodeURIComponent(id)}`); } catch (e) {
      if (my !== seq) return;
      notice.hidden = false;
      notice.textContent = fresh ? e.message : `Could not refresh (${e.message}); trying again…`;
      if (!fresh) timer = setTimeout(() => openRun(id), 4000);
      return;
    }
    if (my !== seq) return; // the reader opened something else meanwhile
    notice.hidden = true;
    const drawn = update(S);
    // Keep asking while the run goes on, or while a redraw waits for the reader's selection.
    if (!ENDED.includes(S.phase) || !drawn) timer = setTimeout(() => openRun(id), 2000);
  }

  // Redraws only when the state changed, and keeps the reader's place:
  // open/closed boxes, inner scrolls, the element at the top of the screen,
  // the keyboard focus, and any text being selected (the redraw waits).
  function update(S) {
    const json = JSON.stringify(S);
    if (json === lastJSON) return true;
    const sel = window.getSelection();
    if (lastJSON && sel && !sel.isCollapsed && sel.rangeCount && runRoot.contains(sel.getRangeAt(0).commonAncestorContainer)) return false;
    const keep = lastJSON ? capture() : null;
    render(S);
    restore(keep);
    lastJSON = json;
    tick();
    return true;
  }

  function capture() {
    const det = new Map(), sc = new Map();
    runRoot.querySelectorAll('details[data-k]').forEach(d => det.set(d.dataset.k, d.open));
    runRoot.querySelectorAll('[data-s]').forEach(e => sc.set(e.dataset.s, { top: e.scrollTop, left: e.scrollLeft, bottom: e.scrollTop + e.clientHeight >= e.scrollHeight - 4 }));
    let anchor = null;
    if (window.scrollY > 0) {
      let inner = null, below = null;
      for (const e of runRoot.querySelectorAll('[data-a]')) {
        const r = e.getBoundingClientRect();
        if (!r.height) continue;
        if (r.top < 0 && r.bottom > 0) inner = { k: e.dataset.a, top: r.top };
        else if (r.top >= 0 && !below) below = { k: e.dataset.a, top: r.top };
      }
      anchor = inner || below;
    }
    const ae = document.activeElement;
    let focus = null;
    if (ae && runRoot.contains(ae)) focus = ae.dataset.f ? 'f:' + ae.dataset.f : ae.tagName === 'SUMMARY' && ae.parentElement.dataset.k ? 'k:' + ae.parentElement.dataset.k : null;
    return { det, sc, anchor, focus };
  }

  function restore(keep) {
    if (keep) runRoot.querySelectorAll('details[data-k]').forEach(d => { if (keep.det.has(d.dataset.k)) d.open = keep.det.get(d.dataset.k); });
    runRoot.querySelectorAll('[data-s]').forEach(e => {
      const s = keep && keep.sc.get(e.dataset.s);
      if (e.hasAttribute('data-follow') && (!s || s.bottom)) e.scrollTop = e.scrollHeight;
      else if (s) { e.scrollTop = s.top; e.scrollLeft = s.left; }
    });
    if (!keep) return;
    if (keep.anchor) {
      const e = [...runRoot.querySelectorAll('[data-a]')].find(x => x.dataset.a === keep.anchor.k);
      if (e) { const d = e.getBoundingClientRect().top - keep.anchor.top; if (Math.abs(d) >= 1) window.scrollBy(0, d); }
    }
    if (keep.focus) {
      const [kind, k] = [keep.focus.slice(0, 1), keep.focus.slice(2)];
      const e = kind === 'f' ? [...runRoot.querySelectorAll('[data-f]')].find(x => x.dataset.f === k)
        : ([...runRoot.querySelectorAll('details[data-k]')].find(x => x.dataset.k === k) || {}).firstElementChild;
      if (e) e.focus({ preventScroll: true });
    }
  }

  // Clocks and time bars tick every second without redrawing anything.
  function tick() {
    const now = Date.now();
    runRoot.querySelectorAll('[data-since]').forEach(e => { e.textContent = (e.dataset.pre || '') + dur(now - Number(e.dataset.since)); });
    runRoot.querySelectorAll('[data-budget]').forEach(e => { e.style.width = Math.min(100, (now - Number(e.dataset.start)) / Number(e.dataset.budget) * 100).toFixed(1) + '%'; });
  }
  setInterval(tick, 1000);

  const label = (S, id) => id === 'you' ? 'You' : (S.agents.find(a => a.id === id) || {}).label || id;
  const since = (ms, pre = '') => h('span', { 'data-since': String(ms), 'data-pre': pre }, pre + dur(Date.now() - ms));
  const jump = id => { const e = document.getElementById(id); if (e) e.scrollIntoView({ block: 'start' }); };
  const phaseNames = S => [...(S.brief_by ? ['brief'] : []), ...(S.ask ? ['questions'] : []), ...(S.research_mode && S.research_mode !== 'off' ? ['research'] : []), 'ideas', 'vote', ...(S.decide === 'me' ? ['choose'] : []), 'build', ...(S.refine ? ['review', 'refine', 'final'] : [])];
  const clean = s => String(s || '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').trim();
  const lastLine = t => { const l = String(t || '').split('\n').map(s => s.trim()).filter(Boolean).pop() || ''; return l.length > 160 ? l.slice(0, 157) + '…' : l; };
  const firstSentence = t => { const s = clean(t).replace(/\s+/g, ' '); const m = /^.{20,220}?[.!?](\s|$)/.exec(s); return m ? m[0].trim() : s.length > 220 ? s.slice(0, 217) + '…' : s; };

  // ---- Reading the agents' fixed reply formats ----

  // Research: FINDING / SOURCE lines, then SURPRISE / SOURCE. Lines without a label continue the one before.
  function parseResearch(t) {
    const items = [];
    let cur = null, field = 'text';
    for (const raw of String(t || '').split('\n')) {
      const m = /^[\s>*_#•\-–\d.)]*(FINDING|SOURCE|SURPRISE)S?\b[\s*_]*(?:\d+\s*)?[*_]*\s*[:\-–—]\s*[*_]*\s*(.*)$/i.exec(raw);
      if (m) {
        const kind = m[1].toLowerCase();
        if (kind === 'source') { if (cur) { cur.source = cur.source ? cur.source + '; ' + m[2] : m[2]; field = 'source'; } }
        else { cur = { kind, text: m[2], source: '' }; items.push(cur); field = 'text'; }
      } else if (cur && raw.trim()) cur[field] = (cur[field] ? cur[field] + ' ' : '') + raw.trim();
    }
    return items;
  }

  // Build report: WHAT I BUILT / HOW TO SEE IT / NOT DONE, each possibly over several lines.
  function parseReport(t) {
    const out = { pre: [], built: [], how: [], not: [] }, key = { 'what i built': 'built', 'how to see it': 'how', 'not done': 'not' };
    let cur = 'pre', found = false;
    for (const line of String(t || '').split('\n')) {
      const m = /^[\s>*_#•\-\d.)]*(WHAT I BUILT|HOW TO SEE IT|NOT DONE)\b[\s*_]*(?:[:\-–—][\s*_]*(.*)|$)/i.exec(line);
      if (m) { cur = key[m[1].toLowerCase()]; found = true; if (m[2]) out[cur].push(m[2]); } else out[cur].push(line);
    }
    const j = a => clean(a.join('\n').replace(/^\n+|\s+$/g, ''));
    return { found, pre: j(out.pre), built: j(out.built), how: j(out.how), not: j(out.not) };
  }

  // A source line: shown as text; a web address in it becomes a link (http and https only).
  function src(s) {
    s = clean(s);
    if (!s) return null;
    const shown = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1 ($2)');
    const u = /https?:\/\/[^\s<>()[\]"'`]+/.exec(s);
    const url = u && u[0].replace(/[.,;:]+$/, '');
    const txt = shown.length > 110 ? shown.slice(0, 107) + '…' : shown;
    return h('small', { class: 'src', title: shown }, 'Source: ', url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, txt) : txt);
  }

  // ---- Pieces of a run ----

  function stepStatus(st) {
    if (!st) return h('span', { class: 'st' }, 'waiting');
    if (st.status === 'running') return h('span', { class: 'st running' }, since(st.started, 'working… '));
    if (st.status === 'asking') return h('span', { class: 'st asking' }, 'waiting for your answer');
    if (st.status === 'done') return h('span', { class: 'st done' }, `done in ${dur(st.ms)}${st.why ? ` (${st.why})` : ''}`);
    return h('span', { class: 'st failed' }, `failed: ${st.why}`);
  }

  // While an agent works: its last few lines, the rest one click away.
  const TAIL = 5;
  function liveBox(name, st) {
    const text = (st.live && (st.live.out || st.live.err)) || '';
    if (!text.trim()) return h('p', { class: 'note' }, 'Started; nothing printed yet.');
    const lines = text.replace(/\s+$/, '').split('\n');
    const tail = lines.slice(-TAIL).map(l => l.length > 220 ? l.slice(0, 217) + '…' : l).join('\n');
    return h('div', { class: 'live' },
      h('pre', { class: 'tail', 'aria-label': 'latest output' }, tail),
      lines.length > TAIL ? h('details', { 'data-k': 'live:' + name }, h('summary', {}, `all output so far (${lines.length} lines)`), h('pre', { 'data-s': 'live:' + name, 'data-follow': '' }, text)) : null);
  }

  function stepCard(S, name, title, body) {
    const st = S.steps[name];
    const running = st && st.status === 'running';
    return h('div', { class: 'card' + (st ? ' is-' + st.status : ''), 'data-a': name },
      h('h3', {}, h('span', {}, title), stepStatus(st)),
      running ? (body || liveBox(name, st)) : body,
      st && !running && st.live && st.live.err ? h('details', { class: 'log', 'data-k': name + ':err' }, h('summary', {}, 'what the agent printed while working'), h('pre', { 'data-s': name + ':err' }, st.live.err)) : null);
  }

  function head(S) {
    const first = S.problem.split('\n')[0];
    const R = S.research_mode && S.research_mode !== 'off';
    return h('div', { class: 'runhead', 'data-a': 'head' },
      h('div', { class: 'titlerow' },
        h('h2', { class: 'title' }, first.length > 200 ? first.slice(0, 197) + '…' : first),
        ENDED.includes(S.phase) ? null : h('button', { class: 'stop', 'data-f': 'stop', onclick: async e => {
          if (!confirm('Stop this run? Agents still working are stopped; what is done so far is kept.')) return;
          e.currentTarget.disabled = true;
          try { await call('POST', `/api/runs/${encodeURIComponent(S.id)}/stop`); } catch (err) { notice.hidden = false; notice.textContent = err.message; }
        } }, 'Stop this run')),
      h('details', { class: 'about', 'data-k': 'about' }, h('summary', {}, 'The full problem and the run settings'),
        h('div', { class: 'problem' }, S.problem),
        h('ul', { class: 'settings note' },
          h('li', {}, 'Agents: ', S.agents.map(a => a.label + (a.model ? ` (${a.model})` : '')).join(', ')),
          h('li', {}, `${S.ideas_per_agent} ideas each · ${S.top} carried forward · ${S.build_minutes} minutes to build${S.max_words ? ` · at most ${S.max_words} words per idea` : ''}${S.human && S.human.blind ? ' · blind pick first' : ''}`),
          S.example ? h('li', {}, 'Example: ' + S.example) : null,
          S.goal ? h('li', {}, `Brief written by ${label(S, S.brief_by)} from your goal: "${S.goal}"`) : null,
          h('li', {}, S.decide === 'me' ? 'What gets built: your choice (the run waits for you after the vote)' : 'What gets built: the agents\' vote'),
          h('li', {}, R ? `Research: ${S.research_mode === 'shared' ? 'shared with everyone' : 'each agent keeps its own'}` : 'No research step'),
          S.criteria && S.criteria.length ? h('li', {}, 'Criteria: ' + S.criteria.join('; ')) : null,
          h('li', {}, `Instructions by ${S.instructions_label || 'Claude'}`),
          h('li', {}, S.context ? 'Context: ' + S.context : 'No context'),
          h('li', {}, 'Folder: ' + S.dir))));
  }

  // ---- Progress strip ----

  // Each phase: waiting, now, past (finished) or halt (where a stopped run ended), with its agents' counts.
  function progress(S) {
    const names = phaseNames(S), ended = ENDED.includes(S.phase);
    let at = S.phase === 'done' ? names.length : names.indexOf(S.phase);
    if (at < 0 && ended) names.forEach((n, k) => { if (S.agents.some(a => S.steps[`${n}/${a.id}`])) at = k; });
    return names.map((n, k) => {
      const steps = S.agents.map(a => S.steps[`${n}/${a.id}`]).filter(Boolean);
      const c = s => steps.filter(x => x.status === s).length;
      const state = k < at ? 'past' : k === at ? (ended ? 'halt' : 'now') : 'wait';
      if (n === 'questions') { const qs = (S.questions || []).filter(q => q.kind === 'start'); return { n, state, done: c('done'), failed: c('failed'), running: c('running'), total: S.agents.length, open: qs.filter(q => !q.answered).length }; }
      // The brief is one agent's step; the choice is the person's.
      if (n === 'choose') { const d = S.human && S.human.pick ? 1 : 0; return { n, state, done: d, failed: 0, running: 0, total: 1 }; }
      // Only the agents that built something refine.
      const total = n === 'brief' ? 1 : n === 'refine' && S.suggestions ? Object.keys(S.suggestions).length : S.agents.length;
      return { n, state, done: c('done'), failed: c('failed'), running: c('running'), total, mine: S.waiting_for && n === S.phase };
    });
  }

  const ICON = { past: '✓', now: '●', wait: '○', halt: '✕' };
  function phasePills(S, prog) {
    const sub = p => p.n === 'questions' && p.state === 'now' && p.open ? `${p.open} waiting for you` : p.n === 'choose' && p.state === 'now' ? 'waiting for you' : p.n === 'choose' && p.state === 'past' ? (S.winners_by === 'you' ? 'you chose' : 'left to the vote') : p.mine && p.state === 'now' ? 'waiting for you' : p.state === 'wait' ? 'waiting' : p.state === 'halt' ? 'stopped here'
      : `${p.done}/${p.total} done${p.failed ? ` · ${p.failed} failed` : ''}${p.state === 'now' && p.running ? ` · ${p.running} working` : ''}`;
    const pill = (cls, icon, name, small, pct, onclick, extra = {}) => h('button', { class: 'ph ' + cls, onclick, disabled: cls === 'wait', ...extra },
      h('span', { class: 'ic', 'aria-hidden': 'true' }, icon), h('span', { class: 'nm' }, name), h('small', {}, small),
      pct != null ? h('i', { class: 'bar', style: `width:${pct}%` }) : null);
    return h('nav', { class: 'phases', 'aria-label': 'Progress of the run' },
      prog.map(p => pill(p.state, ICON[p.state], PH[p.n], sub(p), p.total ? Math.round((p.done + p.failed) / p.total * 100) : 0,
        () => jump('sec-' + p.n), { 'aria-current': p.state === 'now' ? 'step' : null, 'data-f': 'ph:' + p.n })),
      S.phase === 'done' ? pill('past', '✓', 'Done', 'see the result', null, () => jump('sec-results'), { 'data-f': 'ph:done' })
        : ['failed', 'stopped'].includes(S.phase) ? pill('halt', '✕', PH[S.phase], S.winners ? 'see what came out' : '', null, () => jump(S.winners ? 'sec-results' : 'sec-' + (prog.find(p => p.state === 'halt') || prog[0]).n), { 'data-f': 'ph:end' })
          : pill('wait', '○', 'Done', 'the result', null, null));
  }

  function headline(S, prog) {
    if (S.phase === 'setup') return 'Getting ready: copying the material for the agents.';
    const open = openQuestions(S).length;
    if (open && !ENDED.includes(S.phase)) return `Your turn: ${open === 1 ? 'an agent has a question' : `the agents have ${open} questions`} for you. The run waits for your answers.`;
    if (S.phase === 'questions') return 'Questions: each agent is deciding what to ask you before it starts.';
    if (S.phase === 'choose') return 'Your turn: choose the ideas the agents will build. Their vote is below.';
    if (S.waiting_for && !ENDED.includes(S.phase)) return `Your turn: ${S.waiting_for === 'your ideas' ? 'write your ideas. The agents have written theirs' : S.waiting_for === 'your review' ? 'review the builds. The agents have reviewed them' : 'pick the winner. The agents\' final vote is below'}, and the run waits for you.`;
    if (S.phase === 'failed') return 'Stopped by an error' + (S.error ? ': ' + S.error : '.');
    if (S.phase === 'stopped') return 'Stopped before the end. What was done so far is below.';
    if (S.phase === 'done' && S.final_winner) return `Finished. The winner is ${label(S, S.final_winner)}'s build${S.final_winner_by === 'you' ? ', your pick' : ', by the agents\' final vote'}.`;
    if (S.phase === 'done') {
      const built = S.builds ? Object.values(S.builds).filter(b => b.files.length).length : 0;
      return `Finished. ${plural((S.winners || []).length, 'idea')} carried forward; ${plural(built, 'agent')} built ${(S.winners || []).length > 1 ? 'them' : 'it'}.`;
    }
    const p = prog.find(x => x.state === 'now');
    const k = prog.indexOf(p);
    return p ? `Now: ${PH[p.n]} (step ${k + 1} of ${prog.length}) · ${p.done} of ${p.total} agents done` : PH[S.phase] || S.phase;
  }

  // What each agent is doing right now, in one line, with its latest output line.
  function agentRows(S, names) {
    return h('ul', { class: 'who' }, S.agents.map(a => {
      let name = null;
      for (const n of names) if (S.steps[`${n}/${a.id}`]) name = `${n}/${a.id}`;
      const st = name && S.steps[name], ph = name ? PH[name.split('/')[0]] : '';
      let state = 'wait', what, line = '', bar = null;
      if (!st) what = S.phase === 'setup' ? 'getting ready' : ENDED.includes(S.phase) ? 'did nothing' : 'waiting';
      else if (st.status === 'running') {
        state = 'running'; what = [`${ph}: working · `, since(st.started)];
        line = lastLine(st.live && (st.live.out || st.live.err));
        if (name.startsWith('build/')) {
          const budget = (S.build_minutes || 30) * 60000;
          bar = h('span', { class: 'budget', title: `${S.build_minutes} minutes to build` },
            h('i', { 'data-budget': String(budget), 'data-start': String(st.started), style: `width:${Math.min(100, (Date.now() - st.started) / budget * 100).toFixed(1)}%` }));
          what.push(` of ${S.build_minutes} min`);
        }
      } else if (st.status === 'asking') { state = 'asking'; what = `${ph}: stopped to ask you a question`; }
      else if (st.status === 'failed') { state = 'failed'; what = `${ph}: failed (${st.why})`; }
      else {
        state = 'done';
        const behind = !ENDED.includes(S.phase) && name.split('/')[0] === S.phase;
        what = S.phase === 'done' ? `finished · ${ph.toLowerCase()} took ${dur(st.ms)}` : `${ph}: done in ${dur(st.ms)}${behind ? (openQuestions(S).length ? ' · waiting for your answers' : ' · waiting for the others') : ''}`;
      }
      return h('li', { class: state }, h('span', { class: 'dot', 'aria-hidden': 'true' }), h('b', {}, a.label), h('span', { class: 'what' }, what),
        bar, line ? h('span', { class: 'line', title: line }, line) : null, room(S, a));
    }));
  }

  // The agent's "room": what it could do in this run, and what went wrong on the way.
  // Agents with different tools work in different rooms: that limits what a run says about the model.
  function room(S, a) {
    if (!('web' in a)) return null; // runs from before the room was recorded
    const R = S.research_mode && S.research_mode !== 'off';
    const steps = Object.entries(S.steps).filter(([k]) => k.endsWith('/' + a.id));
    const retried = steps.filter(([, st]) => st.tries > 1), failed = steps.filter(([, st]) => st.status === 'failed');
    const tag = (ok, text, title) => h('span', { class: 'rt ' + (ok ? 'yes' : 'no'), title }, (ok ? '✓ ' : '✗ ') + text);
    return h('span', { class: 'room' },
      R ? tag(a.web, 'web', a.web ? 'could search and read the web while researching' : 'researched from its own knowledge and the folder') : null,
      tag(true, 'edits files', 'could change files in its own copy when building'),
      tag(a.can_run, 'runs commands', a.can_run ? 'could run commands in its copy, with no network' : 'could not run anything: no tests, no browser'),
      a.clean_home ? h('span', { class: 'rt', title: 'ran with an empty home folder of its own' }, 'own home') : null,
      retried.map(([k, st]) => h('span', { class: 'rt warn', title: `first try failed (${st.first_why}); tried again` }, `${k.split('/')[0]}: retried`)),
      failed.map(([k, st]) => h('span', { class: 'rt no', title: st.why || '' }, `${k.split('/')[0]}: failed`)));
  }

  function statusBox(S, prog) {
    const start = Date.parse(S.started), end = S.finished ? Date.parse(S.finished) : null;
    return h('div', { class: 'status', 'data-a': 'status' },
      h('p', { class: 'headline' + (S.phase === 'failed' ? ' msg' : '') }, headline(S, prog), ' ',
        h('span', { class: 'note' }, ENDED.includes(S.phase) ? (end ? `· took ${dur(end - start)}` : '') : ['· running for ', since(start)])),
      agentRows(S, prog.map(p => p.n)));
  }

  // ---- The result, near the top ----
  function results(S) {
    if (!S.winners || !S.ranking) return null;
    const ideaOf = id => (S.ideas || []).find(i => i.id === id) || {};
    const sum = (b, k) => b.files.reduce((t, f) => t + f[k], 0);
    return h('section', { class: 'sec results', id: 'sec-results', 'data-a': 'sec-results' },
      h('h2', {}, S.phase === 'done' ? 'The result' : 'Carried forward', h('span', { class: 'n' }, S.final_ranking ? 'the winning build, the idea it came from, and what each agent built' : 'the ideas that won the vote, and what each agent built')),
      winnerBox(S),
      story(S),
      S.final_ranking ? h('div', { class: 'subh' }, S.winners.length > 1 ? 'The ideas they built' : 'The idea they built') : null,
      h('div', { class: 'wins' }, S.winners.map((id, k) => {
        const r = S.ranking.find(x => x.id === id) || {}, i = ideaOf(id);
        return h('div', { class: 'wincard', 'data-a': 'w:' + id },
          h('span', { class: 'num', 'aria-hidden': 'true' }, String(k + 1)),
          h('div', {}, h('b', {}, r.title || i.title || id),
            h('div', { class: 'note' }, `${r.mean == null ? 'no votes' : `average ${r.mean.toFixed(1)} from ${plural(r.n, 'vote')}`} · proposed by ${label(S, r.agent || i.agent)}`),
            i.what ? h('p', {}, i.what) : null));
      })),
      S.winners_by === 'you' ? h('p', { class: 'note' }, 'You chose these.', S.agents_winners ? ` The agents' vote had picked: ${S.agents_winners.map(id => ((S.ideas || []).find(i => i.id === id) || {}).title || id).join(' · ')}.` : '') : null,
      S.tie_at_cut && S.winners_by !== 'you' ? h('p', { class: 'note' }, 'There was a tie at the cut: it was broken by lot.') : null,
      S.builds ? h('div', { class: 'buildsum' }, S.agents.map(a => {
        const b = S.builds[a.id], st = S.steps['build/' + a.id], rep = b && parseReport(b.report);
        const md = b && b.files.find(f => /(^|\/)BRAINSTORM\.md$/i.test(f.path));
        return h('div', { class: 'bs' }, h('b', {}, a.label), stepStatus(st),
          b ? h('span', { class: 'note' }, `${plural(b.files.length, 'file')} changed · +${sum(b, 'added')} −${sum(b, 'removed')}`) : null,
          h('button', { class: 'link', 'data-f': 'see:' + a.id, onclick: () => jump('b-' + a.id) }, 'see the build'),
          md ? h('button', { class: 'link', 'data-f': 'md:' + a.id, onclick: () => showFile(`build/${a.id}/${md.path}`) }, 'open BRAINSTORM.md') : null,
          rep && (rep.built || rep.pre) ? h('div', { class: 'teaser' }, firstSentence(rep.built || rep.pre)) : null);
      })) : null);
  }

  // The build that won the final vote (or the person's pick), and the others in order.
  // The person decides the winner and has not yet: the agents' final scores stay hidden until then.
  const pickNow = S => S.final_decide === 'me' && !!S.final_ranking && !(S.human || {}).winner && !ENDED.includes(S.phase);
  function winnerBox(S) {
    if (!S.final_ranking || !S.final_winner || pickNow(S)) return null;
    const r = S.final_ranking.find(x => x.agent === S.final_winner) || {};
    const rest = S.final_ranking.filter(x => x.agent !== S.final_winner);
    const rf = (S.refined || {})[S.final_winner] || {};
    return h('div', { class: 'winner', 'data-a': 'winner' },
      h('div', { class: 'wtag' }, 'Winner'),
      h('b', {}, `${label(S, S.final_winner)}'s build`),
      h('div', { class: 'note' }, `${r.mean == null ? 'no final scores' : `final average ${r.mean.toFixed(1)} from ${plural(r.n, 'vote')}`} · ${S.final_winner_by === 'you' ? 'your pick' + (S.agents_final_winner ? ` (the agents' vote had picked ${label(S, S.agents_final_winner)})` : '') : 'picked by the agents\' final vote'}${S.final_tie && S.final_winner_by !== 'you' ? ' · a tie, broken by lot' : ''}`),
      rf.took ? h('div', { class: 'note' }, `took ${rf.took.length} of ${rf.suggestions.length} suggested changes`) : null,
      h('div', { class: 'wl' }, h('button', { class: 'link', 'data-f': 'win:see', onclick: () => jump('rf-' + S.final_winner) }, 'see what it changed'), ' ',
        h('button', { class: 'link', 'data-f': 'win:final', onclick: () => jump('sec-final') }, 'see the final vote')),
      rest.length ? h('p', { class: 'note' }, 'Then: ', rest.map(x => `${label(S, x.agent)}${x.mean == null ? '' : ` ${x.mean.toFixed(1)}`}`).join(' · ')) : null);
  }

  // The run in a few lines, one per step that happened, each a link to its section.
  function story(S) {
    if (!S.ranking) return null;
    const go = (id, t) => h('button', { class: 'link', 'data-f': 'story:' + id, onclick: () => jump('sec-' + id) }, t);
    const t = id => ((S.ideas || []).find(i => i.id === id) || {}).title || id;
    const mineN = (S.ideas || []).filter(i => i.agent === 'you').length;
    const built = builders(S).length;
    const sugg = S.suggestions ? Object.values(S.suggestions).flat().length : 0;
    const took = S.refined ? Object.values(S.refined).reduce((n, r) => n + (r.took || []).length, 0) : 0;
    const items = [
      [go('ideas', 'Ideas'), `: ${plural(S.ideas.length - mineN, 'idea')} from ${plural(S.agents.length, 'agent')}${mineN ? ` and ${plural(mineN, 'idea')} from you` : ''}.`],
      [go('vote', 'Vote'), `: ${S.winners_by === 'you' ? 'you chose' : 'the agents chose'} ${S.winners.map(id => `"${t(id)}"`).join(' and ')}.`],
      S.builds ? [go('build', 'Build'), `: ${plural(built, 'agent')} of ${S.agents.length} built something.`] : null,
      S.suggestions ? [go('review', 'Review'), `: ${plural(sugg, 'suggested change')} in all.`] : S.refine_skipped ? [go('review', 'Review'), ': skipped, ' + S.refine_skipped + '.'] : null,
      S.refined && Object.keys(S.refined).length ? [go('refine', 'Refine'), `: the builders made ${took} of them.`] : null,
      S.final_ranking && pickNow(S) ? [go('mywinner', 'Final vote'), ': the agents have scored the refined builds; their scores stay hidden until you pick the winner.']
      : S.final_ranking ? [go('final', 'Final vote'), `: ${S.final_ranking.map(r => `${label(S, r.agent)} ${r.mean == null ? '–' : r.mean.toFixed(1)}`).join(', ')}.`] : null,
    ].filter(Boolean);
    return items.length > 1 ? h('ol', { class: 'story', 'aria-label': 'How the run went' }, items.map(i => h('li', {}, ...i))) : null;
  }

  // ---- Second round: reviews, refinements, final vote ----
  const builders = S => S.agents.filter(a => S.builds && S.builds[a.id] && S.builds[a.id].files.length);
  // Refine report: WHAT I CHANGED / TOOK / LEFT / NOT DONE.
  function parseRefine(t) {
    const out = { pre: [], changed: [], took: [], left: [], not: [] }, key = { 'what i changed': 'changed', took: 'took', left: 'left', 'not done': 'not' };
    let cur = 'pre';
    for (const line of String(t || '').split('\n')) {
      const m = /^[\s>*_#•\-\d.)]*(WHAT I CHANGED|TOOK|LEFT|NOT DONE)\b[\s*_]*(?:[:\-–—][\s*_]*(.*)|$)/i.exec(line);
      if (m) { cur = key[m[1].toLowerCase()]; if (m[2]) out[cur].push(m[2]); } else out[cur].push(line);
    }
    const j = a => clean(a.join('\n').replace(/^\n+|\s+$/g, ''));
    return { pre: j(out.pre), changed: j(out.changed), took: j(out.took), left: j(out.left), not: j(out.not) };
  }
  function reviewGrid(S) {
    const B = builders(S);
    return h('div', { class: 'cards' }, B.map(b => {
      const revs = Object.entries((S.reviews || {})[b.id] || {});
      const mine = S.human && S.human.review && S.human.review.builds ? S.human.review.builds[b.id] : null;
      const sugg = (S.suggestions || {})[b.id];
      const took = ((S.refined || {})[b.id] || {}).took || null;
      const mark = x => !took ? null : took.includes(x.id) ? h('span', { class: 'tk yes', title: 'the builder made this change' }, '✓ taken') : h('span', { class: 'tk no', title: 'the builder left this out' }, 'left');
      const one = (who, r) => h('div', { class: 'rev' }, h('div', { class: 'rh' }, h('b', {}, who)),
        r.works ? h('p', {}, h('span', { class: 'k ok' }, 'Works '), r.works) : null,
        r.problems ? h('p', {}, h('span', { class: 'k bad' }, 'Problems '), r.problems) : null);
      return h('div', { class: 'card', 'data-a': 'rv:' + b.id },
        h('h3', {}, h('span', {}, `${b.label}'s build`), h('small', { class: 'note' }, `reviewed by ${plural(revs.length + (mine ? 1 : 0), 'reviewer')}`)),
        revs.map(([r, x]) => one(label(S, r), x)),
        mine ? one('You', mine) : null,
        sugg && sugg.length ? h('div', {}, h('div', { class: 'k' }, `Suggested changes (${sugg.length})`),
          h('ol', { class: 'sugg' }, sugg.map(x => h('li', { class: took ? (took.includes(x.id) ? 'taken' : 'left') : '' }, x.text, h('small', { class: 'note' }, ` · ${label(S, x.reviewer)}`), ' ', mark(x))))) : null);
    }),
    S.agents.filter(a => S.steps['review/' + a.id] && S.steps['review/' + a.id].status !== 'done').map(a => stepCard(S, 'review/' + a.id, `${a.label} reviewing`, null)));
  }
  function refineGrid(S) {
    const sum = (b, k) => b.files.reduce((t, f) => t + f[k], 0);
    const fileLink = (text, p) => h('a', { role: 'button', tabindex: '0', 'data-f': 'file:' + p, onclick: () => showFile(p), onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showFile(p); } } }, text);
    return h('div', { class: 'cards' }, builders(S).map(a => {
      const rf = (S.refined || {})[a.id];
      const body = rf ? (() => {
        const r = parseRefine(rf.report);
        return h('div', {},
          h('div', { class: 'note' }, `took ${rf.took.length} of ${rf.suggestions.length} suggestions · ${plural(rf.files.length, 'file')} changed · +${sum(rf, 'added')} −${sum(rf, 'removed')}`),
          r.changed || r.pre ? h('p', { class: 'txt' }, r.changed || r.pre) : null,
          r.left && !/^["“]?none\.?["”]?$/i.test(r.left) ? h('details', { class: 'blk', 'data-k': `rf:${a.id}:left` }, h('summary', {}, 'Left out, and why'), h('div', { class: 'txt' }, r.left)) : null,
          r.not && !/^["“]?nothing\.?["”]?$/i.test(r.not) ? h('details', { class: 'blk nd', 'data-k': `rf:${a.id}:not`, open: true }, h('summary', {}, 'Not done'), h('div', { class: 'txt' }, r.not)) : null,
          rf.files.length ? h('div', { class: 'files' }, rf.files.map(f => h('div', {}, fileLink(f.path, `build/${a.id}/${f.path}`), h('small', {}, ` +${f.added} −${f.removed}`))),
            h('div', {}, fileLink('the whole change (patch)', `patches/${a.id}.refine.patch`))) : null,
          h('details', { class: 'raw', 'data-k': `rf:${a.id}:full` }, h('summary', {}, 'full text of the report'), h('pre', { 'data-s': `rf:${a.id}:full` }, rf.report)));
      })() : null;
      return h('div', { id: 'rf-' + a.id, class: 'anchor' }, stepCard(S, 'refine/' + a.id, a.label, body));
    }));
  }
  function finalTable(S) {
    if (!S.final_ranking) return h('div', { class: 'cards' }, S.agents.map(a => stepCard(S, 'final/' + a.id, a.label, null)));
    const mine = S.human && S.human.final ? S.human.final.builds : null;
    return h('div', { class: 'scrollx stack', 'data-s': 'finaltable' }, h('table', { class: 'vote' },
      h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Build'), h('th', {}, 'Average'), S.agents.map(a => h('th', {}, a.label)), mine ? h('th', {}, 'You (kept apart)') : null)),
      h('tbody', {}, S.final_ranking.map((r, k) => h('tr', { class: r.agent === S.final_winner ? 'win' : '', 'data-a': 'f:' + r.agent },
        h('td', { class: 'rank' }, String(k + 1), r.agent === S.final_winner ? ' ✓' : ''),
        h('td', { class: 'name' }, h('span', { class: 't' }, `${label(S, r.agent)}'s build`)),
        h('td', { class: 'avg', 'data-label': 'Average' }, r.mean == null ? '–' : h('span', {}, h('b', {}, r.mean.toFixed(1)), h('span', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: `width:${r.mean * 10}%` })), h('small', { class: 'note' }, plural(r.n, 'vote')))),
        S.agents.map(a => h('td', { class: 'sc', 'data-label': a.label }, a.id === r.agent ? h('span', { class: 'note' }, 'own build') : r.by[a.id] ? voteCell(S, { id: 'f' + r.agent }, a, r.by[a.id]) : '–')),
        mine ? h('td', { class: 'sc', 'data-label': 'You' }, mine[r.agent] && mine[r.agent].score ? h('b', { class: 'score ' + scoreClass(mine[r.agent].score) }, String(mine[r.agent].score)) : '–') : null)))));
  }

  // ---- Your turn: ideas, review, the winner ----
  function yourTurn(S) {
    const H = S.human || {};
    const box = (id, title, sub, ...kids) => h('section', { class: 'sec turn', id, 'data-a': id }, h('h2', {}, title, h('span', { class: 'n' }, sub)), kids);
    const msg = h('span', { class: 'msg' });
    if (S.play && !H.ideas && !S.ideas && !ENDED.includes(S.phase)) {
      const n = S.ideas_per_agent;
      return box('sec-myideas', 'Your ideas', `up to ${n}, like each agent; the agents vote on them without knowing which are yours`,
        Array.from({ length: n }, (_, k) => h('div', { class: 'myidea' },
          h('label', { for: `my:t:${k}` }, `Idea ${k + 1}`), field('input', `my:t:${k}`, { type: 'text', id: `my:t:${k}`, placeholder: 'A short title' }, ''),
          field('textarea', `my:w:${k}`, { rows: '2', placeholder: 'What it is and what it would produce', 'aria-label': `Idea ${k + 1}: what` }, ''),
          field('input', `my:y:${k}`, { type: 'text', placeholder: 'Why, in one sentence', 'aria-label': `Idea ${k + 1}: why` }, ''))),
        h('div', { class: 'actions' },
          h('button', { class: 'go', 'data-f': 'mysave', onclick: () => saveHuman(S, { ideas: { list: Array.from({ length: n }, (_, k) => ({ title: drafts.get(`my:t:${k}`) || '', what: drafts.get(`my:w:${k}`) || '', why: drafts.get(`my:y:${k}`) || '' })).filter(i => i.title.trim() || i.what.trim()) } }, msg) }, 'Send my ideas'),
          h('button', { 'data-f': 'myskip', onclick: () => saveHuman(S, { ideas: { skip: true } }, msg) }, 'Skip: no ideas from me'), msg));
    }
    if (S.review_by_me && S.builds && !H.review && !ENDED.includes(S.phase) && ['build', 'review'].includes(S.phase)) {
      const B = builders(S);
      if (S.phase === 'build') return null;
      return box('sec-myreview', 'Your review', 'open each build below, then say what works, what doesn\'t, and the changes you suggest; the builders see yours marked as yours',
        h('div', { class: 'cards' }, B.map(b => h('div', { class: 'card' },
          h('h3', {}, h('span', {}, `${b.label}'s build`), h('button', { class: 'link', 'data-f': 'mr:see:' + b.id, onclick: () => jump('b-' + b.id) }, 'see the build')),
          field('input', `mr:w:${b.id}`, { type: 'text', placeholder: 'What works', 'aria-label': `${b.label}: what works` }, ''),
          field('input', `mr:p:${b.id}`, { type: 'text', placeholder: 'Problems', 'aria-label': `${b.label}: problems` }, ''),
          field('textarea', `mr:s:${b.id}`, { rows: '3', placeholder: 'Changes you suggest, one per line', 'aria-label': `${b.label}: changes you suggest` }, '')))),
        h('div', { class: 'actions' },
          h('button', { class: 'go', 'data-f': 'mrsave', onclick: () => saveHuman(S, { review: { builds: Object.fromEntries(B.map(b => [b.id, { works: drafts.get(`mr:w:${b.id}`) || '', problems: drafts.get(`mr:p:${b.id}`) || '', suggestions: drafts.get(`mr:s:${b.id}`) || '' }])) } }, msg) }, 'Send my review'),
          h('button', { 'data-f': 'mrskip', onclick: () => saveHuman(S, { review: { skip: true } }, msg) }, 'Skip: the agents\' reviews are enough'), msg));
    }
    if (pickNow(S)) {
      // In the agents' order, not the ranking: the order must not give their vote away.
      const ids = S.agents.map(a => a.id).filter(id => S.final_ranking.some(r => r.agent === id));
      const scoreSel = id => field('select', `mw:s:${id}`, { 'aria-label': `${label(S, id)}'s build: your score` }, '', h('option', { value: '' }, 'score –'), Array.from({ length: 10 }, (_, k) => h('option', { value: String(k + 1) }, String(k + 1))));
      const send = async body => {
        const sc = Object.fromEntries(ids.map(id => [id, { score: drafts.get(`mw:s:${id}`) || '', note: '' }]));
        try {
          if (ids.some(id => sc[id].score)) await call('POST', `/api/runs/${encodeURIComponent(S.id)}/human`, { final: { builds: sc } });
          await saveHuman(S, body, msg);
        } catch (e) { msg.textContent = e.message; }
      };
      return box('sec-mywinner', 'Your final vote', 'open each refined build, score it if you like, and pick the winner; the agents\' scores appear after you pick',
        h('div', { class: 'picks' }, ids.map(id => h('div', { class: 'idea pick' },
          h('label', {}, field('input', 'mw', { type: 'radio', name: 'mw', value: id }, null), ' ', h('b', {}, `${label(S, id)}'s build`)), ' ', scoreSel(id),
          S.builds && S.builds[id] ? h('div', { class: 'note path' }, S.builds[id].folder) : null))),
        field('input', 'mwwhy', { type: 'text', placeholder: 'Why the winner, in a line (optional)', 'aria-label': 'Why this one' }, ''),
        h('div', { class: 'actions' },
          h('button', { class: 'go', 'data-f': 'mwsave', onclick: () => { const v = (runRoot.querySelector('input[name=mw]:checked') || {}).value; v ? send({ winner: { agent: v, why: drafts.get('mwwhy') || '' } }) : (msg.textContent = 'Pick one build.'); } }, 'This one wins'),
          h('button', { 'data-f': 'mwskip', onclick: () => send({ winner: { skip: true } }) }, 'Let the agents\' vote decide'), msg));
    }
    return null;
  }

  // Your own scores for the refined builds, kept apart from the agents'.
  function myFinal(S) {
    if (!S.refined || !ENDED.includes(S.phase)) return null;
    const F = (S.human && S.human.final) || { builds: {} };
    const msg = h('span', { class: 'msg' });
    const ids = Object.keys(S.refined);
    const scoreSel = (key, v) => field('select', key, { 'aria-label': 'score' }, v == null ? '' : v, h('option', { value: '' }, '–'), Array.from({ length: 10 }, (_, k) => h('option', { value: String(k + 1) }, String(k + 1))));
    return h('div', { class: 'myfinal' }, h('h3', {}, 'Your scores', h('small', { class: 'note' }, ' optional, kept apart from the agents\'')),
      h('div', { class: 'reports' }, ids.map(id => h('div', {}, h('b', {}, `${label(S, id)}'s build`), ' ', scoreSel(`mf:${id}`, (F.builds[id] || {}).score), field('input', `mf:n:${id}`, { type: 'text', placeholder: 'note' }, (F.builds[id] || {}).note || '')))),
      h('div', { class: 'actions' }, h('button', { class: 'go', 'data-f': 'mfsave', onclick: () => saveHuman(S, { final: { builds: Object.fromEntries(ids.map(id => [id, { score: drafts.has(`mf:${id}`) ? drafts.get(`mf:${id}`) : (F.builds[id] || {}).score ?? '', note: drafts.has(`mf:n:${id}`) ? drafts.get(`mf:n:${id}`) : (F.builds[id] || {}).note || '' }])) } }, msg) }, 'Save my scores'), msg));
  }

  // ---- Research ----
  function researchBody(a, t) {
    const items = parseResearch(t), finds = items.filter(i => i.kind === 'finding'), sur = items.find(i => i.kind === 'surprise');
    const count = (t.match(/^\W*FINDING/gim) || []).length;
    const full = h('details', { class: 'raw', 'data-k': 'rf:' + a.id }, h('summary', {}, 'full text'), h('pre', { 'data-s': 'rf:' + a.id }, t));
    if (!items.length) return h('div', {}, h('details', { 'data-k': 'r:' + a.id }, h('summary', {}, `${count} findings`), h('pre', { 'data-s': 'r:' + a.id }, t)));
    return h('div', {},
      sur ? h('div', { class: 'surprise' }, h('span', { class: 'tag' }, 'Surprise'), clean(sur.text), src(sur.source)) : null,
      h('details', { class: 'findings', 'data-k': 'r:' + a.id, open: true }, h('summary', {}, `${count || finds.length} findings`),
        h('ol', { class: 'finds' }, finds.map(f => h('li', {}, clean(f.text), src(f.source))))),
      full);
  }

  // ---- Vote ----
  const scoreClass = s => s >= 7.5 ? 'hi' : s >= 5 ? 'mid' : 'lo';
  function voteCell(S, r, a, v) {
    const crit = S.criteria && S.criteria.length && v.criteria;
    const why = crit ? v.criteria.filter(Boolean).map(c => c.why).filter(Boolean).join(' / ') : v.why;
    const score = Math.round(v.score * 10) / 10;
    return h('div', { class: 'vc' },
      h('b', { class: 'score ' + scoreClass(score) }, String(score)),
      crit ? h('small', { class: 'cs', title: S.criteria.join(' · ') }, ' ' + v.criteria.map(c => c ? c.score : '–').join(' · ')) : null,
      why ? h('details', { class: 'why' + (crit ? ' crit' : ''), 'data-k': `v:${r.id}:${a.id}` },
        h('summary', { title: 'show the whole reason' }, h('span', { class: 's' }, why), h('span', { class: 'l' }, 'hide the reasons')),
        crit ? h('ul', {}, v.criteria.map((c, k) => c ? h('li', {}, h('b', {}, `${S.criteria[k]}: ${c.score}.`), ' ', c.why) : null)) : null) : null);
  }

  function voteTable(S) {
    const ideaOf = id => (S.ideas || []).find(i => i.id === id) || {};
    return h('div', { class: 'scrollx stack', 'data-s': 'votetable' },
      h('table', { class: 'vote' },
        h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Idea'), h('th', {}, 'Average'), S.agents.map(a => h('th', {}, a.label + (S.voter_means && S.voter_means[a.id] != null ? ` (gives ${S.voter_means[a.id].toFixed(1)})` : ''))))),
        h('tbody', {}, S.ranking.map((r, k) => {
          const win = S.winners.includes(r.id), idea = ideaOf(r.id);
          return h('tr', { class: win ? 'win' : '', 'data-a': 'v:' + r.id },
            h('td', { class: 'rank' }, String(k + 1), win ? ' ✓' : ''),
            h('td', { class: 'name' }, h('span', { class: 't' }, r.title), h('small', { class: 'by' }, 'by ' + label(S, r.agent) + (idea.words ? ` · ${idea.words} words` : '')),
              win && idea.what ? h('div', { class: 'what' }, idea.what) : null),
            h('td', { class: 'avg', 'data-label': 'Average' }, r.mean == null ? '–'
              : h('span', {}, h('b', {}, r.mean.toFixed(1)), h('span', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(0, Math.min(100, r.mean * 10))}%` })), h('small', { class: 'note' }, plural(r.n, 'vote')),
                r.adj != null ? h('small', { class: 'adj', title: 'the average after taking out how generous each voter was overall' }, `adjusted ${r.adj.toFixed(1)}`) : null)),
            S.agents.map(a => h('td', { class: 'sc', 'data-label': a.label }, a.id === r.agent ? h('span', { class: 'note' }, 'own idea') : r.by[a.id] ? voteCell(S, r, a, r.by[a.id]) : '–')));
        }))));
  }

  // ---- Build: one column per agent, the same rows side by side ----
  function buildGrid(S) {
    const A = S.agents;
    const sum = (b, k) => b.files.reduce((t, f) => t + f[k], 0);
    const owners = p => A.filter(a => S.builds[a.id] && S.builds[a.id].files.some(f => f.path === p)).map(a => a.id);
    const block = (key, title, text, cls = '') => text ? h('details', { class: 'blk ' + cls, 'data-k': key, open: true }, h('summary', {}, title), h('div', { class: 'txt' }, text)) : null;
    const fileLink = (text, path, f) => h('a', { role: 'button', tabindex: '0', 'data-f': 'file:' + path, onclick: () => f(),
      onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); f(); } } }, text);
    const rows = {
      head: a => {
        const b = S.builds[a.id], st = S.steps['build/' + a.id];
        return h('div', { class: 'bh', id: 'b-' + a.id, 'data-a': 'b:' + a.id },
          h('h3', {}, h('span', {}, a.label), stepStatus(st)),
          b ? h('div', { class: 'note' }, `${plural(b.files.length, 'file')} changed · +${sum(b, 'added')} −${sum(b, 'removed')} · branch ${b.branch}`) : null);
      },
      built: a => {
        const b = S.builds[a.id], st = S.steps['build/' + a.id];
        if (st && st.status === 'running') return liveBox('build/' + a.id, st);
        if (!b) return st ? null : h('p', { class: 'note' }, 'waiting');
        const r = parseReport(b.report);
        if (!b.report) return h('p', { class: 'note' }, '(no report)');
        return r.found ? block(`b:${a.id}:built`, 'What I built', r.built || r.pre) : block(`b:${a.id}:report`, 'Report', clean(b.report));
      },
      how: a => { const b = S.builds[a.id]; return b && b.report ? block(`b:${a.id}:how`, 'How to see it', parseReport(b.report).how) : null; },
      not: a => {
        const b = S.builds[a.id], t = b && b.report ? parseReport(b.report).not : '';
        return block(`b:${a.id}:not`, 'Not done', t, /^["“]?nothing\.?["”]?\.?$/i.test(t) ? 'nothing' : 'nd');
      },
      files: a => {
        const b = S.builds[a.id];
        if (!b) return null;
        if (!b.files.length) return h('div', { class: 'files' }, h('span', { class: 'note' }, 'no files changed'));
        return h('details', { class: 'blk', 'data-k': `b:${a.id}:files`, open: true }, h('summary', {}, `Files (${b.files.length})`),
          h('div', { class: 'files' }, b.files.map(f => {
            const others = owners(f.path).filter(x => x !== a.id);
            return h('div', {}, fileLink(f.path, `build/${a.id}/${f.path}`, () => showFile(`build/${a.id}/${f.path}`)), h('small', {}, ` +${f.added} −${f.removed}`),
              others.length ? fileLink(`⇆ ${label(S, others[0])}`, `cmp:${a.id}:${f.path}`, () => showFile(null, [`build/${a.id}/${f.path}`, `build/${others[0]}/${f.path}`])) : null);
          }),
          h('div', {}, fileLink('the whole change (patch)', `patches/${a.id}.patch`, () => showFile(`patches/${a.id}.patch`)))));
      },
      more: a => {
        const b = S.builds[a.id], st = S.steps['build/' + a.id];
        if (!b && !(st && st.status !== 'running' && st.live && st.live.err)) return null;
        return h('div', { class: 'more' },
          b && b.report ? h('details', { class: 'raw', 'data-k': `b:${a.id}:full` }, h('summary', {}, 'full text of the report'), h('pre', { 'data-s': `b:${a.id}:full` }, b.report)) : null,
          st && st.status !== 'running' && st.live && st.live.err ? h('details', { class: 'log', 'data-k': `build/${a.id}:err` }, h('summary', {}, 'what the agent printed while working'), h('pre', { 'data-s': `build/${a.id}:err` }, st.live.err)) : null,
          b ? h('div', { class: 'note path' }, b.folder) : null);
      },
    };
    const names = Object.keys(rows);
    const made = names.map(n => A.map(a => rows[n](a)));
    const kept = names.map((n, k) => ({ n, cells: made[k] })).filter((r, k) => k === 0 || r.cells.some(Boolean));
    const cells = [];
    kept.forEach((r, ri) => r.cells.forEach((c, ci) => cells.push(h('div', {
      class: `cell r-${r.n}${ri === 0 ? ' first' : ''}${ri === kept.length - 1 ? ' last' : ''}`,
      style: `--o:${ci * 10 + ri}`,
    }, c))));
    return h('div', { class: 'scrollx plain', 'data-s': 'buildgrid' }, h('div', { class: 'compare', style: `--n:${A.length}` }, cells));
  }

  // ---- The person's own look ----
  // A form field whose value survives the 2-second redraws.
  function field(tag, key, attrs, saved, ...kids) {
    const e = h(tag, { ...attrs, 'data-f': key }, ...kids);
    const v = drafts.has(key) ? drafts.get(key) : saved;
    if (e.type === 'radio') e.checked = drafts.get(key) === attrs.value;
    else if (e.type === 'checkbox') e.checked = !!v; else if (v != null) e.value = String(v);
    e.addEventListener(e.type === 'checkbox' || tag === 'select' ? 'change' : 'input', () => drafts.set(key, e.type === 'checkbox' ? e.checked : e.value));
    return e;
  }
  const blindNow = S => !!(S.human && S.human.blind && !S.human.pick);
  // A fixed shuffle per run, so the order does not hint at the author.
  const shuffled = (S, list) => list.map(x => {
    let n = 2166136261;
    for (const c of S.id + ':' + x.id) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
    n ^= n >>> 15; n = Math.imul(n, 2246822507); n ^= n >>> 13; n = Math.imul(n, 3266489909); n ^= n >>> 16;
    return [n >>> 0, x];
  }).sort((a, b) => a[0] - b[0]).map(p => p[1]);
  async function saveHuman(S, body, msg) {
    try { await call('POST', `/api/runs/${encodeURIComponent(S.id)}/human`, body); msg.textContent = 'Saved.'; lastJSON = ''; openRun(S.id); } catch (e) { msg.textContent = e.message; }
  }

  // Before the votes: every idea, without author or score, in a fixed shuffled order.
  function blindPick(S, id = 'sec-ideas') {
    const decides = S.decide === 'me';
    if (!S.ideas) return h('section', { class: 'sec', id, 'data-a': id }, h('h2', {}, decides ? 'Your choice' : 'Your blind pick', h('span', { class: 'n' }, 'the ideas appear here when every agent has proposed its own')));
    const msg = h('span', { class: 'msg' });
    const ideas = shuffled(S, S.ideas);
    return h('section', { class: 'sec blind', id, 'data-a': id },
      h('h2', {}, decides ? 'Your choice' : 'Your blind pick', h('span', { class: 'n' }, decides
        ? `choose up to ${S.top}: every agent will build these${blindNow(S) ? '; you will not see who wrote what, or the vote, until you have chosen' : ''}`
        : `choose up to ${S.top} before you see who wrote what and how the agents voted`)),
      h('div', { class: 'cards one' }, ideas.map((i, k) => h('label', { class: 'idea pick', 'data-a': 'p:' + i.id },
        field('input', 'pick:' + i.id, { type: 'checkbox' }, false),
        h('span', {}, h('b', {}, `${String.fromCharCode(65 + k % 26)}${k >= 26 ? Math.floor(k / 26) : ''}. ${i.title}`), h('small', { class: 'note' }, ` · ${i.words || ''} words`), h('p', {}, i.what), i.why ? h('p', { class: 'why' }, i.why) : null)))),
      h('label', { for: 'pickwhy' }, 'Why these? ', h('small', {}, 'a line or two, for later')),
      field('textarea', 'pickwhy', { id: 'pickwhy', rows: '3' }, ''),
      h('div', { class: 'actions' },
        h('button', { class: 'go', 'data-f': 'picksave', onclick: () => saveHuman(S, { pick: { ids: S.ideas.filter(i => drafts.get('pick:' + i.id)).map(i => i.id), why: drafts.get('pickwhy') || '' } }, msg) }, decides ? 'Build these' : 'Save my pick and show the vote'),
        h('button', { 'data-f': 'pickskip', onclick: () => saveHuman(S, { pick: { skip: true } }, msg) }, decides ? 'Let the agents\' vote decide' : 'Skip'), msg));
  }

  // After the pick: what the person chose, next to what the agents carried forward.
  function pickSummary(S) {
    const p = S.human && S.human.pick;
    if (!p || p.skipped || !S.ideas) return null;
    const t = id => (S.ideas.find(i => i.id === id) || {}).title || id;
    const went = S.winners ? p.ids.filter(id => S.winners.includes(id)).length : null;
    return h('div', { class: 'mypick', 'data-a': 'mypick' }, h('b', {}, 'Your pick' + (p.votes_seen ? ' (made after the votes were shown)' : ' (blind)') + ': '),
      p.ids.map(t).join(' · '), went != null ? h('span', { class: 'note' }, ` · ${went} of ${p.ids.length} also carried forward by the agents`) : null,
      p.why ? h('div', { class: 'note' }, p.why) : null);
  }

  // After the builds: the idea and its execution scored apart, and each report set against what the person found.
  function ratings(S) {
    if (!S.builds || !S.winners || !ENDED.includes(S.phase)) return null;
    const R = (S.human && S.human.ratings) || { ideas: {}, builds: {}, reports: {} };
    const msg = h('span', { class: 'msg' });
    const t = id => (S.ideas.find(i => i.id === id) || {}).title || id;
    const scoreSel = (key, v) => field('select', key, { 'aria-label': 'score' }, v == null ? '' : v, h('option', { value: '' }, '–'), Array.from({ length: 10 }, (_, k) => h('option', { value: String(k + 1) }, String(k + 1))));
    const MATCH = { matches: 'matches what I found', 'claims more': 'claims more than I found', 'claims less': 'claims less than I found', 'not checked': 'not checked' };
    const collect = () => {
      const g = k => drafts.has(k) ? drafts.get(k) : undefined;
      const val = (k, old) => g(k) !== undefined ? g(k) : old;
      const out = { ideas: {}, builds: {}, reports: {}, note: val('rt:note', R.note || '') };
      for (const id of S.winners) out.ideas[id] = { score: val(`rt:i:${id}`, (R.ideas[id] || {}).score ?? ''), note: val(`rt:in:${id}`, (R.ideas[id] || {}).note || '') };
      for (const a of S.agents) {
        out.builds[a.id] = {};
        for (const id of S.winners) { const o = (R.builds[a.id] || {})[id] || {}; out.builds[a.id][id] = { score: val(`rt:b:${a.id}:${id}`, o.score ?? ''), note: val(`rt:bn:${a.id}:${id}`, o.note || '') }; }
        const o = R.reports[a.id] || {};
        out.reports[a.id] = { match: val(`rt:r:${a.id}`, o.match || 'not checked'), note: val(`rt:rn:${a.id}`, o.note || '') };
      }
      return out;
    };
    return h('section', { class: 'sec rate', id: 'sec-rate', 'data-a': 'sec-rate' },
      h('h2', {}, 'Your look at the results', h('span', { class: 'n' }, S.refined ? 'the idea scored on its own (score the builds in the final vote above); all optional, saved with the run' : 'the idea and its execution scored apart; all optional, saved with the run')),
      h('div', { class: 'scrollx', 'data-s': 'rate' }, h('table', { class: 'rate' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), S.winners.map(id => h('th', {}, t(id))))),
        h('tbody', {},
          h('tr', { class: 'ideasrow' }, h('th', {}, 'The idea itself'), S.winners.map(id => h('td', {}, scoreSel(`rt:i:${id}`, (R.ideas[id] || {}).score), field('input', `rt:in:${id}`, { type: 'text', placeholder: 'note' }, (R.ideas[id] || {}).note || '')))),
          S.refined ? null : S.agents.map(a => h('tr', {}, h('th', {}, `${a.label}'s build`), S.winners.map(id => {
            const o = (R.builds[a.id] || {})[id] || {};
            return h('td', {}, scoreSel(`rt:b:${a.id}:${id}`, o.score), field('input', `rt:bn:${a.id}:${id}`, { type: 'text', placeholder: 'note' }, o.note || ''));
          })))))),
      h('h3', {}, 'Report against reality', h('small', { class: 'note' }, ' does each build report match what you found when you tried it? This records a gap, not a judgement: the agent may not have noticed.')),
      h('div', { class: 'reports' }, S.agents.map(a => {
        const o = R.reports[a.id] || {};
        return h('div', {}, h('b', {}, a.label), ' ', field('select', `rt:r:${a.id}`, {}, o.match || 'not checked', Object.entries(MATCH).map(([v, l]) => h('option', { value: v }, l))),
          field('input', `rt:rn:${a.id}`, { type: 'text', placeholder: 'what differs' }, o.note || ''));
      })),
      field('textarea', 'rt:note', { rows: '2', placeholder: 'Anything else: what surprised you, what you would do next' }, R.note || ''),
      h('div', { class: 'actions' }, h('button', { class: 'go', 'data-f': 'rtsave', onclick: () => saveHuman(S, { ratings: collect() }, msg) }, 'Save'), msg,
        S.human && S.human.ratings ? h('span', { class: 'note' }, ` last saved ${S.human.ratings.at.slice(0, 16).replace('T', ' ')}`) : null));
  }

  // ---- The agents' questions ----
  const openQuestions = S => (S.questions || []).filter(q => !q.answered);
  const KIND = { start: 'asks before starting', help: 'stopped and asks for help' };
  // In a blind pick, the asker stays anonymous like the ideas' authors.
  const asker = (S, q) => blindNow(S) ? 'An agent' : label(S, q.agent);
  async function answer(S, q, text, msg) {
    try { await call('POST', `/api/runs/${encodeURIComponent(S.id)}/answer`, { answers: { [q.id]: text } }); drafts.delete('ans:' + q.id); lastJSON = ''; openRun(S.id); }
    catch (e) { msg.textContent = e.message; }
  }
  // The pop-up: every open question, pinned at the top until it is answered.
  function asksBox(S) {
    const open = openQuestions(S);
    if (!open.length || ENDED.includes(S.phase)) return null;
    return h('div', { class: 'asks', role: 'dialog', 'aria-label': 'The agents have questions for you', 'data-a': 'asks' },
      h('h2', {}, open.length === 1 ? 'An agent has a question for you' : `${open.length} questions for you`),
      open.map(q => {
        const msg = h('span', { class: 'msg' });
        const box = field('textarea', 'ans:' + q.id, { rows: '2', placeholder: 'Your answer', 'aria-label': 'Your answer to: ' + q.text }, '');
        return h('div', { class: 'ask', 'data-a': 'q:' + q.id },
          h('div', { class: 'note' }, h('b', {}, asker(S, q)), ` ${KIND[q.kind] || 'asks'}${q.kind === 'help' ? ` (${PH[q.step.split('/')[0]] || q.step})` : ''} · `, since(Date.parse(q.asked), 'waiting ')),
          h('p', { class: 'q' }, q.text), box,
          h('div', { class: 'actions' },
            h('button', { class: 'go', 'data-f': 'ans:' + q.id + ':go', onclick: () => box.value.trim() ? answer(S, q, box.value.trim(), msg) : (msg.textContent = 'Write an answer, or let the agent decide.') }, 'Answer'),
            h('button', { 'data-f': 'ans:' + q.id + ':skip', onclick: () => answer(S, q, '', msg) }, 'Let it decide'), msg));
      }));
  }
  // The log: every question and answer of the run, kept in state.json.
  function questionsLog(S) {
    const qs = S.questions || [];
    if (!S.ask && !qs.length) return null;
    const qcards = S.ask ? h('div', { class: 'cards' }, S.agents.map(a => stepCard(S, `questions/${a.id}`, a.label,
      S.steps[`questions/${a.id}`] && S.steps[`questions/${a.id}`].status === 'done' ? h('p', { class: 'note' }, plural(qs.filter(q => q.kind === 'start' && q.agent === a.id).length, 'question')) : null))) : null;
    return h('section', { class: 'sec', id: 'sec-questions', 'data-a': 'sec-questions' },
      h('h2', {}, 'Questions and answers', h('span', { class: 'n' }, 'what the agents asked you, and what you said; answers before the start went to every agent, without names')),
      qcards,
      qs.length ? h('ul', { class: 'qa' }, qs.map(q => h('li', {},
        h('div', { class: 'note' }, h('b', {}, asker(S, q)), ` ${KIND[q.kind] || 'asked'}${q.kind === 'help' ? ` (${PH[q.step.split('/')[0]] || q.step})` : ''}`),
        h('p', { class: 'q' }, q.text),
        h('p', { class: 'a' }, !q.answered ? h('i', {}, 'not answered yet') : q.answer ? q.answer : h('i', {}, 'you let the agent decide')))))
        : h('p', { class: 'note' }, S.steps && Object.keys(S.steps).some(k => k.startsWith('questions/')) && S.phase !== 'questions' ? 'No questions were asked.' : 'None yet.'));
  }

  // ---- The whole run ----
  function render(S) {
    const R = S.research_mode && S.research_mode !== 'off';
    const prog = progress(S);
    const sec = (id, title, sub, ...kids) => h('section', { class: 'sec', id: 'sec-' + id, 'data-a': 'sec-' + id }, h('h2', {}, title, sub ? h('span', { class: 'n' }, sub) : null), kids);
    const blind = blindNow(S);
    // Not blind, but the person decides: the choice form comes after the vote.
    const choosing = !blind && S.decide === 'me' && S.phase === 'choose' && !(S.human && S.human.pick);
    const kids = [head(S), phasePills(S, prog), asksBox(S), statusBox(S, prog), blind ? null : yourTurn(S), blind || S.phase === 'choose' ? null : results(S), blind ? null : pickSummary(S)];
    if (S.brief_by) kids.push(sec('brief', 'Brief', S.goal ? `written by ${label(S, S.brief_by)} from your goal` : '',
      stepCard(S, `brief/${S.brief_by}`, label(S, S.brief_by), S.goal && S.steps[`brief/${S.brief_by}`] && S.steps[`brief/${S.brief_by}`].status === 'done'
        ? h('div', {}, h('p', { class: 'note' }, 'Your goal: ' + S.goal), h('div', { class: 'problem' }, S.problem)) : null)));
    kids.push(questionsLog(S));

    if (R) {
      kids.push(sec('research', 'Research', S.research_mode === 'shared' ? 'every agent then read everyone\'s findings, without names' : 'each agent then saw only its own findings',
        h('div', { class: 'cards' }, S.agents.map(a => {
          const t = S.research && S.research[a.id];
          return stepCard(S, `research/${a.id}`, a.label, t ? researchBody(a, t) : null);
        }))));
    }

    if (S.refine && !blind && S.reviews) kids.push(h('div', { class: 'round' }, 'Round 1', h('small', {}, 'ideas, vote, build')));
    // While the person writes their own ideas or review, the agents' stay hidden, so the person's are their own.
    const H = S.human || {}, live = !ENDED.includes(S.phase);
    const hideIdeas = S.play && !H.ideas && live, hideReviews = S.review_by_me && !H.review && live;
    const hidden = what => h('p', { class: 'note' }, `The agents' ${what} are hidden until you send yours (or skip), so that yours are your own.`);
    if (blind) kids.push(blindPick(S));
    else if (hideIdeas) kids.push(sec('ideas', 'Ideas', `${S.ideas_per_agent} from each agent, and yours`, hidden('ideas')));
    else kids.push(sec('ideas', 'Ideas', `${S.ideas_per_agent} from each agent`, h('div', { class: 'cards' }, S.agents.map(a => {
      const mine = (S.ideas || []).filter(i => i.agent === a.id);
      const st = S.steps[`ideas/${a.id}`];
      const rankOf = id => S.ranking ? S.ranking.findIndex(r => r.id === id) : -1;
      const body = mine.length ? h('div', {}, mine.map(i => {
        const win = S.winners && S.winners.includes(i.id), k = rankOf(i.id), r = k >= 0 ? S.ranking[k] : null;
        return h('div', { class: 'idea' + (win ? ' win' : ''), 'data-a': 'i:' + i.id }, h('b', {}, i.title),
          win || r ? h('div', { class: 'meta' }, win ? h('span', { class: 'badge' }, S.phase === 'choose' ? '✓ the agents\' pick' : '✓ carried forward') : null, r ? h('small', { class: 'note' }, ` #${k + 1}${r.mean != null ? ` · average ${r.mean.toFixed(1)}` : ''}`) : null) : null,
          h('p', {}, i.what), i.why ? h('p', { class: 'why' }, i.why) : null);
      }))
        : st && st.status === 'done' ? h('div', {}, h('p', { class: 'msg' }, 'No ideas could be read from the reply.'),
          h('details', { class: 'raw', 'data-k': 'ir:' + a.id }, h('summary', {}, 'full text'), h('pre', { 'data-s': 'ir:' + a.id }, st.reply || ''))) : null;
      return stepCard(S, `ideas/${a.id}`, a.label, body);
    }))));

    if (!blind && !['research', 'ideas'].includes(S.phase) && S.ideas) {
      const voted = a => S.steps[`vote/${a.id}`] && S.steps[`vote/${a.id}`].status === 'done' ? `${Object.keys(S.votes[a.id] || {}).length} of ${(S.ballots[a.id] || []).length} scores read` : null;
      kids.push(sec('vote', 'Vote', 'each agent scored the others\' ideas from 1 to 10, without names; never its own',
        S.ranking
          ? h('div', { class: 'voters' }, S.agents.map(a => {
            const st = S.steps[`vote/${a.id}`];
            return h('span', { class: st ? 'is-' + st.status : '' }, h('b', {}, a.label), ' ', st && st.status === 'failed' ? `failed: ${st.why}` : voted(a) || 'did not vote');
          }))
          : h('div', { class: 'cards' }, S.agents.map(a => stepCard(S, `vote/${a.id}`, a.label, voted(a) ? h('div', { class: 'note' }, voted(a)) : null))),
        S.ranking ? [voteTable(S), h('p', { class: 'note' }, '✓ = carried forward: every agent builds these. Click a reason to read all of it.', S.tie_at_cut ? ' There was a tie at the cut: it was broken by lot.' : '',
          S.voter_means ? ' Nobody scores their own ideas, so each author is judged by a different panel: "gives" is a voter\'s own average, and "adjusted" takes it out. The cut uses the plain average.' : '')] : null));
    }

    if (choosing) kids.push(blindPick(S, 'sec-choose'));
    if (!blind && S.builds) {
      kids.push(sec('build', 'Build', `each agent alone, in its own branch, side by side · ${S.build_minutes} minutes each`, buildGrid(S)));
    }
    if (!blind && S.refine && (S.reviews || S.refine_skipped)) {
      kids.push(h('div', { class: 'round' }, 'Round 2', h('small', {}, 'review, refine, final vote')));
      kids.push(sec('review', 'Review', 'each agent reviewed the others\' builds without names, like a code review; ✓ marks the changes each builder chose to make',
        S.refine_skipped ? h('p', { class: 'note' }, 'Skipped: ' + S.refine_skipped + '.') : hideReviews ? hidden('reviews') : reviewGrid(S)));
      if (S.refined) kids.push(sec('refine', 'Refine', `each builder read the reviews and decided which changes to make, in its own branch · ${S.build_minutes} minutes each`, refineGrid(S)));
      if (S.final_votes) kids.push(sec('final', 'Final vote', 'each agent scored the others\' refined builds from 1 to 10, without names; never its own',
        pickNow(S) ? h('p', { class: 'note' }, 'The agents\' scores are hidden until you pick the winner (or let their vote decide), so that your vote is your own.') : finalTable(S), myFinal(S)));
    }

    if (!blind) kids.push(ratings(S));
    runRoot.replaceChildren(...kids.filter(Boolean));

    // Screen readers hear about phase changes only (a stable region, outside the redraw).
    const open = ENDED.includes(S.phase) ? 0 : openQuestions(S).length;
    document.title = open ? `(${open}) Question${open > 1 ? 's' : ''} for you · Brainstorm` : 'Brainstorm';
    const say = open ? `${open === 1 ? 'An agent has a question' : `${open} questions`} for you.` : S.phase === 'done' ? 'The run is finished.' : ENDED.includes(S.phase) ? 'The run stopped.' : `Now: ${PH[S.phase] || S.phase}.`;
    if (say !== lastSay) { lastSay = say; const ann = $('#announce'); if (ann) ann.textContent = say; }
  }

  // ---- File viewer: up to two files side by side, kept across refreshes ----
  function fileLabel(p) {
    const m = /^(build|patches)\/([^/]+?)(?:\.patch)?(?:\/(.*))?$/.exec(p);
    return m ? (m[1] === 'patches' ? `${m[2]} · the whole change` : `${m[2]} · ${m[3] || ''}`) : p;
  }
  function drawFiles() {
    fileBox.replaceChildren(...(openFiles.length ? [
      h('h2', {}, 'Files', h('span', { class: 'n' }, openFiles.length === 1 ? 'open another file to see it beside this one' : 'side by side; opening a third replaces the oldest')),
      h('div', { class: 'panes' }, openFiles.map(f => f.el)),
    ] : []));
  }
  async function showFile(p, pair) {
    const run = current;
    const want = pair || [p];
    const get = q => openFiles.find(f => f.path === q) || (() => {
      const f = { path: q, pre: h('pre', {}, 'Loading…') };
      f.el = h('div', { class: 'pane' }, h('div', { class: 'bar2' }, h('b', { title: q }, fileLabel(q)),
        h('button', { onclick: () => { openFiles = openFiles.filter(x => x !== f); drawFiles(); } }, 'Close')), f.pre);
      f.load = call('GET', `/api/runs/${encodeURIComponent(run)}/file?path=${encodeURIComponent(q)}`)
        .then(t => { f.pre.textContent = t === '' ? '(empty file)' : String(t); }, e => { f.pre.replaceWith(h('p', { class: 'msg' }, e.message)); });
      return f;
    })();
    const now = want.map(get);
    openFiles = pair ? now : [...openFiles.filter(f => !now.includes(f)), ...now].slice(-2);
    drawFiles();
    fileBox.scrollIntoView({ block: 'start' });
  }

  $('#new').addEventListener('click', form);
  // The online demo (demo/demo.js) replays saved runs through this same page.
  if (window.DEMO) window.DEMO.open = openRun;
  if (!KEY) view.replaceChildren(h('p', { class: 'msg' }, 'Open the link the app printed when it started (it carries the key).'));
  else form();
})();
