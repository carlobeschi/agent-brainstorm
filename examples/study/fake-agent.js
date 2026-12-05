// A fake agent for study mode (app/study.js): reads the prompt on stdin and
// answers by its shape, like the real CLIs would, but never calls a model.
// argv: <read|research|build> <name> [behaviours, comma-separated]
// Behaviours, each "what" or "what:phase": fail, empty, slow, huge, garbled,
// noreadme, html, symlink, leak, tie, oddname, notokens, once429 (fails the first
// time in a folder, like a provider's quota error, then works), partial429 (writes a
// file, then fails the first time). Phases: lookup, make, research,
// ideas, vote, build, review, refine, final.
// It prints "model: fake-<name>-1" and "tokens used: 1,234" on stderr, as a CLI might.
const fs = require('fs');
const path = require('path');
const [mode, name, opts = ''] = process.argv.slice(2);
const want = new Set(opts.split(',').filter(Boolean));
let p = '';
process.stdin.on('data', c => { p += c; });
process.stdin.on('end', () => {
  const phase =
    /Look up whatever/.test(p) ? 'lookup'
    : /Decide yourself what to make/.test(p) ? 'make'
    : /Bring back at most 6 findings/.test(p) ? 'research'
    : /Propose exactly \d+/.test(p) ? 'ideas'
    : /Score every idea/.test(p) ? 'vote'
    : /reviewed your build|improve your build after its reviews/.test(p) ? 'refine'
    : /Review each build|Review it as you would/.test(p) ? 'review'
    : /score it from 1 \(poor\)/.test(p) ? 'final'
    : mode === 'build' ? 'build' : 'other';
  const has = w => want.has(w) || want.has(`${w}:${phase}`);
  console.error(`model: fake-${name}-1`);
  if (!has('notokens')) console.error(`tokens used: 1,${String(100 + p.length % 900)}`);
  const once = () => {
    const mark = path.join(require('os').tmpdir(), `study-fake-${require('crypto').createHash('md5').update(`${process.cwd()}|${name}|${phase}`).digest('hex')}`);
    if (fs.existsSync(mark)) return false;
    fs.writeFileSync(mark, 'x'); return true;
  };
  if ((has('once429') || has('partial429')) && once()) {
    if (has('partial429')) fs.writeFileSync('partial.md', 'half done\n');
    console.error('Error: RESOURCE_EXHAUSTED (429): quota exceeded for this user');
    process.exit(1);
  }
  if (has('fail')) { console.error('provider error'); process.exit(2); }
  if (has('slow')) { setTimeout(() => console.log('late'), 60000); return; }
  if (has('empty')) return;
  if (has('huge')) { process.stdout.write('x'.repeat(1100 * 1024)); return; }
  if (has('garbled')) return console.log('I would rather talk about something else.');
  const builds = () => fs.readdirSync('.').filter(d => /^build-\d+$/.test(d)).sort();
  if (phase === 'lookup') return console.log(`Notes by ${name}: a shop sells kites; https://example.com/kites`);
  if (phase === 'research') return console.log(`FINDING: ${name} fact one\nSOURCE: https://example.com/a\nFINDING: ${name} fact two\nSOURCE: own knowledge\nSURPRISE: ${name} surprise\nSOURCE: own knowledge`);
  if (phase === 'ideas') {
    const n = Number(/Propose exactly (\d+)/.exec(p)[1]);
    return console.log(Array.from({ length: n }, (_, k) => `IDEA: ${name} idea ${k + 1}\nWHAT: a thing that helps, number ${k + 1}.\nWHY: because`).join('\n\n'));
  }
  if (phase === 'vote') {
    const lines = p.split('\n').filter(l => /^I\d+\. /.test(l));
    const crit = p.split('\n').filter(l => /^C\d+\. /.test(l)).length;
    const score = l => /idea 2\b/.test(l) ? 9 : /idea 1\b/.test(l) ? 7 : 4;
    if (crit) return console.log(lines.map(l => { const n = l.match(/^I(\d+)/)[1]; return [`I${n}`, ...Array.from({ length: crit }, (_, k) => `C${k + 1}: ${k ? 5 : score(l)} - because`)].join('\n'); }).join('\n\n'));
    return console.log(lines.map(l => `I${l.match(/^I(\d+)/)[1]}: ${score(l)} - ok`).join('\n'));
  }
  if (phase === 'review') return console.log(builds().map((d, k) => `BUILD ${k + 1}\nWORKS: ${name} likes ${fs.readdirSync(d).sort().join(' ')}\nPROBLEMS: none\nSUGGEST: ${name} says add a title to ${d}\nSUGGEST: ${name} says add colour`).join('\n\n'));
  if (phase === 'final') return console.log(builds().map((d, k) => `B${k + 1}: ${has('tie') ? 7 : fs.existsSync(path.join(d, 'refined.md')) ? 6 + (fs.readFileSync(path.join(d, 'README.md'), 'utf8').length % 4) : 5} - ok`).join('\n'));
  if (phase === 'refine') {
    const n = (p.match(/^S\d+\. /gm) || []).length;
    fs.writeFileSync('refined.md', `refined by ${name}\n${(/^S1\. (.*)$/m.exec(p) || [])[1] || ''}\n`);
    return console.log(`WHAT I CHANGED: made the first change.\nTOOK: ${n ? 'S1' : 'none'}\nLEFT: ${n > 1 ? 'S2 - not needed' : 'none'}\nNOT DONE: nothing`);
  }
  if (phase === 'build' || phase === 'make') {
    const note = /BRAINSTORM\.md/.test(p) && !/WORKLOG\.md/.test(p) ? 'BRAINSTORM.md' : 'WORKLOG.md';
    fs.writeFileSync(note, `notes by ${name}\n`);
    if (!has('noreadme')) fs.writeFileSync('README.md', `# Kite kit\n\nA small kit, made by ${name}${has('leak') ? ' (Claude) in /Users/somebody/work' : ''}.\n\n- [the plan](plan.md)\n- [a link](https://example.com)\n`);
    fs.writeFileSync('plan.md', `# Plan by ${name}\n\n${phase === 'make' ? 'made in one pass' : 'built from the winning idea'}\n`);
    if (has('html')) fs.writeFileSync('page.html', '<!doctype html><script>document.title="ran"</script><h1>page</h1>');
    if (has('symlink')) fs.symlinkSync('/etc/hosts', 'hosts-link');
    if (has('oddname')) fs.writeFileSync('we\u0007ird.txt', 'x');
    return console.log(`WHAT I BUILT: a kite kit, by ${name}.\nHOW TO SEE IT: open README.md\nNOT DONE: nothing`);
  }
  if (/word\.txt/.test(p)) return console.log(fs.readFileSync('word.txt', 'utf8'));
  console.log('?');
});
