/**
 * ArrayHelperRules.js — Build #1.00
 * Правила сворачивания обращений к многомерным массивам arr[e0][e1][e2]
 * в вызовы __arrGet(arr, [e0, e1, e2]) и __arrSet(arr, [e0, e1, e2], val).
 */
(function (global) {
    "use strict";

    /**
     * Извлекает сбалансированный блок [...] начиная с openIdx.
     */
    function extractBracketBlock(src, openIdx) {
        let depth = 0;
        let inStr = false;
        let strCh = "";
        for (let i = openIdx; i < src.length; i++) {
            const ch = src[i];
            if (inStr) {
                if (ch === "\\") { i++; continue; }
                if (ch === strCh) inStr = false;
                continue;
            }
            if (ch === '"' || ch === "'") {
                inStr = true;
                strCh = ch;
                continue;
            }
            if (ch === "[") depth++;
            else if (ch === "]") {
                depth--;
                if (depth === 0) {
                    return {
                        start: openIdx,
                        end: i,
                        inner: src.slice(openIdx + 1, i).trim()
                    };
                }
            }
        }
        return null;
    }

    /**
     * Извлекает правую часть присваивания до ';' или ',' на верхнем уровне скобок.
     */
    function extractAssignmentRhs(src, startIdx) {
        let pDepth = 0, bDepth = 0, sDepth = 0;
        let inStr = false, strCh = "";
        let i = startIdx;

        while (i < src.length) {
            const ch = src[i];
            if (inStr) {
                if (ch === "\\") { i += 2; continue; }
                if (ch === strCh) inStr = false;
                i++;
                continue;
            }
            if (ch === '"' || ch === "'") {
                inStr = true;
                strCh = ch;
                i++;
                continue;
            }
            if (ch === "(") pDepth++;
            else if (ch === ")") {
                if (pDepth === 0) break;
                pDepth--;
            } else if (ch === "{") bDepth++;
            else if (ch === "}") {
                if (bDepth === 0) break;
                bDepth--;
            } else if (ch === "[") sDepth++;
            else if (ch === "]") {
                if (sDepth === 0) break;
                sDepth--;
            } else if ((ch === ";" || ch === ",") && pDepth === 0 && bDepth === 0 && sDepth === 0) {
                break;
            }
            i++;
        }

        return {
            expr: src.slice(startIdx, i).trim(),
            endIdx: i
        };
    }

    /**
     * Преобразует все обращения к многомерным массивам из списка ndArrayNames в коде.
     * @param {string} code - Исходный или частично транслированный код функции
     * @param {Set<string>|Array<string>} ndArrayNames - Имена многомерных массивов
     * @returns {string}
     */
    function rewriteNdArrayAccess(code, ndArrayNames) {
        const nameSet = ndArrayNames instanceof Set ? ndArrayNames : new Set(ndArrayNames || []);
        if (nameSet.size === 0) return code;

        let out = "";
        let i = 0;
        const n = code.length;
        let inStr = false, strCh = "";

        while (i < n) {
            const ch = code[i];

            // Пропуск строк и символов
            if (inStr) {
                out += ch;
                if (ch === "\\" && i + 1 < n) {
                    out += code[i + 1];
                    i += 2;
                    continue;
                }
                if (ch === strCh) inStr = false;
                i++;
                continue;
            }
            if (ch === '"' || ch === "'") {
                inStr = true;
                strCh = ch;
                out += ch;
                i++;
                continue;
            }

            // Пропуск комментариев
            if (ch === "/" && code[i + 1] === "/") {
                const nl = code.indexOf("\n", i);
                const endC = nl === -1 ? n : nl;
                out += code.slice(i, endC);
                i = endC;
                continue;
            }
            if (ch === "/" && code[i + 1] === "*") {
                const endC = code.indexOf("*/", i + 2);
                const stop = endC === -1 ? n : endC + 2;
                out += code.slice(i, stop);
                i = stop;
                continue;
            }

            // Поиск идентификатора
            if (/[A-Za-z_]/.test(ch)) {
                const idStart = i;
                while (i < n && /[A-Za-z0-9_]/.test(code[i])) i++;
                const ident = code.slice(idStart, i);

                // Проверяем, что это известный многомерный массив и за ним идёт '['
                let cursor = i;
                while (cursor < n && (code[cursor] === " " || code[cursor] === "\t")) cursor++;

                if (nameSet.has(ident) && code[cursor] === "[") {
                    const indices = [];
                    while (cursor < n && code[cursor] === "[") {
                        const blk = extractBracketBlock(code, cursor);
                        if (!blk) break;
                        // Рекурсивно обрабатываем вложенные обращения внутри индекса: a[b[i][j]][k]
                        indices.push(rewriteNdArrayAccess(blk.inner, nameSet));
                        cursor = blk.end + 1;
                        while (cursor < n && (code[cursor] === " " || code[cursor] === "\t")) cursor++;
                    }

                    if (indices.length > 0) {
                        const idxListStr = `[${indices.join(", ")}]`;

                        // Проверяем, является ли это записью: arr[i][j] = rhs или +=, -=, *=, /=, %=
                        const assignMatch = code.slice(cursor).match(/^([+\-*/%&|^]?=)(?!=)/);
                        if (assignMatch) {
                            const op = assignMatch[1];
                            const rhsStart = cursor + op.length;
                            const rhsInfo = extractAssignmentRhs(code, rhsStart);
                            const cleanRhs = rewriteNdArrayAccess(rhsInfo.expr, nameSet);

                            if (op === "=") {
                                out += `__arrSet(${ident}, ${idxListStr}, ${cleanRhs})`;
                            } else {
                                const binOp = op.slice(0, -1);
                                out += `__arrSet(${ident}, ${idxListStr}, __arrGet(${ident}, ${idxListStr}) ${binOp} (${cleanRhs}))`;
                            }
                            i = rhsInfo.endIdx;
                            continue;
                        }

                        // Иначе это чтение элемента
                        out += `__arrGet(${ident}, ${idxListStr})`;
                        i = cursor;
                        continue;
                    }
                }

                out += ident;
                continue;
            }

            out += ch;
            i++;
        }

        return out;
    }

    global.ArrayHelperRules = {
        rewriteNdArrayAccess,
        extractBracketBlock
    };

})(typeof window !== "undefined" ? window : globalThis);
