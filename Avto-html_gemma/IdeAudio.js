/**
 * IdeAudio.js — Build #1.04
 * Автономный модуль аудиовыхода для MCU Speech Synth IDE:
 * - Компактный мини-плеер в правой панели (Play/Stop, таймер, осциллограмма, клик для перемотки)
 * - Интеграция с полноэкранным спектроанализатором spek.js (Cool96Spectrum)
 * - Автоматическая адаптация цветов под светлую и тёмную тему Chrome
 */
(function (global) {
    "use strict";

    class IdeAudio {
        constructor(options = {}) {
            this.onLog = typeof options.onLog === "function" ? options.onLog : () => {};

            this.btnPlay = document.getElementById("btn-audio-play");
            this.timeLabel = document.getElementById("audio-time");
            this.miniWave = document.getElementById("mini-wave-canvas");
            this.btnOpenSpectrum = document.getElementById("btn-open-spectrum");
            this.spectrumHost = document.getElementById("spectrum-host");

            if (!this.spectrumHost && document.body) {
                const host = document.createElement("div");
                host.id = "spectrum-host";
                host.style.display = "none";
                document.body.appendChild(host);
                this.spectrumHost = host;
            }

            this.samples = new Float32Array(0);
            this.sampleRate = 16000;
            this.isPlaying = false;
            this.playOffsetSec = 0;
            this.playStartedAtCtxTime = 0;
            this.audioCtx = null;
            this.audioSource = null;
            this.rafId = null;
            this.spectrumInstance = null;

            global.__ideAudioInstance = this;

            this._bindEvents();
            this.drawWaveform();
        }

        _getWavDecoder() {
            return global.decodeWavPCM || null;
        }

        _getSpectrumClass() {
            return global.Cool96Spectrum || null;
        }

        loadWavBuffer(arg1, arg2) {
            const arrayBuffer = (arg2 instanceof ArrayBuffer) ? arg2 : arg1;
            if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < 44) {
                return false;
            }
            const decoder = this._getWavDecoder();
            if (!decoder) {
                this.onLog("[Аудио] Ошибка: декодер decodeWavPCM из spek.js не загружен.");
                return false;
            }
            try {
                const { samples, sampleRate } = decoder(arrayBuffer);
                this.samples = samples;
                this.sampleRate = sampleRate;
                this.playOffsetSec = 0;
                this.updateTimeLabel(0);
                this.drawWaveform();

                if (this.spectrumInstance && this.spectrumHost && this.spectrumHost.style.display !== "none") {
                    this.spectrumInstance.setSynthBuffer(this.samples, this.sampleRate);
                }
                return true;
            } catch (err) {
                this.onLog(`[Аудио] Ошибка декодирования WAV: ${err.message}`);
                return false;
            }
        }

        setPcmSamples(samples, sampleRate = 16000) {
            this.samples = samples instanceof Float32Array ? samples : new Float32Array(samples);
            this.sampleRate = sampleRate;
            this.playOffsetSec = 0;
            this.updateTimeLabel(0);
            this.drawWaveform();
        }

        formatTime(sec) {
            const m = Math.floor(sec / 60);
            const s = Math.floor(sec % 60);
            const cs = Math.floor((sec - Math.floor(sec)) * 100);
            return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
        }

        updateTimeLabel(currentSec) {
            if (!this.timeLabel) return;
            const totalSec = this.sampleRate > 0 ? this.samples.length / this.sampleRate : 0;
            this.timeLabel.textContent = this.isPlaying
                ? this.formatTime(currentSec)
                : this.formatTime(totalSec);
        }

        stop() {
            if (this.audioSource) {
                try { this.audioSource.stop(); } catch (_) {}
                this.audioSource = null;
            }
            if (this.rafId) {
                cancelAnimationFrame(this.rafId);
                this.rafId = null;
            }
            this.isPlaying = false;
            if (this.btnPlay) {
                this.btnPlay.textContent = "▶ Play";
                this.btnPlay.classList.remove("playing");
            }
            this.updateTimeLabel(0);
            this.drawWaveform();
        }

        playFrom(offsetSec = 0) {
            if (!this.samples || this.samples.length === 0) {
                this.onLog("[Аудио] Буфер пуст — сначала нажмите «▶ Собрать и проиграть» или загрузите .wav.");
                return;
            }
            this.stop();

            if (!this.audioCtx) {
                const Ctx = global.AudioContext || global.webkitAudioContext;
                if (!Ctx) return;
                this.audioCtx = new Ctx();
            }
            if (this.audioCtx.state === "suspended") {
                this.audioCtx.resume();
            }

            const totalSec = this.samples.length / this.sampleRate;
            const clampedOffset = Math.max(0, Math.min(offsetSec, Math.max(0, totalSec - 0.001)));

            const buf = this.audioCtx.createBuffer(1, this.samples.length, this.sampleRate);
            buf.copyToChannel(this.samples, 0);

            const src = this.audioCtx.createBufferSource();
            src.buffer = buf;
            src.connect(this.audioCtx.destination);
            src.onended = () => {
                if (this.isPlaying) this.stop();
            };

            this.playOffsetSec = clampedOffset;
            this.playStartedAtCtxTime = this.audioCtx.currentTime;
            this.isPlaying = true;

            if (this.btnPlay) {
                this.btnPlay.textContent = "⏹ Stop";
                this.btnPlay.classList.add("playing");
            }

            src.start(0, clampedOffset);
            this.audioSource = src;

            const tick = () => {
                if (!this.isPlaying) return;
                const elapsed = this.playOffsetSec + (this.audioCtx.currentTime - this.playStartedAtCtxTime);
                if (elapsed >= totalSec) {
                    this.stop();
                    return;
                }
                this.updateTimeLabel(elapsed);
                this.drawWaveform(elapsed / totalSec);
                this.rafId = requestAnimationFrame(tick);
            };
            this.rafId = requestAnimationFrame(tick);
        }

        drawWaveform(progressRatio = -1) {
            const canvas = this.miniWave;
            if (!canvas) return;

            const dpr = global.devicePixelRatio || 1;
            const w = Math.max(60, canvas.clientWidth);
            const h = Math.max(20, canvas.clientHeight);
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);

            const styles = getComputedStyle(document.documentElement);
            const bgCol = styles.getPropertyValue("--bg-panel").trim() || "#ffffff";
            const mutedCol = styles.getPropertyValue("--text-muted").trim() || "#94a3b8";
            const accentCol = styles.getPropertyValue("--accent").trim() || "#0969da";

            const ctx = canvas.getContext("2d");
            ctx.scale(dpr, dpr);
            ctx.fillStyle = bgCol;
            ctx.fillRect(0, 0, w, h);

            const samples = this.samples;
            if (!samples || samples.length === 0) {
                ctx.fillStyle = mutedCol;
                ctx.font = "11px sans-serif";
                ctx.textAlign = "center";
                ctx.fillText("Нет WAV-сигнала", w / 2, h / 2 + 4);
                return;
            }

            const barStep = 3;
            const bars = Math.floor(w / barStep);
            const chunk = Math.max(1, Math.floor(samples.length / bars));

            for (let b = 0; b < bars; b++) {
                let peak = 0;
                const start = b * chunk;
                const end = Math.min(samples.length, start + chunk);
                for (let i = start; i < end; i++) {
                    const a = Math.abs(samples[i]);
                    if (a > peak) peak = a;
                }
                const barH = Math.max(2, peak * (h - 4));
                const ratio = b / bars;
                ctx.fillStyle = (progressRatio >= 0 && ratio <= progressRatio) ? "#16a34a" : accentCol;
                ctx.fillRect(b * barStep, (h - barH) / 2, 2, barH);
            }
        }

        openSpectrum() {
            this.stop();
            const SpectrumCls = this._getSpectrumClass();
            if (!SpectrumCls || !this.spectrumHost) {
                this.onLog("[Ошибка] spek.js не загружен — невозможно открыть спектроанализатор.");
                return;
            }

            this.spectrumHost.style.display = "block";

            if (!this.spectrumInstance) {
                this.spectrumInstance = new SpectrumCls(this.spectrumHost, {
                    sampleRate: this.sampleRate,
                    synthBuffer: this.samples,
                    onClose: () => {
                        this.spectrumHost.style.display = "none";
                    }
                });
            } else {
                if (this.samples && this.samples.length > 0) {
                    this.spectrumInstance.setSynthBuffer(this.samples, this.sampleRate);
                }
                this.spectrumInstance.render();
            }
        }

        _bindEvents() {
            if (this.btnPlay) {
                this.btnPlay.onclick = () => {
                    if (this.isPlaying) this.stop();
                    else this.playFrom(0);
                };
            }

            if (this.miniWave) {
                this.miniWave.onclick = (e) => {
                    if (!this.samples || this.samples.length === 0) return;
                    const rect = this.miniWave.getBoundingClientRect();
                    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                    const totalSec = this.samples.length / this.sampleRate;
                    this.playFrom(ratio * totalSec);
                };
            }

            if (this.btnOpenSpectrum) {
                this.btnOpenSpectrum.onclick = () => {
                    this.openSpectrum();
                };
            }

            global.addEventListener("resize", () => this.drawWaveform());

            if (global.matchMedia) {
                global.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
                    this.drawWaveform();
                });
            }
        }
    }

    global.IdeAudio = IdeAudio;

})(typeof window !== "undefined" ? window : globalThis);


