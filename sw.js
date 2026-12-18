/* MH Limpieza - la pantalla abre aunque no haya señal.
   Primero busca la versión nueva (hasta 3 s); si no hay señal, usa la guardada.
   Los pedidos al servidor (Apps Script) NO pasan por aquí: los maneja transporte.js. */
const VERSION = 'mh-limpieza-v1';
const ARCHIVOS = ['./', './index.html', './transporte.js', './manifest.json', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(ARCHIVOS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(l => Promise.all(l.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    const red = fetch(e.request).then(r => { if (r && r.ok) c.put(e.request, r.clone()); return r; });
    try { return await Promise.race([red, new Promise((_, no) => setTimeout(() => no(new Error('lento')), 3000))]); }
    catch (err) { return (await c.match(e.request, {ignoreSearch: true})) || (await c.match('./index.html')) || Response.error(); }
  })());
});
