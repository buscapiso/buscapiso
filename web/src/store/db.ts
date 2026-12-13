// IndexedDB sin dependencias: un almacen por tipo de dato. Lo del portal
// (listings), lo de la usuaria (userState) y lo calculado (derived) van
// separados para que importar, puntuar y editar no se pisen.
export const DB_NAME = 'buscapiso';
// 2: ciudades descubiertas.
export const DB_VERSION = 2;
export const STORES = ['listings', 'userState', 'derived', 'profiles', 'settings', 'travelCache',
  'geoCache', 'aiCache', 'cities'] as const;
export type StoreName = (typeof STORES)[number];
const KEYS: Record<StoreName, string | null> = {
  listings: 'id', userState: 'id', derived: 'id', profiles: 'name',
  settings: null, travelCache: null, geoCache: null, aiCache: null, cities: 'city',
};

const req = <T>(r: IDBRequest<T>) => new Promise<T>((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
const done = (t: IDBTransaction) => new Promise<void>((ok, ko) => {
  t.oncomplete = () => ok(); t.onerror = () => ko(t.error); t.onabort = () => ko(t.error);
});

export class Db {
  private constructor(private db: IDBDatabase) {}

  /** onBlocked: otra pestaña con una version vieja abierta frena la actualizacion. */
  static async open(name = DB_NAME, factory: IDBFactory = indexedDB, onBlocked?: () => void): Promise<Db> {
    const r = factory.open(name, DB_VERSION);
    r.onblocked = () => onBlocked?.();
    r.onupgradeneeded = () => {
      for (const s of STORES) {
        if (!r.result.objectStoreNames.contains(s)) {
          const os = r.result.createObjectStore(s, KEYS[s] ? { keyPath: KEYS[s]! } : undefined);
          if (s === 'listings') os.createIndex('city', 'city');
        }
      }
    };
    const db = await req(r);
    // Una pestaña nueva con otro esquema no debe quedar esperando a esta.
    db.onversionchange = () => db.close();
    return new Db(db);
  }

  async get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
    return req(this.db.transaction(store).objectStore(store).get(key));
  }
  /** Varias lecturas en una sola transaccion (una por clave cuesta mucho mas). */
  async getMany<T>(store: StoreName, keys: IDBValidKey[]): Promise<(T | undefined)[]> {
    if (!keys.length) return [];
    const os = this.db.transaction(store).objectStore(store);
    return Promise.all(keys.map((k) => req(os.get(k) as IDBRequest<T | undefined>)));
  }
  /** Varias escrituras [clave, valor] en una transaccion, para los almacenes con claves externas. */
  async putEntries(store: StoreName, entries: [IDBValidKey, unknown][]): Promise<void> {
    if (!entries.length) return;
    const t = this.db.transaction(store, 'readwrite');
    const os = t.objectStore(store);
    for (const [k, v] of entries) os.put(v, KEYS[store] ? undefined : k);
    await done(t);
  }
  async all<T>(store: StoreName): Promise<T[]> {
    return req(this.db.transaction(store).objectStore(store).getAll());
  }
  /** [clave, valor] de un almacen con claves externas (settings). */
  async allEntries(store: StoreName): Promise<[IDBValidKey, unknown][]> {
    const os = this.db.transaction(store).objectStore(store);
    const [keys, values] = await Promise.all([req(os.getAllKeys()), req(os.getAll())]);
    return keys.map((k, i) => [k, values[i]]);
  }
  async byCity<T>(city: string): Promise<T[]> {
    return req(this.db.transaction('listings').objectStore('listings').index('city').getAll(city));
  }
  async put(store: StoreName, value: unknown, key?: IDBValidKey): Promise<void> {
    const t = this.db.transaction(store, 'readwrite');
    t.objectStore(store).put(value, KEYS[store] ? undefined : key);
    await done(t);
  }
  /** Varias escrituras en una transaccion. */
  async putMany(store: StoreName, values: unknown[]): Promise<void> {
    if (!values.length) return;
    const t = this.db.transaction(store, 'readwrite');
    const os = t.objectStore(store);
    for (const v of values) os.put(v);
    await done(t);
  }
  /** Lee y escribe en una sola transaccion, para que dos cambios a la vez no se pisen. */
  async update<T>(store: StoreName, key: IDBValidKey, change: (old: T | undefined) => T): Promise<T> {
    const t = this.db.transaction(store, 'readwrite');
    const os = t.objectStore(store);
    const value = change(await req(os.get(key)));
    os.put(value, KEYS[store] ? undefined : key);
    await done(t);
    return value;
  }
  async delete(store: StoreName, key: IDBValidKey): Promise<void> {
    const t = this.db.transaction(store, 'readwrite');
    t.objectStore(store).delete(key);
    await done(t);
  }
  /** Borra varias claves en una sola transaccion (al eliminar o renombrar un perfil). */
  async deleteMany(store: StoreName, keys: IDBValidKey[]): Promise<void> {
    if (!keys.length) return;
    const t = this.db.transaction(store, 'readwrite');
    const os = t.objectStore(store);
    for (const k of keys) os.delete(k);
    await done(t);
  }
  async clearAll(): Promise<void> {
    const t = this.db.transaction([...STORES], 'readwrite');
    for (const s of STORES) t.objectStore(s).clear();
    await done(t);
  }
  async count(store: StoreName): Promise<number> {
    return req(this.db.transaction(store).objectStore(store).count());
  }
  close() { this.db.close(); }
}

/** Ajustes clave-valor, con valor por defecto. */
export async function setting<T>(db: Db, key: string, fallback: T): Promise<T> {
  const v = await db.get<T>('settings', key);
  return v === undefined ? fallback : v;
}
