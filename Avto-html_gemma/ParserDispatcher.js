/**
 * ParserDispatcher.js — Build #1.06
 * Маршрутизатор правил верхнего уровня.
 * Исправлено: проверка токена скобки '(' по kind === "PUNCTUATION" в isFunctionAhead().
 */
(function (global) {
    "use strict";

    function isFunctionAhead(parser) {
        let idx = parser.pos;
        const tokens = parser.tokens;

        // 1. Пропускаем модификаторы хранения/типа
        while (idx < tokens.length &&
               ["static", "inline", "extern", "const", "volatile", "unsigned", "signed", "register"].includes(tokens[idx].value)) {
            idx++;
        }

        // 2. Пропускаем struct / union / enum + тег, либо базовый/канонический тип
        if (idx < tokens.length && ["struct", "union", "enum"].includes(tokens[idx].value)) {
            idx++;
            if (idx < tokens.length && tokens[idx].kind === "IDENT") idx++;
        } else if (idx < tokens.length && (tokens[idx].kind === "KEYWORD" || tokens[idx].kind === "IDENT")) {
            idx++;
        } else {
            return false;
        }

        // 3. Пропускаем звёздочки указателя возвращаемого типа
        while (idx < tokens.length && tokens[idx].kind === "PUNCTUATION" && tokens[idx].value === "*") {
            idx++;
        }

        // 4. Далее должно идти имя функции (IDENT) и сразу '(' (PUNCTUATION)
        if (idx + 1 < tokens.length &&
            tokens[idx].kind === "IDENT" &&
            tokens[idx + 1].kind === "PUNCTUATION" &&
            tokens[idx + 1].value === "(") {
            return true;
        }

        return false;
    }

    function dispatchTopLevel(parser) {
        if (parser.isEOF()) return;

        if (parser.match("PUNCTUATION", ";")) {
            parser.advance();
            return;
        }

        const val = parser.currentToken.value;

        if (val === "typedef") {
            global.ParserRules.parseTypedef(parser);
            return;
        }

        if ((val === "struct" || val === "union") && !isFunctionAhead(parser)) {
            global.ParserRules.parseStructOrUnion(parser);
            return;
        }

        if (val === "enum" && !isFunctionAhead(parser)) {
            global.ParserRules.parseEnumDeclaration(parser);
            return;
        }

        if (isFunctionAhead(parser)) {
            global.ParserRules.parseFunction(parser);
            return;
        }

        global.ParserRules.parseDeclaration(parser);
    }

    function runFullParsePipeline(state, mainFileName = "main.c") {
        const entryCode = state.files[mainFileName] || Object.values(state.files)[0] || "";

        // 1. Первичная маска для main.c, сборка #include и раскрытие #define
        global.CompilerState.step01_Masking(state, entryCode);
        global.CompilerState.step02_Preprocess(state);

        // 2. Повторный проход Masking по всему объединённому коду (включая все #include модули)
        global.CompilerState.step01_Masking(state, state.normalizedCode);

        const lexer = new global.CompilerState.Lexer(state);
        const tokens = lexer.tokenize();

        const parser = new global.CompilerState.ParserCore(state, tokens);
        parser.parseAll(dispatchTopLevel);

        return state;
    }

    global.ParserRules = global.ParserRules || {};
    global.ParserRules.dispatchTopLevel = dispatchTopLevel;
    global.ParserRules.runFullParsePipeline = runFullParsePipeline;

})(typeof window !== "undefined" ? window : globalThis);


