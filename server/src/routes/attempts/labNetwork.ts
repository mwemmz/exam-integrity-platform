// Exam-room mode helpers. An exam can be limited to the room's network (public IPv4 addresses or CIDR ranges,
// comma separated, e.g. "41.63.10.20, 196.1.2.0/24") and to students who know the invigilator's access code.
function toInt(ip: string): number | null {
    const p = ip.split('.');
    if (p.length !== 4) return null;
    let n = 0;
    for (const x of p) {
        const v = Number(x);
        if (!Number.isInteger(v) || v < 0 || v > 255) return null;
        n = n * 256 + v;
    }
    return n;
}

export function cleanNetworks(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const parts = raw.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
    const ok = parts.filter(p => /^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(p) && inNetwork(p.split('/')[0], [p]) !== undefined);
    return ok.length ? ok.join(', ') : null;
}

export function inNetwork(ipRaw: string, list: string[]): boolean {
    const ip = toInt(ipRaw.replace(/^::ffff:/, ''));
    if (ip === null) return false;
    for (const entry of list) {
        const [base, bitsRaw] = entry.split('/');
        const b = toInt(base);
        if (b === null) continue;
        const bits = bitsRaw === undefined ? 32 : Number(bitsRaw);
        if (!Number.isInteger(bits) || bits < 0 || bits > 32) continue;
        const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
        if (((ip & mask) >>> 0) === ((b & mask) >>> 0)) return true;
    }
    return false;
}

export function newAccessCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
}
