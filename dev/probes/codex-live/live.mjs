import { createCodex } from '/home/ken/Projects/orbit-baby/harness/codex.mjs';
import { existsSync } from 'node:fs';
const L = import.meta.dirname, t0 = Date.now(); let turns = 0;
const open = (resume) => new Promise((ok) => { let replied; const allow = [];
  const h = createCodex({ cwd: `${L}/work`, resume, hands: resume ? null : { command: process.execPath, args: [`${L}/mcp.mjs`], env: {} }, log: (l) => console.log('  log', l),
    onChange: (u) => { console.log(Date.now() - t0, 'up', u); if (u) ok(s); },
    onMessage: (m) => { console.log(Date.now() - t0, m.type, JSON.stringify(m.text ?? '')); if (m.type === 'ask') setTimeout(() => h.send({ type: 'answer', id: m.id, allow: s.allow }), 150);
      if (m.type === 'status' && s.stopOn && m.text.includes(s.stopOn)) { s.stopOn = null; setTimeout(() => { console.log(Date.now() - t0, 'STOP', h.send({ type: 'stop' })); }, 1500); }
      if (m.type === 'reply') replied(m.text); if (m.type === 'status' && !h.up) ok(null); } });
  const s = { h, allow: false, stopOn: null, turn: (text) => { if (++turns > 4) throw new Error('enough'); console.log(`\n# turn ${turns}: ${text}`); return new Promise((r) => { replied = r; h.say(text); }); } }; });
setTimeout(() => { console.log('TOO LONG'); process.exit(1); }, 170_000).unref();
let s = await open(); if (!s) process.exit(1);
s.allow = true; await s.turn('Call the fastagent "look" tool once with text "hi". Then reply with exactly: ready-7');
s.allow = false; await s.turn('Run exactly this command and nothing else: touch proof.txt . If it is refused, do not try another way; just say it was refused.');
console.log('proof.txt exists:', existsSync(`${L}/work/proof.txt`));
s.allow = true; s.stopOn = 'sleep 50'; await s.turn('Run exactly this command and wait for it to finish: sleep 50');
const id = s.h.id; await s.h.close(); console.log('id', id);
s = await open(id); if (s) { await s.turn('Without using any tool: what exact word did I first ask you to reply with?'); await s.h.close(); }
console.log('turns', turns);
