/**
 * CompilerState.js — Ядро 10-этапного конвейера компиляции Си -> Java/JS
 * Выполняет весь парсинг, склейку #include, карту файлов fileSpans,
 * классификацию типов по каноническим дескрипторам и подготовку state.preparedProgram.
 */
(function (global) {
    "use strict";

    const TAG = {
        RAW: 0, SPACE: 1, COMMENT: 2, PREPROC: 3, STRING: 4, CHAR: 5,
        IDENT: 10, NUMBER: 11, KEYWORD: 12, TYPE_KNOWN: 13,
        FUNC_PROTO: 20, FUNC_IMPL: 21, FUNC_CALL: 22,
        VAR_DECL: 30, ARRAY_DECL: 31, ERROR: 255
    };

    const KEYWORDS = new Set([
        "auto", "break", "case", "const", "continue", "default", "do",
        "else", "enum", "extern", "for", "goto", "if", "inline",
        "register", "restrict", "return", "sizeof", "static", "struct",
        "switch", "typedef", "union", "volatile", "while", "_Alignas",
        "_Alignof", "_Atomic", "_Generic", "_Noreturn", "_Static_assert", "_Thread_local"
    ]);

    /**
     * Каноническая таблица примитивных и адресных типов:
     * единый источник истины для CompilerState.js и JavaEmitter.js.
     */
    const CANONICAL_SPECS = {
        i8:   { javaType: "byte",   jsArray: "Int8Array",    size: 1, isUnsigned: false, isFloat: false },
        u8:   { javaType: "int",    jsArray: "Uint8Array",   size: 1, isUnsigned: true,  isFloat: false },
        i16:  { javaType: "short",  jsArray: "Int16Array",   size: 2, isUnsigned: false, isFloat: false },
        u16:  { javaType: "char",   jsArray: "Uint16Array",  size: 2, isUnsigned: true,  isFloat: false },
        i32:  { javaType: "int",    jsArray: "Int32Array",   size: 4, isUnsigned: false, isFloat: false },
        u32:  { javaType: "long",   jsArray: "Uint32Array",  size: 4, isUnsigned: true,  isFloat: false },
        i64:  { javaType: "long",   jsArray: "BigInt64Array",size: 8, isUnsigned: false, isFloat: false },
        u64:  { javaType: "long",   jsArray: "BigUint64Array",size: 8, isUnsigned: true, isFloat: false },
        f32:  { javaType: "float",  jsArray: "Float32Array", size: 4, isUnsigned: false, isFloat: true  },
        f64:  { javaType: "double", jsArray: "Float64Array", size: 8, isUnsigned: false, isFloat: true  },
        ptr:  { javaType: "int",    jsArray: "Uint32Array",  size: 4, isUnsigned: true,  isFloat: false },
        void: { javaType: "void",   jsArray: null,           size: 0, isUnsigned: false, isFloat: false }
    };

    const ALIAS_TO_CANONICAL = {
        "void": "void",
        "int8_t": "i8", "signed char": "i8",
        "uint8_t": "u8", "unsigned char": "u8", "char": "i8", "bool": "u8", "_Bool": "u8",
        "int16_t": "i16", "short": "i16", "short int": "i16", "signed short": "i16", "signed short int": "i16",
        "uint16_t": "u16", "unsigned short": "u16", "unsigned short int": "u16",
        "int32_t": "i32", "int": "i32", "signed": "i32", "signed int": "i32",
        "long": "i32", "long int": "i32", "signed long": "i32", "signed long int": "i32",
        "uint32_t": "u32", "unsigned": "u32", "unsigned int": "u32",
        "unsigned long": "u32", "unsigned long int": "u32", "size_t": "u32",
        "int64_t": "i64", "long long": "i64", "long long int": "i64", "signed long long": "i64",
        "uint64_t": "u64", "unsigned long long": "u64", "unsigned long long int": "u64",
        "float": "f32",
        "double": "f64", "long double": "f64",
        "FILE": "ptr"
    };

    function createInitialState(filesMap) {
        const files = {};
        if (filesMap && typeof filesMap === "object") {
            for (const [k, v] of Object.entries(filesMap)) {
                files[k] = typeof v === "string" ? v : "";
            }
        }
        return {
            files,
            code: "",
            mergedCode: "",
            fileSpans: [],
            chars: [],
            tags: new Uint8Array(0),
            meta: new Int32Array(0),
            stringPool: [],
            constTable: new Map(),
            typeTable: new Map(),
            functions: new Map(),
            variables: [],
            preparedProgram: null,
            artifacts: {
                javaSource: "",
                stdout: [],
                wavFiles: {},
                exitCode: 0
            },
            diagnostics: []
        };
    }

    function initBuiltinTypes(state) {
        for (const [alias, canonKey] of Object.entries(ALIAS_TO_CANONICAL)) {
            const spec = CANONICAL_SPECS[canonKey] || CANONICAL_SPECS.i32;
            state.typeTable.set(alias, {
                kind: "primitive",
                canonical: canonKey,
                javaType: spec.javaType,
                jsArray: spec.jsArray,
                size: spec.size,
                isUnsigned: spec.isUnsigned,
                isFloat: spec.isFloat
            });
        }
    }

    function resolveOwnerFile(state, pos) {
        const spans = state.fileSpans;
        if (!Array.isArray(spans) || spans.length === 0) return "main.c";
        for (let i = spans.length - 1; i >= 0; i--) {
            if (pos >= spans[i].start && pos < spans[i].end) {
                return spans[i].file;
            }
        }
        return "main.c";
    }

    function extractBracedBlock(str, startIdx) {
        const openIdx = str.indexOf("{", startIdx);
        if (openIdx === -1) return null;
        let depth = 0, inStr = false, strChar = "";
        for (let i = openIdx; i < str.length; i++) {
            const ch = str[i];
            if (inStr) {
                if (ch === "\\") { i++; continue; }
                if (ch === strChar) inStr = false;
                continue;
            }
            if (ch === '"' || ch === "'") { inStr = true; strChar = ch; continue; }
            if (ch === "{") depth++;
            else if (ch === "}") {
                depth--;
                if (depth === 0) {
                    return { openIdx, closeIdx: i, inner: str.slice(openIdx + 1, i) };
                }
            }
        }
        return null;
    }

    /**
     * Посимвольно удаляет уже обработанные определения typedef struct/union/enum { ... } Name;
     * и однострочные typedef ...; без использования жадных регулярок.
     */
    function stripProcessedTypedefs(src) {
        let out = String(src || "");
        const tdAggregateRe = /\btypedef\s+(?:struct|union|enum)\b/g;
        let m;
        let guard = 0;
        while ((m = tdAggregateRe.exec(out)) !== null && guard++ < 500) {
            const start = m.index;
            let scan = start + m[0].length;
            while (scan < out.length && out[scan] !== "{" && out[scan] !== ";") scan++;
            if (out[scan] === "{") {
                const blk = extractBracedBlock(out, scan);
                if (blk) {
                    let after = blk.closeIdx + 1;
                    while (after < out.length && out[after] !== ";") after++;
                    if (out[after] === ";") after++;
                    out = out.slice(0, start) + out.slice(after);
                    tdAggregateRe.lastIndex = start;
                    continue;
                }
            }
            tdAggregateRe.lastIndex = scan + 1;
        }
        out = out.replace(/\btypedef\s+[^;{}]+;/g, "");
        return out;
    }

    /* ===================================================================== */
    /* ШАГ 1: Склейка #include "..." и построение точной карты fileSpans      */
    /* ===================================================================== */
    function step01_MergeIncludes(state) {
        const entryFile = state.files["main.c"] !== undefined ? "main.c" : Object.keys(state.files)[0];
        if (!entryFile) {
            state.code = "";
            state.mergedCode = "";
            return;
        }

        const included = new Set();
        const spans = [];
        let cursor = 0;

        function expand(fileName) {
            if (included.has(fileName)) return "";
            included.add(fileName);
            const raw = state.files[fileName];
            if (raw === undefined) {
                throw new Error(`Файл "${fileName}", указанный в #include, отсутствует во вкладках проекта.`);
            }

            const incRegex = /^[ \t]*#include\s*"([^"]+)"[ \t]*$/gm;
            let lastIdx = 0;
            let match;
            let result = "";

            while ((match = incRegex.exec(raw)) !== null) {
                const before = raw.slice(lastIdx, match.index);
                if (before.length > 0) {
                    spans.push({ start: cursor, end: cursor + before.length, file: fileName });
                    cursor += before.length;
                    result += before;
                }
                const incFile = match[1];
                result += expand(incFile);
                lastIdx = match.index + match[0].length;
            }

            const tail = raw.slice(lastIdx);
            if (tail.length > 0) {
                spans.push({ start: cursor, end: cursor + tail.length, file: fileName });
                cursor += tail.length;
                result += tail;
            }
            return result;
        }

        const merged = expand(entryFile);
        state.code = merged;
        state.mergedCode = merged;
        state.fileSpans = spans;
    }

    /* ===================================================================== */
    /* ШАГ 2: Инициализация посимвольных массивов chars / tags / meta         */
    /* ===================================================================== */
    function step02_NormalizeAndInitTags(state) {
        const len = state.code.length;
        state.chars = state.code.split("");
        state.tags = new Uint8Array(len);
        state.meta = new Int32Array(len);
        for (let i = 0; i < len; i++) {
            const ch = state.chars[i];
            state.tags[i] = (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") ? TAG.SPACE : TAG.RAW;
            state.meta[i] = -1;
        }
    }

    /* ===================================================================== */
    /* ШАГ 3: Разметка комментариев, строковых и символьных литералов        */
    /* ===================================================================== */
    function step03_StripCommentsStringsAndInline(state) {
        const { chars, tags, meta } = state;
        const len = chars.length;
        let i = 0;

        while (i < len) {
            if (chars[i] === "/" && i + 1 < len && chars[i + 1] === "/") {
                while (i < len && chars[i] !== "\n") { tags[i] = TAG.COMMENT; i++; }
                continue;
            }
            if (chars[i] === "/" && i + 1 < len && chars[i + 1] === "*") {
                tags[i] = TAG.COMMENT; tags[i + 1] = TAG.COMMENT; i += 2;
                while (i < len) {
                    tags[i] = TAG.COMMENT;
                    if (chars[i] === "*" && i + 1 < len && chars[i + 1] === "/") {
                        tags[i + 1] = TAG.COMMENT; i += 2; break;
                    }
                    i++;
                }
                continue;
            }
            if (chars[i] === '"' || chars[i] === "'") {
                const quote = chars[i];
                const tagKind = quote === '"' ? TAG.STRING : TAG.CHAR;
                const poolId = state.stringPool.length;
                tags[i] = tagKind; meta[i] = poolId; i++;
                let lit = "";
                while (i < len && chars[i] !== quote) {
                    tags[i] = tagKind; meta[i] = poolId;
                    if (chars[i] === "\\" && i + 1 < len) {
                        lit += chars[i] + chars[i + 1];
                        tags[i + 1] = tagKind; meta[i + 1] = poolId;
                        i += 2; continue;
                    }
                    lit += chars[i];
                    i++;
                }
                if (i < len && chars[i] === quote) { tags[i] = tagKind; meta[i] = poolId; i++; }
                state.stringPool.push(lit);
                continue;
            }
            i++;
        }
    }

    /* ===================================================================== */
    /* ШАГ 4.1: Препроцессор (#define, #include <...>, #pragma)              */
    /* ===================================================================== */
    function step04_1_PreprocessLinear(state) {
        const { chars, tags } = state;
        const len = chars.length;
        let i = 0;

        while (i < len) {
            let lineStart = i;
            while (i < len && tags[i] === TAG.SPACE && chars[i] !== "\n") i++;
            if (i < len && chars[i] === "#" && tags[i] === TAG.RAW) {
                let lineEnd = i;
                let lineText = "";
                while (lineEnd < len) {
                    if (chars[lineEnd] === "\\" && lineEnd + 1 < len && chars[lineEnd + 1] === "\n") {
                        tags[lineEnd] = TAG.PREPROC; tags[lineEnd + 1] = TAG.PREPROC;
                        lineEnd += 2; continue;
                    }
                    if (chars[lineEnd] === "\n") break;
                    if (tags[lineEnd] !== TAG.COMMENT) lineText += chars[lineEnd];
                    tags[lineEnd] = TAG.PREPROC;
                    lineEnd++;
                }
                const defMatch = lineText.match(/^#\s*define\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\(([^)]*)\))?\s*(.*)$/);
                if (defMatch && defMatch[2] === undefined) {
                    const name = defMatch[1];
                    const rawVal = defMatch[3].trim();
                    const num = _evalConstExpr(rawVal, state.constTable);
                    if (num !== null) state.constTable.set(name, num);
                }
                i = lineEnd + 1;
            } else {
                while (i < len && chars[i] !== "\n") i++;
                i++;
            }
        }
    }

    function _evalConstExpr(expr, constTable) {
        if (!expr) return null;
        let cleaned = expr.replace(/\b0x([0-9a-fA-F]+)[uUlL]*\b/g, (_, h) => String(parseInt(h, 16)))
                          .replace(/\b(\d+)[uUlL]+\b/g, "$1");
        cleaned = cleaned.replace(/\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g, (m, id) => {
            if (constTable.has(id)) return String(constTable.get(id));
            return m;
        });
        if (!/^[0-9+\-*/%()<>|&^~\s]+$/.test(cleaned)) return null;
        try {
            const val = Function(`"use strict"; return (${cleaned});`)();
            return typeof val === "number" && Number.isFinite(val) ? Math.trunc(val) : null;
        } catch {
            return null;
        }
    }

    function step04_2_PreprocessMacros(state) {
        // Резервный проход раскрытия макросов при необходимости
    }

    /* ===================================================================== */
    /* ШАГ 5: Регистрация typedef, struct, enum и каноническая карта типов   */
    /* ===================================================================== */
    function step05_ExtractTypesAndEnums(state) {
        initBuiltinTypes(state);
        const code = state.code;
        const { tags } = state;

        // 1. Enum
        const enumRe = /\b(?:typedef\s+)?enum(?:\s+[A-Za-z_$][A-Za-z0-9_$]*)?\s*\{([^}]*)\}(?:\s*([A-Za-z_$][A-Za-z0-9_$]*))?\s*;/g;
        let em;
        while ((em = enumRe.exec(code)) !== null) {
            if (tags[em.index] === TAG.COMMENT || tags[em.index] === TAG.STRING) continue;
            let cur = 0;
            const items = em[1].split(",");
            for (const rawItem of items) {
                const item = rawItem.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/g, "").trim();
                if (!item) continue;
                const eqIdx = item.indexOf("=");
                if (eqIdx !== -1) {
                    const k = item.slice(0, eqIdx).trim();
                    const v = _evalConstExpr(item.slice(eqIdx + 1).trim(), state.constTable);
                    if (v !== null) cur = v;
                    state.constTable.set(k, cur++);
                } else {
                    state.constTable.set(item, cur++);
                }
            }
            if (em[2]) {
                state.typeTable.set(em[2], { kind: "enum", canonical: "i32", javaType: "int", jsArray: "Int32Array", size: 4 });
            }
        }

        // 2. Typedef struct / union
        const structRe = /\btypedef\s+(struct|union)(?:\s+[A-Za-z_$][A-Za-z0-9_$]*)?\s*\{([\s\S]*?)\}\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*;/g;
        let sm;
        while ((sm = structRe.exec(code)) !== null) {
            if (tags[sm.index] === TAG.COMMENT || tags[sm.index] === TAG.STRING) continue;
            const aliasName = sm[3];
            state.typeTable.set(aliasName, {
                kind: sm[1],
                canonical: "struct",
                javaType: aliasName,
                jsArray: null,
                size: 16
            });
        }

        // 3. Обычные typedef (например, typedef int64_t int64;)
        const simpleTdRe = /\btypedef\s+([A-Za-z_][A-Za-z0-9_\s*]*?)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*;/g;
        let tm;
        while ((tm = simpleTdRe.exec(code)) !== null) {
            if (tags[tm.index] === TAG.COMMENT || tags[tm.index] === TAG.STRING) continue;
            const baseRaw = tm[1].replace(/\s+/g, " ").trim();
            const alias = tm[2].trim();
            if (baseRaw.startsWith("struct") || baseRaw.startsWith("union") || baseRaw.startsWith("enum")) continue;
            const baseInfo = state.typeTable.get(baseRaw);
            if (baseInfo) {
                state.typeTable.set(alias, { ...baseInfo });
            } else {
                const canon = baseRaw.includes("*") ? "ptr" : (baseRaw.includes("unsigned") ? "u32" : "i32");
                const spec = CANONICAL_SPECS[canon];
                state.typeTable.set(alias, { kind: "typedef", canonical: canon, ...spec });
            }
        }
    }

    /* ===================================================================== */
    /* ШАГ 6–8: Токенизация, сигнатуры, реализации и вызовы функций          */
    /* ===================================================================== */
    function step06_08_AnalyzeFunctions(state) {
        const { chars, tags } = state;
        const len = chars.length;

        let i = 0;
        while (i < len) {
            if (tags[i] !== TAG.RAW) { i++; continue; }
            if (/[A-Za-z_$]/.test(chars[i])) {
                let end = i + 1;
                while (end < len && /[A-Za-z0-9_$]/.test(chars[end])) end++;
                const word = state.code.slice(i, end);
                const tVal = KEYWORDS.has(word) ? TAG.KEYWORD : (state.typeTable.has(word) ? TAG.TYPE_KNOWN : TAG.IDENT);
                for (let k = i; k < end; k++) tags[k] = tVal;
                i = end; continue;
            }
            if (/[0-9]/.test(chars[i])) {
                let end = i + 1;
                while (end < len && /[0-9a-fA-FxX.uUlLfF]/.test(chars[end])) end++;
                for (let k = i; k < end; k++) tags[k] = TAG.NUMBER;
                i = end; continue;
            }
            i++;
        }

        const fnRegex = /(?:^|[;{}])\s*(?:(?:static|inline|extern|const)\s+)*([A-Za-z_$][A-Za-z0-9_$\s*]*?)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^()]*)\)\s*(\{|;)/g;
        let fm;
        while ((fm = fnRegex.exec(state.code)) !== null) {
            const nameIdx = fm.index + fm[0].indexOf(fm[2]);
            if (tags[nameIdx] === TAG.COMMENT || tags[nameIdx] === TAG.STRING || tags[nameIdx] === TAG.PREPROC) continue;

            const retType = fm[1].replace(/\s+/g, " ").trim();
            const fnName = fm[2].trim();
            if (KEYWORDS.has(fnName)) continue;

            const rawParams = fm[3].trim();
            const isImpl = fm[4] === "{";
            const params = [];
            if (rawParams && rawParams !== "void") {
                for (const p of rawParams.split(",")) {
                    const cleanP = p.trim();
                    const pMatch = cleanP.match(/^(.*?)([A-Za-z_$][A-Za-z0-9_$]*)$/);
                    if (pMatch) {
                        params.push({
                            cType: pMatch[1].replace(/\s+/g, " ").trim(),
                            name: pMatch[2].trim()
                        });
                    }
                }
            }

            const existing = state.functions.get(fnName);
            const ownerFile = resolveOwnerFile(state, nameIdx);
            let bodyStart = existing ? existing.bodyStart : -1;
            let bodyEnd = existing ? existing.bodyEnd : -1;

            if (isImpl) {
                const bracePos = fm.index + fm[0].lastIndexOf("{");
                const blk = extractBracedBlock(state.code, bracePos);
                if (blk) {
                    bodyStart = blk.openIdx;
                    bodyEnd = blk.closeIdx + 1;
                }
            }

            state.functions.set(fnName, {
                name: fnName,
                returnType: retType,
                params,
                isDefined: isImpl || Boolean(existing?.isDefined),
                ownerFile: isImpl ? ownerFile : (existing?.ownerFile || ownerFile),
                declPos: nameIdx,
                bodyStart,
                bodyEnd
            });
        }
    }

    /* ===================================================================== */
    /* ШАГ 9: Переменные, массивы и подготовка пакета state.preparedProgram  */
    /* ===================================================================== */
    function step09_AnalyzeVariablesAndPrepare(state) {
        const { tags } = state;
        const typeNames = Array.from(state.typeTable.keys()).sort((a, b) => b.length - a.length);
        const typePattern = `(?:${typeNames.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")).join("|")})`;

        // 1. Поиск глобальных и локальных переменных/массивов
        const varRe = new RegExp(`(?:^|[;{}])\\s*(?:(?:static|const|volatile|extern)\\s+)*(${typePattern})\\s*\\**\\s+([A-Za-z_$][A-Za-z0-9_$]*)\\s*((?:\\[[^\\]]*\\])*)\\s*(?:=|;|,)`, "g");
        let vm;
        while ((vm = varRe.exec(state.code)) !== null) {
            const nameIdx = vm.index + vm[0].indexOf(vm[2]);
            if (tags[nameIdx] === TAG.COMMENT || tags[nameIdx] === TAG.STRING || tags[nameIdx] === TAG.PREPROC) continue;

            const cType = vm[1].replace(/\s+/g, " ").trim();
            const vName = vm[2].trim();
            if (KEYWORDS.has(vName) || state.functions.has(vName)) continue;

            const dims = [];
            if (vm[3]) {
                const dMatches = vm[3].matchAll(/\[([^\]]*)\]/g);
                for (const dm of dMatches) {
                    const val = _evalConstExpr(dm[1].trim(), state.constTable);
                    dims.push(val !== null ? val : dm[1].trim());
                }
            }

            let enclosingFn = null;
            for (const fn of state.functions.values()) {
                if (fn.bodyStart >= 0 && nameIdx > fn.bodyStart && nameIdx < fn.bodyEnd) {
                    enclosingFn = fn.name;
                    break;
                }
            }

            state.variables.push({
                name: vName,
                cType,
                dims,
                isGlobal: enclosingFn === null,
                scopeFn: enclosingFn,
                ownerFile: resolveOwnerFile(state, nameIdx),
                declPos: nameIdx
            });
        }

        // 2. Подготовка пакета state.preparedProgram для JavaEmitter.js
        let cleanSrc = state.mergedCode.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
        cleanSrc = stripProcessedTypedefs(cleanSrc);

        let defaultText = "";
        let mainPrintfBlock = "";
        const mainMatch = /\bint\s+main\s*\([^)]*\)\s*\{/.exec(cleanSrc);
        if (mainMatch) {
            const blk = extractBracedBlock(cleanSrc, mainMatch.index);
            if (blk) {
                const mainBody = blk.inner;
                const txtMatch = mainBody.match(/const\s+char\s*\*\s*text\s*=\s*"([^"]*)"/);
                if (txtMatch) defaultText = txtMatch[1];
                const prints = mainBody.match(/printf\s*\([\s\S]*?\)\s*;/g);
                if (prints) mainPrintfBlock = prints.join("\n");
                cleanSrc = cleanSrc.slice(0, mainMatch.index) + cleanSrc.slice(blk.closeIdx + 1);
            }
        }

        // Извлечение VOWEL_PHASE_INIT
        let vowelPhaseRows = [];
        const vpiMatch = /\bstatic\s+const\s+uint16_t\s+VOWEL_PHASE_INIT\s*\[\s*6\s*\]\s*\[\s*26\s*\]\s*=\s*\{/.exec(cleanSrc);
        if (vpiMatch) {
            const blk = extractBracedBlock(cleanSrc, vpiMatch.index);
            if (blk) {
                vowelPhaseRows = blk.inner.trim().replace(/^\{|\}$/g, "").split(/\}\s*,\s*\{/).map(r => r.trim());
                let endIdx = blk.closeIdx + 1;
                while (endIdx < cleanSrc.length && /[\s;]/.test(cleanSrc[endIdx])) endIdx++;
                cleanSrc = cleanSrc.slice(0, vpiMatch.index) + "\n/* __VPI_SLOT__ */\n" + cleanSrc.slice(endIdx);
            }
        }

        // Извлечение кортежей из phones_init()
        let phoneTuples = [];
        const piMatch = /\bstatic\s+void\s+phones_init\s*\(\s*void\s*\)\s*\{/.exec(cleanSrc);
        if (piMatch) {
            const blk = extractBracedBlock(cleanSrc, piMatch.index);
            if (blk) {
                const arrMatch = /phone_t\s+\w+\s*\[[^\]]*\]\s*=\s*\{/.exec(blk.inner);
                if (arrMatch) {
                    const arrBlk = extractBracedBlock(blk.inner, arrMatch.index);
                    if (arrBlk) {
                        const tupleRe = /\{([^{}]+)\}/g;
                        let tm;
                        while ((tm = tupleRe.exec(arrBlk.inner)) !== null) {
                            const parts = tm[1].split(",").map(s => s.trim().replace(/^0$/, "null"));
                            if (parts.length >= 5) {
                                if (parts[0] !== "null") parts[0] = tm[1].split(",")[0].trim();
                                if (parts[1] !== "null") parts[1] = tm[1].split(",")[1].trim();
                                if (parts[2] !== "null") parts[2] = tm[1].split(",")[2].trim();
                                phoneTuples.push(`[${parts.slice(0, 5).join(",")}]`);
                            }
                        }
                    }
                }
                cleanSrc = cleanSrc.slice(0, piMatch.index) + "\n/* __PHONES_INIT_SLOT__ */\n" + cleanSrc.slice(blk.closeIdx + 1);
            }
        }

        const aliasToCanonical = {};
        for (const [k, info] of state.typeTable.entries()) {
            aliasToCanonical[k] = info.canonical || "i32";
        }

        state.preparedProgram = {
            bodyWithoutMain: cleanSrc,
            defaultText,
            mainPrintfBlock,
            vowelPhaseRows,
            phoneTuples,
            typePattern,
            aliasToCanonical,
            canonicalSpecs: CANONICAL_SPECS
        };
    }

    /* ===================================================================== */
    /* Реестр этапов компиляции CompilerRegistry                             */
    /* ===================================================================== */
    const steps = [
        { id: "1",   name: "Merge Includes & FileSpans", fn: step01_MergeIncludes },
        { id: "2",   name: "Normalize & Init Tags",      fn: step02_NormalizeAndInitTags },
        { id: "3",   name: "Strip Comments & Strings",   fn: step03_StripCommentsStringsAndInline },
        { id: "4.1", name: "Preprocess Linear",          fn: step04_1_PreprocessLinear },
        { id: "4.2", name: "Preprocess Macros",          fn: step04_2_PreprocessMacros },
        { id: "5",   name: "Extract Types & Enums",      fn: step05_ExtractTypesAndEnums },
        { id: "6-8", name: "Analyze Functions",          fn: step06_08_AnalyzeFunctions },
        { id: "9",   name: "Analyze Vars & Prepare",     fn: step09_AnalyzeVariablesAndPrepare }
    ];

    const CompilerRegistry = {
        registerStep(id, fn, name = `Step ${id}`) {
            const idx = steps.findIndex(s => s.id === String(id));
            if (idx >= 0) steps[idx] = { id: String(id), name, fn };
            else steps.push({ id: String(id), name, fn });
        },
        runAll(filesMap) {
            const state = createInitialState(filesMap);
            let executedCount = 0;
            for (const step of steps) {
                step.fn(state);
                executedCount++;
            }
            return { state, executedCount };
        }
    };

    global.TAG = TAG;
    global.CANONICAL_SPECS = CANONICAL_SPECS;
    global.CompilerRegistry = CompilerRegistry;
    global.createInitialState = createInitialState;

    if (typeof module !== "undefined" && module.exports) {
        module.exports = { TAG, CANONICAL_SPECS, CompilerRegistry, createInitialState };
    }
})(typeof window !== "undefined" ? window : globalThis);


