/**
 * ExpressionParser.js — Build #1.05
 * Рекурсивный парсер тел функций языка Си в структурированное AST-дерево.
 * Опирается на канонические типы (i8..u64, f32, f64), нормализованные на первых проходах в Masking.js.
 * Поддерживает:
 * - квалификаторы (const, static, volatile)
 * - локальные enum { A = 1, B } внутри функций
 * - switch / case / default, for, while, if / else
 * - составные литералы (ept_t){...} и касты (u32)expr
 */
(function (global) {
    "use strict";

    const QUALIFIERS = new Set(["const", "volatile", "static", "register", "extern", "auto"]);
    const TAG_PREFIXES = new Set(["struct", "union", "enum"]);
    const BUILTIN_TYPES = new Set([
        "i8", "u8", "i16", "u16", "i32", "u32", "i64", "u64", "f32", "f64", "void", "ptr",
        "bool", "_Bool", "FILE"
    ]);
    const CONTROL_KEYWORDS = new Set([
        "if", "else", "for", "while", "do", "switch", "case", "default",
        "break", "continue", "return", "goto", "sizeof"
    ]);

    const MULTI_CHAR_OPS = [
        "<<=", ">>=",
        "->", "++", "--", "<<", ">>", "<=", ">=", "==", "!=",
        "&&", "||", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^="
    ];

    /**
     * Токенизатор тела функции с поддержкой составных операторов Си
     */
    function tokenizeBody(code) {
        const tokens = [];
        let i = 0;
        const n = code.length;

        while (i < n) {
            const ch = code[i];
            const next = code[i + 1];

            if (/\s/.test(ch)) {
                i++;
                continue;
            }

            // Комментарии //
            if (ch === "/" && next === "/") {
                while (i < n && code[i] !== "\n") i++;
                continue;
            }

            // Комментарии /* */
            if (ch === "/" && next === "*") {
                i += 2;
                while (i < n - 1 && !(code[i] === "*" && code[i + 1] === "/")) i++;
                i += 2;
                continue;
            }

            // Строковые литералы "..."
            if (ch === '"') {
                const start = i++;
                while (i < n) {
                    if (code[i] === "\\") { i += 2; continue; }
                    if (code[i] === '"') { i++; break; }
                    i++;
                }
                const raw = code.slice(start, i);
                tokens.push({ kind: "STRING", value: raw.slice(1, -1), raw, pos: start });
                continue;
            }

            // Символьные литералы '...'
            if (ch === "'") {
                const start = i++;
                while (i < n) {
                    if (code[i] === "\\") { i += 2; continue; }
                    if (code[i] === "'") { i++; break; }
                    i++;
                }
                const raw = code.slice(start, i);
                const inner = raw.slice(1, -1);
                const escMap = { "\\n": 10, "\\r": 13, "\\t": 9, "\\0": 0, "\\\\": 92, "\\'": 39, '\\"': 34 };
                const codeVal = escMap[inner] !== undefined ? escMap[inner] : (inner.codePointAt(0) || 0);
                tokens.push({ kind: "NUMBER", value: codeVal, raw, isFloat: false, pos: start });
                continue;
            }

            // Идентификаторы и ключевые слова
            if (/[A-Za-z_]/.test(ch)) {
                const start = i;
                while (i < n && /[A-Za-z0-9_]/.test(code[i])) i++;
                const val = code.slice(start, i);
                let kind = "IDENT";
                if (CONTROL_KEYWORDS.has(val)) kind = "KEYWORD";
                else if (QUALIFIERS.has(val)) kind = "QUALIFIER";
                else if (TAG_PREFIXES.has(val)) kind = "TAG_PREFIX";
                tokens.push({ kind, value: val, raw: val, pos: start });
                continue;
            }

            // Числа (hex, float, int + суффиксы u/U/l/L/f/F)
            if (/[0-9]/.test(ch)) {
                const start = i;
                let isFloat = false;
                if (ch === "0" && (next === "x" || next === "X")) {
                    i += 2;
                    while (i < n && /[0-9a-fA-F]/.test(code[i])) i++;
                } else {
                    while (i < n && /[0-9.]/.test(code[i])) {
                        if (code[i] === ".") isFloat = true;
                        i++;
                    }
                    if ((code[i] === "e" || code[i] === "E") && /[0-9+\-]/.test(code[i + 1] || "")) {
                        isFloat = true;
                        i++;
                        if (code[i] === "+" || code[i] === "-") i++;
                        while (i < n && /[0-9]/.test(code[i])) i++;
                    }
                }
                const numPart = code.slice(start, i);
                let suffix = "";
                while (i < n && /[uUlLfF]/.test(code[i])) {
                    if (code[i] === "f" || code[i] === "F") isFloat = true;
                    suffix += code[i];
                    i++;
                }
                const parsedVal = isFloat
                    ? parseFloat(numPart)
                    : (numPart.toLowerCase().startsWith("0x") ? parseInt(numPart, 16) : parseInt(numPart, 10));
                tokens.push({
                    kind: "NUMBER",
                    value: isNaN(parsedVal) ? 0 : parsedVal,
                    raw: code.slice(start, i),
                    isFloat,
                    isUnsigned: /[uU]/.test(suffix),
                    pos: start
                });
                continue;
            }

            // Многосимвольные операторы
            let matchedMulti = null;
            for (const op of MULTI_CHAR_OPS) {
                if (code.startsWith(op, i)) {
                    matchedMulti = op;
                    break;
                }
            }
            if (matchedMulti) {
                tokens.push({ kind: "PUNCT", value: matchedMulti, raw: matchedMulti, pos: i });
                i += matchedMulti.length;
                continue;
            }

            // Односимвольные операторы и пунктуация
            if ("+-*/%=<>!&|^~?:;,.()[]{}".includes(ch)) {
                tokens.push({ kind: "PUNCT", value: ch, raw: ch, pos: i });
                i++;
                continue;
            }

            i++;
        }

        return tokens;
    }

    class BodyAstParser {
        constructor(tokens, state) {
            this.tokens = tokens;
            this.state = state;
            this.pos = 0;
            this.localTypes = new Set();
        }

        get cur() {
            return this.pos < this.tokens.length ? this.tokens[this.pos] : null;
        }

        peek(offset = 1) {
            const idx = this.pos + offset;
            return idx < this.tokens.length ? this.tokens[idx] : null;
        }

        advance() {
            const t = this.cur;
            this.pos++;
            return t;
        }

        match(kind, value) {
            const t = this.cur;
            if (!t) return false;
            if (kind && t.kind !== kind) return false;
            if (value !== undefined && value !== null && t.value !== value) return false;
            return true;
        }

        consume(kind, value, errMsg) {
            if (this.match(kind, value)) {
                return this.advance();
            }
            const t = this.cur;
            const found = t ? `'${t.raw}' (${t.kind})` : "EOF";
            throw new Error(`${errMsg || `Expected ${value || kind}`}, got ${found}`);
        }

        isKnownTypeName(name) {
            if (!name) return false;
            if (BUILTIN_TYPES.has(name)) return true;
            if (this.localTypes.has(name)) return true;
            if (this.state?.typeTable && this.state.typeTable.has(name)) return true;
            if (this.state?.symbols?.typedefs && this.state.symbols.typedefs.has(name)) return true;
            return false;
        }

        isDeclarationAt(idx) {
            let p = idx;
            const toks = this.tokens;

            while (p < toks.length && toks[p].kind === "QUALIFIER") p++;
            if (p >= toks.length) return false;

            if (toks[p].kind === "TAG_PREFIX") {
                p++;
                if (p < toks.length && toks[p].kind === "IDENT") p++;
            } else if (toks[p].kind === "IDENT" && this.isKnownTypeName(toks[p].value)) {
                p++;
            } else {
                return false;
            }

            while (p < toks.length && (toks[p].kind === "QUALIFIER" || (toks[p].kind === "PUNCT" && toks[p].value === "*"))) {
                p++;
            }

            return p < toks.length && toks[p].kind === "IDENT";
        }

        isTypeCastAhead() {
            if (!this.match("PUNCT", "(")) return false;
            let p = this.pos + 1;
            const toks = this.tokens;

            while (p < toks.length && toks[p].kind === "QUALIFIER") p++;
            if (p >= toks.length) return false;

            if (toks[p].kind === "TAG_PREFIX") {
                p++;
                if (p < toks.length && toks[p].kind === "IDENT") p++;
            } else if (toks[p].kind === "IDENT" && this.isKnownTypeName(toks[p].value)) {
                p++;
            } else {
                return false;
            }

            while (p < toks.length && (toks[p].kind === "QUALIFIER" || (toks[p].kind === "PUNCT" && toks[p].value === "*"))) {
                p++;
            }

            return p < toks.length && toks[p].kind === "PUNCT" && toks[p].value === ")";
        }

        parseTypeSpecifier() {
            const qualifiers = [];
            while (this.match("QUALIFIER")) {
                qualifiers.push(this.advance().value);
            }

            let tagPrefix = null;
            if (this.match("TAG_PREFIX")) {
                tagPrefix = this.advance().value;
            }

            const typeTok = this.consume("IDENT", null, "Expected canonical type name");
            const baseType = typeTok.value;

            while (this.match("QUALIFIER")) {
                qualifiers.push(this.advance().value);
            }

            let ptrDepth = 0;
            while (this.match("PUNCT", "*")) {
                ptrDepth++;
                this.advance();
                while (this.match("QUALIFIER")) this.advance();
            }

            return { baseType, tagPrefix, qualifiers, ptrDepth };
        }

        parseBlock() {
            this.consume("PUNCT", "{", "Expected '{'");
            const body = [];
            while (this.cur && !this.match("PUNCT", "}")) {
                if (this.match("PUNCT", ";")) {
                    this.advance();
                    continue;
                }
                const stmt = this.parseStatement();
                if (stmt) body.push(stmt);
            }
            this.consume("PUNCT", "}", "Expected '}'");
            return global.AstNodes.BlockStmt(body);
        }

        parseLocalEnum() {
            this.consume("TAG_PREFIX", "enum", "Expected 'enum'");
            if (this.match("IDENT")) {
                this.advance();
            }
            this.consume("PUNCT", "{", "Expected '{' in local enum");

            const declarators = [];
            let nextAutoVal = 0;

            while (this.cur && !this.match("PUNCT", "}")) {
                const itemTok = this.consume("IDENT", null, "Expected enumerator name");
                const itemName = itemTok.value;
                let initExpr = null;

                if (this.match("PUNCT", "=")) {
                    this.advance();
                    initExpr = this.parseAssignment();
                    if (initExpr.kind === "Literal" && typeof initExpr.value === "number") {
                        nextAutoVal = initExpr.value + 1;
                    } else {
                        initExpr = global.AstNodes.BinaryExpr("+", initExpr, global.AstNodes.Literal(0, "0", "i32"));
                    }
                } else {
                    initExpr = global.AstNodes.Literal(nextAutoVal, String(nextAutoVal), "i32");
                    nextAutoVal++;
                }

                declarators.push({
                    name: itemName,
                    ptrDepth: 0,
                    dimensions: [],
                    initExpr
                });

                if (this.match("PUNCT", ",")) {
                    this.advance();
                    if (this.match("PUNCT", "}")) break;
                    continue;
                }
                break;
            }

            this.consume("PUNCT", "}", "Expected '}' at end of local enum");
            if (this.match("PUNCT", ";")) {
                this.advance();
            }

            return global.AstNodes.VarDeclStmt("i32", declarators, "const");
        }

        parseSwitchStatement() {
            this.consume("KEYWORD", "switch", "Expected 'switch'");
            this.consume("PUNCT", "(", "Expected '(' after 'switch'");
            const discriminant = this.parseExpression();
            this.consume("PUNCT", ")", "Expected ')' after 'switch' expression");
            this.consume("PUNCT", "{", "Expected '{' to start switch body");

            const cases = [];
            while (this.cur && !this.match("PUNCT", "}")) {
                if (this.match("KEYWORD", "case")) {
                    this.advance();
                    const test = this.parseExpression();
                    this.consume("PUNCT", ":", "Expected ':' after case label");
                    const consequent = [];
                    while (this.cur && !this.match("PUNCT", "}") && !this.match("KEYWORD", "case") && !this.match("KEYWORD", "default")) {
                        if (this.match("PUNCT", ";")) {
                            this.advance();
                            continue;
                        }
                        const st = this.parseStatement();
                        if (st) consequent.push(st);
                    }
                    cases.push({ test, consequent });
                } else if (this.match("KEYWORD", "default")) {
                    this.advance();
                    this.consume("PUNCT", ":", "Expected ':' after default label");
                    const consequent = [];
                    while (this.cur && !this.match("PUNCT", "}") && !this.match("KEYWORD", "case") && !this.match("KEYWORD", "default")) {
                        if (this.match("PUNCT", ";")) {
                            this.advance();
                            continue;
                        }
                        const st = this.parseStatement();
                        if (st) consequent.push(st);
                    }
                    cases.push({ test: null, consequent });
                } else {
                    this.advance();
                }
            }

            this.consume("PUNCT", "}", "Expected '}' at end of switch");
            return { kind: "SwitchStmt", discriminant, cases };
        }

        parseStatement() {
            if (!this.cur) return null;

            if (this.match("PUNCT", "{")) {
                return this.parseBlock();
            }

            if (this.match("TAG_PREFIX", "enum") && (this.peek()?.value === "{" || this.peek(2)?.value === "{")) {
                return this.parseLocalEnum();
            }

            if (this.match("KEYWORD", "switch")) {
                return this.parseSwitchStatement();
            }

            if (this.match("KEYWORD", "if")) {
                this.advance();
                this.consume("PUNCT", "(", "Expected '(' after 'if'");
                const condition = this.parseExpression();
                this.consume("PUNCT", ")", "Expected ')' after 'if' condition");
                const consequent = this.parseStatement();
                let alternate = null;
                if (this.match("KEYWORD", "else")) {
                    this.advance();
                    alternate = this.parseStatement();
                }
                return global.AstNodes.IfStmt(condition, consequent, alternate);
            }

            if (this.match("KEYWORD", "while")) {
                this.advance();
                this.consume("PUNCT", "(", "Expected '(' after 'while'");
                const condition = this.parseExpression();
                this.consume("PUNCT", ")", "Expected ')' after 'while' condition");
                const body = this.parseStatement();
                return global.AstNodes.WhileStmt(condition, body);
            }

            if (this.match("KEYWORD", "for")) {
                this.advance();
                this.consume("PUNCT", "(", "Expected '(' after 'for'");
                let init = null;
                if (!this.match("PUNCT", ";")) {
                    if (this.isDeclarationAt(this.pos)) {
                        init = this.parseVarDeclaration(true);
                        this.consume("PUNCT", ";", "Expected ';' after 'for' init declaration");
                    } else {
                        const expr = this.parseExpression();
                        this.consume("PUNCT", ";", "Expected ';' after 'for' init expression");
                        init = global.AstNodes.ExprStmt(expr);
                    }
                } else {
                    this.advance();
                }

                let condition = null;
                if (!this.match("PUNCT", ";")) {
                    condition = this.parseExpression();
                }
                this.consume("PUNCT", ";", "Expected ';' after 'for' condition");

                let update = null;
                if (!this.match("PUNCT", ")")) {
                    update = this.parseExpression();
                }
                this.consume("PUNCT", ")", "Expected ')' after 'for' header");

                const body = this.parseStatement();
                return global.AstNodes.ForStmt(init, condition, update, body);
            }

            if (this.match("KEYWORD", "return")) {
                this.advance();
                if (this.match("PUNCT", ";")) {
                    this.advance();
                    return global.AstNodes.ReturnStmt(null);
                }
                const arg = this.parseExpression();
                this.consume("PUNCT", ";", "Expected ';' after return value");
                return global.AstNodes.ReturnStmt(arg);
            }

            if (this.match("KEYWORD", "break")) {
                this.advance();
                this.consume("PUNCT", ";", "Expected ';' after 'break'");
                return global.AstNodes.BreakStmt();
            }

            if (this.match("KEYWORD", "continue")) {
                this.advance();
                this.consume("PUNCT", ";", "Expected ';' after 'continue'");
                return global.AstNodes.ContinueStmt();
            }

            if (this.isDeclarationAt(this.pos)) {
                return this.parseVarDeclaration(false);
            }

            const expr = this.parseExpression();
            this.consume("PUNCT", ";", "Expected ';' after expression");
            return global.AstNodes.ExprStmt(expr);
        }

        parseVarDeclaration(noSemicolon = false) {
            const qualifiers = [];
            while (this.match("QUALIFIER")) {
                qualifiers.push(this.advance().value);
            }

            const storageClass = qualifiers.includes("static") ? "static" : null;

            if (this.match("TAG_PREFIX")) {
                this.advance();
            }

            const baseTok = this.consume("IDENT", null, "Expected base type in variable declaration");
            const baseType = baseTok.value;

            while (this.match("QUALIFIER")) {
                this.advance();
            }

            const declarators = [];
            while (this.cur) {
                let ptrDepth = 0;
                while (this.match("PUNCT", "*")) {
                    ptrDepth++;
                    this.advance();
                    while (this.match("QUALIFIER")) this.advance();
                }

                const nameTok = this.consume("IDENT", null, "Expected variable identifier");
                const name = nameTok.value;

                const dimensions = [];
                while (this.match("PUNCT", "[")) {
                    this.advance();
                    if (this.match("PUNCT", "]")) {
                        dimensions.push(null);
                        this.advance();
                    } else {
                        const dimExpr = this.parseExpression();
                        this.consume("PUNCT", "]", "Expected ']' in array declarator");
                        dimensions.push(dimExpr);
                    }
                }

                let initExpr = null;
                if (this.match("PUNCT", "=")) {
                    this.advance();
                    if (this.match("PUNCT", "{")) {
                        initExpr = this.parseInitializerList();
                    } else {
                        initExpr = this.parseAssignment();
                    }
                }

                declarators.push({ name, ptrDepth, dimensions, initExpr });

                if (this.match("PUNCT", ",")) {
                    this.advance();
                    continue;
                }
                break;
            }

            if (!noSemicolon) {
                this.consume("PUNCT", ";", "Expected ';' after variable declaration");
            }

            return global.AstNodes.VarDeclStmt(baseType, declarators, storageClass);
        }

        parseInitializerList() {
            this.consume("PUNCT", "{", "Expected '{' in initializer list");
            const elements = [];
            while (this.cur && !this.match("PUNCT", "}")) {
                if (this.match("PUNCT", "{")) {
                    elements.push(this.parseInitializerList());
                } else {
                    elements.push(this.parseAssignment());
                }
                if (this.match("PUNCT", ",")) {
                    this.advance();
                    if (this.match("PUNCT", "}")) break;
                    continue;
                }
                break;
            }
            this.consume("PUNCT", "}", "Expected '}' at end of initializer list");
            return global.AstNodes.InitializerList(elements);
        }

        parseExpression() {
            return this.parseAssignment();
        }

        parseAssignment() {
            const left = this.parseTernary();
            const assignOps = ["=", "+=", "-=", "*=", "/=", "%=", "<<=", ">>=", "&=", "|=", "^="];
            if (this.cur && this.cur.kind === "PUNCT" && assignOps.includes(this.cur.value)) {
                const op = this.advance().value;
                const right = this.parseAssignment();
                return global.AstNodes.AssignExpr(op, left, right);
            }
            return left;
        }

        parseTernary() {
            const cond = this.parseLogicalOr();
            if (this.match("PUNCT", "?")) {
                this.advance();
                const consequent = this.parseExpression();
                this.consume("PUNCT", ":", "Expected ':' in ternary expression");
                const alternate = this.parseTernary();
                return global.AstNodes.TernaryExpr(cond, consequent, alternate);
            }
            return cond;
        }

        parseLogicalOr() {
            let left = this.parseLogicalAnd();
            while (this.match("PUNCT", "||")) {
                const op = this.advance().value;
                const right = this.parseLogicalAnd();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseLogicalAnd() {
            let left = this.parseBitwiseOr();
            while (this.match("PUNCT", "&&")) {
                const op = this.advance().value;
                const right = this.parseBitwiseOr();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseBitwiseOr() {
            let left = this.parseBitwiseXor();
            while (this.match("PUNCT", "|")) {
                const op = this.advance().value;
                const right = this.parseBitwiseXor();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseBitwiseXor() {
            let left = this.parseBitwiseAnd();
            while (this.match("PUNCT", "^")) {
                const op = this.advance().value;
                const right = this.parseBitwiseAnd();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseBitwiseAnd() {
            let left = this.parseEquality();
            while (this.match("PUNCT", "&")) {
                const op = this.advance().value;
                const right = this.parseEquality();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseEquality() {
            let left = this.parseRelational();
            while (this.match("PUNCT", "==") || this.match("PUNCT", "!=")) {
                const op = this.advance().value;
                const right = this.parseRelational();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseRelational() {
            let left = this.parseShift();
            while (this.cur && this.cur.kind === "PUNCT" && ["<", ">", "<=", ">="].includes(this.cur.value)) {
                const op = this.advance().value;
                const right = this.parseShift();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseShift() {
            let left = this.parseAdditive();
            while (this.match("PUNCT", "<<") || this.match("PUNCT", ">>")) {
                const op = this.advance().value;
                const right = this.parseAdditive();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseAdditive() {
            let left = this.parseMultiplicative();
            while (this.match("PUNCT", "+") || this.match("PUNCT", "-")) {
                const op = this.advance().value;
                const right = this.parseMultiplicative();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseMultiplicative() {
            let left = this.parseUnary();
            while (this.cur && this.cur.kind === "PUNCT" && ["*", "/", "%"].includes(this.cur.value)) {
                const op = this.advance().value;
                const right = this.parseUnary();
                left = global.AstNodes.BinaryExpr(op, left, right);
            }
            return left;
        }

        parseUnary() {
            if (this.isTypeCastAhead()) {
                this.consume("PUNCT", "(");
                const typeSpec = this.parseTypeSpecifier();
                this.consume("PUNCT", ")", "Expected ')' in type cast");

                if (this.match("PUNCT", "{")) {
                    const initList = this.parseInitializerList();
                    return global.AstNodes.CompoundLiteral(typeSpec.baseType, initList.elements);
                }

                const operand = this.parseUnary();
                return global.AstNodes.CastExpr(typeSpec.baseType, typeSpec.ptrDepth, operand);
            }

            if (this.match("KEYWORD", "sizeof")) {
                this.advance();
                if (this.match("PUNCT", "(")) {
                    if (this.isTypeCastAhead()) {
                        this.consume("PUNCT", "(");
                        const typeSpec = this.parseTypeSpecifier();
                        this.consume("PUNCT", ")", "Expected ')' after type in sizeof");
                        return global.AstNodes.SizeofExpr(typeSpec.baseType, true);
                    }
                    this.consume("PUNCT", "(");
                    const expr = this.parseExpression();
                    this.consume("PUNCT", ")", "Expected ')' in sizeof");
                    return global.AstNodes.SizeofExpr(expr, false);
                }
                const operand = this.parseUnary();
                return global.AstNodes.SizeofExpr(operand, false);
            }

            if (this.cur && this.cur.kind === "PUNCT" && ["++", "--", "+", "-", "!", "~", "*", "&"].includes(this.cur.value)) {
                const op = this.advance().value;
                const operand = this.parseUnary();
                return global.AstNodes.UnaryExpr(op, operand, false);
            }

            return this.parsePostfix();
        }

        parsePostfix() {
            let expr = this.parsePrimary();

            while (this.cur) {
                if (this.match("PUNCT", "(")) {
                    this.advance();
                    const args = [];
                    while (this.cur && !this.match("PUNCT", ")")) {
                        args.push(this.parseAssignment());
                        if (this.match("PUNCT", ",")) {
                            this.advance();
                            continue;
                        }
                        break;
                    }
                    this.consume("PUNCT", ")", "Expected ')' after function arguments");
                    expr = global.AstNodes.CallExpr(expr, args);
                    continue;
                }

                if (this.match("PUNCT", "[")) {
                    const indices = [];
                    while (this.match("PUNCT", "[")) {
                        this.advance();
                        indices.push(this.parseExpression());
                        this.consume("PUNCT", "]", "Expected ']' after array index");
                    }
                    expr = global.AstNodes.ArrayIndex(expr, indices);
                    continue;
                }

                if (this.match("PUNCT", ".") || this.match("PUNCT", "->")) {
                    const op = this.advance().value;
                    const memberTok = this.consume("IDENT", null, `Expected member name after '${op}'`);
                    expr = global.AstNodes.MemberAccess(op, expr, memberTok.value);
                    continue;
                }

                if (this.match("PUNCT", "++") || this.match("PUNCT", "--")) {
                    const op = this.advance().value;
                    expr = global.AstNodes.UnaryExpr(op, expr, true);
                    continue;
                }

                break;
            }

            return expr;
        }

        parsePrimary() {
            const t = this.cur;
            if (!t) throw new Error("Unexpected end of function body in expression");

            if (t.kind === "NUMBER") {
                this.advance();
                const litType = t.isFloat ? "f64" : (t.isUnsigned ? "u32" : "i32");
                return global.AstNodes.Literal(t.value, t.raw, litType);
            }

            if (t.kind === "STRING") {
                this.advance();
                return global.AstNodes.Literal(t.value, t.raw, "string");
            }

            if (t.kind === "IDENT") {
                this.advance();
                return global.AstNodes.Identifier(t.value);
            }

            if (this.match("PUNCT", "(")) {
                this.advance();
                const inner = this.parseExpression();
                this.consume("PUNCT", ")", "Expected ')' after grouped expression");
                return inner;
            }

            throw new Error(`Unexpected token in expression: '${t.raw}' (${t.kind})`);
        }
    }

    function parseFunctionBodyToAst(bodyCode, state) {
        const wrapped = `{ ${bodyCode || ""} }`;
        const tokens = tokenizeBody(wrapped);
        const parser = new BodyAstParser(tokens, state);
        return parser.parseBlock();
    }

    global.ExpressionParser = {
        tokenizeBody,
        BodyAstParser,
        parseFunctionBodyToAst
    };

})(typeof window !== "undefined" ? window : globalThis);


