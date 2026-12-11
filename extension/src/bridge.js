// Content script: solo se inyecta en la web de buscapiso. Pasa mensajes entre
// la pagina (window.postMessage) y el fondo de la extension (un puerto). Se usa
// en lugar de externally_connectable porque Firefox no lo admite.
(() => {
  const ext = globalThis.browser ?? globalThis.chrome;
  let port = null;
  // Peticiones 'fetch' sin respuesta final. Si el puerto se cae (el fondo de
  // Chrome muere, la extension se actualiza) se les contesta ya, en vez de
  // dejar a la web esperando su plazo entero.
  const pending = new Set();
  const reply = (m) => window.postMessage({ buscapiso: 'response', ...m }, window.location.origin);
  const failAll = () => { for (const id of pending) reply({ type: 'result', id, ok: false, reason: 'network' }); pending.clear(); };
  const connect = () => {
    const p = ext.runtime.connect({ name: 'buscapiso-bridge' });
    port = p;
    p.onMessage.addListener((m) => { if (m.type === 'result') pending.delete(m.id); reply(m); });
    p.onDisconnect.addListener(() => { if (port === p) port = null; failAll(); });
  };
  window.addEventListener('message', (e) => {
    // Solo la propia pagina, nunca un iframe ni otra ventana.
    if (e.source !== window || e.origin !== window.location.origin) return;
    const d = e.data;
    if (!d || d.buscapiso !== 'request' || typeof d.type !== 'string') return;
    const { buscapiso: _tag, ...msg } = d;
    if (msg.type === 'fetch' && typeof msg.id === 'string') pending.add(msg.id);
    try {
      if (!port) connect();
      port.postMessage(msg);
    } catch {
      port = null;
      failAll();
    }
  });
})();
