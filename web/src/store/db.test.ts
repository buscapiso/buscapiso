import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { Db, DB_VERSION } from './db';

const raw = (f: IDBFactory, version: number, name = 't') => new Promise<IDBDatabase>((ok, ko) => {
  const r = f.open(name, version);
  r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
});

describe('db', () => {
  it('reports a blocked upgrade instead of hanging silently', async () => {
    const f = new IDBFactory();
    const old = await new Promise<IDBDatabase>((ok) => { const r = f.open('t', 1); r.onsuccess = () => ok(r.result); });
    let blocked = false;
    const opening = Db.open('t', f, () => { blocked = true; old.close(); });
    await opening;
    expect(blocked).toBe(true);
  });
  it('closes its connection when another tab upgrades the schema', async () => {
    const f = new IDBFactory();
    await Db.open('t', f);
    const next = await Promise.race([raw(f, DB_VERSION + 1), new Promise<null>((ok) => setTimeout(() => ok(null), 300))]);
    expect(next).not.toBeNull();
  });
  it('update reads and writes in one transaction, so concurrent updates both land', async () => {
    const db = await Db.open('t', new IDBFactory());
    const add = (x: string) => db.update<{ id: string; h: string[] }>('userState', 'a', (o) => ({ id: 'a', h: [...(o?.h ?? []), x] }));
    await Promise.all([add('1'), add('2'), add('3')]);
    expect((await db.get<{ h: string[] }>('userState', 'a'))!.h.sort()).toEqual(['1', '2', '3']);
  });
  it('getMany and putEntries use one transaction each, not one per key', async () => {
    const db = await Db.open('t', new IDBFactory());
    const inner = (db as unknown as { db: IDBDatabase }).db;
    let n = 0;
    const open = inner.transaction.bind(inner);
    inner.transaction = ((...a: Parameters<IDBDatabase['transaction']>) => { n++; return open(...a); }) as IDBDatabase['transaction'];
    await db.putEntries('travelCache', [['a', 1], ['b', 2], ['c', 3]]);
    expect(n).toBe(1);
    expect(await db.getMany('travelCache', ['a', 'zz', 'c'])).toEqual([1, undefined, 3]);
    expect(n).toBe(2);
  });
});
