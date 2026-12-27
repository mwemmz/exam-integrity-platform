// Seeded shuffle: the same attempt always sees the same order (a refresh does not reshuffle), and different attempts
// see different orders. Only the display order changes; saved answers keep the original option numbers, so grading
// is unaffected.
function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function shuffled<T>(items: T[], seed: number): T[] {
    const r = rng(seed);
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(r() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

/** Display order of option indexes for one question in one attempt. */
export function optionOrder(count: number, attemptId: number, questionId: number): number[] {
    return shuffled(Array.from({ length: count }, (_, i) => i), attemptId * 100003 + questionId);
}
