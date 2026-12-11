import { reuseUnchanged } from './reconcile';

const l = (id: string, score: number, status = 'new') => ({ id, score, status, travel: { Fira: 12 } });

test('first load takes the new list as is', () => {
  const next = [l('a', 1)];
  expect(reuseUnchanged(null, next)).toBe(next);
});

test('an identical reload keeps the very same array and objects', () => {
  const prev = [l('a', 1), l('b', 2)];
  expect(reuseUnchanged(prev, [l('a', 1), l('b', 2)])).toBe(prev);
});

test('only the listings that changed get a new object', () => {
  const prev = [l('a', 1), l('b', 2), l('c', 3)];
  const out = reuseUnchanged(prev, [l('a', 1), l('b', 9), l('c', 3)]);
  expect(out).not.toBe(prev);
  expect(out[0]).toBe(prev[0]);
  expect(out[1]).not.toBe(prev[1]);
  expect(out[1].score).toBe(9);
  expect(out[2]).toBe(prev[2]);
});

test('added, removed and reordered listings show up', () => {
  const prev = [l('a', 1), l('b', 2)];
  expect(reuseUnchanged(prev, [l('a', 1)])).toHaveLength(1);
  expect(reuseUnchanged(prev, [l('b', 2), l('a', 1)]).map((x) => x.id)).toEqual(['b', 'a']);
  expect(reuseUnchanged(prev, [l('a', 1), l('b', 2), l('c', 3)])).toHaveLength(3);
});
