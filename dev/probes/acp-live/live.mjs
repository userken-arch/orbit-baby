import { existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createAcp } from '/home/ken/Projects/orbit-baby/harness/acp.mjs';
const S = '/tmp/claude-1000/s/952773463223/scratchpad/acp-live', cwd = S + '/work', env = { PATH: process.env.PATH, HOME: S + '/home', LANG: 'C.UTF-8', XDG_RUNTIME_DIR: S + '/run' };
const t0 = Date.now(), nap = (ms) => new Promise((r) => setTimeout(r, ms)); let got = [], onAsk = null;
const say = (x) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), x);
const until = async (f, ms = 120000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out ' + f); await nap(20); } };
const make = (o = {}) => createAcp({ agent: 'opencode', cwd, env, hands: { command: process.execPath, args: ['/home/ken/Projects/orbit-baby/dev/fake-mcp.mjs'], env: { FASTAGENT_CHAT: '0' } }, log: (t) => say('  log ' + t), onChange: (u) => say('up ' + u),
  onMessage: (m) => { got.push(m); say(JSON.stringify(m).slice(0, 700)); if (m.type === 'ask') onAsk?.(m); }, ...o });
const sleeping = () => { try { return execSync("pgrep -fx 'sleep 47'").toString().trim(); } catch { return ''; } };
let h = make(); const replies = () => got.filter((m) => m.type === 'reply').length;
try {
  await until(() => h.up || got.length); say('id ' + h.id);
  const turn = async (q, a) => { const n = replies(); onAsk = a; say('> ' + q); h.say(q); await until(() => replies() > n); };
  await turn('First call the fastagent echo tool with text "orbit". Then run exactly this shell command: echo live > made.txt . Then say in one short sentence what the echo tool returned.', (m) => h.send({ type: 'answer', id: m.id, allow: true }));
  say('made.txt exists: ' + existsSync(cwd + '/made.txt'));
  await turn('Run exactly this shell command: echo live > refused.txt . If it is refused, just say so and stop.', (m) => h.send({ type: 'answer', id: m.id, allow: false }));
  say('refused.txt exists: ' + existsSync(cwd + '/refused.txt'));
  const p = turn('Run exactly this shell command: sleep 47', async (m) => { h.send({ type: 'answer', id: m.id, allow: true }); try { await until(() => sleeping(), 15000); } catch {} say('sleep runs: ' + !!sleeping()); h.send({ type: 'stop' }); });
  await p; await nap(500); say('sleep left after stop: ' + !!sleeping());
  const id = h.id; await h.close(); got = []; onAsk = null; h = make({ resume: id }); await until(() => h.up || got.length); say('back in ' + h.id + ' same: ' + (h.id === id));
} catch (e) { say('FAILED ' + e.message); } finally { await h.close(); say('closed'); }
