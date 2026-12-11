import { triageKey } from './keyboard';

const press = (key: string, over: Partial<Parameters<typeof triageKey>[0]> = {}) =>
  triageKey({ key, ctrlKey: false, metaKey: false, altKey: false, target: document.body, defaultPrevented: false, ...over });

test('maps the triage keys', () => {
  expect(['j', 'k', 'l', 'h', 'o', 'c', '?'].map((k) => press(k))).toEqual(['next', 'prev', 'like', 'hide', 'open', 'contact', 'help']);
  expect(press('x')).toBeNull();
  expect(press('L')).toBeNull();
});

test('ignores keys while typing and with modifiers', () => {
  for (const tag of ['input', 'textarea', 'select']) expect(press('l', { target: document.createElement(tag) })).toBeNull();
  const div = document.createElement('div');
  div.contentEditable = 'true';
  Object.defineProperty(div, 'isContentEditable', { value: true });
  expect(press('l', { target: div })).toBeNull();
  expect(press('l', { ctrlKey: true })).toBeNull();
  expect(press('c', { metaKey: true })).toBeNull();
  expect(press('h', { altKey: true })).toBeNull();
  expect(press('j', { defaultPrevented: true })).toBeNull();
});
