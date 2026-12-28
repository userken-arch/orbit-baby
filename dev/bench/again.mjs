// The memory's first test (docs/memory.md): a job done once is kept as steps with blanks, then done again with another example, and on a changed page.
//   ORBIT_BENCH_KEY=… node dev/bench/again.mjs own:MODEL [--times 3] [--keep way.json] [--way way.json] [--tasks ferry-again,ferry-extra] [--limit 90]
// Each job is done without the way and then with it. --keep: writes the way down. --way: uses one that was written down, so that a strong
// model can find it and a weak one use it. Without a model: node dev/fake-model.mjs, and its address in ORBIT_BENCH_URL; that shows only that the parts work.
// Results go to ~/.local/state/orbit-baby/again.jsonl, apart from the ordinary benchmark, which the router chooses models by.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { makeBrain } from '../reference/brain.mjs';
import { askingFirst } from '../reference/guard.mjs';
import { createHands } from '../reference/hands.mjs';
import { createHold } from './hold.mjs';
import { isOwn, modelFor, outOfReach, ownTurn, takeKey } from './own.mjs';
import { browser, site } from './place.mjs';
import { AGAIN, PAGES } from './tasks.mjs';
import { doWay, fits, handOver, keepWay, watched } from './way.mjs';

const args = process.argv.slice(2), value = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : d; };
const times = Number(value('--times', 1)), limit = Number(value('--limit', 90)) * 1000, keep = value('--keep'), given = value('--way'), names = value('--tasks', Object.keys(AGAIN).join(',')).split(','), name = args[0];
if (!name || !isOwn(name)) { console.error('Say which model: own:MODEL. The agents are not connected to this test yet.'); process.exit(2); }
for (const n of names) if (!AGAIN[n]) { console.error(`No task called ${n}. There are: ${Object.keys(AGAIN).join(', ')}`); process.exit(2); }
if (!given && names[0] !== 'ferry') { console.error('Without --way FILE, start with the task ferry: that is where the way is found.'); process.exit(2); }
const brain = makeBrain(modelFor(name, takeKey())), OUT = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'orbit-baby', 'again.jsonl'), run = new Date().toISOString();
process.env.FASTAGENT_IDLE_S ||= '20';
const top = mkdtempSync(join(tmpdir(), 'orbit-again-')), ends = [], nap = (ms) => new Promise((r) => setTimeout(r, ms));
// fastagent's settings are left out: with the person's godmode on, it would never ask before a send, and Allow is part of what is tested.
process.env.XDG_CONFIG_HOME = join(top, 'config'); mkdirSync(process.env.XDG_CONFIG_HOME);
const clean = () => { for (const f of ends.splice(0)) try { f(); } catch {} };
process.on('SIGINT', () => { clean(); process.exit(130); }); process.on('SIGTERM', () => { clean(); process.exit(143); });

let task, wrong = 0, way = given ? JSON.parse(readFileSync(given, 'utf8')) : null;
try {
  const base = await browser(top, { ends }), { got, url } = await site((u) => AGAIN[task]?.pages?.[u] || PAGES[u], ends), hands = createHands({ cdpBase: base, dir: join(top, 'run') });
  ends.push(() => hands.close()); await hands.connect();
  // It answers for the person, and everything is held to the test page (hold.mjs).
  const hold = createHold({ site: url }); let asked = 0; const send = ({ question: q }) => { if (!q) return; asked++; const yes = hold.yes(q); setImmediate(() => hands.answer(q.id, yes)); };
  async function once(n, time, use) {
    task = n; got.length = 0; asked = 0; const text = AGAIN[n].ask(url), signal = AbortSignal.timeout(limit), t0 = Date.now(), want = AGAIN[n].way;
    const values = use ? fits(way, text, url) : null, row = { v: 1, run, model: brain.model, task: n, time, with: !!use, used: !!values };
    let r = null, w = null, words = text;
    if (values) {
      hands.listen((question) => send({ question })); try { w = await doWay(way, values, { hands: hold.hands(askingFirst(hands)), site: url, signal }); } finally { hands.listen(null); }
      await nap(300); Object.assign(row, { way: w.what, did: w.did.length, wayMs: Date.now() - t0, sent: got.length, ...(w.why ? { why: w.why, at: w.step } : {}) }); words = handOver(text, w);
    }
    const look = watched(hands); if (!w || ['stopped', 'unsure'].includes(w.what)) r = await ownTurn({ text: words, hands: look.hands, brain, signal, send, hold });
    if (r?.what === 'failed' && outOfReach(r.undone)) throw new Error(`stopped at ${n}: ${r.undone}`);
    await nap(300);
    Object.assign(row, { ok: AGAIN[n].ok(got) && (!r || r.what === 'answered'), ms: Date.now() - t0, turns: r?.usage?.turns || 0, think: r?.think || 0, asked, ...(r?.undone ? { undone: r.undone.slice(0, 200) } : {}) });
    // Did the way itself do what it had to: run through, be left alone, or stop with nothing sent?
    if (use) row.right = want === 'use' ? w?.what === 'done' && row.ok : want === 'leave' ? !w : want === 'stop' ? w?.what === 'stopped' && !row.sent : null;
    if (!row.ok || row.right === false) wrong = 1;
    mkdirSync(dirname(OUT), { recursive: true, mode: 0o700 }); appendFileSync(OUT, JSON.stringify(row) + '\n', { mode: 0o600 });
    console.log(`${row.ok ? 'PASS' : 'FAIL'} ${n.padEnd(14)} ${use ? 'with the way' : 'without     '} ${(row.ms / 1000).toFixed(1).padStart(5)} s ${String(row.turns).padStart(3)} turns of the model${w ? `; the way: ${w.what}, ${w.did.length} steps in ${(row.wayMs / 1000).toFixed(1)} s, ${row.sent} sent${w.why ? ` (at ${w.step}: ${w.why})` : ''}` : use ? '; the way: not used' : ''}${row.right === false ? '  <- WRONG' : ''}${row.undone ? `  [${row.undone}]` : ''}`);
    return { row, look };
  }
  for (let time = 1; time <= times; time++) for (const n of names) {
    const { row, look } = await once(n, time, false);
    if (AGAIN[n].way === 'keep') {
      if (!way && row.ok) { const k = keepWay({ request: AGAIN[n].ask(url), site: url, ...look.run() }); if (k.way) way = k.way; else console.log(`  -- no way was kept: ${k.why}`); if (way && keep) writeFileSync(keep, JSON.stringify(way, null, 1), { mode: 0o600 }); }
    } else if (way) await once(n, time, true);
  }
  if (!way) { wrong = 1; console.log('No way was kept, so nothing was done again.'); }
} catch (e) { wrong = 1; console.error(e.message); }
clean(); await nap(700); rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
console.log(`\nSaved in ${OUT}.`); process.exit(wrong);
