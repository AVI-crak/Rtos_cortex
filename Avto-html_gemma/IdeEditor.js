/**
 * IdeEditor.js — Build #1.10
 * Автономный модуль редактора кода Си:
 *   - Управление вкладками файлов (main.c всегда крайний слева)
 *   - Адаптивная подсветка синтаксиса (включая пользовательские struct / union / enum / typedef)
 *   - Гуттер нумерации строк с учётом переноса длинных строк по словам
 *   - Сквозной поиск по всем подключённым файлам проекта
 */
(function (global) {
    "use strict";

    const DEFAULT_MAIN_C = `#include <stdio.h>

int main(void) {
    printf("Привет, мир!\\n");
    return 0;
}
`;

    global.DEFAULT_MAIN_C = DEFAULT_MAIN_C;

    class IdeEditor {
        constructor(options = {}) {
            this.files = Object.assign({ "main.c": DEFAULT_MAIN_C }, options.files || {});
            if (this.files["main.c"] === undefined) {
                this.files["main.c"] = DEFAULT_MAIN_C;
            }

            this.activeFile = "main.c";
            this.fontSize = 14;
            this.highlightedLine = -1;
            this.searchMatches = [];
            this.searchIndex = -1;
            this.userTypes = new Set();
            this.onCodeChange = typeof options.onCodeChange === "function" ? options.onCodeChange : null;

            this.el = {
                fileTabs: document.getElementById("file-tabs"),
                gutter: document.getElementById("editor-gutter"),
                codeSurface: document.getElementById("code-surface"),
                codeHighlight: document.getElementById("code-highlight"),
                codeTextarea: document.getElementById("code-textarea"),
                saveActiveFile: document.getElementById("save-active-file"),
                searchInput: document.getElementById("search-input"),
                searchCount: document.getElementById("search-count"),
                searchPrev: document.getElementById("search-prev"),
                searchNext: document.getElementById("search-next"),
                btnFontDec: document.getElementById("btn-font-dec"),
                btnFontInc: document.getElementById("btn-font-inc"),
                sidebar: document.getElementById("sidebar"),
                sidebarResizer: document.getElementById("sidebar-resizer"),
                rightDock: document.getElementById("right-dock"),
                rightResizer: document.getElementById("right-resizer"),
                btnToggleSidebar: document.getElementById("btn-toggle-sidebar")
            };

            this._inputTimer = null;
            this._dragTarget = null;

            this._bindEvents();
            this.renderTabs();
            this.loadActiveFile();
        }

        // =====================================================================
        // ПУБЛИЧНОЕ API ДЛЯ СИНХРОНИЗАЦИИ С IdeRunner.js
        // =====================================================================
        getFiles() {
            if (this.el.codeTextarea && this.activeFile) {
                this.files[this.activeFile] = this.el.codeTextarea.value;
            }
            return this.files;
        }

        getActiveFileName() {
            return this.activeFile;
        }

        setFiles(nextFiles, targetActiveFile) {
            this.files = Object.assign({}, nextFiles || {});
            if (Object.keys(this.files).length === 0) {
                this.files["main.c"] = DEFAULT_MAIN_C;
            }

            const ordered = this.getOrderedFileNames();
            const nextActive = (targetActiveFile && this.files[targetActiveFile] !== undefined)
                ? targetActiveFile
                : (this.files["main.c"] !== undefined ? "main.c" : ordered[0]);

            this.activeFile = nextActive;
            this.highlightedLine = -1;
            this.renderTabs();
            this.loadActiveFile();
        }

        setUserTypes(typeNames) {
            this.userTypes = new Set(typeNames || []);
            this.syncRender();
        }

        getOrderedFileNames() {
            const names = Object.keys(this.files);
            const others = names.filter(n => n !== "main.c");
            return this.files["main.c"] !== undefined ? ["main.c", ...others] : others;
        }

        // =====================================================================
        // ВКЛАДКИ ФАЙЛОВ
        // =====================================================================
        renderTabs() {
            if (!this.el.fileTabs) return;
            const ordered = this.getOrderedFileNames();
            this.el.fileTabs.innerHTML = "";

            for (const name of ordered) {
                const tab = document.createElement("div");
                tab.className = "file-tab" + (name === this.activeFile ? " active" : "");
                tab.textContent = name;
                tab.addEventListener("click", () => this.switchFile(name));

                if (name !== "main.c") {
                    const closeBtn = document.createElement("span");
                    closeBtn.className = "file-tab-close";
                    closeBtn.textContent = "✕";
                    closeBtn.title = "Удалить файл из проекта";
                    closeBtn.addEventListener("click", (e) => {
                        e.stopPropagation();
                        delete this.files[name];
                        if (this.activeFile === name) {
                            this.activeFile = "main.c";
                        }
                        this.renderTabs();
                        this.loadActiveFile();
                        if (this.onCodeChange) this.onCodeChange();
                    });
                    tab.appendChild(closeBtn);
                }

                this.el.fileTabs.appendChild(tab);
            }

            if (this.el.saveActiveFile) {
                this.el.saveActiveFile.textContent = this.activeFile;
            }
        }

        switchFile(fileName, lineToHighlight = -1) {
            if (this.files[fileName] === undefined) return;
            if (this.el.codeTextarea && this.activeFile && this.files[this.activeFile] !== undefined) {
                this.files[this.activeFile] = this.el.codeTextarea.value;
            }
            this.activeFile = fileName;
            this.highlightedLine = lineToHighlight;
            this.renderTabs();
            this.loadActiveFile();
            if (lineToHighlight > 0) {
                this.scrollToLine(lineToHighlight);
            }
        }

        loadActiveFile() {
            if (!this.el.codeTextarea) return;
            this.el.codeTextarea.value = this.files[this.activeFile] !== undefined
                ? this.files[this.activeFile]
                : "";
            this.syncRender();
        }

        // =====================================================================
        // ПОДСВЕТКА СИНТАКСИСА СИ И ГУТТЕР СТРОК
        // =====================================================================
        highlightCSyntax(text, hlLineNumber) {
            const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
            const lines = String(text || "").split("\n");

            const tokenRegex = /(\/\/.*$|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|^\s*#\s*[a-zA-Z_]+|\b(?:if|else|while|for|do|switch|case|default|return|sizeof|break|continue|goto|struct|union|enum|typedef|const|static|volatile|extern|inline|register|restrict)\b|\b(?:void|char|short|int|long|float|double|signed|unsigned|bool|_Bool|int8_t|uint8_t|int16_t|uint16_t|int32_t|uint32_t|int64_t|uint64_t|size_t|FILE)\b|\b0x[0-9a-fA-F]+[uUlL]*|\b\d+(?:\.\d+)?[fFuUlL]*\b|\b[A-Za-z_]\w*\b)/gm;

            return lines.map((line, idx) => {
                const lineNum = idx + 1;
                let result = "";
                let lastIdx = 0;
                tokenRegex.lastIndex = 0;
                let m;

                while ((m = tokenRegex.exec(line)) !== null) {
                    result += esc(line.slice(lastIdx, m.index));
                    const tok = m[0];
                    let cls = "";

                    if (tok.startsWith("//") || tok.startsWith("/*")) cls = "tok-com";
                    else if (tok.startsWith('"') || tok.startsWith("'")) cls = "tok-str";
                    else if (tok.trim().startsWith("#")) cls = "tok-pre";
                    else if (/^(?:0x|\d)/.test(tok)) cls = "tok-num";
                    else if (/^(?:if|else|while|for|do|switch|case|default|return|sizeof|break|continue|goto|struct|union|enum|typedef|const|static|volatile|extern|inline|register|restrict)$/.test(tok)) cls = "tok-kw";
                    else if (/^(?:void|char|short|int|long|float|double|signed|unsigned|bool|_Bool|int8_t|uint8_t|int16_t|uint16_t|int32_t|uint32_t|int64_t|uint64_t|size_t|FILE)$/.test(tok)) cls = "tok-type";
                    else if (this.userTypes.has(tok)) cls = "tok-usertype";

                    result += cls ? `<span class="${cls}">${esc(tok)}</span>` : esc(tok);
                    lastIdx = m.index + tok.length;
                }

                result += esc(line.slice(lastIdx));
                if (result === "") result = " ";
                return lineNum === hlLineNumber ? `<span class="hl-line-bg">${result}</span>` : result;
            }).join("\n");
        }

        updateGutterWithWrap() {
            if (!this.el.codeTextarea || !this.el.gutter) return;
            const text = this.el.codeTextarea.value;
            const lines = text.split("\n");
            const style = window.getComputedStyle(this.el.codeTextarea);
            const availWidth = Math.max(80, this.el.codeTextarea.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));

            const probe = document.createElement("span");
            probe.style.fontFamily = style.fontFamily;
            probe.style.fontSize = style.fontSize;
            probe.style.visibility = "hidden";
            probe.textContent = "MMMMMMMMMM";
            document.body.appendChild(probe);
            const charWidth = Math.max(5, probe.getBoundingClientRect().width / 10);
            document.body.removeChild(probe);

            const maxCharsPerRow = Math.max(8, Math.floor(availWidth / charWidth));
            let gutterHtml = "";

            for (let i = 0; i < lines.length; i++) {
                const lineNum = i + 1;
                const raw = lines[i];
                const isHl = lineNum === this.highlightedLine ? " hl" : "";

                let visualRows = 1;
                let cursor = 0;
                while (raw.length - cursor > maxCharsPerRow) {
                    let breakPos = raw.lastIndexOf(" ", cursor + maxCharsPerRow);
                    if (breakPos <= cursor) {
                        breakPos = cursor + maxCharsPerRow;
                    } else {
                        breakPos += 1;
                    }
                    cursor = breakPos;
                    visualRows++;
                }

                gutterHtml += `<div class="gutter-row${isHl}">${lineNum}</div>`;
                for (let r = 1; r < visualRows; r++) {
                    gutterHtml += `<div class="gutter-row${isHl}">&nbsp;</div>`;
                }
            }

            this.el.gutter.innerHTML = gutterHtml;
            if (this.el.codeSurface) {
                this.el.gutter.scrollTop = this.el.codeSurface.scrollTop;
            }
        }

        syncRender() {
            if (!this.el.codeTextarea || !this.el.codeHighlight) return;
            const val = this.el.codeTextarea.value;
            this.files[this.activeFile] = val;
            this.el.codeHighlight.innerHTML = this.highlightCSyntax(val, this.highlightedLine);
            this.el.codeTextarea.style.height = "auto";
            const minH = this.el.codeSurface ? this.el.codeSurface.clientHeight : 200;
            this.el.codeTextarea.style.height = Math.max(minH, this.el.codeHighlight.scrollHeight) + "px";
            this.updateGutterWithWrap();
        }

        scrollToLine(lineNum) {
            if (!this.el.codeSurface) return;
            const lineHeightPx = this.fontSize * 1.5;
            this.el.codeSurface.scrollTop = Math.max(0, (lineNum - 4) * lineHeightPx);
            if (this.el.gutter) {
                this.el.gutter.scrollTop = this.el.codeSurface.scrollTop;
            }
        }

        // =====================================================================
        // ПОИСК ПО ФАЙЛАМ И УПРАВЛЕНИЕ ПАНЕЛЯМИ
        // =====================================================================
        updateSearchMatches() {
            if (!this.el.searchInput || !this.el.searchCount) return;
            const query = this.el.searchInput.value.trim().toLowerCase();
            this.searchMatches = [];
            this.searchIndex = -1;

            if (!query) {
                this.el.searchCount.textContent = "0/0";
                return;
            }

            for (const fileName of this.getOrderedFileNames()) {
                const lines = String(this.files[fileName] || "").split("\n");
                for (let i = 0; i < lines.length; i++) {
                    if (lines[i].toLowerCase().includes(query)) {
                        this.searchMatches.push({ file: fileName, line: i + 1 });
                    }
                }
            }

            if (this.searchMatches.length > 0) {
                this.searchIndex = 0;
                this.jumpToSearchMatch(0);
            } else {
                this.el.searchCount.textContent = "0/0";
            }
        }

        jumpToSearchMatch(idx) {
            if (this.searchMatches.length === 0) return;
            this.searchIndex = (idx + this.searchMatches.length) % this.searchMatches.length;
            const hit = this.searchMatches[this.searchIndex];
            if (this.el.searchCount) {
                this.el.searchCount.textContent = `${this.searchIndex + 1}/${this.searchMatches.length}`;
            }
            this.switchFile(hit.file, hit.line);
        }

        _applyFontSize() {
            document.documentElement.style.setProperty("--code-font-size", this.fontSize + "px");
            this.syncRender();
        }

        _bindEvents() {
            if (this.el.codeTextarea) {
                this.el.codeTextarea.addEventListener("input", () => {
                    this.highlightedLine = -1;
                    this.files[this.activeFile] = this.el.codeTextarea.value;
                    clearTimeout(this._inputTimer);
                    this._inputTimer = setTimeout(() => {
                        this.syncRender();
                        if (this.onCodeChange) this.onCodeChange();
                    }, 150);
                });
            }

            if (this.el.codeSurface) {
                this.el.codeSurface.addEventListener("scroll", () => {
                    if (this.el.gutter) this.el.gutter.scrollTop = this.el.codeSurface.scrollTop;
                });
            }

            if (this.el.searchInput) {
                this.el.searchInput.addEventListener("input", () => this.updateSearchMatches());
            }
            if (this.el.searchNext) {
                this.el.searchNext.addEventListener("click", () => this.jumpToSearchMatch(this.searchIndex + 1));
            }
            if (this.el.searchPrev) {
                this.el.searchPrev.addEventListener("click", () => this.jumpToSearchMatch(this.searchIndex - 1));
            }

            if (this.el.btnFontInc) {
                this.el.btnFontInc.addEventListener("click", () => {
                    this.fontSize = Math.min(26, this.fontSize + 1);
                    this._applyFontSize();
                });
            }
            if (this.el.btnFontDec) {
                this.el.btnFontDec.addEventListener("click", () => {
                    this.fontSize = Math.max(10, this.fontSize - 1);
                    this._applyFontSize();
                });
            }

            if (this.el.btnToggleSidebar && this.el.sidebar) {
                this.el.btnToggleSidebar.addEventListener("click", () => {
                    const isClosed = this.el.sidebar.classList.toggle("collapsed");
                    if (this.el.sidebarResizer) this.el.sidebarResizer.classList.toggle("hidden", isClosed);
                    this.el.btnToggleSidebar.classList.toggle("active", !isClosed);
                    this.updateGutterWithWrap();
                });
            }

            if (this.el.sidebarResizer) {
                this.el.sidebarResizer.addEventListener("mousedown", (e) => {
                    e.preventDefault();
                    this._dragTarget = "left";
                    this.el.sidebarResizer.classList.add("dragging");
                });
            }

            if (this.el.rightResizer) {
                this.el.rightResizer.addEventListener("mousedown", (e) => {
                    e.preventDefault();
                    this._dragTarget = "right";
                    this.el.rightResizer.classList.add("dragging");
                });
            }

            window.addEventListener("mousemove", (e) => {
                if (!this._dragTarget) return;
                if (this._dragTarget === "left" && this.el.sidebar) {
                    const newWidth = Math.max(150, Math.min(480, e.clientX));
                    this.el.sidebar.style.width = newWidth + "px";
                    this.updateGutterWithWrap();
                } else if (this._dragTarget === "right" && this.el.rightDock) {
                    const newRightWidth = Math.max(200, Math.min(760, window.innerWidth - e.clientX));
                    this.el.rightDock.style.width = newRightWidth + "px";
                    this.updateGutterWithWrap();
                }
            });

            window.addEventListener("mouseup", () => {
                if (this._dragTarget) {
                    if (this.el.sidebarResizer) this.el.sidebarResizer.classList.remove("dragging");
                    if (this.el.rightResizer) this.el.rightResizer.classList.remove("dragging");
                    this._dragTarget = null;
                }
            });

            window.addEventListener("resize", () => this.updateGutterWithWrap());
        }
    }

    global.IdeEditor = IdeEditor;

})(typeof window !== "undefined" ? window : globalThis);


