/* ========================================================================= */
/* ФОРМАНТЫ                                                                  */
/* ========================================================================= */
typedef struct { uint16_t f, bw; uint8_t g; } fmt_t;
static const fmt_t FM_A[3]={{780,180,128}, {1280,220,115}, {3200,450,65}};
static const fmt_t FM_O[3]={{500,140,128}, {900,180,110},  {3100,450,55}};
static const fmt_t FM_U[3]={{320,110,128}, {650,150,100},  {3000,450,45}};
static const fmt_t FM_E[3]={{540,160,128}, {1850,240,110}, {3200,450,65}};
static const fmt_t FM_I[3]={{320,110,120}, {2250,240,115}, {3500,450,75}};
static const fmt_t FM_Y[3]={{420,140,128}, {1550,220,105}, {3100,450,55}};
static const fmt_t FM_M[3]={{250,60,128},{1100,150,50},{2200,200,20}};
static const fmt_t FM_N[3]={{250,60,128},{1600,150,80},{2600,200,40}};
static const fmt_t FM_L[3]={{350,80,120},{1100,150,80},{2800,200,50}};
static const fmt_t FM_R[3]={{400,80,110},{1300,150,80},{2600,200,50}};
static const fmt_t FM_J[3]={{300,80,100},{2200,150,100},{3000,200,50}};

static void calc_amps(const fmt_t *fm, int16_t *amps, int32_t f0_hz, uint8_t type) {
    enum { NFMT = 3 };
    uint32_t tmp[NH];
    uint32_t sum = 0;
    if (f0_hz < 50) f0_hz = 50;

    uint32_t bw2[NFMT];
    uint32_t num[NFMT];
    for (int j = 0; j < NFMT; j++) {
        uint32_t bw = (uint32_t)fm[j].bw;
        bw2[j] = bw * bw;
        num[j] = ((uint32_t)fm[j].g * bw2[j]) << 14;
    }

    int32_t f = 0;
    for (int k = 1; k <= NH; k++) {
        f += f0_hz;
        uint32_t s = 0;
        for (int j = 0; j < NFMT; j++) {
            int32_t d = f - fm[j].f;
            s += num[j] / (bw2[j] + (uint32_t)(d * d));
        }

        // ИСПРАВЛЕНО: Мягкий спад, чтобы не убивать форманты F2 и F3
        s = (s * 2) / (uint32_t)(k + 1);

        if (f > 4800) {
            s = (s * 4800u) / (uint32_t)f;
            s >>= 1;
        }

        tmp[k - 1] = s;
        sum += s;
    }

    if (sum == 0) sum = 1;
    uint32_t sum_scaled = sum >> 8;
    if (sum_scaled == 0) sum_scaled = 1;

    uint32_t max_amp = 0;
    for (int k = 0; k < NH; k++) {
        // ИСПРАВЛЕНО: Опустили потолок до 20000, чтобы избежать клиппинга
        uint32_t val = ((tmp[k] >> 8) * 20000u) / sum_scaled;
        if (val > 32767u) val = 32767u;
        amps[k] = (int16_t)val;
        if (val > max_amp) max_amp = val;
    }

    if (type == 0) {
        int16_t f0_target = (int16_t)((max_amp * 25u) / 100u);
        int16_t f1_target = (int16_t)((max_amp * 60u) / 100u);
        if (amps[0] < f0_target) amps[0] = f0_target;
        if (amps[1] < f1_target) amps[1] = f1_target;
    }
}