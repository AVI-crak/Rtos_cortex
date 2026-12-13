/**
 * TypeResolver.js — Build #1.02
 * Семантический анализатор и резолвер типов для AST выражений и инструкций языка Си.
 * Вычисляет точный канонический тип (i8..u64, f32, f64, ptr, struct) для каждого узла снизу вверх,
 * разрешает области видимости, поля структур ('.' и '->'), многомерные массивы и switch/case.
 */
(function (global) {
    "use strict";

    const NUMERIC_RANK = {
        "i8": 1, "u8": 2,
        "i16": 3, "u16": 4,
        "i32": 5, "u32": 6,
        "i64": 7, "u64": 8,
        "f32": 9, "f64": 10
    };

    function isFloatType(t) {
        return t === "f32" || t === "f64";
    }

    function isUnsignedType(t) {
        return t === "u8" || t === "u16" || t === "u32" || t === "u64";
    }

    function promoteBinaryTypes(t1, t2) {
        if (t1 === "ptr" || t2 === "ptr") return "ptr";
        if (isFloatType(t1) || isFloatType(t2)) {
            return (t1 === "f64" || t2 === "f64") ? "f64" : "f32";
        }
        const r1 = NUMERIC_RANK[t1] || 5;
        const r2 = NUMERIC_RANK[t2] || 5;
        if (r1 < 5 && r2 < 5) return "i32"; // Integer promotion в Си
        return r1 >= r2 ? t1 : t2;
    }

    class AstTypeResolver {
        constructor(state) {
            this.state = state;
            this.scopes = []; // Стек областей видимости: Map<name, SymbolMeta>
            this.currentFunction = null;
        }

        pushScope() {
            this.scopes.push(new Map());
        }

        popScope() {
            this.scopes.pop();
        }

        declareSymbol(name, meta) {
            if (this.scopes.length === 0) this.pushScope();
            this.scopes[this.scopes.length - 1].set(name, meta);
        }

        lookupSymbol(name) {
            for (let i = this.scopes.length - 1; i >= 0; i--) {
                if (this.scopes[i].has(name)) {
                    return this.scopes[i].get(name);
                }
            }
            if (this.state?.symbols?.globals && this.state.symbols.globals.has(name)) {
                const g = this.state.symbols.globals.get(name);
                return {
                    name,
                    type: g.type || "i32",
                    baseType: g.baseType || g.type || "i32",
                    ptrDepth: g.ptrDepth || 0,
                    dimensions: g.dimensions || [],
                    isGlobal: true
                };
            }
            if (this.state?.symbols?.constants && this.state.symbols.constants.has(name)) {
                return {
                    name,
                    type: "i32",
                    baseType: "i32",
                    ptrDepth: 0,
                    dimensions: [],
                    isConst: true
                };
            }
            if (this.state?.symbols?.functions && this.state.symbols.functions.has(name)) {
                const fn = this.state.symbols.functions.get(name);
                return {
                    name,
                    type: fn.returnType || "i32",
                    baseType: fn.returnBaseType || fn.returnType || "i32",
                    ptrDepth: fn.returnPtrDepth || 0,
                    dimensions: [],
                    isFunction: true
                };
            }
            return null;
        }

        resolveStructDef(typeName) {
            if (!typeName || !this.state?.typeTable) return null;
            let cur = this.state.typeTable.get(typeName);
            let guard = 0;
            while (cur && cur.kind === "alias" && cur.target && guard++ < 10) {
                cur = this.state.typeTable.get(cur.target);
            }
            if (cur && (cur.kind === "struct" || cur.kind === "union")) {
                return cur;
            }
            return null;
        }

        resolveFieldInStruct(structTypeName, fieldName) {
            const def = this.resolveStructDef(structTypeName);
            if (!def || !Array.isArray(def.fields)) return null;
            return def.fields.find(f => f.name === fieldName) || null;
        }

        normalizeTypeName(rawType) {
            if (!rawType) return "i32";
            const aliasMap = global.CompilerState?.TYPE_ALIAS_MAP || {};
            if (aliasMap[rawType]) return aliasMap[rawType];
            if (this.state?.typeTable && this.state.typeTable.has(rawType)) {
                const entry = this.state.typeTable.get(rawType);
                if (entry.kind === "enum") return "i32";
                if (entry.kind === "alias" && entry.target) return this.normalizeTypeName(entry.target);
                if (entry.kind === "ptr") return "ptr";
            }
            return rawType;
        }

        resolveFunction(fnInfo, astBlock) {
            this.currentFunction = fnInfo;
            this.scopes = [];
            this.pushScope();

            // Регистрируем параметры функции
            for (const p of (fnInfo.params || [])) {
                const normBase = this.normalizeTypeName(p.baseType || p.type);
                const ptrDepth = p.ptrDepth || (p.type === "ptr" ? 1 : 0);
                this.declareSymbol(p.name, {
                    name: p.name,
                    type: ptrDepth > 0 ? "ptr" : normBase,
                    baseType: normBase,
                    ptrDepth,
                    dimensions: p.dimensions || [],
                    isParam: true
                });
            }

            this.resolveStmt(astBlock);
            this.popScope();
            return astBlock;
        }

        resolveStmt(node) {
            if (!node) return;

            switch (node.kind) {
                case "BlockStmt":
                    this.pushScope();
                    for (const st of (node.body || [])) {
                        this.resolveStmt(st);
                    }
                    this.popScope();
                    break;

                case "VarDeclStmt": {
                    const normBase = this.normalizeTypeName(node.baseType);
                    for (const decl of (node.declarators || [])) {
                        if (!decl || typeof decl !== "object") continue;
                        const dims = [];
                        for (const d of (decl.dimensions || [])) {
                            if (d) this.resolveExpr(d);
                            dims.push(d && d.kind === "Literal" ? d.value : 0);
                        }
                        const ptrDepth = decl.ptrDepth || 0;
                        const effectiveType = (ptrDepth > 0 || dims.length > 0) ? "ptr" : normBase;

                        const meta = {
                            name: decl.name,
                            type: effectiveType,
                            baseType: normBase,
                            ptrDepth,
                            dimensions: dims,
                            isStatic: node.storageClass === "static",
                            isConst: node.storageClass === "const"
                        };
                        decl.resolvedMeta = meta;
                        this.declareSymbol(decl.name, meta);

                        if (decl.initExpr) {
                            this.resolveInitializer(decl.initExpr, meta);
                        }
                    }
                    break;
                }

                case "ExprStmt":
                    if (node.expression) this.resolveExpr(node.expression);
                    break;

                case "IfStmt":
                    if (node.condition) this.resolveExpr(node.condition);
                    if (node.consequent) this.resolveStmt(node.consequent);
                    if (node.alternate) this.resolveStmt(node.alternate);
                    break;

                case "WhileStmt":
                    if (node.condition) this.resolveExpr(node.condition);
                    if (node.body) this.resolveStmt(node.body);
                    break;

                case "ForStmt":
                    this.pushScope();
                    if (node.init) this.resolveStmt(node.init);
                    if (node.condition) this.resolveExpr(node.condition);
                    if (node.update) this.resolveExpr(node.update);
                    if (node.body) this.resolveStmt(node.body);
                    this.popScope();
                    break;

                case "SwitchStmt":
                    if (node.discriminant) this.resolveExpr(node.discriminant);
                    this.pushScope();
                    for (const c of (node.cases || [])) {
                        if (c.test) this.resolveExpr(c.test);
                        for (const st of (c.consequent || [])) {
                            this.resolveStmt(st);
                        }
                    }
                    this.popScope();
                    break;

                case "ReturnStmt":
                    if (node.argument) this.resolveExpr(node.argument);
                    break;

                case "BreakStmt":
                case "ContinueStmt":
                default:
                    break;
            }
        }

        resolveInitializer(initNode, targetMeta) {
            if (!initNode) return;
            if (initNode.kind === "InitializerList") {
                for (const el of (initNode.elements || [])) {
                    this.resolveInitializer(el, targetMeta);
                }
                initNode.resolvedType = targetMeta ? targetMeta.baseType : "i32";
            } else {
                this.resolveExpr(initNode);
            }
        }

        resolveExpr(node) {
            if (!node) return { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] };

            let res = { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] };

            switch (node.kind) {
                case "Literal": {
                    const t = node.literalType || "i32";
                    res = { type: t, baseType: t, ptrDepth: 0, dimensions: [] };
                    break;
                }

                case "Identifier": {
                    const sym = this.lookupSymbol(node.name);
                    if (sym) {
                        res = {
                            type: sym.type,
                            baseType: sym.baseType,
                            ptrDepth: sym.ptrDepth || 0,
                            dimensions: sym.dimensions || [],
                            isStatic: !!sym.isStatic,
                            isConst: !!sym.isConst
                        };
                    } else {
                        res = { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] };
                    }
                    break;
                }

                case "MemberAccess": {
                    const objInfo = this.resolveExpr(node.object);
                    const structName = objInfo.baseType;
                    const fieldDef = this.resolveFieldInStruct(structName, node.member);

                    if (fieldDef) {
                        const fBase = this.normalizeTypeName(fieldDef.baseType || fieldDef.type);
                        const fPtr = fieldDef.ptrDepth || (fieldDef.type === "ptr" ? 1 : 0);
                        const fDims = fieldDef.dimensions || [];
                        res = {
                            type: (fPtr > 0 || fDims.length > 0) ? "ptr" : fBase,
                            baseType: fBase,
                            ptrDepth: fPtr,
                            dimensions: fDims
                        };
                    } else {
                        res = { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] };
                    }
                    break;
                }

                case "ArrayIndex": {
                    const arrInfo = this.resolveExpr(node.array);
                    for (const idxExpr of (node.indices || [])) {
                        this.resolveExpr(idxExpr);
                    }
                    const consumedDims = (node.indices || []).length;
                    const totalDims = (arrInfo.dimensions || []).length;

                    if (totalDims > consumedDims) {
                        res = {
                            type: "ptr",
                            baseType: arrInfo.baseType,
                            ptrDepth: arrInfo.ptrDepth,
                            dimensions: arrInfo.dimensions.slice(consumedDims)
                        };
                    } else {
                        const newPtrDepth = Math.max(0, (arrInfo.ptrDepth || 0) - (totalDims === 0 ? consumedDims : 0));
                        res = {
                            type: newPtrDepth > 0 ? "ptr" : arrInfo.baseType,
                            baseType: arrInfo.baseType,
                            ptrDepth: newPtrDepth,
                            dimensions: []
                        };
                    }
                    break;
                }

                case "CastExpr": {
                    const opInfo = this.resolveExpr(node.operand);
                    const targetBase = this.normalizeTypeName(node.targetType);
                    const ptrDepth = node.ptrDepth || 0;
                    res = {
                        type: ptrDepth > 0 ? "ptr" : targetBase,
                        baseType: targetBase,
                        ptrDepth,
                        dimensions: [],
                        sourceInfo: opInfo
                    };
                    break;
                }

                case "CompoundLiteral": {
                    const targetBase = this.normalizeTypeName(node.targetType);
                    for (const el of (node.elements || [])) {
                        this.resolveInitializer(el, null);
                    }
                    res = {
                        type: targetBase,
                        baseType: targetBase,
                        ptrDepth: 0,
                        dimensions: []
                    };
                    break;
                }

                case "SizeofExpr": {
                    if (!node.isType && node.target && typeof node.target === "object") {
                        this.resolveExpr(node.target);
                    }
                    res = { type: "u32", baseType: "u32", ptrDepth: 0, dimensions: [] };
                    break;
                }

                case "UnaryExpr": {
                    const opInfo = this.resolveExpr(node.operand);
                    if (node.operator === "&") {
                        res = {
                            type: "ptr",
                            baseType: opInfo.baseType,
                            ptrDepth: (opInfo.ptrDepth || 0) + 1,
                            dimensions: opInfo.dimensions || []
                        };
                    } else if (node.operator === "*") {
                        const nextPtr = Math.max(0, (opInfo.ptrDepth || 1) - 1);
                        res = {
                            type: nextPtr > 0 ? "ptr" : opInfo.baseType,
                            baseType: opInfo.baseType,
                            ptrDepth: nextPtr,
                            dimensions: []
                        };
                    } else if (node.operator === "!") {
                        res = { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] };
                    } else {
                        res = Object.assign({}, opInfo);
                    }
                    break;
                }

                case "BinaryExpr": {
                    const lInfo = this.resolveExpr(node.left);
                    const rInfo = this.resolveExpr(node.right);
                    const cmpOps = ["==", "!=", "<", ">", "<=", ">=", "&&", "||"];
                    if (cmpOps.includes(node.operator)) {
                        res = { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] };
                    } else {
                        const promoted = promoteBinaryTypes(lInfo.type, rInfo.type);
                        res = {
                            type: promoted,
                            baseType: promoted === "ptr" ? (lInfo.baseType || rInfo.baseType) : promoted,
                            ptrDepth: promoted === "ptr" ? Math.max(lInfo.ptrDepth || 0, rInfo.ptrDepth || 0) : 0,
                            dimensions: []
                        };
                    }
                    break;
                }

                case "AssignExpr": {
                    const lInfo = this.resolveExpr(node.left);
                    this.resolveExpr(node.right);
                    res = Object.assign({}, lInfo);
                    break;
                }

                case "TernaryExpr": {
                    this.resolveExpr(node.condition);
                    const cInfo = this.resolveExpr(node.consequent);
                    const aInfo = this.resolveExpr(node.alternate);
                    if (cInfo.type === "ptr" || aInfo.type === "ptr") {
                        const ptrSide = cInfo.type === "ptr" ? cInfo : aInfo;
                        res = Object.assign({}, ptrSide);
                    } else {
                        const promoted = promoteBinaryTypes(cInfo.type, aInfo.type);
                        res = { type: promoted, baseType: promoted, ptrDepth: 0, dimensions: [] };
                    }
                    break;
                }

                case "CallExpr": {
                    const calleeInfo = this.resolveExpr(node.callee);
                    for (const arg of (node.args || [])) {
                        this.resolveExpr(arg);
                    }
                    const fnName = node.callee.kind === "Identifier" ? node.callee.name : "";
                    const builtinReturns = {
                        "fopen": { type: "ptr", baseType: "FILE", ptrDepth: 1, dimensions: [] },
                        "fwrite": { type: "u32", baseType: "u32", ptrDepth: 0, dimensions: [] },
                        "fseek": { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] },
                        "fclose": { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] },
                        "printf": { type: "i32", baseType: "i32", ptrDepth: 0, dimensions: [] },
                        "memset": { type: "ptr", baseType: "void", ptrDepth: 1, dimensions: [] },
                        "memcpy": { type: "ptr", baseType: "void", ptrDepth: 1, dimensions: [] }
                    };
                    if (builtinReturns[fnName]) {
                        res = builtinReturns[fnName];
                    } else {
                        res = {
                            type: calleeInfo.type || "i32",
                            baseType: calleeInfo.baseType || "i32",
                            ptrDepth: calleeInfo.ptrDepth || 0,
                            dimensions: []
                        };
                    }
                    break;
                }
            }

            node.resolvedType = res;
            return res;
        }
    }

    function resolveFunctionAst(fnInfo, astBlock, state) {
        const resolver = new AstTypeResolver(state);
        return resolver.resolveFunction(fnInfo, astBlock);
    }

    global.TypeResolver = {
        AstTypeResolver,
        resolveFunctionAst,
        isUnsignedType,
        isFloatType
    };

})(typeof window !== "undefined" ? window : globalThis);


