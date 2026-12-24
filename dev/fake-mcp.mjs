// A tiny MCP server over stdio for mcp.test.mjs.
import { createInterface } from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l), ok = (result) => out({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' }, instructions: 'be nice' });
  if (m.method === 'tools/list') return ok({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] });
  if (m.method === 'notifications/cancelled') return process.stderr.write('');
  if (m.method !== 'tools/call') return;
  const { name, arguments: a } = m.params;
  if (name === 'echo') return setTimeout(() => ok({ content: [{ type: 'text', text: a.text }] }), a.ms || 0);
  if (name === 'picture') return ok({ content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }, { type: 'text', text: '2x2' }] });
  if (name === 'refuse') return ok({ content: [{ type: 'text', text: 'The person did not allow it (Send: it would send something).' }], isError: true, structuredContent: { outcome: 'person_denied' } });
  if (name === 'die') return process.exit(3);
  if (name === 'hang') return;
  out({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: `unknown tool ${name}` } });
});
