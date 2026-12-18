/* MH Limpieza - transporte: habla con Apps Script y guarda en el celular lo que no se pudo enviar.
   Solo se guardan sin señal: marcar tareas y marcar ingreso. Avisos, fotos y audios NO se guardan:
   si no hay señal se avisa claramente para que nadie crea que ya llegaron. */
const API_URL = 'https://script.google.com/macros/s/AKfycbzMY7XbofEi_X6UbwvUAbGeq1VgKZdduycfLDSicnvp3Um7vyMu7DVEVdCXzam4rT6L8w/exec'; // cambia esto si vuelves a implementar con "Nueva implementación"
const MHT = (() => {
  const DB = 'mh_limpieza_db', ALM = 'cola', GUARDAR = new Set(['tarea', 'asistencia']), CACHEAR = new Set(['miDia', 'mapa', 'yo']);
  let cola = [], rechazos = [], volcando = null, sinSenal = false, ultimoFallo = 0, desfase = +(localStorage.getItem('mh_desfase') || 0), db = null;
  const ls = {get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }, del: k => { try { localStorage.removeItem(k); } catch (e) {} }};
  const avisarCambio = () => { try { T.onCambio && T.onCambio(T.estado()); } catch (e) {} };

  /* ---- cola guardada en el celular (IndexedDB) ---- */
  const abrir = () => db ? Promise.resolve(db) : new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ALM, {keyPath: 'n', autoIncrement: true});
    r.onsuccess = () => ok(db = r.result); r.onerror = () => no(r.error);
  });
  const tx = (modo, fn) => abrir().then(d => new Promise((ok, no) => { const t = d.transaction(ALM, modo), s = t.objectStore(ALM), r = fn(s); t.oncomplete = () => ok(r && r.result); t.onerror = () => no(t.error); }));
  const guardarItem = it => tx('readwrite', s => s.add(it)).then(n => { it.n = n; });
  const borrarItem = n => tx('readwrite', s => s.delete(n));
  const cargar = () => tx('readonly', s => s.getAll()).then(l => { cola = (l || []).sort((a, b) => a.n - b.n); avisarCambio(); }).catch(() => {});

  /* ---- hora: la del toque, corregida con la del servidor ---- */
  const ahoraSrv = () => Date.now() + desfase;
  const fechaLima = ms => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Lima'}).format(ms);

  /* ---- envío ---- */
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
  /* envía lo guardado, en orden. Si se corta la señal, se detiene y lo intenta luego. */
  function volcar() {
    if (volcando) return volcando;
    if (!cola.length) return Promise.resolve();
    volcando = (async () => {
      while (cola.length) {
        const it = cola[0]; let r;
        try { r = await post({accion: it.accion, token: it.token, datos: it.datos, id: it.id}, 20000); } catch (e) { break; }
        if (!r.ok && /ocupado/i.test(r.error || '')) break;         // el servidor estaba ocupado: se reintenta, no se pierde
        await borrarItem(it.n).catch(() => {}); cola.shift();
        if (!r.ok) { rechazos.push({accion: it.accion, error: r.error || 'No se pudo guardar'}); ls.set('mh_rechazos', rechazos); }
        avisarCambio();
      }
    })().finally(() => { volcando = null; avisarCambio(); if (rechazos.length && T.onRechazo) { const l = rechazos; rechazos = []; ls.del('mh_rechazos'); T.onRechazo(l); } });
    return volcando;
  }
  /* cache de lectura: solo para ver tu día sin señal; solo vale si es del mismo día */
  const clave = (a, d) => 'mh_c_' + a + '_' + JSON.stringify(d || {});
  const cachear = (a, d, v) => { if (CACHEAR.has(a)) ls.set(clave(a, d), {t: Date.now(), v}); };
  const delCache = (a, d) => { const c = ls.get(clave(a, d)); return c && fechaLima(c.t) === fechaLima(Date.now()) ? c.v : undefined; };

  async function enviar(accion, token, datos, id) {
    datos = datos || {}; const guardable = GUARDAR.has(accion);
    if (guardable) datos = Object.assign({}, datos, {ts: ahoraSrv()});
    const carga = {accion, token, datos, id};
    const aCola = async () => { const it = {accion, token, datos, id}; await guardarItem(it); cola.push(it); avisarCambio(); return {ok: true, data: true, enCola: true}; };
    if (cola.length) { if (navigator.onLine !== false && Date.now() - ultimoFallo > 6000) await volcar(); }
    if (cola.length) { if (guardable) return aCola(); }                 // sigue sin señal: se guarda en orden
    else if (guardable && (navigator.onLine === false || Date.now() - ultimoFallo < 6000)) return aCola();   // acaba de fallar: no hacer esperar
    try {
      const r = await post(carga, guardable ? 20000 : 30000);
      if (r.ok) cachear(accion, datos, r.data);
      return r;
    } catch (e) {
      if (guardable) return aCola();
      const c = delCache(accion, datos); if (c !== undefined) return {ok: true, data: c, cache: true};
      throw e;
    }
  }

  const T = {
    enviar, volcar, cachear,
    guardarDia: (d, fecha) => cachear('miDia', {fecha: fecha || ''}, d),
    estado: () => ({pendientes: cola.length, sinSenal: sinSenal || navigator.onLine === false, enviando: !!volcando}),
    sesion: () => ls.get('mh_sesion'), guardarSesion: s => ls.set('mh_sesion', s),
    limpiarSesion: () => { ls.del('mh_sesion'); try { Object.keys(localStorage).filter(k => k.indexOf('mh_c_') === 0).forEach(k => localStorage.removeItem(k)); } catch (e) {} },
    hora: ahoraSrv, onCambio: null, onRechazo: null
  };
  rechazos = ls.get('mh_rechazos') || [];
  cargar().then(() => { volcar(); });
  window.addEventListener('online', () => { sinSenal = false; avisarCambio(); volcar(); });
  window.addEventListener('offline', avisarCambio);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') volcar(); });
  setInterval(() => { if (cola.length) volcar(); }, 20000);
  return T;
})();
