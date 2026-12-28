// The benchmark: the same small jobs for each model, through Orbit's real harness and the real fastagent, in a private browser on test pages.
//   node dev/bench/run.mjs [model or agent ...] [--tasks mail,shop] [--times 3] [--show] [--limit 90]
// A name with a slash is a model of OpenCode's (opencode/deepseek-v4.1-flash-free); claude is Claude Code, on your own account.
// own:MODEL is Orbit's own loop with a key for testing, or a server of one's own: see own.mjs. Never the key saved in Orbit.
// own-rust:MODEL is the same with the Rust server (core/), which is what Linux ships: see own-rust.mjs. Build it first. own: stays the older JavaScript loop.
// auto: the router chooses among the free models, as in everyday use (harness/router.mjs). Other names are measured without it.
// --show: a browser you can watch.
// --kept-back: Ken's own tasks from outside the repo instead, and only how many passed (kept-back.mjs).
// Everybody is held to the test page (hold.mjs): no app, window or picture of the screen, no other address or file, no shell or other tool of the
// agent's own. Who can't be held to it isn't measured.
// Results are added to ~/.local/state/orbit-baby/bench.jsonl; node dev/bench/report.mjs reads them. Every word, call and result of a run is
// kept beside it in bench-runs/ (whole.mjs).
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHands } from '../reference/hands.mjs';
import { createBrain, onPath } from '../reference/harness/index.mjs';
import { createAcp } from '../reference/harness/acp.mjs';
import { cleanEnv } from '../../harness/claude.mjs';
import { createRouter } from '../reference/harness/router.mjs';
import * as ordinary from './tasks.mjs';
import { countLine, loadKeptBack } from './kept-back.mjs';
import { browser, site } from './place.mjs';
import { makeBrain } from '../reference/brain.mjs';
import { cantHold, createHold, ownTool } from './hold.mjs';
import { isOwn, modelFor, outOfReach, ownTurn, takeKey } from './own.mjs';
import { createOwnRust, isOwnRust, rustModelFor, rustOutOfReach } from './own-rust.mjs';
import { createWhole, keepWhole } from './whole.mjs';
import { permission, verifyOpencode } from './opencode.mjs';

const args = process.argv.slice(2), flag = (n) => { const i = args.indexOf(n); return i >= 0 && !!args.splice(i, 1); }, value = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : d; };
if (flag('--shell')) { console.error('--shell is gone: a shell can take a picture of your screen and read your files, and nothing here can hold it to the test page. It can come back with a sandbox (rule 4 in TODO.md).'); process.exit(2); }
const keptBack = flag('--kept-back');
if (keptBack && (args.includes('--show') || args.includes('--tasks'))) { console.error('--kept-back runs all of them and shows only how many passed: leave out --show and --tasks.'); process.exit(2); }
const { PAGES, TASKS } = keptBack ? await loadKeptBack().catch((e) => { console.error(e.message); process.exit(2); }) : ordinary;
const show = flag('--show'), times = Number(value('--times', 1)), limit = Number(value('--limit', 90)) * 1000, names = value('--tasks', Object.keys(TASKS).join(',')).split(',');
const defaultModel = 'opencode/deepseek-v4.1-flash-free', who = args.length ? args : [defaultModel];
for (const n of names) if (!TASKS[n]) { console.error(`No task called ${n}. There are: ${Object.keys(TASKS).join(', ')}`); process.exit(2); }
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..'), OUT = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'orbit-baby', 'bench.jsonl');
const git = (...a) => { try { return execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim(); } catch { return ''; } };
// "+" : there were changes that aren't in that commit, so the number alone doesn't say what was tested.
const version = git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain') ? '+' : ''), run = new Date().toISOString(), WHOLE = join(dirname(OUT), 'bench-runs', `${run.replace(/:/g, '-')}.jsonl`), own = takeKey();
process.env.FASTAGENT_IDLE_S ||= '20';      // its services go soon after the run
// A second wall: fastagent and the agents aren't told where the person's screen is. Only the test browser is, for --show.
const screen = { ...process.env }; for (const k of ['WAYLAND_DISPLAY', 'DISPLAY', 'XAUTHORITY', 'HYPRLAND_INSTANCE_SIGNATURE', 'SWAYSOCK']) delete process.env[k];
let saved = 0; const counts = new Map();
const top = mkdtempSync(join(tmpdir(), 'orbit-bench-')), nap = (ms) => new Promise((r) => setTimeout(r, ms)), ends = [];
async function measure(name) {
  let busy = 0; const rust = isOwnRust(name) ? rustModelFor(name, own) : null, mine = rust || (isOwn(name) ? makeBrain({ ...modelFor(name, own), onWait: (s) => { busy += s * 1000; } }) : null); if (mine) name = `${rust ? 'own-rust' : 'own'}:${mine.model}`;
  const auto = name === 'auto', agent = mine ? 'own' : name.includes('/') || auto ? 'opencode' : name, cant = cantHold(agent); if (cant) throw new Error(cant);
  const dir = mkdtempSync(join(top, 'm-')), folder = join(dir, 'work'); mkdirSync(folder);
  // Keep personal fastagent settings (including godmode) out of the run.
  const configHome = join(dir, 'config'); mkdirSync(configHome);
  let agentEnv, command;
  if (agent === 'opencode') {
    const profile = join(dir, 'opencode'), config = join(profile, 'opencode.json');
    mkdirSync(profile, { mode: 0o700 });
    command = onPath('opencode');
    writeFileSync(config, JSON.stringify({ model: auto ? defaultModel : name, permission }));
    // Personal instructions and agent definitions are loaded outside the JSON config too.
    // Keep the sign-in directory, but start with a fresh home and load only the benchmark's user config.
    agentEnv = cleanEnv(Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^OPENCODE_/i.test(key))));
    Object.assign(agentEnv, {
      HOME: profile, USERPROFILE: profile, XDG_CONFIG_HOME: join(profile, 'config'),
      XDG_DATA_HOME: process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'),
      OPENCODE_CONFIG: config, OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    });
  }
  const count = { passed: 0, tried: 0, planned: times * names.length }; if (keptBack) counts.set(name, count);
  const words = `walnut-${Math.random().toString(36).slice(2)}`, file = join(folder, 'picture.txt'); writeFileSync(file, words);
  const base = await browser(dir, { show, ends, env: screen }), { got, url } = await site((u) => PAGES[u], ends); let kept = [], strayed = 0, escaped = null, leave = null;
  const hold = createHold({ site: url, files: [file], onStray: () => { strayed++; } });
  // A step with a tool of the agent's own shouldn't be possible. One refused by a question is counted there, one that failed is counted here; one that ran ends the run, and its task isn't kept.
  const record = (e) => { kept.push(e); if (e.kind || e.by === 'refused' || !ownTool(e)) return; strayed++; if (e.ok !== false || /^(exit|not finished)/.test(e.error || '')) { escaped = e.tool || 'something'; leave?.abort(); } };
  const whole = createWhole(), hands = createHands({ cdpBase: base, dir: join(dir, 'run'), configHome }), brain = mine ? null : createBrain({
    handsOnly: true, hands: whole.hands(hold.hands(hands)), agentEnv, record,
    ...(agent === 'opencode' ? { make: (_use, options) => createAcp({ ...options, agent, command }) } : {}),
    ...(auto ? { route: createRouter() } : {}),
  });
  ends.push(() => brain?.close(), () => hands.close());
  const server = rust && createOwnRust({ provider: rust, base, dir, hold, stray: () => { strayed++; }, watch: whole.hands }); if (server) ends.push(() => server.close());
  for (let time = 1; time <= times; time++) for (const n of names) {
    let asked = [], t0, r;
    // It answers for the person, at once, but only about a step on the test page; anything else is a no, and is counted.
    const send = (e) => { const q = e.type === 'question' && e.question; if (!q || asked.includes(q.id)) return; asked.push(q.id);
      const yes = hold.yes(q); if (!yes) strayed++; setImmediate(() => (mine ? hands : brain).answer(q.id, yes)); };
    // An agent that didn't start says nothing about the model (OpenCode's shared database is sometimes locked): tried again, and then left out.
    for (let go = 1; go <= 3; go++) {
      if (agent === 'opencode') verifyOpencode(command, { cwd: folder, env: agentEnv });
      got.length = 0; kept = []; asked = []; strayed = 0; busy = 0; t0 = Date.now(); leave = new AbortController(); whole.start(TASKS[n].ask(url, file)); const started = () => kept.some((e) => e.kind === 'turn');
      if (mine) {
        r = rust ? await server.turn({ text: TASKS[n].ask(url, file), signal: AbortSignal.timeout(limit), onAsk: (q) => asked.push(q.id) }) : await ownTurn({ text: TASKS[n].ask(url, file), hands, brain: whole.brain(mine), signal: AbortSignal.timeout(limit), send, hold });
        if (rust) busy = r.busy; if (r.what === 'failed' && (rust ? rustOutOfReach : outOfReach)(r.undone)) throw new Error(`stopped at ${n}: ${r.undone} The tasks before it are kept.`);
        break;
      }
      r = await brain.turn({ use: agent, folder, text: TASKS[n].ask(url, file), fresh: true, signal: AbortSignal.any([AbortSignal.timeout(limit), leave.signal]), send });
      if (escaped) throw new Error(`stopped at ${n}: the agent used a tool of its own (${escaped}), which nothing here holds to the test page. This task isn't kept; the ones before it are.`);
      const end = kept.find((e) => e.kind === 'turn');
      if (end?.what === 'failed' && /limit|quota|429|credit/i.test(end.error || '')) throw new Error(`stopped at ${n}: ${end.error}. The tasks before it are kept.`);
      if (started()) break; if (!keptBack) console.log(`  -- ${name.split('/').pop()} ${n}: the agent didn't start (${(r.undone || '').slice(0, 120)})`); r = null; await nap(3000 * go);
    }
    if (!r) { wrong = 1; continue; }
    await nap(300);
    const steps = kept.filter((e) => !e.kind), end = mine ? { what: r.what, model: name } : kept.find((e) => e.kind === 'turn'), sum = (k) => steps.reduce((a, e) => a + (e[k] || 0), 0), said = r.text || '';
    const ok = end?.what === 'answered' && !!TASKS[n].ok(got, said, words), late = r.undone === 'Stopped.' && Date.now() - t0 >= limit;
    if (keptBack) { count.tried++; if (ok) count.passed++; continue; }        // nothing else about it is kept
    const row = { v: 1, run, version, shell: false, held: 'page', name, model: end?.model || name, ...(auto ? { models: [...new Set(kept.map((e) => e.model).concat(kept.map((e) => e.from)).filter(Boolean))], switches: kept.filter((e) => e.kind === 'switch').map((e) => `${e.from} ${e.what} → ${e.model}`) } : {}), task: n, time, ok, end: late ? 'too long' : end?.what || 'failed', ms: Date.now() - t0, steps: mine ? r.steps : steps.length, bad: mine ? r.bad : steps.filter((e) => e.ok === false).length,
      think: mine ? r.think : sum('think'), act: mine ? r.act : sum('ms'), waited: sum('waited'), asked: asked.length, strayed, troubles: kept.filter((e) => e.kind === 'trouble').map((e) => e.what), errors: (mine ? r.errors : steps.filter((e) => e.error).map((e) => `${e.tool}: ${e.error}`)).slice(0, 8), ...(mine ? { busy: Math.round(busy), tokens: r.usage } : {}), ...(r.undone && !late ? { why: r.undone.slice(0, 200) } : {}) };
    mkdirSync(dirname(OUT), { recursive: true, mode: 0o700 }); appendFileSync(OUT, JSON.stringify(row) + '\n', { mode: 0o600 }); saved++;
    keepWhole(WHOLE, { v: 1, run, held: 'page', name, model: row.model, task: n, time, ok, end: row.end, site: got, whole: whole.end(said) });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${(auto ? `auto: ${row.model.split('/').pop()}` : name.split('/').pop()).padEnd(28)} ${n.padEnd(7)} ${(row.ms / 1000).toFixed(0).padStart(3)} s ${String(row.steps).padStart(3)} steps ${row.bad ? `${row.bad} went wrong` : ''}${row.end !== 'answered' ? ` [${row.end}${row.why ? `: ${row.why}` : ''}]` : ''}${ok ? '' : `  site got ${JSON.stringify(got).slice(0, 160)}`}`);
  }
  await brain?.close(); hands.close(); server?.close();
}
const clean = () => { for (const f of ends.splice(0)) try { f(); } catch {} };
process.on('SIGINT', () => { clean(); process.exit(130); }); process.on('SIGTERM', () => { clean(); process.exit(143); });
// One after the other: side by side they slow each other down, and the times are part of what is measured.
let wrong = 0;
for (const n of who) try { await measure(n); } catch (e) { wrong = 1; if (!keptBack) console.error(`${n}: ${e.message}`); else if (!counts.size) console.error(`${n}: it didn't start. An ordinary run says why.`); }
for (const [name, count] of counts) console.log(countLine(name, count));
clean(); await nap(700); rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
if (keptBack) process.exit(wrong);
console.log(saved ? `\nSaved in ${OUT}. Compare: node dev/bench/report.mjs\nEvery word, call and result: ${WHOLE}` : '\nNothing was saved: no task was finished.'); process.exit(wrong);
