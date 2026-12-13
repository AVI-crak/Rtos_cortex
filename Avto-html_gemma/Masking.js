/**
 * Masking.js — Build #6.04
 * Часть 2: Сканер-Маскировщик.
 * Строит карту прав доступа (Uint8Array) и безопасно нормализует типы только в открытом коде.
 */
(function (global) {
    "use strict";

    const { MASK, TYPE_ALIAS_MAP } = global.CompilerState;

    /**
     * Вспомогательная функция: строит Uint8Array маску для переданного текста.
     */
    function buildRawMask(src) {
        const n = src.length;
        const mask = new Uint8Array(n);
        let i = 0;
        const stack = [];

        while (i < n) {
            const ch = src[i];
            const nextCh = src[i + 1];

            // 1. Однострочные комментарии //
            if (ch === '/' && nextCh === '/') {
                while (i < n && src[i] !== '\n') {
                    mask[i] = MASK.COMMENT;
                    i++;
                }
                continue;
            }

            // 2. Многострочные комментарии /* */
            if (ch === '/' && nextCh === '*') {
                mask[i] = MASK.COMMENT;
                if (i + 1 < n) mask[i + 1] = MASK.COMMENT;
                i += 2;
                while (i < n - 1 && !(src[i] === '*' && src[i + 1] === '/')) {
                    mask[i] = MASK.COMMENT;
                    i++;
                }
                if (i < n) {
                    mask[i] = MASK.COMMENT;
                    if (i + 1 < n) mask[i + 1] = MASK.COMMENT;
                    i += 2;
                }
                continue;
            }

            // 3. Строковые литералы "..."
            if (ch === '"') {
                mask[i] = MASK.LITERAL;
                i++;
                while (i < n) {
                    mask[i] = MASK.LITERAL;
                    if (src[i] === '\\' && i + 1 < n) {
                        mask[i + 1] = MASK.LITERAL;
                        i += 2;
                    } else if (src[i] === '"') {
                        i++;
                        break;
                    } else {
                        i++;
                    }
                }
                continue;
            }

            // 4. Символьные литералы '...'
            if (ch === "'") {
                mask[i] = MASK.LITERAL;
                i++;
                while (i < n) {
                    mask[i] = MASK.LITERAL;
                    if (src[i] === '\\' && i + 1 < n) {
                        mask[i + 1] = MASK.LITERAL;
                        i += 2;
                    } else if (src[i] === "'") {
                        i++;
                        break;
                    } else {
                        i++;
                    }
                }
                continue;
            }

            // 5. Директивы препроцессора # (в начале строки)
            if (ch === '#') {
                let k = i - 1;
                while (k >= 0 && (src[k] === ' ' || src[k] === '\t')) k--;
                if (k < 0 || src[k] === '\n' || src[k] === '\r') {
                    while (i < n && src[i] !== '\n') {
                        mask[i] = MASK.PREPROC;
                        i++;
                    }
                    continue;
                }
            }

            // 6. Скобки (уровни вложенности)
            if (ch === '{' || ch === '(' || ch === '[') {
                const level = stack.length + 1;
                stack.push({ char: ch, pos: i, level: level });
                mask[i] = Math.max(1, MASK.SCOPE - level);
                i++;
            } else if (ch === '}' || ch === ')' || ch === ']') {
                const top = stack.pop();
                const expectedOpen = ch === '}' ? '{' : ch === ')' ? '(' : '[';
                if (top && top.char === expectedOpen) {
                    mask[i] = Math.max(1, MASK.SCOPE - top.level);
                } else {
                    mask[i] = MASK.CODE;
                }
                i++;
            } else {
                mask[i] = MASK.CODE;
                i++;
            }
        }

        return mask;
    }

    /**
     * Нормализует типы только в открытых сегментах кода (не трогая строки, комменты и #).
     */
    function normalizeCodeByMask(rawCode, rawMask) {
        const sortedAliases = Object.keys(TYPE_ALIAS_MAP).sort((a, b) => b.length - a.length);
        const aliasRegexes = sortedAliases.map(alias => ({
            re: new RegExp(`\\b${alias.replace(/\s+/g, "\\s+")}\\b`, "g"),
            rep: TYPE_ALIAS_MAP[alias]
        }));

        const isProtected = (m) => (m === MASK.COMMENT || m === MASK.LITERAL || m === MASK.PREPROC);
        let result = "";
        let i = 0;
        const n = rawCode.length;

        while (i < n) {
            const protectedFlag = isProtected(rawMask[i]);
            let j = i + 1;
            while (j < n && isProtected(rawMask[j]) === protectedFlag) {
                j++;
            }

            let chunk = rawCode.slice(i, j);
            if (!protectedFlag) {
                for (let r = 0; r < aliasRegexes.length; r++) {
                    chunk = chunk.replace(aliasRegexes[r].re, aliasRegexes[r].rep);
                }
            }
            result += chunk;
            i = j;
        }

        return result;
    }

    function step01_Masking(state, rawCode) {
        const initialMask = buildRawMask(rawCode);
        const normalizedCode = normalizeCodeByMask(rawCode, initialMask);

        state.normalizedCode = normalizedCode;
        // Пересчитываем маску под итоговую длину normalizedCode
        state.mask = buildRawMask(normalizedCode);
    }

    global.CompilerState.step01_Masking = step01_Masking;

})(typeof window !== "undefined" ? window : globalThis);
