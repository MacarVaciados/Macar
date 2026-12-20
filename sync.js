// =====================================================================
// MACAR · Sincronización con Supabase (inicio de sesión + tiempo real)
// La app sigue trabajando con sus listas en memoria (obras, machines,
// orders, agenda). Cada vez que la app llama a save(), aquí se compara
// con lo último guardado en el servidor y se envían solo los cambios.
// Los cambios hechos en otros dispositivos llegan en tiempo real.
// =====================================================================
(function () {
  'use strict';
  const cfg = window.MACAR_CONFIG || {};
  const configured = cfg.supabaseUrl && cfg.supabaseKey && !/TU_PROYECTO|PEGAR/.test(cfg.supabaseUrl + cfg.supabaseKey);
  const sb = configured ? supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'macar_auth' }
  }) : null;

  let ready = false;       // true cuando ya se han cargado los datos del servidor
  let userId = null;
  let channel = null;

  const existsObra = id => obras.some(o => o.id === id);

  // ---------- Conversión entre el formato de la app y las tablas ----------
  const T = {
    obras: {
      table: 'obras', get: () => obras, set: v => { obras = v; },
      toRow: (o, i) => ({ id: o.id, name: o.name, pos: i }),
      fromRow: r => ({ id: r.id, name: r.name }),
      order: 'pos'
    },
    machines: {
      table: 'machines', get: () => machines, set: v => { machines = v; },
      toRow: (m, i) => ({ id: m.id, name: m.name, kind: m.kind || null, ownership: m.ownership || null,
        obra_id: m.obra && m.obra !== '__unassigned' && existsObra(m.obra) ? m.obra : null, pos: i }),
      fromRow: r => ({ id: r.id, name: r.name, kind: r.kind || '', ownership: r.ownership || '', obra: r.obra_id || '__unassigned' }),
      order: 'pos'
    },
    orders: {
      table: 'orders', get: () => orders, set: v => { orders = v; },
      toRow: o => ({ id: o.id, type: o.type, obra_id: o.obra && existsObra(o.obra) ? o.obra : null,
        obra_name: o.obraName || '', description: o.description || '', notes: o.notes || '',
        done: !!o.done, created_at: o.created, resolved_at: o.done ? (o.resolved || null) : null }),
      fromRow: r => ({ id: r.id, type: r.type, obra: r.obra_id, obraName: r.obra_name, description: r.description,
        notes: r.notes, created: r.created_at, done: r.done, ...(r.resolved_at ? { resolved: r.resolved_at } : {}) }),
      order: 'created_at', desc: true
    }
  };
  const ORDER_UP = ['obras', 'machines', 'orders'];   // altas: primero lo referenciado
  const ORDER_DEL = ['orders', 'machines', 'obras'];  // bajas: al revés

  // Última versión conocida en el servidor de cada fila (id -> JSON)
  const snap = { obras: new Map(), machines: new Map(), orders: new Map(), agenda: new Map() };

  const agendaRow = (day, a) => ({
    user_id: userId, day,
    activity: a.html ? (a.activity || '') : plainToHtml(a.activity),
    pending: a.html ? (a.pending || '') : plainToHtml(a.pending)
  });
  const keyOf = r => JSON.stringify(r);

  // ---------- Indicador de estado ----------
  function setStatus(s) {
    const el = document.getElementById('syncStatus');
    if (!el) return;
    const map = { ok: ['Sincronizado', 'ok'], saving: ['Guardando…', 'saving'], error: ['Sin conexión · reintentando', 'error'],
      offline: ['Sin conexión', 'error'], loading: ['Cargando…', 'saving'], local: ['Solo en este dispositivo', 'error'] };
    const [txt, cls] = map[s] || map.ok;
    el.textContent = txt; el.className = 'sync-pill ' + cls;
  }

  // ---------- Envío de cambios ----------
  let flushing = false, again = false, timer = null, retry = null;
  function schedule(k) {
    if (!ready) return;
    clearTimeout(timer);
    timer = setTimeout(flush, k === 'agenda' ? 700 : 250);
  }
  async function flush() {
    if (!ready) return;
    if (flushing) { again = true; return; }
    flushing = true; clearTimeout(retry);
    setStatus('saving');
    try {
      for (const k of ORDER_UP) {
        const c = T[k];
        const rows = c.get().map(c.toRow).filter(r => snap[k].get(r.id) !== keyOf(r));
        if (rows.length) {
          const { error } = await sb.from(c.table).upsert(rows);
          if (error) throw error;
          rows.forEach(r => snap[k].set(r.id, keyOf(r)));
        }
      }
      for (const k of ORDER_DEL) {
        const c = T[k];
        const live = new Set(c.get().map(x => x.id));
        const gone = [...snap[k].keys()].filter(id => !live.has(id));
        if (gone.length) {
          const { error } = await sb.from(c.table).delete().in('id', gone);
          if (error) throw error;
          gone.forEach(id => snap[k].delete(id));
        }
      }
      const rows = Object.entries(agenda).map(([d, a]) => agendaRow(d, a)).filter(r => snap.agenda.get(r.day) !== keyOf(r));
      if (rows.length) {
        const { error } = await sb.from('agenda').upsert(rows.map(r => ({ ...r, updated_at: new Date().toISOString() })), { onConflict: 'user_id,day' });
        if (error) throw error;
        rows.forEach(r => snap.agenda.set(r.day, keyOf(r)));
      }
      setStatus('ok');
    } catch (e) {
      console.error('MACAR sync', e);
      setStatus(navigator.onLine ? 'error' : 'offline');
      retry = setTimeout(flush, 8000);
    } finally {
      flushing = false;
      if (again) { again = false; flush(); }
    }
  }
  const hasPending = k => {
    const c = T[k];
    if (c.get().some((x, i) => snap[k].get(x.id) !== keyOf(c.toRow(x, i)))) return true;
    const live = new Set(c.get().map(x => x.id));
    return [...snap[k].keys()].some(id => !live.has(id));
  };

  // ---------- Carga desde el servidor ----------
  async function fetchTable(k) {
    const c = T[k];
    const { data, error } = await sb.from(c.table).select('*').order(c.order, { ascending: !c.desc });
    if (error) throw error;
    const list = data.map(c.fromRow);
    snap[k] = new Map(list.map((x, i) => [x.id, keyOf(c.toRow(x, i))]));
    return list;
  }
  // toRow de máquinas/pedidos depende de las obras: cargar obras primero
  async function fetchAll() {
    const o = await fetchTable('obras'); obras = o;
    const m = await fetchTable('machines'); const p = await fetchTable('orders');
    const { data: ag, error } = await sb.from('agenda').select('day,activity,pending');
    if (error) throw error;
    return { obras: o, machines: m, orders: p, agenda: ag };
  }
  function applyAgendaRows(rows) {
    const out = {};
    snap.agenda = new Map();
    rows.forEach(r => {
      out[r.day] = { activity: r.activity, pending: r.pending, html: true };
      snap.agenda.set(r.day, keyOf({ user_id: userId, day: r.day, activity: r.activity, pending: r.pending }));
    });
    return out;
  }
  const editing = () => document.activeElement && document.activeElement.classList.contains('rt-editor');

  // ---------- Tiempo real ----------
  const refetchTimers = {};
  function onRemote(k, payload) {
    if (k === 'agenda') {
      const r = payload.new;
      if (!r || !r.day) return;
      const key = keyOf({ user_id: userId, day: r.day, activity: r.activity, pending: r.pending });
      if (snap.agenda.get(r.day) === key) return;              // es nuestro propio cambio
      snap.agenda.set(r.day, key);
      agenda[r.day] = { activity: r.activity, pending: r.pending, html: true };
      localStorage.setItem('macar_agenda', JSON.stringify(agenda));
      if (r.day === selectedDate && !editing()) updateAgenda();
      return;
    }
    clearTimeout(refetchTimers[k]);
    refetchTimers[k] = setTimeout(async () => {
      if (flushing || hasPending(k)) { refetchTimers[k] = setTimeout(() => onRemote(k, payload), 800); return; }
      try {
        const list = await fetchTable(k);
        T[k].set(list);
        localStorage.setItem('macar_' + k, JSON.stringify(list));
        renderAll();
      } catch (e) { console.error(e); }
    }, 300);
  }
  function subscribe() {
    if (channel) sb.removeChannel(channel);
    channel = sb.channel('macar-db');
    ['obras', 'machines', 'orders', 'agenda'].forEach(t =>
      channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, p => onRemote(t, p)));
    channel.subscribe(status => { if (status === 'SUBSCRIBED') setStatus('ok'); });
  }

  // ---------- Perfil del usuario ----------
  async function loadProfile() {
    const { data } = await sb.from('profiles').select('full_name,role').eq('id', userId).maybeSingle();
    const name = data?.full_name || 'Usuario';
    currentUser = { name, role: data?.role === 'admin' ? 'Administrador' : 'Usuario' };
    localStorage.setItem('macar_currentUser', JSON.stringify(currentUser));
    showUser();
  }
  function showUser() {
    $('footerCompanyUser').textContent = 'Macar Vaciados, S.L. - ' + (currentUser.name || 'Usuario');
    const r = document.getElementById('userRole'); if (r) r.textContent = currentUser.role || '';
    const a = document.getElementById('userAvatar');
    if (a) a.textContent = (currentUser.name || 'U').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
  }

  // ---------- Arranque tras iniciar sesión ----------
  async function start(session) {
    userId = session.user.id;
    hideLogin();
    setStatus('loading');
    // Si en este dispositivo hay datos de otra persona, no mezclarlos
    const prev = localStorage.getItem('macar_lastUser');
    if (prev && prev !== userId) { ['obras', 'machines', 'orders', 'agenda'].forEach(k => localStorage.removeItem('macar_' + k)); obras = []; machines = []; orders = []; agenda = {}; }
    localStorage.setItem('macar_lastUser', userId);
    try {
      await loadProfile();
      const localObras = obras, localMachines = machines, localOrders = orders, localAgenda = agenda;
      const srv = await fetchAll();
      const serverEmpty = !srv.obras.length && !srv.machines.length && !srv.orders.length && !srv.agenda.length;
      const localHas = localObras.length || localMachines.length || localOrders.length || Object.keys(localAgenda).length;
      if (serverEmpty && localHas && confirm('La base de datos está vacía y en este dispositivo hay datos guardados.\n\n¿Quieres subirlos para tenerlos en todos tus dispositivos?')) {
        obras = localObras; machines = localMachines; orders = localOrders; agenda = localAgenda;
        snap.obras = new Map(); snap.machines = new Map(); snap.orders = new Map(); snap.agenda = new Map();
        ready = true; await flush();
      } else {
        obras = srv.obras; machines = srv.machines; orders = srv.orders; agenda = applyAgendaRows(srv.agenda);
        ['obras', 'machines', 'orders', 'agenda'].forEach(k => localStorage.setItem('macar_' + k, JSON.stringify({ obras, machines, orders, agenda }[k])));
        ready = true;
      }
      updateAgenda(); renderAll(); subscribe(); setStatus('ok');
    } catch (e) {
      console.error(e);
      setStatus('offline');
      setTimeout(() => start(session), 10000);
    }
  }

  // ---------- Pantalla de inicio de sesión ----------
  function showLogin(msg) {
    const el = document.getElementById('loginScreen');
    el.classList.add('show');
    document.getElementById('loginError').textContent = msg || '';
    setTimeout(() => document.getElementById('loginEmail').focus(), 50);
  }
  function hideLogin() { document.getElementById('loginScreen').classList.remove('show'); }

  async function init() {
    const logo = document.querySelector('.brandmark-top img');
    if (logo) document.getElementById('loginLogo').src = logo.src;
    if (!sb) { setStatus('local'); return; }   // sin configurar: la app funciona solo en local
    document.getElementById('loginForm').addEventListener('submit', async e => {
      e.preventDefault();
      const btn = document.getElementById('loginBtn');
      btn.disabled = true; btn.textContent = 'Entrando…';
      const { data, error } = await sb.auth.signInWithPassword({
        email: document.getElementById('loginEmail').value.trim(),
        password: document.getElementById('loginPassword').value
      });
      btn.disabled = false; btn.textContent = 'Entrar';
      if (error) { document.getElementById('loginError').textContent = /invalid/i.test(error.message) ? 'Correo o contraseña incorrectos.' : 'No se ha podido entrar: ' + error.message; return; }
      document.getElementById('loginPassword').value = '';
      start(data.session);
    });
    document.getElementById('userAvatar').addEventListener('click', async () => {
      if (!confirm('¿Cerrar la sesión de ' + (currentUser.name || 'usuario') + ' en este dispositivo?')) return;
      ready = false; if (channel) sb.removeChannel(channel);
      await sb.auth.signOut();
      showLogin();
    });
    window.addEventListener('online', () => { if (ready) flush(); });
    // Al volver a la app (el iPad/iPhone corta la conexión en segundo plano) se refrescan los datos
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !ready) return;
      ['obras', 'machines', 'orders'].forEach(k => onRemote(k, {}));
      sb.from('agenda').select('day,activity,pending').then(({ data }) => (data || []).forEach(r => onRemote('agenda', { new: r })));
      subscribe();
    });
    const { data: { session } } = await sb.auth.getSession();
    if (session) start(session); else showLogin();
  }

  window.MacarSync = { schedule, flush, isReady: () => ready };
  showUser();
  init();
})();
