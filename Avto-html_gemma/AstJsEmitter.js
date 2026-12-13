/**
 * AstJsEmitter.js — Build #1.06
 * Чистый генератор исполняемого JavaScript из типизированного AST.
 * Поддержка нуль-терминированных C-строк (__cstr) и адресной арифметики указателей (__ptrAdd).
 */
(function (global) {
    "use strict";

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

    const INTEGER_TYPES = new Set(["i8", "u8", "i16", "u16", "i32", "u32"]);

    function isIntegerCanon(t) {
        return INTEGER_TYPES.has(t);
    }

    function isUnsignedCanon(t) {
        return t === "u8" || t === "u16" || t === "u32";
    }

    function wrapOverflow(exprStr, canon) {
        if (!isIntegerCanon(canon)) return exprStr;
        return `__ovf(${exprStr}, "${canon}")`;
    }

    class AstJsEmitter {
        constructor(state, fnInfo) {
            this.state = state;
            this.fnInfo = fnInfo || { name: "anonymous" };
            this.fnName = this.fnInfo.name || "anonymous";
            this.staticVars = new Set();
            this.localArrays = new Set();
            this.localStructs = new Set();
        }

        evalConstantDim(exprNode) {
            if (!exprNode) return 0;
            if (exprNode.kind === "Literal" && typeof exprNode.value === "number") {
                return exprNode.value | 0;
            }
            if (exprNode.kind === "Identifier") {
                const cMap = this.state?.symbols?.constants;
                if (cMap && cMap.has(exprNode.name)) {
                    return cMap.get(exprNode.name) | 0;
                }
                return exprNode.name;
            }
            if (exprNode.kind === "BinaryExpr") {
                const l = this.evalConstantDim(exprNode.left);
                const r = this.evalConstantDim(exprNode.right);
                if (typeof l === "number" && typeof r === "number") {
                    switch (exprNode.operator) {
                        case "+": return (l + r) | 0;
                        case "-": return (l - r) | 0;
                        case "*": return Math.imul(l, r);
                        case "/": return r !== 0 ? Math.trunc(l / r) : 0;
                        case "%": return r !== 0 ? (l % r) : 0;
                        case "<<": return l << r;
                        case ">>": return l >> r;
                        case "|": return l | r;
                        case "&": return l & r;
                        case "^": return l ^ r;
                    }
                }
                return `(${l} ${exprNode.operator} ${r})`;
            }
            return this.emitExpr(exprNode);
        }

        isStructTypeName(typeName) {
            if (!typeName || !this.state?.typeTable) return false;
            const entry = this.state.typeTable.get(typeName);
            return !!(entry && (entry.kind === "struct" || entry.kind === "union"));
        }

        emitFunction(astBlock) {
            const paramsStr = (this.fnInfo.params || []).map(p => p.name).join(", ");
            const bodyLines = [];

            for (const stmt of (astBlock.body || [])) {
                const code = this.emitStmt(stmt, 1);
                if (code) bodyLines.push(code);
            }

            const staticInitHeader = this.staticVars.size > 0
                ? `    if (!__statics["${this.fnName}"]) __statics["${this.fnName}"] = {};\n`
                : "";

            return `function ${this.fnName}(${paramsStr}) {\n${staticInitHeader}${bodyLines.join("\n")}\n}`;
        }

        indent(level) {
            return "    ".repeat(Math.max(0, level));
        }

        emitStmt(node, level) {
            if (!node) return "";
            const pad = this.indent(level);

            switch (node.kind) {
                case "BlockStmt": {
                    const inner = (node.body || [])
                        .map(s => this.emitStmt(s, level + 1))
                        .filter(Boolean)
                        .join("\n");
                    return `${pad}{\n${inner}\n${pad}}`;
                }

                case "VarDeclStmt": {
                    const lines = [];
                    for (const decl of (node.declarators || [])) {
                        if (!decl || typeof decl !== "object") continue;
                        const line = this.emitLocalDeclarator(node, decl, level);
                        if (line) lines.push(line);
                    }
                    return lines.join("\n");
                }

                case "ExprStmt": {
                    const exprNode = node.expression || node.expr;
                    if (!exprNode) return "";
                    return `${pad}${this.emitExpr(exprNode)};`;
                }

                case "IfStmt": {
                    const condNode = node.condition || node.test;
                    const consNode = node.consequent || node.thenBranch;
                    const altNode = node.alternate || node.elseBranch;
                    const cond = this.emitExpr(condNode);
                    const cons = this.emitStmt(consNode, level + 1) || `${this.indent(level + 1)};`;
                    if (!altNode) {
                        return `${pad}if (${cond})\n${cons}`;
                    }
                    const alt = this.emitStmt(altNode, level + 1) || `${this.indent(level + 1)};`;
                    return `${pad}if (${cond})\n${cons}\n${pad}else\n${alt}`;
                }

                case "WhileStmt": {
                    const condNode = node.condition || node.test;
                    const cond = this.emitExpr(condNode);
                    const body = this.emitStmt(node.body, level + 1) || `${this.indent(level + 1)};`;
                    return `${pad}while (${cond})\n${body}`;
                }

                case "ForStmt": {
                    let initPart = "";
                    if (node.init) {
                        if (node.init.kind === "VarDeclStmt") {
                            initPart = this.emitInlineVarDecl(node.init);
                        } else if (node.init.kind === "ExprStmt") {
                            const initExpr = node.init.expression || node.init.expr;
                            if (initExpr) initPart = this.emitExpr(initExpr);
                        } else {
                            initPart = this.emitExpr(node.init);
                        }
                    }
                    const condNode = node.condition || node.test;
                    const condPart = condNode ? this.emitExpr(condNode) : "";
                    const updPart = node.update ? this.emitExpr(node.update) : "";
                    const body = this.emitStmt(node.body, level + 1) || `${this.indent(level + 1)};`;
                    return `${pad}for (${initPart}; ${condPart}; ${updPart})\n${body}`;
                }

                case "SwitchStmt": {
                    const discNode = node.discriminant || node.expr;
                    const disc = this.emitExpr(discNode);
                    const caseBlocks = [];
                    for (const c of (node.cases || [])) {
                        const testNode = c.test !== undefined ? c.test : c.value;
                        const header = testNode !== null
                            ? `${this.indent(level + 1)}case ${this.emitExpr(testNode)}:`
                            : `${this.indent(level + 1)}default:`;
                        const stmts = (c.consequent || c.body || [])
                            .map(st => this.emitStmt(st, level + 2))
                            .filter(Boolean)
                            .join("\n");
                        caseBlocks.push(stmts ? `${header}\n${stmts}` : header);
                    }
                    return `${pad}switch (${disc}) {\n${caseBlocks.join("\n")}\n${pad}}`;
                }

                case "ReturnStmt": {
                    const argNode = node.argument !== undefined ? node.argument : node.expr;
                    if (!argNode) return `${pad}return;`;
                    return `${pad}return ${this.emitExpr(argNode)};`;
                }

                case "BreakStmt":
                    return `${pad}break;`;

                case "ContinueStmt":
                    return `${pad}continue;`;

                default:
                    return "";
            }
        }

        emitInlineVarDecl(varDeclNode) {
            const parts = [];
            for (const decl of (varDeclNode.declarators || [])) {
                if (!decl || typeof decl !== "object") continue;
                const meta = decl.resolvedMeta || { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] };
                const initVal = decl.initExpr
                    ? wrapOverflow(this.emitExpr(decl.initExpr), meta.type)
                    : "0";
                parts.push(`${decl.name} = ${initVal}`);
            }
            return parts.length > 0 ? `let ${parts.join(", ")}` : "";
        }

        emitLocalDeclarator(varDeclNode, decl, level) {
            const pad = this.indent(level);
            const meta = decl.resolvedMeta || {
                type: varDeclNode.baseType || "i32",
                baseType: varDeclNode.baseType || "i32",
                ptrDepth: decl.ptrDepth || 0,
                dimensions: []
            };
            const name = decl.name;
            const dims = (decl.dimensions || []).map(d => this.evalConstantDim(d));
            const isStatic = varDeclNode.storageClass === "static";
            const isConst = varDeclNode.storageClass === "const";

            // 1. Статическая локальная переменная: сохраняется в __statics.<fnName>.<name>
            if (isStatic) {
                this.staticVars.add(name);
                const initCode = decl.initExpr
                    ? wrapOverflow(this.emitExpr(decl.initExpr), meta.type)
                    : "0";
                return `${pad}if (__statics["${this.fnName}"].${name} === undefined) __statics["${this.fnName}"].${name} = ${initCode};`;
            }

            // 2. Локальный массив (одномерный или многомерный, примитивов или структур)
            if (dims.length > 0) {
                this.localArrays.add(name);
                const isStructArr = this.isStructTypeName(meta.baseType) && meta.ptrDepth === 0;

                if (dims.length > 1) {
                    const ctor = isStructArr ? "Array" : (TYPED_ARRAY_CTORS[meta.baseType] || "Int32Array");
                    const factory = isStructArr ? `, () => __compoundLit("${meta.baseType}", [])` : "";
                    const allocExpr = `__allocNdArray(${ctor}, [${dims.join(", ")}], "${name}"${factory})`;
                    if (decl.initExpr && decl.initExpr.kind === "InitializerList") {
                        const flatVals = this.flattenInitializerList(decl.initExpr);
                        return `${pad}const ${name} = __fillTypedArray(${allocExpr}, [${flatVals.join(", ")}]);`;
                    }
                    return `${pad}const ${name} = ${allocExpr};`;
                }

                // Одномерный массив
                const lenExpr = dims[0] || (decl.initExpr?.elements?.length || 1);
                if (isStructArr) {
                    const items = (decl.initExpr && decl.initExpr.kind === "InitializerList")
                        ? decl.initExpr.elements.map(el => this.emitStructInitItem(meta.baseType, el))
                        : [];
                    return `${pad}const ${name} = __initStructArray("${meta.baseType}", ${lenExpr}, [${items.join(", ")}]);`;
                }

                const ctor = meta.ptrDepth > 0 ? "Array" : (TYPED_ARRAY_CTORS[meta.baseType] || "Int32Array");
                if (decl.initExpr && decl.initExpr.kind === "InitializerList") {
                    const vals = decl.initExpr.elements.map(el => this.emitExpr(el));
                    return `${pad}const ${name} = __fillTypedArray(new ${ctor}(${lenExpr}), [${vals.join(", ")}]);`;
                }
                return `${pad}const ${name} = new ${ctor}(${lenExpr});`;
            }

            // 3. Одиночная локальная структура (не указатель)
            if (this.isStructTypeName(meta.baseType) && meta.ptrDepth === 0) {
                this.localStructs.add(name);
                if (decl.initExpr && decl.initExpr.kind === "InitializerList") {
                    return `${pad}let ${name} = ${this.emitStructInitItem(meta.baseType, decl.initExpr)};`;
                }
                if (decl.initExpr) {
                    return `${pad}let ${name} = Object.assign({}, ${this.emitExpr(decl.initExpr)});`;
                }
                return `${pad}let ${name} = __compoundLit("${meta.baseType}", []);`;
            }

            // 4. Обычная скалярная переменная или указатель
            const declKeyword = isConst ? "const" : "let";
            if (decl.initExpr) {
                const rawInit = this.emitExpr(decl.initExpr);
                const finalInit = meta.ptrDepth > 0 ? rawInit : wrapOverflow(rawInit, meta.type);
                return `${pad}${declKeyword} ${name} = ${finalInit};`;
            }
            const defaultVal = meta.ptrDepth > 0 ? "null" : wrapOverflow("0", meta.type);
            return `${pad}${declKeyword} ${name} = ${defaultVal};`;
        }

        emitStructInitItem(structTypeName, initNode) {
            if (!initNode) return `__compoundLit("${structTypeName}", [])`;
            if (initNode.kind === "InitializerList") {
                const fields = (initNode.elements || []).map(el => this.emitExpr(el));
                return `__compoundLit("${structTypeName}", [${fields.join(", ")}])`;
            }
            return this.emitExpr(initNode);
        }

        flattenInitializerList(initListNode) {
            const out = [];
            for (const el of (initListNode.elements || [])) {
                if (el.kind === "InitializerList") {
                    out.push(...this.flattenInitializerList(el));
                } else {
                    out.push(this.emitExpr(el));
                }
            }
            return out;
        }

        emitStringLiteral(node) {
            if (typeof node.value === "string") {
                return `__cstr(${JSON.stringify(node.value)})`;
            }
            return '__cstr("")';
        }

        emitExpr(node) {
            if (!node) return "0";
            const resType = node.resolvedType?.type || "i32";

            switch (node.kind) {
                case "Literal":
                    if (node.literalType === "string" || typeof node.value === "string") {
                        return this.emitStringLiteral(node);
                    }
                    return String(node.value);

                case "Identifier":
                    if (this.staticVars.has(node.name)) {
                        return `__statics["${this.fnName}"].${node.name}`;
                    }
                    return node.name;

                case "MemberAccess": {
                    const objStr = this.emitExpr(node.object);
                    if (node.operator === "->") {
                        return `__deref(${objStr}).${node.member}`;
                    }
                    return `${objStr}.${node.member}`;
                }

                case "ArrayIndex": {
                    const arrStr = this.emitExpr(node.array);
                    const idxList = (node.indices || []).map(idx => this.emitExpr(idx));
                    const arrDims = node.array?.resolvedType?.dimensions || [];
                    if (arrDims.length > 1 || idxList.length > 1) {
                        return `__arrGet(${arrStr}, [${idxList.join(", ")}])`;
                    }
                    return `${arrStr}[${idxList[0]}]`;
                }

                case "CastExpr": {
                    const innerStr = this.emitExpr(node.operand);
                    if ((node.ptrDepth || 0) > 0) {
                        return innerStr;
                    }
                    const targetCanon = node.resolvedType?.type || node.targetType;
                    if (targetCanon === "f32" || targetCanon === "f64") {
                        return `Number(${innerStr})`;
                    }
                    return wrapOverflow(innerStr, targetCanon);
                }

                case "CompoundLiteral": {
                    const items = (node.elements || []).map(el => this.emitExpr(el));
                    return `__compoundLit("${node.targetType}", [${items.join(", ")}])`;
                }

                case "SizeofExpr": {
                    if (node.isType) {
                        const canonSpec = global.CompilerState?.CANONICAL_TYPES?.[node.target];
                        if (canonSpec) return String(canonSpec.size || 4);
                        return `__sizeof("${node.target}")`;
                    }
                    return `__sizeof(${this.emitExpr(node.target)})`;
                }

                case "UnaryExpr": {
                    const opStr = this.emitExpr(node.operand);
                    if (node.operator === "&") {
                        return opStr;
                    }
                    if (node.operator === "*") {
                        return `__deref(${opStr})`;
                    }
                    if (node.operator === "++" || node.operator === "--") {
                        const isPtr = (node.operand?.resolvedType?.ptrDepth || 0) > 0;
                        if (isPtr) {
                            const step = node.operator === "++" ? 1 : -1;
                            if (node.isPostfix) {
                                return `(__ptrPostStep(${opStr}, (v) => (${opStr} = v), ${step}))`;
                            }
                            return `(${opStr} = __ptrAdd(${opStr}, ${step}))`;
                        }
                        const delta = node.operator === "++" ? "+ 1" : "- 1";
                        const invDelta = node.operator === "++" ? "- 1" : "+ 1";
                        const wrappedNext = wrapOverflow(`(${opStr}) ${delta}`, resType);
                        if (node.isPostfix) {
                            return `(${opStr} = ${wrappedNext}, ${wrapOverflow(`(${opStr}) ${invDelta}`, resType)})`;
                        }
                        return `(${opStr} = ${wrappedNext})`;
                    }
                    if (node.operator === "-" || node.operator === "~") {
                        return wrapOverflow(`${node.operator}(${opStr})`, resType);
                    }
                    return `${node.operator}(${opStr})`;
                }

                case "BinaryExpr": {
                    const lStr = this.emitExpr(node.left);
                    const rStr = this.emitExpr(node.right);
                    const op = node.operator;
                    const lIsPtr = (node.left?.resolvedType?.ptrDepth || 0) > 0;

                    if (lIsPtr && (op === "+" || op === "-")) {
                        const offsetExpr = op === "+" ? rStr : `-(${rStr})`;
                        return `__ptrAdd(${lStr}, ${offsetExpr})`;
                    }

                    if (["&&", "||", "==", "!=", "<", ">", "<=", ">="].includes(op)) {
                        return `(${lStr} ${op} ${rStr})`;
                    }

                    if (op === ">>") {
                        const lCanon = node.left?.resolvedType?.type || resType;
                        const jsShift = isUnsignedCanon(lCanon) ? ">>>" : ">>";
                        return wrapOverflow(`((${lStr}) ${jsShift} (${rStr}))`, resType);
                    }

                    if (op === "*" && isIntegerCanon(resType)) {
                        return wrapOverflow(`Math.imul(${lStr}, ${rStr})`, resType);
                    }

                    if (op === "/" && isIntegerCanon(resType)) {
                        return wrapOverflow(`Math.trunc((${lStr}) / (${rStr}))`, resType);
                    }

                    const rawBin = `((${lStr}) ${op} (${rStr}))`;
                    return isIntegerCanon(resType) ? wrapOverflow(rawBin, resType) : rawBin;
                }

                case "AssignExpr": {
                    const op = node.operator;
                    const rStr = this.emitExpr(node.right);
                    const lIsPtr = (node.left?.resolvedType?.ptrDepth || 0) > 0;

                    if (node.left.kind === "ArrayIndex") {
                        const arrDims = node.left.array?.resolvedType?.dimensions || [];
                        const idxList = (node.left.indices || []).map(idx => this.emitExpr(idx));
                        if (arrDims.length > 1 || idxList.length > 1) {
                            const arrStr = this.emitExpr(node.left.array);
                            if (op === "=") {
                                const valExpr = isIntegerCanon(resType) ? wrapOverflow(rStr, resType) : rStr;
                                return `__arrSet(${arrStr}, [${idxList.join(", ")}], ${valExpr})`;
                            }
                            const baseOp = op.slice(0, -1);
                            const combined = `(__arrGet(${arrStr}, [${idxList.join(", ")}]) ${baseOp} (${rStr}))`;
                            const valExpr = isIntegerCanon(resType) ? wrapOverflow(combined, resType) : combined;
                            return `__arrSet(${arrStr}, [${idxList.join(", ")}], ${valExpr})`;
                        }
                    }

                    const lStr = this.emitExpr(node.left);

                    if (lIsPtr && (op === "+=" || op === "-=")) {
                        const offsetExpr = op === "+=" ? rStr : `-(${rStr})`;
                        return `(${lStr} = __ptrAdd(${lStr}, ${offsetExpr}))`;
                    }

                    if (this.isStructTypeName(resType) && !lIsPtr) {
                        return `(${lStr} = Object.assign({}, ${rStr}))`;
                    }

                    if (op === "=") {
                        const rhsFinal = lIsPtr
                            ? rStr
                            : wrapOverflow(rStr, resType);
                        return `(${lStr} = ${rhsFinal})`;
                    }

                    const binOp = op.slice(0, -1);
                    let exprBody = `((${lStr}) ${binOp} (${rStr}))`;
                    if (binOp === ">>") {
                        const jsShift = isUnsignedCanon(resType) ? ">>>" : ">>";
                        exprBody = `((${lStr}) ${jsShift} (${rStr}))`;
                    } else if (binOp === "*" && isIntegerCanon(resType)) {
                        exprBody = `Math.imul(${lStr}, ${rStr})`;
                    } else if (binOp === "/" && isIntegerCanon(resType)) {
                        exprBody = `Math.trunc((${lStr}) / (${rStr}))`;
                    }

                    return `(${lStr} = ${wrapOverflow(exprBody, resType)})`;
                }

                case "TernaryExpr": {
                    const cStr = this.emitExpr(node.condition);
                    const tStr = this.emitExpr(node.consequent);
                    const fStr = this.emitExpr(node.alternate);
                    return `(${cStr} ? ${tStr} : ${fStr})`;
                }

                case "CallExpr": {
                    const calleeStr = this.emitExpr(node.callee);
                    const argsStr = (node.args || []).map(a => this.emitExpr(a)).join(", ");
                    return `${calleeStr}(${argsStr})`;
                }

                default:
                    return "0";
            }
        }
    }

    function compileFunctionViaAst(fnInfo, state) {
        if (!global.ExpressionParser || !global.TypeResolver) {
            throw new Error("ExpressionParser.js или TypeResolver.js не загружены");
        }
        const astBlock = global.ExpressionParser.parseFunctionBodyToAst(fnInfo.bodyCode, state);
        global.TypeResolver.resolveFunctionAst(fnInfo, astBlock, state);
        const emitter = new AstJsEmitter(state, fnInfo);
        return emitter.emitFunction(astBlock);
    }

    global.AstJsEmitter = {
        AstJsEmitter,
        compileFunctionViaAst
    };

})(typeof window !== "undefined" ? window : globalThis);


