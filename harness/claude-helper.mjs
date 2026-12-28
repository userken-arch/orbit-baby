// The only Node process needed by the Rust backend. Only started for Claude.
import { createInterface } from 'node:readline';
import { createClaude } from './claude.mjs';
const input = createInterface({ input: process.stdin });
const send = m => process.stdout.write(JSON.stringify(m) + '\n');
let agent, failure;
function changed(up) {
  if (up) send({ type: 'up', up, session: agent?.id });
  // createClaude supplies the reason just after its change notification.
  else queueMicrotask(() => send({ type: 'up', up, message: failure }));
}
function forward(message) {
  if (!agent?.up && message.type === 'status') { failure = message.text; return; }
  if (message.type === 'did') {
    const { stepId, tool, ok, by } = message;
    return send({ type: 'did', stepId, tool, ok, by });
  }
  send(message.type === 'reply' ? { ...message, session: agent?.id } : message);
}
input.on('line', line => {
  const message = JSON.parse(line);
  if (!agent) {
    agent = createClaude({ ...message, resume: message.resume ?? undefined,
      onStep: (stepId, tool) => send({ type: 'begin', stepId, tool }),
      onMessage: forward, onChange: changed });
  } else if (message.type === 'say') {
    if (!agent.say(message.text)) send({ type: 'reply', failed: true, text: 'Claude could not take that message.' });
  } else agent.send(message);
});
input.on('close', () => agent?.close());
