// Run one goal through the standalone loop from a terminal and print the timing of every step.
//   CDP_BASE=http://127.0.0.1:9223 node dev/task.mjs "open example.com and tell me its heading"
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runAgent } from '../agent.mjs';
import { createMcp } from '../mcp.mjs';
import { makeBrain, pickProvider } from '../brain.mjs';

const goal = process.argv.slice(2).join(' ');
const p = pickProvider();
if (!goal || !p) { console.error(p ? 'say what to do' : 'no API key'); process.exit(2); }
let waited = 0;
const brain = makeBrain({ ...p, onWait: (s) => { waited += s; if (s) console.log(`   (rate limit: waiting ${s} s)`); } });
const hands = createMcp({ command: 'node', args: [join(process.env.ORBIT_BABY_FASTAGENT || join(homedir(), 'Projects/fastagent'), 'mcp-server.mjs')],
  env: { CDP_BASE: process.env.CDP_BASE || 'http://127.0.0.1:9222' } });
const ctrl = new AbortController(); process.on('SIGINT', () => ctrl.abort());
const t0 = Date.now();
const out = await runAgent({ goal, hands, brain, signal: ctrl.signal,
  onStep: (s) => { if (!s.running) console.log(`${s.ok ? '✓' : '✗'} ${s.i}. ${s.label}${s.result ? `\n     ${s.result.split('\n').slice(0, 3).join('\n     ')}` : ''}`); } })
  .catch((e) => ({ status: 'failed', error: e.message, timing: [], usage: {} }));
hands.close();
const n = out.timing.length || 1, sum = (k) => out.timing.reduce((a, x) => a + x[k], 0) / 1000;
console.log(`\n${out.status}: ${out.summary || out.error}`);
for (const t of out.timing) console.log(`  step ${t.step} ${t.tool.padEnd(10)} model ${(t.think / 1000).toFixed(2)} s   hands ${(t.act / 1000).toFixed(2)} s`);
console.log(`${brain.name} ${brain.model}: ${n} steps in ${((Date.now() - t0) / 1000).toFixed(1)} s; per step: model ${(sum('think') / n).toFixed(2)} s (${waited.toFixed(1)} s of it rate-limit waits in all), hands ${(sum('act') / n).toFixed(2)} s; tokens in ${out.usage.input} (cached ${out.usage.cached}) out ${out.usage.output}`);
