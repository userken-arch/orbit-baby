const { fakeChat } = await import(process.env.ORBIT_FAKE_CHAT); import { writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
const D = process.env.ORBIT_TEST_DIR, c = fakeChat(`${process.env.XDG_RUNTIME_DIR}/fastagent-chat.sock`, () => writeFileSync(`${D}/heard.json`, JSON.stringify(c.heard)));
await c.ready; setInterval(() => { const f = `${D}/chat-send.json`; if (existsSync(f)) { const m = readFileSync(f, 'utf8'); unlinkSync(f); c.send(JSON.parse(m)); } }, 20);
