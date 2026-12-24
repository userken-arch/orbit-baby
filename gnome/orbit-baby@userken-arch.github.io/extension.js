// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (c) 2026 Ken Wafula
// Floats Orbit's windows. The orb, and the question over it, become docks: always on top, on every workspace, clicked without taking the keyboard. The
// panel stays a window that takes it; when it closes, GNOME gives the keyboard back to the window before. Nothing else is touched.
import Meta from 'gi://Meta';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

const APP = 'io.github.userken_arch.Orbit', ORB = 'orbit-baby', PANEL = 'orbit-baby-panel', ASKS = 'orbit-baby-question', BOTTOM = 18, ABOVE = 94;

export default class Orbit extends Extension {
  enable() {
    this._on = new Map();      // object → its signal ids
    this._listen(global.display, 'window-created', (_d, w) => this._meet(w));
    this._listen(global.display, 'workareas-changed', () => this._mine().forEach((w) => this._place(w)));
    global.get_window_actors().forEach((a) => this._meet(a.meta_window));
  }
  disable() { for (const [o, ids] of this._on) for (const id of ids) o.disconnect(id); this._on = null; }
  _listen(o, signal, f) { if (!this._on.has(o)) this._on.set(o, []); this._on.get(o).push(o.connect(signal, f)); }
  _mine() { return global.get_window_actors().map((a) => a.meta_window).filter((w) => this._is(w)); }
  _is(w) { return (w.get_gtk_application_id?.() === APP || w.get_wm_class() === APP) && [ORB, PANEL, ASKS].includes(w.get_title()); }

  // A window's name can come a moment after the window.
  _meet(w) {
    if (this._on.has(w)) return;
    let done = false; const look = () => { if (!done && this._is(w)) { done = true; this._float(w); } };
    this._listen(w, 'notify::title', look); this._listen(w, 'notify::wm-class', look);
    this._listen(w, 'unmanaged', () => { for (const id of this._on?.get(w) ?? []) w.disconnect(id); this._on?.delete(w); });
    look();
  }
  _float(w) {
    if (w.get_title() !== PANEL) w.set_type(Meta.WindowType.DOCK);
    w.make_above(); w.stick(); w.hide_from_window_list();
    this._listen(w, 'size-changed', () => this._place(w)); this._listen(w, 'shown', () => this._place(w)); this._place(w);
  }
  _place(w) {
    const area = w.get_work_area_current_monitor(), r = w.get_frame_rect(); if (!r.width) return;
    const x = area.x + Math.round((area.width - r.width) / 2), y = area.y + area.height - (w.get_title() === ASKS ? ABOVE : BOTTOM) - r.height;
    if (r.x !== x || r.y !== y) w.move_frame(true, x, y);
  }
}
