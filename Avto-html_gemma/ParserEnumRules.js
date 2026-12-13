/**
 * ParserEnumRules.js — Build #1.00
 * Отдельный модуль для разбора перечислений: enum, анонимных enum и typedef enum.
 * Вычисляет числовые значения констант и сохраняет их в таблицу символов.
 */
(function (global) {
    "use strict";

    let anonEnumCounter = 0;

    function ensureEnumTables(state) {
        if (!state.typeTable) state.typeTable = new Map();
        if (!state.symbols.enums) state.symbols.enums = new Map();
        if (!state.symbols.constants) state.symbols.constants = new Map();
    }

    /**
     * Читает константное целое число (с учётом унарного '-' или '+')
     */
    function parseEnumConstantValue(parser) {
        let sign = 1;
        if (parser.match("PUNCTUATION", "-")) {
            sign = -1;
            parser.advance();
        } else if (parser.match("PUNCTUATION", "+")) {
            parser.advance();
        }

        const tok = parser.currentToken;
        if (!tok) throw new Error("Expected constant value in enum");

        if (tok.kind === "NUMBER") {
            parser.advance();
            // Поддержка 0x... и десятичных чисел
            const num = tok.value.toLowerCase().startsWith("0x")
                ? parseInt(tok.value, 16)
                : parseInt(tok.value, 10);
            return sign * (isNaN(num) ? 0 : num);
        }

        // Ссылка на уже объявленную константу enum: enum { A = 5, B = A };
        if (tok.kind === "IDENT" && parser.state.symbols?.constants?.has(tok.value)) {
            parser.advance();
            return sign * parser.state.symbols.constants.get(tok.value);
        }

        throw new Error(`Invalid enum initializer: '${tok.value}'`);
    }

    /**
     * Разбор тела перечисления { ITEM1, ITEM2 = 10, ITEM3 }
     */
    function parseEnumBody(parser, enumTag) {
        parser.consume("PUNCTUATION", "{", `Expected '{' in enum ${enumTag}`);
        const items = [];
        let currentValue = 0;

        while (!parser.isEOF() && !parser.match("PUNCTUATION", "}")) {
            const nameTok = parser.consume("IDENT", null, "Expected enumerator identifier");
            const itemName = nameTok.value;

            if (parser.match("PUNCTUATION", "=")) {
                parser.advance();
                currentValue = parseEnumConstantValue(parser);
            }

            items.push({ name: itemName, value: currentValue });

            // Регистрируем константу в глобальной таблице символов
            parser.state.symbols.constants.set(itemName, currentValue);
            parser.state.symbols.globals.set(itemName, {
                type: "i32",
                baseType: "i32",
                ptrDepth: 0,
                kind: "enum_const",
                dimensions: [],
                initialValue: String(currentValue),
                address: null
            });

            currentValue++;

            if (parser.match("PUNCTUATION", ",")) {
                parser.advance();
                // Разрешаем висячую запятую перед '}' (стандарт C99+)
                if (parser.match("PUNCTUATION", "}")) break;
                continue;
            }
            break;
        }

        parser.consume("PUNCTUATION", "}", `Expected '}' at end of enum ${enumTag}`);
        return items;
    }

    /**
     * Главная функция разбора enum (вызывается при токене 'enum' или из typedef)
     */
    function parseEnumDeclaration(parser, opts = {}) {
        ensureEnumTables(parser.state);
        parser.advance(); // Пропускаем 'enum'

        // 1. Имя тега (опционально)
        let tagName = null;
        if (parser.match("IDENT")) {
            tagName = parser.currentToken.value;
            parser.advance();
        } else {
            tagName = `__anon_enum_${++anonEnumCounter}`;
        }

        // 2. Если есть тело '{ ... }', разбираем константы
        let def = parser.state.typeTable.get(tagName);
        if (parser.match("PUNCTUATION", "{")) {
            const items = parseEnumBody(parser, tagName);
            def = {
                kind: "enum",
                tag: tagName,
                size: 4, // enum в Си по умолчанию соответствует int (i32)
                items: items
            };
            parser.state.typeTable.set(tagName, def);
            parser.state.symbols.enums.set(tagName, def);
        } else if (!def) {
            // Forward-упоминание enum Tag var;
            def = { kind: "enum", tag: tagName, size: 4, items: [] };
            parser.state.typeTable.set(tagName, def);
            parser.state.symbols.enums.set(tagName, def);
        }

        // 3. Разбираем переменные или псевдонимы typedef после '}' (или после тега)
        const declarators = [];
        if (!parser.match("PUNCTUATION", ";")) {
            while (!parser.isEOF()) {
                let ptrDepth = 0;
                while (parser.match("PUNCTUATION", "*")) {
                    ptrDepth++;
                    parser.advance();
                }

                const varTok = parser.consume("IDENT", null, "Expected identifier after enum");
                const varName = varTok.value;

                let dimensions = [];
                if (parser.match("PUNCTUATION", "[")) {
                    dimensions = global.ParserRules.parseArrayDimensions(parser);
                }

                let initialValue = null;
                if (parser.match("PUNCTUATION", "=")) {
                    parser.advance();
                    if (parser.currentToken) {
                        initialValue = parser.currentToken.value;
                        parser.advance();
                    }
                }

                declarators.push({
                    name: varName,
                    type: ptrDepth > 0 ? "ptr" : "i32",
                    enumTag: tagName,
                    ptrDepth: ptrDepth,
                    dimensions: dimensions,
                    initialValue: initialValue
                });

                if (!opts.isTypedef && parser.state.symbols?.globals) {
                    parser.state.symbols.globals.set(varName, {
                        type: ptrDepth > 0 ? "ptr" : "i32",
                        baseType: tagName,
                        ptrDepth: ptrDepth,
                        kind: "variable",
                        dimensions: dimensions,
                        initialValue: initialValue,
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

        return { tagName, def, declarators };
    }

    /**
     * Разбор typedef enum ... Alias1, *Alias2;
     */
    function parseTypedefEnum(parser) {
        const res = parseEnumDeclaration(parser, { isTypedef: true });
        ensureEnumTables(parser.state);

        for (const decl of res.declarators) {
            const targetDef = decl.ptrDepth > 0
                ? { kind: "ptr", target: res.tagName, size: 4 }
                : res.def;
            parser.state.typeTable.set(decl.name, targetDef);
            if (parser.state.symbols?.typedefs) {
                parser.state.symbols.typedefs.set(decl.name, targetDef);
            }
        }
        return res;
    }

    global.ParserRules = global.ParserRules || {};
    global.ParserRules.parseEnumDeclaration = parseEnumDeclaration;
    global.ParserRules.parseTypedefEnum = parseTypedefEnum;

})(typeof window !== "undefined" ? window : globalThis);
