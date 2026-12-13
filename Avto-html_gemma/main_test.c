/*
 * main.c — TEST SUITE
 * Сравнивайте с gcc: [CS] checksum = 653604766
 */
#include <stdio.h>
#include <stdint.h>
#include <string.h>

#define FS      16000
#define NH      32
#define MAX_PH  512

/* ===== МАТЕМАТИКА ===== */
static inline int32_t sin_f04_q15(int32_t x) { int32_t z = (x*x)>>12; int32_t res = (269*z-1431434762)>>15; res = (res*z)>>18; res = (res*x)>>18; return res + x; }
static inline int32_t cos_f04_q15(int32_t x) { int32_t z = (x*x)>>12; int32_t res = (340*z-1073741824)>>15; res = (res*z)>>19; res = 32768 + res; return res - (res>>15); }
static inline int32_t seg_f04_q15(int32_t x) { int32_t res = (6599*x+1008296028)>>17; res = (res*x-1012739398)>>16; res = (res*x-1518505663)>>16; res = (res*x+1518532597)>>16; res = (res*x+759250286)>>15; return res; }
static inline int32_t sin_q15(int32_t value_i16) {
    int32_t k = (value_i16 + 4096) >> 13;
    int32_t x = value_i16 - (k << 13);
    int32_t s = x >> 31;
    x = (x * 205887) >> 16;
    int32_t out;
    if (k & 1) { if (k & 2) x = -x; out = seg_f04_q15(x); }
    else { if (k & 2) out = cos_f04_q15(x); else out = sin_f04_q15(x) - s; }
    if (k & 4) out = -out;
    return out;
}

/* ===== RNG ===== */
static uint32_t rng_state = 0x12345678u;
static uint32_t os_Random(uint32_t range) { uint32_t x = rng_state; x ^= x >> 12; x ^= x << 25; x ^= x >> 27; rng_state = x; return range ? x % range : x; }

/* ===== ОГИБАЮЩИЕ ===== */
typedef struct { uint16_t dt; int16_t lvl; } ept_t;
typedef struct { uint32_t acc, inc; uint8_t seg, n; const ept_t *p; int16_t a, b; } estate_t;

static void env_build(estate_t *e, const ept_t *pts, uint8_t n) { e->p = pts; e->n = n; e->seg = 0; e->acc = 0; e->a = 0; e->b = pts[0].lvl; e->inc = pts[0].dt ? (0xFFFFFFFFu / pts[0].dt) : 0xFFFFFFFFu; }
static int32_t env_tick(estate_t *e) {
    const ept_t *pts = e->p;
    if (e->n == 1) return e->b;
    int32_t t = e->acc >> 17;
    uint32_t u2 = (t * t) >> 15, u3 = (u2 * t) >> 15;
    int32_t s = 3 * u2 - 2 * u3;
    int32_t lvl = e->a + (((e->b - e->a) * s) >> 15);
    uint32_t na = e->acc + e->inc;
    if (na < e->acc) {
        if (++e->seg >= e->n) { e->acc = 0xFFFFFFFFu; return e->b; }
        e->a = e->b; e->b = pts[e->seg].lvl;
        e->inc = pts[e->seg].dt ? (0xFFFFFFFFu / pts[e->seg].dt) : 0xFFFFFFFFu;
    }
    e->acc = na;
    return lvl;
}

/* ===== ФОРМАНТЫ ===== */
typedef struct { uint16_t f, bw; uint8_t g; } fmt_t;
static const fmt_t FM_A[3] = {{780,180,128},{1280,220,115},{3200,450,65}};
static const fmt_t FM_O[3] = {{500,140,128},{900,180,110},{3100,450,55}};

static void calc_amps(const fmt_t *fm, int16_t *amps, int32_t f0_hz, uint8_t type) {
    double tmp[NH];
    double sum = 0;
    if (f0_hz < 50) f0_hz = 50;
    for (int k = 1; k <= NH; k++) {
        int f = k * f0_hz;
        double s = 0;
        for (int j = 0; j < 3; j++) {
            double d = f - fm[j].f;
            double bw2 = (double)fm[j].bw * fm[j].bw;
            s += (double)fm[j].g * bw2 * 32768.0 / (bw2 + d * d);
        }
        s = (s * 2.0) / (k + 1);
        if (f > 2400 && f < 3600) s = s * 15.0 / 10.0;
        tmp[k-1] = s;
        sum += s;
    }
    if (sum == 0) sum = 1;
    for (int k = 0; k < NH; k++) {
        int32_t val = (int32_t)(tmp[k] * 20000.0 / sum);
        if (val > 32767) val = 32767;
        amps[k] = (int16_t)val;
    }
    if (type == 0) {
        int32_t max_amp = 0;
        for (int k = 0; k < NH; k++) if (amps[k] > max_amp) max_amp = amps[k];
        int16_t f0_target = (int16_t)((max_amp * 25) / 100);
        int16_t f1_target = (int16_t)((max_amp * 60) / 100);
        if (amps[0] < f0_target) amps[0] = f0_target;
        if (amps[1] < f1_target) amps[1] = f1_target;
    }
}

/* ===== ФРИКАТИВЫ ===== */
typedef struct { int16_t f_q8; int16_t q_q8; uint8_t mode; uint16_t gain; } fric_t;
static const fric_t FR_S  = {360, 180, 0, 480};
static const fric_t FR_SH = {250, 110, 1, 1024};

/* ===== ФОНЕМЫ ===== */
enum { A,O,U,E,I,Y,M,N,L,R,J,S,Z,SH,ZH,SC,F,V,X,P,B,T,D,K,G,C,CH,PAU,NPH };
typedef struct { uint8_t type, voice; uint16_t dur; const fric_t *fric; const fmt_t *fm; } phone_t;
static phone_t PH[NPH];
static void phones_init(void) {
    phone_t d[NPH] = {
        {0,1,200,0,FM_A},{0,1,200,0,FM_O},{0,1,200,0,FM_A},{0,1,200,0,FM_A},{0,1,200,0,FM_A},{0,1,200,0,FM_A},
        {1,1,150,0,FM_A},{1,1,130,0,FM_A},{1,1,130,0,FM_A},{1,1,140,0,FM_A},{1,1,80,0,FM_A},
        {2,0,110,&FR_S,0},{2,1,100,0,FM_A},{2,0,120,&FR_SH,0},{2,1,110,0,FM_A},{2,0,130,&FR_S,0},{2,0,90,&FR_S,0},{2,1,85,0,FM_A},{2,0,95,&FR_S,0},
        {3,0,80,&FR_S,0},{3,1,75,&FR_S,FM_A},{3,0,80,&FR_S,0},{3,1,75,&FR_S,FM_A},{3,0,85,&FR_S,0},{3,1,80,&FR_S,FM_A},
        {4,0,120,&FR_S,0},{4,0,120,&FR_SH,0},
        {5,0,200,0,0}
    };
    for (int i = 0; i < NPH; i++) PH[i] = d[i];
}

/* ===== ph_t ===== */
typedef struct { uint8_t id, soft, stress, smooth; uint16_t f0; uint8_t gain; uint16_t dur_ms; } ph_t;
static ph_t seq[MAX_PH];
static int nseq = 0;

/* ===== РЕНДЕР ===== */
static uint32_t phase[NH];
static int32_t cur_f0_q16 = 220 << 16;
static int16_t obuf[1024];
static int olen = 0;
static FILE *outf = 0;
static uint32_t total_out = 0;

static inline void out_sample(int16_t y) { obuf[olen++] = y; total_out++; if (olen == 1024) { fwrite(obuf, 2, olen, outf); olen = 0; } }
static void out_flush(void) { if (olen) { fwrite(obuf, 2, olen, outf); olen = 0; } }

static int32_t svf_noise(int32_t f_q8, int32_t q_q8, uint8_t mode) {
    static int32_t low = 0, band = 0;
    int32_t white = ((int32_t)os_Random(0)) >> 21;
    int32_t high = white - low - ((q_q8 * band) >> 8);
    band += (f_q8 * high) >> 8;
    low  += (f_q8 * band) >> 8;
    if (mode == 0) return high;
    return band;
}

#define INC_PER_HZ ((0xFFFFFFFFu / FS) | 0)

static const uint16_t VOWEL_PHASE_INIT[6][26] = {
    {63808,65504, 3616,    0,28576,    0, 4928,64352, 47840, 4288,61408, 3904,17856,65472,24704,65472,  3712,64960,50752,62432, 1120,53344,58752, 1024,    0,    0},
    {40032,32416,    0, 8864, 4544, 2528,  160,21120, 53184,54496,64480,11808, 8096,14976, 2592,64576, 59680,28960,30400, 6368,43840,51488,53248,21376,59776,45792},
    {32736,    0, 5088, 5184,18656,58880,64544,  608,  6880, 4192, 1440, 6336,35552,53216,57184,61856, 65440,63744,  192,52896, 4160,64544, 8576, 5856,17952,17728},
    { 4864,39072,    0,   32, 4064,46304, 7520,35456,   640, 6208,64608,59712,59072,27392,61024, 6688, 65184, 2720, 1632,  768,59936, 9824,43296,    0,    0,    0},
    {37184,    0,65440, 2688,39264,64096,62976,63200, 43776,21440,43040,  800,63040, 2464,54048,52320,    32,  896,  320,65312,64128,    0,54656,64096,62112,  128},
    {65504,    0,36320,62848, 2208,63648,57984,   32,  1280, 1536,53312,15104,  256,41824, 4000,61952, 64000,    0,65248,61248, 7680,54496,23072,53216,  128,21568}
};

static void render_phone(const ph_t *q, const ph_t *prev, const ph_t *next) {
    const phone_t *p = &PH[q->id];
    const phone_t *p_prev = prev ? &PH[prev->id] : 0;
    const phone_t *p_next = next ? &PH[next->id] : 0;

    int32_t tgt_q16 = (int32_t)q->f0 << 16;
    if (!q->smooth) cur_f0_q16 = tgt_q16;

    int dur = q->dur_ms ? (int)((uint32_t)q->dur_ms * FS / 1000) : (int)((uint32_t)p->dur * FS / 1000);
    if (p->type == 0) { if (q->stress) dur = dur * 125 / 100; else dur = dur * 85 / 100; }
    if (dur < 24) dur = 24;

    int16_t sustain_lvl = 32767;
    if (q->id == PAU) sustain_lvl = 0;
    else if (p->type == 0 && !q->stress) sustain_lvl = 22000;
    else if (p->type == 1) sustain_lvl = 16000;
    else if (p->type == 2 && p->voice) sustain_lvl = 16000;

    int atk = dur/4, rel = dur/4;
    if (atk > 200) atk = 200; if (rel > 240) rel = 240;
    if (atk < 16) atk = 16; if (rel < 16) rel = 16;
    if (atk + rel > dur - 4) { atk = dur/3; rel = dur/3; }

    int16_t start_lvl = 0;
    if (p->voice && p_prev && p_prev->voice) start_lvl = 4000;
    int16_t end_lvl = 0;
    if (p->voice && p_next && p_next->voice) end_lvl = 4000;

    ept_t mpts[3] = {{(uint16_t)atk, sustain_lvl}, {(uint16_t)(dur-atk-rel), sustain_lvl}, {(uint16_t)rel, end_lvl}};
    estate_t me; env_build(&me, mpts, 3); me.a = start_lvl;

    ept_t npts[3];
    if (p->type == 3) { int hold = dur*55/100, burst = dur-hold, b_atk = burst/3+1; npts[0] = (ept_t){(uint16_t)hold, 0}; npts[1] = (ept_t){(uint16_t)b_atk, 32767}; npts[2] = (ept_t){(uint16_t)(burst-b_atk), 0}; }
    else { int natk = dur/3, nrel = dur/3; npts[0] = (ept_t){(uint16_t)natk, 32767}; npts[1] = (ept_t){(uint16_t)(dur-natk-nrel), 32767}; npts[2] = (ept_t){(uint16_t)nrel, 0}; }
    estate_t ne; env_build(&ne, npts, 3);

    int16_t current_amps[NH];
    memset(current_amps, 0, sizeof(current_amps));

    int32_t gain_q15 = ((int32_t)q->gain * 32768) / 100;
    int rel_start = dur - rel;

    fmt_t fm_own[3];
    if (p->fm) { fm_own[0] = p->fm[0]; fm_own[1] = p->fm[1]; fm_own[2] = p->fm[2]; }

    for (int s = 0; s < dur; s++) {
        if (q->smooth) cur_f0_q16 += (tgt_q16 - cur_f0_q16) >> 13;
        int32_t f0_q16 = cur_f0_q16;
        int32_t f0_hz = f0_q16 >> 16;
        if (f0_hz < 50)  { f0_hz = 50;  f0_q16 = 50 << 16; }
        if (f0_hz > 500) { f0_hz = 500; f0_q16 = 500 << 16; }
        uint32_t inc0 = ((uint32_t)(f0_q16 >> 16) * INC_PER_HZ) + (((uint32_t)(f0_q16 & 0xFFFF) * INC_PER_HZ) >> 16);
        int32_t mg = env_tick(&me);
        int32_t ng = env_tick(&ne);
        int32_t mix = 0;
        if (p->type == 3) mg = 32767;
        if ((s & 63) == 0 && p->fm) calc_amps(fm_own, current_amps, f0_hz, p->type);
        if (p->fm) {
            const uint16_t *ph_tbl = (q->id <= Y) ? VOWEL_PHASE_INIT[q->id] : VOWEL_PHASE_INIT[0];
            phase[0] += inc0;
            uint16_t base_ph16 = (uint16_t)(phase[0] >> 16);
            uint16_t cur_mult_ph = 0;
            for (int i = 0; i < 26; i++) {
                cur_mult_ph += base_ph16;
                if (current_amps[i] == 0) continue;
                uint16_t final_ph = cur_mult_ph + ph_tbl[i];
                int32_t sn = sin_q15((int16_t)final_ph);
                mix += (sn * current_amps[i]) >> 15;
            }
        }
        int32_t nz = 0;
        if (p->fric) {
            int32_t n = svf_noise(p->fric->f_q8, p->fric->q_q8, p->fric->mode);
            nz = ((n * ng) >> 15) * (int32_t)p->fric->gain >> 9;
        }
        int32_t y = mix + nz;
        y = (y * mg) >> 15;
        y = (y * gain_q15) >> 15;
        if (y >  32767) y =  32767;
        if (y < -32768) y = -32768;
        out_sample((int16_t)y);
    }
}

/* ===== ТЕСТЫ ===== */
static uint32_t g_cs = 0;
static void mix_cs(uint32_t v) { g_cs = g_cs * 31u + v; }

int main(void) {
    printf("=== mcu_synth TEST SUITE ===\n");

    printf("[T1] sin_q15\n");
    { int32_t pts[9] = {0, 4096, 8192, 12288, 16384, -8192, -16384, 32767, -32768};
      for (int i = 0; i < 9; i++) { int32_t v = sin_q15(pts[i]); printf("  in=%6d out=%6d\n", (int)pts[i], (int)v); mix_cs((uint32_t)v); } }

    printf("[T2] os_Random xorshift32\n");
    { rng_state = 0x12345678u;
      for (int i = 0; i < 8; i++) { uint32_t u = os_Random(0); printf("  r[%d] = %u\n", i, (unsigned)u); mix_cs(u); } }

    printf("[T3] env_tick smoothstep (dt=10, 0->32767->0)\n");
    { ept_t pts[3] = {{10, 0}, {10, 32767}, {10, 0}};
      estate_t e; env_build(&e, pts, 3);
      for (int i = 0; i < 35; i++) { int32_t v = env_tick(&e);
          if (i % 5 == 0) { printf("  tick%2d: lvl=%6d seg=%u acc=%u\n", i, (int)v, (unsigned)e.seg, (unsigned)e.acc); mix_cs((uint32_t)v); mix_cs(e.acc); } } }

    printf("[T4] memset\n");
    { uint32_t arr[8]; for (int i = 0; i < 8; i++) arr[i] = 0xDEADBEEFu; memset(arr, 0, sizeof(arr));
      uint32_t u = 0; for (int i = 0; i < 8; i++) u |= arr[i];
      printf("  OR(uint32[8]) = %u (expect 0)\n", (unsigned)u); mix_cs(u);
      int16_t sarr[16]; for (int i = 0; i < 16; i++) sarr[i] = -1; memset(sarr, 0, sizeof(sarr));
      int32_t ssum = 0; for (int i = 0; i < 16; i++) ssum += (int32_t)sarr[i];
      printf("  sum(int16[16]) = %d (expect 0)\n", (int)ssum); mix_cs((uint32_t)ssum);
      printf("  sizeof(uint32[8]) = %u, sizeof(int16[16]) = %u\n", (unsigned)sizeof(arr), (unsigned)sizeof(sarr));
      mix_cs((uint32_t)sizeof(arr)); mix_cs((uint32_t)sizeof(sarr)); }

    printf("[T5] struct init\n");
    { printf("  FM_A[0] f=%u bw=%u g=%u\n", (unsigned)FM_A[0].f, (unsigned)FM_A[0].bw, (unsigned)FM_A[0].g);
      printf("  FM_A[1] f=%u bw=%u g=%u\n", (unsigned)FM_A[1].f, (unsigned)FM_A[1].bw, (unsigned)FM_A[1].g);
      printf("  FM_A[2] f=%u bw=%u g=%u\n", (unsigned)FM_A[2].f, (unsigned)FM_A[2].bw, (unsigned)FM_A[2].g);
      printf("  FR_S   f_q8=%d q_q8=%d mode=%u gain=%u\n", (int)FR_S.f_q8, (int)FR_S.q_q8, (unsigned)FR_S.mode, (unsigned)FR_S.gain);
      mix_cs(FM_A[0].f); mix_cs(FM_A[1].bw); mix_cs(FM_A[2].g); mix_cs((uint32_t)FR_S.f_q8); mix_cs(FR_S.gain); }

    printf("[T6] PH init (pointers)\n");
    { phones_init();
      printf("  PH[A] type=%u voice=%u dur=%u\n", (unsigned)PH[A].type, (unsigned)PH[A].voice, (unsigned)PH[A].dur);
      printf("  PH[A] fm->f=%u bw=%u g=%u\n", (unsigned)PH[A].fm->f, (unsigned)PH[A].fm->bw, (unsigned)PH[A].fm->g);
      printf("  PH[M] type=%u fm->f=%u\n", (unsigned)PH[M].type, (unsigned)PH[M].fm->f);
      printf("  PH[S] type=%u voice=%u fric->f_q8=%d gain=%u\n", (unsigned)PH[S].type, (unsigned)PH[S].voice, (int)PH[S].fric->f_q8, (unsigned)PH[S].fric->gain);
      mix_cs(PH[A].type); mix_cs(PH[A].dur); mix_cs(PH[A].fm->f); mix_cs(PH[M].fm->f); mix_cs((uint32_t)PH[S].fric->f_q8); mix_cs(PH[S].fric->gain); }

    printf("[T7] calc_amps(FM_A, f0=220)\n");
    { int16_t amps[NH]; calc_amps(FM_A, amps, 220, 0);
      uint32_t usum = 0;
      for (int i = 0; i < 6; i++) { printf("  amp[%d]=%d\n", i, (int)amps[i]); mix_cs((uint32_t)amps[i]); }
      for (int i = 0; i < NH; i++) usum += (uint32_t)amps[i];
      printf("  sum[0..%d]=%u\n", NH-1, (unsigned)usum); mix_cs(usum); }

    printf("[T8] render_phone (A, dur_ms=10, f0=220, gain=100)\n");
    { seq[0].id = A; seq[0].soft = 0; seq[0].stress = 0; seq[0].smooth = 0;
      seq[0].f0 = 220; seq[0].gain = 100; seq[0].dur_ms = 10; nseq = 1;
      memset(phase, 0, sizeof(phase)); cur_f0_q16 = 220 << 16; total_out = 0; olen = 0;
      
      outf = fopen("test_out.wav", "wb"); 
      if (!outf) { printf("  fopen fail\n"); return 1; }
      
      // ЗАГОЛОВОК WAV
      uint32_t z32 = 0, sr = FS, br = FS * 2, fm = 16;
      uint16_t pc = 1, ch = 1, ba = 2, bi = 16;
      fwrite("RIFF", 1, 4, outf); fwrite(&z32, 4, 1, outf);
      fwrite("WAVE", 1, 4, outf); fwrite("fmt ", 1, 4, outf);
      fwrite(&fm, 4, 1, outf);    fwrite(&pc, 2, 1, outf);
      fwrite(&ch, 2, 1, outf);    fwrite(&sr, 4, 1, outf);
      fwrite(&br, 4, 1, outf);    fwrite(&ba, 2, 1, outf);
      fwrite(&bi, 2, 1, outf);    fwrite("data", 1, 4, outf); fwrite(&z32, 4, 1, outf);

      render_phone(&seq[0], 0, 0); out_flush();
      
      // ПАТЧ РАЗМЕРОВ
      uint32_t ds = total_out * 2, rs = 36 + ds;
      fseek(outf, 4, 0); fwrite(&rs, 4, 1, outf);
      fseek(outf, 40, 0); fwrite(&ds, 4, 1, outf);
      fclose(outf);

      printf("  total_out=%u\n", (unsigned)total_out);
      printf("  first5: %d %d %d %d %d\n", (int)obuf[0], (int)obuf[1], (int)obuf[2], (int)obuf[3], (int)obuf[4]);
      mix_cs(total_out); for (int i = 0; i < 5; i++) mix_cs((uint16_t)obuf[i]);
      int32_t sum = 0, peak = 0;
      for (uint32_t i = 0; i < total_out && i < 1024; i++) { int32_t s = obuf[i]; sum += s; int32_t a = s < 0 ? -s : s; if (a > peak) peak = a; }
      printf("  sum=%d peak=%d\n", (int)sum, (int)peak);
      mix_cs((uint32_t)sum); mix_cs((uint32_t)peak); }

    printf("[CS] checksum = %u\n", (unsigned)g_cs);
    printf("[END]\n");
    return 0;
}