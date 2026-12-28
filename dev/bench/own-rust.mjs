// The benchmark's side for the Rust server (core/), which is what Linux ships: `own-rust:MODEL`. `own:MODEL` stays the older JavaScript loop (own.mjs).
//   cargo build --manifest-path core/Cargo.toml --locked --bins
//   ORBIT_BENCH_KEY=… node dev/bench/run.mjs own-rust:MODEL       ORBIT_WIRE_SERVER: another build of the server
// The real program is started as the app starts it, and is asked over HTTP. What is around it is the benchmark's own: an empty home, so that no
// setting, key, history or log of the person's is read or written; the key for testing; the private browser; and a gate before fastagent
// (held-fa.mjs) where hold.mjs decides about each call, as for everybody else.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, chmodSync, constants, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { wrong } from '../../harness/steps.mjs';
import { findFastagent } from '../reference/fastagent.mjs';
import { modelFor } from './own.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url)), BUILD = 'cargo build --manifest-path core/Cargo.toml --locked --bins', NOWHERE = 'http://127.0.0.1:1';
export const BUILT = join(REPO, 'core/target/debug/orbit-server');
export const isOwnRust = (name) => name === 'own-rust' || name.startsWith('own-rust:');
export const rustModelFor = (name, own) => { try { return modelFor(name.replace(/^own-rust/, 'own'), own); } catch (e) { throw new Error(e.message.replace(/\bown(?=:| needs)/g, 'own-rust')); } };
// The server's words for a key or provider that stopped it (core/src/model/transport.rs), or a server or fastagent that didn't start: not the model's fault, so the run ends there.
export const rustOutOfReach = (error) => /Could not reach the model|refused your key|no credit left|daily limit is used up|model is still busy|asked for a longer wait|server did not start|Could not start fastagent|Install fastagent|approval socket/i.test(error || '');

// An older build would be measured under the newest commit's number, so it is refused.
export function serverProgram(env = process.env, built = BUILT) {
  const file = env.ORBIT_WIRE_SERVER || built;
  try { accessSync(file, constants.X_OK); } catch { throw new Error(`There is no Rust server at ${file}. Build it: ${BUILD}`); }
  if (!env.ORBIT_WIRE_SERVER) { const src = join(REPO, 'core/src'), made = statSync(file).mtimeMs; if (readdirSync(src, { recursive: true }).some((f) => f.endsWith('.rs') && statSync(join(src, f)).mtimeMs > made)) throw new Error(`The Rust server is older than its source. Build it again: ${BUILD}`); }
  return file;
}
// All the server is told, and nothing of the person's: also not where their screen is. Its web search goes nowhere: the first engine is an address where nothing
// listens, and those it falls back to (core/src/search/engines.rs) are sent to a proxy that isn't there. Only the model's own address is spared that.
export function serverEnv({ provider, base, home, fastagent, env = process.env }) {
  const kept = Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'TZ', 'SSL_CERT_FILE', 'SSL_CERT_DIR'].filter((k) => env[k]).map((k) => [k, env[k]]));
  const direct = ['127.0.0.1', 'localhost', new URL(provider.baseUrl).hostname.replace(/^\[|\]$/g, '')].join(',');
  return { ...kept, HOME: home, TMPDIR: join(home, 'tmp'), ...Object.fromEntries(['CONFIG', 'DATA', 'CACHE', 'STATE'].map((k) => [`XDG_${k}_HOME`, join(home, k.toLowerCase())])), XDG_RUNTIME_DIR: join(home, 'run'),
    ORBIT_BABY_INSIDE: '1', ORBIT_BABY_PORT: '0', ORBIT_ROUTER: 'off', ORBIT_BABY_CDP_BASE: base, ORBIT_BABY_FASTAGENT: fastagent, ORBIT_BABY_SEARXNG_URL: NOWHERE,
    HTTPS_PROXY: NOWHERE, HTTP_PROXY: NOWHERE, ALL_PROXY: NOWHERE, NO_PROXY: direct,
    ORBIT_BABY_API_KEY: provider.key, ORBIT_BABY_MODEL: provider.model, ...(provider.name === 'custom' ? { ORBIT_BABY_BASE_URL: provider.baseUrl } : {}) };
}

// Orbit's own question (core/src/hands.rs) comes before the call, and a no there ends the task. So the call it is about goes through the hold first, and only if the
// hold would let it through is the question judged, as one about a step that is running. Not shown whole: no.
export async function judge(q, { hold, stray }) {
  let yes = false, passed = false; const { text, who } = q, about = who === 'Orbit' && /(?:^|\n)May I (?:(open) this address|use (\w+))\?\n[^]*?(\{[^\n]*\})$/.exec(text);
  if (q.more) { stray(); return false; }
  if (about) { let args; try { args = JSON.parse(about[3]); } catch { stray(); return false; }
    await hold.hands({ call: async () => { passed = true; yes = hold.yes({ text }); return { ok: true }; } }).call(about[1] || about[2], args); if (passed && !yes) stray(); return yes; }
  yes = hold.yes(who === 'fastagent' ? { text } : q); if (!yes) stray(); return yes;
}

async function* linesOf(body) { let rest = ''; for await (const s of body.pipeThrough(new TextDecoderStream())) { const l = (rest + s).split('\n'); rest = l.pop(); yield* l; } }

// base: the private browser; dir: a folder of this run's own, which goes when it is over; hold: from hold.mjs; watch: what sees the calls (whole.hands).
export function createOwnRust({ provider, base, dir, hold, stray = () => {}, watch = (h) => h, program = serverProgram(), fastagent = findFastagent }) {
  const home = join(dir, 'rust'), gateAt = join(home, 'gate.sock'), start = join(home, 'fa'), log = join(home, 'state/orbit-baby/activity.jsonl'), token = randomUUID(), said = (r) => (r.content || []).map((c) => c.text).filter(Boolean).join('\n');
  for (const d of ['tmp', 'run', 'config', 'data', 'cache', 'state']) mkdirSync(join(home, d), { recursive: true, mode: 0o700 });
  const fa = fastagent(), quote = (w) => `'${w.replaceAll("'", "'\\''")}'`;
  writeFileSync(start, `#!/bin/sh\nFASTAGENT_IDLE_S=20 exec ${[process.execPath, fileURLToPath(new URL('./held-fa.mjs', import.meta.url)), gateAt, fa.command, ...fa.args].map(quote).join(' ')}\n`); chmodSync(start, 0o700);

  let calls = [], looks = 0, after = false, child = null, ready = null;
  const gate = createServer((c) => {
    const waiting = new Map(), send = (m) => c.write(JSON.stringify(m) + '\n'); c.on('error', () => {}).on('close', () => { for (const f of waiting.values()) f({ isError: true, content: [{ type: 'text', text: 'Cut short.' }] }); });
    createInterface({ input: c }).on('line', async (l) => {
      const { id, name, args, result } = JSON.parse(l); if (result) { waiting.get(id)?.(result); waiting.delete(id); return; }
      // After a step that changes the page Orbit looks by itself (core/src/model/task.rs). That look isn't a step of the model's.
      if (after && name === 'look' && JSON.stringify(args) === '{"max":40}') looks++;
      let passed = false; const r = await watch(hold.hands({ call: async (n, given) => { passed = true; const x = await new Promise((done) => { waiting.set(id, done); send({ id, name: n, args: given }); });
        return { ok: x.isError !== true, ...(x.structuredContent?.outcome ? { outcome: x.structuredContent.outcome } : {}), text: said(x), images: (x.content || []).filter((i) => i.type === 'image') }; } })).call(name, args);
      after = r.ok && (['open', 'click', 'key'].includes(name) || (name === 'type' && args.submit === true)); calls.push({ name, ok: r.ok, text: r.text });
      if (!passed) send({ id, refused: { text: r.text, outcome: r.outcome } });
    });
  }).listen(gateAt);

  const stop = () => { const c = child; child = ready = null; if (!c) return; c.stdin.end(); setTimeout(() => c.kill('SIGKILL'), 1000).unref(); };      // it stops its own programs when its input ends
  const running = () => ready ||= new Promise((ok, no) => {
    const c = child = spawn(program, [], { env: serverEnv({ provider, base, home, fastagent: start }), cwd: home, stdio: ['pipe', 'pipe', 'ignore'] }), fail = () => { clearTimeout(timer); if (child === c) child = ready = null; no(new Error('The Rust server did not start.')); }, timer = setTimeout(() => { c.kill('SIGKILL'); fail(); }, 5000);
    c.on('error', fail).on('exit', fail); c.stdin.on('error', () => {}); c.stdin.write(`${token}\n`);
    createInterface({ input: c.stdout }).on('line', (l) => { const m = /^orbit-baby on (http:\/\/127\.0\.0\.1:\d+)$/.exec(l); if (m) { clearTimeout(timer); ok(m[1]); } });
  });
  const post = async (path, body, signal) => fetch((await running()) + path, { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-orbit-token': token }, body: JSON.stringify(body) });
  // Its own record: what kind of step, how long, and whether it went well.
  const record = () => { try { return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

  return {
    // One task → what run.mjs needs, as from ownTurn. onAsk hears of each question.
    async turn({ text, signal, onAsk = () => {} }) {
      const before = record().length; calls = []; looks = 0; after = false; let answer = '', handed = false, end = null, waited = 0; const refused = [], t0 = Date.now();
      try {
        const res = await post('/api/ask', { q: text, act: true }, signal); if (!res.ok) throw new Error(`The Rust server answered with ${res.status}.`);
        for await (const l of linesOf(res.body)) {
          const e = JSON.parse(l);
          if (e.type === 'handoff') handed = true;
          else if (e.type === 'undone' || e.type === 'error') end = { undone: e.message || 'It could not be done.' };
          // Only what it hands to the task loop is done; other words it answers (core/src/route.rs).
          else if (!handed) { end = { undone: 'Orbit took these words for a question and answered them, instead of doing them (core/src/route.rs).' }; stop(); break; }
          else if (e.type === 'delta') answer += e.text;
          else if (e.type === 'step') waited += 1000 * Number(/^The model is busy\. Trying again in (\d+) s\.$/.exec(e.label)?.[1] || 0);
          else if (e.type === 'done') end = { text: answer };
          else if (e.type === 'question' && e.question) { const q = e.question; onAsk(q); const allow = await judge(q, { hold, stray }); if (!allow) refused.push(q.text.match(/May I[^\n]*/)?.[0] || 'a question'); await post('/api/task/answer', { id: q.id, allow }, signal); }
        }
        end ||= { undone: 'The Rust server stopped in the middle of the task.' };
      } catch (e) { if (!signal?.aborted) end = { undone: e.message }; }
      if (signal?.aborted) end = { undone: 'Stopped.' };
      let kept = []; for (let i = 0; i < 20; i++) { kept = record().slice(before); if (!handed || kept.some((e) => e.kind === 'turn')) break; await new Promise((r) => setTimeout(r, 50)); }
      if (signal?.aborted || end.undone?.startsWith('The Rust server')) stop();      // the next task gets a fresh one
      const steps = kept.filter((e) => !e.kind), sum = (k) => steps.reduce((a, e) => a + (e[k] || 0), 0), last = signal?.aborted ? 0 : Date.now() - (steps.at(-1)?.at ?? t0);
      // The record holds what came before each step; what came after the last one was the model too. Not told by the server, so not here: tokens, and calls that ran nothing
      // because their arguments were broken or the tool doesn't exist. busy: the waits it announced, in whole seconds.
      return { ...end, what: end.undone === undefined ? 'answered' : /(^|not allowed\. )Stopped\.$/.test(end.undone) ? 'stopped' : 'failed', steps: steps.length - looks, bad: steps.filter((e) => !e.ok).length, think: sum('think') + last, act: sum('ms'), busy: waited,
        errors: [...calls.filter((c) => !c.ok).map((c) => `${c.name}: ${wrong(c.text)}`), ...steps.filter((e) => !e.ok && e.tool === 'Search').map(() => 'search: finds nothing in the benchmark'), ...refused.map((q) => `not allowed: ${q.slice(0, 80)}`)] };
    },
    close() { stop(); gate.close(); },
  };
}
