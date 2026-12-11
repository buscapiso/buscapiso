import '@testing-library/jest-dom/vitest';

// Los lectores de portales parsean los mismos HTML de 600 kB una y otra vez:
// jsdom tarda segundos en cada uno. Se parsea una vez y se devuelve una copia
// (los lectores pueden tocar el documento). Produccion usa el parser nativo.
if (typeof DOMParser !== 'undefined') {
  const parse = DOMParser.prototype.parseFromString;
  const parsed = new Map<string, Document>();
  DOMParser.prototype.parseFromString = function (this: DOMParser, text: string, type: DOMParserSupportedType) {
    if (text.length < 50_000) return parse.call(this, text, type);
    const key = `${type}|${text}`;
    let doc = parsed.get(key);
    if (!doc) { doc = parse.call(this, text, type); parsed.set(key, doc); }
    return doc.cloneNode(true) as Document;
  };
}
