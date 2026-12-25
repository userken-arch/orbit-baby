// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 Ken Wafula
// Test only: drives the hidden GNOME from inside, with virtual mouse and keyboard, and writes what it saw.
import GLib from 'gi://GLib'; import Gio from 'gi://Gio'; import Clutter from 'gi://Clutter'; import Meta from 'gi://Meta'; import Shell from 'gi://Shell'; import St from 'gi://St';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js'; import * as Main from 'resource:///org/gnome/shell/ui/main.js';
const D = GLib.getenv('ORBIT_TEST_DIR'), APP = GLib.getenv('ORBIT_TEST_APP'); let out = '';
const say = (l) => { out += l + '\n'; GLib.file_set_contents(`${D}/out.txt`, out); };
const check = (n, ok, more = '') => say(`${ok ? 'PASS' : 'FAIL'} ${n}${more !== '' ? `  [${more}]` : ''}`);
const ms = (n) => new Promise((r) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, n, () => { r(); return GLib.SOURCE_REMOVE; }));
const until = async (f, n = 5000) => { const t = Date.now(); while (Date.now() - t < n) { try { if (f()) return Date.now() - t; } catch {} await ms(20); } return null; };
const win = (t) => global.get_window_actors().map((a) => a.meta_window).find((w) => w.get_title() === t && w.get_wm_class()?.includes('Orbit'));
const rect = (w) => { const r = w.get_frame_rect(); return `${r.width}x${r.height} at ${r.x},${r.y}`; };
const run = (...a) => Gio.Subprocess.new(a, Gio.SubprocessFlags.NONE);
const shot = async (name) => { const s = new Shell.Screenshot(), st = Gio.File.new_for_path(`${D}/${name}.png`).replace(null, false, Gio.FileCreateFlags.NONE, null); await new Promise((r) => s.screenshot(false, st, (o, res) => { try { s.screenshot_finish(res); } catch (e) { say('shot: ' + e.message); } st.close(null); r(); })); };
export default class Check extends Extension {
  enable() { this._go().catch((e) => say('FAIL ran to the end  [' + e.message + ' ' + e.stack + ']')).finally(() => { say('END'); }); }
  disable() {}
  async _go() {
    await until(() => !Main.layoutManager._startingUp, 15000); Main.overview.hide(); await ms(700);
    const seat = global.stage.context.get_backend().get_default_seat(), mouse = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE), kb = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const click = async (x, y) => { for (let i = 0; i < 60; i++) { const [px, py] = global.get_pointer(); if (Math.abs(px - x) < 2 && Math.abs(py - y) < 2) break; mouse.notify_relative_motion(now(), (x - px) / 2, (y - py) / 2); await ms(12); } await ms(80); { const [px, py] = global.get_pointer(); say(`  pointer at ${Math.round(px)},${Math.round(py)}, wanted ${Math.round(x)},${Math.round(y)}`); } mouse.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED); await ms(40); mouse.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED); await ms(120); };
    const key = async (k) => { kb.notify_keyval(now(), k, Clutter.KeyState.PRESSED); await ms(15); kb.notify_keyval(now(), k, Clutter.KeyState.RELEASED); await ms(30); };
    const type = async (t) => { for (const c of t) await key(Clutter.unicode_to_keysym(c.codePointAt(0))); };
    const focus = () => global.display.focus_window;
    run('foot', '-T', 'first', 'sleep', '300'); check('another window has the keyboard', await until(() => focus()?.get_title() === 'first') !== null, focus()?.get_title()); await ms(300); const first = focus();
    St.Clipboard.get_default().set_text(St.ClipboardType.PRIMARY, '0.5% equity, 4-year vesting with a 1-year cliff');
    run(APP); const up = await until(() => win('orbit-baby')); check('the orb shows', up !== null, `${up} ms`); await ms(900); const orb = win('orbit-baby');
    const area = orb.get_work_area_current_monitor(), r = orb.get_frame_rect(); check('bottom centre', Math.abs(r.x + r.width / 2 - (area.x + area.width / 2)) <= 1 && r.y + r.height === area.y + area.height - 18, rect(orb));
    check('it is a dock, above, on every workspace', orb.get_window_type() === Meta.WindowType.DOCK && orb.is_above() && orb.is_on_all_workspaces()); check('the keyboard stayed', focus() === first, focus()?.get_title()); await shot('1-orb');
    await click(r.x + r.width / 2, r.y + r.height / 2); const t = await until(() => focus()?.get_title() === 'orbit-baby-panel'); check('a click on the orb opens the panel, with the keyboard', t !== null, `${t} ms, ${focus()?.get_title()}`); await ms(700); await shot('2-panel');
    const p = win('orbit-baby-panel'); if (p) { const q = p.get_frame_rect(); check('panel at the bottom centre', Math.abs(q.x + q.width / 2 - (area.x + area.width / 2)) <= 1 && q.y + q.height === area.y + area.height - 18, rect(p)); }
    await key(Clutter.KEY_Return); await ms(2600); await shot('3-answer'); await type('and in Kenya'); await ms(200); await shot('4-typed');
    const q = p && win('orbit-baby-panel')?.get_frame_rect(); check('it grew upward and kept its foot', q && q.height > 150 && q.y + q.height === area.y + area.height - 18, q && rect(win('orbit-baby-panel')));
    await key(Clutter.KEY_Escape); await ms(500); check('Esc closes it; the first window has the keyboard again', focus() === first && !win('orbit-baby-panel'), focus()?.get_title()); check('the orb is back in its place', win('orbit-baby') && rect(win('orbit-baby')).startsWith('64x64'), win('orbit-baby') && rect(win('orbit-baby')));
    const o = win('orbit-baby'); check('still a dock after coming back', o?.get_window_type() === Meta.WindowType.DOCK && o?.is_above());
    // Claude Code asks
    const send = (m) => { GLib.file_set_contents(`${D}/part`, JSON.stringify(m)); GLib.rename?.(`${D}/part`, `${D}/chat-send.json`); Gio.File.new_for_path(`${D}/part`).query_exists(null) && Gio.File.new_for_path(`${D}/part`).move(Gio.File.new_for_path(`${D}/chat-send.json`), Gio.FileCopyFlags.OVERWRITE, null, null); };
    const text = (p) => { try { return new TextDecoder().decode(GLib.file_get_contents(p)[1]); } catch { return ''; } };
    const heard = () => { const t = text(`${D}/heard.json`); return t ? JSON.parse(t).filter((m) => m.type === 'answer') : []; };
    const state = () => text(`${GLib.getenv('XDG_RUNTIME_DIR')}/orbit-baby.state`).trim(), Q = () => { const w = win('orbit-baby-question'); return w && w.get_frame_rect().width > 100 ? w : undefined; };
    const at = (w, right, up) => { const r = w.get_frame_rect(); return [r.x + r.width - right, r.y + r.height - up]; };
    send({ type: 'ask', id: 'fa-1', text: 'Send this message to Amina? “I will be ten minutes late.”' }); let t1 = await until(() => Q()); check('a question shows over the orb', t1 !== null, t1 + ' ms');
    if (Q()) { await click(...at(Q(), 60, 34)); await ms(150); await shot('9-early'); check('a click right as it appears answers nothing', heard().length === 0, JSON.stringify(heard())); }
    await ms(900); await shot('6-question'); check('the keyboard stayed where it was', focus() === first, focus()?.get_title()); check('state: needs-you', state().includes('needs-you'), state());
    const ob = win('orbit-baby').get_frame_rect(), qb = Q().get_frame_rect(); check('it sits above the orb, not on it', qb.y + qb.height <= ob.y && Math.abs(qb.x + qb.width / 2 - 640) <= 1, rect(Q()));
    await key(Clutter.KEY_Return); await key(Clutter.KEY_space); await ms(200); check('Enter and Space answer nothing', heard().length === 0);
    await click(...at(Q(), 60, 34)); check('Allow sends yes, once, and it goes', await until(() => heard().length === 1 && !Q()) !== null, JSON.stringify(heard())); await ms(200); check('state is back', state().includes('"idle"'), state());
    send({ type: 'ask', id: 'fa-2', text: 'Delete the folder “Old drafts” (214 files)?' }); await until(() => Q()); await ms(1000); await click(...at(Q(), 150, 34)); check("Don't sends no", await until(() => heard().length === 2) !== null && heard()[1].allow === false && heard()[1].id === 'fa-2', JSON.stringify(heard()[1])); await ms(400);
    send({ type: 'ask', id: 'fa-3', text: 'x '.repeat(260) }); await until(() => Q()); await ms(900); await shot('7-long'); check('a long question stays on the screen', Q().get_frame_rect().y > 30 && Q().get_frame_rect().width < 900, rect(Q()));
    send({ type: 'ask_closed', id: 'fa-3' }); check('answered elsewhere: it goes', await until(() => !Q()) !== null && heard().length === 2);
    run(APP, 'toggle'); await until(() => focus()?.get_title() === 'orbit-baby-panel'); send({ type: 'ask', id: 'fa-4', text: 'Post this on your page?' }); await ms(1100); await shot('8-in-panel'); check('with the panel open it is inside the panel', !Q() && win('orbit-baby-panel').get_frame_rect().height > 150, rect(win('orbit-baby-panel')));
    await key(Clutter.KEY_Return); await key(Clutter.KEY_Tab); await key(Clutter.KEY_space); await key(Clutter.KEY_Tab); await key(Clutter.KEY_Return); await ms(300); check('keys in the panel answer nothing', heard().length === 2);
    await key(Clutter.KEY_Escape); check('Esc is not an answer; it waits over the orb', await until(() => Q()) !== null && heard().length === 2); await ms(1000); if (Q()) await click(...at(Q(), 60, 34)); check('and can be answered there', await until(() => heard().length === 3) !== null, JSON.stringify(heard()[2]));
    // A task, with the stand-in fastagent
    const fa = () => text(`${D}/fa.log`), L = () => Q(); await until(() => !Q(), 3000); await ms(300);
    const task = async (t) => { run(APP, 'toggle'); await until(() => focus()?.get_title() === 'orbit-baby-panel'); await ms(400); await type(t); await key(Clutter.KEY_Return); };
    // With one's own key, Orbit asks before it opens an address; fastagent then asks before Send.
    const yes = async () => { await until(() => state().includes('needs-you'), 6000); await ms(1000); if (L()) await click(...at(L(), 60, 34)); };
    await task('open example.com and send it'); check('a task: the panel makes way, the first window has the keyboard', await until(() => state().includes('needs-you') && focus() === first && !win('orbit-baby-panel')) !== null && !fa().includes('open {'), `${state()} ${focus()?.get_title()}`);
    await yes(); check('yes, and the address is opened', await until(() => fa().includes('open ') && state().includes('working')) !== null, state()); await ms(300); await shot('10-step'); check('the step stands over the orb', !!L(), L() && rect(L()));
    check('its question too', await until(() => state().includes('needs-you'), 6000) !== null, state()); await ms(1000); await shot('11-task-asks'); if (L()) await click(...at(L(), 60, 34)); check('Allow, and it is done', await until(() => state().includes('"done"')) !== null && fa().includes('answer allow'), fa().split('\n').slice(-4).join(' / ')); await ms(300); await shot('12-done');
    await task('open it again'); await yes(); await until(() => fa().split('answer allow')[1]?.includes('open ')); await ms(300); if (L()) await click(...at(L(), 50, Math.round(L().get_frame_rect().height / 2))); check('Stop: idle, the step taken back', await until(() => state().includes('"idle"') && fa().includes('cancelled')) !== null, state()); await ms(300);
    first.maximize(); await ms(500); await shot('5-over-maximized'); run(APP, 'quit'); check('quit', await until(() => !win('orbit-baby')) !== null);
  }
}
