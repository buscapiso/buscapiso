import { showLoading } from './boot';

test('the page says it is loading until the app mounts, instead of staying blank', () => {
  const el = document.createElement('div');
  el.append('old');
  showLoading(el);
  expect(el.querySelector('[role=status]')?.textContent).toBe('Loading buscapiso…');
  expect(el.textContent).not.toContain('old');
});
