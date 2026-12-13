/**
 * Parser.js — Build #6.05
 * Часть 3.1: Lexer (в составе Parser.js)
 * Превращает текст в поток токенов, используя маску для скорости.
 * Поддержка hex-литералов (0x...), float и суффиксов u/U/l/L/f/F.
 */
(function (global) {
    "use strict";

    const { MASK } = global.CompilerState;

    class Token {
        constructor(kind, value, start, end) {
            this.kind = kind;   // 'IDENT', 'NUMBER', 'KEYWORD', 'PUNCTUATION'
            this.value = value;
            this.start = start;
            this.end = end;
        }
    }

    class Lexer {
        constructor(state) {
            this.state = state;
            this.code = state.normalizedCode;
            this.mask = state.mask;
            this.pos = 0;
            this.tokens = [];
        }

        tokenize() {
            while (this.pos < this.code.length) {
                const m = this.mask[this.pos];

                // 1. Пропускаем комментарии, препроцессор и строковые/символьные литералы
                if (m === MASK.COMMENT || m === MASK.PREPROC || m === MASK.LITERAL) {
                    this.skipMasked();
                    continue;
                }

                // 2. Пропускаем пробельные символы
                if (/\s/.test(this.code[this.pos])) {
                    this.pos++;
                    continue;
                }

                // 3. Распознаём токен
                const token = this.nextToken();
                if (token) {
                    this.tokens.push(token);
                } else {
                    this.pos++;
                }
            }
            return this.tokens;
        }

        skipMasked() {
            while (this.pos < this.code.length && this.mask[this.pos] !== 0) {
                this.pos++;
            }
        }

        nextToken() {
            const start = this.pos;
            const ch = this.code[this.pos];

            // Идентификаторы и ключевые слова
            if (/[A-Za-z_]/.test(ch)) {
                while (this.pos < this.code.length && /[A-Za-z0-9_]/.test(this.code[this.pos])) {
                    this.pos++;
                }
                const val = this.code.slice(start, this.pos);
                const kind = (global.CompilerState.C_KEYWORDS && global.CompilerState.C_KEYWORDS.has(val))
                    ? "KEYWORD"
                    : "IDENT";
                return new Token(kind, val, start, this.pos);
            }

            // Числа: hex (0x12345678u), float (32768.0f), int (16000UL)
            if (/[0-9]/.test(ch)) {
                if (ch === "0" && (this.code[this.pos + 1] === "x" || this.code[this.pos + 1] === "X")) {
                    this.pos += 2;
                    while (this.pos < this.code.length && /[0-9a-fA-F]/.test(this.code[this.pos])) {
                        this.pos++;
                    }
                } else {
                    while (this.pos < this.code.length && /[0-9.]/.test(this.code[this.pos])) {
                        this.pos++;
                    }
                }
                // Поглощаем суффиксы u, U, l, L, f, F
                while (this.pos < this.code.length && /[uUlLfF]/.test(this.code[this.pos])) {
                    this.pos++;
                }
                return new Token("NUMBER", this.code.slice(start, this.pos), start, this.pos);
            }

            // Операторы и пунктуация
            if ("+-*/%=<>!&|^~?:;,.()[]{}".includes(ch)) {
                this.pos++;
                return new Token("PUNCTUATION", ch, start, this.pos);
            }

            return null;
        }
    }

    global.CompilerState.Lexer = Lexer;

})(typeof window !== "undefined" ? window : globalThis);
