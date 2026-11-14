// Integrity flags that could not reach the server (power cut, weak data) are kept on the
// student's device and sent in order when the connection returns, so an outage never
// leaves a gap in the integrity record. Each flag keeps the time it actually happened.

export interface QueuedFlag {
    eventType: string;
    metadata?: Record<string, unknown>;
    evidenceBase64?: string;
    audioBase64?: string;
    occurredAt: string;
}

export type SendResult = 'sent' | 'drop' | 'retry';

interface Store {
    getItem(k: string): string | null;
    setItem(k: string, v: string): void;
    removeItem(k: string): void;
}

const MAX_FLAGS = 300;
const MAX_FILE_CHARS = 250_000;

export function createFlagQueue(store: Store, attemptId: string) {
    const key = `exam-offline:flags:${attemptId}`;

    function read(): QueuedFlag[] {
        try {
            const raw = store.getItem(key);
            return raw ? (JSON.parse(raw) as QueuedFlag[]) : [];
        } catch {
            return [];
        }
    }

    function write(items: QueuedFlag[]): void {
        try {
            if (items.length === 0) store.removeItem(key);
            else store.setItem(key, JSON.stringify(items));
        } catch {
            // Storage full: keep the flags but drop the pictures and audio, which are the large part.
            try {
                store.setItem(key, JSON.stringify(items.map(i => ({ ...i, evidenceBase64: undefined, audioBase64: undefined }))));
            } catch { /* nothing more we can do */ }
        }
    }

    return {
        size: () => read().length,
        enqueue(flag: Omit<QueuedFlag, 'occurredAt'> & { occurredAt?: string }): void {
            const items = read();
            const item: QueuedFlag = {
                ...flag,
                occurredAt: flag.occurredAt ?? new Date().toISOString(),
                evidenceBase64: flag.evidenceBase64 && flag.evidenceBase64.length <= MAX_FILE_CHARS ? flag.evidenceBase64 : undefined,
                audioBase64: flag.audioBase64 && flag.audioBase64.length <= MAX_FILE_CHARS ? flag.audioBase64 : undefined
            };
            items.push(item);
            while (items.length > MAX_FLAGS) items.shift();
            write(items);
        },
        // Sends flags oldest first. Stops at the first one that must be retried so order is kept.
        async drain(send: (f: QueuedFlag, delaySeconds: number) => Promise<SendResult>, now = Date.now()): Promise<{ sent: number; left: number }> {
            const items = read();
            let sent = 0;
            while (items.length > 0) {
                const f = items[0];
                const delay = Math.max(0, Math.round((now - new Date(f.occurredAt).getTime()) / 1000));
                const r = await send(f, delay);
                if (r === 'retry') break;
                items.shift();
                if (r === 'sent') sent++;
                write(items);
            }
            write(items);
            return { sent, left: items.length };
        },
        clear: () => { try { store.removeItem(key); } catch { /* ignore */ } }
    };
}
