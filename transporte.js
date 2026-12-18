/* MH Limpieza - transporte v1.2
   Regla: toda marca de la trabajadora (tareas e ingreso/salida) se GUARDA PRIMERO en el celular y luego se envía, en orden.
   La pantalla se arma siempre con: lo último que confirmó el servidor + las marcas que aún esperan. Así nunca se contradicen.
   Avisos, fotos y audios NO se guardan sin señal: si no hay señal se avisa claramente. */
const API_URL = 'https://script.google.com/macros/s/AKfycbzMY7XbofEi_X6UbwvUAbGeq1VgKZdduycfLDSicnvp3Um7vyMu7DVEVdCXzam4rT6L8w/exec'; // cambia esto si vuelves a implementar con "Nueva implementación"
const MHT = (() => {
  const DB = 'mh_limpieza_db', ALM = 'cola', GUARDAR = new Set(['tarea', 'asistencia']), CACHEAR = new Set(['miDia', 'mapa', 'yo']);
  const ls = {get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }, del: k => { try { localStorage.removeItem(k); } catch (e) {} }};
  let cola = [], rechazos = ls.get('mh_rechazos') || [], volcando = null, sinSenal = false, ultimoFallo = 0, desfase = +(localStorage.getItem('mh_desfase') || 0), db = null, rol = '';
  const avisarCambio = () => { try { T.onCambio && T.onCambio(T.estado()); } catch (e) {} };
  const nuevoId = () => Date.now() + '-' + Math.random().toString(36).slice(2);

  /* ---- marcas guardadas en el celular (IndexedDB) ---- */
  const abrir = () => db ? Promise.resolve(db) : new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ALM, {keyPath: 'n', autoIncrement: true});
    r.onsuccess = () => ok(db = r.result); r.onerror = () => no(r.error);
  });
  const tx = (modo, fn) => abrir().then(d => new Promise((ok, no) => { const t = d.transaction(ALM, modo), s = t.objectStore(ALM), r = fn(s); t.oncomplete = () => ok(r && r.result); t.onerror = () => no(t.error); }));
  const limpia = it => ({accion: it.accion, token: it.token, datos: it.datos, id: it.id, meta: it.meta});
  const guardarItem = it => tx('readwrite', s => s.add(limpia(it))).then(n => { it.n = n; });
  const borrarItem = n => tx('readwrite', s => s.delete(n));
  const equipar = it => { it.fin = new Promise(r => it.resolver = r); return it; };
  const cargar = () => tx('readonly', s => s.getAll()).then(l => {
    const nuevos = (l || []).sort((a, b) => a.n - b.n).map(it => { equipar(it); it.p = Promise.resolve(); it.interactivo = false; return it; });
    cola = nuevos.concat(cola.filter(x => !nuevos.some(y => y.id === x.id))); avisarCambio();
  }).catch(() => {});

  /* ---- hora: la del toque, corregida con la del servidor ---- */
  const ahoraSrv = () => Date.now() + desfase;
  const fechaLima = ms => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Lima'}).format(ms);

  async function post(carga, ms) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), ms || 20000);
    try {
      const r = await fetch(API_URL, {method: 'POST', body: JSON.stringify(carga), signal: c.signal});   // sin cabeceras propias: no hay pre-vuelo CORS
      if (!r.ok) throw new Error('http ' + r.status);
      let j; try { j = JSON.parse(await r.text()); } catch (e) { throw new Error('respuesta no válida'); }
      if (j && j._t) { desfase = j._t - Date.now(); try { localStorage.setItem('mh_desfase', String(desfase)); } catch (e) {} }
      sinSenal = false; return j;
    } catch (e) { sinSenal = true; ultimoFallo = Date.now(); throw e; } finally { clearTimeout(t); avisarCambio(); }
  }

  /* ---- cola: se guarda primero, se envía después ---- */
  function encolar(accion, token, datos, meta, interactivo) {
    const it = equipar({accion, token, datos: Object.assign({}, datos, {ts: ahoraSrv()}), id: nuevoId(), meta: meta || null, interactivo: !!interactivo});
    cola.push(it); it.p = guardarItem(it).catch(() => {}); avisarCambio(); return it;
  }
  function volcar() {
    if (volcando) return volcando;
    if (!cola.length) return Promise.resolve();
    if (ultimoFallo && Date.now() - ultimoFallo < 4000 && navigator.onLine === false) return Promise.resolve();
    let corte = false, enviados = 0;
    volcando = (async () => {
      while (cola.length) {
        const it = cola[0]; await it.p; let r;
        try { r = await post({accion: it.accion, token: it.token, datos: it.datos, id: it.id}, 20000); } catch (e) { corte = true; break; }
        if (!r.ok && /ocupado/i.test(r.error || '')) { corte = true; break; }     // servidor ocupado: se reintenta, no se pierde
        cola.shift(); enviados++; if (it.n != null) await borrarItem(it.n).catch(() => {});
        it.resultado = r; it.resuelto = true; it.resolver(r);
        if (r.ok && T.onEnviada) { try { T.onEnviada(it); } catch (e) {} }          // el servidor ya lo tiene: la pantalla lo da por confirmado
        if (!r.ok && !it.interactivo) { rechazos.push({accion: it.accion, texto: it.meta && it.meta.texto, error: r.error || 'No se pudo guardar'}); ls.set('mh_rechazos', rechazos); }
        avisarCambio();
      }
    })().finally(() => {
      volcando = null; avisarCambio();
      if (!corte && cola.length) volcar(); else if (enviados && !cola.length && T.onVacia) { try { T.onVacia(); } catch (e) {} }
    });
    return volcando;
  }

  /* ---- lecturas guardadas: solo para ver tu día sin señal, solo del mismo día ---- */
  const clave = (a, d) => { d = d || {}; if (d.fecha && d.fecha === fechaLima(Date.now())) d = Object.assign({}, d, {fecha: ''}); return 'mh_c_' + a + '_' + JSON.stringify(d); };   // "hoy" y la fecha de hoy son lo mismo
  const cachear = (a, d, v) => { if (CACHEAR.has(a)) ls.set(clave(a, d), {t: Date.now(), v}); };
  const delCache = (a, d) => { const c = ls.get(clave(a, d)); return c && fechaLima(c.t) === fechaLima(Date.now()) ? c.v : undefined; };

  async function enviar(accion, token, datos, id) {
    datos = datos || {};
    if (GUARDAR.has(accion) && rol === 'TRABAJADOR') {                         // marcas: primero al celular, luego al servidor
      const it = encolar(accion, token, datos, null, true), v = volcar();
      await Promise.race([it.fin, v]);
      return it.resuelto ? it.resultado : {ok: true, data: true, enCola: true};
    }
    try {
      if (navigator.onLine === false) throw new Error('sin señal');
      const r = await post({accion, token, datos, id}, 30000);
      if (r.ok) cachear(accion, datos, r.data);
      return r;
    } catch (e) {
      const c = delCache(accion, datos); if (c !== undefined) return {ok: true, data: c, cache: true};
      throw e;
    }
  }

  const T = {
    enviar, encolar, volcar,
    pendientes: () => cola.slice(),
    estado: () => ({pendientes: cola.length, sinSenal: sinSenal || navigator.onLine === false, enviando: !!volcando, rechazos: rechazos.length}),
    rechazos: () => rechazos.slice(), entendido: () => { rechazos = []; ls.del('mh_rechazos'); avisarCambio(); },
    sesion: () => ls.get('mh_sesion'), guardarSesion: s => ls.set('mh_sesion', s),
    limpiarSesion: () => { ls.del('mh_sesion'); try { Object.keys(localStorage).filter(k => k.indexOf('mh_c_') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) {} },
    setRol: r => { rol = r || ''; },
    hora: ahoraSrv, onCambio: null, onVacia: null, onEnviada: null, lista: null
  };
  T.lista = cargar().then(() => { volcar(); });
  window.addEventListener('online', () => { sinSenal = false; ultimoFallo = 0; avisarCambio(); volcar(); });
  window.addEventListener('offline', avisarCambio);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { ultimoFallo = 0; volcar(); } });
  setInterval(() => { if (cola.length) { ultimoFallo = 0; volcar(); } }, 15000);
  return T;
})();
