#include <stdio.h>
#include <stdint.h>
#include <string.h>

#define FS      16000
#define NH      32
#define MAX_PH  512

//typedef int64_t int64;

/* Точка подключения модулей проекта */
#include "math_dsp.c"
#include "formants.c"
#include "phonemes.c"
#include "transcribe.c"
#include "render.c"
/* ========================================================================= */
/* MAIN                                                                      */
/* ========================================================================= */
int main(void) {
    phones_init();
    memset(phase, 0, sizeof(phase));

    const char *text = "~H Привет! Загрузите модули проекта.";
    transcribe(text);

    outf = fopen("out.wav", "wb");
    if (!outf) { perror("fopen"); return 1; }

    uint32_t z32 = 0, sr = FS, br = FS * 2, fm = 16;
    uint16_t pc = 1, ch = 1, ba = 2, bi = 16;
    fwrite("RIFF", 1, 4, outf); fwrite(&z32, 4, 1, outf);
    fwrite("WAVE", 1, 4, outf); fwrite("fmt ", 1, 4, outf);
    fwrite(&fm, 4, 1, outf);    fwrite(&pc, 2, 1, outf);
    fwrite(&ch, 2, 1, outf);    fwrite(&sr, 4, 1, outf);
    fwrite(&br, 4, 1, outf);    fwrite(&ba, 2, 1, outf);
    fwrite(&bi, 2, 1, outf);    fwrite("data", 1, 4, outf); fwrite(&z32, 4, 1, outf);

    for (int i = 0; i < nseq; i++) {
        const ph_t *prev = (i > 0) ? &seq[i - 1] : 0;
        const ph_t *next = (i + 1 < nseq) ? &seq[i + 1] : 0;
        render_phone(&seq[i], prev, next);
    }
    out_flush();

    uint32_t ds = total_out * 2, rs = 36 + ds;
    fseek(outf, 4,  SEEK_SET); fwrite(&rs, 4, 1, outf);
    fseek(outf, 40, SEEK_SET); fwrite(&ds, 4, 1, outf);
    fclose(outf);



    printf("фонем: %d | отсчётов: %lu | %lu мс\n",
           nseq, (unsigned long)total_out,
           (unsigned long)(total_out / (FS / 1000)));
    return 0;
}