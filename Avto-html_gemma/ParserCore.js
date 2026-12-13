/**
 * ParserCore.js — Build #6.05
 * Часть 3.2: Движок разбора с восстановлением после ошибок (Panic Mode Recovery).
 */
(function (global) {
    "use strict";

    class ParserCore {
        constructor(state, tokens) {
            this.state = state;
            this.tokens = tokens;
            this.pos = 0;
            this.currentToken = null;
        }

        init() {
            this.pos = 0;
            this.currentToken = this.tokens.length > 0 ? this.tokens[0] : null;
            return this;
        }

        advance() {
            this.pos++;
            if (this.pos < this.tokens.length) {
                this.currentToken = this.tokens[this.pos];
            } else {
                this.currentToken = null;
            }
        }

        match(kind, value) {
            if (!this.currentToken) return false;
            if (kind && this.currentToken.kind !== kind) return false;
            if (value && this.currentToken.value !== value) return false;
            return true;
        }

        consume(kind, value, errorMessage) {
            if (this.match(kind, value)) {
                const matched = this.currentToken;
                this.advance();
                return matched;
            }

            const pos = this.currentToken ? this.currentToken.start : this.state.mergedCode.length;
            const msg = errorMessage || `Expected ${value || kind} but found '${this.currentToken?.value || 'EOF'}'`;
            this.state.diagnostics.push({
                stage: "parse",
                message: msg,
                pos: pos
            });
            throw new Error(msg);
        }

        skip() {
            this.advance();
        }

        isEOF() {
            return this.currentToken === null;
        }

        /**
         * Восстановление после синтаксического сбоя: пропускает токены до ближайшей ';' или '}' на верхнем уровне.
         */
        synchronize() {
            let braceDepth = 0;
            while (!this.isEOF()) {
                if (this.match("PUNCTUATION", "{")) {
                    braceDepth++;
                    this.advance();
                    continue;
                }
                if (this.match("PUNCTUATION", "}")) {
                    this.advance();
                    if (braceDepth <= 1) return;
                    braceDepth--;
                    continue;
                }
                if (this.match("PUNCTUATION", ";") && braceDepth === 0) {
                    this.advance();
                    return;
                }
                this.advance();
            }
        }

        /**
         * ГЛАВНЫЙ ЦИКЛ ПАРСИНГА (не обрывается на первой ошибке, а дочитывает файл до конца)
         */
        parseAll(parseRuleCallback) {
            this.init();
            let guard = 0;
            while (!this.isEOF() && guard++ < 10000) {
                const startPos = this.pos;
                try {
                    parseRuleCallback(this);
                } catch (e) {
                    if (this.state && Array.isArray(this.state.diagnostics)) {
                        const alreadyLogged = this.state.diagnostics.some(d => d.message === e.message);
                        if (!alreadyLogged) {
                            this.state.diagnostics.push({
                                stage: "parse",
                                message: e.message,
                                pos: this.currentToken ? this.currentToken.start : 0
                            });
                        }
                    }
                    this.synchronize();
                }
                // Гарантия продвижения, чтобы не зациклиться
                if (this.pos === startPos && !this.isEOF()) {
                    this.advance();
                }
            }
        }
    }

    global.CompilerState.ParserCore = ParserCore;

})(typeof window !== "undefined" ? window : globalThis);
