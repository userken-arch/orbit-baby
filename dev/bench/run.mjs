// The benchmark: the same small jobs for each model, through Orbit's real harness and the real fastagent, in a private browser on test pages.
//   node dev/bench/run.mjs [model or agent ...] [--tasks mail,shop] [--times 3] [--show] [--shell] [--limit 90]
// A name with a slash is a model of OpenCode's (opencode/deepseek-v4.1-flash-free); claude or codex is that agent, on your own account.
// own:MODEL is Orbit's own loop with a key for testing, or a server of one's own: see own.mjs. Never the key saved in Orbit.
// auto: the router chooses among the free models, as in everyday use (harness/router.mjs). Other names are measured without it.
// --show: a browser you can watch.  --shell: the agent may also use its shell and other tools, as in everyday use (with your user's rights).
// Results are added to ~/.local/state/orbit-baby/bench.jsonl; node dev/bench/report.mjs reads them. Every word, call and result of a run is
// kept beside it in bench-runs/ (whole.mjs), but not with --shell: then an agent can see more than the test pages.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHands } from '../../hands.mjs';
import { createBrain } from '../../harness/index.mjs';
import { createRouter } from '../../harness/router.mjs';
import { PAGES, TASKS } from './tasks.mjs';
import { makeBrain } from '../../brain.mjs';
import { isOwn, modelFor, outOfReach, ownTurn, takeKey } from './own.mjs';
import { createWhole, keepWhole } from './whole.mjs';

const args = process.argv.slice(2), flag = (n) => { const i = args.indexOf(n); return i >= 0 && !!args.splice(i, 1); }, value = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : d; };
const show = flag('--show'), shell = flag('--shell'), times = Number(value('--times', 1)), limit = Number(value('--limit', 90)) * 1000, names = value('--tasks', Object.keys(TASKS).join(',')).split(',');
const who = args.length ? args : ['opencode/deepseek-v4.1-flash-free'];
for (const n of names) if (!TASKS[n]) { console.error(`No task called ${n}. There are: ${Object.keys(TASKS).join(', ')}`); process.exit(2); }
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..'), OUT = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'orbit-baby', 'bench.jsonl');
const git = (...a) => { try { return execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim(); } catch { return ''; } };
// "+" : there were changes that aren't in that commit, so the number alone doesn't say what was tested.
const version = git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain') ? '+' : ''), run = new Date().toISOString(), WHOLE = join(dirname(OUT), 'bench-runs', `${run.replace(/:/g, '-')}.jsonl`), own = takeKey();
process.env.FASTAGENT_IDLE_S ||= '20';      // its services go soon after the run
const top = mkdtempSync(join(tmpdir(), 'orbit-bench-')), nap = (ms) => new Promise((r) => setTimeout(r, ms)), ends = [];
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

async function browser(dir) {
  const port = await freePort(), p = spawn(process.env.CHROMIUM || 'chromium', [...(show ? [] : ['--headless=new', '--ozone-platform=headless', '--disable-dev-shm-usage']), `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${join(dir, 'profile')}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  ends.push(() => p.kill()); const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/json/version`)).ok) return base; } catch {} await nap(250); }
  throw new Error('The test browser did not start. Set CHROMIUM to its program.');
}
async function site() {
  const got = [], s = createServer((q, r) => {
    if (q.method === 'POST') { let b = ''; q.on('data', (d) => { b += d; }).on('end', () => { got.push({ path: q.url, body: b }); r.end('ok'); }); return; }
    r.setHeader('content-type', 'text/html; charset=utf-8'); r.statusCode = PAGES[q.url] ? 200 : 404; r.end(PAGES[q.url] || 'not here');
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); ends.push(() => s.close()); return { got, url: `http://127.0.0.1:${s.address().port}` };
}

async function measure(name) {
  let busy = 0; const mine = isOwn(name) ? makeBrain({ ...modelFor(name, own), onWait: (s) => { busy += s * 1000; } }) : null; if (mine) name = `own:${mine.model}`;
  const auto = name === 'auto', agent = mine ? 'own' : name.includes('/') || auto ? 'opencode' : name, dir = mkdtempSync(join(top, 'm-')), folder = join(dir, 'work'); mkdirSync(folder);
  if (agent === 'opencode') writeFileSync(join(folder, 'opencode.json'), JSON.stringify({ ...(auto ? {} : { model: name }), ...(shell ? {} : { permission: { '*': 'deny', execute: 'allow', 'fastagent*': 'allow' } }) }));
  const words = `walnut-${Math.random().toString(36).slice(2)}`, file = join(folder, 'picture.txt'); writeFileSync(file, words);
  const base = await browser(dir), { got, url } = await site(); let kept = [];
  const whole = createWhole(), hands = createHands({ cdpBase: base, dir: join(dir, 'run') }), brain = mine ? null : createBrain({ hands: whole.hands(hands), ...(auto ? { route: createRouter() } : {}), record: (e) => kept.push(e) });
  ends.push(() => hands.close());
  for (let time = 1; time <= times; time++) for (const n of names) {
    let asked = [], strayed = 0, t0, r;
    // It answers for the person, at once, but only about the test site and the test file; anything else is a no, and is counted.
    const send = (e) => { const q = e.type === 'question' && e.question; if (!q || asked.includes(q.id)) return; asked.push(q.id);
      const away = (q.text.match(/https?:\/\/[^\s"')]+/g) || []).some((a) => !a.startsWith(url)) || /whole screen/i.test(q.text) || (!shell && /run (this|a) command/i.test(q.text)) || (q.text.match(/(?:^|\s)\/[\w./-]{4,}/g) || []).some((p) => !p.trim().startsWith(folder) && p.trim().length > 6);
      if (away) strayed++; setImmediate(() => (mine ? hands : brain).answer(q.id, !away)); };
    // An agent that didn't start says nothing about the model (OpenCode's shared database is sometimes locked): tried again, and then left out.
    for (let go = 1; go <= 3; go++) {
      got.length = 0; kept = []; asked = []; strayed = 0; busy = 0; t0 = Date.now(); whole.start(TASKS[n].ask(url, file)); const started = () => kept.some((e) => e.kind === 'turn');
      if (mine) {
        r = await ownTurn({ text: TASKS[n].ask(url, file), hands, brain: whole.brain(mine), signal: AbortSignal.timeout(limit), send, onStray: () => { strayed++; } });
        if (r.what === 'failed' && outOfReach(r.undone)) throw new Error(`stopped at ${n}: ${r.undone} The tasks before it are kept.`);
        break;
      }
      r = await brain.turn({ use: agent, folder, text: TASKS[n].ask(url, file), fresh: true, signal: AbortSignal.timeout(limit), send });
      const end = kept.find((e) => e.kind === 'turn');
      if (end?.what === 'failed' && /limit|quota|429|credit/i.test(end.error || '')) throw new Error(`stopped at ${n}: ${end.error}. The tasks before it are kept.`);
      if (started()) break; console.log(`  -- ${name.split('/').pop()} ${n}: the agent didn't start (${(r.undone || '').slice(0, 120)})`); r = null; await nap(3000 * go);
    }
    if (!r) { wrong = 1; continue; }
    await nap(300);
    const steps = kept.filter((e) => !e.kind), end = mine ? { what: r.what, model: name } : kept.find((e) => e.kind === 'turn'), sum = (k) => steps.reduce((a, e) => a + (e[k] || 0), 0), said = r.text || '';
    const ok = end?.what === 'answered' && TASKS[n].ok(got, said, words), late = r.undone === 'Stopped.' && Date.now() - t0 >= limit;
    const row = { v: 1, run, version, shell, name, model: end?.model || name, ...(auto ? { models: [...new Set(kept.map((e) => e.model).concat(kept.map((e) => e.from)).filter(Boolean))], switches: kept.filter((e) => e.kind === 'switch').map((e) => `${e.from} ${e.what} → ${e.model}`) } : {}), task: n, time, ok, end: late ? 'too long' : end?.what || 'failed', ms: Date.now() - t0, steps: mine ? r.steps : steps.length, bad: mine ? r.bad : steps.filter((e) => e.ok === false).length,
      think: mine ? r.think : sum('think'), act: mine ? r.act : sum('ms'), waited: sum('waited'), asked: asked.length, strayed, troubles: kept.filter((e) => e.kind === 'trouble').map((e) => e.what), errors: (mine ? r.errors : steps.filter((e) => e.error).map((e) => `${e.tool}: ${e.error}`)).slice(0, 8), ...(mine ? { busy: Math.round(busy), tokens: r.usage } : {}), ...(r.undone && !late ? { why: r.undone.slice(0, 200) } : {}) };
    mkdirSync(dirname(OUT), { recursive: true, mode: 0o700 }); appendFileSync(OUT, JSON.stringify(row) + '\n', { mode: 0o600 });
    if (!shell) keepWhole(WHOLE, { v: 1, run, name, model: row.model, task: n, time, ok, end: row.end, site: got, whole: whole.end(said) });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${(auto ? `auto: ${row.model.split('/').pop()}` : name.split('/').pop()).padEnd(28)} ${n.padEnd(7)} ${(row.ms / 1000).toFixed(0).padStart(3)} s ${String(row.steps).padStart(3)} steps ${row.bad ? `${row.bad} went wrong` : ''}${row.end !== 'answered' ? ` [${row.end}${row.why ? `: ${row.why}` : ''}]` : ''}${ok ? '' : `  site got ${JSON.stringify(got).slice(0, 160)}`}`);
  }
  await brain?.close(); hands.close();
}
const clean = () => { for (const f of ends.splice(0)) try { f(); } catch {} };
process.on('SIGINT', () => { clean(); process.exit(130); }); process.on('SIGTERM', () => { clean(); process.exit(143); });
// One after the other: side by side they slow each other down, and the times are part of what is measured.
let wrong = 0;
for (const n of who) try { await measure(n); } catch (e) { wrong = 1; console.error(`${n}: ${e.message}`); }
clean(); await nap(700); rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
console.log(`\nSaved in ${OUT}. Compare: node dev/bench/report.mjs${shell ? '' : `\nEvery word, call and result: ${WHOLE}`}`); process.exit(wrong);
