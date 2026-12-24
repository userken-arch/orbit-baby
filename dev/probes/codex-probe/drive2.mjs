import { createCodex } from '/home/ken/Projects/orbit-baby/harness/codex.mjs';
const t0 = Date.now(), D = process.cwd();
const plan = JSON.parse(process.argv[2] || '{}');
const real = createCodex({ cwd: D + '/work', resume: plan.resume, hands: plan.hands ? { command: process.execPath, args: [D + '/mcp.mjs'], env: { CDP_BASE: 'x' }, asks: plan.asks } : null, env: { ...process.env, CODEX_HOME: plan.home || D + '/home', ORBIT_TOKEN: 'secret' }, command: plan.tap ? D + "/proxy.sh" : 'codex',
  onChange: (u) => { console.log(Date.now() - t0, 'UP', u, u ? real.id : ''); if (u) for (const s of plan.say || []) console.log('say', real.say(s)); },
  log: (x) => console.log('  log', x),
  onMessage: (m) => { console.log(Date.now() - t0, m.type, (m.id || '').slice(0, 12), m.text || '');
    if (m.type === 'ask' && plan.answer) setTimeout(() => real.send({ type: 'answer', id: m.id, allow: plan.answer.shift() ?? false }), 200);
    if (m.type === 'status' && plan.stopOn && m.text.includes(plan.stopOn)) { plan.stopOn = null; setTimeout(() => real.send({ type: 'stop' }), 300); }
    if (m.type === 'status' && plan.sayOn && m.text.includes(plan.sayOn[0])) { const w = plan.sayOn[1]; plan.sayOn = null; console.log('steer', real.say(w)); }
    if (m.type === 'reply') { if (plan.then?.length) real.say(plan.then.shift()); else { console.log('id', real.id); real.close().then(() => console.log('closed')); } } } });
setTimeout(() => { console.log('TIMEOUT'); real.close(); }, plan.ms || 25000).unref();
