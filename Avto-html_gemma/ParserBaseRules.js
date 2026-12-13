/**
 * ParserBaseRules.js — Build #6.06
 * Часть 3.3: Улучшенные базовые правила.
 * Поддержка цепочек переменных, указателей, инициализации и любых выражений в размерностях массивов [ (512) ], [ NH * 2 ].
 */
(function (global) {
    "use strict";

    const { CANONICAL_TYPES, TYPE_ALIAS_MAP } = global.CompilerState;

    function parseBaseType(parser) {
        while (parser.currentToken && ["const", "volatile", "static", "extern", "register"].includes(parser.currentToken.value)) {
            parser.advance();
        }

        const token = parser.currentToken;
        if (!token) throw new Error("Unexpected end of file while parsing type");

        if (token.kind === "KEYWORD" || token.kind === "IDENT") {
            const typeName = token.value;
            if (CANONICAL_TYPES[typeName]) {
                parser.advance();
                return typeName;
            }
            if (TYPE_ALIAS_MAP[typeName]) {
                const canonical = TYPE_ALIAS_MAP[typeName];
                parser.advance();
                return canonical;
            }
            if (parser.state.typeTable && parser.state.typeTable.has(typeName)) {
                parser.advance();
                return typeName;
            }
            if (parser.state.symbols?.typedefs && parser.state.symbols.typedefs.has(typeName)) {
                parser.advance();
                return typeName;
            }
            if (token.kind === "IDENT") {
                parser.advance();
                return typeName;
            }
        }
        throw new Error(`Invalid type: ${token.value}`);
    }

    /**
     * Вычисляет простое целочисленное константное выражение из строки (например "(512)" -> 512, "16 * 2" -> 32)
     */
    function tryEvalConstantDim(exprStr, state) {
        let resolved = exprStr.replace(/\b[A-Za-z_]\w*\b/g, (ident) => {
            if (state?.symbols?.constants?.has(ident)) {
                return String(state.symbols.constants.get(ident));
            }
            if (state?.defines?.has(ident)) {
                return String(state.defines.get(ident));
            }
            return ident;
        }).replace(/\b(0x[0-9A-Fa-f]+|\d+)[uUlL]+\b/g, "$1");

        if (/^[\d\s()+\-*/%&|^<>xXa-fA-F]+$/.test(resolved)) {
            try {
                const val = Function(`"use strict"; return (${resolved});`)();
                if (typeof val === "number" && isFinite(val) && val >= 0) {
                    return Math.trunc(val);
                }
            } catch (_) {}
        }
        return resolved.trim();
    }

    /**
     * Правило: Парсинг размерностей массива [2][33][(512)] или []
     * @param {ParserCore} parser
     * @returns {Array<number|string>} Список размеров
     */
    function parseArrayDimensions(parser) {
        const dimensions = [];
        while (parser.match("PUNCTUATION", "[")) {
            parser.advance(); // Пропускаем '['

            if (parser.match("PUNCTUATION", "]")) {
                dimensions.push(0); // Неуказанный размер []
                parser.advance();
                continue;
            }

            // Собираем все токены внутри [...] до парной закрывающей ']'
            let bracketDepth = 1;
            const parts = [];
            while (!parser.isEOF() && bracketDepth > 0) {
                if (parser.match("PUNCTUATION", "[")) {
                    bracketDepth++;
                    parts.push("[");
                    parser.advance();
                } else if (parser.match("PUNCTUATION", "]")) {
                    bracketDepth--;
                    if (bracketDepth === 0) {
                        parser.advance(); // поглощаем закрывающую ']'
                        break;
                    }
                    parts.push("]");
                    parser.advance();
                } else {
                    parts.push(parser.currentToken.value);
                    parser.advance();
                }
            }

            if (bracketDepth !== 0) {
                throw new Error("Expected ']' after array dimension");
            }

            const rawExpr = parts.join(" ").trim();
            if (!rawExpr) {
                dimensions.push(0);
            } else {
                dimensions.push(tryEvalConstantDim(rawExpr, parser.state));
            }
        }
        return dimensions;
    }

    /**
     * Читает выражение инициализатора переменной до ',' или ';' на верхнем уровне скобок
     */
    function parseInitializerExpression(parser) {
        let pDepth = 0, bDepth = 0, sDepth = 0;
        const startPos = parser.currentToken ? parser.currentToken.start : 0;
        let endPos = startPos;

        while (!parser.isEOF()) {
            const tok = parser.currentToken;
            if (tok.kind === "PUNCTUATION") {
                if (tok.value === "(") pDepth++;
                else if (tok.value === ")") pDepth--;
                else if (tok.value === "{") bDepth++;
                else if (tok.value === "}") bDepth--;
                else if (tok.value === "[") sDepth++;
                else if (tok.value === "]") sDepth--;
                else if ((tok.value === "," || tok.value === ";") && pDepth === 0 && bDepth === 0 && sDepth === 0) {
                    break;
                }
            }
            endPos = tok.end;
            parser.advance();
        }

        return parser.state.normalizedCode.slice(startPos, endPos).trim();
    }

    /**
     * Правило: Парсинг одной переменной (с учетом указателей, массива и инициализации)
     */
    function parseSingleVariable(parser, baseType) {
        let ptrDepth = 0;
        while (parser.match("PUNCTUATION", "*")) {
            ptrDepth++;
            parser.advance();
        }

        const nameToken = parser.consume("IDENT", null, "Expected variable name");
        const varName = nameToken.value;

        let dimensions = [];
        if (parser.match("PUNCTUATION", "[")) {
            dimensions = parseArrayDimensions(parser);
        }

        let initialValue = null;
        if (parser.match("PUNCTUATION", "=")) {
            parser.advance();
            initialValue = parseInitializerExpression(parser);
        }

        const effectiveType = ptrDepth > 0 ? "ptr" : baseType;

        parser.state.symbols.globals.set(varName, {
            type: effectiveType,
            baseType: baseType,
            ptrDepth: ptrDepth,
            kind: "variable",
            dimensions: dimensions,
            initialValue: initialValue,
            address: null
        });

        return varName;
    }

    /**
     * Правило: Парсинг цепочки объявлений (int a, *b = 5, c[10];)
     */
    function parseDeclaration(parser) {
        const type = parseBaseType(parser);

        while (true) {
            parseSingleVariable(parser, type);

            if (parser.match("PUNCTUATION", ",")) {
                parser.advance();
                continue;
            } else if (parser.match("PUNCTUATION", ";")) {
                parser.advance();
                break;
            } else {
                throw new Error(`Expected ',' or ';' after variable declaration, got '${parser.currentToken?.value}'`);
            }
        }
    }

    global.ParserRules = global.ParserRules || {};
    global.ParserRules.parseBaseType = parseBaseType;
    global.ParserRules.parseDeclaration = parseDeclaration;
    global.ParserRules.parseSingleVariable = parseSingleVariable;
    global.ParserRules.parseArrayDimensions = parseArrayDimensions;

})(typeof window !== "undefined" ? window : globalThis);