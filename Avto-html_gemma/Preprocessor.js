/**
 * Preprocessor.js — Build #6.06
 * Часть 2.2: Препроцессор языка Си.
 * Обрабатывает #include (склейка файлов проекта) и многопроходное раскрытие макросов #define
 * строго в открытых сегментах кода (не затрагивая строки и комментарии).
 */
(function (global) {
    "use strict";

    const { MASK } = global.CompilerState;

    /**
     * Удаляет комментарии из строки директивы #define
     */
    function stripInlineComments(line) {
        let out = "";
        let inStr = false;
        let strCh = "";
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            const next = line[i + 1];
            if (inStr) {
                out += ch;
                if (ch === "\\" && i + 1 < line.length) {
                    out += line[i + 1];
                    i++;
                    continue;
                }
                if (ch === strCh) inStr = false;
                continue;
            }
            if (ch === '"' || ch === "'") {
                inStr = true;
                strCh = ch;
                out += ch;
                continue;
            }
            if (ch === "/" && next === "/") break;
            if (ch === "/" && next === "*") {
                const end = line.indexOf("*/", i + 2);
                if (end === -1) break;
                i = end + 1;
                continue;
            }
            out += ch;
        }
        return out.trim();
    }

    /**
     * Рекурсивная сборка #include "..." и сбор объектных макросов #define
     */
    function resolveIncludesAndDefines(fileName, state, visited) {
        const cleanName = String(fileName || "main.c").split(/[\\/]/).pop();
        if (visited.has(cleanName)) return "";
        visited.add(cleanName);

        const raw = state.files[cleanName];
        if (typeof raw !== "string") return "";

        const lines = raw.split(/\r?\n/);
        const outLines = [];

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const trimmed = line.trim();

            // 1. Локальный #include "module.c" / "header.h"
            const incMatch = trimmed.match(/^#\s*include\s+"([^"]+)"/);
            if (incMatch) {
                const targetFile = incMatch[1].split(/[\\/]/).pop();
                state.includes.add(targetFile);
                const includedText = resolveIncludesAndDefines(targetFile, state, visited);
                outLines.push(`/* --- begin include: ${targetFile} --- */`);
                outLines.push(includedText);
                outLines.push(`/* --- end include: ${targetFile} --- */`);
                continue;
            }

            // 2. Системный #include <stdio.h> и др. — оставляем закомментированным
            if (/^#\s*include\s*</.test(trimmed)) {
                outLines.push(`// ${trimmed}`);
                continue;
            }

            // 3. Объектный макрос #define NAME VALUE (без параметров в скобках сразу после имени)
            const defMatch = trimmed.match(/^#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)(?:[ \t]+(.+))?$/);
            if (defMatch && !/^#\s*define\s+[A-Za-z_][A-Za-z0-9_]*\(/.test(trimmed)) {
                const macroName = defMatch[1];
                const rawVal = defMatch[2] ? stripInlineComments(defMatch[2]) : "1";
                state.defines.set(macroName, rawVal);
                outLines.push(`// #define ${macroName} ${rawVal}`);
                continue;
            }

            // 4. Прочие директивы (#pragma, #ifndef, #endif и т.п.)
            if (trimmed.startsWith("#")) {
                outLines.push(`// ${trimmed}`);
                continue;
            }

            outLines.push(line);
        }

        return outLines.join("\n");
    }

    /**
     * Подставляет макросы #define только в открытые участки кода (вне строк и комментариев)
     */
    function expandDefinesInCode(code, definesMap) {
        if (!definesMap || definesMap.size === 0) return code;

        // Многопроходное раскрытие для вложенных макросов (например, INC_PER_HZ -> FS)
        let current = code;
        const sortedNames = Array.from(definesMap.keys()).sort((a, b) => b.length - a.length);
        const rules = sortedNames.map(name => ({
            re: new RegExp(`\\b${name}\\b`, "g"),
            replacement: `(${definesMap.get(name)})`
        }));

        for (let pass = 0; pass < 5; pass++) {
            let changed = false;
            let result = "";
            let i = 0;
            const n = current.length;

            while (i < n) {
                const ch = current[i];
                const next = current[i + 1];

                // Пропуск //
                if (ch === "/" && next === "/") {
                    const nl = current.indexOf("\n", i);
                    const end = nl === -1 ? n : nl;
                    result += current.slice(i, end);
                    i = end;
                    continue;
                }

                // Пропуск /* */
                if (ch === "/" && next === "*") {
                    const end = current.indexOf("*/", i + 2);
                    const stop = end === -1 ? n : end + 2;
                    result += current.slice(i, stop);
                    i = stop;
                    continue;
                }

                // Пропуск строк "..." и символов '...'
                if (ch === '"' || ch === "'") {
                    const start = i++;
                    while (i < n) {
                        if (current[i] === "\\") { i += 2; continue; }
                        if (current[i] === ch) { i++; break; }
                        i++;
                    }
                    result += current.slice(start, i);
                    continue;
                }

                // Собираем непрерывный сегмент открытого кода
                const segStart = i;
                while (i < n) {
                    const c = current[i];
                    const nx = current[i + 1];
                    if (c === '"' || c === "'" || (c === "/" && (nx === "/" || nx === "*"))) break;
                    i++;
                }

                let chunk = current.slice(segStart, i);
                for (let r = 0; r < rules.length; r++) {
                    const nextChunk = chunk.replace(rules[r].re, rules[r].replacement);
                    if (nextChunk !== chunk) {
                        changed = true;
                        chunk = nextChunk;
                    }
                }
                result += chunk;
            }

            current = result;
            if (!changed) break;
        }

        return current;
    }

    /**
     * Шаг 2 конвейера: склейка #include и подстановка #define.
     */
    function step02_Preprocess(state, entryFile = "main.c") {
        if (!state.defines) state.defines = new Map();
        if (!state.includes) state.includes = new Set();
        state.defines.clear();
        state.includes.clear();

        const visited = new Set();
        const merged = resolveIncludesAndDefines(entryFile, state, visited);
        state.mergedCode = merged;

        const expanded = expandDefinesInCode(merged, state.defines);
        state.normalizedCode = expanded;

        return state;
    }

    global.CompilerState.step02_Preprocess = step02_Preprocess;

})(typeof window !== "undefined" ? window : globalThis);


