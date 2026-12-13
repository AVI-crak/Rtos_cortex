/**
 * AstNodes.js — Build #1.02
 * Фабрики типизированных узлов AST для выражений и инструкций языка Си.
 * Согласовано с ExpressionParser #1.05, TypeResolver #1.02 и AstJsEmitter #1.06.
 */
(function (global) {
    "use strict";

    const AstNodes = {
        BlockStmt(body = []) {
            return { kind: "BlockStmt", body };
        },

        VarDeclStmt(baseType, declarators = [], storageClass = null, qualifiers = []) {
            // Обратная совместимость: если передана одиночная строка вместо массива деклараторов
            if (typeof declarators === "string") {
                return {
                    kind: "VarDeclStmt",
                    baseType,
                    storageClass,
                    qualifiers,
                    declarators: [{ name: declarators, ptrDepth: 0, dimensions: [], initExpr: null }]
                };
            }
            return {
                kind: "VarDeclStmt",
                baseType,
                storageClass,
                qualifiers,
                declarators: Array.isArray(declarators) ? declarators : []
            };
        },

        ExprStmt(expression) {
            return { kind: "ExprStmt", expression, expr: expression };
        },

        IfStmt(condition, consequent, alternate = null) {
            return { kind: "IfStmt", condition, consequent, alternate };
        },

        WhileStmt(condition, body) {
            return { kind: "WhileStmt", condition, body };
        },

        ForStmt(init, condition, update, body) {
            return { kind: "ForStmt", init, condition, update, body };
        },

        SwitchStmt(discriminant, cases = []) {
            return { kind: "SwitchStmt", discriminant, cases };
        },

        SwitchCase(test, consequent = []) {
            return { kind: "SwitchCase", test, consequent };
        },

        ReturnStmt(argument = null) {
            return { kind: "ReturnStmt", argument };
        },

        BreakStmt() {
            return { kind: "BreakStmt" };
        },

        ContinueStmt() {
            return { kind: "ContinueStmt" };
        },

        InitializerList(elements = []) {
            return { kind: "InitializerList", elements };
        },

        Literal(value, raw, literalType = "i32") {
            return { kind: "Literal", value, raw, literalType };
        },

        Identifier(name) {
            return { kind: "Identifier", name };
        },

        MemberAccess(operator, object, member) {
            return { kind: "MemberAccess", operator, object, member };
        },

        ArrayIndex(array, indices = []) {
            return { kind: "ArrayIndex", array, indices };
        },

        CastExpr(targetType, ptrDepthOrOperand, maybeOperand) {
            if (maybeOperand !== undefined) {
                return {
                    kind: "CastExpr",
                    targetType,
                    ptrDepth: Number(ptrDepthOrOperand) || 0,
                    operand: maybeOperand,
                    expr: maybeOperand
                };
            }
            return {
                kind: "CastExpr",
                targetType,
                ptrDepth: 0,
                operand: ptrDepthOrOperand,
                expr: ptrDepthOrOperand
            };
        },

        CompoundLiteral(targetType, elements = []) {
            return { kind: "CompoundLiteral", targetType, elements };
        },

        SizeofExpr(target, isType = false) {
            return { kind: "SizeofExpr", target, isType };
        },

        UnaryExpr(operator, operand, isPostfix = false) {
            return { kind: "UnaryExpr", operator, operand, isPostfix };
        },

        BinaryExpr(operator, left, right) {
            return { kind: "BinaryExpr", operator, left, right };
        },

        AssignExpr(operator, left, right) {
            return { kind: "AssignExpr", operator, left, right };
        },

        TernaryExpr(condition, consequent, alternate) {
            return { kind: "TernaryExpr", condition, consequent, alternate };
        },

        CallExpr(callee, args = []) {
            return { kind: "CallExpr", callee, args };
        }
    };

    global.AstNodes = AstNodes;

})(typeof window !== "undefined" ? window : globalThis);


