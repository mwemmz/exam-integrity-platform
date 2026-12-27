import test from 'node:test';
import assert from 'node:assert/strict';
import { shuffled, optionOrder } from '../src/lib/shuffle.ts';

const items = Array.from({ length: 20 }, (_, i) => i);

test('the same attempt always sees the same order', () => {
  assert.deepEqual(shuffled(items, 42), shuffled(items, 42));
  assert.deepEqual(optionOrder(5, 42, 7), optionOrder(5, 42, 7));
});

test('different attempts see different orders', () => {
  const orders = new Set([1, 2, 3, 4, 5, 6].map(a => shuffled(items, a).join(',')));
  assert.ok(orders.size >= 5);
});

test('nothing is lost or repeated', () => {
  for (let a = 1; a < 30; a++) {
    assert.deepEqual([...shuffled(items, a)].sort((x, y) => x - y), items);
    assert.deepEqual([...optionOrder(4, a, 3)].sort(), [0, 1, 2, 3]);
  }
});

test('the input is not changed', () => {
  const copy = [...items];
  shuffled(items, 9);
  assert.deepEqual(items, copy);
});
