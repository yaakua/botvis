#ifndef BOTVIS_DARWIN_UI_H
#define BOTVIS_DARWIN_UI_H

#include <stdint.h>

typedef struct {
    int logical_w;
    int logical_h;
    double scale;
    int pill_x;
    int pill_y;
    int pill_w;
    int pill_h;
    int title_top;
    int title_h;
    int sub_top;
    int sub_h;
    int stage_y;
    int stage_h;
    int bar_x;
    int bar_w;
} BotvisDarwinLayout;

int botvis_darwin_is_zh(void);
double botvis_darwin_backing_scale(void);
void botvis_darwin_run(const BotvisDarwinLayout *layout,
                       const char *window_title,
                       const char *version_pill,
                       const char *headline,
                       const char *subtitle);

// Implemented in Go (//export botvisDarwinTick).
extern int botvisDarwinTick(uint8_t **out_bgra,
                            int *out_w,
                            int *out_h,
                            char *stage_buf,
                            int stage_buf_cap,
                            char *pct_buf,
                            int pct_buf_cap);

#endif
