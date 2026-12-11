import { noReply, visitsIcs } from './followup';

const now = new Date('2026-12-10T12:00:00Z');

test('no reply only for something sent three days ago or more and still just contacted', () => {
  expect(noReply('2026-12-07T12:00:00Z', 'contacted', now)).toBe(true);
  expect(noReply('2026-12-08T12:00:00Z', 'contacted', now)).toBe(false);
  expect(noReply('2026-12-01T12:00:00Z', 'visit_scheduled', now)).toBe(false);
  expect(noReply(null, 'contacted', now)).toBe(false);
  expect(noReply('garbage', 'contacted', now)).toBe(false);
});

test('writes a calendar file with one event per visit', () => {
  const ics = visitsIcs([{ id: 'a1', title: 'Room, Sants; 2nd', start: new Date('2026-12-12T16:30:00Z'),
    url: 'https://x/1', place: 'Sants' }], (t) => `Visit: ${t}`, now);
  expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0')).toBe(true);
  expect(ics).toContain('DTSTART:20261212T163000Z');
  expect(ics).toContain('DTEND:20261212T170000Z');
  expect(ics).toContain('SUMMARY:Visit: Room\\, Sants\; 2nd');
  expect(ics).toContain('LOCATION:Sants');
  expect(ics.trimEnd().endsWith('END:VCALENDAR')).toBe(true);
  expect(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
});

test('folds long lines', () => {
  const ics = visitsIcs([{ id: 'a', title: 'x'.repeat(200), start: now, url: '', place: '' }], (t) => t, now);
  expect(ics).toMatch(/\r\n x+/);
  expect(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
});
