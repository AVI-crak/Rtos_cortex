/**
 * CompilerState.js — Build #6.06
 * Часть 1: Инициализация ресурсов, таблицы символов и канонических типов.
 */
(function (global) {
    "use strict";

    const MASK = {
        CODE: 0,
        SCOPE: 250,
        NESTED: 249,
        LITERAL: 251,
        PREPROC: 254,
        COMMENT: 255
    };

    const C_KEYWORDS = new Set([
        "struct", "union", "typedef", "enum",
        "const", "volatile", "unsigned", "signed", "void",
        "static", "extern", "register", "inline", "restrict",
        "if", "else", "for", "while", "do", "switch", "case", "default",
        "break", "continue", "return", "goto", "sizeof"
    ]);

    const CANONICAL_TYPES = {
        "i8":   { size: 1,  java: "byte",    js: "Int8Array" },
        "u8":   { size: 1,  java: "int",     js: "Uint8Array" },
        "i16":  { size: 2,  java: "short",   js: "Int16Array" },
        "u16":  { size: 2,  java: "char",    js: "Uint16Array" },
        "i32":  { size: 4,  java: "int",     js: "Int32Array" },
        "u32":  { size: 4,  java: "long",    js: "Uint32Array" },
        "i64":  { size: 8,  java: "long",    js: "BigInt64Array" },
        "u64":  { size: 8,  java: "long",    js: "BigUint64Array" },
        "f32":  { size: 4,  java: "float",   js: "Float32Array" },
        "f64":  { size: 8,  java: "double",  js: "Float64Array" },
        "void": { size: 0,  java: "void",    js: null },
        "ptr":  { size: 4,  java: "int",     js: "Uint32Array" }
    };

    // Полная карта всех составных и стандартных типов Си -> Канонический тип
    const TYPE_ALIAS_MAP = {
        "signed char": "i8", "unsigned char": "u8", "char": "i8", "int8_t": "i8", "uint8_t": "u8",
        "short int": "i16", "signed short int": "i16", "signed short": "i16",
        "unsigned short int": "u16", "unsigned short": "u16", "short": "i16", "int16_t": "i16", "uint16_t": "u16",
        "long long int": "i64", "signed long long int": "i64", "signed long long": "i64", "long long": "i64",
        "unsigned long long int": "u64", "unsigned long long": "u64", "int64_t": "i64", "uint64_t": "u64",
        "unsigned long int": "u32", "long unsigned int": "u32", "long unsigned": "u32", "unsigned long": "u32",
        "unsigned int": "u32", "unsigned": "u32", "size_t": "u32", "uint32_t": "u32",
        "signed long int": "i32", "signed long": "i32", "long int": "i32", "long": "i32",
        "signed int": "i32", "signed": "i32", "int": "i32", "int32_t": "i32",
        "float": "f32", "double": "f64", "long double": "f64"
    };

    function createInitialState(filesMap) {
        const sharedTypeTable = new Map();

        return {
            files: filesMap || {},
            mergedCode: "",
            normalizedCode: "",
            mask: null,

            symbols: {
                globals: new Map(),
                locals: new Map(),
                functions: new Map(),
                typedefs: new Map(),
                structs: new Map(),
                unions: new Map(),
                enums: new Map(),
                constants: new Map()
            },

            typeRegistry: sharedTypeTable,
            typeTable: sharedTypeTable,

            defines: new Map(),
            includes: new Set(),

            artifacts: {
                javaSource: "",
                stdout: [],
                wavFiles: {},
                exitCode: 0
            },

            diagnostics: []
        };
    }

    global.CompilerState = {
        createInitialState,
        MASK,
        C_KEYWORDS,
        CANONICAL_TYPES,
        TYPE_ALIAS_MAP
    };

})(typeof window !== "undefined" ? window : globalThis);
