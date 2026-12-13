/* ========================================================================= */
/* ОРИГИНАЛЬНЫЙ sin_q15                                                      */
/* ========================================================================= */
static inline int32_t sin_f04_q15(int32_t x) {
    int32_t z = (x * x) >> 12;
    int32_t res = (269 * z - 1431434762) >> 15;
    res = (res * z) >> 18;
    res = (res * x) >> 18;
    return res + x;
}
static inline int32_t cos_f04_q15(int32_t x) {
    int32_t z = (x * x) >> 12;
    int32_t res = (340 * z - 1073741824) >> 15;
    res = (res * z) >> 19;
    res = 32768 + res;
    return res - (res >> 15);
}
static inline int32_t seg_f04_q15(int32_t x) {
    int32_t res = (6599 * x + 1008296028) >> 17;
    res = (res * x - 1012739398) >> 16;
    res = (res * x - 1518505663) >> 16;
    res = (res * x + 1518532597) >> 16;
    res = (res * x +  759250286) >> 15;
    return res;
}
static inline int32_t sin_q15(int32_t value_i16) {
    int32_t k = (value_i16 + 4096) >> 13;
    int32_t x = value_i16 - (k << 13);
    int32_t s = x >> 31;
    x = (x * 205887) >> 16;
    int32_t out;
    if (k & 1) {
        if (k & 2) x = -x;
        out = seg_f04_q15(x);
    } else {
        if (k & 2) out = cos_f04_q15(x);
        else       out = sin_f04_q15(x) - s;
    }
    if (k & 4) out = -out;
    return out;
}

/* ========================================================================= */
/* ГЕНЕРАТОР ШУМА                                                            */
/* ========================================================================= */
static uint32_t rng_state = 0x12345678u;
static uint32_t os_Random(uint32_t range) {
    uint32_t x = rng_state;
    x ^= x >> 12; x ^= x << 25; x ^= x >> 27;
    rng_state = x;
    return range ? x % range : x;
}

static int32_t svf_noise(int32_t f_q8, int32_t q_q8, uint8_t mode) {
    static int32_t low = 0;
    static int32_t band = 0;

    int32_t white = ((int32_t)os_Random(0)) >> 21;

    int32_t high = white - low - ((q_q8 * band) >> 8);
    band += (f_q8 * high) >> 8;
    low  += (f_q8 * band) >> 8;

    if (mode == 0) return high;
    return band;
}

/* ========================================================================= */
/* ОГИБАЮЩИЕ                                                                 */
/* ========================================================================= */
typedef struct { 
    uint16_t dt; 
    int16_t lvl; 
} ept_t;

/* 2. Теперь объявляем состояние огибающей, используя точный тип */
typedef struct { 
    uint32_t acc, inc; 
    uint8_t seg, n; 
    const ept_t *p;  /* <--- ИСПРАВЛЕНО: было const void *p */
    int16_t a, b;    /* <--- ИСПРАВЛЕНО: было int32_t, сэкономим RAM */
} estate_t;

static void env_build(estate_t *e, const ept_t *pts, uint8_t n) {
    e->p = pts; e->n = n; e->seg = 0; e->acc = 0; e->a = 0; e->b = pts[0].lvl;
    e->inc = pts[0].dt ? (0xFFFFFFFFu / pts[0].dt) : 0xFFFFFFFFu;
}

static int32_t env_tick(estate_t *e) {
    const ept_t *pts = e->p;
    if (e->n == 1) return e->b;
    int32_t t = e->acc >> 17;
    uint32_t u2 = (t * t) >> 15;
    uint32_t u3 = (u2 * t) >> 15;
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