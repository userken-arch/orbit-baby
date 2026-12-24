/* fastd - Step 2 daemon core (persistent).
 * Build: gcc -O2 -o fastd fastd.c virtual-keyboard-unstable-v1.c wlr-data-control-unstable-v1.c wlr-screencopy-unstable-v1.c -lwayland-client -lxkbcommon -lpng -lm
 * One Wayland connection holding: virtual keyboard, data-control clipboard,
 * screencopy (persistent shm framebuffer + copy_with_damage + PNG crop).
 * Commands (one per line on stdin, ack per command on stdout):
 *   ping
 *   type <escaped text>              (\n = Return, \t = Tab, \\ = backslash)
 *   key <keysym_name> [mods]         mods: csv of shift,ctrl,alt,super
 *   clipread                         -> "clip <base64|->"
 *   clipwrite <base64>
 *   shot X Y W H PATH                -> "ok shot <cap_ms> <enc_ms>"
 *   quit
 */
#define _GNU_SOURCE 1
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <unistd.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <errno.h>
#include <time.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <wayland-client.h>
#include <wayland-client-protocol.h>
#include <xkbcommon/xkbcommon.h>
#include <png.h>
#include "virtual-keyboard-unstable-v1.h"
#include "wlr-data-control-unstable-v1.h"
#include "wlr-screencopy-unstable-v1.h"

/* xkb_keymap_mod_get_mask() is libxkbcommon 1.10+; Mint 22 has 1.6. The index gives the same mask. */
static uint32_t mod_mask(struct xkb_keymap *m, const char *name) {
    xkb_mod_index_t i = xkb_keymap_mod_get_index(m, name);
    return i == XKB_MOD_INVALID ? 0 : (uint32_t)1 << i;
}

static struct wl_display *dpy;
static struct wl_seat *seat;
static struct wl_output *output;
static struct zwp_virtual_keyboard_manager_v1 *vk_mgr;
static struct zwp_virtual_keyboard_v1 *vk;
static struct zwlr_data_control_manager_v1 *dc_mgr;
static struct zwlr_data_control_device_v1 *dc_dev;
static struct zwlr_screencopy_manager_v1 *sc_mgr;
static int out_w, out_h;

static uint32_t now_ms(void) {
    struct timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint32_t)(ts.tv_sec * 1000 + ts.tv_nsec / 1000000);
}
static long long now_us(void) {
    struct timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000000 + ts.tv_nsec / 1000;
}
static void sleep_ms(long ms) {
    struct timespec ts = { ms / 1000, (ms % 1000) * 1000000L };
    nanosleep(&ts, NULL);
}

/* ---------- generic dispatch pump ---------- */
static int pump_once(int timeout_ms) {
    /* returns 1 if wayland readable/processed, 0 timeout, 2 stdin readable */
    wl_display_dispatch_pending(dpy);
    struct pollfd fds[2] = {
        { wl_display_get_fd(dpy), POLLIN, 0 },
        { 0, POLLIN, 0 },
    };
    int r = poll(fds, 2, timeout_ms);
    if (r > 0 && (fds[0].revents & POLLIN)) {
        while (wl_display_prepare_read(dpy) != 0) wl_display_dispatch_pending(dpy);
        wl_display_read_events(dpy);
        wl_display_dispatch_pending(dpy);
        return 1;
    }
    if (r > 0 && (fds[1].revents & POLLIN)) return 2;
    return 0;
}
static void pump_until(int (*cond)(void *), void *arg, int timeout_ms) {
    long long end = now_us() + (long long)timeout_ms * 1000;
    while (!cond(arg) && now_us() < end) pump_once(50);
}

/* ---------- output ---------- */
static void out_mode(void *d, struct wl_output *o, uint32_t f, int32_t w, int32_t h, int32_t r) {
    (void)d;(void)o;
    if (f & WL_OUTPUT_MODE_CURRENT) { out_w = w; out_h = h; }
}
static void out_geom(void *d, struct wl_output *o, int32_t x, int32_t y, int32_t pw, int32_t ph, int32_t s, const char *mk, const char *md, int32_t t) { (void)d;(void)o;(void)x;(void)y;(void)pw;(void)ph;(void)s;(void)mk;(void)md;(void)t; }
static void out_done(void *d, struct wl_output *o) { (void)d;(void)o; }
static void out_scale(void *d, struct wl_output *o, int32_t f) { (void)d;(void)o;(void)f; }
static void out_name(void *d, struct wl_output *o, const char *n) { (void)d;(void)o;(void)n; }
static void out_desc(void *d, struct wl_output *o, const char *n) { (void)d;(void)o;(void)n; }
static const struct wl_output_listener out_lis = {
    .geometry = out_geom, .mode = out_mode, .done = out_done, .scale = out_scale,
    .name = out_name, .description = out_desc,
};

/* ---------- virtual keyboard ---------- */
static int hold_ms = 6;
static struct xkb_context *xkb_ctx;
static struct xkb_keymap *xkb_map;
static xkb_mod_mask_t mod_shift, mod_ctrl, mod_alt, mod_super;

static int vk_init(void) {
    xkb_ctx = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
    xkb_map = xkb_keymap_new_from_names(xkb_ctx, &(struct xkb_rule_names){ .layout = "us" },
                                        XKB_KEYMAP_COMPILE_NO_FLAGS);
    if (!xkb_map) return -1;
    mod_shift = mod_mask(xkb_map, "Shift");
    mod_ctrl  = mod_mask(xkb_map, "Control");
    mod_alt   = mod_mask(xkb_map, "Mod1");
    mod_super = mod_mask(xkb_map, "Mod4");
    vk = zwp_virtual_keyboard_manager_v1_create_virtual_keyboard(vk_mgr, seat);
    char *str = xkb_keymap_get_as_string(xkb_map, XKB_KEYMAP_FORMAT_TEXT_V1);
    if (!str) return -1;
    size_t len = strlen(str);
    int fd = memfd_create("fastd-keymap", MFD_CLOEXEC);
    if (fd < 0) { free(str); return -1; }
    if (write(fd, str, len) != (ssize_t)len) { close(fd); free(str); return -1; }
    free(str);
    zwp_virtual_keyboard_v1_keymap(vk, XKB_KEYMAP_FORMAT_TEXT_V1, fd, (uint32_t)len);
    wl_display_flush(dpy);
    close(fd);
    return 0;
}
static int find_key(xkb_keysym_t ks, uint32_t *kc_out, int *lvl_out) {
    xkb_keycode_t lo = xkb_keymap_min_keycode(xkb_map), hi = xkb_keymap_max_keycode(xkb_map);
    for (xkb_keycode_t kc = lo; kc <= hi; kc++) {
        int levels = xkb_keymap_num_levels_for_key(xkb_map, kc, 0);
        for (int l = 0; l < levels && l < 4; l++) {
            const xkb_keysym_t *syms; int n = xkb_keymap_key_get_syms_by_level(xkb_map, kc, 0, l, &syms);
            if (n > 0 && syms[0] == ks) { *kc_out = kc; *lvl_out = l; return 0; }
        }
    }
    return -1;
}
static void vk_send_keysym(xkb_keysym_t ks, uint32_t extra_mods) {
    uint32_t kc; int lvl;
    if (find_key(ks, &kc, &lvl) != 0) return;
    uint32_t mods = extra_mods | (lvl == 1 ? mod_shift : 0);
    zwp_virtual_keyboard_v1_modifiers(vk, mods, 0, 0, 0);
    /* wl_keyboard/virtual-keyboard key events use raw evdev codes; xkbcommon gives evdev+8 */
    zwp_virtual_keyboard_v1_key(vk, now_ms(), kc - 8, 1);
    wl_display_flush(dpy);
    sleep_ms(hold_ms);
    zwp_virtual_keyboard_v1_key(vk, now_ms(), kc - 8, 0);
    if (mods) zwp_virtual_keyboard_v1_modifiers(vk, 0, 0, 0, 0);
    wl_display_flush(dpy);
}
static int vk_type_text(const char *s) {
    int errs = 0;
    const unsigned char *p = (const unsigned char *)s;
    while (*p) {
        xkb_keysym_t ks;
        if (p[0] == '\\' && p[1] == 'n') { ks = XKB_KEY_Return; p += 2; }
        else if (p[0] == '\\' && p[1] == 't') { ks = XKB_KEY_Tab; p += 2; }
        else if (p[0] == '\\' && p[1] == '\\') { ks = xkb_utf32_to_keysym('\\'); p += 2; }
        else {
            unsigned char c = *p;
            uint32_t cp; int need;
            if (c < 0x80) { cp = c; need = 1; }
            else if ((c & 0xE0) == 0xC0 && p[1]) { cp = ((c & 0x1F) << 6) | (p[1] & 0x3F); need = 2; }
            else if ((c & 0xF0) == 0xE0 && p[1] && p[2]) { cp = ((c & 0x0F) << 12) | ((p[1] & 0x3F) << 6) | (p[2] & 0x3F); need = 3; }
            else if ((c & 0xF8) == 0xF0 && p[1] && p[2] && p[3]) { cp = ((c & 0x07) << 18) | ((p[1] & 0x3F) << 12) | ((p[2] & 0x3F) << 6) | (p[3] & 0x3F); need = 4; }
            else { errs++; p++; continue; }
            ks = xkb_utf32_to_keysym(cp);
            p += need;
            if (ks == XKB_KEY_NoSymbol) { errs++; continue; }
        }
        uint32_t kc; int lvl;
        if (find_key(ks, &kc, &lvl) != 0) { errs++; continue; }
        vk_send_keysym(ks, 0);
    }
    return errs;
}

/* ---------- clipboard (data control) ---------- */
static char *clip_cache; static size_t clip_cache_len;
static char *clip_write_data; static size_t clip_write_len;
static int own_selection_pending;

static void b64_encode(const unsigned char *in, size_t len, FILE *out) {
    static const char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (size_t i = 0; i < len; i += 3) {
        int rem = len - i >= 3 ? 3 : (int)(len - i);
        uint32_t v = in[i] << 16 | (rem > 1 ? in[i+1] << 8 : 0) | (rem > 2 ? in[i+2] : 0);
        fputc(tbl[(v >> 18) & 63], out);
        fputc(tbl[(v >> 12) & 63], out);
        fputc(rem > 1 ? tbl[(v >> 6) & 63] : '=', out);
        fputc(rem > 2 ? tbl[v & 63] : '=', out);
    }
}
static unsigned char *b64_decode(const char *s, size_t *out_len) {
    size_t len = strlen(s); unsigned char *out = malloc(len * 3 / 4 + 4); size_t o = 0;
    int val = 0, valb = -8;
    for (size_t i = 0; i < len; i++) {
        char c = s[i]; int d = -1;
        if (c >= 'A' && c <= 'Z') d = c - 'A';
        else if (c >= 'a' && c <= 'z') d = c - 'a' + 26;
        else if (c >= '0' && c <= '9') d = c - '0' + 52;
        else if (c == '+') d = 62; else if (c == '/') d = 63;
        else if (c == '=') break; else continue;
        val = (val << 6) | d; valb += 6;
        if (valb >= 0) { out[o++] = (val >> valb) & 0xFF; valb -= 8; }
    }
    *out_len = o; return out;
}

struct offer_state { struct zwlr_data_control_offer_v1 *offer; char mimes[16][64]; int nmimes; };
static struct offer_state cur_offer;

static void offer_offer(void *d, struct zwlr_data_control_offer_v1 *o, const char *mime) {
    (void)d;(void)o;
    if (cur_offer.nmimes < 16) snprintf(cur_offer.mimes[cur_offer.nmimes++], 64, "%s", mime);
}
static const struct zwlr_data_control_offer_v1_listener offer_lis = {
    .offer = offer_offer,
};

static void clip_fetch(struct zwlr_data_control_offer_v1 *offer) {
    const char *prefs[] = { "text/plain;charset=utf-8", "text/plain", "UTF8_STRING", "TEXT", NULL };
    const char *mime = NULL;
    for (int i = 0; prefs[i] && !mime; i++)
        for (int j = 0; j < cur_offer.nmimes; j++)
            if (strcmp(cur_offer.mimes[j], prefs[i]) == 0) mime = prefs[i];
    if (!mime) return;
    int sv[2]; if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) < 0) return;
    zwlr_data_control_offer_v1_receive(offer, mime, sv[0]);
    close(sv[0]);
    wl_display_flush(dpy);
    /* read until EOF (source writes then closes) */
    size_t cap = 65536, len = 0; char *buf = malloc(cap);
    struct pollfd pfd = { sv[1], POLLIN, 0 };
    long long deadline = now_us() + 1000000;
    while (now_us() < deadline) {
        int r = poll(&pfd, 1, 100);
        if (r > 0 && (pfd.revents & POLLIN)) {
            if (len + 8192 > cap) { cap *= 2; buf = realloc(buf, cap); }
            ssize_t n = read(sv[1], buf + len, cap - len);
            if (n <= 0) break;
            len += (size_t)n;
        } else if (r > 0 && (pfd.revents & (POLLHUP | POLLERR))) break;
    }
    close(sv[1]);
    free(clip_cache); clip_cache = buf; clip_cache_len = len;
}
static void dev_data_offer(void *d, struct zwlr_data_control_device_v1 *dev, struct zwlr_data_control_offer_v1 *offer) {
    (void)d;(void)dev;
    memset(&cur_offer, 0, sizeof cur_offer);
    cur_offer.offer = offer;
    zwlr_data_control_offer_v1_add_listener(offer, &offer_lis, NULL);
}
static void dev_selection(void *d, struct zwlr_data_control_device_v1 *dev, struct zwlr_data_control_offer_v1 *offer) {
    (void)d;(void)dev;
    if (!offer) { free(clip_cache); clip_cache = NULL; clip_cache_len = 0; own_selection_pending = 0; return; }
    if (own_selection_pending) { own_selection_pending = 0; return; } /* cache already set optimistically at clipwrite */
    if (offer == cur_offer.offer) clip_fetch(offer);
}
static void dev_finished(void *d, struct zwlr_data_control_device_v1 *dev) { (void)d;(void)dev; }
static void dev_primary(void *d, struct zwlr_data_control_device_v1 *dev, struct zwlr_data_control_offer_v1 *offer) { (void)d;(void)dev;(void)offer; }
static const struct zwlr_data_control_device_v1_listener dev_lis = {
    .data_offer = dev_data_offer, .selection = dev_selection,
    .finished = dev_finished, .primary_selection = dev_primary,
};

static void src_send(void *d, struct zwlr_data_control_source_v1 *s, const char *mime, int32_t fd) {
    (void)d;(void)s;(void)mime;
    size_t off = 0;
    while (off < clip_write_len) {
        ssize_t n = write(fd, clip_write_data + off, clip_write_len - off);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        off += (size_t)n;
    }
    close(fd);
}
static void src_cancelled(void *d, struct zwlr_data_control_source_v1 *s) {
    (void)d; zwlr_data_control_source_v1_destroy(s);
}
static const struct zwlr_data_control_source_v1_listener src_lis = {
    .send = src_send, .cancelled = src_cancelled,
};

/* ---------- screencopy ---------- */
static struct wl_shm *shm;
static struct wl_buffer *shot_buffer;
static unsigned char *fb; static size_t fb_size;
static uint32_t fb_fmt, fb_w, fb_h, fb_stride;
static struct { int got_buffer, ready, failed; uint32_t fmt, w, h, stride; long damage_bytes; } capstate;

static void frame_buffer(void *d, struct zwlr_screencopy_frame_v1 *f, uint32_t fmt, uint32_t w, uint32_t h, uint32_t stride) {
    (void)d;(void)f;
    capstate.got_buffer = 1; capstate.fmt = fmt; capstate.w = w; capstate.h = h; capstate.stride = stride;
}
static void frame_flags(void *d, struct zwlr_screencopy_frame_v1 *f, uint32_t flags) { (void)d;(void)f;(void)flags; }
static void frame_ready(void *d, struct zwlr_screencopy_frame_v1 *f, uint32_t hi, uint32_t lo, uint32_t ns) { (void)d;(void)f;(void)hi;(void)lo;(void)ns; capstate.ready = 1; }
static void frame_failed(void *d, struct zwlr_screencopy_frame_v1 *f) { (void)d;(void)f; capstate.failed = 1; }
static void frame_damage(void *d, struct zwlr_screencopy_frame_v1 *f, uint32_t x, uint32_t y, uint32_t w, uint32_t h) {
    (void)d;(void)f;(void)x;(void)y; capstate.damage_bytes += (long)w * h;
}
static void frame_dmabuf(void *d, struct zwlr_screencopy_frame_v1 *f, uint32_t fmt, uint32_t w, uint32_t h) { (void)d;(void)f;(void)fmt;(void)w;(void)h; }
static void frame_buffer_done(void *d, struct zwlr_screencopy_frame_v1 *f) { (void)d;(void)f; }
static const struct zwlr_screencopy_frame_v1_listener frame_lis = {
    .buffer = frame_buffer, .flags = frame_flags, .ready = frame_ready, .failed = frame_failed,
    .damage = frame_damage, .linux_dmabuf = frame_dmabuf, .buffer_done = frame_buffer_done,
};
static int cap_done(void *a) { (void)a; return capstate.ready || capstate.failed; }
static int cap_got(void *a) { (void)a; return capstate.got_buffer || capstate.failed; }

static int ensure_shot_buffer(uint32_t fmt, uint32_t w, uint32_t h, uint32_t stride) {
    if (shot_buffer && fb_fmt == fmt && fb_w == w && fb_h == h && fb_stride == stride) return 0;
    if (shot_buffer) { wl_buffer_destroy(shot_buffer); shot_buffer = NULL; munmap(fb, fb_size); fb = NULL; }
    fb_fmt = fmt; fb_w = w; fb_h = h; fb_stride = stride;
    fb_size = (size_t)stride * h;
    int fd = memfd_create("fastd-shot", MFD_CLOEXEC);
    if (fd < 0) return -1;
    if (ftruncate(fd, fb_size) < 0) { close(fd); return -1; }
    fb = mmap(NULL, fb_size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (fb == MAP_FAILED) { close(fd); return -1; }
    struct wl_shm_pool *pool = wl_shm_create_pool(shm, fd, (int32_t)fb_size);
    shot_buffer = wl_shm_pool_create_buffer(pool, 0, (int32_t)w, (int32_t)h, (int32_t)stride, fmt);
    wl_shm_pool_destroy(pool);
    close(fd);
    return 0;
}
static int encode_crop_png(const char *path, int cx, int cy, int cw, int ch) {
    if (cx < 0) cx = 0; if (cy < 0) cy = 0;
    if (cx + cw > (int)fb_w) cw = fb_w - cx;
    if (cy + ch > (int)fb_h) ch = fb_h - cy;
    if (cw <= 0 || ch <= 0) return -1;
    FILE *fp = fopen(path, "wb"); if (!fp) return -1;
    png_structp png = png_create_write_struct(PNG_LIBPNG_VER_STRING, NULL, NULL, NULL);
    png_infop info = png_create_info_struct(png);
    if (setjmp(png_jmpbuf(png))) { fclose(fp); return -1; }
    png_init_io(png, fp);
    png_set_IHDR(png, info, cw, ch, 8, PNG_COLOR_TYPE_RGB, PNG_INTERLACE_NONE,
                 PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT);
    png_write_info(png, info);
    unsigned char *row = malloc((size_t)cw * 3);
    for (int y = cy; y < cy + ch; y++) {
        unsigned char *src = fb + (size_t)y * fb_stride + (size_t)cx * 4;
        for (int x = 0; x < cw; x++) { /* XRGB8888 LE in memory: B,G,R,x */
            row[x*3] = src[x*4+2]; row[x*3+1] = src[x*4+1]; row[x*3+2] = src[x*4+0];
        }
        png_write_row(png, row);
    }
    free(row);
    png_write_end(png, NULL);
    png_destroy_write_struct(&png, &info);
    fclose(fp);
    return 0;
}

static int do_shot(int cx, int cy, int cw, int ch, const char *path, long *cap_ms, long *enc_ms) {
    memset(&capstate, 0, sizeof capstate);
    long long t0 = now_us();
    struct zwlr_screencopy_frame_v1 *frame =
        zwlr_screencopy_manager_v1_capture_output(sc_mgr, 0, output);
    zwlr_screencopy_frame_v1_add_listener(frame, &frame_lis, NULL);
    wl_display_flush(dpy);
    pump_until(cap_got, NULL, 3000);
    if (capstate.failed || !capstate.got_buffer) { zwlr_screencopy_frame_v1_destroy(frame); return -1; }
    if (ensure_shot_buffer(capstate.fmt, capstate.w, capstate.h, capstate.stride) < 0) {
        zwlr_screencopy_frame_v1_destroy(frame); return -1;
    }
    capstate.ready = 0; capstate.failed = 0; capstate.damage_bytes = 0;
    zwlr_screencopy_frame_v1_copy_with_damage(frame, shot_buffer);
    wl_display_flush(dpy);
    pump_until(cap_done, NULL, 3000);
    zwlr_screencopy_frame_v1_destroy(frame);
    if (capstate.failed) return -1;
    *cap_ms = (long)((now_us() - t0) / 1000);
    long long t1 = now_us();
    if (encode_crop_png(path, cx, cy, cw, ch) < 0) return -1;
    *enc_ms = (long)((now_us() - t1) / 1000);
    return 0;
}

/* ---------- registry ---------- */
static void reg_add(void *d, struct wl_registry *r, uint32_t name, const char *iface, uint32_t ver) {
    (void)d;
    if (strcmp(iface, "wl_seat") == 0 && !seat)
        seat = wl_registry_bind(r, name, &wl_seat_interface, ver < 5 ? ver : 5);
    else if (strcmp(iface, "wl_output") == 0 && !output) {
        output = wl_registry_bind(r, name, &wl_output_interface, ver < 4 ? ver : 4);
        wl_output_add_listener(output, &out_lis, NULL);
    } else if (strcmp(iface, "wl_shm") == 0 && !shm)
        shm = wl_registry_bind(r, name, &wl_shm_interface, 1);
    else if (strcmp(iface, "zwp_virtual_keyboard_manager_v1") == 0 && !vk_mgr)
        vk_mgr = wl_registry_bind(r, name, &zwp_virtual_keyboard_manager_v1_interface, 1);
    else if (strcmp(iface, "zwlr_data_control_manager_v1") == 0 && !dc_mgr)
        dc_mgr = wl_registry_bind(r, name, &zwlr_data_control_manager_v1_interface, ver < 2 ? ver : 2);
    else if (strcmp(iface, "zwlr_screencopy_manager_v1") == 0 && !sc_mgr)
        sc_mgr = wl_registry_bind(r, name, &zwlr_screencopy_manager_v1_interface, ver < 3 ? ver : 3);
}
static void reg_del(void *d, struct wl_registry *r, uint32_t name) { (void)d;(void)r;(void)name; }
static const struct wl_registry_listener reg_lis = { .global = reg_add, .global_remove = reg_del };

/* ---------- commands ---------- */
static void handle_line(char *line) {
    char cmd[32] = "";
    if (sscanf(line, "%31s", cmd) != 1) return;
    if (strcmp(cmd, "quit") == 0) exit(0);
    if (strcmp(cmd, "ping") == 0) { printf("ok pong\n"); fflush(stdout); return; }
    if (strncmp(line, "hold ", 5) == 0) {
        hold_ms = atoi(line + 5);
        if (hold_ms < 0) hold_ms = 0;
        if (hold_ms > 100) hold_ms = 100;
        printf("ok hold %d\n", hold_ms); fflush(stdout); return;
    }
    if (strncmp(line, "type ", 5) == 0) {
        char *text = line + 5;
        size_t L = strlen(text);
        while (L && (text[L-1] == '\n' || text[L-1] == '\r')) text[--L] = 0;
        int errs = vk_type_text(text);
        printf("ok type %d\n", errs); fflush(stdout); return;
    }
    if (strcmp(cmd, "key") == 0) {
        char name[64] = "", mods[64] = "";
        int n = sscanf(line, "%*s %63s %63s", name, mods);
        if (n < 1) { printf("err\n"); fflush(stdout); return; }
        xkb_keysym_t ks = xkb_keysym_from_name(name, XKB_KEYSYM_CASE_INSENSITIVE);
        uint32_t m = 0;
        if (strstr(mods, "shift")) m |= mod_shift;
        if (strstr(mods, "ctrl")) m |= mod_ctrl;
        if (strstr(mods, "alt")) m |= mod_alt;
        if (strstr(mods, "super")) m |= mod_super;
        if (ks == XKB_KEY_NoSymbol) { printf("err\n"); fflush(stdout); return; }
        vk_send_keysym(ks, m);
        printf("ok\n"); fflush(stdout); return;
    }
    if (strcmp(cmd, "clipread") == 0) {
        /* give pending events a chance to refresh cache */
        pump_once(30);
        printf("clip ");
        if (clip_cache && clip_cache_len) b64_encode((unsigned char *)clip_cache, clip_cache_len, stdout);
        else printf("-");
        printf("\n"); fflush(stdout); return;
    }
    if (strncmp(line, "clipwrite ", 10) == 0) {
        char *b64 = line + 10; size_t L = strlen(b64);
        while (L && (b64[L-1] == '\n' || b64[L-1] == '\r' || b64[L-1] == ' ')) b64[--L] = 0;
        size_t dlen; unsigned char *data = b64_decode(b64, &dlen);
        free(clip_write_data);
        clip_write_data = malloc(dlen ? dlen : 1);
        memcpy(clip_write_data, data, dlen); clip_write_len = dlen; free(data);
        struct zwlr_data_control_source_v1 *src = zwlr_data_control_manager_v1_create_data_source(dc_mgr);
        zwlr_data_control_source_v1_add_listener(src, &src_lis, NULL);
        zwlr_data_control_source_v1_offer(src, "text/plain;charset=utf-8");
        zwlr_data_control_source_v1_offer(src, "text/plain");
        zwlr_data_control_source_v1_offer(src, "UTF8_STRING");
        zwlr_data_control_device_v1_set_selection(dc_dev, src);
        wl_display_flush(dpy);
        free(clip_cache);
        clip_cache = malloc(dlen ? dlen : 1);
        memcpy(clip_cache, clip_write_data, dlen); clip_cache_len = dlen;
        own_selection_pending = 1;
        printf("ok\n"); fflush(stdout); return;
    }
    if (strcmp(cmd, "shot") == 0) {
        int x, y, w, h; char path[512] = "";
        if (sscanf(line, "%*s %d %d %d %d %511s", &x, &y, &w, &h, path) != 5) {
            printf("err\n"); fflush(stdout); return;
        }
        long cap_ms = 0, enc_ms = 0;
        if (do_shot(x, y, w, h, path, &cap_ms, &enc_ms) < 0) { printf("err\n"); fflush(stdout); return; }
        printf("ok shot %ld %ld\n", cap_ms, enc_ms); fflush(stdout); return;
    }
    printf("err\n"); fflush(stdout);
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    dpy = wl_display_connect(NULL);
    if (!dpy) { fprintf(stderr, "connect failed\n"); return 1; }
    struct wl_registry *reg = wl_display_get_registry(dpy);
    wl_registry_add_listener(reg, &reg_lis, NULL);
    wl_display_roundtrip(dpy);
    /* second roundtrip so output mode / seat caps settle */
    wl_display_roundtrip(dpy);
    if (!seat || !output || !vk_mgr || !dc_mgr || !sc_mgr || !shm) {
        fprintf(stderr, "missing globals: seat=%p out=%p vk=%p dc=%p sc=%p shm=%p\n",
                (void*)seat, (void*)output, (void*)vk_mgr, (void*)dc_mgr, (void*)sc_mgr, (void*)shm);
        return 1;
    }
    if (vk_init() < 0) { fprintf(stderr, "vk init failed\n"); return 1; }
    dc_dev = zwlr_data_control_manager_v1_get_data_device(dc_mgr, seat);
    zwlr_data_control_device_v1_add_listener(dc_dev, &dev_lis, NULL);
    wl_display_flush(dpy);
    wl_display_roundtrip(dpy);
    if (!out_w) { out_w = 1920; out_h = 1200; }

    char line[16384];
    struct pollfd fds[2];
    while (1) {
        wl_display_dispatch_pending(dpy);
        fds[0].fd = wl_display_get_fd(dpy); fds[0].events = POLLIN; fds[0].revents = 0;
        fds[1].fd = 0; fds[1].events = POLLIN; fds[1].revents = 0;
        int r = poll(fds, 2, 100);
        if (r > 0 && (fds[0].revents & POLLIN)) {
            while (wl_display_prepare_read(dpy) != 0) wl_display_dispatch_pending(dpy);
            wl_display_read_events(dpy);
            wl_display_dispatch_pending(dpy);
        }
        /* A closed pipe reports POLLHUP, not POLLIN: without this, fastd outlived its parent forever. */
        if (r > 0 && (fds[1].revents & (POLLIN | POLLHUP | POLLERR))) {
            if (fgets(line, sizeof line, stdin)) handle_line(line);
            else break;
        }
    }
    return 0;
}
