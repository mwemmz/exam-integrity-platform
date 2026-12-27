// Plain-language names for integrity flags. A "phone_detected" event is raised for any watched object,
// so the label follows the object that was actually seen (the mock sitting labelled a laptop as a phone).
const DEVICE_LABELS: Record<string, string> = {
    'cell phone': 'Phone in view',
    remote: 'Phone or remote in view',
    laptop: 'Laptop or computer in view',
    book: 'Book or notes in view',
    tv: 'Screen in view'
};

export function deviceLabel(kind: unknown): string {
    return typeof kind === 'string' && DEVICE_LABELS[kind] ? DEVICE_LABELS[kind] : 'Phone or other device in view';
}

/** Label for one stored or just-raised event. */
export function eventLabel(eventType: string, metadata?: Record<string, unknown> | null, fallback?: string): string {
    if (eventType === 'phone_detected') return deviceLabel(metadata?.kind);
    if (eventType === 'window_away') {
        return metadata?.reason === 'small' ? 'Exam window made small' : 'Switched to another window';
    }
    return fallback || eventType.replace(/_/g, ' ');
}
