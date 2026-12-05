/* ========================================================================= */
/* ТРАНСКРИПЦИЯ                                                              */
/* ========================================================================= */
typedef struct {
    uint8_t id, soft, stress, smooth;
    uint16_t f0;
    uint8_t gain;
    uint16_t dur_ms;
} ph_t;

static ph_t seq[MAX_PH];
static int  nseq;
static int32_t g_f0 = 220, g_gain = 100, g_smooth = 0;

static void emit_raw(int id, int soft, int stress, uint16_t dur_ms) {
    if (nseq >= MAX_PH) return;
    seq[nseq].id=id; seq[nseq].soft=soft; seq[nseq].stress=stress; seq[nseq].smooth=g_smooth;
    seq[nseq].f0=g_f0; seq[nseq].gain=g_gain; seq[nseq].dur_ms=dur_ms;
    nseq++;
}
static void emit(int id, int soft, int stress) { emit_raw(id, soft, stress, 0); }
static void emit_pau(uint16_t dur_ms)          { emit_raw(PAU, 0, 0, dur_ms); }

static int letter(uint32_t cp) {
    if (cp >= 0x410 && cp <= 0x42F) return cp - 0x410;
    if (cp >= 0x430 && cp <= 0x44F) return cp - 0x430;
    if (cp == 0x401 || cp == 0x451) return 32;
    return -1;
}
static int is_vowel_l(int l)   { return l==0||l==5||l==32||l==8||l==14||l==19||l==27||l==29||l==30||l==31; }
static int jot_l(int l)        { return l==5||l==32||l==30||l==31; }
static int soft_vowel_l(int l) { return l==5||l==32||l==8||l==30||l==31; }
static int always_hard(int l)  { return l==6||l==24||l==22; }
static int always_soft(int l)  { return l==25||l==23||l==9; }

static int cons_id(int l) {
    switch (l) {
        case 1:return B; case 2:return V; case 3:return G; case 4:return D;
        case 6:return ZH;case 7:return Z; case 9:return J; case 10:return K;
        case 11:return L;case 12:return M;case 13:return N;case 15:return P;
        case 16:return R;case 17:return S;case 18:return T;case 20:return F;
        case 21:return X;case 22:return C;case 23:return CH;case 24:return SH;
        case 25:return SC; default: return -1;
    }
}
static int vowel_id(int l) {
    switch (l) {
        case 0:return A; case 14:return O; case 19:return U;
        case 29:return E;case 8: return I; case 27:return Y;
        case 5:return E; case 32:return O; case 30:return U; case 31:return A;
        default: return A;
    }
}

static void transcribe(const char *s) {
    int L[MAX_PH];
    int nl = 0;
    int stress[MAX_PH] = {0};
    const uint8_t *p = (const uint8_t *)s;

    while (*p) {
        uint8_t c = *p;
        uint32_t cp = 0;
        int bytes = 1;

        if (c < 0x80) { cp = c; }
        else if ((c & 0xE0) == 0xC0) { cp = ((p[0] & 0x1F) << 6) | (p[1] & 0x3F); bytes = 2; }
        else if ((c & 0xF0) == 0xE0) { cp = ((p[0] & 0x0F) << 12) | ((p[1] & 0x3F) << 6) | (p[2] & 0x3F); bytes = 3; }

        if (cp == '~') {
            p += bytes;
            if (!*p) break;
            uint8_t cc = *p;
            if      (cc >= 'A' && cc <= 'W') { g_f0 = 100 + (cc-'A')*10; g_smooth = 0; }
            else if (cc >= 'a' && cc <= 'w') { g_f0 = 100 + (cc-'a')*10; g_smooth = 1; }
            else if (cc >= '0' && cc <= '9') { g_gain = 10 + (cc-'0')*10; }
            p++;
            continue;
        }

        int l = letter(cp);
        if (l >= 0) {
            if (nl < MAX_PH) L[nl++] = l;
        } else if (cp == '\'') {
            for (int i = nl - 1; i >= 0; i--) {
                if (L[i] < 0) break;
                if (is_vowel_l(L[i])) { stress[i] = 1; break; }
            }
        } else if (cp == '.' || cp == '!' || cp == '?') {
            if (nl < MAX_PH) L[nl++] = -3;
        } else if (cp == ',' || cp == ';' || cp == ':') {
            if (nl < MAX_PH) L[nl++] = -4;
        } else if (cp == ' ' || cp == '\n' || cp == '\t' || cp == '-') {
            if (nl < MAX_PH) L[nl++] = -2;
        }
        p += bytes;
    }

    int ws = 0, hs = 0;
    for (int i = 0; i <= nl; i++) {
        int delim = (i == nl) || (L[i] < 0);
        if (delim) {
            if (!hs) for (int j = ws; j < i; j++) if (L[j] >= 0 && is_vowel_l(L[j])) { stress[j] = 1; break; }
            ws = i + 1; hs = 0;
        } else if (stress[i]) hs = 1;
    }

    int prev_cons = -1, word_start = 1, prev_vowel = 0;
    for (int i = 0; i < nl; i++) {
        int l = L[i];
        if (l == -2) { if (nseq && seq[nseq-1].id != PAU) emit_pau(40); word_start=1; prev_vowel=0; prev_cons=-1; continue; }
        if (l == -4) { emit_pau(160); word_start=1; prev_vowel=0; prev_cons=-1; continue; }
        if (l == -3) { emit_pau(180); word_start=1; prev_vowel=0; prev_cons=-1; continue; }
        if (l == 28) { if (prev_cons >= 0) seq[prev_cons].soft = 1; word_start = 0; continue; }
        if (l == 26) { word_start = 0; prev_vowel = 0; continue; }
        if (is_vowel_l(l)) {
            int vid = vowel_id(l);
            if (jot_l(l) && (word_start || prev_vowel)) emit(J, 0, 0);
            if (!stress[i] && l == 14) vid = A;
            emit(vid, 0, stress[i]);
            prev_vowel=1; prev_cons=-1; word_start=0; continue;
        }
        int cid = cons_id(l);
        if (cid < 0) { word_start = 0; continue; }
        int soft = always_soft(l) ? 1 : 0;
        if (!always_hard(l)) {
            int nx = (i + 1 < nl) ? L[i+1] : -2;
            if (nx == 26 || soft_vowel_l(nx)) soft = 1;
        }
        emit(cid, soft, 0);
        prev_cons = nseq - 1; prev_vowel = 0; word_start = 0;
    }
}