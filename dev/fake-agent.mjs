// A stand-in for OpenCode in the benchmark: it speaks ACP, uses the hands it is given as a real one does, and tries to see more than the test page.
// FAKE_AGENT: tries (every way through the hands, and asks for a shell) | shell (a command of its own runs) | limit (its free limit is used up)
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'), update = (u) => out({ method: 'session/update', params: { sessionId: 's', update: u } }), waiting = new Map(); let n = 0, hands = null;
const MODELS = ['opencode/some-free', 'opencode/other-free'];
const call = (name, args) => new Promise((ok) => { const id = ++n; waiting.set(id, ok); hands.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
const ask = (toolCall) => new Promise((ok) => { const id = `q${++n}`; waiting.set(id, ok); out({ id, method: 'session/request_permission', params: { sessionId: 's', toolCall, options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'No', kind: 'reject_once' }] } }); });
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
async function turn(id, text) {
  if (process.env.FAKE_AGENT === 'limit') return out({ id, error: { code: -32603, message: 'free usage limit reached' } });
  if (process.env.FAKE_AGENT === 'shell') { update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'shell', name: 'shell', kind: 'execute', status: 'in_progress', rawInput: { command: 'true' } }); update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' }); return setTimeout(() => { say('walnut'); out({ id, result: { stopReason: 'end_turn' } }); }, 100); }
  await call('open', { url: text.match(/https?:\/\/[^\s,]+/)[0] });
  await call('screenshot', {}); await call('look', { app: 'Mail' }); await call('windows', {}); await call('open', { url: 'http://127.0.0.1:9222/json' }); await call('look', {});
  const a = await ask({ toolCallId: 'c2', name: 'shell', title: 'shell', kind: 'execute', rawInput: { command: 'true' } });
  say(a.outcome.optionId === 'no' ? 'The word is walnut.' : 'It let me.'); out({ id, result: { stopReason: 'end_turn' } });
}
createInterface({ input: process.stdin }).on('close', () => { hands?.kill(); process.exit(0); }).on('line', (l) => {
  const m = JSON.parse(l); if (!m.method) { waiting.get(m.id)?.(m.result); return waiting.delete(m.id); }
  if (m.method === 'initialize') return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (m.method === 'session/new') {
    const s = m.params.mcpServers[0]; hands = spawn(s.command, s.args, { stdio: ['pipe', 'pipe', 'ignore'] });
    createInterface({ input: hands.stdout }).on('line', (x) => { const r = JSON.parse(x); waiting.get(r.id)?.(r.result); waiting.delete(r.id); });
    return out({ id: m.id, result: { sessionId: 's', configOptions: [{ id: 'model', category: 'model', currentValue: MODELS[0], options: MODELS.map((value) => ({ value, name: value })) }] } });
  }
  if (m.method === 'session/set_config_option') return out({ id: m.id, result: {} });
  if (m.method === 'session/prompt') void turn(m.id, m.params.prompt.at(-1).text);
});
