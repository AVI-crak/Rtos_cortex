/**
 * ============================================================================
 * spek.js
 * Автономный полноэкранный модуль спектроанализатора Cool96 Spectrum
 * для подключения к MCU Speech Synth IDE через <script src="spek.js"></script>
 *
 * КОНТРАКТ ВХОД / ВЫХОД:
 *   ВХОД:
 *     - container: HTMLElement | string (контейнер, занимающий весь экран/рабочую область)
 *     - options: {
 *         sampleRate?: number (по умолчанию 48000),
 *         onClose?: () => void (колбэк закрытия полноэкранного режима),
 *         synthBuffer?: Float32Array (опциональный начальный буфер синтеза)
 *       }
 *   ПУБЛИЧНЫЙ API ЭКЗЕМПЛЯРА (Cool96Spectrum):
 *     - setSynthBuffer(samples: Float32Array, sampleRate?: number) -> загружает буфер синтеза
 *     - setExternalBuffer(samples: Float32Array, sampleRate?: number) -> загружает внешний эталон
 *     - loadWavArrayBuffer(arrayBuffer: ArrayBuffer) -> декодирует WAV и ставит во внешний буфер
 *     - playSelection() -> проигрывает выделенный на осциллограмме диапазон через Web Audio API
 *     - stopPlayback() -> останавливает воспроизведение
 *     - render() -> принудительно перерисовывает спектр и волновую форму
 *     - destroy() -> очищает слушатели, AudioContext и DOM
 * ============================================================================
 */

(function (global) {
    "use strict";

    // Radix-2 Cooley-Tukey FFT
    function computeFFT(real, imag) {
        const n = real.length;
        let j = 0;
        for (let i = 0; i < n; i++) {
            if (i < j) {
                const tr = real[i]; real[i] = real[j]; real[j] = tr;
                const ti = imag[i]; imag[i] = imag[j]; imag[j] = ti;
            }
            let m = n >> 1;
            while (m >= 1 && j >= m) {
                j -= m;
                m >>= 1;
            }
            j += m;
        }

        for (let step = 2; step <= n; step <<= 1) {
            const half = step >> 1;
            const theta = (-2 * Math.PI) / step;
            const wStepRe = Math.cos(theta);
            const wStepIm = Math.sin(theta);

            for (let k = 0; k < n; k += step) {
                let wRe = 1.0;
                let wIm = 0.0;
                for (let m = 0; m < half; m++) {
                    const evenIdx = k + m;
                    const oddIdx = evenIdx + half;
                    const tRe = wRe * real[oddIdx] - wIm * imag[oddIdx];
                    const tIm = wRe * imag[oddIdx] + wIm * real[oddIdx];

                    real[oddIdx] = real[evenIdx] - tRe;
                    imag[oddIdx] = imag[evenIdx] - tIm;
                    real[evenIdx] += tRe;
                    imag[evenIdx] += tIm;

                    const nextWRe = wRe * wStepRe - wIm * wStepIm;
                    wIm = wRe * wStepIm + wIm * wStepRe;
                    wRe = nextWRe;
                }
            }
        }
    }

    // Декодер PCM WAV (8/16/24/32-bit int и 32-bit float) в моно Float32Array
    function decodeWavPCM(arrayBuffer) {
        const view = new DataView(arrayBuffer);
        if (view.byteLength < 44) throw new Error("Файл слишком мал для WAV");
        const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
        const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
        if (riff !== "RIFF" || wave !== "WAVE") throw new Error("Некорректный заголовок RIFF/WAVE");

        let offset = 12;
        let audioFormat = 1;
        let numChannels = 1;
        let sampleRate = 48000;
        let bitsPerSample = 16;
        let dataOffset = -1;
        let dataSize = 0;

        while (offset + 8 <= view.byteLength) {
            const chunkId = String.fromCharCode(
                view.getUint8(offset), view.getUint8(offset + 1),
                view.getUint8(offset + 2), view.getUint8(offset + 3)
            );
            const chunkSize = view.getUint32(offset + 4, true);
            if (chunkId === "fmt ") {
                audioFormat = view.getUint16(offset + 8, true);
                numChannels = view.getUint16(offset + 10, true);
                sampleRate = view.getUint32(offset + 12, true);
                bitsPerSample = view.getUint16(offset + 22, true);
            } else if (chunkId === "data") {
                dataOffset = offset + 8;
                dataSize = Math.min(chunkSize, view.byteLength - dataOffset);
                break;
            }
            offset += 8 + chunkSize + (chunkSize & 1);
        }

        if (dataOffset < 0) throw new Error("В WAV отсутствует секция data");

        const bytesPerSample = bitsPerSample >> 3;
        const frameCount = Math.floor(dataSize / (bytesPerSample * numChannels));
        const out = new Float32Array(frameCount);

        for (let i = 0; i < frameCount; i++) {
            let sum = 0;
            for (let ch = 0; ch < numChannels; ch++) {
                const pos = dataOffset + (i * numChannels + ch) * bytesPerSample;
                let sample = 0;
                if (audioFormat === 3 && bitsPerSample === 32) {
                    sample = view.getFloat32(pos, true);
                } else if (bitsPerSample === 16) {
                    sample = view.getInt16(pos, true) / 32768.0;
                } else if (bitsPerSample === 8) {
                    sample = (view.getUint8(pos) - 128) / 128.0;
                } else if (bitsPerSample === 24) {
                    const b0 = view.getUint8(pos);
                    const b1 = view.getUint8(pos + 1);
                    const b2 = view.getInt8(pos + 2);
                    sample = ((b2 << 16) | (b1 << 8) | b0) / 8388608.0;
                } else if (bitsPerSample === 32) {
                    sample = view.getInt32(pos, true) / 2147483648.0;
                }
                sum += sample;
            }
            out[i] = sum / numChannels;
        }

        return { samples: out, sampleRate };
    }

    class Cool96Spectrum {
        constructor(container, options = {}) {
            this.root = typeof container === "string" ? document.querySelector(container) : container;
            if (!this.root) throw new Error("Cool96Spectrum: контейнер не найден");

            this.onClose = typeof options.onClose === "function" ? options.onClose : null;

            this.sources = {
                synth: {
                    samples: options.synthBuffer || new Float32Array(0),
                    sampleRate: options.sampleRate || 16000
                },
                external: {
                    samples: new Float32Array(0),
                    sampleRate: options.sampleRate || 48000
                }
            };

            this.activeSource = options.synthBuffer && options.synthBuffer.length > 0 ? "synth" : "external";
            this.fftSize = 4096;
            this.minDb = -100;
            this.maxDb = 0;
            this.freqScale = "linear";
            this.cursorFreq = null;
            this.cursorDb = null;

            this.selStart = 0;
            this.selEnd = 0;
            this.isDragging = false;
            this.dragAnchor = 0;

            this.audioCtx = null;
            this.activeAudioNode = null;

            this._injectStyles();
            this._buildDOM();
            this._bindEvents();

            if (this.sources[this.activeSource].samples.length > 0) {
                this._resetSelectionToDefault();
            }
            this.render();
        }

        _injectStyles() {
            if (document.getElementById("cool96-spectrum-styles")) return;
            const style = document.createElement("style");
            style.id = "cool96-spectrum-styles";
            style.textContent = `
                .c96-fullscreen {
                    position: fixed;
                    inset: 0;
                    z-index: 9999;
                    display: flex;
                    flex-direction: column;
                    background: #ffffff;
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                    color: #1f2328;
                    padding: 10px 14px;
                    box-sizing: border-box;
                    user-select: none;
                }
                .c96-topbar {
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    gap: 8px;
                    margin-bottom: 8px;
                    flex-shrink: 0;
                }
                .c96-title {
                    font-weight: 700;
                    font-size: 16px;
                    margin-right: 4px;
                    color: #0f172a;
                }
                .c96-btn {
                    background: #f6f8fa;
                    border: 1px solid #d0d7de;
                    border-radius: 5px;
                    padding: 5px 10px;
                    font-size: 12px;
                    font-weight: 500;
                    color: #24292f;
                    cursor: pointer;
                    transition: background 0.15s, border-color 0.15s;
                }
                .c96-btn:hover { background: #eaeef2; }
                .c96-btn.active {
                    background: #0969da;
                    border-color: #0969da;
                    color: #ffffff;
                }
                .c96-btn.danger {
                    background: #cf222e;
                    border-color: #cf222e;
                    color: #ffffff;
                    font-weight: 600;
                }
                .c96-btn.danger:hover { background: #a40e26; }
                .c96-label {
                    font-size: 12px;
                    color: #57606a;
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                }
                .c96-select {
                    padding: 4px 6px;
                    border: 1px solid #d0d7de;
                    border-radius: 5px;
                    font-size: 12px;
                    background: #ffffff;
                }
                .c96-right-group {
                    margin-left: auto;
                    display: flex;
                    align-items: center;
                    gap: 10px;
                }
                .c96-cursor-box {
                    background: #f6f8fa;
                    border: 1px solid #d0d7de;
                    border-radius: 4px;
                    padding: 4px 10px;
                    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
                    font-size: 12px;
                    min-width: 195px;
                    color: #24292f;
                }
                .c96-main-area {
                    position: relative;
                    flex: 1 1 auto;
                    min-height: 200px;
                    width: 100%;
                    border: 1px solid #d0d7de;
                    border-radius: 4px;
                    background: #ffffff;
                    overflow: hidden;
                    display: flex;
                }
                /* Левая интерактивная колонка поверх поля шкалы дБ (два прямоугольника +10 / -10 дБ) */
                .c96-db-zone {
                    position: absolute;
                    left: 0;
                    top: 0;
                    bottom: 24px;
                    width: 48px;
                    z-index: 5;
                    display: flex;
                    flex-direction: column;
                }
                .c96-db-rect {
                    flex: 1;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    cursor: pointer;
                    background: rgba(255, 255, 255, 0.02);
                    border-right: 1px dashed transparent;
                    transition: background 0.14s ease, transform 0.08s ease, box-shadow 0.14s ease;
                    position: relative;
                }
                .c96-db-rect:first-child {
                    border-bottom: 1px dashed rgba(148, 163, 184, 0.35);
                }
                .c96-db-rect:hover {
                    background: rgba(9, 105, 218, 0.08);
                    border-right-color: rgba(9, 105, 218, 0.35);
                }
                .c96-db-rect:active {
                    background: rgba(9, 105, 218, 0.24);
                    transform: scale(0.95);
                    box-shadow: inset 0 0 8px rgba(9, 105, 218, 0.3);
                }
                .c96-db-badge {
                    opacity: 0;
                    background: rgba(15, 23, 42, 0.78);
                    color: #ffffff;
                    font-size: 10px;
                    font-weight: 600;
                    padding: 2px 5px;
                    border-radius: 3px;
                    pointer-events: none;
                    transition: opacity 0.15s;
                }
                .c96-db-rect:hover .c96-db-badge,
                .c96-db-rect:active .c96-db-badge {
                    opacity: 1;
                }
                .c96-spec-canvas {
                    display: block;
                    width: 100%;
                    height: 100%;
                    cursor: crosshair;
                }
                .c96-stats-line {
                    margin-top: 6px;
                    margin-bottom: 4px;
                    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
                    font-size: 12px;
                    color: #32383f;
                    white-space: nowrap;
                    overflow-x: auto;
                    flex-shrink: 0;
                }
                .c96-wave-canvas {
                    display: block;
                    width: 100%;
                    height: 88px;
                    border: 1px solid #d0d7de;
                    border-radius: 4px;
                    background: #ffffff;
                    cursor: ew-resize;
                    flex-shrink: 0;
                }
            `;
            document.head.appendChild(style);
        }

        _buildDOM() {
            this.root.innerHTML = `
                <div class="c96-fullscreen">
                    <div class="c96-topbar">
                        <span class="c96-title">Cool96 Spectrum</span>
                        <button type="button" class="c96-btn" data-act="src-synth">Внутренний (Синтез)</button>
                        <button type="button" class="c96-btn" data-act="src-ext">Внешний (Образец)</button>
                        <button type="button" class="c96-btn" data-act="load-wav">📂 Загрузить образец</button>
                        <input type="file" accept=".wav,audio/wav" style="display:none" data-el="file-input" />
                        <button type="button" class="c96-btn" data-act="play-sel">▶ Играть выделенное</button>

                        <label class="c96-label">FFT размер:
                            <select class="c96-select" data-el="fft-size">
                                <option value="512">512</option>
                                <option value="1024">1024 (1k)</option>
                                <option value="2048">2048 (2k)</option>
                                <option value="4096" selected>4096 (4k)</option>
                                <option value="8192">8192 (8k)</option>
                                <option value="16384">16384 (16k)</option>
                            </select>
                        </label>

                        <button type="button" class="c96-btn" data-act="db-norm">Норма (-100 дБ)</button>
                        <button type="button" class="c96-btn" data-act="toggle-scale">Шкала: Линейная</button>

                        <div class="c96-right-group">
                            <div class="c96-cursor-box" data-el="cursor-readout">Курсор: — Гц | — дБ</div>
                            <button type="button" class="c96-btn danger" data-act="close">✕ Закрыть</button>
                        </div>
                    </div>

                    <div class="c96-main-area">
                        <div class="c96-db-zone" title="Нажмите верхнюю половину (+10 дБ) или нижнюю половину (-10 дБ) для изменения нижней границы шкалы">
                            <div class="c96-db-rect" data-act="db-up">
                                <span class="c96-db-badge">+10 дБ</span>
                            </div>
                            <div class="c96-db-rect" data-act="db-down">
                                <span class="c96-db-badge">-10 дБ</span>
                            </div>
                        </div>
                        <canvas class="c96-spec-canvas" data-el="spec-canvas"></canvas>
                    </div>

                    <div class="c96-stats-line" data-el="stats-line">
                        Выделено: 0.0000 мс (0 отсч.) | Fs=48000 Гц | первое окно: 4096 (голуб.) | остаток: 0 (янтар.) | блоков: 0 (+хвост 0)
                    </div>

                    <canvas class="c96-wave-canvas" data-el="wave-canvas"></canvas>
                </div>
            `;

            this.el = {
                btnSynth: this.root.querySelector('[data-act="src-synth"]'),
                btnExt: this.root.querySelector('[data-act="src-ext"]'),
                btnLoadWav: this.root.querySelector('[data-act="load-wav"]'),
                fileInput: this.root.querySelector('[data-el="file-input"]'),
                btnPlay: this.root.querySelector('[data-act="play-sel"]'),
                selFft: this.root.querySelector('[data-el="fft-size"]'),
                btnDbDown: this.root.querySelector('[data-act="db-down"]'),
                btnDbNorm: this.root.querySelector('[data-act="db-norm"]'),
                btnDbUp: this.root.querySelector('[data-act="db-up"]'),
                btnScale: this.root.querySelector('[data-act="toggle-scale"]'),
                btnClose: this.root.querySelector('[data-act="close"]'),
                cursorBox: this.root.querySelector('[data-el="cursor-readout"]'),
                specCanvas: this.root.querySelector('[data-el="spec-canvas"]'),
                statsLine: this.root.querySelector('[data-el="stats-line"]'),
                waveCanvas: this.root.querySelector('[data-el="wave-canvas"]')
            };

            this._syncSourceButtons();
        }

        _bindEvents() {
            this.el.btnSynth.addEventListener("click", () => this.switchSource("synth"));
            this.el.btnExt.addEventListener("click", () => this.switchSource("external"));

            this.el.btnLoadWav.addEventListener("click", () => this.el.fileInput.click());
            this.el.fileInput.addEventListener("change", async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const buf = await file.arrayBuffer();
                this.loadWavArrayBuffer(buf);
                this.el.fileInput.value = "";
            });

            this.el.btnPlay.addEventListener("click", () => this.playSelection());

            this.el.selFft.addEventListener("change", () => {
                this.fftSize = parseInt(this.el.selFft.value, 10) || 4096;
                this.render();
            });

            // Два левых прямоугольника на белой полосе дБ
            this.el.btnDbUp.addEventListener("click", () => {
                this.minDb = Math.min(-20, this.minDb + 10);
                this.render();
            });

            this.el.btnDbDown.addEventListener("click", () => {
                this.minDb = Math.max(-160, this.minDb - 10);
                this.render();
            });

            this.el.btnDbNorm.addEventListener("click", () => {
                this.minDb = -100;
                this.maxDb = 0;
                this.render();
            });

            this.el.btnScale.addEventListener("click", () => {
                this.freqScale = this.freqScale === "linear" ? "log" : "linear";
                this.el.btnScale.textContent = `Шкала: ${this.freqScale === "linear" ? "Линейная" : "Логарифм."}`;
                this.render();
            });

            this.el.btnClose.addEventListener("click", () => {
                this.stopPlayback();
                if (this.onClose) this.onClose();
                else this.root.style.display = "none";
            });

            this.el.specCanvas.addEventListener("mousemove", (e) => this._onSpecMouseMove(e));
            this.el.specCanvas.addEventListener("mouseleave", () => {
                this.cursorFreq = null;
                this.cursorDb = null;
                this.el.cursorBox.textContent = "Курсор: — Гц | — дБ";
                this._renderSpectrum();
            });

            const getSampleIndexFromX = (clientX) => {
                const rect = this.el.waveCanvas.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
                const len = this._current().samples.length;
                return Math.round(ratio * len);
            };

            const startDrag = (clientX) => {
                const len = this._current().samples.length;
                if (len === 0) return;
                this.isDragging = true;
                this.dragAnchor = getSampleIndexFromX(clientX);
                this.selStart = this.dragAnchor;
                this.selEnd = Math.min(len, this.dragAnchor + this.fftSize);
                this.render();
            };

            const moveDrag = (clientX) => {
                if (!this.isDragging) return;
                const cur = getSampleIndexFromX(clientX);
                this.selStart = Math.min(this.dragAnchor, cur);
                this.selEnd = Math.max(this.dragAnchor, cur);
                if (this.selEnd - this.selStart < 64) {
                    const len = this._current().samples.length;
                    this.selEnd = Math.min(len, this.selStart + this.fftSize);
                }
                this.render();
            };

            const endDrag = () => { this.isDragging = false; };

            this.el.waveCanvas.addEventListener("mousedown", (e) => startDrag(e.clientX));
            window.addEventListener("mousemove", (e) => moveDrag(e.clientX));
            window.addEventListener("mouseup", endDrag);

            this.el.waveCanvas.addEventListener("touchstart", (e) => {
                if (e.touches[0]) startDrag(e.touches[0].clientX);
            }, { passive: true });
            window.addEventListener("touchmove", (e) => {
                if (this.isDragging && e.touches[0]) moveDrag(e.touches[0].clientX);
            }, { passive: true });
            window.addEventListener("touchend", endDrag);

            this._resizeObserver = new ResizeObserver(() => this.render());
            this._resizeObserver.observe(this.root);
        }

        _current() {
            return this.sources[this.activeSource];
        }

        _syncSourceButtons() {
            this.el.btnSynth.classList.toggle("active", this.activeSource === "synth");
            this.el.btnExt.classList.toggle("active", this.activeSource === "external");
        }

        _resetSelectionToDefault() {
            const len = this._current().samples.length;
            this.selStart = 0;
            this.selEnd = Math.min(len, this.fftSize);
        }

        setSynthBuffer(samples, sampleRate = 16000) {
            this.sources.synth.samples = samples instanceof Float32Array ? samples : new Float32Array(samples);
            this.sources.synth.sampleRate = sampleRate;
            this.switchSource("synth");
        }

        setExternalBuffer(samples, sampleRate = 48000) {
            this.sources.external.samples = samples instanceof Float32Array ? samples : new Float32Array(samples);
            this.sources.external.sampleRate = sampleRate;
            this.switchSource("external");
        }

        loadWavArrayBuffer(arrayBuffer) {
            const { samples, sampleRate } = decodeWavPCM(arrayBuffer);
            this.setExternalBuffer(samples, sampleRate);
        }

        switchSource(sourceKey) {
            if (!this.sources[sourceKey]) return;
            this.activeSource = sourceKey;
            this._syncSourceButtons();
            this._resetSelectionToDefault();
            this.render();
        }

        playSelection() {
            const { samples, sampleRate } = this._current();
            if (!samples || samples.length === 0) return;

            this.stopPlayback();
            const start = Math.max(0, Math.min(this.selStart, samples.length - 1));
            const end = Math.max(start + 1, Math.min(this.selEnd, samples.length));
            const slice = samples.subarray(start, end);

            if (!this.audioCtx) {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                this.audioCtx = new AudioCtx();
            }
            if (this.audioCtx.state === "suspended") {
                this.audioCtx.resume();
            }

            const audioBuf = this.audioCtx.createBuffer(1, slice.length, sampleRate);
            audioBuf.copyToChannel(slice, 0);

            const srcNode = this.audioCtx.createBufferSource();
            srcNode.buffer = audioBuf;
            srcNode.connect(this.audioCtx.destination);
            srcNode.start();
            this.activeAudioNode = srcNode;
        }

        stopPlayback() {
            if (this.activeAudioNode) {
                try { this.activeAudioNode.stop(); } catch (_) {}
                this.activeAudioNode = null;
            }
        }

        _computeAveragedSpectrum() {
            const { samples, sampleRate } = this._current();
            const N = this.fftSize;
            const halfN = N >> 1;
            const magDb = new Float32Array(halfN).fill(this.minDb);

            if (!samples || samples.length === 0) {
                return { magDb, sampleRate };
            }

            const start = Math.max(0, this.selStart);
            const end = Math.max(start + 1, Math.min(this.selEnd, samples.length));
            const selLen = end - start;

            const hop = N >> 1;
            const numFrames = Math.max(1, Math.floor((selLen - N) / hop) + 1);
            const powerAcc = new Float64Array(halfN);

            const win = new Float32Array(N);
            for (let i = 0; i < N; i++) {
                win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
            }

            const real = new Float32Array(N);
            const imag = new Float32Array(N);

            for (let f = 0; f < numFrames; f++) {
                const frameOffset = start + f * hop;
                real.fill(0);
                imag.fill(0);

                for (let i = 0; i < N; i++) {
                    const idx = frameOffset + i;
                    if (idx < end) {
                        real[i] = samples[idx] * win[i];
                    }
                }

                computeFFT(real, imag);

                for (let k = 0; k < halfN; k++) {
                    const re = real[k];
                    const im = imag[k];
                    const normMag = (Math.sqrt(re * re + im * im) * 2.0) / (N * 0.5);
                    powerAcc[k] += normMag * normMag;
                }
            }

            for (let k = 0; k < halfN; k++) {
                const rms = Math.sqrt(powerAcc[k] / numFrames);
                const db = 20 * Math.log10(Math.max(rms, 1e-10));
                magDb[k] = Math.max(this.minDb, Math.min(this.maxDb, db));
            }

            return { magDb, sampleRate };
        }

        _onSpecMouseMove(e) {
            const canvas = this.el.specCanvas;
            const rect = canvas.getBoundingClientRect();
            const padLeft = 48;
            const padRight = 14;
            const padTop = 14;
            const padBottom = 24;

            const plotW = Math.max(1, rect.width - padLeft - padRight);
            const plotH = Math.max(1, rect.height - padTop - padBottom);
            const x = e.clientX - rect.left - padLeft;
            const y = e.clientY - rect.top - padTop;

            if (x < 0 || x > plotW || y < 0 || y > plotH) {
                this.cursorFreq = null;
                this.cursorDb = null;
                this.el.cursorBox.textContent = "Курсор: — Гц | — дБ";
                this._renderSpectrum();
                return;
            }

            const nyquist = this._current().sampleRate / 2;
            const ratioX = x / plotW;
            if (this.freqScale === "linear") {
                this.cursorFreq = ratioX * nyquist;
            } else {
                const minF = 20;
                this.cursorFreq = minF * Math.pow(nyquist / minF, ratioX);
            }

            const ratioY = y / plotH;
            this.cursorDb = this.maxDb - ratioY * (this.maxDb - this.minDb);
            this.el.cursorBox.textContent = `Курсор: ${Math.round(this.cursorFreq)} Гц | ${this.cursorDb.toFixed(1)} дБ`;
            this._renderSpectrum();
        }

        render() {
            this._updateStatsLine();
            this._renderSpectrum();
            this._renderWaveform();
        }

        _updateStatsLine() {
            const { samples, sampleRate } = this._current();
            const totalLen = samples.length;
            const start = Math.max(0, Math.min(this.selStart, totalLen));
            const end = Math.max(start, Math.min(this.selEnd, totalLen));
            const selCount = end - start;
            const durationMs = sampleRate > 0 ? (selCount / sampleRate) * 1000 : 0;

            const firstWin = Math.min(selCount, this.fftSize);
            const remainder = Math.max(0, selCount - firstWin);
            const blocks = Math.floor(selCount / this.fftSize);
            const tail = selCount % this.fftSize;

            this.el.statsLine.textContent =
                `Выделено: ${durationMs.toFixed(4)} мс (${selCount} отсч.) | ` +
                `Fs=${sampleRate} Гц | первое окно: ${firstWin} (голуб.) | ` +
                `остаток: ${remainder} (янтар.) | блоков: ${blocks} (+хвост ${tail})`;
        }

        _renderSpectrum() {
            const canvas = this.el.specCanvas;
            const dpr = window.devicePixelRatio || 1;
            const width = Math.max(200, canvas.clientWidth);
            const height = Math.max(150, canvas.clientHeight);
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);

            const ctx = canvas.getContext("2d");
            ctx.scale(dpr, dpr);

            const padLeft = 48;
            const padRight = 14;
            const padTop = 14;
            const padBottom = 24;
            const plotW = width - padLeft - padRight;
            const plotH = height - padTop - padBottom;

            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, width, height);

            ctx.strokeStyle = "#e6ebf1";
            ctx.lineWidth = 1;
            ctx.font = "11px ui-monospace, Consolas, monospace";
            ctx.fillStyle = "#57606a";
            ctx.textAlign = "right";
            ctx.textBaseline = "middle";

            const dbRange = this.maxDb - this.minDb;
            const stepDb = dbRange <= 60 ? 5 : 10;
            for (let db = this.maxDb; db >= this.minDb; db -= stepDb) {
                const y = padTop + ((this.maxDb - db) / dbRange) * plotH;
                ctx.beginPath();
                ctx.moveTo(padLeft, y);
                ctx.lineTo(padLeft + plotW, y);
                ctx.stroke();
                ctx.fillText(String(db), padLeft - 6, y);
            }

            const nyquist = this._current().sampleRate / 2;
            ctx.textAlign = "center";
            ctx.textBaseline = "top";

            const freqToX = (f) => {
                if (this.freqScale === "linear") {
                    return padLeft + (f / nyquist) * plotW;
                }
                const minF = 20;
                const clamped = Math.max(minF, f);
                return padLeft + (Math.log(clamped / minF) / Math.log(nyquist / minF)) * plotW;
            };

            const freqTicks = this.freqScale === "linear"
                ? Array.from({ length: Math.floor(nyquist / 1000) + 1 }, (_, i) => i * 1000)
                : [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].filter(f => f <= nyquist);

            for (const f of freqTicks) {
                const x = freqToX(f);
                ctx.beginPath();
                ctx.moveTo(x, padTop);
                ctx.lineTo(x, padTop + plotH);
                ctx.stroke();
                const label = f >= 1000 ? `${Math.round(f / 1000)}k` : String(f);
                ctx.fillText(label, x, padTop + plotH + 6);
            }

            ctx.strokeStyle = "#cbd5e1";
            ctx.strokeRect(padLeft, padTop, plotW, plotH);

            const { magDb } = this._computeAveragedSpectrum();
            const halfN = magDb.length;

            ctx.save();
            ctx.beginPath();
            ctx.rect(padLeft, padTop, plotW, plotH);
            ctx.clip();

            ctx.strokeStyle = "#0969da";
            ctx.lineWidth = 1.35;
            ctx.beginPath();

            for (let k = 1; k < halfN; k++) {
                const freq = (k * nyquist) / halfN;
                const x = freqToX(freq);
                const y = padTop + ((this.maxDb - magDb[k]) / dbRange) * plotH;
                if (k === 1) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.stroke();

            if (this.cursorFreq !== null && this.cursorDb !== null) {
                const cx = freqToX(this.cursorFreq);
                const cy = padTop + ((this.maxDb - this.cursorDb) / dbRange) * plotH;
                ctx.strokeStyle = "rgba(207, 34, 46, 0.55)";
                ctx.setLineDash([4, 3]);
                ctx.beginPath();
                ctx.moveTo(cx, padTop);
                ctx.lineTo(cx, padTop + plotH);
                ctx.moveTo(padLeft, cy);
                ctx.lineTo(padLeft + plotW, cy);
                ctx.stroke();
            }

            ctx.restore();
        }

        _renderWaveform() {
            const canvas = this.el.waveCanvas;
            const dpr = window.devicePixelRatio || 1;
            const width = Math.max(200, canvas.clientWidth);
            const height = Math.max(50, canvas.clientHeight);
            canvas.width = Math.round(width * dpr);
            canvas.height = Math.round(height * dpr);

            const ctx = canvas.getContext("2d");
            ctx.scale(dpr, dpr);

            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, width, height);

            const { samples } = this._current();
            const total = samples.length;
            const midY = height / 2;

            ctx.strokeStyle = "#e2e8f0";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(0, midY);
            ctx.lineTo(width, midY);
            ctx.stroke();

            if (total === 0) {
                ctx.fillStyle = "#64748b";
                ctx.font = "12px sans-serif";
                ctx.textAlign = "center";
                ctx.fillText("Нет аудиоданных — загрузите WAV или запустите синтез", width / 2, midY + 4);
                return;
            }

            const selStart = Math.max(0, Math.min(this.selStart, total));
            const selEnd = Math.max(selStart, Math.min(this.selEnd, total));
            const firstWinEnd = Math.min(selEnd, selStart + this.fftSize);

            const xSelStart = (selStart / total) * width;
            const xFirstWinEnd = (firstWinEnd / total) * width;
            const xSelEnd = (selEnd / total) * width;

            if (xFirstWinEnd > xSelStart) {
                ctx.fillStyle = "rgba(14, 165, 233, 0.16)";
                ctx.fillRect(xSelStart, 0, xFirstWinEnd - xSelStart, height);
            }
            if (xSelEnd > xFirstWinEnd) {
                ctx.fillStyle = "rgba(245, 158, 11, 0.18)";
                ctx.fillRect(xFirstWinEnd, 0, xSelEnd - xFirstWinEnd, height);
            }

            const step = Math.max(1, total / width);
            for (let px = 0; px < width; px++) {
                const s0 = Math.floor(px * step);
                const s1 = Math.min(total, Math.floor((px + 1) * step) + 1);
                let minVal = 0;
                let maxVal = 0;
                for (let s = s0; s < s1; s++) {
                    const v = samples[s];
                    if (v < minVal) minVal = v;
                    if (v > maxVal) maxVal = v;
                }

                if (s0 >= selStart && s0 < firstWinEnd) {
                    ctx.fillStyle = "#0284c7";
                } else if (s0 >= firstWinEnd && s0 < selEnd) {
                    ctx.fillStyle = "#c2410c";
                } else {
                    ctx.fillStyle = "#475569";
                }

                const yTop = midY - maxVal * (midY - 4);
                const yBot = midY - minVal * (midY - 4);
                ctx.fillRect(px, yTop, 1, Math.max(1, yBot - yTop));
            }

            ctx.strokeStyle = "#dc2626";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(xSelStart, 0);
            ctx.lineTo(xSelStart, height);
            ctx.moveTo(xSelEnd, 0);
            ctx.lineTo(xSelEnd, height);
            ctx.stroke();

            if (xFirstWinEnd > xSelStart && xFirstWinEnd < xSelEnd) {
                ctx.strokeStyle = "#0284c7";
                ctx.setLineDash([3, 3]);
                ctx.beginPath();
                ctx.moveTo(xFirstWinEnd, 0);
                ctx.lineTo(xFirstWinEnd, height);
                ctx.stroke();
                ctx.setLineDash([]);
            }
        }

        destroy() {
            this.stopPlayback();
            if (this._resizeObserver) this._resizeObserver.disconnect();
            if (this.audioCtx) {
                try { this.audioCtx.close(); } catch (_) {}
            }
            this.root.innerHTML = "";
        }
    }

    global.Cool96Spectrum = Cool96Spectrum;
    global.decodeWavPCM = decodeWavPCM;

    if (typeof module !== "undefined" && module.exports) {
        module.exports = { Cool96Spectrum, decodeWavPCM };
    }
})(typeof window !== "undefined" ? window : globalThis);


