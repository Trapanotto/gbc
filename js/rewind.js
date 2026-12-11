// In-memory ring buffer of emulator snapshots for the rewind feature.
//
// A snapshot is whatever the per-component save() functions return, e.g.
// { cpu, mmu, ppu, apu, io }. Nothing is JSON-stringified: the objects are kept as they
// are. Big string fields (the base64 RAM images in the MMU state) that are identical to
// the same field of the previous snapshot are replaced by a reference to that string, so
// unchanged VRAM / cartridge RAM / OAM are stored once.
//
// The buffer is bounded by a snapshot count and by an estimated byte budget; the oldest
// snapshots are dropped first.

const SHARE_MIN_LENGTH = 256;   // only strings at least this long are worth deduplicating
const OVERHEAD_BYTES = 4096;    // rough cost of the small numeric fields of one snapshot

export class RewindBuffer {
    constructor({ maxSnapshots = 600, maxBytes = 64 * 1024 * 1024 } = {}) {
        this.maxSnapshots = maxSnapshots;
        this.maxBytes = maxBytes;
        this.items = [];   // { snap, bytes }
        this.bytes = 0;
    }

    get length() { return this.items.length; }

    clear() {
        this.items = [];
        this.bytes = 0;
    }

    push(snap) {
        const prev = this.items.length ? this.items[this.items.length - 1].snap : null;
        let bytes = OVERHEAD_BYTES;
        for (const part of Object.keys(snap)) {
            const obj = snap[part];
            if (!obj || typeof obj !== 'object') continue;
            const before = prev && prev[part];
            for (const key of Object.keys(obj)) {
                const v = obj[key];
                if (typeof v === 'string') {
                    if (v.length < SHARE_MIN_LENGTH) continue;
                    if (before && before[key] === v) obj[key] = before[key]; // share the old string
                    else bytes += v.length;
                } else if (ArrayBuffer.isView(v)) {
                    bytes += v.byteLength;
                }
            }
        }
        this.items.push({ snap, bytes });
        this.bytes += bytes;
        while (this.items.length > 1 && (this.items.length > this.maxSnapshots || this.bytes > this.maxBytes)) {
            this.bytes -= this.items.shift().bytes;
        }
    }

    // The newest snapshot without removing it (null when empty).
    peek() {
        return this.items.length ? this.items[this.items.length - 1].snap : null;
    }

    // Removes and returns the newest snapshot (null when empty).
    pop() {
        const it = this.items.pop();
        if (!it) return null;
        this.bytes -= it.bytes;
        return it.snap;
    }
}
