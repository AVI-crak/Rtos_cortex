/**
 * ArrayRuntime.js — Build #1.01
 * Рантайм-обёртки для многомерных массивов поверх линейных массивов JS / TypedArray.
 * Проверяет выход за границы по каждому измерению [i0][i1][i2]...
 * Поддерживает как полный доступ по всем индексам, так и срез подмассива (row view)
 * при передаче неполного набора индексов (например, VOWEL_PHASE_INIT[row] -> subarray).
 */
(function (global) {
    "use strict";

    /**
     * Выделяет линейный буфер заданного типа и прикрепляет паспорт размерностей.
     * @param {Function} TypedArrayCtor - Int32Array, Float32Array или Array (для структур)
     * @param {Array<number>} dims - Например [2, 33, 444]
     * @param {string} name - Имя массива для диагностики
     * @param {Function} [structFactory] - Фабрика элемента, если массив структур
     */
    function __allocNdArray(TypedArrayCtor, dims, name, structFactory) {
        let total = 1;
        for (let i = 0; i < dims.length; i++) {
            total *= Math.max(1, dims[i] | 0);
        }
        const buf = new TypedArrayCtor(total);
        if (typeof structFactory === "function") {
            for (let i = 0; i < total; i++) {
                buf[i] = structFactory();
            }
        }
        buf.__dims = dims;
        buf.__name = name || "array";
        return buf;
    }

    /**
     * Вычисляет плоский линейный индекс с жёсткой проверкой границ каждого []
     */
    function __resolveFlatIndex(arr, indices) {
        if (!arr) {
            throw new Error("Array access on null/undefined reference");
        }
        const dims = arr.__dims;
        if (!dims) {
            const idx = indices[0] | 0;
            if (idx < 0 || idx >= arr.length) {
                throw new RangeError(`Out of bounds: ${arr.__name || "array"}[${idx}] (len=${arr.length})`);
            }
            return idx;
        }

        if (indices.length > dims.length) {
            throw new Error(`Dimension mismatch for '${arr.__name}': expected at most ${dims.length}D, got ${indices.length}D`);
        }

        let flat = 0;
        for (let d = 0; d < indices.length; d++) {
            const idx = indices[d] | 0;
            const limit = dims[d] | 0;
            if (idx < 0 || idx >= limit) {
                throw new RangeError(
                    `Array index out of bounds in '${arr.__name}': dim #${d} index=${idx}, valid=[0..${limit - 1}]`
                );
            }
            flat = flat * limit + idx;
        }

        // Домножаем на оставшиеся измерения при неполном срезе (например, row в 2D-массиве)
        for (let d = indices.length; d < dims.length; d++) {
            flat *= (dims[d] | 0);
        }

        return flat;
    }

    /**
     * Чтение элемента многомерного массива (или среза подмассива при неполном наборе индексов)
     */
    function __arrGet(arr, indices) {
        const flat = __resolveFlatIndex(arr, indices);
        const dims = arr && arr.__dims;

        // Если передано меньше индексов, чем размерность массива — возвращаем срез (view)
        if (dims && indices.length < dims.length) {
            let subLen = 1;
            for (let d = indices.length; d < dims.length; d++) {
                subLen *= (dims[d] | 0);
            }
            const subDims = dims.slice(indices.length);
            const view = typeof arr.subarray === "function"
                ? arr.subarray(flat, flat + subLen)
                : arr.slice(flat, flat + subLen);
            if (subDims.length > 1) {
                view.__dims = subDims;
            }
            view.__name = `${arr.__name}[${indices.join("][")}]`;
            return view;
        }

        return arr[flat];
    }

    /**
     * Запись элемента многомерного массива: arr[i][j][k] = val -> __arrSet(arr, [i, j, k], val)
     */
    function __arrSet(arr, indices, value) {
        if (arr && arr.__dims && indices.length !== arr.__dims.length) {
            throw new Error(`Dimension mismatch on write for '${arr.__name}': expected ${arr.__dims.length}D, got ${indices.length}D`);
        }
        const flat = __resolveFlatIndex(arr, indices);
        arr[flat] = value;
        return arr[flat];
    }

    /**
     * Возвращает готовый JS-код этих функций для вставки в runnerCode внутри JavaEmitter.js
     */
    function getRuntimeSnippet() {
        return [
            __allocNdArray.toString(),
            __resolveFlatIndex.toString(),
            __arrGet.toString(),
            __arrSet.toString()
        ].join("\n");
    }

    global.ArrayRuntime = {
        __allocNdArray,
        __resolveFlatIndex,
        __arrGet,
        __arrSet,
        getRuntimeSnippet
    };

})(typeof window !== "undefined" ? window : globalThis);


