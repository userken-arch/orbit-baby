// Does fastagent connect to a session? It is started with a browser address where nothing listens, and no tool is called.
import { mkdtempSync } from 'node:fs'; import { createClaude } from '/home/ken/Projects/orbit-baby/harness/claude.mjs'; import { findFastagent } from '/home/ken/Projects/orbit-baby/fastagent.mjs';
import * as sdk from '/home/ken/Projects/orbit-baby/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs';
const S = '/tmp/claude-1000/s/952773463223/scratchpad/live', cwd = mkdtempSync(`${S}/h-`), run = mkdtempSync(`${S}/run-`);
setTimeout(() => { console.log('TIMEOUT'); process.exit(1); }, 50_000); const f = findFastagent(); console.log('fa from', f.from);
const load = async () => ({ query: (o) => { const q = sdk.query(o); return { initializationResult: () => q.initializationResult(), interrupt: () => q.interrupt(), close: () => q.close(),
  async *[Symbol.asyncIterator]() { for await (const m of q) { if (m.subtype === 'init') console.log('servers', JSON.stringify(m.mcp_servers), 'mode', m.permissionMode, 'fastagent tools', m.tools.filter((t) => t.startsWith('mcp__fastagent__')).length); yield m; } } }; } });
let h; h = createClaude({ cwd, model: 'haiku', load, hands: { command: f.command, args: f.args, env: { FASTAGENT_RUN: run, FASTAGENT_CHAT: '0', FASTAGENT_FACE: '0', CDP_BASE: 'http://127.0.0.1:9' } }, onChange: (u) => u && h.say('Use no tools. Reply only: ok'),
  onMessage: (m) => { console.log(m.type, m.text ?? ''); if (m.type === 'reply') { h.close(); setTimeout(() => process.exit(0), 1000); } } });
