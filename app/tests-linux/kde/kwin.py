# Hands and eyes inside a private KWin, with nothing to install: its fake-input protocol spoken directly, and its own screenshot call.
# Both are allowed only because run.sh starts that KWin with permission checks off.
import os, socket, struct, sys, time, zlib, array
from gi.repository import Gio, GLib

class Input:
    def __init__(self):
        self.s = socket.socket(socket.AF_UNIX); self.s.connect(os.path.join(os.environ['XDG_RUNTIME_DIR'], os.environ['WAYLAND_DISPLAY'])); self.s.settimeout(5)
        self._send(1, 1, struct.pack('I', 2))                      # wl_display.get_registry → 2
        self._send(1, 0, struct.pack('I', 3))                      # wl_display.sync → 3
        buf = b''; found = None
        while True:
            buf += self.s.recv(65536)
            while len(buf) >= 8:
                obj, word = struct.unpack_from('II', buf); size, op = word >> 16, word & 0xffff
                if len(buf) < size: break
                body, buf = buf[8:size], buf[size:]
                if obj == 2 and op == 0:
                    name, length = struct.unpack_from('II', body)
                    if body[8:8 + length - 1] == b'org_kde_kwin_fake_input': found = name
                if obj == 3: 
                    assert found, 'this KWin offers no fake input'
                    face = b'org_kde_kwin_fake_input\0'; face += b'\0' * (-len(face) % 4)
                    self._send(2, 0, struct.pack('II', found, 24) + face + struct.pack('II', 4, 4))       # bind → 4
                    self._send(4, 0, self._text('orbit-check') + self._text('testing'))                    # authenticate
                    return
    def _text(self, t): b = t.encode() + b'\0'; return struct.pack('I', len(b)) + b + b'\0' * (-len(b) % 4)
    def _send(self, obj, op, body=b''): self.s.sendall(struct.pack('II', obj, (8 + len(body)) << 16 | op) + body)
    def move(self, x, y): self._send(4, 9, struct.pack('ii', int(x * 256), int(y * 256))); time.sleep(.1)
    def click(self, x, y):
        self.move(x, y)
        for down in (1, 0): self._send(4, 2, struct.pack('II', 0x110, down)); time.sleep(.05)
        time.sleep(.2)
    def press(self, code):
        for down in (1, 0): self._send(4, 10, struct.pack('II', code, down)); time.sleep(.02)
    def key(self, name): self.press({'Return': 28, 'Escape': 1, 'BackSpace': 14}[name]); time.sleep(.3)
    def type(self, text):                                           # small letters, digits, space and dots: what the checks type
        codes = dict(zip('1234567890', range(2, 12))) | dict(zip('qwertyuiop', range(16, 26))) | dict(zip('asdfghjkl', range(30, 39))) | dict(zip('zxcvbnm', range(44, 51))) | {' ': 57, '.': 52}
        for c in text: self.press(codes[c])
        time.sleep(.3)

def shot(path):
    r, w = os.pipe(); fds = Gio.UnixFDList.new(); i = fds.append(w); os.close(w)
    reply, _ = Gio.bus_get_sync(Gio.BusType.SESSION).call_with_unix_fd_list_sync('org.kde.KWin', '/org/kde/KWin/ScreenShot2', 'org.kde.KWin.ScreenShot2',
        'CaptureWorkspace', GLib.Variant('(a{sv}h)', ({}, i)), None, Gio.DBusCallFlags.NONE, 10000, fds)
    del fds
    info = reply.unpack()[0]; wide, high, stride = info['width'], info['height'], info['stride']; data = bytearray()
    while len(data) < stride * high and (chunk := os.read(r, 1 << 20)): data += chunk
    os.close(r); rows = bytearray()
    for y in range(high):
        line = data[y * stride:y * stride + wide * 4]; rgb = bytearray(wide * 3); rgb[0::3], rgb[1::3], rgb[2::3] = line[2::4], line[1::4], line[0::4]; rows += b'\0' + rgb
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    with open(path, 'wb') as f: f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', wide, high, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(bytes(rows))) + chunk(b'IEND', b''))
