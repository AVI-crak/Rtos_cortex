/* ========================================================================= */
/* РЕНДЕР                                                                    */
/* ========================================================================= */
static uint32_t phase[NH];
static int32_t  cur_f0_q16 = 220 << 16;

static int16_t obuf[1024];
static int     olen;
static FILE   *outf;
static uint32_t total_out;

static inline void out_sample(int16_t y) {
    obuf[olen++] = y; total_out++;
    if (olen == 1024) { fwrite(obuf, 2, olen, outf); olen = 0; }
}
static void out_flush(void) { if (olen) { fwrite(obuf, 2, olen, outf); olen = 0; } }

static const uint16_t VOWEL_PHASE_INIT[6][26] = {
    {63808,65504, 3616,    0,28576,    0, 4928,64352, 47840, 4288,61408, 3904,17856,65472,24704,65472,  3712,64960,50752,62432, 1120,53344,58752, 1024,    0,    0},
    {40032,32416,    0, 8864, 4544, 2528,  160,21120, 53184,54496,64480,11808, 8096,14976, 2592,64576, 59680,28960,30400, 6368,43840,51488,53248,21376,59776,45792},
    {32736,    0, 5088, 5184,18656,58880,64544,  608,  6880, 4192, 1440, 6336,35552,53216,57184,61856, 65440,63744,  192,52896, 4160,64544, 8576, 5856,17952,17728},
    { 4864,39072,    0,   32, 4064,46304, 7520,35456,   640, 6208,64608,59712,59072,27392,61024, 6688, 65184, 2720, 1632,  768,59936, 9824,43296,    0,    0,    0},
    {37184,    0,65440, 2688,39264,64096,62976,63200, 43776,21440,43040,  800,63040, 2464,54048,52320,    32,  896,  320,65312,64128,    0,54656,64096,62112,  128},
    {65504,    0,36320,62848, 2208,63648,57984,   32,  1280, 1536,53312,15104,  256,41824, 4000,61952, 64000,    0,65248,61248, 7680,54496,23072,53216,  128,21568}
};

#define INC_PER_HZ (0xFFFFFFFFu / FS)

static void render_phone(const ph_t *q, const ph_t *prev, const ph_t *next) {
    enum { NPTS = 3, NFMT = 3 };
    const phone_t *p = &PH[q->id];
    const phone_t *p_prev = prev ? &PH[prev->id] : 0;
    const phone_t *p_next = next ? &PH[next->id] : 0;

    int32_t tgt_q16 = (int32_t)q->f0 << 16;
    if (!q->smooth) cur_f0_q16 = tgt_q16;

    int dur = q->dur_ms ? (int)((uint32_t)q->dur_ms * FS / 1000) : (int)((uint32_t)p->dur * FS / 1000);
    if (p->type == 0) {
        if (q->stress) dur = dur * 125 / 100;
        else           dur = dur * 85 / 100; 
    }
    if (dur < 24) dur = 24;

    int16_t sustain_lvl = 32767;
    if (q->id == PAU) {
        sustain_lvl = 0;
    } else if (p->type == 0 && !q->stress) {
        sustain_lvl = 22000;
    } else if (p->type == 1) {
        sustain_lvl = (q->id == R) ? 21000 : 18000; 
    } else if (p->type == 2 && p->voice) {
        sustain_lvl = 16000; 
    }

    int atk = dur / 4;
    int rel = dur / 4;
    if (atk > 200) atk = 200;
    if (rel > 240) rel = 240;
    if (atk < 16)  atk = 16;
    if (rel < 16)  rel = 16;
    
    if (atk + rel > dur - 4) {
        atk = dur / 3;
        rel = dur / 3;
    }

    if (p->type == 0 && p_prev && p_prev->type == 3) {
        atk = 32; 
    }

    int16_t start_lvl = 0;
    if (p->voice && p_prev && p_prev->voice) {
        if (p->type == 0 && p_prev->type == 0) start_lvl = 20000;
        else if (p->type == 1 || p_prev->type == 1) start_lvl = 14000; 
        else start_lvl = 4000; 
    }
    int16_t end_lvl = 0;
    if (p->voice && p_next && p_next->voice) {
        if (p->type == 0 && p_next->type == 0) end_lvl = 20000;
        else if (p->type == 1 || p_next->type == 1) end_lvl = 14000; 
        else end_lvl = 4000;
    }

    ept_t mpts[NPTS] = {
        {(uint16_t)atk, sustain_lvl},
        {(uint16_t)(dur - atk - rel), sustain_lvl},
        {(uint16_t)rel, end_lvl}
    };
    estate_t me;
    env_build(&me, mpts, NPTS);
    me.a = start_lvl;

    ept_t npts[NPTS];
    int hold_samples = 0;
    if (p->type == 3) {
        hold_samples = dur * 55 / 100;
        int burst = dur - hold_samples;
        int b_atk = (burst > 64) ? 32 : (burst / 3 + 1);
        npts[0] = (ept_t){(uint16_t)hold_samples, 0};
        npts[1] = (ept_t){(uint16_t)b_atk, 32767};
        npts[2] = (ept_t){(uint16_t)(burst - b_atk), 0};
    } else if (p->type == 4) {
        hold_samples = dur * 35 / 100;
        int rest = dur - hold_samples;
        npts[0] = (ept_t){(uint16_t)hold_samples, 0};
        npts[1] = (ept_t){(uint16_t)(rest / 3), 32767};
        npts[2] = (ept_t){(uint16_t)(rest * 2 / 3), 0};
    } else {
        int natk = (dur > 160) ? 80 : (dur / 3);
        int nrel = (dur > 120) ? 60 : (dur / 3);
        if (natk + nrel > dur) { natk = dur/3; nrel = dur/3; }
        npts[0] = (ept_t){(uint16_t)natk, 32767};
        npts[1] = (ept_t){(uint16_t)(dur - natk - nrel), 32767};
        npts[2] = (ept_t){(uint16_t)nrel, 0};
    }
    estate_t ne;
    env_build(&ne, npts, NPTS);

    int16_t current_amps[NH];
    memset(current_amps, 0, sizeof(current_amps));

    int32_t gain_q15 = ((int32_t)q->gain * 32768) / 100;
    int rel_start = dur - rel;
    uint16_t trill_ph = 0;

    fmt_t fm_own[NFMT];
    if (p->fm) {
        fm_own[0] = p->fm[0];
        fm_own[1] = p->fm[1];
        fm_own[2] = p->fm[2];
        if (q->soft && p->type >= 1) {
            fm_own[0].f = 320;
            fm_own[1].f = 2150;
        }
    }

    for (int s = 0; s < dur; s++) {
        int32_t pitch_mod = 0;
        if (p->type == 0) {
            if (q->stress) {
                pitch_mod = (s < dur / 2) ? ((4 * s / (dur / 2 + 1)) << 16) : ((4 * (dur - s) / (dur / 2 + 1)) << 16);
            } else {
                pitch_mod = -((4 * s / dur) << 16);
            }
        }

        if (q->smooth) cur_f0_q16 += (tgt_q16 - cur_f0_q16) >> 13;
        int32_t f0_q16 = cur_f0_q16 + pitch_mod;

        int32_t f0_hz = f0_q16 >> 16;
        if (f0_hz < 50)  { f0_hz = 50;  f0_q16 = 50 << 16; }
        if (f0_hz > 500) { f0_hz = 500; f0_q16 = 500 << 16; }

        uint32_t inc0 = ((uint32_t)(f0_q16 >> 16) * INC_PER_HZ) + 
                        (((uint32_t)(f0_q16 & 0xFFFFu) * INC_PER_HZ) >> 16);

        int32_t mg = env_tick(&me);
        int32_t ng = env_tick(&ne);
        int32_t mix = 0;

        if (p->type == 3 || p->type == 4) {
            mg = 32767;
        }

        if ((s & 63) == 0 && p->fm) {
            const fmt_t *fm_target = fm_own;
            int32_t blend = 32768;

            if (s < atk && p_prev && p_prev->fm) {
                fm_target = p_prev->fm;
                blend = (int32_t)s * 32768 / atk;
            } else if (s > rel_start && rel > 0 && p_next && p_next->fm) {
                fm_target = p_next->fm;
                blend = (int32_t)(dur - s) * 32768 / rel;
            }

            if (blend < 32768) {
                fmt_t fm_cur[NFMT];
                for (int j = 0; j < NFMT; j++) {
                    fm_cur[j].f  = fm_target[j].f  + (((int32_t)fm_own[j].f  - fm_target[j].f)  * blend >> 15);
                    fm_cur[j].bw = fm_target[j].bw + (((int32_t)fm_own[j].bw - fm_target[j].bw) * blend >> 15);
                    fm_cur[j].g  = fm_target[j].g  + (((int32_t)fm_own[j].g  - fm_target[j].g)  * blend >> 15);
                }
                calc_amps(fm_cur, current_amps, f0_hz, p->type);
            } else {
                calc_amps(fm_own, current_amps, f0_hz, p->type);
            }
        }

        if (p->fm) {
            // ИСПРАВЛЕНО: Для согласных используем фазу гласной "А", чтобы не было клиппинга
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

            uint32_t cur_inc = inc0 * 26u;
            for (int i = 26; i < NH; i++) {
                cur_inc += inc0;
                if (cur_inc >= 0x80000000u) break;

                phase[i] += cur_inc;
                if (current_amps[i] != 0) {
                    int32_t sn = sin_q15((int16_t)(phase[i] >> 16));
                    mix += (sn * current_amps[i]) >> 15;
                }
            }

            if (p->type == 3 && s < hold_samples) {
                mix >>= 5;
            }

            if (q->id == R) {
                trill_ph += 123;
                int32_t tr_sin = sin_q15((int16_t)trill_ph);
                int32_t trill_env = 26000 + ((tr_sin * 6000) >> 15); 
                mix = (mix * trill_env) >> 15;
            }
        }

        int32_t nz = 0;
        if (p->fric) {
            int32_t n = svf_noise(p->fric->f_q8, p->fric->q_q8, p->fric->mode);
            nz = ((n * ng) >> 15) * (int32_t)p->fric->gain >> 9;
            if (p->type == 3) {
                nz <<= 2;
            }
        }

        int32_t y = mix + nz;
        y = (y * mg) >> 15;
        y = (y * gain_q15) >> 15;

        // ИСПРАВЛЕНО: Мягкий лимитер (Soft Clipper) вместо жесткого среза
      //  if (y > 24000) y = 24000 + ((y - 24000) >> 2);
     //   else if (y < -24000) y = -24000 + ((y + 24000) >> 2);
        
        if (y >  32767) y =  32767;
        if (y < -32768) y = -32768;
        
        out_sample((int16_t)y);
    }
}