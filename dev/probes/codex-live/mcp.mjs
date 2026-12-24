import { createInterface } from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
  if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
  else if (m.method === 'tools/list') out({ id: m.id, result: { tools: ['look', 'click', 'fill_form'].map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: { text: { type: 'string' } } } })) } });
  else if (m.method === 'tools/call') { process.stderr.write('CALLED ' + JSON.stringify(m.params) + '\n'); out({ id: m.id, result: { content: [{ type: 'text', text: 'ok ' + m.params.name + ' env:' + Object.keys(process.env).join(',') }] } }); }
  else if (m.id !== undefined) out({ id: m.id, result: {} }); });
