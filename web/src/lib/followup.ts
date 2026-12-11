// Seguimiento de lo enviado y visitas para el calendario. Sin red ni servidor.
import type { Status } from './api';

export const FOLLOW_UP_DAYS = 3;

/** Enviado hace tres dias o mas y el anuncio sigue en "contactado": nadie ha contestado. */
export function noReply(sentAt: string | null, status: Status, now: Date, days = FOLLOW_UP_DAYS): boolean {
  if (!sentAt || status !== 'contacted') return false;
  const sent = Date.parse(sentAt);
  return !Number.isNaN(sent) && now.getTime() - sent >= days * 86_400_000;
}

export interface VisitEvent { id: string; title: string; start: Date; url: string; place: string; minutes?: number }

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Lineas de 75 octetos como mucho, continuadas con un espacio (RFC 5545). */
function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = ''; }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/** Un fichero .ics con una cita por visita. */
export function visitsIcs(events: VisitEvent[], summary: (title: string) => string, now: Date): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//buscapiso//visits//EN', 'CALSCALE:GREGORIAN'];
  for (const e of events) {
    const end = new Date(e.start.getTime() + (e.minutes ?? 30) * 60_000);
    lines.push('BEGIN:VEVENT', `UID:${e.id}-${stamp(e.start)}@buscapiso`, `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(e.start)}`, `DTEND:${stamp(end)}`, `SUMMARY:${esc(summary(e.title))}`);
    if (e.place) lines.push(`LOCATION:${esc(e.place)}`);
    if (e.url) lines.push(`URL:${esc(e.url)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
