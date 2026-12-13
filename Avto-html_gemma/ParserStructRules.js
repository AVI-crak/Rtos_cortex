/**
 * ParserStructRules.js — Build #6.06
 * Часть 3.4: Правила для структур (struct), объединений (union) и typedef.
 * Согласовано с CompilerState #6.04, ParserBaseRules #6.04 и ParserEnumRules #1.00.
 */
(function (global) {
    "use strict";

    let anonCounter = 0;

    function ensureTables(state) {
        if (!state.typeTable) state.typeTable = new Map();
        if (!state.symbols.structs) state.symbols.structs = new Map();
        if (!state.symbols.unions) state.symbols.unions = new Map();
    }

    // Разбор одного декларатора: *ptr, arr[2][3], : 4, (*fn)(...)
    function parseFieldDeclarator(parser, baseType) {
        let ptrDepth = 0;
        while (parser.match("PUNCTUATION", "*")) {
            ptrDepth++;
            parser.advance();
        }

        // Указатель на функцию: void (*on_click)(int x, int y) или int (*handlers[2])(void)
        if (parser.match("PUNCTUATION", "(")) {
            parser.advance(); // '('
            while (parser.match("PUNCTUATION", "*")) {
                ptrDepth++;
                parser.advance();
            }
            const fnNameTok = parser.currentToken;
            const fieldName = (fnNameTok && fnNameTok.kind === "IDENT") ? fnNameTok.value : `__fn_${++anonCounter}`;
            if (fnNameTok && fnNameTok.kind === "IDENT") parser.advance();

            let dimensions = [];
            if (parser.match("PUNCTUATION", "[")) {
                dimensions = global.ParserRules.parseArrayDimensions(parser);
            }
            parser.consume("PUNCTUATION", ")", "Expected ')' in function pointer declarator");

            // Пропускаем список аргументов (...)
            if (parser.match("PUNCTUATION", "(")) {
                let depth = 1;
                parser.advance();
                while (!parser.isEOF() && depth > 0) {
                    if (parser.match("PUNCTUATION", "(")) depth++;
                    else if (parser.match("PUNCTUATION", ")")) depth--;
                    parser.advance();
                }
            }
            return {
                name: fieldName,
                type: "ptr",
                baseType: baseType,
                ptrDepth: Math.max(1, ptrDepth),
                dimensions: dimensions,
                bitWidth: null
            };
        }

        // Имя поля/переменной (может отсутствовать у безымянного битового поля: unsigned int : 3;)
        let fieldName = null;
        if (parser.match("IDENT")) {
            fieldName = parser.currentToken.value;
            parser.advance();
        }

        // Размерности многомерного массива [d0][d1][d2]
        let dimensions = [];
        if (parser.match("PUNCTUATION", "[")) {
            dimensions = global.ParserRules.parseArrayDimensions(parser);
        }

        // Битовое поле (: 1)
        let bitWidth = null;
        if (parser.match("PUNCTUATION", ":")) {
            parser.advance();
            const bitsTok = parser.currentToken;
            bitWidth = bitsTok && bitsTok.kind === "NUMBER" ? parseInt(bitsTok.value, 10) : 0;
            if (bitsTok) parser.advance();
        }

        return {
            name: fieldName || `__anon_bit_${++anonCounter}`,
            isAnonymousBitfield: fieldName === null,
            type: ptrDepth > 0 ? "ptr" : baseType,
            baseType: baseType,
            ptrDepth: ptrDepth,
            dimensions: dimensions,
            bitWidth: bitWidth
        };
    }

    // Разбор тела { ... } структуры или объединения (union)
    function parseStructBody(parser, kind) {
        parser.consume("PUNCTUATION", "{", `Expected '{' in ${kind} body`);
        const fields = [];

        while (!parser.isEOF() && !parser.match("PUNCTUATION", "}")) {
            if (parser.match("PUNCTUATION", ";")) {
                parser.advance();
                continue;
            }

            // Случай 1: Вложенная структура или union
            if (parser.match("KEYWORD", "struct") || parser.match("IDENT", "struct") ||
                parser.match("KEYWORD", "union")  || parser.match("IDENT", "union")) {
                const nestedRes = parseStructOrUnion(parser, { insideStruct: true });

                if (nestedRes.isAnonymousInline) {
                    // Анонимный вложенный struct/union (C11): поднимаем его поля в родителя
                    for (const f of nestedRes.def.fields) {
                        const copy = Object.assign({}, f);
                        if (nestedRes.def.kind === "union") {
                            copy.fromAnonymousUnion = true;
                        }
                        fields.push(copy);
                    }
                } else if (nestedRes.declarators.length > 0) {
                    // Вложенный struct/union с полями: union Data { ... } u1, arr[2][3];
                    for (const decl of nestedRes.declarators) {
                        fields.push(decl);
                    }
                }
                continue;
            }

            // Случай 2: Поле с ключевым словом enum (enum Color color;)
            if (parser.match("KEYWORD", "enum") || parser.match("IDENT", "enum")) {
                parser.advance(); // пропускаем 'enum'
                if (parser.match("IDENT")) {
                    parser.advance(); // пропускаем имя тега enum
                }
                while (!parser.isEOF()) {
                    const fieldDecl = parseFieldDeclarator(parser, "i32");
                    fields.push(fieldDecl);
                    if (parser.match("PUNCTUATION", ",")) {
                        parser.advance();
                        continue;
                    }
                    if (parser.match("PUNCTUATION", ";")) {
                        parser.advance();
                        break;
                    }
                    throw new Error(`Expected ',' or ';' after enum field in ${kind}`);
                }
                continue;
            }

            // Случай 3: Обычное поле (снимаем модификаторы const/volatile/unsigned/signed)
            while (parser.currentToken && ["const", "volatile", "unsigned", "signed"].includes(parser.currentToken.value)) {
                parser.advance();
            }

            const baseTok = parser.currentToken;
            if (!baseTok) break;
            let baseType = baseTok.value;
            const knownType = parser.state.typeTable?.get(baseType);
            if (knownType && knownType.kind === "enum") {
                baseType = "i32";
            }
            parser.advance();

            // Цепочка полей через запятую: int a, *b, c[2][10];
            while (!parser.isEOF()) {
                const fieldDecl = parseFieldDeclarator(parser, baseType);
                fields.push(fieldDecl);

                if (parser.match("PUNCTUATION", ",")) {
                    parser.advance();
                    continue;
                }
                if (parser.match("PUNCTUATION", ";")) {
                    parser.advance();
                    break;
                }
                throw new Error(`Expected ',' or ';' in ${kind} field list, got '${parser.currentToken?.value}'`);
            }
        }

        parser.consume("PUNCTUATION", "}", `Expected '}' at end of ${kind}`);
        return fields;
    }

    /**
     * Главная функция разбора struct / union.
     */
    function parseStructOrUnion(parser, opts = {}) {
        ensureTables(parser.state);
        const typeTable = parser.state.typeTable;
        const kind = parser.currentToken.value; // "struct" или "union"
        parser.advance();

        // 1. Тег структуры или объединения
        let tagName = null;
        let isAnonymous = false;
        if (parser.match("IDENT")) {
            tagName = parser.currentToken.value;
            parser.advance();
        } else {
            isAnonymous = true;
            tagName = `__anon_${kind}_${++anonCounter}`;
        }

        // 2. Предварительная регистрация (для самоссылок struct List *next / union Node *next)
        let def = typeTable.get(tagName);
        if (!def) {
            def = { kind, tag: tagName, isComplete: false, size: 4, fields: [] };
            typeTable.set(tagName, def);
            if (kind === "union") {
                parser.state.symbols.unions.set(tagName, def);
            } else {
                parser.state.symbols.structs.set(tagName, def);
            }
        }

        // 3. Тело { ... }
        const hasBody = parser.match("PUNCTUATION", "{");
        if (hasBody) {
            def.fields = parseStructBody(parser, kind);
            def.isComplete = true;
        }

        // 4. Хвост после '}' (или после тега: union Value v1, arr[4][4];)
        const declarators = [];
        const isAnonymousInline = isAnonymous && hasBody && opts.insideStruct && parser.match("PUNCTUATION", ";");

        if (!parser.match("PUNCTUATION", ";")) {
            while (!parser.isEOF()) {
                const decl = parseFieldDeclarator(parser, tagName);
                declarators.push(decl);

                if (!opts.insideStruct && !opts.isTypedef && parser.state.symbols?.globals) {
                    parser.state.symbols.globals.set(decl.name, {
                        type: decl.type,
                        baseType: decl.baseType,
                        ptrDepth: decl.ptrDepth,
                        kind: "variable",
                        dimensions: decl.dimensions,
                        initialValue: null,
                        address: null
                    });
                }

                if (parser.match("PUNCTUATION", ",")) {
                    parser.advance();
                    continue;
                }
                break;
            }
        }

        if (parser.match("PUNCTUATION", ";")) {
            parser.advance();
        }

        return { tagName, def, declarators, isAnonymousInline };
    }

    // Разбор конструкции typedef struct / typedef union / typedef enum
    function parseTypedef(parser) {
        parser.advance(); // пропускаем 'typedef'

        if (parser.match("KEYWORD", "struct") || parser.match("IDENT", "struct") ||
            parser.match("KEYWORD", "union")  || parser.match("IDENT", "union")) {
            const res = parseStructOrUnion(parser, { isTypedef: true });
            ensureTables(parser.state);

            for (const aliasDecl of res.declarators) {
                const targetDef = aliasDecl.ptrDepth > 0
                    ? { kind: "ptr", target: res.tagName, size: 4 }
                    : res.def;
                parser.state.typeTable.set(aliasDecl.name, targetDef);
                if (parser.state.symbols?.typedefs) {
                    parser.state.symbols.typedefs.set(aliasDecl.name, targetDef);
                }
            }
            return res;
        }

        if (parser.match("KEYWORD", "enum") || parser.match("IDENT", "enum")) {
            if (global.ParserRules.parseTypedefEnum) {
                return global.ParserRules.parseTypedefEnum(parser);
            }
            throw new Error("ParserEnumRules.js is not loaded");
        }

        // Простой typedef базового типа: typedef unsigned int u32_custom;
        const baseType = global.ParserRules.parseBaseType(parser);
        const decl = parseFieldDeclarator(parser, baseType);
        if (parser.match("PUNCTUATION", ";")) parser.advance();

        ensureTables(parser.state);
        const simpleDef = decl.ptrDepth > 0
            ? { kind: "ptr", target: baseType, size: 4 }
            : { kind: "alias", target: baseType, size: 4 };
        parser.state.typeTable.set(decl.name, simpleDef);
        if (parser.state.symbols?.typedefs) {
            parser.state.symbols.typedefs.set(decl.name, simpleDef);
        }
        return { tagName: decl.name, def: simpleDef, declarators: [decl] };
    }

    global.ParserRules = global.ParserRules || {};
    global.ParserRules.parseStructOrUnion = parseStructOrUnion;
    global.ParserRules.parseTypedef = parseTypedef;

})(typeof window !== "undefined" ? window : globalThis);


