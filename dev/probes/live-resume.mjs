import { mkdtempSync } from 'node:fs'; import { createClaude } from '/home/ken/Projects/orbit-baby/harness/claude.mjs';
const cwd = mkdtempSync('/tmp/claude-1000/s/952773463223/scratchpad/live/r-');
setTimeout(() => { console.log('TIMEOUT'); process.exit(1); }, 50_000);
async function one(text, resume) { let up, rep; const u = new Promise((r) => { up = r; }), p = new Promise((r) => { rep = r; });
  const h = createClaude({ cwd, model: 'haiku', resume, onChange: up, onMessage: (m) => { if (m.type === 'reply') rep(m.text); } }); if (await u) h.say(text); const t = await p; const id = h.id; h.close(); return { t, id }; }
const a = await one('Remember the word: walnut. Reply only: ok'); console.log('first', a.t);
const b = await one('Which word did I ask you to remember? Reply with the word only.', a.id); console.log('resumed', b.t, 'same id', a.id === b.id); process.exit(0);
