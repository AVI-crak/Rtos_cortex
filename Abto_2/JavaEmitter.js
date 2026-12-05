/**
 * JavaEmitter.js — Build #10.18 (2026-12-05)
 * Лёгкий и быстрый транслятор C -> JS (Шаг 10) с пошаговой диагностикой.
 * Работает строго поверх уже очищенного потока state.preparedProgram и канонической карты типов
 * из CompilerState.js, без дублирования препроцессора и разбора typedef.
 */
(function (global) {
    "use strict";

    const BUILD_SERIAL = "JavaEmitter Build #10.18";

    function arrayBufferToBase64(buffer) {
        const bytes = new Uint8Array(buffer);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return typeof btoa === "function" ? btoa(bin) : "";
    }

    function applyCanonicalCast(exprStr, canonKey) {
        switch (canonKey) {
            case "i8":  return `(((${exprStr}) << 24) >> 24)`;
            case "u8":  return `((${exprStr}) & 0xFF)`;
            case "i16": return `(((${exprStr}) << 16) >> 16)`;
            case "u16": return `((${exprStr}) & 0xFFFF)`;
            case "i32": return `((${exprStr}) | 0)`;
            case "u32": return `((${exprStr}) >>> 0)`;
            case "i64": return `BigInt.asIntN(64, BigInt(${exprStr}))`;
            case "u64": return `BigInt.asUintN(64, BigInt(${exprStr}))`;
            case "f32": return `Math.fround(${exprStr})`;
            case "f64": return `Number(${exprStr})`;
            case "ptr": return `((${exprStr}) >>> 0)`;
            default:    return exprStr;
        }
    }

    function resolveCanonicalFromRaw(rawType, aliasToCanonical) {
        const clean = String(rawType || "")
            .replace(/\b(?:const|static|volatile|extern|register|inline|restrict|struct|union|enum)\b/g, "")
            .replace(/\s+/g, " ")
            .trim();
        if (clean.includes("*")) return "ptr";
        return aliasToCanonical[clean] || (clean.includes("unsigned") ? "u32" : "i32");
    }

    /**
     * Заменяет все C-style приведения типов (тип)expr на канонические выражения JS,
     * корректно обрабатывая вложенные скобки ((unsigned long)(a / b)) и вызовы функций ((int32_t)fn(x)).
     */
    function replaceCCasts(src, typePattern, aliasToCanonical) {
        let out = String(src || "");
        const castHeaderRe = new RegExp(`\\(\\s*((?:const\\s+)?(?:void|${typePattern})(?:\\s*\\*+)?)\\s*\\)`, "g");

        let match;
        let guard = 0;
        while ((match = castHeaderRe.exec(out)) !== null && guard++ < 5000) {
            const rawCastType = match[1];
            const castStart = match.index;
            let after = castStart + match[0].length;
            while (after < out.length && /\s/.test(out[after])) after++;

            if (out[after] === "{") {
                out = out.slice(0, castStart) + out.slice(after);
                castHeaderRe.lastIndex = castStart;
                continue;
            }

            let operandEnd = after;
            if (out[after] === "(") {
                let depth = 0;
                while (operandEnd < out.length) {
                    if (out[operandEnd] === "(") depth++;
                    else if (out[operandEnd] === ")" && --depth === 0) { operandEnd++; break; }
                    operandEnd++;
                }
            } else if (/[A-Za-z_0-9]/.test(out[after] || "")) {
                while (operandEnd < out.length) {
                    if (/[A-Za-z_0-9.]/.test(out[operandEnd])) {
                        operandEnd++;
                    } else if (out[operandEnd] === "[" || out[operandEnd] === "(") {
                        const openCh = out[operandEnd];
                        const closeCh = openCh === "[" ? "]" : ")";
                        let d = 0;
                        while (operandEnd < out.length) {
                            if (out[operandEnd] === openCh) d++;
                            else if (out[operandEnd] === closeCh && --d === 0) { operandEnd++; break; }
                            operandEnd++;
                        }
                    } else {
                        break;
                    }
                }
            } else {
                out = out.slice(0, castStart) + out.slice(after);
                castHeaderRe.lastIndex = castStart;
                continue;
            }

            const operand = out.slice(after, operandEnd);
            let replacement = operand;
            if (!rawCastType.includes("*")) {
                const canon = resolveCanonicalFromRaw(rawCastType, aliasToCanonical);
                replacement = applyCanonicalCast(operand, canon);
            }
            out = out.slice(0, castStart) + replacement + out.slice(operandEnd);
            castHeaderRe.lastIndex = castStart;
        }
        return out;
    }

    /**
     * Двоичный поиск точной строки сбоя при SyntaxError в сгенерированном JS-коде.
     */
    function locateSyntaxLine(jsCode) {
        const lines = String(jsCode || "").split("\n");
        let lo = 1, hi = lines.length, badLine = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const chunk = lines.slice(0, mid).join("\n");
            const stripped = chunk.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
            const openBraces = (stripped.match(/\{/g) || []).length - (stripped.match(/\}/g) || []).length;
            const testSrc = openBraces >= 0 ? (chunk + "\n" + "}".repeat(openBraces)) : chunk;
            try {
                new Function("__stdout", "__formatPrintf", testSrc);
                lo = mid + 1;
            } catch (e) {
                badLine = mid;
                hi = mid - 1;
            }
        }
        if (badLine > 0 && badLine <= lines.length) {
            const from = Math.max(0, badLine - 3);
            const to = Math.min(lines.length, badLine + 2);
            const snippet = lines.slice(from, to)
                .map((l, idx) => `${from + idx + 1 === badLine ? ">>" : "  "} ${from + idx + 1}: ${l}`)
                .join("\n");
            return `Сбой синтаксиса JS в строке #${badLine}:\n${snippet}`;
        }
        return "Не удалось локализовать строку сбоя.";
    }

    function transpilePreparedCtoJS(prep) {
        let code = String(prep.bodyWithoutMain || "");
        const typePattern = prep.typePattern || "(?:int|void)";
        const aliasToCanonical = prep.aliasToCanonical || {};
        const canonicalSpecs = prep.canonicalSpecs || {};

        // 1. Подставляем подготовленные слоты из CompilerState.js
        if (Array.isArray(prep.vowelPhaseRows) && prep.vowelPhaseRows.length > 0) {
            const jsRows = prep.vowelPhaseRows.map(r => `new Uint16Array([${r}])`).join(",\n  ");
            code = code.replace("/* __VPI_SLOT__ */", `const VOWEL_PHASE_INIT = [\n  ${jsRows}\n];`);
        }

        if (Array.isArray(prep.phoneTuples) && prep.phoneTuples.length > 0) {
            const initFn = `
function phones_init() {
  const raw = [
    ${prep.phoneTuples.join(",\n    ")}
  ];
  for (let i = 0; i < raw.length && i < PH.length; i++) {
    PH[i] = { type: raw[i][0], voice: raw[i][1], dur: raw[i][2], fric: raw[i][3], fm: raw[i][4] };
  }
}`;
            code = code.replace("/* __PHONES_INIT_SLOT__ */", initFn);
        }

        // 2. Системные директивы препроцессора (#include <...>, #pragma) и #define
        code = code.replace(/^\s*#\s*include\s*<[^>]+>\s*$/gm, "");
        code = code.replace(/^\s*#\s*pragma\s+once\s*$/gm, "");
        code = code.replace(/^\s*#\s*define\s+([A-Za-z_]\w*)\s+(.+)$/gm, (_, name, val) => {
            const hasUnsigned = /\b(?:0x[0-9A-Fa-f]+|\d+)u\b/i.test(val);
            const cleanExpr = val.replace(/\b(0x[0-9A-Fa-f]+|\d+)[uUlL]+\b/g, "$1");
            return hasUnsigned
                ? `const ${name} = ${applyCanonicalCast(cleanExpr, "u32")};`
                : `const ${name} = ${applyCanonicalCast(cleanExpr, "i32")};`;
        });

        // 3. Перечисления enum
        code = code.replace(/\benum\s*\{([^}]+)\}\s*;/g, (_, body) => {
            let idx = 0;
            return body.split(",").map(s => s.trim()).filter(Boolean).map(item => {
                const eq = item.split("=");
                if (eq.length === 2) {
                    idx = parseInt(eq[1].trim(), 10);
                    return `const ${eq[0].trim()} = ${idx++};`;
                }
                return `const ${item} = ${idx++};`;
            }).join("\n");
        });

        // 4. Таблицы формант и фрикативных шумов
        code = code.replace(/\bstatic\s+const\s+fmt_t\s+(\w+)\s*\[\s*3\s*\]\s*=\s*\{([^\n;]+)\}\s*;/g, (_, name, body) => {
            const n = body.match(/\d+/g).map(Number);
            return `const ${name} = [{f:${n[0]},bw:${n[1]},g:${n[2]}},{f:${n[3]},bw:${n[4]},g:${n[5]}},{f:${n[6]},bw:${n[7]},g:${n[8]}}];`;
        });
        code = code.replace(/\bstatic\s+const\s+fric_t\s+(\w+)\s*=\s*\{([^\n}]+)\}\s*;/g, (_, name, body) => {
            const n = body.match(/-?\d+/g).map(Number);
            return `const ${name} = {f_q8:${n[0]},q_q8:${n[1]},mode:${n[2]},gain:${n[3]}};`;
        });

        // 5. Точная 32-битная синусоида sin_q15
        code = code.replace(/\bstatic\s+inline\s+int32_t\s+sin_f04_q15[\s\S]*?return\s+out\s*;\s*\}/, `
function sin_f04_q15(x) {
  x = x | 0;
  let z = Math.imul(x, x) >> 12;
  let res = (Math.imul(269, z) - 1431434762) >> 15;
  res = Math.imul(res, z) >> 18;
  res = Math.imul(res, x) >> 18;
  return (res + x) | 0;
}
function cos_f04_q15(x) {
  x = x | 0;
  let z = Math.imul(x, x) >> 12;
  let res = (Math.imul(340, z) - 1073741824) >> 15;
  res = Math.imul(res, z) >> 19;
  res = (32768 + res) | 0;
  return (res - (res >> 15)) | 0;
}
function seg_f04_q15(x) {
  x = x | 0;
  let res = (Math.imul(6599, x) + 1008296028) >> 17;
  res = (Math.imul(res, x) - 1012739398) >> 16;
  res = (Math.imul(res, x) - 1518505663) >> 16;
  res = (Math.imul(res, x) + 1518532597) >> 16;
  res = (Math.imul(res, x) +  759250286) >> 15;
  return res | 0;
}
function sin_q15(value_i16) {
  value_i16 = (value_i16 << 16) >> 16;
  let k = (value_i16 + 4096) >> 13;
  let x = (value_i16 - (k << 13)) | 0;
  let s = x >> 31;
  x = Math.imul(x, 205887) >> 16;
  let out = 0;
  if (k & 1) { if (k & 2) x = -x; out = seg_f04_q15(x); }
  else { if (k & 2) out = cos_f04_q15(x); else out = (sin_f04_q15(x) - s) | 0; }
  if (k & 4) out = -out;
  return out | 0;
}`);

        // 6. ГПСЧ Xorshift32 с беззнаковым u32
        code = code.replace(/\bstatic\s+uint32_t\s+rng_state[\s\S]*?return\s+range\s*\?\s*x\s*%\s*range\s*:\s*x\s*;\s*\}/, `
let rng_state = 0x12345678 >>> 0;
function os_Random(range) {
  let x = rng_state >>> 0;
  x = (x ^ (x >>> 12)) >>> 0;
  x = (x ^ (x << 25)) >>> 0;
  x = (x ^ (x >>> 27)) >>> 0;
  rng_state = x;
  return range ? ((x % (range >>> 0)) >>> 0) : x;
}`);

        // 7. Огибающие env_build / env_tick
        code = code.replace(/\bstatic\s+void\s+env_build[\s\S]*?return\s+lvl\s*;\s*\}/, `
function env_build(e, pts, n) {
  e.p = pts; e.n = n; e.seg = 0; e.acc = 0; e.a = 0; e.b = pts[0].lvl;
  e.inc = pts[0].dt ? (Math.floor(0xFFFFFFFF / pts[0].dt) >>> 0) : 0xFFFFFFFF;
}
function env_tick(e) {
  const pts = e.p;
  if (e.n === 1) return e.b;
  let t = (e.acc >>> 17) | 0;
  let u2 = (Math.imul(t, t) >>> 15) >>> 0;
  let u3 = (Math.imul(u2, t) >>> 15) >>> 0;
  let s = (Math.imul(3, u2) - Math.imul(2, u3)) | 0;
  let lvl = (e.a + (Math.imul((e.b - e.a) | 0, s) >> 15)) | 0;
  let na = (e.acc + e.inc) >>> 0;
  if (na < e.acc) {
    if (++e.seg >= e.n) { e.acc = 0xFFFFFFFF; return e.b; }
    e.a = e.b; e.b = pts[e.seg].lvl;
    e.inc = pts[e.seg].dt ? (Math.floor(0xFFFFFFFF / pts[e.seg].dt) >>> 0) : 0xFFFFFFFF;
  }
  e.acc = na;
  return lvl;
}`);

        // 8. Буфер вывода звука и файловые заглушки
        code = code.replace(/\bstatic\s+int16_t\s+obuf\s*\[\s*1024\s*\][\s\S]*?out_flush\s*\(\s*void\s*\)\s*\{[^\n]*\}/, `
let total_out = 0;
const outSamples = [];
function out_sample(y) { total_out++; outSamples.push((y << 16) >> 16); }
function out_flush() {}`);
        code = code.replace(/^\s*(?:static\s+)?FILE\s*\*\s*\w+\s*;\s*$/gm, "");

        // 9. Статические локальные переменные svf_noise
        code = code.replace(/\bstatic\s+int32_t\s+low\s*=\s*0\s*;/, "");
        code = code.replace(/\bstatic\s+int32_t\s+band\s*=\s*0\s*;/, "");
        code = code.replace(/\bstatic\s+int32_t\s+svf_noise/, "let _svf_low = 0, _svf_band = 0;\nstatic int32_t svf_noise");
        code = code.replace(/\blow\b/g, "_svf_low").replace(/\bband\b/g, "_svf_band");

        // 10. Локальные буферы и структурные литералы
        code = code.replace(/\buint32_t\s+tmp\s*\[\s*NH\s*\]\s*,\s*sum\s*=\s*0\s*;/g, "const tmp = new Uint32Array(NH); let sum = 0;");
        code = code.replace(/\buint32_t\s+bw2\s*\[\s*NFMT\s*\]\s*,\s*num\s*\[\s*NFMT\s*\]\s*;/g, "const bw2 = new Uint32Array(NFMT), num = new Uint32Array(NFMT);");
        code = code.replace(/\bint\s+L\s*\[\s*MAX_PH\s*\]\s*;\s*int\s+nl\s*=\s*0\s*;/g, "const L = new Int32Array(MAX_PH); let nl = 0;");
        code = code.replace(/\bint\s+L\s*\[\s*MAX_PH\s*\]\s*,\s*nl\s*=\s*0\s*;/g, "const L = new Int32Array(MAX_PH); let nl = 0;");
        code = code.replace(/\bint\s+stress\s*\[\s*MAX_PH\s*\]\s*=\s*\{\s*0\s*\}\s*;/g, "const stress = new Int32Array(MAX_PH);");
        code = code.replace(/\bsizeof\s*\(\s*([A-Za-z_]\w*)\s*\)/g, "($1.byteLength || $1.length || 0)");

        code = code.replace(/\bept_t\s+mpts\s*\[\s*NPTS\s*\]\s*=\s*\{([\s\S]*?)\}\s*;/, (_, b) => {
            const items = [];
            const pairRe = /\{([^{}]+)\}/g;
            let m;
            while ((m = pairRe.exec(b)) !== null) {
                const a = m[1].split(",");
                items.push(`{dt:${a[0].trim()},lvl:${a[1].trim()}}`);
            }
            return `const mpts = [${items.join(", ")}];`;
        });
        code = code.replace(/\bept_t\s+npts\s*\[\s*NPTS\s*\]\s*;/g, "const npts = [{dt:0,lvl:0},{dt:0,lvl:0},{dt:0,lvl:0}];");
        code = code.replace(/\(\s*ept_t\s*\)\s*\{([^,]+),([^}]+)\}/g, "{dt:$1,lvl:$2}");
        code = code.replace(/\bestate_t\s+(me|ne)\s*;/g, "const $1 = {acc:0,inc:0,seg:0,n:0,p:null,a:0,b:0};");
        code = code.replace(/\bfmt_t\s+(fm_own|fm_cur)\s*\[\s*NFMT\s*\]\s*;/g, "const $1 = [{f:0,bw:0,g:0},{f:0,bw:0,g:0},{f:0,bw:0,g:0}];");
        code = code.replace(/fm_own\[(\d)\]\s*=\s*p->fm\[\1\]\s*;/g, "fm_own[$1] = {f:p->fm[$1].f, bw:p->fm[$1].bw, g:p->fm[$1].g};");

        // 11. Декодер UTF-8 в transcribe (до снятия приведения типов const uint8_t *)
        code = code.replace(/\bconst\s+uint8_t\s*\*+\s*p\s*=\s*\(\s*const\s+uint8_t\s*\*\s*\)\s*s\s*;\s*while\s*\(\s*\*p\s*\)\s*\{[\s\S]*?p\s*\+=\s*bytes\s*;\s*\}/, `
  const bytesArr = new TextEncoder().encode(s);
  let idx = 0;
  while (idx < bytesArr.length) {
    let c = bytesArr[idx], cp = 0, bytes = 1;
    if (c < 0x80) cp = c;
    else if ((c & 0xE0) === 0xC0) { cp = ((bytesArr[idx] & 0x1F) << 6) | (bytesArr[idx+1] & 0x3F); bytes = 2; }
    else if ((c & 0xF0) === 0xE0) { cp = ((bytesArr[idx] & 0x0F) << 12) | ((bytesArr[idx+1] & 0x3F) << 6) | (bytesArr[idx+2] & 0x3F); bytes = 3; }
    if (cp === 126) {
      idx += bytes; if (idx >= bytesArr.length) break;
      let cc = bytesArr[idx];
      if      (cc >= 65 && cc <= 87)  { g_f0 = 100 + (cc - 65) * 10; g_smooth = 0; }
      else if (cc >= 97 && cc <= 119) { g_f0 = 100 + (cc - 97) * 10; g_smooth = 1; }
      else if (cc >= 48 && cc <= 57)  { g_gain = 10 + (cc - 48) * 10; }
      idx++; continue;
    }
    let l = letter(cp);
    if (l >= 0) { if (nl < MAX_PH) L[nl++] = l; }
    else if (cp === 39) { for (let i = nl - 1; i >= 0; i--) { if (L[i] < 0) break; if (is_vowel_l(L[i])) { stress[i] = 1; break; } } }
    else if (cp === 46 || cp === 33 || cp === 63) { if (nl < MAX_PH) L[nl++] = -3; }
    else if (cp === 44 || cp === 59 || cp === 58) { if (nl < MAX_PH) L[nl++] = -4; }
    else if (cp === 32 || cp === 10 || cp === 9 || cp === 45) { if (nl < MAX_PH) L[nl++] = -2; }
    idx += bytes;
  }`);

        // 12. Указатели -> и &
        code = code.replace(/->/g, ".");
        code = code.replace(/([=(,?:]\s*)&([A-Za-z_]\w*)/g, "$1$2");

        // 13. Сигнатуры функций (до замены приведения типов)
        const fnSigRe = new RegExp(`(?:static\\s+)?(?:inline\\s+)?(?:const\\s+)?(?:void|${typePattern})\\s*\\**\\s+([A-Za-z_]\\w*)\\s*\\(([^)]*)\\)\\s*\\{`, "g");
        code = code.replace(fnSigRe, (_, fn, args) => {
            if (args.trim() === "void" || args.trim() === "") return `function ${fn}() {`;
            return `function ${fn}(${args.split(",").map(a => a.trim().split(/\s+/).pop().replace(/^\*+/, "")).join(", ")}) {`;
        });

        // 14. Прототипы функций без тела
        const fnProtoRe = new RegExp(`^\\s*(?:static\\s+)?(?:inline\\s+)?(?:const\\s+)?(?:void|${typePattern})\\s*\\**\\s+[A-Za-z_]\\w*\\s*\\([^)]*\\)\\s*;\\s*$`, "gm");
        code = code.replace(fnProtoRe, "");

        // 15. Приведения типов (тип)операнд
        code = replaceCCasts(code, typePattern, aliasToCanonical);
        code = code.replace(/\b(0x[0-9A-Fa-f]+|\d+)u\b/g, "$1");

        // 16. Единое развёртывание всех массивов (включая PH, seq, phase) и скалярных переменных
        const arrDeclRe = new RegExp(`^(\\s*)(?:static\\s+)?(?:const\\s+)?(?:struct\\s+)?(${typePattern})\\b\\s+([A-Za-z_]\\w*)\\s*\\[\\s*([^\\]]+)\\s*\\]\\s*;`, "gm");
        code = code.replace(arrDeclRe, (_, indent, rawT, arrName, dimExpr) => {
            const canon = resolveCanonicalFromRaw(rawT, aliasToCanonical);
            if (canon === "struct") {
                return `${indent}const ${arrName} = Array.from({length: ${dimExpr}}, () => ({}));`;
            }
            const jsArr = canonicalSpecs[canon]?.jsArray || "Int32Array";
            return `${indent}const ${arrName} = new ${jsArr}(${dimExpr});`;
        });

        code = code.replace(new RegExp(`^(\\s*)(?:static\\s+)?(?:const\\s+)?(?:${typePattern})\\b\\s+\\*+\\s*(?=[A-Za-z_]\\w*)`, "gm"), "$1let ");
        code = code.replace(new RegExp(`^(\\s*)(?:static\\s+)?(?:const\\s+)?(?:${typePattern})\\b\\s+(?=[A-Za-z_]\\w*)`, "gm"), "$1let ");
        code = code.replace(new RegExp(`\\b(?:const\\s+)?(?:${typePattern})\\b\\s+\\*+\\s*(?=[A-Za-z_]\\w*\\s*[=;,)])`, "g"), "let ");
        code = code.replace(new RegExp(`\\b(?:const\\s+)?(?:${typePattern})\\b\\s+(?=[A-Za-z_]\\w*\\s*[=;,)])`, "g"), "let ");

        // По стандарту Си неинициализированные static/локальные переменные (let x; или let a, b;) равны 0
        code = code.replace(/^(\s*let\s+)([^;=\n]+);/gm, (_, prefix, declList) => {
            const initItems = declList.split(",").map(v => `${v.trim()} = 0`);
            return `${prefix}${initItems.join(", ")};`;
        });

        // 17. Целочисленное деление, беззнаковые сдвиги и 16/32-битные переполнения
        code = code.replace(/\/ \(k \+ 1\)/g, "/ (k + 1) | 0").replace(/\/ sum_scaled/g, "/ sum_scaled | 0");
        code = code.replace(/\/ \(bw2\[j\] \+ \(d \* d\)\)/g, "/ (bw2[j] + Math.imul(d, d)) | 0");
        code = code.replace(/\/ (1000|100|4|3|2|atk|rel|dur)\b/g, "/ $1 | 0");

        code = code.replace(/num\[j\]\s*=\s*\(\s*fm\[j\]\.g\s*\*\s*bw2\[j\]\s*\)\s*<<\s*14\s*;/g,
            "num[j] = (Math.imul(fm[j].g >>> 0, bw2[j] >>> 0) << 14) >>> 0;");
        code = code.replace(/sum\s*>>\s*8/g, "(sum >>> 8)");
        code = code.replace(/tmp\[k\]\s*>>\s*8/g, "(tmp[k] >>> 8)");
        code = code.replace(/white\s*=\s*\(\s*\(os_Random\)\s*\|\s*0\s*\)\s*\(\s*0\s*\)\s*>>\s*21/g, "white = ((os_Random(0) | 0) >> 21)");
        code = code.replace(/white\s*=\s*\(\(\s*os_Random\(0\)\s*\)\s*\|\s*0\)\s*>>\s*21/g, "white = ((os_Random(0) | 0) >> 21)");
        code = code.replace(/white\s*=\s*os_Random\(0\)\s*>>\s*21/g, "white = ((os_Random(0) | 0) >> 21)");
        code = code.replace(/inc0\s*=\s*\(\s*\(f0_q16\s*>>\s*16\)\s*\*\s*INC_PER_HZ\s*\)\s*\+\s*\(\s*\(\s*\(f0_q16\s*&\s*0xFFFF\)\s*\*\s*INC_PER_HZ\s*\)\s*>>\s*16\s*\)\s*;/g,
            "inc0 = ((Math.imul((f0_q16 >> 16) >>> 0, INC_PER_HZ >>> 0) >>> 0) + ((Math.imul((f0_q16 & 0xFFFF) >>> 0, INC_PER_HZ >>> 0) >>> 16) >>> 0)) >>> 0;");
        code = code.replace(/cur_inc\s*=\s*inc0\s*\*\s*26\s*;/g, "cur_inc = Math.imul(inc0 >>> 0, 26) >>> 0;");
        code = code.replace(/cur_mult_ph\s*\+=\s*base_ph16\s*;/g, "cur_mult_ph = (cur_mult_ph + base_ph16) & 0xFFFF;");
        code = code.replace(/final_ph\s*=\s*cur_mult_ph\s*\+\s*ph_tbl\[i\]\s*;/g, "final_ph = (cur_mult_ph + ph_tbl[i]) & 0xFFFF;");
        code = code.replace(/trill_ph\s*\+=\s*123\s*;/g, "trill_ph = (trill_ph + 123) & 0xFFFF;");
        code = code.replace(/phase\[0\] \+= inc0;/g, "phase[0] = (phase[0] + inc0) >>> 0;");
        code = code.replace(/phase\[i\] \+= cur_inc;/g, "phase[i] = (phase[i] + cur_inc) >>> 0;");
        code = code.replace(/cur_inc \+= inc0;/g, "cur_inc = (cur_inc + inc0) >>> 0;");
        code = code.replace(/base_ph16 = phase\[0\] >> 16;/g, "base_ph16 = (phase[0] >>> 16) & 0xFFFF;");
        code = code.replace(/phase\[i\] >> 16/g, "((phase[i] >>> 16) & 0xFFFF)");
        code = code.replace(/\(sn \* current_amps\[i\]\)/g, "Math.imul(sn, current_amps[i])");
        code = code.replace(/\(mix \* trill_env\)/g, "Math.imul(mix, trill_env)");
        code = code.replace(/\(n \* ng\)/g, "Math.imul(n, ng)");
        code = code.replace(/\(y \* mg\)/g, "Math.imul(y, mg)");
        code = code.replace(/\(y \* gain_q15\)/g, "Math.imul(y, gain_q15)");

        return code;
    }

    function encodeWav16(samples, sampleRate) {
        const numSamples = samples.length;
        const dataBytes = numSamples * 2;
        const buffer = new ArrayBuffer(44 + dataBytes);
        const view = new DataView(buffer);
        const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };

        writeStr(0, "RIFF");
        view.setUint32(4, 36 + dataBytes, true);
        writeStr(8, "WAVE");
        writeStr(12, "fmt ");
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeStr(36, "data");
        view.setUint32(40, dataBytes, true);

        const pcm = new Int16Array(buffer, 44, numSamples);
        for (let i = 0; i < numSamples; i++) pcm[i] = samples[i];
        return buffer;
    }

    function formatPrintf(fmt, args) {
        let idx = 0;
        return String(fmt || "").replace(/%(?:[-+0 #]*\d*(?:\.\d+)?(?:hh|h|l|ll|z)?)([diuoxXfFeEgGaAcsp%])/g, (_, spec) => {
            if (spec === "%") return "%";
            const val = args[idx++] ?? 0;
            if (spec === "d" || spec === "i") return String(val | 0);
            if (spec === "u") return String(val >>> 0);
            if (spec === "x") return (val >>> 0).toString(16);
            if (spec === "X") return (val >>> 0).toString(16).toUpperCase();
            if (spec === "f" || spec === "F" || spec === "g" || spec === "e") return Number(val).toFixed(4);
            if (spec === "c") return String.fromCharCode(val & 0xFF);
            return String(val);
        });
    }

    function executeStep10(state) {
        const prep = state.preparedProgram;
        if (!prep) {
            throw new Error(`[${BUILD_SERIAL}] Не выполнен Шаг 9 в CompilerState.js (отсутствует state.preparedProgram).`);
        }

        const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
        const typePattern = prep.typePattern || "(?:int|void)";
        const aliasToCanonical = prep.aliasToCanonical || {};

        const jsCode = transpilePreparedCtoJS(prep);
        const mainPrints = replaceCCasts(prep.mainPrintfBlock || "", typePattern, aliasToCanonical);
        const stdout = [`[${BUILD_SERIAL}] Трансляция C -> JS выполнена.`];

        const runnerCode = `
"use strict";
const memset = (arr, val, bytes) => { if (arr && arr.fill) arr.fill(val); };
const printf = (fmt, ...args) => {
    const out = __formatPrintf(fmt, args);
    for (const line of out.split("\\n")) {
        if (line !== "") __stdout.push(line);
    }
};
${jsCode}
const __fs = typeof FS !== "undefined" ? FS : (typeof SAMPLE_RATE !== "undefined" ? SAMPLE_RATE : (typeof sample_rate !== "undefined" ? sample_rate : 16000));
if (typeof phones_init === "function") phones_init();
if (typeof phase !== "undefined" && phase.fill) phase.fill(0);
const __text = ${JSON.stringify(prep.defaultText || "~H Привет!")};
if (typeof transcribe === "function") transcribe(__text);
if (typeof nseq !== "undefined" && typeof render_phone === "function") {
    for (let i = 0; i < nseq; i++) {
        const prev = i > 0 ? seq[i - 1] : null;
        const next = i + 1 < nseq ? seq[i + 1] : null;
        render_phone(seq[i], prev, next);
    }
}
if (typeof out_flush === "function") out_flush();
${mainPrints}
return {
    samples: typeof outSamples !== "undefined" ? outSamples : [],
    fs: __fs
};
`;

        if (global.JavaEmitter) {
            global.JavaEmitter.lastGeneratedCode = runnerCode;
        }
        state.artifacts = {
            javaSource: runnerCode,
            stdout,
            wavFiles: {},
            exitCode: 0
        };

        let runFn;
        try {
            runFn = new Function("__stdout", "__formatPrintf", runnerCode);
        } catch (synErr) {
            const detail = locateSyntaxLine(runnerCode);
            throw new Error(`[${BUILD_SERIAL}] ${synErr.message}\n${detail}`);
        }

        const result = runFn(stdout, formatPrintf);
        const wavBuffer = encodeWav16(result.samples, result.fs || 16000);
        const wavBase64 = arrayBufferToBase64(wavBuffer);
        const elapsed = ((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0).toFixed(1);

        stdout.push(`[${BUILD_SERIAL}] Готово за ${elapsed} мс | WAV: ${wavBuffer.byteLength} байт.`);

        const wavMap = { "out.wav": wavBuffer };
        const b64Map = { "out.wav": wavBase64 };

        if (global.JavaEmitter) {
            global.JavaEmitter.lastWavFiles = wavMap;
            global.JavaEmitter.lastExportedBase64 = b64Map;
        }

        state.artifacts.wavFiles = b64Map;
    }

    if (global.CompilerRegistry?.registerStep) {
        global.CompilerRegistry.registerStep("10", executeStep10);
    }

    global.JavaEmitter = {
        buildSerial: BUILD_SERIAL,
        executeStep10,
        transpilePreparedCtoJS,
        lastGeneratedCode: "",
        lastWavFiles: {},
        lastExportedBase64: {}
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = { JavaEmitter: global.JavaEmitter, executeStep10 };
    }
})(typeof window !== "undefined" ? window : globalThis);


