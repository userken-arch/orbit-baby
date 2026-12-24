import { spawn } from 'node:child_process';
const S = process.argv[2], env = { PATH: process.env.PATH, HOME: `${S}/home`, LANG: 'C.UTF-8', XDG_RUNTIME_DIR: `${S}/run` };
const p = spawn('opencode', ['acp'], { cwd: `${S}/work`, env, stdio: ['pipe', 'pipe', 'inherit'] });
let rest = ''; const cut = (o) => JSON.stringify(o).slice(0, 1500);
p.stdout.setEncoding('utf8').on('data', (d) => { const l = d.split('\n'); l[0] = rest + l[0]; rest = l.pop(); for (const x of l) { const m = JSON.parse(x);
  if (m.id === 2) { const o = m.result?.configOptions || []; for (const c of o) console.log('option', c.id, 'current', c.currentValue, 'values', (c.options || []).length); console.log('new', cut({ ...m, result: { ...m.result, configOptions: undefined } })); const f = (o.find((c) => c.id === 'model')?.options || []); console.log(cut(f)); p.stdin.end(); }
  else console.log(cut(m)); if (m.id === 1) p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: `${S}/work`, mcpServers: [] } }) + '\n'); } });
p.on('exit', (c) => console.log('exit', c));
p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'orbit-baby', version: '1' } } }) + '\n');
setTimeout(() => p.kill(), 60000).unref();
