/* vinput2 - virtual pointer client using wayland-scanner generated protocol code.
 * Usage: vinput2 click X Y [left|right|middle] | move X Y | scroll X Y DELTA
 * Coordinates: global compositor coords; extent = the whole layout, from VINPUT_EXTENT="WxH"
 * (fastctl sets it from hyprctl monitors; default 1920x1200).
 */
#define _DEFAULT_SOURCE 1
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <wayland-client.h>
#include <wayland-client-protocol.h>
#include "wlr-vp-protocol.h"

static uint32_t now_ms(void) {
    struct timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint32_t)(ts.tv_sec * 1000 + ts.tv_nsec / 1000000);
}
static void sleep_ms(long ms) {
    struct timespec ts = { ms / 1000, (ms % 1000) * 1000000L };
    nanosleep(&ts, NULL);
}

static struct wl_seat *seat;
static struct zwlr_virtual_pointer_manager_v1 *mgr;

static void reg_add(void *d, struct wl_registry *r, uint32_t name,
                    const char *iface, uint32_t ver) {
    (void)d;
    if (strcmp(iface, "wl_seat") == 0 && !seat)
        seat = wl_registry_bind(r, name, &wl_seat_interface, ver < 5 ? ver : 5);
    else if (strcmp(iface, "zwlr_virtual_pointer_manager_v1") == 0 && !mgr)
        mgr = wl_registry_bind(r, name, &zwlr_virtual_pointer_manager_v1_interface, 2);
}
static void reg_del(void *d, struct wl_registry *r, uint32_t name) { (void)d;(void)r;(void)name; }

static uint32_t EW = 1920, EH = 1200;

int main(int argc, char **argv) {
    { const char *e = getenv("VINPUT_EXTENT"); unsigned w, h; if (e && sscanf(e, "%ux%u", &w, &h) == 2 && w && h) { EW = w; EH = h; } }
    if (argc < 2) { fprintf(stderr, "usage: vinput2 click|move|scroll ...\n"); return 2; }
    struct wl_display *dpy = wl_display_connect(NULL);
    if (!dpy) { fprintf(stderr, "connect failed\n"); return 1; }
    struct wl_registry *reg = wl_display_get_registry(dpy);
    static const struct wl_registry_listener lis = { .global = reg_add, .global_remove = reg_del };
    wl_registry_add_listener(reg, &lis, NULL);
    wl_display_roundtrip(dpy);
    if (!mgr) { fprintf(stderr, "no virtual pointer manager global\n"); return 1; }

    struct zwlr_virtual_pointer_v1 *vp =
        zwlr_virtual_pointer_manager_v1_create_virtual_pointer(mgr, seat);

    if (strcmp(argv[1], "serve") == 0) {
        /* Persistent mode: one connection, line commands on stdin, "ok" ack per command.
         *   move X Y | click X Y [left|right|middle] | dblclick X Y
         *   drag X1 Y1 X2 Y2 | scroll X Y DELTA | quit          */
        char buf[256];
        while (fgets(buf, sizeof buf, stdin)) {
            char cmd[32] = "";
            if (sscanf(buf, "%31s", cmd) != 1) continue;
            if (strcmp(cmd, "quit") == 0) break;
            int x = 0, y = 0, x2 = 0, y2 = 0, delta = 120;
            char btn_s[16] = "left";
            if (strcmp(cmd, "move") == 0 && sscanf(buf, "%*s %d %d", &x, &y) == 2) {
                zwlr_virtual_pointer_v1_motion_absolute(vp, now_ms(), x, y, EW, EH);
                zwlr_virtual_pointer_v1_frame(vp);
            } else if (strcmp(cmd, "click") == 0 && sscanf(buf, "%*s %d %d %15s", &x, &y, btn_s) >= 2) {
                uint32_t btn = strcmp(btn_s, "right") == 0 ? 273 : strcmp(btn_s, "middle") == 0 ? 274 : 272;
                zwlr_virtual_pointer_v1_motion_absolute(vp, now_ms(), x, y, EW, EH);
                zwlr_virtual_pointer_v1_button(vp, now_ms(), btn, 1);
                zwlr_virtual_pointer_v1_frame(vp);
                wl_display_flush(dpy); sleep_ms(45);
                zwlr_virtual_pointer_v1_button(vp, now_ms(), btn, 0);
                zwlr_virtual_pointer_v1_frame(vp);
            } else if (strcmp(cmd, "dblclick") == 0 && sscanf(buf, "%*s %d %d", &x, &y) == 2) {
                for (int k = 0; k < 2; k++) {
                    zwlr_virtual_pointer_v1_motion_absolute(vp, now_ms(), x, y, EW, EH);
                    zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 1);
                    zwlr_virtual_pointer_v1_frame(vp);
                    wl_display_flush(dpy); sleep_ms(45);
                    zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 0);
                    zwlr_virtual_pointer_v1_frame(vp);
                    wl_display_flush(dpy); if (k == 0) sleep_ms(60);
                }
            } else if (strcmp(cmd, "drag") == 0 && sscanf(buf, "%*s %d %d %d %d", &x, &y, &x2, &y2) == 4) {
                zwlr_virtual_pointer_v1_motion_absolute(vp, now_ms(), x, y, EW, EH);
                zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 1);
                zwlr_virtual_pointer_v1_frame(vp);
                wl_display_flush(dpy);
                for (int i = 1; i <= 24; i++) {
                    zwlr_virtual_pointer_v1_motion_absolute(vp, now_ms(),
                        x + (x2 - x) * i / 24, y + (y2 - y) * i / 24, EW, EH);
                    zwlr_virtual_pointer_v1_frame(vp);
                    wl_display_flush(dpy); sleep_ms(8);
                }
                zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 0);
                zwlr_virtual_pointer_v1_frame(vp);
            } else if (strcmp(cmd, "scroll") == 0 && sscanf(buf, "%*s %d %d %d", &x, &y, &delta) == 3) {
                zwlr_virtual_pointer_v1_motion_absolute(vp, now_ms(), x, y, EW, EH);
                zwlr_virtual_pointer_v1_axis(vp, now_ms(), 0, wl_fixed_from_double(delta / 120.0 * 15.0));
                zwlr_virtual_pointer_v1_frame(vp);
            } else {
                printf("err\n"); fflush(stdout); continue;
            }
            wl_display_flush(dpy);
            printf("ok\n"); fflush(stdout);
        }
        zwlr_virtual_pointer_v1_destroy(vp);
        zwlr_virtual_pointer_manager_v1_destroy(mgr);
        wl_display_disconnect(dpy);
        return 0;
    }

    const char *mode = argv[1];
    int x = argc > 2 ? atoi(argv[2]) : 0;
    int y = argc > 3 ? atoi(argv[3]) : 0;
    zwlr_virtual_pointer_v1_motion_absolute(vp, now_ms(), x, y, EW, EH);
    zwlr_virtual_pointer_v1_frame(vp);

    if (strcmp(mode, "drag") == 0) {
        /* drag X1 Y1 X2 Y2 : press at X1,Y1 (already moved there), step to X2,Y2, release */
        int x2 = argc > 4 ? atoi(argv[4]) : x;
        int y2 = argc > 5 ? atoi(argv[5]) : y;
        zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 1);
        zwlr_virtual_pointer_v1_frame(vp);
        wl_display_flush(dpy);
        int steps = 24;
        for (int i = 1; i <= steps; i++) {
            int mx = x + (x2 - x) * i / steps;
            int my = y + (y2 - y) * i / steps;
            zwlr_virtual_pointer_v1_motion_absolute(vp, now_ms(), mx, my, EW, EH);
            zwlr_virtual_pointer_v1_frame(vp);
            wl_display_flush(dpy);
            sleep_ms(8);
        }
        zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 0);
        zwlr_virtual_pointer_v1_frame(vp);
    } else if (strcmp(mode, "dblclick") == 0) {
        zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 1);
        zwlr_virtual_pointer_v1_frame(vp);
        wl_display_flush(dpy);
        sleep_ms(45);
        zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 0);
        zwlr_virtual_pointer_v1_frame(vp);
        wl_display_flush(dpy);
        sleep_ms(70);
        zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 1);
        zwlr_virtual_pointer_v1_frame(vp);
        wl_display_flush(dpy);
        sleep_ms(45);
        zwlr_virtual_pointer_v1_button(vp, now_ms(), 272, 0);
        zwlr_virtual_pointer_v1_frame(vp);
    } else if (strcmp(mode, "click") == 0) {
        uint32_t btn = 272; /* BTN_LEFT */
        if (argc > 4) {
            if (strcmp(argv[4], "right") == 0) btn = 273;
            else if (strcmp(argv[4], "middle") == 0) btn = 274;
        }
        zwlr_virtual_pointer_v1_button(vp, now_ms(), btn, 1);
        zwlr_virtual_pointer_v1_frame(vp);
        wl_display_flush(dpy);
        sleep_ms(90);
        zwlr_virtual_pointer_v1_button(vp, now_ms(), btn, 0);
        zwlr_virtual_pointer_v1_frame(vp);
    } else if (strcmp(mode, "scroll") == 0) {
        int delta = argc > 4 ? atoi(argv[4]) : 120;
        zwlr_virtual_pointer_v1_axis(vp, now_ms(), 0, wl_fixed_from_double(delta / 120.0 * 15.0));
        zwlr_virtual_pointer_v1_frame(vp);
    } else if (strcmp(mode, "move") != 0) {
        fprintf(stderr, "unknown mode %s\n", mode); return 2;
    }
    wl_display_flush(dpy);
    wl_display_roundtrip(dpy);
    zwlr_virtual_pointer_v1_destroy(vp);
    zwlr_virtual_pointer_manager_v1_destroy(mgr);
    wl_display_disconnect(dpy);
    return 0;
}
