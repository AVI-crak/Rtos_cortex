/**
 * IdeRunner.js — Build #1.20
 * Модуль сборки, выполнения, навигации по символам и управления виртуальными выходными файлами.
 * - Передаёт все созданные в main() файлы (имя.тип) в глобальный реестр и меню «Сохранить»
 * - Автоматически отправляет созданные .wav файлы в IdeAudio на немедленное проигрывание
 * - Управляет навигацией (Функции / Переменные / Типы) и файловыми операциями проекта
 */
(function (global) {
    "use strict";

    class IdeRunner {
        constructor(options = {}) {
            this.editor = options.editor || global.__ideEditorInstance || null;
            this.audio = options.audio || global.__ideAudioInstance || null;

            this.btnBuildPlay = document.getElementById("btn-build-play");
            this.btnOpen = document.getElementById("btn-open");
            this.fileLoader = document.getElementById("file-loader");
            this.btnSaveToggle = document.getElementById("btn-save-toggle");
            this.saveMenu = document.getElementById("save-menu");
            this.saveActiveFile = document.getElementById("save-active-file");
            this.saveProjectAll = document.getElementById("save-project-all");

            this.sidebar = document.getElementById("sidebar");
            this.sidebarResizer = document.getElementById("sidebar-resizer");
            this.rightDock = document.getElementById("right-dock");
            this.rightResizer = document.getElementById("right-resizer");
            this.btnToggleSidebar = document.getElementById("btn-toggle-sidebar");
            this.toggleScope = document.getElementById("toggle-scope");
            this.toggleKind = document.getElementById("toggle-kind");
            this.symbolList = document.getElementById("symbol-list");

            this.printfOutput = document.getElementById("printf-output");
            this.btnClearLog = document.getElementById("btn-clear-log");

            this.scopeFilter = "global"; // "global" | "local"
            this.kindFilter = "func";    // "func" | "var" | "types"
            this.compiledState = null;

            // Реестр всех выходных файлов (имя.тип -> ArrayBuffer), созданных в main()
            this.exportedFiles = {};

            global.__ideRunnerInstance = this;

            this._bindEvents();
            this._injectViewJsButton();
            this._checkModules();
            this.runParserAndRefreshNav();
        }

        _getEditor() {
            if (!this.editor && global.__ideEditorInstance) {
                this.editor = global.__ideEditorInstance;
            }
            return this.editor;
        }

        _getAudio() {
            if (!this.audio && global.__ideAudioInstance) {
                this.audio = global.__ideAudioInstance;
            }
            return this.audio;
        }

        logPrint(msg) {
            if (!this.printfOutput) return;
            this.printfOutput.textContent += msg + "\n";
            this.printfOutput.scrollTop = this.printfOutput.scrollHeight;
        }

        _normalizeFileName(rawName) {
            const base = String(rawName || "").replace(/^.*[\\/]/, "").trim();
            if (!base) return "";
            if (base.toLowerCase() === "main.c") return "main.c";
            return base;
        }

        _getFilesMap() {
            const ed = this._getEditor();
            if (ed && typeof ed.getFiles === "function") {
                return ed.getFiles();
            }
            if (ed && ed.files) {
                return ed.files;
            }
            return { "main.c": "" };
        }

        _getActiveFileName() {
            const ed = this._getEditor();
            if (ed && typeof ed.getActiveFileName === "function") {
                return ed.getActiveFileName();
            }
            return (ed && ed.activeFile) || "main.c";
        }

        _applyFilesToEditor(filesMap, activeName) {
            const ed = this._getEditor();
            if (!ed) return;
            if (typeof ed.setFiles === "function") {
                ed.setFiles(filesMap, activeName);
            } else {
                ed.files = filesMap;
                if (activeName && typeof ed.switchFile === "function") {
                    ed.switchFile(activeName);
                }
            }
        }

        _checkModules() {
            const checks = [
                { flag: "__missingCompilerState", name: "CompilerState.js", ok: () => !!global.CompilerState },
                { flag: "__missingMasking", name: "Masking.js", ok: () => !!global.CompilerState?.step01_Masking },
                { flag: "__missingPreprocessor", name: "Preprocessor.js", ok: () => !!global.CompilerState?.step02_Preprocess },
                { flag: "__missingParser", name: "Parser.js", ok: () => !!global.CompilerState?.Lexer },
                { flag: "__missingParserCore", name: "ParserCore.js", ok: () => !!global.CompilerState?.ParserCore },
                { flag: "__missingParserBaseRules", name: "ParserBaseRules.js", ok: () => !!global.ParserRules?.parseDeclaration },
                { flag: "__missingParserStructRules", name: "ParserStructRules.js", ok: () => !!global.ParserRules?.parseStructOrUnion },
                { flag: "__missingParserEnumRules", name: "ParserEnumRules.js", ok: () => !!global.ParserRules?.parseEnumDeclaration },
                { flag: "__missingArrayRuntime", name: "ArrayRuntime.js", ok: () => !!global.ArrayRuntime },
                { flag: "__missingArrayHelperRules", name: "ArrayHelperRules.js", ok: () => !!global.ArrayHelperRules },
                { flag: "__missingParserFunctionRules", name: "ParserFunctionRules.js", ok: () => !!global.ParserRules?.parseFunction },
                { flag: "__missingParserDispatcher", name: "ParserDispatcher.js", ok: () => !!global.ParserRules?.runFullParsePipeline },
                { flag: "__missingAstNodes", name: "AstNodes.js", ok: () => !!global.AstNodes },
                { flag: "__missingExpressionParser", name: "ExpressionParser.js", ok: () => !!global.ExpressionParser },
                { flag: "__missingTypeResolver", name: "TypeResolver.js", ok: () => !!global.TypeResolver },
                { flag: "__missingAstJsEmitter", name: "AstJsEmitter.js", ok: () => !!global.AstJsEmitter },
                { flag: "__missingJavaEmitter", name: "JavaEmitter.js", ok: () => !!global.JavaEmitter },
                { flag: "__missingSpek", name: "spek.js", ok: () => !!global.Cool96Spectrum }
            ];

            for (const c of checks) {
                if (global[c.flag] || !c.ok()) {
                    this.logPrint(`[Внимание] Модуль ${c.name} не загружен. Проверьте наличие файла рядом с index.html.`);
                }
            }
        }

        findSymbolLocation(symbolName) {
            const files = this._getFilesMap();
            const active = this._getActiveFileName();
            if (!symbolName) return { file: active, line: 1 };

            const re = new RegExp(`\\b${symbolName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
            const ordered = ["main.c", ...Object.keys(files).filter(k => k !== "main.c")];

            for (const fName of ordered) {
                if (!files[fName]) continue;
                const lines = files[fName].split("\n");
                for (let i = 0; i < lines.length; i++) {
                    if (re.test(lines[i])) return { file: fName, line: i + 1 };
                }
            }
            return { file: active, line: 1 };
        }

        runParserAndRefreshNav() {
            const csMod = global.CompilerState;
            const prMod = global.ParserRules;
            if (!csMod || !prMod || !prMod.runFullParsePipeline) return null;

            try {
                const files = this._getFilesMap();
                const cState = csMod.createInitialState(files);
                prMod.runFullParsePipeline(cState, "main.c");
                this.compiledState = cState;

                const userTypes = new Set();
                if (cState.typeTable) {
                    for (const key of cState.typeTable.keys()) {
                        if (!key.startsWith("__anon_")) userTypes.add(key);
                    }
                }
                const ed = this._getEditor();
                if (ed && typeof ed.setUserTypes === "function") {
                    ed.setUserTypes(userTypes);
                }

                this.renderSymbolList();
                return cState;
            } catch (_) {
                return null;
            }
        }

        renderSymbolList() {
            if (!this.symbolList) return;
            this.symbolList.innerHTML = "";
            const parsed = this.compiledState;
            if (!parsed || !parsed.symbols) return;

            const activeFile = this._getActiveFileName();
            const items = [];

            if (this.kindFilter === "func") {
                for (const [name, fn] of parsed.symbols.functions.entries()) {
                    const loc = this.findSymbolLocation(name);
                    if (this.scopeFilter === "local" && loc.file !== activeFile) continue;
                    items.push({
                        label: `${fn.name}()`,
                        badge: fn.returnType || "void",
                        file: loc.file,
                        line: loc.line
                    });
                }
            } else if (this.kindFilter === "var") {
                for (const [name, v] of parsed.symbols.globals.entries()) {
                    if (v.kind === "enum_const") continue;
                    const loc = this.findSymbolLocation(name);
                    if (this.scopeFilter === "local" && loc.file !== activeFile) continue;
                    const dimsLabel = (v.dimensions && v.dimensions.length) ? `[${v.dimensions.join("][")}]` : "";
                    items.push({
                        label: `${name}${dimsLabel}`,
                        badge: v.baseType || v.type || "var",
                        file: loc.file,
                        line: loc.line
                    });
                }
            } else if (this.kindFilter === "types") {
                if (parsed.typeTable) {
                    for (const [name, def] of parsed.typeTable.entries()) {
                        if (name.startsWith("__anon_")) continue;
                        const loc = this.findSymbolLocation(name);
                        if (this.scopeFilter === "local" && loc.file !== activeFile) continue;
                        items.push({
                            label: name,
                            badge: def.kind || "type",
                            file: loc.file,
                            line: loc.line
                        });
                    }
                }
            }

            if (items.length === 0) {
                const empty = document.createElement("div");
                empty.style.padding = "10px";
                empty.style.color = "var(--text-muted)";
                empty.textContent = "Нет элементов в выбранном фильтре";
                this.symbolList.appendChild(empty);
                return;
            }

            for (const item of items) {
                const row = document.createElement("div");
                row.className = "symbol-item";
                row.innerHTML = `<span>${item.label}</span><span class="symbol-badge">${item.badge}</span>`;
                row.addEventListener("click", () => {
                    const ed = this._getEditor();
                    if (ed && typeof ed.switchFile === "function") {
                        ed.switchFile(item.file, item.line);
                    }
                });
                this.symbolList.appendChild(row);
            }
        }

        _triggerDownload(blob, fileName) {
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }

        /**
         * Публикует все созданные в main() файлы (имя.тип) для внешнего обнаружения
         * и добавляет пункты сохранения/проигрывания в выпадающее меню «Сохранить».
         */
        _publishExportedFiles(exportedMap) {
            this.exportedFiles = exportedMap || {};
            global.__exportedFiles = this.exportedFiles;

            const entries = Object.entries(this.exportedFiles);
            const audioCtrl = this._getAudio();

            // 1. Обновляем выпадающее меню «Сохранить» — добавляем все созданные программой файлы
            if (this.saveMenu) {
                const oldDynamic = this.saveMenu.querySelectorAll('[data-exported-item="1"]');
                oldDynamic.forEach(el => el.remove());

                for (const [fName, ab] of entries) {
                    if (!(ab instanceof ArrayBuffer)) continue;
                    const isWav = fName.toLowerCase().endsWith(".wav");

                    const itemBtn = document.createElement("button");
                    itemBtn.type = "button";
                    itemBtn.className = "dropdown-item";
                    itemBtn.dataset.exportedItem = "1";
                    itemBtn.textContent = isWav
                        ? `🔊 ${fName} (${ab.byteLength} Б) — скачать`
                        : `⬇ ${fName} (${ab.byteLength} Б)`;
                    itemBtn.title = "Сохранить файл, созданный программой, на диск";
                    itemBtn.addEventListener("click", () => {
                        const mime = isWav ? "audio/wav" : "application/octet-stream";
                        this._triggerDownload(new Blob([ab], { type: mime }), fName);
                    });
                    this.saveMenu.appendChild(itemBtn);
                }
            }

            // 2. Оповещаем внешние модули через CustomEvent
            if (typeof global.dispatchEvent === "function" && typeof CustomEvent === "function") {
                global.dispatchEvent(new CustomEvent("mcu-files-exported", {
                    detail: {
                        files: this.exportedFiles,
                        names: entries.map(([k]) => k)
                    }
                }));
            }

            // 3. Автоматически загружаем и сразу запускаем на проигрывание первый валидный .wav файл
            const wavEntry = entries.find(
                ([k, buf]) => k.toLowerCase().endsWith(".wav") && buf instanceof ArrayBuffer && buf.byteLength >= 44
            );

            if (wavEntry && audioCtrl) {
                const [wavName, wavBuf] = wavEntry;
                const loaded = audioCtrl.loadWavBuffer(wavName, wavBuf);
                if (loaded) {
                    this.logPrint(`[Аудио] Файл '${wavName}' (${wavBuf.byteLength} байт) загружен в плеер.`);
                    audioCtrl.playFrom(0);
                }
            }
        }

        buildAndRun() {
            const audioCtrl = this._getAudio();
            if (audioCtrl) audioCtrl.stop();

            const csMod = global.CompilerState;
            const prMod = global.ParserRules;
            if (!csMod || !prMod || !prMod.runFullParsePipeline) {
                this.logPrint("[Ошибка] Модули парсера не загружены.");
                return;
            }

            try {
                const files = this._getFilesMap();
                const parsed = csMod.createInitialState(files);
                prMod.runFullParsePipeline(parsed, "main.c");
                this.compiledState = parsed;

                const userTypes = new Set();
                if (parsed.typeTable) {
                    for (const key of parsed.typeTable.keys()) {
                        if (!key.startsWith("__anon_")) userTypes.add(key);
                    }
                }
                const ed = this._getEditor();
                if (ed && typeof ed.setUserTypes === "function") {
                    ed.setUserTypes(userTypes);
                }
                this.renderSymbolList();

                const fnCount = parsed.symbols.functions.size;
                const varCount = parsed.symbols.globals.size;
                const stCount = parsed.symbols.structs ? parsed.symbols.structs.size : 0;
                const unCount = parsed.symbols.unions ? parsed.symbols.unions.size : 0;
                const enCount = parsed.symbols.enums ? parsed.symbols.enums.size : 0;
                this.logPrint(`[Парсер] Функций: ${fnCount} | Переменных: ${varCount} | Struct: ${stCount} | Union: ${unCount} | Enum: ${enCount}`);

                if (Array.isArray(parsed.diagnostics)) {
                    for (const d of parsed.diagnostics) {
                        this.logPrint(`[Диагностика ${d.stage}] ${d.message} (pos=${d.pos})`);
                    }
                }

                if (!global.JavaEmitter || typeof global.JavaEmitter.executeStep10 !== "function") {
                    this.logPrint("[Ошибка] Модуль JavaEmitter.js не загружен.");
                    return;
                }

                global.JavaEmitter.executeStep10(parsed);

                if (parsed.artifacts && Array.isArray(parsed.artifacts.stdout)) {
                    for (const line of parsed.artifacts.stdout) {
                        this.logPrint(line);
                    }
                }

                // Собираем все созданные программой файлы (имя.тип -> ArrayBuffer)
                const rawMap = (global.JavaEmitter.lastWavFiles && Object.keys(global.JavaEmitter.lastWavFiles).length)
                    ? global.JavaEmitter.lastWavFiles
                    : (parsed.artifacts && parsed.artifacts.wavFiles) || {};

                const cleanExported = {};
                for (const [k, v] of Object.entries(rawMap)) {
                    if (v instanceof ArrayBuffer) {
                        cleanExported[k] = v;
                    } else if (typeof v === "string" && v.length > 0) {
                        const bin = atob(v);
                        const bytes = new Uint8Array(bin.length);
                        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                        cleanExported[k] = bytes.buffer;
                    }
                }

                this._publishExportedFiles(cleanExported);
            } catch (err) {
                this.logPrint(`[Ошибка сборки] ${err.stack || err.message}`);
            }
        }

        async _handleFileUpload(fileList) {
            const files = Array.from(fileList || []);
            if (!files.length) return;

            const currentFiles = Object.assign({}, this._getFilesMap());
            let nextActive = this._getActiveFileName();
            const audioCtrl = this._getAudio();

            for (const f of files) {
                const normName = this._normalizeFileName(f.name);
                const lower = normName.toLowerCase();

                if (lower.endsWith(".json")) {
                    try {
                        const obj = JSON.parse(await f.text());
                        if (obj && typeof obj.files === "object") {
                            const loadedFiles = {};
                            for (const [k, content] of Object.entries(obj.files)) {
                                const cleanKey = this._normalizeFileName(k);
                                if (cleanKey && typeof content === "string") {
                                    loadedFiles[cleanKey] = content;
                                }
                            }
                            if (loadedFiles["main.c"] === undefined) {
                                loadedFiles["main.c"] = currentFiles["main.c"] || "";
                            }
                            Object.keys(currentFiles).forEach(k => delete currentFiles[k]);
                            Object.assign(currentFiles, loadedFiles);
                            nextActive = "main.c";
                            this.logPrint(`[Проект] Загружен проект '${normName}' (файлов: ${Object.keys(currentFiles).length}).`);
                        }
                    } catch (err) {
                        this.logPrint(`[Ошибка] Не удалось прочитать проект '${normName}': ${err.message}`);
                    }
                } else if (lower.endsWith(".wav")) {
                    const buf = await f.arrayBuffer();
                    this.exportedFiles[normName] = buf;
                    if (audioCtrl) {
                        audioCtrl.loadWavBuffer(normName, buf);
                        audioCtrl.playFrom(0);
                    }
                    this.logPrint(`[WAV] Загружен аудиофайл '${normName}' (${buf.byteLength} байт).`);
                } else if (lower.endsWith(".c") || lower.endsWith(".h")) {
                    currentFiles[normName] = await f.text();
                    nextActive = normName;
                    this.logPrint(`[Файл] Подключён файл '${normName}'.`);
                }
            }

            this._applyFilesToEditor(currentFiles, nextActive);
            this.runParserAndRefreshNav();
        }

        _bindEvents() {
            if (this.btnBuildPlay) {
                this.btnBuildPlay.addEventListener("click", () => this.buildAndRun());
            }

            if (this.btnOpen && this.fileLoader) {
                this.btnOpen.addEventListener("click", () => this.fileLoader.click());
                this.fileLoader.addEventListener("change", async (e) => {
                    await this._handleFileUpload(e.target.files);
                    this.fileLoader.value = "";
                });
            }

            if (this.btnSaveToggle && this.saveMenu) {
                this.btnSaveToggle.addEventListener("click", (e) => {
                    e.stopPropagation();
                    if (this.saveActiveFile) {
                        this.saveActiveFile.textContent = this._getActiveFileName();
                    }
                    this.saveMenu.classList.toggle("open");
                });
                global.addEventListener("click", () => this.saveMenu.classList.remove("open"));
            }

            if (this.saveActiveFile) {
                this.saveActiveFile.addEventListener("click", () => {
                    const files = this._getFilesMap();
                    const active = this._getActiveFileName();
                    const content = files[active] || "";
                    this._triggerDownload(new Blob([content], { type: "text/plain;charset=utf-8" }), active);
                });
            }

            if (this.saveProjectAll) {
                this.saveProjectAll.addEventListener("click", () => {
                    const files = this._getFilesMap();
                    const payload = JSON.stringify({ files }, null, 2);
                    this._triggerDownload(new Blob([payload], { type: "application/json;charset=utf-8" }), "mcu_synth_project.json");
                });
            }

            if (this.btnClearLog && this.printfOutput) {
                this.btnClearLog.addEventListener("click", () => {
                    this.printfOutput.textContent = "";
                });
            }

            if (this.toggleScope) {
                this.toggleScope.addEventListener("click", () => {
                    this.scopeFilter = this.scopeFilter === "global" ? "local" : "global";
                    this.toggleScope.textContent = this.scopeFilter === "global" ? "Глобально" : "Локально";
                    this.renderSymbolList();
                });
            }

            if (this.toggleKind) {
                this.toggleKind.addEventListener("click", () => {
                    if (this.kindFilter === "func") {
                        this.kindFilter = "var";
                        this.toggleKind.textContent = "Переменные";
                    } else if (this.kindFilter === "var") {
                        this.kindFilter = "types";
                        this.toggleKind.textContent = "Типы / Struct";
                    } else {
                        this.kindFilter = "func";
                        this.toggleKind.textContent = "Функции";
                    }
                    this.renderSymbolList();
                });
            }

            if (this.btnToggleSidebar && this.sidebar) {
                this.btnToggleSidebar.addEventListener("click", () => {
                    const isClosed = this.sidebar.classList.toggle("collapsed");
                    if (this.sidebarResizer) this.sidebarResizer.classList.toggle("hidden", isClosed);
                    this.btnToggleSidebar.classList.toggle("active", !isClosed);
                    const ed = this._getEditor();
                    if (ed && typeof ed.updateGutter === "function") ed.updateGutter();
                });
            }

            // Ресайзеры панелей
            let dragTarget = null;
            if (this.sidebarResizer) {
                this.sidebarResizer.addEventListener("mousedown", (e) => {
                    e.preventDefault();
                    dragTarget = "left";
                    this.sidebarResizer.classList.add("dragging");
                });
            }
            if (this.rightResizer) {
                this.rightResizer.addEventListener("mousedown", (e) => {
                    e.preventDefault();
                    dragTarget = "right";
                    this.rightResizer.classList.add("dragging");
                });
            }
            global.addEventListener("mousemove", (e) => {
                if (!dragTarget) return;
                if (dragTarget === "left" && this.sidebar) {
                    this.sidebar.style.width = Math.max(150, Math.min(480, e.clientX)) + "px";
                    const ed = this._getEditor();
                    if (ed && typeof ed.updateGutter === "function") ed.updateGutter();
                } else if (dragTarget === "right" && this.rightDock) {
                    this.rightDock.style.width = Math.max(200, Math.min(760, global.innerWidth - e.clientX)) + "px";
                    const ed = this._getEditor();
                    if (ed && typeof ed.updateGutter === "function") ed.updateGutter();
                    const audioCtrl = this._getAudio();
                    if (audioCtrl) audioCtrl.drawWaveform();
                }
            });
            global.addEventListener("mouseup", () => {
                if (dragTarget) {
                    if (this.sidebarResizer) this.sidebarResizer.classList.remove("dragging");
                    if (this.rightResizer) this.rightResizer.classList.remove("dragging");
                    dragTarget = null;
                }
            });
        }

        _injectViewJsButton() {
            if (!this.btnClearLog || !this.btnClearLog.parentElement || document.getElementById("btn-view-js")) return;
            const btnJs = document.createElement("button");
            btnJs.type = "button";
            btnJs.id = "btn-view-js";
            btnJs.className = this.btnClearLog.className;
            btnJs.style.marginRight = "6px";
            btnJs.textContent = "JS-код";
            btnJs.title = "Показать сгенерированный код транслятора в терминале";
            btnJs.addEventListener("click", () => {
                const code = (global.JavaEmitter && global.JavaEmitter.lastGeneratedCode)
                    || this.compiledState?.artifacts?.javaSource
                    || "";
                if (!code) {
                    this.logPrint("[JS-код] Сначала нажмите «▶ Собрать и проиграть».");
                    return;
                }
                this.printfOutput.textContent = code
                    .split("\n")
                    .map((line, i) => `${String(i + 1).padStart(4, " ")} | ${line}`)
                    .join("\n");
                this.printfOutput.scrollTop = 0;
            });
            this.btnClearLog.parentElement.insertBefore(btnJs, this.btnClearLog);
        }
    }

    global.IdeRunner = IdeRunner;

})(typeof window !== "undefined" ? window : globalThis);


