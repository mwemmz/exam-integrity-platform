import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlagQueue } from '../src/lib/flagQueue.ts';

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } }; };

test('flags raised offline are kept and survive a page reload', () => {
  const s = mem();
  createFlagQueue(s, '7').enqueue({ eventType: 'phone_detected' });
  createFlagQueue(s, '7').enqueue({ eventType: 'face_missing' });
  assert.equal(createFlagQueue(s, '7').size(), 2);
});
test('flags are sent oldest first with the delay since they happened', async () => {
  const s = mem(); const q = createFlagQueue(s, '7');
  q.enqueue({ eventType: 'a', occurredAt: '2026-11-14T10:00:00.000Z' });
  q.enqueue({ eventType: 'b', occurredAt: '2026-11-14T10:00:30.000Z' });
  const order: string[] = []; const delays: number[] = [];
  const r = await q.drain(async (f, d) => { order.push(f.eventType); delays.push(d); return 'sent'; }, Date.parse('2026-11-14T10:01:00.000Z'));
  assert.deepEqual(order, ['a', 'b']); assert.deepEqual(delays, [60, 30]);
  assert.deepEqual(r, { sent: 2, left: 0 }); assert.equal(q.size(), 0);
});
test('a failed send stops the drain and nothing is lost or reordered', async () => {
  const s = mem(); const q = createFlagQueue(s, '7');
  ['a', 'b', 'c'].forEach(t => q.enqueue({ eventType: t }));
  let n = 0;
  const r = await q.drain(async () => (++n === 2 ? 'retry' : 'sent'));
  assert.deepEqual(r, { sent: 1, left: 2 });
  const seen: string[] = []; await q.drain(async f => { seen.push(f.eventType); return 'sent'; });
  assert.deepEqual(seen, ['b', 'c']);
});
test('a flag the server will never accept is dropped, not retried forever', async () => {
  const s = mem(); const q = createFlagQueue(s, '7');
  q.enqueue({ eventType: 'a' }); q.enqueue({ eventType: 'b' });
  const r = await q.drain(async f => (f.eventType === 'a' ? 'drop' : 'sent'));
  assert.deepEqual(r, { sent: 1, left: 0 });
});
test('queues for different attempts do not mix, and huge pictures are not stored', () => {
  const s = mem();
  createFlagQueue(s, '1').enqueue({ eventType: 'a', evidenceBase64: 'x'.repeat(300000) });
  assert.equal(createFlagQueue(s, '2').size(), 0);
  assert.equal(JSON.parse(s.getItem('exam-offline:flags:1')!)[0].evidenceBase64, undefined);
});
