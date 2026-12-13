/**
 * JavaEmitter.js — Build #12.01 (AST-Driven Runtime & Sandbox Executor)
 * Часть 10: Генерация глобальной памяти, виртуальной файловой системы (stdio.h / string.h),
 * поддержка нуль-терминированных UTF-8 C-строк и адресной арифметики указателей.
 */
(function (global) {
    "use strict";

    const BUILD_SERIAL = "JavaEmitter Build #12.01 (AST)";

    const TYPED_ARRAY_CTORS = {
        "i8": "Int8Array",
        "u8": "Uint8Array",
        "i16": "Int16Array",
        "u16": "Uint16Array",
        "i32": "Int32Array",
        "u32": "Uint32Array",
        "f32": "Float32Array",
        "f64": "Float64Array"
    };

    function splitTopLevelItems(rawInner) {
        const items = [];
        let pDepth = 0, bDepth = 0, sDepth = 0;
        let inStr = false, strCh = "";
        let start = 0;

        for (let i = 0; i < rawInner.length; i++) {
            const ch = rawInner[i];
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
            if (ch === "(") pDepth++;
            else if (ch === ")") pDepth--;
            else if (ch === "{") bDepth++;
            else if (ch === "}") bDepth--;
            else if (ch === "[") sDepth++;
            else if (ch === "]") sDepth--;
            else if (ch === "," && pDepth === 0 && bDepth === 0 && sDepth === 0) {
                const part = rawInner.slice(start, i).trim();
                if (part) items.push(part);
                start = i + 1;
            }
        }
        const last = rawInner.slice(start).trim();
        if (last) items.push(last);
        return items;
    }

    function unwrapBraces(raw) {
        const s = (raw || "").trim();
        if (s.startsWith("{") && s.endsWith("}")) {
            return s.slice(1, -1).trim();
        }
        return s;
    }

    function formatGlobalInitValue(info, state) {
        const rawInit = (info.initialValue || "").trim();
        const dims = Array.isArray(info.dimensions) ? info.dimensions : [];
        const baseType = info.baseType || info.type || "i32";
        const typeEntry = state.typeTable ? state.typeTable.get(baseType) : null;
        const isStruct = typeEntry && (typeEntry.kind === "struct" || typeEntry.kind === "union");

        if (dims.length > 0) {
            if (dims.length > 1) {
                const ctor = isStruct ? "Array" : (TYPED_ARRAY_CTORS[baseType] || "Int32Array");
                const factory = isStruct ? `, () => __compoundLit("${baseType}", [])` : "";
                const allocCall = `__allocNdArray(${ctor}, [${dims.join(", ")}], "${info.name}"${factory})`;

                if (rawInit.startsWith("{")) {
                    const flatNums = rawInit
                        .replace(/[{}]/g, " ")
                        .split(",")
                        .map(s => s.trim())
                        .filter(Boolean);
                    return `__fillTypedArray(${allocCall}, [${flatNums.join(", ")}])`;
                }
                return allocCall;
            }

            const len = Math.max(1, Number(dims[0]) || 1);
            if (isStruct) {
                const items = [];
                if (rawInit.startsWith("{")) {
                    const rows = splitTopLevelItems(unwrapBraces(rawInit));
                    for (const row of rows) {
                        const vals = splitTopLevelItems(unwrapBraces(row)).map(v => v.replace(/^&/, ""));
                        items.push(`__compoundLit("${baseType}", [${vals.join(", ")}])`);
                    }
                }
                return `__initStructArray("${baseType}", ${len}, [${items.join(", ")}])`;
            }

            const ctor = info.ptrDepth > 0 ? "Array" : (TYPED_ARRAY_CTORS[baseType] || "Int32Array");
            if (rawInit.startsWith("{")) {
                const vals = splitTopLevelItems(unwrapBraces(rawInit)).map(v => v.replace(/^&/, ""));
                return `__fillTypedArray(new ${ctor}(${len}), [${vals.join(", ")}])`;
            }
            return `new ${ctor}(${len})`;
        }

        if (isStruct && (info.ptrDepth || 0) === 0) {
            if (rawInit.startsWith("{")) {
                const vals = splitTopLevelItems(unwrapBraces(rawInit)).map(v => v.replace(/^&/, ""));
                return `__compoundLit("${baseType}", [${vals.join(", ")}])`;
            }
            return `__compoundLit("${baseType}", [])`;
        }

        if (!rawInit) {
            return (info.ptrDepth || 0) > 0 ? "null" : "0";
        }
        const cleanScalar = rawInit.replace(/^&/, "").replace(/(\b0x[0-9a-fA-F]+|\b\d+)[uUlL]+\b/g, "$1");
        if ((info.ptrDepth || 0) > 0) return cleanScalar;
        return `__ovf(${cleanScalar}, "${info.type}")`;
    }

    function buildRuntimeHeader(state) {
        const structDefsObj = {};
        if (state.typeTable) {
            for (const [key, def] of state.typeTable.entries()) {
                if (def && (def.kind === "struct" || def.kind === "union")) {
                    structDefsObj[key] = {
                        kind: def.kind,
                        size: def.size || 4,
                        fields: (def.fields || []).map(f => ({
                            name: f.name,
                            type: f.type,
                            baseType: f.baseType,
                            ptrDepth: f.ptrDepth || 0,
                            dimensions: f.dimensions || []
                        }))
                    };
                }
            }
        }

        const arrayRuntimeCode = (global.ArrayRuntime && typeof global.ArrayRuntime.getRuntimeSnippet === "function")
            ? global.ArrayRuntime.getRuntimeSnippet()
            : "";

        return `
"use strict";
const __statics = {};
const __files = {};
const __structDefs = ${JSON.stringify(structDefsObj)};
const __utf8Enc = new TextEncoder();
const __utf8Dec = new TextDecoder("utf-8");

// Создаёт нуль-терминированный массив байтов UTF-8 (const char * / const uint8_t *)
const __cstr = (s) => {
    const str = String(s ?? "");
    const encoded = __utf8Enc.encode(str);
    const buf = new Uint8Array(encoded.length + 1);
    buf.set(encoded, 0);
    buf[encoded.length] = 0;
    return buf;
};

// Преобразует C-строку (Uint8Array до '\\0' или JS-строку) обратно в обычную строку JS
const __readCStr = (ptr) => {
    if (typeof ptr === "string") return ptr;
    if (!ptr) return "";
    if (ptr instanceof Uint8Array || ptr instanceof Int8Array) {
        let end = 0;
        while (end < ptr.length && ptr[end] !== 0) end++;
        return __utf8Dec.decode(new Uint8Array(ptr.buffer, ptr.byteOffset, end));
    }
    return String(ptr);
};

// Адресная арифметика указателей (p + offset) поверх TypedArray / Array
const __ptrAdd = (ptr, offset) => {
    const off = offset | 0;
    if (!ptr || off === 0) return ptr;
    if (typeof ptr.subarray === "function") {
        return ptr.subarray(Math.max(0, off));
    }
    if (Array.isArray(ptr)) {
        return ptr.slice(Math.max(0, off));
    }
    return ptr;
};

// Постфиксный сдвиг указателя (p++ / p--)
const __ptrPostStep = (ptr, setter, step) => {
    const old = ptr;
    setter(__ptrAdd(ptr, step));
    return old;
};

// Универсальное разыменование указателя (*p и p->field)
const __deref = (p) => {
    if (!p) return 0;
    if (ArrayBuffer.isView(p) || Array.isArray(p)) {
        return p.length > 0 ? p[0] : 0;
    }
    return p;
};

const __ovf = (v, canon) => {
    if (typeof v !== "number") return v;
    switch (canon) {
        case "i8":  return ((v) << 24) >> 24;
        case "u8":  return (v) & 0xFF;
        case "i16": return ((v) << 16) >> 16;
        case "u16": return (v) & 0xFFFF;
        case "i32": return (v) | 0;
        case "u32": return (v) >>> 0;
        default:    return v;
    }
};

${arrayRuntimeCode}

const __compoundLit = (typeName, vals) => {
    const def = __structDefs[typeName];
    const obj = {};
    if (def && Array.isArray(def.fields)) {
        for (let i = 0; i < def.fields.length; i++) {
            const f = def.fields[i];
            if (vals[i] !== undefined) {
                obj[f.name] = vals[i];
            } else if (f.dimensions && f.dimensions.length > 1 && typeof __allocNdArray === "function") {
                obj[f.name] = __allocNdArray(Int32Array, f.dimensions, f.name);
            } else if (f.dimensions && f.dimensions.length === 1) {
                obj[f.name] = new Int32Array(Math.max(1, f.dimensions[0] | 0));
            } else if (__structDefs[f.baseType]) {
                obj[f.name] = __compoundLit(f.baseType, []);
            } else {
                obj[f.name] = 0;
            }
        }
    }
    return obj;
};

const __initStructArray = (typeName, len, initItems) => {
    const n = Math.max(0, len | 0);
    const arr = new Array(n);
    for (let i = 0; i < n; i++) {
        arr[i] = initItems[i] !== undefined ? initItems[i] : __compoundLit(typeName, []);
    }
    return arr;
};

const __fillTypedArray = (arr, vals) => {
    for (let i = 0; i < vals.length && i < arr.length; i++) arr[i] = vals[i];
    return arr;
};

const __sizeof = (v) => {
    if (!v) return 4;
    if (typeof v === "string" && __structDefs[v]) return __structDefs[v].size || 4;
    if (typeof v.byteLength === "number") return v.byteLength;
    if (Array.isArray(v)) return v.length * 4;
    return 4;
};

const memset = (dst, val, bytes) => {
    if (!dst) return dst;
    if (typeof dst.fill === "function") {
        const count = dst.BYTES_PER_ELEMENT ? Math.min(dst.length, Math.floor(bytes / dst.BYTES_PER_ELEMENT)) : dst.length;
        dst.fill(val, 0, count);
    }
    return dst;
};

const memcpy = (dst, src, bytes) => {
    if (!dst || !src) return dst;
    if (Array.isArray(dst) && Array.isArray(src)) {
        const n = Math.min(dst.length, src.length);
        for (let i = 0; i < n; i++) dst[i] = Object.assign({}, src[i]);
    } else if (dst.buffer && src.buffer) {
        const dView = new Uint8Array(dst.buffer, dst.byteOffset || 0, dst.byteLength);
        const sView = new Uint8Array(src.buffer, src.byteOffset || 0, Math.min(bytes, src.byteLength));
        dView.set(sView);
    }
    return dst;
};

const fopen = (name, mode) => {
    const fileName = __readCStr(name) || "out.wav";
    const f = { name: fileName, pos: 0, size: 0, buf: new Uint8Array(262144) };
    __files[f.name] = f;
    return f;
};

const fwrite = (ptr, size, count, f) => {
    if (!f || !f.buf) return 0;
    const total = (size | 0) * (count | 0);
    if (total <= 0) return 0;
    if (f.pos + total > f.buf.length) {
        const next = new Uint8Array(Math.max(f.buf.length * 2, f.pos + total + 65536));
        next.set(f.buf.subarray(0, f.size));
        f.buf = next;
    }
    if (typeof ptr === "string") {
        for (let i = 0; i < total && i < ptr.length; i++) f.buf[f.pos + i] = ptr.charCodeAt(i) & 0xFF;
    } else if (ptr && ptr.buffer) {
        const srcBytes = new Uint8Array(ptr.buffer, ptr.byteOffset || 0, Math.min(total, ptr.byteLength));
        f.buf.set(srcBytes, f.pos);
    } else if (typeof ptr === "number") {
        const tmp = new DataView(f.buf.buffer);
        if (total === 4) tmp.setUint32(f.pos, ptr >>> 0, true);
        else if (total === 2) tmp.setUint16(f.pos, ptr & 0xFFFF, true);
        else if (total === 1) f.buf[f.pos] = ptr & 0xFF;
    }
    f.pos += total;
    if (f.pos > f.size) f.size = f.pos;
    return count | 0;
};

const SEEK_SET = 0, SEEK_CUR = 1, SEEK_END = 2;
const fseek = (f, off, whence) => {
    if (!f) return -1;
    if (whence === 0) f.pos = off | 0;
    else if (whence === 1) f.pos = (f.pos + (off | 0)) | 0;
    else if (whence === 2) f.pos = (f.size + (off | 0)) | 0;
    return 0;
};
const fclose = (f) => 0;
const perror = (msg) => __stdout.push(__readCStr(msg) || "error");
const printf = (fmt, ...args) => {
    const out = __formatPrintf(__readCStr(fmt), args);
    for (const line of out.split("\\n")) {
        if (line !== "") __stdout.push(line);
    }
};
`;
    }

    function buildGlobalsHeader(state) {
        const lines = ["// === ГЛОБАЛЬНЫЕ СИМВОЛЫ, СТРУКТУРЫ И МАССИВЫ ==="];
        if (!state.symbols || !state.symbols.globals) return lines.join("\n");

        for (const [name, info] of state.symbols.globals.entries()) {
            const fullInfo = Object.assign({ name }, info);
            if (info.kind === "enum_const") {
                lines.push(`const ${name} = ${Number(info.initialValue) | 0};`);
                continue;
            }
            const initExpr = formatGlobalInitValue(fullInfo, state);
            const isArray = Array.isArray(info.dimensions) && info.dimensions.length > 0;
            const kw = isArray ? "const" : "let";
            lines.push(`${kw} ${name} = ${initExpr};`);
        }
        return lines.join("\n");
    }

    function emitAllFunctionsViaAst(state) {
        if (!global.AstJsEmitter || typeof global.AstJsEmitter.compileFunctionViaAst !== "function") {
            throw new Error(`[${BUILD_SERIAL}] Модуль AstJsEmitter.js не загружен.`);
        }

        const fnCodes = ["// === ФУНКЦИИ ПРОГРАММЫ (AST) ==="];
        if (!state.symbols || !state.symbols.functions) return fnCodes.join("\n");

        for (const [fnName, fnInfo] of state.symbols.functions.entries()) {
            if (fnInfo.isPrototype) continue;
            const jsFn = global.AstJsEmitter.compileFunctionViaAst(fnInfo, state);
            fnCodes.push(jsFn);
        }

        return fnCodes.join("\n\n");
    }

    function formatPrintf(fmt, args) {
        let argIdx = 0;
        return String(fmt || "")
            .replace(/\\n/g, "\n")
            .replace(/\\t/g, "\t")
            .replace(/%([-+0 #]*)(\d*)(\.\d+)?([hlL]*)([diuoxXfFeEgGcsp%])/g, (full, flags, width, prec, lenMod, spec) => {
                if (spec === "%") return "%";
                const val = args[argIdx++];
                let str = "";
                if (spec === "d" || spec === "i") str = String((Number(val) || 0) | 0);
                else if (spec === "u") str = String((Number(val) || 0) >>> 0);
                else if (spec === "x") str = ((Number(val) || 0) >>> 0).toString(16);
                else if (spec === "X") str = ((Number(val) || 0) >>> 0).toString(16).toUpperCase();
                else if (spec === "o") str = ((Number(val) || 0) >>> 0).toString(8);
                else if (spec === "f" || spec === "F") {
                    const p = prec ? parseInt(prec.slice(1), 10) : 6;
                    str = (Number(val) || 0).toFixed(p);
                } else if (spec === "c") str = String.fromCharCode((Number(val) || 0) & 0xFF);
                else if (spec === "s") {
                    if (val instanceof Uint8Array || val instanceof Int8Array) {
                        let end = 0;
                        while (end < val.length && val[end] !== 0) end++;
                        str = new TextDecoder("utf-8").decode(new Uint8Array(val.buffer, val.byteOffset, end));
                    } else {
                        str = String(val ?? "");
                    }
                }
                else str = String(val ?? "");

                const w = width ? parseInt(width, 10) : 0;
                if (w > str.length) {
                    const padChar = (flags.includes("0") && !flags.includes("-")) ? "0" : " ";
                    str = flags.includes("-") ? str.padEnd(w, " ") : str.padStart(w, padChar);
                }
                return str;
            });
    }

    function locateSyntaxLine(code, err) {
        const lines = code.split("\n");
        const m = String(err.stack || err.message || "").match(/<anonymous>:(\d+):(\d+)/);
        if (m) {
            const lineNo = Math.max(1, parseInt(m[1], 10) - 2);
            const from = Math.max(0, lineNo - 3);
            const to = Math.min(lines.length, lineNo + 2);
            const snippet = lines
                .slice(from, to)
                .map((l, idx) => `${from + idx + 1 === lineNo ? ">>" : "  "} ${String(from + idx + 1).padStart(4, " ")}: ${l}`)
                .join("\n");
            return `Сбой синтаксиса JS в строке #${lineNo}:\n${snippet}`;
        }
        return "";
    }

    function executeStep10(state) {
        const t0 = performance.now();

        const runtimeBlock = buildRuntimeHeader(state);
        const globalsBlock = buildGlobalsHeader(state);
        const functionsBlock = emitAllFunctionsViaAst(state);

        const runnerCode = `
${runtimeBlock}

${globalsBlock}

${functionsBlock}

if (typeof main === "function") main();

const __exported = {};
for (const [fName, fObj] of Object.entries(__files)) {
    if (/^[^\\\\/]+\\.[a-zA-Z0-9]{1,8}$/.test(fName) && fObj && fObj.size > 0) {
        const copy = new Uint8Array(fObj.size);
        copy.set(fObj.buf.subarray(0, fObj.size));
        __exported[fName] = copy.buffer;
    }
}
return { exportedFiles: __exported };
`;

        state.artifacts.javaSource = runnerCode;
        global.JavaEmitter.lastGeneratedCode = runnerCode;
        state.artifacts.stdout = [`[${BUILD_SERIAL}] AST-трансляция выполнена.`];

        let compiledFn;
        try {
            compiledFn = new Function("__stdout", "__formatPrintf", runnerCode);
        } catch (synErr) {
            const detail = locateSyntaxLine(runnerCode, synErr);
            throw new Error(`[${BUILD_SERIAL}] ${synErr.message}${detail ? "\n" + detail : ""}`);
        }

        const execRes = compiledFn(state.artifacts.stdout, formatPrintf) || {};
        const exported = execRes.exportedFiles || {};

        state.artifacts.exportedFiles = exported;
        state.artifacts.wavFiles = exported;
        global.JavaEmitter.lastExportedFiles = exported;
        global.JavaEmitter.lastWavFiles = exported;

        const dt = (performance.now() - t0).toFixed(1);
        const fileList = Object.entries(exported);
        const summary = fileList.map(([k, buf]) => `${k} (${buf.byteLength} Б)`).join(", ") || "нет";
        state.artifacts.stdout.push(`[${BUILD_SERIAL}] Готово за ${dt} мс | Файлов (*.xxx): ${fileList.length} [${summary}].`);
    }

    global.JavaEmitter = {
        executeStep10,
        lastGeneratedCode: "",
        lastExportedFiles: {},
        lastWavFiles: {}
    };

})(typeof window !== "undefined" ? window : globalThis);


