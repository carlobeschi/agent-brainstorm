// A fake agent for the brainstorm app: reads the prompt on stdin and answers
// by its shape. argv: <read|build> <name>. No model is called.
const fs = require('fs');
const [mode, name] = process.argv.slice(2);
let p = '';
process.stdin.on('data', c => { p += c; });
process.stdin.on('end', () => {
  if (mode === 'build' && /reviewed your build/.test(p)) {
    // The second round: make the first change on the list, say which ones were taken.
    const n = (p.match(/^S\d+\. /gm) || []).length;
    fs.writeFileSync(`refined-${name}.md`, `refined by ${name}\n${(/^S1\. (.*)$/m.exec(p) || [])[1] || ''}\n`);
    return console.log(`WHAT I CHANGED: made the first change.\nTOOK: ${n ? 'S1' : 'none'}\nLEFT: ${n > 1 ? 'S2 - not needed' : 'none'}\nNOT DONE: nothing`);
  }
  if (mode === 'build') {
    if (/hello\.txt/.test(p)) { fs.writeFileSync('hello.txt', 'hi'); return console.log('done'); }
    // Agent b fails once, before touching anything, as a provider error would.
    const mark = require('path').join(require('os').tmpdir(), `bs-fake-${require('crypto').createHash('md5').update(process.cwd()).digest('hex')}`);
    if (name === 'b' && !fs.existsSync(mark)) { fs.writeFileSync(mark, 'x'); console.error('provider error'); process.exit(2); }
    fs.writeFileSync(`plan-${name}.md`, `# ${name}\n`);
    if (/a web page/.test(p)) fs.writeFileSync('index.html', `<!doctype html><title>${name}</title><h1>page by ${name}</h1>`);
    fs.writeFileSync('BRAINSTORM.md', `built by ${name} home ${require('path').basename(process.env.HOME || '')}\n`);
    return console.log(`WHAT I BUILT: a plan, by ${name} (Claude).\nHOW TO SEE IT: open plan-${name}.md\nNOT DONE: nothing`);
  }
  if (mode === 'research') {
    if (/Open the web page/.test(p)) return console.log('Example Domain');
    return console.log(`FINDING: ${name} fact one\nSOURCE: own knowledge\nFINDING: ${name} fact two\nSOURCE: notes.md\nSURPRISE: ${name} surprise\nSOURCE: own knowledge`);
  }
  if (/writing the instructions/.test(p)) {
    if (name === 'bad') return console.log('I would rather not.');
    return console.log('```json\n' + JSON.stringify({
      research: 'CUSTOM research by the writer. Problem: {problem}. Web: {web}. Readers: {sharing}.',
      ideas: 'CUSTOM ideas by the writer. Problem: {problem}. Notes: {notes}. Propose exactly {ideas_per_agent} ideas; {top} go forward.',
      vote: 'CUSTOM vote by the writer. Problem: {problem}. Score every idea below.\n{ideas}\nCriteria: {criteria}',
      build: 'CUSTOM build by the writer. Problem: {problem}. Notes: {notes}. Develop:\n{winners}\nCommands: {can_run}.',
    }) + '\n```');
  }
  if (/writing the brief/.test(p)) return console.log(`Brief by ${name}: ${(/THE PERSON'S GOAL\n(.*)/.exec(p) || [])[1]}, written out in full.`);
  if (/the person who set the problem will answer questions/.test(p)) return console.log(name === 'a' ? 'QUESTION: Who is it for?\nQUESTION: Any deadline?' : 'NONE');
  // With help allowed, agent b stops once in the ideas step to ask.
  if (name === 'b' && /Propose exactly/.test(p) && /HELP: your question/.test(p) && !/The person answered/.test(p)) return console.log('Thinking...\nHELP: Should the ideas be cheap?');
  // Reviews and the final vote read the copies of the other builds: build-1, build-2...
  const builds = () => fs.readdirSync('.').filter(d => /^build-\d+$/.test(d)).sort();
  if (/Review each build/.test(p)) return console.log(builds().map((d, k) => `BUILD ${k + 1}\nWORKS: ${name} likes ${fs.readdirSync(d).filter(f => f.endsWith('.md')).sort().join(' ')}\nPROBLEMS: none\nSUGGEST: ${name} says add a title to ${d}\nSUGGEST: ${name} says add colour`).join('\n\n'));
  if (/score it from 1 \(poor\)/.test(p)) return console.log(builds().map((d, k) => `B${k + 1}: ${fs.readdirSync(d).some(f => f === 'refined-a.md') ? 9 : 6} - ok`).join('\n'));
  if (/word\.txt/.test(p)) return console.log(fs.readFileSync('word.txt', 'utf8'));
  if (/Propose exactly (\d+)/.test(p)) {
    const n = Number(/Propose exactly (\d+)/.exec(p)[1]);
    const seen = fs.existsSync('notes.md') ? ' (read notes.md)' : '';
    return console.log(Array.from({ length: n }, (_, k) => `IDEA: ${name} idea ${k + 1}${seen}\nWHAT: something\nthat helps ${k + 1}.\nWHY: because`).join('\n\n'));
  }
  if (/Score every idea/.test(p)) {
    const lines = p.split('\n').filter(l => /^I\d+\. /.test(l));
    const crit = p.split('\n').filter(l => /^C\d+\. /.test(l)).length;
    // With criteria: a block per idea; the first criterion carries the preference, the others get 5.
    if (crit) return console.log(lines.map(l => { const n = l.match(/^I(\d+)/)[1]; const s = /idea 2/.test(l) ? 9 : /idea 1/.test(l) ? 6 : 3; return [`**I${n}**`, ...Array.from({ length: crit }, (_, k) => `- C${k + 1}: ${k ? 5 : s} - because ${k + 1}`)].join('\n'); }).join('\n\n'));
    return console.log(lines.map(l => { const n = l.match(/^I(\d+)/)[1]; return `I${n}: ${/idea 2/.test(l) ? 9 : /idea 1/.test(l) ? 6 : 3} - ok`; }).join('\n'));
  }
  console.log('?');
});
