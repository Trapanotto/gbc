// Two-player link cable: a transport-independent link endpoint (LinkPort) for the serial
// port in js/io.js, plus the transports (same-browser BroadcastChannel, WebRTC DataChannel).
//
// ---- Protocol ---------------------------------------------------------------------------
//
// The two emulators are not cycle-locked and messages take time to arrive, so a transfer is
// a request/response exchange instead of a bit-by-bit simulation of the wire:
//
//   master (SC = $81, internal clock)            slave (SC = $80, external clock)
//   writes SC: sends   x {s: seq, b: SB, f, d}  ->  waits (in its own emulated time) up to
//   the bit clock runs as usual (4096 or 128          HOLD cycles for its game to arm SC = $80,
//   CPU cycles); if the reply is not there yet        then replies r {s, b: its SB} and starts
//   when the 8th bit is due, the bit clock stalls     clocking the master's byte in: after one
//   (the CPU keeps running) for up to                 transfer time (converted to its own clock
//   TIMEOUT cycles                              <-    speed) SB = master's byte, SC bit 7 = 0,
//   r arrives: SB = slave's byte, SC bit 7 = 0,       IF bit 3 (serial interrupt).
//   IF bit 3 (at the nominal end if the reply was
//   early, else at once)
//
//  - A slave that is not armed when the HOLD expires answers with its SB anyway (the master
//    clocks in whatever the port shifts out) and its own state is unchanged.
//  - Both masters: a side whose own internal-clock transfer is running answers 0xFF to the
//    peer's request; both transfers then complete with 0xFF, like with no cable.
//  - Timeout: when no reply arrives within TIMEOUT stalled cycles, the master completes with
//    0xFF (no cable); a late reply is recognised by its sequence number and ignored.
//  - No link attached, or attached without a partner (not connected yet, disconnected):
//    exactly today's no-cable behaviour (internal clock shifts in 0xFF on time, external
//    clock never completes).
//  - Disconnect: a master waiting for a reply completes at once with 0xFF; a held request is
//    dropped; a slave exchange already being clocked in completes normally.
//  - Requests are applied at safe points only: between emulation slices (message handlers
//    run between animation frames) or when the slave's game writes SC.
//  - A held request older than MAX_AGE_MS of wall time (this side was paused) is dropped, so
//    a resumed emulator never acts on a request whose master has long timed out.
//  - Savestates: SB/SC/serialCycles plus io.serialRx (byte being clocked in) and
//    io.serialStall are saved. After a load (or reset) the endpoint forgets held/pending
//    requests and re-sends the request of a master transfer still waiting for its byte, so a
//    restored state never waits for a reply nobody will send (and the timeout still bounds it).
//
// Messages are small plain objects {p: 'gbl', v: 1, from: id, t, ...}:
//   h   hello (a: 1 = answer to a hello, to: id). Pairs this endpoint with the first peer
//       that says hello; others (a third tab in the same room) are ignored.
//   x   transfer request {s, b, f: CGB fast clock, d: master in double speed}
//   r   reply {s, b, m: 1 when the answering side is itself a master}
//   bye the peer leaves (page closed, disconnect)
//
// ---- Transports ---------------------------------------------------------------------------
//
// Any object with: send(msg), close(), state ('connecting' | 'open' | 'closed'), and the
// callbacks onmessage(msg) and onstatechange(state) that LinkPort sets.
//   BroadcastTransport   two tabs / windows of the same browser (no network at all)
//   RtcTransport         WebRTC DataChannel (ordered, reliable) between two devices, with
//                        manual signalling: createRtcHost() -> offer code, createRtcGuest(offer)
//                        -> answer code, host.acceptAnswer(answer). No server is contacted,
//                        except the STUN server the user explicitly opts into.

export const LINK_VERSION = 1;
export const LINK_TIMEOUT_CYCLES = 1 << 22; // ~1 s: master's bit clock stall before it gives up (0xFF)
export const LINK_HOLD_CYCLES = 1 << 18;    // ~62 ms: slave waits this long for its game to arm SC=$80
export const LINK_MAX_AGE_MS = 250;         // wall time after which a held request is stale
export const LINK_FAST_SLICE = 1024;         // ~0.24 ms: slice length (CPU cycles) while a transfer is hot, see sliceCycles()
export const LINK_HOT_CYCLES = 1 << 19;        // ~125 ms of emulated time after the last serial activity
export const DEFAULT_STUN_URL = 'stun:stun.l.google.com:19302';

export const AUX_MAX_JSON = 512;

const validAuxType = (t) => typeof t === 'string' && /^[a-z0-9_.-]{1,32}$/.test(t);

const ICE_URL = /^(stun|stuns|turn|turns):[A-Za-z0-9._~%\[\]:-]{1,200}(\?transport=(udp|tcp))?$/i;

// Validates and normalises a list of RTCIceServer entries supplied by the user. TURN(S) entries need
// a username and a credential. Unknown fields are dropped.
export function validateIceServers(list) {
    if (list === undefined || list === null) return [];
    if (!Array.isArray(list)) throw new Error('ICE servers must be a list');
    if (list.length > 8) throw new Error('At most 8 ICE servers are supported');
    return list.map((e, i) => {
        if (!e || typeof e !== 'object') throw new Error('ICE server #' + (i + 1) + ' is not an object');
        const urls = Array.isArray(e.urls) ? e.urls : [e.urls];
        if (urls.length === 0 || urls.length > 4) throw new Error('ICE server #' + (i + 1) + ' needs 1-4 URLs');
        let needsAuth = false;
        for (const u of urls) {
            if (typeof u !== 'string' || !ICE_URL.test(u.trim())) throw new Error('ICE server #' + (i + 1) + ': "' + String(u).slice(0, 60) + '" is not a stun:/stuns:/turn:/turns: URL');
            if (/^turns?:/i.test(u.trim())) needsAuth = true;
        }
        const out = { urls: Array.isArray(e.urls) ? urls.map((u) => u.trim()) : urls[0].trim() };
        const okStr = (v) => typeof v === 'string' && v.length > 0 && v.length <= 512;
        if (e.username !== undefined && !okStr(e.username)) throw new Error('ICE server #' + (i + 1) + ': invalid username');
        if (e.credential !== undefined && !okStr(e.credential)) throw new Error('ICE server #' + (i + 1) + ': invalid credential');
        if (needsAuth && (e.username === undefined || e.credential === undefined)) throw new Error('ICE server #' + (i + 1) + ': TURN needs a username and a credential');
        if (e.username !== undefined) out.username = e.username;
        if (e.credential !== undefined) out.credential = e.credential;
        return out;
    });
}

const SERIAL_NORMAL = 4096; // CPU cycles per byte, see io.js
const SERIAL_FAST = 128;

function randomId() {
    const c = globalThis.crypto;
    if (c && typeof c.getRandomValues === 'function') {
        const a = new Uint32Array(2);
        c.getRandomValues(a);
        return a[0].toString(36) + a[1].toString(36);
    }
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

const defaultNow = () => (globalThis.performance && typeof performance.now === 'function' ? performance.now() : Date.now());
const byteOf = (v) => (Number.isInteger(v) ? v & 0xFF : 0xFF);

export class LinkPort {
    constructor({ now = defaultNow, id = randomId(), iceServers = [] } = {}) {
        this.io = null;
        this.transport = null;
        this.id = id;
        this.peer = null;       // id of the paired peer (null: none)
        this.seq = 0;           // last request number sent
        this.pending = 0;       // request this master waits a reply for (0: none)
        this.held = null;       // request received while this slave was not armed yet
        this.now = now;
        this.timeoutCycles = LINK_TIMEOUT_CYCLES;
        this.holdCycles = LINK_HOLD_CYCLES;
        this.maxAgeMs = LINK_MAX_AGE_MS;
        this.hot = 0;           // emulated cycles left in which messages should be polled promptly
        this.auxHandlers = new Map();
        this.iceServers = validateIceServers(iceServers);
        this.onstatus = null;   // (state) => void, for the UI
        this.stats = { sent: 0, received: 0, timeouts: 0 };
    }

    // 'off' (no transport) | 'connecting' | 'waiting' (open, no partner) | 'connected' | 'closed'
    get state() {
        const t = this.transport;
        if (!t) return 'off';
        if (t.state === 'closed') return 'closed';
        if (t.state !== 'open') return 'connecting';
        return this.peer !== null ? 'connected' : 'waiting';
    }

    get connected() {
        return this.peer !== null && this.transport !== null && this.transport.state === 'open';
    }

    attachIO(io) {
        this.io = io;
        io.link = this;
    }

    detachIO() {
        if (this.io && this.io.link === this) this.io.link = null;
        this.io = null;
    }

    connect(transport) {
        if (this.transport) this.disconnect();
        this.transport = transport;
        transport.onmessage = (msg) => this.receive(msg);
        transport.onstatechange = (state) => this.transportState(transport, state);
        if (transport.state === 'open') this.post({ t: 'h' });
        this.emit();
    }

    disconnect() {
        const t = this.transport;
        if (!t) return;
        if (t.state === 'open') this.post({ t: 'bye' });
        this.transport = null;
        t.onmessage = null;
        t.onstatechange = null;
        try { t.close(); } catch (e) { /* already gone */ }
        this.peerLost();
        this.emit();
    }

    transportState(t, state) {
        if (t !== this.transport) return;
        if (state === 'open') this.post({ t: 'h' });
        else if (state === 'closed') this.peerLost();
        this.emit();
    }

    emit() {
        if (this.onstatus) {
            try { this.onstatus(this.state); } catch (e) { console.error(e); }
        }
    }

    post(msg) {
        const t = this.transport;
        if (!t || t.state !== 'open') return;
        msg.p = 'gbl';
        msg.v = LINK_VERSION;
        msg.from = this.id;
        try {
            t.send(msg);
            this.stats.sent++;
        } catch (e) {
            console.warn('Link: send failed', e);
        }
    }

    // ---- incoming messages (untrusted: validated) ----

    receive(msg) {
        if (!msg || typeof msg !== 'object' || msg.p !== 'gbl' || msg.v !== LINK_VERSION) return;
        if (typeof msg.from !== 'string' || msg.from === this.id || msg.from.length > 64) return;
        if (msg.to !== undefined && msg.to !== this.id) return;
        this.stats.received++;
        if (msg.t === 'h') {
            if (this.peer === null) {
                this.peer = msg.from;
                this.held = null;
                this.pending = 0;
                if (!msg.a) this.post({ t: 'h', a: 1, to: msg.from });
                this.emit();
            } else if (this.peer === msg.from && !msg.a) {
                this.post({ t: 'h', a: 1, to: msg.from });
            }
            return;
        }
        if (msg.from !== this.peer) return;
        const s = msg.s;
        switch (msg.t) {
            case 'x': if (Number.isInteger(s)) this.onRequest(s, byteOf(msg.b), !!msg.f, !!msg.d); break;
            case 'r': if (Number.isInteger(s)) this.onReply(s, byteOf(msg.b)); break;
            case 'aux': this.onAuxMessage(msg.k, msg.d); break;
            case 'bye':
                this.peerLost();
                this.post({ t: 'h' }); // look for a new partner (the other tab may be reloading)
                this.emit();
                break;
        }
    }

    // ---- side channel (e.g. infrared state between the two front ends) ----
    // Small JSON-able payloads (up to AUX_MAX_JSON characters) tagged with a type string; delivered
    // to the paired peer only, in order, outside the byte-exchange protocol and never saved.

    sendAux(type, payload = null) {
        if (!validAuxType(type)) throw new TypeError('Aux type must be 1-32 characters of a-z 0-9 _ . -');
        const json = JSON.stringify(payload === undefined ? null : payload);
        if (json === undefined || json.length > AUX_MAX_JSON) throw new RangeError('Aux payload is not JSON or is larger than ' + AUX_MAX_JSON + ' characters');
        if (!this.connected) return false;
        this.post({ t: 'aux', k: type, d: payload === undefined ? null : payload });
        return true;
    }

    // cb(payload) for aux messages of this type; returns a function that removes it.
    onAux(type, cb) {
        if (!validAuxType(type)) throw new TypeError('Aux type must be 1-32 characters of a-z 0-9 _ . -');
        if (typeof cb !== 'function') throw new TypeError('onAux needs a function');
        let set = this.auxHandlers.get(type);
        if (!set) this.auxHandlers.set(type, set = new Set());
        set.add(cb);
        return () => { set.delete(cb); };
    }

    onAuxMessage(type, payload) {
        if (!validAuxType(type)) return;
        const set = this.auxHandlers.get(type);
        if (!set || set.size === 0) return;
        let json;
        try { json = JSON.stringify(payload === undefined ? null : payload); } catch (e) { return; }
        if (json === undefined || json.length > AUX_MAX_JSON) return;
        for (const cb of [...set]) {
            try { cb(payload === undefined ? null : payload); } catch (e) { console.error(e); }
        }
    }

    // ---- ICE servers for the WebRTC path (API only; nothing is contacted unless configured) ----

    // list: [{ urls: 'stun:host:3478' | [...], username?, credential? }, ...]; throws on invalid input
    // and then keeps the previous list. [] clears it.
    setIceServers(list) {
        this.iceServers = validateIceServers(list);
        return this.getIceServers();
    }

    getIceServers() {
        return this.iceServers.map((e) => ({ ...e, urls: Array.isArray(e.urls) ? [...e.urls] : e.urls }));
    }

    // Options for createRtcHost / createRtcGuest: { ...extra, iceServers }.
    rtcOptions(extra = {}) {
        return { ...extra, iceServers: this.getIceServers() };
    }

    peerLost() {
        this.peer = null;
        this.held = null;
        this.pending = 0;
        const io = this.io;
        // a master stalled for a reply that will never come: no cable -> 0xFF now
        if (io && io.serialStall && io.serialRx < 0 && io.serialCycles > 1) io.serialCycles = 1;
    }

    // ---- master side (called by io.js) ----

    masterBusy() {
        const io = this.io;
        return (io.sc & 0x81) === 0x81 && io.serialCycles > 0;
    }

    // The game started an internal-clock transfer of `sb`.
    masterStart(sb, fast) {
        this.hot = LINK_HOT_CYCLES;
        if (this.held) { this.post({ t: 'r', s: this.held.s, b: 0xFF, m: 1 }); this.held = null; }
        if (!this.connected) { this.pending = 0; return; }
        this.seq = (this.seq % 0x3FFFFFFF) + 1;
        this.pending = this.seq;
        this.post({ t: 'x', s: this.seq, b: sb & 0xFF, f: fast ? 1 : 0, d: this.io.doubleSpeed ? 1 : 0 });
    }

    // io.js: may the finished bit clock stall for the partner's reply?
    awaitingReply() {
        return this.pending !== 0 && this.connected;
    }

    // Front end: how many CPU cycles it may emulate before it should return to the event loop so
    // that incoming link messages are delivered (JS only receives them between tasks). Infinity
    // when the cable is idle (use the normal frame length); LINK_FAST_SLICE while a transfer is
    // hot, so a byte exchange costs about one network round trip instead of one or two display
    // frames. Both sides should use it; a side that does not still works, just slower.
    sliceCycles() {
        if (!this.connected) return Infinity;
        return this.hot > 0 || this.pending !== 0 || this.held !== null ? LINK_FAST_SLICE : Infinity;
    }

    // io.js: the running transfer completed (timedOut: the master gave up waiting).
    transferDone(timedOut) {
        this.pending = 0;
        if (timedOut) this.stats.timeouts++;
    }

    onReply(s, b) {
        this.hot = LINK_HOT_CYCLES;
        if (s !== this.pending) return; // late reply to a transfer that timed out / was restarted
        this.pending = 0;
        const io = this.io;
        if (!io || !this.masterBusy() || io.serialRx >= 0) return;
        io.serialRx = b;
        if (io.serialStall && io.serialCycles > 1) io.serialCycles = 1; // complete on the next M-cycle
    }

    // ---- slave side ----

    onRequest(s, b, fast, ds) {
        const io = this.io;
        this.hot = LINK_HOT_CYCLES;
        if (!io || this.masterBusy()) { this.post({ t: 'r', s, b: 0xFF, m: 1 }); return; } // both masters
        // one byte time of the master's clock, in this side's CPU cycles
        let cycles = fast ? SERIAL_FAST : SERIAL_NORMAL;
        if (ds) cycles >>= 1;
        if (io.doubleSpeed) cycles <<= 1;
        this.held = { s, b, cycles, left: this.holdCycles, at: this.now() }; // a newer request replaces an older one
        this.serve();
    }

    // Start the held exchange if the game has armed the port (SC = $80, nothing running).
    serve() {
        const h = this.held, io = this.io;
        if (!h || !io) return;
        if (this.now() - h.at > this.maxAgeMs) { this.held = null; return; }
        if ((io.sc & 0x81) !== 0x80 || io.serialCycles > 0) return;
        this.held = null;
        this.post({ t: 'r', s: h.s, b: io.sb });
        io.serialRx = h.b;
        io.serialStall = 0;
        io.serialCycles = h.cycles;
    }

    // io.js: SC was written with the internal clock off (armed as slave, or aborted).
    scChanged() {
        this.hot = LINK_HOT_CYCLES;
        if (this.pending !== 0 && !this.masterBusy()) this.pending = 0;
        this.serve();
    }

    // io.js: `cycles` CPU cycles passed (the hold window runs in emulated time).
    advance(cycles) {
        if (this.hot > 0) this.hot -= cycles;
        const h = this.held;
        if (h === null) return;
        h.left -= cycles;
        if (h.left > 0) return;
        this.held = null;
        // port not armed: the master still clocks in whatever is in SB
        if (this.now() - h.at <= this.maxAgeMs && this.io) this.post({ t: 'r', s: h.s, b: this.io.sb });
    }

    // io.js after load()/reset(): forget the in-flight exchange of the old timeline.
    resync() {
        this.held = null;
        this.pending = 0;
        const io = this.io;
        if (!io || !this.masterBusy() || io.serialRx >= 0) return;
        if (this.connected) {
            this.seq = (this.seq % 0x3FFFFFFF) + 1;
            this.pending = this.seq;
            this.post({ t: 'x', s: this.seq, b: io.sb, f: (io.sc & 0x02) && io.cgb ? 1 : 0, d: io.doubleSpeed ? 1 : 0 });
        } else if (io.serialStall && io.serialCycles > 1) {
            io.serialCycles = 1;
        }
    }
}

// ---- Same-browser transport --------------------------------------------------------------

export class BroadcastTransport {
    constructor(room, { BroadcastChannel: BC = globalThis.BroadcastChannel } = {}) {
        if (typeof BC !== 'function') throw new Error('BroadcastChannel is not available in this browser');
        this.room = String(room || 'gbc').slice(0, 40);
        this.channel = new BC('gbc-link:' + this.room);
        this.state = 'open';
        this.onmessage = null;
        this.onstatechange = null;
        this.channel.onmessage = (e) => {
            if (this.state === 'open' && this.onmessage) this.onmessage(e.data);
        };
    }

    send(msg) {
        if (this.state === 'open') this.channel.postMessage(msg);
    }

    close() {
        if (this.state === 'closed') return;
        this.state = 'closed';
        try { this.channel.close(); } catch (e) { /* ignore */ }
        if (this.onstatechange) this.onstatechange('closed');
    }
}

// ---- WebRTC transport --------------------------------------------------------------------

const MAX_MESSAGE = 1024;

export class RtcTransport {
    constructor(pc) {
        this.pc = pc;
        this.channel = null;
        this.state = 'connecting';
        this.onmessage = null;
        this.onstatechange = null;
        pc.onconnectionstatechange = () => {
            if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.close();
        };
    }

    setState(s) {
        if (this.state === s || this.state === 'closed') return;
        this.state = s;
        if (this.onstatechange) this.onstatechange(s);
    }

    bindChannel(dc) {
        this.channel = dc;
        dc.onopen = () => this.setState('open');
        dc.onclose = () => this.close();
        dc.onerror = () => {};
        dc.onmessage = (e) => {
            if (this.state !== 'open' || typeof e.data !== 'string' || e.data.length > MAX_MESSAGE) return;
            let msg;
            try { msg = JSON.parse(e.data); } catch (err) { return; }
            if (this.onmessage) this.onmessage(msg);
        };
        if (dc.readyState === 'open') this.setState('open');
    }

    send(msg) {
        if (this.state === 'open' && this.channel) this.channel.send(JSON.stringify(msg));
    }

    close() {
        if (this.state === 'closed') return;
        this.state = 'closed';
        try { if (this.channel) this.channel.close(); } catch (e) { /* ignore */ }
        try { this.pc.close(); } catch (e) { /* ignore */ }
        if (this.onstatechange) this.onstatechange('closed');
    }
}

// ICE configuration: no servers at all unless the user opted into a STUN server or supplied their own list.
export function rtcConfig(stunUrl, iceServers = []) {
    const servers = validateIceServers(iceServers);
    const url = typeof stunUrl === 'string' ? stunUrl.trim() : '';
    if (!url) return { iceServers: servers };
    if (!/^stuns?:[^\s/?#]+$/i.test(url)) throw new Error('The STUN address must look like stun:host:port');
    return { iceServers: [...servers, { urls: url }] };
}

// ---- Offer / answer codes ----
// "GBL1" + kind (O = offer, A = answer) + encoding (z = deflate-raw, p = plain) + base64url
// of the session description's SDP, taken after ICE gathering finished (so it carries all
// candidates and no further signalling is needed).

const CODE_PREFIX = 'GBL1';

function toBase64Url(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text) {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

async function pipeBytes(bytes, stream) {
    const out = new Blob([bytes]).stream().pipeThrough(stream);
    return new Uint8Array(await new Response(out).arrayBuffer());
}

export const packSignal = async (desc, { compress = true } = {}) => {
    if (!desc || (desc.type !== 'offer' && desc.type !== 'answer') || typeof desc.sdp !== 'string') {
        throw new Error('Not a session description');
    }
    const raw = new TextEncoder().encode(desc.sdp);
    let enc = 'p', body = raw;
    if (compress && typeof CompressionStream === 'function') {
        try { body = await pipeBytes(raw, new CompressionStream('deflate-raw')); enc = 'z'; } catch (e) { body = raw; enc = 'p'; }
    }
    return CODE_PREFIX + (desc.type === 'offer' ? 'O' : 'A') + enc + toBase64Url(body);
}

export const unpackSignal = async (code, expectType) => {
    const text = String(code || '').replace(/\s+/g, '');
    if (!text.startsWith(CODE_PREFIX) || text.length < CODE_PREFIX.length + 3 || text.length > 20000) {
        throw new Error('This is not a link code');
    }
    const kind = text[CODE_PREFIX.length], enc = text[CODE_PREFIX.length + 1];
    const type = kind === 'O' ? 'offer' : kind === 'A' ? 'answer' : null;
    if (!type) throw new Error('This is not a link code');
    if (expectType && type !== expectType) throw new Error(expectType === 'offer' ? 'This is an answer code, not an offer code' : 'This is an offer code, not an answer code');
    let bytes;
    try { bytes = fromBase64Url(text.slice(CODE_PREFIX.length + 2)); } catch (e) { throw new Error('The link code is damaged'); }
    if (enc === 'z') {
        if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot read compressed link codes');
        try { bytes = await pipeBytes(bytes, new DecompressionStream('deflate-raw')); } catch (e) { throw new Error('The link code is damaged'); }
    } else if (enc !== 'p') {
        throw new Error('This is not a link code');
    }
    const sdp = new TextDecoder().decode(bytes);
    if (!sdp.startsWith('v=0')) throw new Error('The link code is damaged');
    return { type, sdp };
}

function waitIceGathering(pc, timeoutMs) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
        const timer = setTimeout(finish, timeoutMs); // use the candidates gathered so far
        pc.onicecandidate = (e) => { if (!e || !e.candidate) finish(); };
        pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') finish(); };
    });
}

function rtcClass(opts) {
    const RTC = opts.RTCPeerConnection || globalThis.RTCPeerConnection;
    if (typeof RTC !== 'function') throw new Error('WebRTC is not available in this browser');
    return RTC;
}

// Host: returns { transport, offer, acceptAnswer(code) }.
export const createRtcHost = async (opts = {}) => {
    const RTC = rtcClass(opts);
    const pc = new RTC(rtcConfig(opts.stunUrl, opts.iceServers));
    const transport = new RtcTransport(pc);
    try {
        transport.bindChannel(pc.createDataChannel('gbc-link', { ordered: true }));
        await pc.setLocalDescription(await pc.createOffer());
        await waitIceGathering(pc, opts.gatherTimeoutMs ?? 8000);
        const offer = await packSignal(pc.localDescription, opts);
        const acceptAnswer = async (code) => {
            const desc = await unpackSignal(code, 'answer');
            await pc.setRemoteDescription(desc);
        };
        return { transport, offer, acceptAnswer };
    } catch (e) {
        transport.close();
        throw e;
    }
}

// Guest: returns { transport, answer } for the host's offer code.
export const createRtcGuest = async (offerCode, opts = {}) => {
    const RTC = rtcClass(opts);
    const desc = await unpackSignal(offerCode, 'offer');
    const pc = new RTC(rtcConfig(opts.stunUrl, opts.iceServers));
    const transport = new RtcTransport(pc);
    try {
        pc.ondatachannel = (e) => transport.bindChannel(e.channel);
        await pc.setRemoteDescription(desc);
        await pc.setLocalDescription(await pc.createAnswer());
        await waitIceGathering(pc, opts.gatherTimeoutMs ?? 8000);
        const answer = await packSignal(pc.localDescription, opts);
        return { transport, answer };
    } catch (e) {
        transport.close();
        throw e;
    }
}
