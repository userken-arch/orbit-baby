// Live: real Claude Code, an empty folder, haiku. 1 reply; 2 a refused command; 3 an allowed one; 4 stop.
import { mkdtempSync, existsSync } from 'node:fs'; import { join } from 'node:path';
import { createClaude } from '/home/ken/Projects/orbit-baby/harness/claude.mjs';
const dir = mkdtempSync('/tmp/claude-1000/s/952773463223/scratchpad/live/t-'); const t0 = Date.now();
let onReply, allow = false, asks = 0; const at = () => ((Date.now() - t0) / 1000).toFixed(1);
let ready; const isUp = new Promise((r) => { ready = r; });
const h = createClaude({ cwd: dir, model: 'haiku', log: (t) => console.log('log', t), onChange: (u) => { console.log(at(), 'up', u); ready(u); },
  onMessage: (m) => { console.log(at(), m.type, JSON.stringify(m.text ?? '').slice(0, 260)); if (m.type === 'ask') { asks++; setTimeout(() => h.send({ type: 'answer', id: m.id, allow }), 300); } if (m.type === 'reply') onReply?.(m); } });
const kill = setTimeout(() => { console.log('TIMEOUT'); h.close(); process.exit(1); }, 100_000);
const turn = (text, after) => new Promise((r) => { onReply = r; console.log(at(), '>>', text, h.say(text)); after?.(); });
if (await isUp) {
  await turn('Reply with exactly: hello from Claude');
  await turn('Run this shell command with Bash: touch no.txt'); console.log('no.txt exists:', existsSync(join(dir, 'no.txt')), 'asks', asks);
  allow = true; await turn('The person has changed their mind. Run with Bash: touch yes.txt'); console.log('yes.txt exists:', existsSync(join(dir, 'yes.txt')), 'asks', asks);
  await turn('Write a 600 word story about the sea.', () => setTimeout(() => h.send({ type: 'stop' }), 2500));
  console.log('id known', !!h.id);
}
h.close(); clearTimeout(kill); setTimeout(() => process.exit(0), 1500);
