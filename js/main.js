import { CPU } from './cpu.js';
import { MMU } from './mmu.js';
import { PPU } from './ppu.js';
import { APU } from './apu.js';
import { IO } from './io.js';
import { SGB } from './sgb.js';
import { Utils } from './utils.js';
import { StateStore } from './storage.js';
import { RecentRoms } from './recent.js';
import { RewindBuffer } from './rewind.js';
import { CheatSet, parseCheat } from './cheats.js';
import { Settings, ACTIONS, PAD_ACTIONS, ACTION_LABELS, keyToken, keyLabel, padLabel } from './settings.js';
// SGB / colour
import { DMG_PALETTES, COLOR_CORRECTION_LABELS } from './settings.js';
// DEBUGGER
import { Debugger, DebuggerUI } from './debugger.js';
// LINK
import { LinkPort, BroadcastTransport, createRtcHost, createRtcGuest, DEFAULT_STUN_URL } from './link.js';

const SLOT_COUNT = 4;
const THUMB_W = 80;
const THUMB_H = 72;
const REWIND_INTERVAL = 4;       // emulated frames between rewind snapshots (~15 per second)
const REWIND_MAX_SNAPSHOTS = 600; // ~40 s of history
const REWIND_EVERY = 2;          // one snapshot restored per 2 display frames: ~2x real time backwards
const FRAME_SECONDS = 70224 / 4194304;
const CHEAT_ROWS = 10;           // rows in the CHEATS list (index.html)
const IGNORED_BIND_KEYS = new Set(['Control', 'Alt', 'Meta', 'AltGraph', 'OS', 'ContextMenu', 'CapsLock', 'Tab', 'Escape']);

const $ = (id) => document.getElementById(id);

class Gameboy {
    constructor() {
        this.mmu = new MMU();
        this.cpu = new CPU(this.mmu);
        this.ppu = new PPU(this.mmu);
        this.apu = new APU();
        this.sgb = new SGB(this.ppu);
        this.io = new IO(this.cpu, this.mmu, this.sgb);

        this.mmu.attachPPU(this.ppu);
        this.mmu.attachIO(this.io);
        this.mmu.attachAPU(this.apu);
        // The CPU advances PPU, APU, timers/serial and OAM DMA itself, M-cycle by M-cycle;
        // cpu.step() / cpu.idle() return the T-cycles they took and nothing else is stepped.
        this.cpu.attachBus({ ppu: this.ppu, apu: this.apu, io: this.io });

        this.romLoaded = false;
        this.romName = null;
        this.running = false;

        this.lastTime = 0;
        this.frameId = null;
        this.cycleDebt = 0;   // unconsumed cycles carried between loop() calls
        this.sramFrames = 0;  // completed frames since the last battery flush
        this.lastFrameTime = 0; // timestamp of the last completed frame (LCD-off safety)
        this.stateStore = new StateStore();
        this.recents = new RecentRoms(this.stateStore);

        // Cheats of the loaded game (stored per ROM name). mmu.cheats is only set while a Game
        // Genie patch is enabled, so a game without them reads ROM exactly as before.
        this.cheats = new CheatSet();
        this.cheatRam = false;  // an enabled GameShark code exists: written once per frame
        this.cheatWrite = (a, v) => this.mmu.writeByte(a, v);

        // Persisted preferences and input bindings (shared with the IO key / gamepad mapping)
        this.settings = new Settings();
        this.io.input.bindings = this.settings.bindings;
        this.io.input.onAction = (action, pressed, source) => this.handleAction(action, pressed, source);

        // Savestate slots (1..SLOT_COUNT); slot 1 is the legacy single slot
        this.slot = 1;

        // Rewind: a ring of recent snapshots, filled from the frame loop
        this.rewindBuf = new RewindBuffer({ maxSnapshots: REWIND_MAX_SNAPSHOTS });
        this.rewindOn = this.settings.get('rewind');
        this.rewinding = false;
        this.rewindSources = new Set();
        this.rewindFrames = 0;
        this.rewindTick = 0;
        this.rewindStats = { captures: 0, totalMs: 0, maxMs: 0 };

        // Menu dialog / key rebinding state
        this.menuOpen = false;
        this.menuResume = false;
        this.capture = null;

        this.debugMode = false;

        // FPS and Turbo
        this.fpsEnabled = false;
        this.turboMode = false;
        this.frameCount = 0;
        this.lastFpsTime = 0;

        this.bindUI();
        this.bindExtraUI();
        this.bindVideoUI(); // SGB / colour
        this.applySettings();
        this.dbgInit(); // DEBUGGER
        this.linkInit(); // LINK
    }

    bindUI() {
        const fileInput = document.getElementById('rom-file');
        fileInput.addEventListener('change', (e) => this.loadROM(e.target.files[0]));

        document.getElementById('btn-reset').addEventListener('click', () => this.reset());
        document.getElementById('btn-pause').addEventListener('click', () => this.togglePause());

        // Debug Bindings
        document.getElementById('btn-debug').addEventListener('click', () => this.toggleDebug());
        const btnStep = document.getElementById('btn-step');
        if (btnStep) {
            btnStep.addEventListener('click', () => this.step());
        }
        document.getElementById('btn-copy').addEventListener('click', () => this.copyDebugLog());

        document.getElementById('btn-save').addEventListener('click', async () => {
            const btn = document.getElementById('btn-save');
            const ok = await this.saveState();
            btn.textContent = ok ? "SAVED!" : "FAILED";
            setTimeout(() => btn.textContent = "SAVE STATE", 1000);
        });

        document.getElementById('btn-load').addEventListener('click', async () => {
            if (await this.loadState()) {
                document.getElementById('btn-load').textContent = "LOADED!";
                setTimeout(() => document.getElementById('btn-load').textContent = "LOAD STATE", 1000);
            } else {
                document.getElementById('btn-load').textContent = "NO STATE";
                setTimeout(() => document.getElementById('btn-load').textContent = "LOAD STATE", 1000);
            }
        });

        const btnTurbo = document.getElementById('btn-turbo');
        if (btnTurbo) {
            btnTurbo.addEventListener('click', () => {
                this.toggleTurbo();
            });
        }

        // Turbo / rewind / pause / quick save keys come from the bindings (io.input.onAction)

        const gameSelector = document.getElementById('game-selector');
        if (gameSelector) {
            gameSelector.addEventListener('change', async (e) => {
                const romName = e.target.value;
                if (romName) {
                    await this.loadROMFromUrl(romName);
                }
            });
        }

        // Mobile ROM selection
        const mobileGameSelector = document.getElementById('mobile-game-selector');
        if (mobileGameSelector) {
            mobileGameSelector.addEventListener('change', async (e) => {
                const romName = e.target.value;
                if (romName) {
                    await this.loadROMFromUrl(romName);
                }
            });
        }

        const mobileFileInput = document.getElementById('mobile-rom-file');
        if (mobileFileInput) {
            mobileFileInput.addEventListener('change', (e) => this.loadROM(e.target.files[0]));
        }

        const btnSaveMobile = document.getElementById('btn-save-mobile');
        if (btnSaveMobile) {
            btnSaveMobile.addEventListener('click', async () => {
                const ok = await this.saveState();
                btnSaveMobile.textContent = ok ? "SAVED!" : "FAILED";
                setTimeout(() => btnSaveMobile.textContent = "SAVE", 1000);
            });
        }

        const btnLoadMobile = document.getElementById('btn-load-mobile');
        if (btnLoadMobile) {
            btnLoadMobile.addEventListener('click', async () => {
                if (await this.loadState()) {
                    btnLoadMobile.textContent = "LOADED!";
                    setTimeout(() => btnLoadMobile.textContent = "LOAD", 1000);
                } else {
                    btnLoadMobile.textContent = "EMPTY";
                    setTimeout(() => btnLoadMobile.textContent = "LOAD", 1000);
                }
            });
        }

        const btnTurboMobile = document.getElementById('btn-turbo-mobile');
        if (btnTurboMobile) {
            btnTurboMobile.addEventListener('click', () => {
                this.toggleTurbo();
            });
        }

        document.addEventListener('click', () => {
            if (this.apu.ctx && this.apu.ctx.state === 'suspended') {
                this.apu.ctx.resume();
            }
        }, { once: true });

        // Persist battery RAM when the page is going away or being hidden
        window.addEventListener('pagehide', () => this.flushBatteryRam());

        // Drag & drop a ROM file anywhere on the page (works without a web server)
        document.addEventListener('dragover', (e) => e.preventDefault());
        document.addEventListener('drop', (e) => {
            e.preventDefault();
            const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            if (file) this.loadROM(file);
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') this.flushBatteryRam();
        });
    }

    // ---- Run control -------------------------------------------------------

    // Starts the frame loop. Cancels any pending frame first so there is never more than one loop.
    start() {
        if (this.frameId !== null) cancelAnimationFrame(this.frameId);
        this.running = true;
        this.lastTime = 0;
        this.cycleDebt = 0;
        this.lastFpsTime = performance.now();
        this.lastFrameTime = performance.now();
        this.frameCount = 0;
        const btnPause = document.getElementById('btn-pause');
        if (btnPause) btnPause.textContent = "PAUSE";
        this.frameId = requestAnimationFrame((t) => this.loop(t));
    }

    // Stops the frame loop and saves battery RAM.
    stop() {
        this.running = false;
        this.flushBatteryRam();
        if (typeof this.apu.flush === 'function') this.apu.flush();
        if (this.frameId !== null) cancelAnimationFrame(this.frameId);
        this.frameId = null;
    }

    // ---- ROM loading -------------------------------------------------------

    // Shared boot path for both loaders.
    bootRom(romData, name) {
        this.flushBatteryRam();          // save the previous game, if any
        this.romName = name;
        this.mmu.loadRom(romData);
        this.setupCartSensors();
        this.dbgRomLoaded(); // DEBUGGER
        this.restoreBatteryRam();
        this.loadCheats();
        this.apu.init();
        this.applyVolume();
        this.romLoaded = true;
        this.reset();                    // resets components and starts the loop
        if (typeof this.apu.setSpeed === 'function') this.apu.setSpeed(this.turboMode ? 3 : 1);
        document.getElementById('status-text').textContent = "Running: " + name;
    }

    // ---- Cartridge sensors (MBC7 tilt, Pocket Camera) -------------------------

    // Called after every ROM load: connects the host's sensors to carts that have one.
    setupCartSensors() {
        const type = this.mmu.rom ? this.mmu.rom[0x147] : 0;
        this.tiltCart = type === 0x22;
        this.tiltKeys = { left: false, right: false, up: false, down: false };
        this.stopCamera();
        if (type === 0xFC) this.startCamera();
        this.updateTiltPrompt(); // TILT PROMPT (iOS permission button)
        if (this.tiltCart && !this.tiltBound) {
            this.tiltBound = true;
            // Phone / tablet: tilt the device. 45 degrees = 1 g.
            window.addEventListener('deviceorientation', (e) => {
                if (!this.tiltCart || e.gamma == null || e.beta == null) return;
                this.mmu.setTilt(e.gamma / 45, (e.beta - 30) / 45); // held at ~30 degrees is "level"
            });
            // Keyboard: I/J/K/L tilt while held.
            const key = (e, down) => {
                if (!this.tiltCart || this.capture || e.ctrlKey || e.altKey || e.metaKey) return;
                const t = e.target;
                if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
                const dir = { KeyJ: 'left', KeyL: 'right', KeyI: 'up', KeyK: 'down' }[e.code];
                if (!dir) return;
                this.tiltKeys[dir] = down;
                const k = this.tiltKeys;
                this.mmu.setTilt((k.right ? 0.6 : 0) - (k.left ? 0.6 : 0), (k.down ? 0.6 : 0) - (k.up ? 0.6 : 0));
            };
            document.addEventListener('keydown', (e) => key(e, true));
            document.addEventListener('keyup', (e) => key(e, false));
        }
    }

    // ---- TILT PROMPT: iOS grants motion access only after a request made from a tap --------------

    needsMotionPermission() {
        return typeof DeviceOrientationEvent !== 'undefined'
            && typeof DeviceOrientationEvent.requestPermission === 'function';
    }

    // Shows the ENABLE TILT button while an MBC7 cart is loaded and the permission is still due.
    updateTiltPrompt() {
        const btn = document.getElementById('btn-tilt');
        if (!btn) return;
        if (!this.tiltPromptBound) {
            this.tiltPromptBound = true;
            btn.addEventListener('click', () => this.requestTilt());
        }
        const need = !!this.tiltCart && this.needsMotionPermission() && !this.tiltGranted;
        btn.style.display = need ? 'block' : 'none';
        if (need) btn.textContent = 'ENABLE TILT';
    }

    // Must run synchronously inside the tap handler (the browser checks for the user gesture).
    requestTilt() {
        const btn = document.getElementById('btn-tilt');
        if (!this.needsMotionPermission()) return;
        let p;
        try { p = DeviceOrientationEvent.requestPermission(); } catch (e) { p = Promise.reject(e); }
        Promise.resolve(p).then((state) => {
            if (state === 'granted') {
                this.tiltGranted = true;
                if (btn) btn.style.display = 'none';
                document.getElementById('status-text').textContent = 'Tilt enabled: tilt the device to play';
            } else if (btn) {
                btn.textContent = 'TILT DENIED (reset in Safari settings)';
            }
        }, () => { if (btn) btn.textContent = 'TILT UNAVAILABLE'; });
    }

    // ---- DEBUGGER: glue between the Gameboy, js/debugger.js and the panel ------------------------
    // The frame loop calls this.dbg.run() instead of its own instruction loop only while the
    // panel is open (dbg.active); closed, the only cost is one property read per frame.

    dbgInit() {
        this.dbg = new Debugger(this);
        this.dbgUi = null;
        const btn = document.getElementById('btn-debug-mobile');
        if (btn) btn.addEventListener('click', () => this.toggleDebug());
        document.addEventListener('keydown', (e) => this.dbgKey(e));
    }

    dbgRomLoaded() {
        this.dbg.onRomLoaded();
        if (this.dbgUi) this.dbgUi.onRomLoaded();
    }

    // Called at the end of toggleDebug().
    dbgToggled() {
        this.dbg.setActive(this.debugMode);
        if (this.debugMode) {
            if (!this.dbgUi) {
                const root = document.getElementById('dbg-root');
                if (root && typeof root.appendChild === 'function') {
                    try { this.dbgUi = new DebuggerUI(this, root); } catch (e) { console.warn('Debugger UI failed:', e); }
                }
            }
            if (this.dbgUi) { this.dbgUi.setOpen(true); this.dbgUi.setStatus('Paused'); }
        } else if (this.dbgUi) {
            this.dbgUi.setOpen(false);
        }
    }

    // F9 continue / pause, F10 step over, F11 step into, Shift+F11 step out, F6 next frame.
    dbgKey(e) {
        if (!this.dbg.active || !this.romLoaded || this.capture || e.ctrlKey || e.altKey || e.metaKey) return;
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
        if (e.key === 'F9') { e.preventDefault(); this.dbgToggleRun(); return; }
        if (this.running) return; // the stepping keys need a paused machine
        if (e.key === 'F10') { e.preventDefault(); this.dbgControl('over'); }
        else if (e.key === 'F11') { e.preventDefault(); this.dbgControl(e.shiftKey ? 'out' : 'into'); }
        else if (e.key === 'F6') { e.preventDefault(); this.dbgControl('frame'); }
    }

    dbgToggleRun() {
        if (!this.romLoaded) return;
        if (this.running) {
            this.togglePause();
            this.dbgAfterStop('Paused');
        } else {
            this.dbg.resume = true;   // do not stop again on the breakpoint we are standing on
            this.togglePause();
            if (this.dbgUi) { this.dbgUi.setStatus('Running'); this.dbgUi.refresh(true); }
        }
    }

    // kind: 'into' | 'over' | 'out' | 'frame' | 'line' | 'to' (arg = address)
    dbgControl(kind, arg) {
        if (!this.romLoaded) return;
        if (this.running) this.stop();
        const btn = document.getElementById('btn-pause');
        if (btn) btn.textContent = 'RESUME';
        const r = this.dbg.control(kind, arg);
        this.dbgAfterStop(r.text);
    }

    // The frame loop stopped on a breakpoint / watchpoint.
    dbgHalt(text) {
        if (this.running) this.stop();
        const btn = document.getElementById('btn-pause');
        if (btn) btn.textContent = 'RESUME';
        this.dbgAfterStop(text);
    }

    dbgAfterStop(text) {
        this.ppu.renderFrame();   // show the picture as far as it got
        this.dbg.suspended = true;  // the log's bus reads must not trigger watchpoints
        try { this.dumpState(); } finally { this.dbg.suspended = false; }
        document.getElementById('status-text').textContent = 'Paused (Debug): ' + text;
        if (this.dbgUi) { this.dbgUi.setStatus(text); this.dbgUi.refresh(true); }
    }

    // The panel changed machine state (register / memory edit).
    dbgChanged() {
        this.dbg.suspended = true;
        try { this.dumpState(); } finally { this.dbg.suspended = false; }
    }

    // Pocket Camera: feed the webcam (if the user allows it) to the cartridge as a 128x112
    // greyscale picture. Without a camera the cartridge falls back to its test pattern.
    startCamera() {
        const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
        if (!md || typeof md.getUserMedia !== 'function') return;
        const W = 128, H = 112;
        md.getUserMedia({ video: { width: 320, height: 240, facingMode: 'user' }, audio: false }).then((stream) => {
            if (!this.mmu.rom || this.mmu.rom[0x147] !== 0xFC) { // another game was loaded meanwhile
                stream.getTracks().forEach((t) => t.stop());
                return;
            }
            const video = document.createElement('video');
            video.muted = true;
            video.playsInline = true;
            video.srcObject = stream;
            const played = video.play();
            if (played && typeof played.catch === 'function') played.catch(() => {});
            const canvas = document.createElement('canvas');
            canvas.width = W; canvas.height = H;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            const grey = new Uint8Array(W * H);
            this.camera = { stream, video };
            this.mmu.cameraSource = () => {
                const vw = video.videoWidth, vh = video.videoHeight;
                if (!vw || !vh) return null; // no frame yet: test pattern
                // Centre-crop to the sensor's 8:7 shape.
                const sw = Math.min(vw, vh * W / H), sh = sw * H / W;
                ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H);
                const px = ctx.getImageData(0, 0, W, H).data;
                for (let i = 0, j = 0; i < grey.length; i++, j += 4) {
                    grey[i] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
                }
                return grey;
            };
        }).catch((e) => console.warn('Camera not available, using the test pattern:', e && e.name));
    }

    stopCamera() {
        this.mmu.cameraSource = null;
        if (this.camera) {
            this.camera.stream.getTracks().forEach((t) => t.stop());
            this.camera = null;
        }
    }

    async loadROMFromUrl(url) {
        try {
            document.getElementById('status-text').textContent = "Fetching: " + url;
            const response = await fetch(url);
            if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
            const arrayBuffer = await response.arrayBuffer();
            const romData = new Uint8Array(arrayBuffer);

            this.bootRom(romData, url.split('/').pop() || "unknown_rom");
            console.log("Loaded ROM from URL:", url);
        } catch (e) {
            console.error("Failed to load ROM from URL:", e);
            document.getElementById('status-text').textContent = location.protocol === 'file:'
                ? "No web server: use Load ROM or drop a ROM file here"
                : "Load Failed: " + url;
        }
    }

    async loadROM(file) {
        if (!file) return;

        try {
            const arrayBuffer = await file.arrayBuffer();
            const romData = new Uint8Array(arrayBuffer);
            this.bootRom(romData, file.name);
            this.rememberRom(file.name, romData); // only files the user picked / dropped
        } catch (e) {
            console.error("Failed to load ROM:", e);
            document.getElementById('status-text').textContent = "Load Failed: " + file.name;
        }
    }

    // ---- Battery saves -----------------------------------------------------

    flushBatteryRam() {
        const mmu = this.mmu;
        if (!this.romLoaded || !this.romName) return;
        if (typeof mmu.exportBatteryRam !== 'function') return;
        if (!mmu.hasBattery || !mmu.ramDirty) return;
        try {
            const data = mmu.exportBatteryRam();
            if (data) {
                localStorage.setItem('gb_sram_' + this.romName, Utils.bytesToBase64(data));
            }
            mmu.ramDirty = false;
        } catch (e) {
            console.error("Battery save failed", e);
        }
    }

    restoreBatteryRam() {
        const mmu = this.mmu;
        if (typeof mmu.importBatteryRam !== 'function') return;
        try {
            const b64 = localStorage.getItem('gb_sram_' + this.romName);
            if (b64) mmu.importBatteryRam(Utils.base64ToBytes(b64));
            mmu.ramDirty = false;
        } catch (e) {
            // Unreadable save: start with blank cartridge RAM
        }
    }

    // ---- Controls ----------------------------------------------------------

    reset() {
        this.cancelRewind();
        this.rewindBuf.clear();
        this.rewindFrames = 0;
        this.cpu.reset(this.mmu.cgbHardware, this.mmu.cgbMode);
        this.ppu.reset();
        this.apu.reset();
        this.io.reset();
        if (this.romLoaded) this.start();
    }

    togglePause() {
        if (!this.romLoaded) return;
        const btn = document.getElementById('btn-pause');
        if (this.running) {
            this.stop();
            document.getElementById('status-text').textContent = "Paused";
            if (btn) btn.textContent = "RESUME";
        } else {
            this.start();
            document.getElementById('status-text').textContent = "Running";
            if (btn) btn.textContent = "PAUSE";
        }
    }

    toggleDebug() {
        this.debugMode = !this.debugMode;
        const panel = document.getElementById('debug-area');
        panel.style.display = this.debugMode ? 'block' : 'none';
        if (this.debugMode) {
            this.stop(); // Auto-pause
            document.getElementById('status-text').textContent = "Paused (Debug)";
            const btnPause = document.getElementById('btn-pause');
            if (btnPause) btnPause.textContent = "RESUME";
            this.dumpState();
        }
        this.dbgToggled(); // DEBUGGER
    }

    toggleTurbo() {
        if (!this.turboMode && this.linkBlocks('Turbo')) return; // LINK
        this.turboMode = !this.turboMode;
        const btn = document.getElementById('btn-turbo');
        // Button is optional now
        if (btn) btn.textContent = this.turboMode ? "TURBO: ON" : "TURBO: OFF";

        const btnMobile = document.getElementById('btn-turbo-mobile');
        if (btnMobile) {
            btnMobile.textContent = this.turboMode ? "TURBO: ON" : "TURBO";
            btnMobile.style.color = this.turboMode ? "#5849c2" : "#bbb"; // Visual feedback
        }

        if (typeof this.apu.setSpeed === 'function') this.apu.setSpeed(this.turboMode ? 3 : 1);

        console.log("Turbo Mode:", this.turboMode);
    }

    step() {
        if (!this.romLoaded) return;

        // Run one instruction (the CPU advances the rest of the machine itself)
        this.cpu.step();

        this.dumpState();
    }

    dumpState() {
        const log = document.getElementById('debug-log');
        if (!log) return;

        const toHex = (n, d = 2) => n.toString(16).toUpperCase().padStart(d, '0');

        let output = "--- CPU STATE ---\n";
        output += `PC: ${toHex(this.cpu.pc, 4)}  SP: ${toHex(this.cpu.sp, 4)}\n`;
        output += `AF: ${toHex(this.cpu.getAF(), 4)}  BC: ${toHex(this.cpu.getBC(), 4)}\n`;
        output += `DE: ${toHex(this.cpu.getDE(), 4)}  HL: ${toHex(this.cpu.getHL(), 4)}\n`;
        output += `Flags: Z:${this.cpu.getZ() ? 1 : 0} N:${this.cpu.getN() ? 1 : 0} H:${this.cpu.getH() ? 1 : 0} C:${this.cpu.getC() ? 1 : 0}\n`;
        output += `IME: ${this.cpu.ime}\n\n`;

        output += "--- MEMORY ---\n";
        output += `LCDC (FF40): ${toHex(this.mmu.readByte(0xFF40))}\n`;
        output += `STAT (FF41): ${toHex(this.mmu.readByte(0xFF41))}\n`;
        output += `LY   (FF44): ${toHex(this.mmu.readByte(0xFF44))}\n`;
        output += `IE   (FFFF): ${toHex(this.mmu.readByte(0xFFFF))}\n`;
        output += `IF   (FF0F): ${toHex(this.mmu.readByte(0xFF0F))}\n`;
        output += `ROM Bank: ${this.mmu.romBank}\n`;
        output += `CGB: ${this.mmu.cgbMode}\n`;
        output += `PPU Mode: ${this.ppu.mode}\n`;
        output += `BGP: ${toHex(this.ppu.bgp)}  OBP0: ${toHex(this.ppu.obp0)}  OBP1: ${toHex(this.ppu.obp1)}\n`;
        output += `WX: ${this.ppu.wx}  WY: ${this.ppu.wy}\n`;
        output += `VRAM[8000]: ${toHex(this.mmu.vram[0])} ${toHex(this.mmu.vram[1])} ${toHex(this.mmu.vram[2])} ${toHex(this.mmu.vram[3])}\n`;

        output += "--- VISIBLE SPRITES ---\n";
        let visibleCount = 0;
        for (let i = 0; i < 40; i++) {
            const y = this.mmu.oam[i * 4];
            const x = this.mmu.oam[i * 4 + 1];
            const t = this.mmu.oam[i * 4 + 2];
            const a = this.mmu.oam[i * 4 + 3];

            // Visible check: Y > 0 and Y < 160 (approx) and X > 0 and X < 168
            // Note: Hardware Y is Y+16, X is X+8.
            // So on screen (0-144), Y should be 16-160.
            if (x > 0 && x < 168 && y > 8 && y < 160) {
                visibleCount++;
                output += `OBJ${i.toString().padStart(2, '0')}: X=${x} Y=${y} T=${toHex(t)} A=${toHex(a)}`;

                // Dump first 2 bytes of tile data to check if solid
                const tAddr = t * 16; // Note: if 8x16 mode, this might check top tile
                // We access via VRAM assuming Bank 0 for simple dump
                const b1 = this.mmu.vram[tAddr];
                const b2 = this.mmu.vram[tAddr + 1];
                output += ` Data: ${toHex(b1)} ${toHex(b2)}\n`;
            }
        }
        if (visibleCount === 0) output += "None\n";
        output += "\n";

        // Dump Tiles 0-3 Data
        for (let tId = 0; tId < 4; tId++) {
            const tAddr = tId * 16;
            output += `Tile ${toHex(tId)}: `;
            for (let i = 0; i < 16; i++) {
                output += toHex(this.mmu.vram[tAddr + i]) + " ";
            }
            output += "\n";
        }

        // VRAM Usage Stats
        let nonzero = 0;
        for (let i = 0; i < 0x1800; i++) { // 6KB
            if (this.mmu.vram[i] !== 0) nonzero++;
        }
        output += `VRAM (8000-9800) Non-Zero Bytes: ${nonzero}\n`;
        output += "\n";

        output += "--- INSTRUCTION ---\n";
        const op = this.mmu.readByte(this.cpu.pc);
        const imm1 = this.mmu.readByte(this.cpu.pc + 1);
        const imm2 = this.mmu.readByte(this.cpu.pc + 2);
        output += `[PC]: ${toHex(op)} ${toHex(imm1)} ${toHex(imm2)}\n`;

        log.value = output;
    }

    copyDebugLog() {
        const log = document.getElementById('debug-log');
        if (!log) return;

        const btn = document.getElementById('btn-copy');
        const showCopied = () => {
            if (btn) btn.textContent = "COPIED!";
            setTimeout(() => { if (btn) btn.textContent = "COPY LOG"; }, 1000);
        };
        const legacyCopy = () => {
            log.select();
            document.execCommand('copy');
            showCopied();
        };

        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(log.value).then(showCopied, legacyCopy);
        } else {
            legacyCopy();
        }
    }

    toggleFps() {
        this.fpsEnabled = !this.fpsEnabled;
        const btn = document.getElementById('btn-fps');
        const counter = document.getElementById('fps-counter');

        if (this.fpsEnabled) {
            if (btn) btn.textContent = "FPS: ON";
            if (counter) counter.style.display = 'inline';
            this.frameCount = 0;
            this.lastFpsTime = performance.now();
        } else {
            if (btn) btn.textContent = "FPS: OFF";
            if (counter) counter.style.display = 'none';
        }
    }

    // ---- Savestates --------------------------------------------------------

    // Returns true if the state was stored, false otherwise.
    // Primary store is IndexedDB; falls back to localStorage (legacy location).
    // `slot` is 1..SLOT_COUNT; slot 1 uses the original single-slot keys, so states saved by
    // older versions load as slot 1.
    slotKey(slot) {
        return slot === 1 ? 'state:' + this.romName : 'state:' + this.romName + '#slot' + slot;
    }

    slotLegacyKey(slot) {
        return slot === 1 ? 'gb_savestate_' + this.romName : 'gb_savestate_' + this.romName + '#slot' + slot;
    }

    // The per-component state objects (what a savestate and a rewind snapshot are made of).
    captureState() {
        return {
            cpu: this.cpu.save(),
            mmu: this.mmu.save(),
            ppu: this.ppu.save(),
            apu: this.apu.save(),
            io: this.io.save(),
            sgb: this.sgb.save() // SGB / colour
        };
    }

    restoreState(state) {
        this.cpu.load(state.cpu);
        this.mmu.load(state.mmu);
        // SGB / colour: before the PPU (it decides where the PPU's line pixels go); absent in
        // older states -> SGB defaults
        this.sgb.load(state.sgb);
        this.ppu.load(state.ppu);
        this.apu.load(state.apu);
        this.io.load(state.io);
        this.lastTime = 0;   // avoid a time jump on the next frame
        this.cycleDebt = 0;
        if (typeof this.apu.flush === 'function') this.apu.flush();
    }

    // 80x72 RGB preview of the last rendered frame, base64 encoded (undefined if unavailable).
    makeThumb() {
        try {
            const fb = this.ppu.frameBuffer;
            if (!fb || !fb.data || fb.data.length !== 160 * 144 * 4) return undefined;
            const out = new Uint8Array(THUMB_W * THUMB_H * 3);
            let o = 0;
            for (let y = 0; y < THUMB_H; y++) {
                for (let x = 0; x < THUMB_W; x++) {
                    const i = ((y * 2) * 160 + x * 2) * 4;
                    out[o++] = fb.data[i]; out[o++] = fb.data[i + 1]; out[o++] = fb.data[i + 2];
                }
            }
            return Utils.bytesToBase64(out);
        } catch (e) {
            return undefined;
        }
    }

    async saveState(slot = this.slot) {
        if (!this.romLoaded || !this.romName) return false;
        const state = this.captureState();
        state.savedAt = Date.now();
        state.thumb = this.makeThumb();
        try {
            await this.stateStore.set(this.slotKey(slot), state);
            console.log("State Saved for " + this.romName);
            return true;
        } catch (e) {
            console.warn("IndexedDB save failed, trying localStorage", e);
        }
        try {
            localStorage.setItem(this.slotLegacyKey(slot), JSON.stringify(state));
            console.log("State Saved for " + this.romName);
            return true;
        } catch (e) {
            console.error("Save Failed", e);
            document.getElementById('status-text').textContent = "Save failed (storage full?)";
            return false;
        }
    }

    // Reads a slot's raw record (IndexedDB first, then the legacy localStorage copy); null if empty.
    async readSlot(slot) {
        let state = null;
        try {
            state = await this.stateStore.get(this.slotKey(slot));
        } catch (e) {
            state = null;
        }
        if (state === null) {
            // States written by the previous (localStorage-only) version
            const json = localStorage.getItem(this.slotLegacyKey(slot));
            if (!json) return null;
            state = JSON.parse(json);
        }
        return state;
    }

    async loadState(slot = this.slot) {
        if (!this.romLoaded || !this.romName) return false;

        try {
            const state = await this.readSlot(slot);
            if (state === null) return false;

            this.cancelRewind();
            this.restoreState(state);
            this.afterRestore();
            this.rewindBuf.clear(); // the old history belongs to a different timeline
            this.rewindFrames = 0;
            console.log("State Loaded for " + this.romName);
            return true;
        } catch (e) {
            console.error("Load Failed", e);
            document.getElementById('status-text').textContent = "State load failed";
            return false;
        }
    }

    // ---- Rewind --------------------------------------------------------------

    // Called from the frame loop every REWIND_INTERVAL emulated frames.
    captureRewind() {
        const t0 = performance.now();
        this.rewindBuf.push(this.captureState());
        const dt = performance.now() - t0;
        const st = this.rewindStats;
        st.captures++;
        st.totalMs += dt;
        if (dt > st.maxMs) st.maxMs = dt;
    }

    // Shared by rewind and savestate loads: cartridge RAM may now differ from what is on disk.
    afterRestore() {
        if (this.mmu.hasBattery) this.mmu.ramDirty = true;
    }

    // Runs the machine until the PPU finishes the next frame (bounded; the LCD may be off).
    runOneFrame() {
        const cpu = this.cpu, ppu = this.ppu;
        ppu.frameComplete = false;
        let c = 0;
        while (c < 80000) {
            c += cpu.step();
            if (ppu.frameComplete) break;
        }
        ppu.frameComplete = false;
    }

    // One display frame while the rewind input is held: every REWIND_EVERY-th call steps one
    // snapshot back, shows it and keeps the oldest snapshot as a floor.
    rewindStep() {
        const buf = this.rewindBuf;
        if (this.rewindTick++ % REWIND_EVERY !== 0) return;
        const snap = buf.length > 1 ? buf.pop() : buf.peek();
        if (snap) {
            this.restoreState(snap);
            this.afterRestore();
            this.runOneFrame();         // the snapshot has no picture: run one frame to draw it
            this.ppu.renderFrame();
        }
        this.updateRewindIndicator();
    }

    rewindSeconds() {
        return this.rewindBuf.length * REWIND_INTERVAL * FRAME_SECONDS;
    }

    updateRewindIndicator() {
        const ind = $('rewind-indicator');
        if (!ind) return;
        const left = this.rewindSeconds();
        ind.textContent = left > 0.2 ? '<< REWIND ' + left.toFixed(1) + 's' : '<< REWIND (START)';
        ind.style.display = 'block';
    }

    // `source` identifies who holds the rewind input ('key', 'gamepad', 'btn', ...); rewinding
    // lasts while any source holds it.
    setRewind(source, on) {
        if (on) this.rewindSources.add(source); else this.rewindSources.delete(source);
        const want = this.rewindSources.size > 0;
        if (want === this.rewinding) return;
        if (want) this.beginRewind(); else this.endRewind();
    }

    beginRewind() {
        if (!this.romLoaded || !this.running || !this.rewindOn || this.menuOpen) return;
        if (this.linkBlocks('Rewind')) return; // LINK
        this.rewinding = true;
        this.rewindTick = 0;
        this.applyVolume();      // mutes: the frames replayed to draw each step must not be heard
        if (typeof this.apu.flush === 'function') this.apu.flush();
        const wrap = $('screen-wrapper');
        if (wrap) wrap.classList.add('rewinding');
        const btn = $('btn-rewind');
        if (btn) btn.classList.add('active');
        this.updateRewindIndicator();
        this.setStatus('Rewinding');
    }

    endRewind() {
        if (!this.rewinding) return;
        this.rewinding = false;
        this.lastTime = 0;       // resume without a time jump
        this.cycleDebt = 0;
        this.rewindFrames = 0;
        if (typeof this.apu.flush === 'function') this.apu.flush();
        this.applyVolume();
        this.flushBatteryRam();  // the restored cartridge RAM is what the player now has
        const ind = $('rewind-indicator');
        if (ind) ind.style.display = 'none';
        const wrap = $('screen-wrapper');
        if (wrap) wrap.classList.remove('rewinding');
        const btn = $('btn-rewind');
        if (btn) btn.classList.remove('active');
        if (this.running) this.setStatus('Running: ' + this.romName);
    }

    cancelRewind() {
        this.rewindSources.clear();
        this.endRewind();
    }

    setStatus(text) {
        const el = $('status-text');
        if (el) el.textContent = text;
    }

    // ---- Actions (keys / gamepad / buttons) -----------------------------------

    handleAction(action, pressed, source = 'key') {
        if (action === 'rewind') { this.setRewind(source, pressed); return; }
        if (!pressed) return;
        switch (action) {
            case 'turbo': this.toggleTurbo(); break;
            case 'pause': this.togglePause(); break;
            case 'quicksave': this.quickSave(); break;
            case 'quickload': this.quickLoad(); break;
            case 'nextslot': this.cycleSlot(); break;
            case 'fullscreen': this.toggleFullscreen(); break;
            case 'mute': this.toggleMute(); break;
            case 'screenshot': this.screenshot(); break;
        }
    }

    // ---- Cheats (Game Genie / GameShark, js/cheats.js) -------------------------------

    cheatsKey() { return 'gb_cheats_' + this.romName; }

    // Replaces the active set with the one stored for the loaded ROM.
    loadCheats() {
        let data = null;
        try { data = JSON.parse(localStorage.getItem(this.cheatsKey()) || 'null'); } catch (e) { data = null; }
        this.cheats = CheatSet.fromJSON(data);
        this.cheatsChanged(false);
    }

    // Call after every change of the set: refreshes the fast-path flags and, if asked, the storage.
    cheatsChanged(save = true) {
        const list = this.cheats.list;
        this.mmu.cheats = this.cheats.hasRomPatches ? this.cheats : null;
        this.cheatRam = list.some((e) => e.type === 'gs' && e.enabled);
        if (save && this.romName) {
            try {
                if (list.length) localStorage.setItem(this.cheatsKey(), JSON.stringify(this.cheats.toJSON()));
                else localStorage.removeItem(this.cheatsKey());
            } catch (e) {
                this.setStatus('Cheats not saved (storage full?)');
            }
        }
        this.renderCheats();
    }

    cheatError(text) {
        const el = $('cheat-error');
        if (el) el.textContent = text;
    }

    addCheat(text, label = '') {
        text = String(text || '').trim();
        if (!this.romLoaded) { this.cheatError('Load a game first.'); return false; }
        if (!text) { this.cheatError('Enter a code.'); return false; }
        if (!parseCheat(text)) { this.cheatError('Invalid code. Game Genie: ABC-DEF-GHI, GameShark: 01VVAAAA.'); return false; }
        if (this.cheats.list.length >= CHEAT_ROWS) { this.cheatError('Too many cheats (max ' + CHEAT_ROWS + ').'); return false; }
        const entry = this.cheats.add(text, String(label || '').trim().slice(0, 40));
        if (!entry) { this.cheatError('Code already in the list.'); return false; }
        this.cheatError('');
        this.cheatsChanged();
        return true;
    }

    toggleCheat(i) {
        this.cheats.toggle(i);
        this.cheatsChanged();
    }

    removeCheat(i) {
        this.cheats.remove(i);
        this.cheatsChanged();
    }

    renderCheats() {
        const list = this.cheats.list;
        for (let i = 1; i <= CHEAT_ROWS; i++) {
            const row = $('cheat-' + i + '-row');
            if (!row) continue;
            const e = list[i - 1];
            row.style.display = e ? 'flex' : 'none';
            if (!e) continue;
            const text = $('cheat-' + i + '-text');
            if (text) text.textContent = e.code + (e.label ? ' ' + e.label : '');
            const on = $('cheat-' + i + '-on');
            if (on) on.checked = !!e.enabled;
            const del = $('cheat-' + i + '-del');
            if (del && del.setAttribute) del.setAttribute('aria-label', 'Delete cheat ' + e.code);
        }
        const none = $('cheat-empty');
        if (none) none.style.display = list.length ? 'none' : 'block';
    }

    // ---- Screenshot / battery file export ---------------------------------------------

    // Game title from the cartridge header (printable ASCII), else the file name without extension.
    romTitle() {
        const rom = this.mmu.rom;
        let t = '';
        if (rom && rom.length > 0x143) {
            for (let i = 0x134; i < 0x143 && rom[i] >= 0x20 && rom[i] < 0x7F; i++) t += String.fromCharCode(rom[i]);
        }
        t = t.trim() || String(this.romName || 'screenshot').replace(/\.[^.]*$/, '');
        return t.replace(/[\\/:*?"<>|\x00-\x1F]/g, '_').trim() || 'screenshot';
    }

    downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        const body = document.body;
        if (body && body.appendChild) body.appendChild(a);
        a.click();
        if (body && body.removeChild) body.removeChild(a);
        const t = setTimeout(() => URL.revokeObjectURL(url), 10000);
        if (t && t.unref) t.unref();
    }

    // The canvas holds the picture exactly as emulated (160x144, or 256x224 with the SGB border):
    // CSS scaling and smoothing do not touch its pixels.
    screenshot() {
        if (!this.romLoaded) { this.setStatus('No game loaded'); return false; }
        const canvas = $('screen');
        if (!canvas || typeof canvas.toBlob !== 'function') { this.setStatus('Screenshots are not supported here'); return false; }
        const name = this.romTitle() + '.png';
        canvas.toBlob((blob) => {
            if (!blob) { this.setStatus('Screenshot failed'); return; }
            this.downloadBlob(blob, name);
            this.setStatus('Screenshot: ' + name);
        }, 'image/png');
        return true;
    }

    savMessage(text) {
        this.setStatus(text);
        const el = $('sav-message');
        if (el) el.textContent = text;
    }

    // Cartridge RAM as a raw .sav (what other emulators use). The clock of MBC3 carts is not
    // included: the stored layout (js/mmu.js exportBatteryRam trailer) is not the common one.
    exportSav() {
        const mmu = this.mmu;
        if (!this.romLoaded) { this.savMessage('No game loaded'); return false; }
        if (!mmu.hasBattery || !mmu.eram || mmu.eram.length === 0) { this.savMessage('This game has no battery save'); return false; }
        const name = String(this.romName).replace(/\.[^.]*$/, '') + '.sav';
        this.downloadBlob(new Blob([mmu.eram.slice()], { type: 'application/octet-stream' }), name);
        this.savMessage('Saved ' + name + ' (' + mmu.eram.length + ' bytes' + (mmu.hasRtc ? ', no clock' : '') + ')');
        return true;
    }

    // Loads a .sav into the running game: size check, store like battery RAM, reset the game.
    async importSav(file) {
        if (!file) return false;
        const mmu = this.mmu;
        if (!this.romLoaded) { this.savMessage('Load a game first'); return false; }
        if (!mmu.hasBattery || !mmu.eram || mmu.eram.length === 0) { this.savMessage('This game has no battery save'); return false; }
        let bytes;
        try {
            bytes = new Uint8Array(await file.arrayBuffer());
        } catch (e) {
            this.savMessage('Could not read ' + file.name);
            return false;
        }
        const size = mmu.eram.length;
        // exactly the RAM; MBC3 saves may carry a clock block (ignored, except our own 13 bytes)
        const extra = bytes.length - size;
        const ok = extra === 0 || (mmu.hasRtc && (extra === 13 || extra === 44 || extra === 48));
        if (!ok) {
            this.savMessage('Wrong save size: ' + bytes.length + ' bytes, expected ' + size);
            return false;
        }
        mmu.importBatteryRam(extra === 13 ? bytes : bytes.subarray(0, size));
        mmu.ramDirty = true;
        this.flushBatteryRam();  // persist like battery RAM today
        this.reset();            // the game starts from its boot code and reads the new save
        if (this.menuOpen) { // keep the menu's pause
            this.stop();
            this.menuResume = true;
            const bp = $('btn-pause');
            if (bp) bp.textContent = 'RESUME';
        }
        this.savMessage('Save loaded: ' + file.name);
        return true;
    }

    // ---- Savestate slots -------------------------------------------------------

    setSlot(n) {
        this.slot = n;
        const btn = $('btn-slot');
        if (btn) btn.textContent = 'SLOT ' + n;
        for (let i = 1; i <= SLOT_COUNT; i++) {
            const row = $('slot-' + i + '-row');
            if (row) { if (i === n) row.classList.add('current'); else row.classList.remove('current'); }
        }
    }

    cycleSlot() {
        this.setSlot(this.slot % SLOT_COUNT + 1);
        this.setStatus('State slot ' + this.slot);
    }

    async quickSave() {
        if (!this.romLoaded) return false;
        const ok = await this.saveState();
        this.setStatus(ok ? 'Saved to slot ' + this.slot : 'Save failed');
        if (this.menuOpen) this.renderSlots();
        return ok;
    }

    async quickLoad() {
        if (!this.romLoaded) return false;
        const ok = await this.loadState();
        if (ok) this.setStatus('Loaded slot ' + this.slot);
        else if (!/failed/i.test($('status-text') ? $('status-text').textContent : '')) this.setStatus('Slot ' + this.slot + ' is empty');
        return ok;
    }

    // Fills the slot list of the menu (thumbnail, time, load enabled).
    async renderSlots() {
        const token = this.slotsToken = (this.slotsToken || 0) + 1;
        this.setSlot(this.slot);
        for (let n = 1; n <= SLOT_COUNT; n++) {
            let state = null;
            if (this.romLoaded && this.romName) {
                try { state = await this.readSlot(n); } catch (e) { state = null; }
            }
            if (token !== this.slotsToken) return; // a newer render started
            const time = $('slot-' + n + '-time');
            if (time) time.textContent = state && state.savedAt ? new Date(state.savedAt).toLocaleString() : (state ? 'SAVED' : 'EMPTY');
            const load = $('slot-' + n + '-load');
            if (load) load.disabled = !state;
            const canvas = $('slot-' + n + '-thumb');
            if (canvas && canvas.getContext) {
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    if (state && typeof state.thumb === 'string' && typeof ImageData !== 'undefined') {
                        const rgb = Utils.base64ToBytes(state.thumb);
                        const img = new ImageData(THUMB_W, THUMB_H);
                        for (let i = 0, o = 0; i < THUMB_W * THUMB_H; i++) {
                            img.data[i * 4] = rgb[o++]; img.data[i * 4 + 1] = rgb[o++]; img.data[i * 4 + 2] = rgb[o++]; img.data[i * 4 + 3] = 255;
                        }
                        ctx.putImageData(img, 0, 0);
                    } else {
                        ctx.fillStyle = '#000';
                        ctx.fillRect(0, 0, THUMB_W, THUMB_H);
                    }
                }
            }
        }
    }

    // ---- Settings (volume, scaling, smoothing, rewind) --------------------------

    applyVolume() {
        const s = this.settings;
        const v = (s.get('muted') || this.rewinding) ? 0 : s.get('volume'); // silent while going backwards
        // the APU's own master gain is 0.5 at full volume
        if (typeof this.apu.setMasterVolume === 'function') this.apu.setMasterVolume(v * 0.5);
    }

    toggleMute() {
        this.settings.set('muted', !this.settings.get('muted'));
        this.applyVolume();
        this.syncSettingsUI();
        this.setStatus(this.settings.get('muted') ? 'Sound muted' : 'Sound on');
    }

    // Size of the canvas wrapper: whole multiples of 160x144 when "integer scaling" is on.
    applyScale() {
        const wrap = $('screen-wrapper'), col = $('screen-column'), canvas = $('screen');
        if (canvas && canvas.style) canvas.style.imageRendering = this.settings.get('smoothing') ? 'auto' : 'pixelated';
        if (!wrap || !wrap.style) return;
        let w = '', h = '';
        if (this.settings.get('integerScale') && col && col.clientWidth) {
            const mobile = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 600px)').matches
                && !(typeof document !== 'undefined' && document.fullscreenElement);
            const availH = mobile ? window.innerHeight * 0.5 : col.clientHeight;
            // SGB / colour: 256x224 while an SGB border is shown
            const bw = this.sgb && this.sgb.borderShown ? 256 : 160, bh = bw === 256 ? 224 : 144;
            const k = Math.floor(Math.min(col.clientWidth / bw, (availH || Infinity) / bh));
            if (k >= 1) { w = bw * k + 'px'; h = bh * k + 'px'; }
        }
        wrap.style.width = w;
        wrap.style.height = h;
    }

    toggleFullscreen() {
        if (typeof document === 'undefined') return;
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (document.fullscreenElement || document.webkitFullscreenElement) {
            if (exit) exit.call(document);
            return;
        }
        const el = $('screen-column');
        const req = el && (el.requestFullscreen || el.webkitRequestFullscreen);
        if (!req) { this.setStatus('Fullscreen is not supported here'); return; }
        const p = req.call(el);
        if (p && typeof p.catch === 'function') p.catch(() => this.setStatus('Fullscreen was blocked'));
    }

    // Applies all persisted settings to the machine and the page.
    applySettings() {
        this.rewindOn = !!this.settings.get('rewind');
        if (!this.rewindOn) { this.cancelRewind(); this.rewindBuf.clear(); }
        this.applyVolume();
        this.applyVideoSettings(); // SGB / colour
        this.applyScale();
        this.syncSettingsUI();
        this.updateLegend();
        this.renderBindings();
    }

    syncSettingsUI() {
        const s = this.settings;
        const vol = $('volume-slider');
        if (vol) vol.value = String(Math.round(s.get('volume') * 100));
        const mute = $('btn-mute');
        if (mute) {
            mute.textContent = s.get('muted') ? 'UNMUTE' : 'MUTE';
            if (mute.setAttribute) mute.setAttribute('aria-pressed', String(!!s.get('muted')));
        }
        const set = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
        set('opt-integer', s.get('integerScale'));
        set('opt-smooth', s.get('smoothing'));
        set('opt-rewind', s.get('rewind'));
        this.syncVideoUI(); // SGB / colour
    }

    // ---- SGB / colour ---------------------------------------------------------------
    // Settings: sgb (bool), sgbBorder (bool), colorCorrection ('raw'|'cgb'|'gba'), dmgPalette.

    bindVideoUI() {
        this.sgb.onDisplayChange = () => this.updateScreenSize();
        const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
        on('opt-sgb', 'change', () => { this.settings.set('sgb', !!$('opt-sgb').checked); this.applyVideoSettings(); });
        on('opt-sgb-border', 'change', () => { this.settings.set('sgbBorder', !!$('opt-sgb-border').checked); this.applyVideoSettings(); });
        on('opt-color-correction', 'change', () => {
            const v = $('opt-color-correction').value;
            if (Object.prototype.hasOwnProperty.call(COLOR_CORRECTION_LABELS, v)) this.settings.set('colorCorrection', v);
            this.applyVideoSettings();
        });
        on('opt-dmg-palette', 'change', () => {
            const v = $('opt-dmg-palette').value;
            if (Object.prototype.hasOwnProperty.call(DMG_PALETTES, v)) this.settings.set('dmgPalette', v);
            this.applyVideoSettings();
        });
    }

    // Pushes the video settings into the PPU / SGB and redraws the current picture.
    applyVideoSettings() {
        const s = this.settings;
        if (typeof this.ppu.setColorCorrection === 'function') this.ppu.setColorCorrection(s.get('colorCorrection'));
        const pal = DMG_PALETTES[s.get('dmgPalette')] || DMG_PALETTES.green;
        this.ppu.setDmgColors(pal.colors);
        this.sgb.setEnabled(s.get('sgb'));
        this.sgb.setShowBorder(s.get('sgbBorder'));
        this.updateScreenSize();
        this.syncVideoUI();
        if (this.romLoaded && !this.running) this.ppu.renderFrame(); // paused: show the change
    }

    // Canvas size: 256x224 with an SGB border, else 160x144.
    updateScreenSize() {
        const canvas = $('screen'), wrap = $('screen-wrapper');
        const border = !!this.sgb.borderShown;
        const w = border ? 256 : 160, h = border ? 224 : 144;
        if (canvas && (canvas.width !== w || canvas.height !== h)) {
            canvas.width = w;
            canvas.height = h;
            if (this.romLoaded) this.ppu.renderFrame(); // resizing clears the canvas
        }
        if (wrap && wrap.classList) wrap.classList.toggle('sgb-border', border);
        this.applyScale();
    }

    syncVideoUI() {
        const s = this.settings;
        const chk = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
        const val = (id, v) => { const el = $(id); if (el) el.value = v; };
        chk('opt-sgb', s.get('sgb'));
        chk('opt-sgb-border', s.get('sgbBorder'));
        val('opt-color-correction', s.get('colorCorrection'));
        val('opt-dmg-palette', s.get('dmgPalette'));
    }
    // ---- end SGB / colour ---------------------------------------------------------

    // ---- Menu dialog -------------------------------------------------------------

    openMenu(section) {
        const dlg = $('menu-dialog');
        if (!dlg) return;
        if (!this.menuOpen) {
            this.cancelRewind();
            this.menuOpen = true;
            this.io.input.blocked = true;
            this.io.releaseKeys();
            this.menuResume = this.running && !this.debugMode;
            if (this.menuResume) {
                this.stop();
                this.setStatus('Paused (menu)');
                const bp = $('btn-pause');
                if (bp) bp.textContent = 'RESUME';
            }
            this.syncSettingsUI();
            this.renderBindings();
            this.renderSlots();
            this.renderRecents();
            if (dlg.showModal) dlg.showModal();
            else if (dlg.setAttribute) dlg.setAttribute('open', '');
        }
        const sec = section && $(section);
        if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'start' });
    }

    closeMenu() {
        const dlg = $('menu-dialog');
        if (dlg && dlg.open !== false && dlg.close) dlg.close(); // fires 'close' -> onMenuClosed
        else if (dlg && dlg.removeAttribute) dlg.removeAttribute('open');
        this.onMenuClosed();
    }

    onMenuClosed() {
        if (!this.menuOpen) return;
        this.endCapture();
        this.menuOpen = false;
        this.io.input.blocked = false;
        if (this.menuResume && this.romLoaded && !this.running && !this.debugMode) {
            this.start();
            this.setStatus('Running: ' + this.romName);
        }
        this.menuResume = false;
    }

    // ---- Rebinding -----------------------------------------------------------------

    renderBindings() {
        const b = this.settings.bindings;
        for (const a of ACTIONS) {
            const btn = $('bind-key-' + a);
            if (!btn) continue;
            const capturing = this.capture && this.capture.kind === 'key' && this.capture.action === a;
            btn.textContent = capturing ? 'PRESS A KEY...' : b.keysText(a);
            if (btn.setAttribute) btn.setAttribute('aria-label', 'Keyboard binding for ' + ACTION_LABELS[a] + ': ' + b.keysText(a) + '. Activate to change.');
        }
        for (const a of PAD_ACTIONS) {
            const btn = $('bind-pad-' + a);
            if (!btn) continue;
            const capturing = this.capture && this.capture.kind === 'pad' && this.capture.action === a;
            const text = b.pad[a].length ? b.pad[a].map(padLabel).join(' / ') : '-';
            btn.textContent = capturing ? 'PRESS A BUTTON...' : text;
            if (btn.setAttribute) btn.setAttribute('aria-label', 'Gamepad binding for ' + ACTION_LABELS[a] + ': ' + text + '. Activate to change.');
        }
    }

    beginCapture(kind, action) {
        this.capture = { kind, action, baseline: new Set() };
        if (kind === 'pad') {
            const pad = this.firstPad();
            if (pad) pad.buttons.forEach((bt, i) => { if (bt && bt.pressed) this.capture.baseline.add(i); });
            requestAnimationFrame(() => this.capturePadTick());
        }
        this.renderBindings();
    }

    endCapture() {
        if (!this.capture) return;
        this.capture = null;
        this.renderBindings();
    }

    firstPad() {
        const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
        if (!pads) return null;
        for (let i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected !== false) return pads[i];
        return null;
    }

    capturePadTick() {
        const cap = this.capture;
        if (!cap || cap.kind !== 'pad') return;
        const pad = this.firstPad();
        if (pad) {
            for (let i = 0; i < pad.buttons.length; i++) {
                const down = !!(pad.buttons[i] && pad.buttons[i].pressed);
                if (!down) cap.baseline.delete(i);
                else if (!cap.baseline.has(i)) {
                    this.settings.bindings.bindPad(cap.action, i);
                    this.settings.save();
                    this.capture = null;
                    this.renderBindings();
                    return;
                }
            }
        }
        requestAnimationFrame(() => this.capturePadTick());
    }

    onCaptureKey(e) {
        const cap = this.capture;
        if (!cap || cap.kind !== 'key') return false;
        e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
        if (e.key === 'Escape') { this.endCapture(); return true; }
        const token = keyToken(e);
        if (!token || IGNORED_BIND_KEYS.has(token)) return true;
        this.settings.bindings.bindKey(cap.action, token);
        this.settings.save();
        this.capture = null;
        this.renderBindings();
        this.updateLegend();
        return true;
    }

    resetBindings() {
        this.endCapture();
        this.settings.resetBindings();
        this.renderBindings();
        this.updateLegend();
    }

    // The on-page control legend follows the current key bindings.
    updateLegend() {
        const b = this.settings.bindings;
        const first = (a) => (b.keys[a].length ? keyLabel(b.keys[a][0]) : '-');
        const set = (id, text) => { const el = $(id); if (el) el.textContent = text; };
        const arrows = b.keys.up[0] === 'ArrowUp' && b.keys.down[0] === 'ArrowDown'
            && b.keys.left[0] === 'ArrowLeft' && b.keys.right[0] === 'ArrowRight';
        set('legend-dpad', arrows ? 'ARROWS' : ['up', 'left', 'down', 'right'].map(first).join(' '));
        set('legend-ba', first('b') + ' / ' + first('a'));
        set('legend-start', first('start'));
        set('legend-select', first('select'));
        set('legend-turbo', first('turbo'));
        set('legend-rewind', first('rewind'));
        set('legend-pause', first('pause'));
    }

    // ---- Recently loaded ROM files ---------------------------------------------------

    async rememberRom(name, bytes) {
        try {
            await this.recents.add(name, bytes);
            if (this.menuOpen) this.renderRecents();
        } catch (e) {
            console.warn("Could not remember ROM", e);
        }
    }

    async renderRecents() {
        let list = [];
        try { list = await this.recents.list(); } catch (e) { list = []; }
        this.recentList = list;
        for (let i = 1; i <= 6; i++) {
            const row = $('recent-' + i + '-row');
            if (!row) continue;
            const entry = list[i - 1];
            row.style.display = entry ? 'flex' : 'none';
            const open = $('recent-' + i + '-open');
            const del = $('recent-' + i + '-del');
            if (entry && open) {
                open.textContent = entry.name + ' (' + Math.max(1, Math.round(entry.size / 1024)) + ' KB)';
                if (open.setAttribute) open.setAttribute('aria-label', 'Open ' + entry.name);
            }
            if (entry && del && del.setAttribute) del.setAttribute('aria-label', 'Remove ' + entry.name + ' from the list');
        }
        const none = $('recent-empty');
        if (none) none.style.display = list.length ? 'none' : 'block';
    }

    async openRecent(index) {
        const entry = this.recentList && this.recentList[index];
        if (!entry) return false;
        let bytes = null;
        try { bytes = await this.recents.get(entry.name); } catch (e) { bytes = null; }
        if (!bytes) { this.setStatus('Could not read ' + entry.name); await this.renderRecents(); return false; }
        this.closeMenu();
        this.bootRom(bytes, entry.name);
        this.recents.touch(entry.name).catch(() => {});
        return true;
    }

    async deleteRecent(index) {
        const entry = this.recentList && this.recentList[index];
        if (!entry) return;
        try { await this.recents.remove(entry.name); } catch (e) { console.warn("Remove failed", e); }
        await this.renderRecents();
    }

    // ---- Page wiring for the features above -------------------------------------------

    bindExtraUI() {
        const on = (id, type, fn) => { const el = $(id); if (el) el.addEventListener(type, fn); };
        const flash = (btn, text, back) => {
            if (!btn) return;
            btn.textContent = text;
            setTimeout(() => { btn.textContent = back; }, 1000);
        };

        // Menu dialog
        on('btn-states', 'click', () => this.openMenu('sec-states'));
        on('btn-recent', 'click', () => this.openMenu('sec-recent'));
        on('btn-settings', 'click', () => this.openMenu('sec-display'));
        on('btn-menu-mobile', 'click', () => this.openMenu('sec-states'));
        on('menu-close', 'click', () => this.closeMenu());
        const dlg = $('menu-dialog');
        if (dlg) {
            dlg.addEventListener('close', () => this.onMenuClosed());
            dlg.addEventListener('cancel', (e) => { if (this.capture) e.preventDefault(); });
            dlg.addEventListener('click', (e) => { if (e.target === dlg) this.closeMenu(); });
        }
        // Key capture runs before everything else (capture phase) so the pressed key is not acted on
        document.addEventListener('keydown', (e) => { this.onCaptureKey(e); }, true);

        // Rewind: hold the button (pointer or Space)
        for (const [id, src] of [['btn-rewind', 'btn'], ['btn-rewind-mobile', 'btn-mobile']]) {
            const btn = $(id);
            if (!btn) continue;
            const down = (e) => { if (e && e.preventDefault) e.preventDefault(); this.setRewind(src, true); };
            const up = () => this.setRewind(src, false);
            btn.addEventListener('pointerdown', down);
            btn.addEventListener('pointerup', up);
            btn.addEventListener('pointercancel', up);
            btn.addEventListener('pointerleave', up);
            btn.addEventListener('blur', up);
            btn.addEventListener('contextmenu', (e) => { if (e && e.preventDefault) e.preventDefault(); });
            btn.addEventListener('keydown', (e) => {
                if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); if (!e.repeat) this.setRewind(src, true); }
            });
            btn.addEventListener('keyup', (e) => {
                if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); this.setRewind(src, false); }
            });
        }

        // Slots
        on('btn-slot', 'click', () => this.cycleSlot());
        for (let n = 1; n <= SLOT_COUNT; n++) {
            on('slot-' + n + '-save', 'click', async () => {
                this.setSlot(n);
                const btn = $('slot-' + n + '-save');
                const ok = await this.saveState(n);
                flash(btn, ok ? 'SAVED!' : 'FAILED', 'SAVE');
                this.renderSlots();
            });
            on('slot-' + n + '-load', 'click', async () => {
                this.setSlot(n);
                const btn = $('slot-' + n + '-load');
                const ok = await this.loadState(n);
                flash(btn, ok ? 'LOADED!' : 'EMPTY', 'LOAD');
            });
        }

        // Settings
        on('volume-slider', 'input', () => {
            const v = Number($('volume-slider').value) / 100;
            if (!Number.isFinite(v)) return;
            this.settings.set('volume', Math.min(1, Math.max(0, v)));
            if (this.settings.get('muted') && v > 0) this.settings.set('muted', false);
            this.applyVolume();
            this.syncSettingsUI();
        });
        on('btn-mute', 'click', () => this.toggleMute());
        on('opt-integer', 'change', () => { this.settings.set('integerScale', !!$('opt-integer').checked); this.applyScale(); });
        on('opt-smooth', 'change', () => { this.settings.set('smoothing', !!$('opt-smooth').checked); this.applyScale(); });
        on('opt-rewind', 'change', () => { this.settings.set('rewind', !!$('opt-rewind').checked); this.applySettings(); });
        on('btn-fullscreen', 'click', () => this.toggleFullscreen());
        if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', () => this.applyScale());
        document.addEventListener('fullscreenchange', () => this.applyScale());

        // Bindings
        for (const a of ACTIONS) on('bind-key-' + a, 'click', () => this.beginCapture('key', a));
        for (const a of PAD_ACTIONS) on('bind-pad-' + a, 'click', () => this.beginCapture('pad', a));
        on('btn-bindings-reset', 'click', () => this.resetBindings());

        // Recent ROMs
        for (let i = 1; i <= 6; i++) {
            on('recent-' + i + '-open', 'click', () => this.openRecent(i - 1));
            on('recent-' + i + '-del', 'click', () => this.deleteRecent(i - 1));
        }

        // Cheats
        on('btn-cheats', 'click', () => this.openMenu('sec-cheats'));
        const addFromForm = () => {
            if (this.addCheat($('cheat-code').value, $('cheat-label') ? $('cheat-label').value : '')) {
                $('cheat-code').value = '';
                if ($('cheat-label')) $('cheat-label').value = '';
            }
        };
        on('cheat-add', 'click', addFromForm);
        for (const id of ['cheat-code', 'cheat-label']) {
            on(id, 'keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addFromForm(); } });
        }
        for (let i = 1; i <= CHEAT_ROWS; i++) {
            on('cheat-' + i + '-on', 'change', () => this.toggleCheat(i - 1));
            on('cheat-' + i + '-del', 'click', () => this.removeCheat(i - 1));
        }
        this.renderCheats();

        // Screenshot, battery save export / import
        on('btn-screenshot', 'click', () => this.screenshot());
        on('btn-screenshot-mobile', 'click', () => this.screenshot());
        on('btn-sav-export', 'click', () => this.exportSav());
        on('sav-file', 'change', async (e) => {
            const input = e.target;
            const file = input && input.files && input.files[0];
            await this.importSav(file);
            if (input) input.value = ''; // the same file can be chosen again
        });
    }

    // ==== LINK: two-player link cable (js/link.js) ==========================================
    // While a link transport is attached (connecting, waiting or connected):
    //  - turbo and rewind are refused (they would run this side's time faster than the
    //    partner's or rewrite history the partner already reacted to); turbo is switched off
    //    when a link is set up;
    //  - pause / the menu / a hidden tab simply stop this side: the partner's transfers time
    //    out (its game reads 0xFF, as with no cable) and requests held here meanwhile are
    //    dropped as stale on resume (see js/link.js);
    //  - loading a savestate or resetting is allowed: the link endpoint forgets the in-flight
    //    exchange and re-sends a request still awaited, so nothing deadlocks; the partner's
    //    game is not rolled back, so games may notice the jump;
    //  - closing / leaving the page tells the partner (bye).

    linkInit() {
        this.link = new LinkPort();
        this.link.attachIO(this.io);
        this.link.onstatus = (state) => this.linkStatusChanged(state);
        this.linkHostSession = null; // host: { transport, offer, acceptAnswer } until connected
        this.linkBusy = false;
        this.linkWasConnected = false;
        this.linkPrefs = this.linkLoadPrefs();
        this.linkBindUI();
        this.linkSyncUI();
        this.linkStatusChanged(this.link.state);
        if (typeof window !== 'undefined' && window.addEventListener) {
            window.addEventListener('pagehide', () => this.link.disconnect());
        }
    }

    linkActive() {
        const s = this.link ? this.link.state : 'off';
        return s !== 'off' && s !== 'closed';
    }

    // True (and explains it in the status line) when `what` must not run while linked.
    linkBlocks(what) {
        if (!this.linkActive()) return false;
        this.setStatus(what + ' is off while the link cable is in use');
        return true;
    }

    linkLoadPrefs() {
        const d = { mode: 'local', room: 'gbc', stun: false, stunUrl: DEFAULT_STUN_URL };
        try {
            const p = JSON.parse(localStorage.getItem('gb_link') || 'null');
            if (p && typeof p === 'object') {
                if (['local', 'host', 'join'].includes(p.mode)) d.mode = p.mode;
                if (typeof p.room === 'string' && p.room.trim()) d.room = p.room.trim().slice(0, 40);
                d.stun = !!p.stun;
                if (typeof p.stunUrl === 'string') d.stunUrl = p.stunUrl.trim().slice(0, 200);
            }
        } catch (e) { /* defaults */ }
        return d;
    }

    linkReadForm() {
        const p = this.linkPrefs;
        const mode = $('link-mode');
        if (mode && ['local', 'host', 'join'].includes(mode.value)) p.mode = mode.value;
        const room = $('link-room');
        if (room) p.room = String(room.value || '').trim().slice(0, 40) || 'gbc';
        const stun = $('link-stun');
        if (stun) p.stun = !!stun.checked;
        const url = $('link-stun-url');
        if (url) p.stunUrl = String(url.value || '').trim().slice(0, 200);
        try { localStorage.setItem('gb_link', JSON.stringify(p)); } catch (e) { /* not persisted */ }
        return p;
    }

    linkSyncUI() {
        const p = this.linkPrefs;
        const set = (id, prop, v) => { const el = $(id); if (el) el[prop] = v; };
        set('link-mode', 'value', p.mode);
        set('link-room', 'value', p.room);
        set('link-stun', 'checked', p.stun);
        set('link-stun-url', 'value', p.stunUrl);
        set('link-local', 'hidden', p.mode !== 'local');
        set('link-rtc', 'hidden', p.mode === 'local');
        set('link-host', 'hidden', p.mode !== 'host');
        set('link-join', 'hidden', p.mode !== 'join');
    }

    linkBindUI() {
        const on = (id, type, fn) => { const el = $(id); if (el) el.addEventListener(type, fn); };
        on('btn-link', 'click', () => this.openMenu('sec-link'));
        on('link-mode', 'change', () => { this.linkReadForm(); this.linkSyncUI(); this.linkMessage(''); });
        for (const id of ['link-room', 'link-stun', 'link-stun-url']) on(id, 'change', () => this.linkReadForm());
        on('link-local-connect', 'click', () => this.linkConnectLocal());
        on('link-host-start', 'click', () => this.linkHost());
        on('link-answer-accept', 'click', () => this.linkAcceptAnswer());
        on('link-join-start', 'click', () => this.linkJoin());
        on('link-offer-copy', 'click', () => this.linkCopy('link-offer-out', 'link-offer-copy'));
        on('link-answer-copy', 'click', () => this.linkCopy('link-answer-out', 'link-answer-copy'));
        on('link-disconnect', 'click', () => this.linkDisconnect());
    }

    // Plugs a transport into the link port (replacing any previous one).
    linkUse(transport) {
        if (this.turboMode) this.toggleTurbo();
        this.cancelRewind();
        this.link.connect(transport);
    }

    linkConnectLocal() {
        const p = this.linkReadForm();
        this.linkHostSession = null;
        try {
            this.linkUse(new BroadcastTransport(p.room));
            this.linkMessage('Room "' + p.room + '": open this page in another tab or window and connect to the same room.');
        } catch (e) {
            this.linkError(e);
        }
    }

    // The STUN server is only used when the user ticked the box.
    linkStunUrl() {
        const p = this.linkReadForm();
        return p.stun ? (p.stunUrl || DEFAULT_STUN_URL) : '';
    }

    async linkHost() {
        if (this.linkBusy) return;
        this.linkBusy = true;
        this.linkDisconnect();
        const out = $('link-offer-out');
        if (out) out.value = '';
        this.linkMessage('Creating the offer code...');
        try {
            const h = await createRtcHost({ stunUrl: this.linkStunUrl() });
            this.linkHostSession = h;
            this.linkUse(h.transport);
            if (out) out.value = h.offer;
            this.linkMessage('Send the offer code to the other player, then paste their answer code below.');
        } catch (e) {
            this.linkError(e);
        } finally {
            this.linkBusy = false;
        }
    }

    async linkAcceptAnswer() {
        const h = this.linkHostSession;
        if (!h || h.transport !== this.link.transport) { this.linkMessage('Create an offer code first.'); return; }
        try {
            await h.acceptAnswer($('link-answer-in') ? $('link-answer-in').value : '');
            this.linkMessage('Connecting...');
        } catch (e) {
            this.linkError(e);
        }
    }

    async linkJoin() {
        if (this.linkBusy) return;
        this.linkBusy = true;
        const code = $('link-offer-in') ? $('link-offer-in').value : '';
        this.linkDisconnect();
        const out = $('link-answer-out');
        if (out) out.value = '';
        this.linkMessage('Creating the answer code...');
        try {
            const g = await createRtcGuest(code, { stunUrl: this.linkStunUrl() });
            this.linkUse(g.transport);
            if (out) out.value = g.answer;
            this.linkMessage('Send the answer code back to the host.');
        } catch (e) {
            this.linkError(e);
        } finally {
            this.linkBusy = false;
        }
    }

    linkDisconnect() {
        this.linkHostSession = null;
        this.link.disconnect();
    }

    linkCopy(fromId, btnId) {
        const el = $(fromId), btn = $(btnId);
        if (!el || !el.value) return;
        const done = (ok) => {
            if (!btn) return;
            btn.textContent = ok ? 'COPIED!' : 'SELECT + COPY';
            setTimeout(() => { btn.textContent = 'COPY'; }, 1000);
        };
        const legacy = () => {
            let ok = false;
            try { el.select(); ok = !!document.execCommand('copy'); } catch (e) { ok = false; }
            done(ok);
        };
        if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(el.value).then(() => done(true), legacy);
        } else {
            legacy();
        }
    }

    linkMessage(text) {
        const el = $('link-message');
        if (el) el.textContent = text;
    }

    linkError(e) {
        this.linkMessage('Error: ' + (e && e.message ? e.message : String(e)));
    }

    linkStatusChanged(state) {
        const text = {
            off: 'NOT CONNECTED', connecting: 'CONNECTING...', waiting: 'WAITING FOR THE OTHER PLAYER',
            connected: 'CONNECTED', closed: 'DISCONNECTED',
        }[state] || String(state).toUpperCase();
        const el = $('link-status');
        if (el) el.textContent = text;
        const btn = $('link-disconnect');
        if (btn) btn.disabled = state === 'off';
        const head = $('btn-link');
        if (head) head.classList.toggle('active', state === 'connected');
        if (state === 'connected') {
            if (this.turboMode) this.toggleTurbo();
            this.linkHostSession = null;
            this.linkMessage('');
            if (!this.linkWasConnected) this.setStatus('Link cable connected');
            this.linkWasConnected = true;
        } else if (this.linkWasConnected) {
            this.linkWasConnected = false;
            this.setStatus('Link cable disconnected');
        }
    }
    // ==== /LINK ================================================================================

    // Offline support: only over http(s); file:// has no service workers.
    registerServiceWorker() {
        if (typeof navigator === 'undefined' || !navigator.serviceWorker || typeof location === 'undefined'
            || !/^https?:$/.test(location.protocol)) return null;
        try {
            return Promise.resolve(navigator.serviceWorker.register('sw.js')).catch((e) => console.warn("Service worker not registered", e));
        } catch (e) {
            return null;
        }
    }

    // ---- Main loop ---------------------------------------------------------

    loop(timestamp) {
        if (!this.running) return;
        if (typeof this.io.pollGamepad === 'function') this.io.pollGamepad();

        if (this.rewinding) {
            try {
                this.rewindStep();
            } catch (e) {
                console.error("Rewind failed:", e);
                this.cancelRewind();
                this.rewindBuf.clear();
            }
            this.frameId = requestAnimationFrame((t) => this.loop(t));
            return;
        }

        if (this.lastTime === 0) this.lastTime = timestamp;
        const elapsed = timestamp - this.lastTime;
        this.lastTime = timestamp;

        // Cap wall time so a stalled tab does not produce a huge burst of cycles
        const safeElapsed = Math.min(elapsed, 100);

        let speedMult = 1;
        if (this.io.doubleSpeed) speedMult = 2;
        if (this.turboMode) speedMult *= 3;

        // GB clock: 4194.304 cycles per ms, plus any remainder from the previous frame
        const budget = safeElapsed * 4194.304 * speedMult + this.cycleDebt;

        const cpu = this.cpu;
        const ppu = this.ppu;
        const io = this.io;
        const mmu = this.mmu;

        const canSkip = typeof ppu.cyclesUntilNextEvent === 'function'
            && typeof io.cyclesUntilNextIrq === 'function'
            && typeof cpu.idle === 'function';

        let cyclesRun = 0;
        let frameReady = false;
        // DEBUGGER: with the panel open the instruction loop below is skipped (limit 0) and
        // this.dbg.run() runs the slice instead; closed, the loop is exactly what it was.
        const dbgOn = this.dbg.active;
        const runLimit = dbgOn ? 0 : budget;

        try {
            while (cyclesRun < runLimit) {
                let cycles;
                if (canSkip && cpu.halted && (mmu.ie & mmu.io[0x0F] & 0x1F) === 0) {
                    // HALT with no pending interrupt: skip ahead to the next event
                    const ds = io.doubleSpeed;
                    let n = ppu.cyclesUntilNextEvent();      // in system cycles
                    if (ds) n *= 2;                            // -> CPU cycles
                    const t = io.cyclesUntilNextIrq();         // already CPU cycles
                    if (t < n) n = t;
                    const left = budget - cyclesRun;
                    if (left < n) n = left;
                    n &= ~3;                                   // whole machine cycles
                    cycles = n > 4 ? cpu.idle(n) : cpu.step();
                } else {
                    cycles = cpu.step();
                }
                // PPU, APU and timers have already been advanced by the CPU
                cyclesRun += cycles;

                if (ppu.frameComplete) {
                    ppu.frameComplete = false;
                    frameReady = true;
                    this.frameCount++;
                    this.sramFrames++;
                    if (this.cheatRam) this.cheats.applyRam(this.cheatWrite);
                    if (this.rewindOn && ++this.rewindFrames >= REWIND_INTERVAL) {
                        this.rewindFrames = 0;
                        this.captureRewind();
                    }
                }
            }

            if (dbgOn) { // DEBUGGER
                const r = this.dbg.run(budget);
                cyclesRun = r.cycles;
                if (r.frames > 0 && this.cheatRam) this.cheats.applyRam(this.cheatWrite);
                if (r.frames > 0) { frameReady = true; this.frameCount += r.frames; this.sramFrames += r.frames; }
                if (r.stopped) { ppu.renderFrame(); this.dbgHalt(r.hit ? r.hit.text : 'Stopped'); return; }
            }

            this.cycleDebt = budget - cyclesRun; // <= 0: overshoot carried to next call

            // Render once per loop call, not once per completed frame (matters in turbo)
            if (frameReady) {
                ppu.renderFrame();
                this.lastFrameTime = timestamp;
            } else if (timestamp - this.lastFrameTime >= 2000) {
                // No frame for 2s (LCD off): present whatever the PPU has
                ppu.renderFrame();
                this.lastFrameTime = timestamp;
            }

            if (this.sramFrames >= 120) {
                this.sramFrames = 0;
                this.flushBatteryRam();
            }
        } catch (e) {
            console.error("Emulator Crash:", e);
            this.stop();
            document.getElementById('status-text').textContent = "CRASHED (See Console)";
            this.toggleDebug(); // Auto-open debug
            return;
        }

        // FPS Calculation
        const now = performance.now();
        if (now - this.lastFpsTime >= 1000) {
            if (this.fpsEnabled) {
                const fps = Math.round((this.frameCount * 1000) / (now - this.lastFpsTime));
                document.getElementById('fps-counter').textContent = `FPS: ${fps}`;
            }
            this.frameCount = 0;
            this.lastFpsTime = now;
        }

        this.frameId = requestAnimationFrame((t) => this.loop(t));
    }
}

// Initialise once the DOM is ready (the script may be injected after DOMContentLoaded)
function initEmulator() {
    const gb = new Gameboy();
    window.gb = gb; // For debugging
    // Offline support (http/https only); registered after load so it never competes with startup
    if (document.readyState === 'complete') gb.registerServiceWorker();
    else window.addEventListener('load', () => gb.registerServiceWorker());
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initEmulator);
} else {
    initEmulator();
}
