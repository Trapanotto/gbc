// AudioWorklet processor for the Game Boy APU ('gb-audio').
// Runs in AudioWorkletGlobalScope: no imports, no DOM, self-contained.
//
// Messages APU -> worklet (port.onmessage):
//   { type: 'samples', data: Float32Array }  interleaved L,R frames (buffer transferred)
//   { type: 'flush' }                        drop everything buffered
// Messages worklet -> APU (port.postMessage), every ~20 ms:
//   { type: 'fill', frames, underruns, overflows }

// Plain stereo ring buffer with underrun handling; independent of the Web Audio API.
class GBAudioRing {
    constructor(capacityFrames, primeFrames) {
        this.capacity = capacityFrames;
        this.primeFrames = primeFrames;
        this.left = new Float32Array(capacityFrames);
        this.right = new Float32Array(capacityFrames);
        this.head = 0;      // write index (frames)
        this.tail = 0;      // read index (frames)
        this.count = 0;     // buffered frames
        this.playing = false; // false until primed (initially and after an underrun)
        this.gain = 0;      // fade gain 0..1
        this.lastL = 0;
        this.lastR = 0;
        this.underruns = 0;
        this.overflows = 0;
        this.fadeFrames = 64;
    }

    flush() {
        this.head = 0;
        this.tail = 0;
        this.count = 0;
        this.playing = false;
        // gain/last* are kept so the output fades out rather than clicking
    }

    // data: interleaved L,R floats. If it does not fit, the oldest frames are dropped.
    push(data) {
        let frames = data.length >> 1;
        let src = 0;
        const cap = this.capacity;
        if (frames > cap) { // absurdly large chunk: keep only the newest part
            src = (frames - cap) * 2;
            this.overflows += frames - cap;
            frames = cap;
        }
        const over = this.count + frames - cap;
        if (over > 0) {
            this.tail = (this.tail + over) % cap;
            this.count -= over;
            this.overflows += over;
        }
        let head = this.head;
        for (let i = 0; i < frames; i++) {
            this.left[head] = data[src++];
            this.right[head] = data[src++];
            if (++head === cap) head = 0;
        }
        this.head = head;
        this.count += frames;
    }

    // Fill outL/outR (outR may be null for mono outputs) with n frames.
    render(outL, outR, n) {
        const cap = this.capacity;
        const step = 1 / this.fadeFrames;
        let gain = this.gain;
        let lastL = this.lastL, lastR = this.lastR;
        let tail = this.tail, count = this.count;
        let playing = this.playing;

        if (!playing && count >= this.primeFrames) playing = true;

        for (let i = 0; i < n; i++) {
            if (playing && count > 0) {
                lastL = this.left[tail];
                lastR = this.right[tail];
                if (++tail === cap) tail = 0;
                count--;
                if (gain < 1) { gain += step; if (gain > 1) gain = 1; }
            } else {
                if (playing) { // ran dry: stop until re-primed
                    playing = false;
                    this.underruns++;
                }
                // Hold the last sample and fade it to silence
                if (gain > 0) { gain -= step; if (gain < 0) gain = 0; }
            }
            outL[i] = lastL * gain;
            if (outR) outR[i] = lastR * gain;
        }

        this.tail = tail;
        this.count = count;
        this.playing = playing;
        this.gain = gain;
        this.lastL = lastL;
        this.lastR = lastR;
    }
}

class GBAudioProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        const sr = (typeof sampleRate !== 'undefined') ? sampleRate : 44100;
        this.ring = new GBAudioRing(8192, 1024);
        this.reportEvery = Math.max(128, Math.round(sr * 0.02));
        this.sinceReport = 0;
        this.port.onmessage = (e) => this.onMessage(e.data);
    }

    onMessage(msg) {
        if (!msg) return;
        if (msg.type === 'samples') {
            if (msg.data && msg.data.length >= 2) this.ring.push(msg.data);
        } else if (msg.type === 'flush') {
            this.ring.flush();
        }
    }

    process(inputs, outputs) {
        const out = outputs[0];
        if (out && out.length > 0) {
            const l = out[0];
            const r = out.length > 1 ? out[1] : null;
            this.ring.render(l, r, l.length);
            // Mirror to any extra channels
            for (let c = 2; c < out.length; c++) out[c].set(l);

            this.sinceReport += l.length;
            if (this.sinceReport >= this.reportEvery) {
                this.sinceReport = 0;
                this.port.postMessage({
                    type: 'fill',
                    frames: this.ring.count,
                    underruns: this.ring.underruns,
                    overflows: this.ring.overflows
                });
            }
        }
        return true;
    }
}

if (typeof registerProcessor === 'function') {
    registerProcessor('gb-audio', GBAudioProcessor);
}
