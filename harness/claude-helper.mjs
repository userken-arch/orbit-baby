// The only Node process needed by the Rust backend. Only started for Claude.
import { createInterface } from 'node:readline';
import { createClaude } from './claude.mjs';
const input = createInterface({ input: process.stdin });
const send = m => process.stdout.write(JSON.stringify(m) + '\n');
let agent;
input.on('line', line => {
  const message = JSON.parse(line);
  if (!agent) {
    agent = createClaude({ ...message, resume: message.resume ?? undefined,
      onMessage: send, onChange: up => send({ type: 'up', up, session: agent?.id }) });
  } else if (message.type === 'say') {
    if (!agent.say(message.text)) send({ type: 'reply', failed: true, text: 'Claude could not take that message.' });
  } else agent.send(message);
});
input.on('close', () => agent?.close());
