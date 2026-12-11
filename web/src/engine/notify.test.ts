import { expect, it } from 'vitest';
import { randomTopic } from './notify';

it('the default topic is long and comes from crypto, not Math.random', () => {
  const t = randomTopic();
  expect(t).toMatch(/^buscapiso-[a-z0-9]{20,}$/);
  expect(randomTopic()).not.toBe(t);
  // bytes >= 252 are discarded (no modulo bias): a source of only those never finishes the first pass
  let calls = 0;
  const fill = (a: Uint8Array) => { calls++; a.fill(calls === 1 ? 255 : 0); return a; };
  expect(randomTopic(fill)).toBe('buscapiso-' + 'a'.repeat(24));
  expect(calls).toBe(2);
});
