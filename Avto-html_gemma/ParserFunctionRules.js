/**
 * ParserFunctionRules.js — Build #1.00
 * Отдельный модуль для разбора сигнатур, параметров и границ тел функций.
 */
(function (global) {
    "use strict";

    /**
     * Разбирает список параметров внутри (...)
     * Поддерживает: (void), (), (int a, struct Point *p, float buf[2][4])
     */
    function parseFunctionParams(parser) {
        parser.consume("PUNCTUATION", "(", "Expected '(' in function parameter list");
        const params = [];

        if (parser.match("PUNCTUATION", ")")) {
            parser.advance();
            return params;
        }

        // Случай (void)
        if (parser.match("KEYWORD", "void") || parser.match("IDENT", "void")) {
            const nextTok = parser.tokens[parser.pos + 1];
            if (nextTok && nextTok.kind === "PUNCTUATION" && nextTok.value === ")") {
                parser.advance(); // void
                parser.advance(); // )
                return params;
            }
        }

        while (!parser.isEOF() && !parser.match("PUNCTUATION", ")")) {
            // Пропускаем const / volatile
            while (parser.currentToken && ["const", "volatile", "register"].includes(parser.currentToken.value)) {
                parser.advance();
            }

            // Если параметр начинается со struct / union / enum (включая inline struct в параметре!)
            let baseType = "i32";
            if (parser.match("KEYWORD", "struct") || parser.match("IDENT", "struct") ||
                parser.match("KEYWORD", "union")  || parser.match("IDENT", "union")) {
                const kind = parser.currentToken.value;
                parser.advance();
                let tagName = null;
                if (parser.match("IDENT")) {
                    tagName = parser.currentToken.value;
                    parser.advance();
                }
                // Если в заголовке функции inline-определение: void f(struct Arg { int x; } a)
                if (parser.match("PUNCTUATION", "{")) {
                    // Откатываемся на 1 или 2 токена назад к 'struct' и вызываем parseStructOrUnion
                    parser.pos -= tagName ? 2 : 1;
                    parser.currentToken = parser.tokens[parser.pos];
                    const res = global.ParserRules.parseStructOrUnion(parser, { insideStruct: true });
                    baseType = res.tagName;
                } else {
                    baseType = tagName || kind;
                }
            } else if (parser.match("KEYWORD", "enum") || parser.match("IDENT", "enum")) {
                parser.advance();
                if (parser.match("IDENT")) parser.advance();
                baseType = "i32";
            } else {
                baseType = global.ParserRules.parseBaseType(parser);
            }

            // Звёздочки указателя
            let ptrDepth = 0;
            while (parser.match("PUNCTUATION", "*")) {
                ptrDepth++;
                parser.advance();
            }

            // Имя параметра (в прототипе может отсутствовать: void foo(int, float);)
            let paramName = `__arg_${params.length}`;
            if (parser.match("IDENT")) {
                paramName = parser.currentToken.value;
                parser.advance();
            }

            // Размерности массива в параметре: int arr[][10]
            let dimensions = [];
            if (parser.match("PUNCTUATION", "[")) {
                dimensions = global.ParserRules.parseArrayDimensions(parser);
            }

            params.push({
                name: paramName,
                type: ptrDepth > 0 ? "ptr" : baseType,
                baseType: baseType,
                ptrDepth: ptrDepth,
                dimensions: dimensions
            });

            if (parser.match("PUNCTUATION", ",")) {
                parser.advance();
                continue;
            }
            break;
        }

        parser.consume("PUNCTUATION", ")", "Expected ')' after function parameters");
        return params;
    }

    /**
     * Разбирает объявление или определение функции.
     */
    function parseFunction(parser) {
        // 1. Снимаем модификаторы (static, inline, extern, const)
        const modifiers = [];
        while (parser.currentToken && ["static", "inline", "extern", "const"].includes(parser.currentToken.value)) {
            modifiers.push(parser.currentToken.value);
            parser.advance();
        }

        // 2. Тип возвращаемого значения
        let returnBaseType = "void";
        if (parser.match("KEYWORD", "struct") || parser.match("IDENT", "struct") ||
            parser.match("KEYWORD", "union")  || parser.match("IDENT", "union")) {
            parser.advance();
            returnBaseType = parser.match("IDENT") ? parser.currentToken.value : "struct";
            if (parser.match("IDENT")) parser.advance();
        } else {
            returnBaseType = global.ParserRules.parseBaseType(parser);
        }

        let returnPtrDepth = 0;
        while (parser.match("PUNCTUATION", "*")) {
            returnPtrDepth++;
            parser.advance();
        }

        // 3. Имя функции
        const nameTok = parser.consume("IDENT", null, "Expected function name");
        const fnName = nameTok.value;

        // 4. Параметры
        const params = parseFunctionParams(parser);

        // 5. Прототип (заканчивается ';') или тело '{ ... }'
        let isPrototype = false;
        let bodyStart = -1;
        let bodyEnd = -1;
        let bodyCode = "";

        if (parser.match("PUNCTUATION", ";")) {
            isPrototype = true;
            parser.advance();
        } else if (parser.match("PUNCTUATION", "{")) {
            bodyStart = parser.currentToken.start;
            let depth = 0;
            while (!parser.isEOF()) {
                if (parser.match("PUNCTUATION", "{")) depth++;
                else if (parser.match("PUNCTUATION", "}")) {
                    depth--;
                    bodyEnd = parser.currentToken.end;
                    parser.advance();
                    if (depth === 0) break;
                    continue;
                }
                bodyEnd = parser.currentToken.end;
                parser.advance();
            }
            bodyCode = parser.state.normalizedCode.slice(bodyStart + 1, Math.max(bodyStart + 1, bodyEnd - 1));
        } else {
            throw new Error(`Expected ';' or '{' after function '${fnName}' signature, got '${parser.currentToken?.value}'`);
        }

        const fnInfo = {
            name: fnName,
            returnType: returnPtrDepth > 0 ? "ptr" : returnBaseType,
            returnBaseType: returnBaseType,
            returnPtrDepth: returnPtrDepth,
            modifiers: modifiers,
            params: params,
            isPrototype: isPrototype,
            bodyStart: bodyStart,
            bodyEnd: bodyEnd,
            bodyCode: bodyCode
        };

        if (parser.state.symbols?.functions) {
            parser.state.symbols.functions.set(fnName, fnInfo);
        }

        return fnInfo;
    }

    global.ParserRules = global.ParserRules || {};
    global.ParserRules.parseFunction = parseFunction;

})(typeof window !== "undefined" ? window : globalThis);