export class Utils {
    static hex(value, len = 2) {
        return value.toString(16).toUpperCase().padStart(len, '0');
    }

    static testBit(byte, bit) {
        return (byte & (1 << bit)) !== 0;
    }

    static setBit(byte, bit) {
        return byte | (1 << bit);
    }

    static clearBit(byte, bit) {
        return byte & ~(1 << bit);
    }

    static bytesToBase64(u8) {
        let binary = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < u8.length; i += CHUNK) {
            binary += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
        }
        return btoa(binary);
    }

    static base64ToBytes(str) {
        const binary = atob(str);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            out[i] = binary.charCodeAt(i);
        }
        return out;
    }
}
