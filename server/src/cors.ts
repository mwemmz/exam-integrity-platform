// Browsers from these origins may call the API and open the live socket. Logins use a bearer header (no cookies),
// so this is defence in depth, not the main control. Extra origins: CORS_ORIGINS=https://a.example,https://b.example
const extra = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
const client = (process.env.CLIENT_URL || '').replace(/\/$/, '');

export function originAllowed(origin?: string): boolean {
    if (!origin) return true; // same-origin, curl, server-to-server (LTI) carry no Origin
    if (!client && !extra.length) return true; // not configured: stay open rather than break
    if (origin === client || extra.includes(origin)) return true;
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
    return /^https:\/\/exam-integrity-[a-z0-9-]+\.onrender\.com$/.test(origin);
}

export const corsOptions = {
    origin: (origin: string | undefined, cb: (e: Error | null, ok?: boolean) => void) => cb(null, originAllowed(origin))
};
