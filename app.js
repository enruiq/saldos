'use strict';

/* ============ Almacenamiento ============ */
const LS_ACCOUNTS = 'saldos.accounts';
const LS_SETTINGS = 'saldos.settings';
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));
let accounts = load(LS_ACCOUNTS, []);
let settings = load(LS_SETTINGS, { proxyUrl: '', proxyToken: '', proxyAll: false });

/* ============ Utilidades ============ */
const $ = (s) => document.querySelector(s);
const fmtMoney = (n, cur = 'USD') =>
  new Intl.NumberFormat('es-ES', { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(n);
const fmtNum = (n) => new Intl.NumberFormat('es-ES').format(Math.round(n));
const ago = (ts) => {
  if (!ts) return '';
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'hace un momento';
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  return new Date(ts).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });
};
const uid = () => Math.random().toString(36).slice(2, 10);

/**
 * fetch que pasa por el proxy si el proveedor lo necesita (o si "proxyAll").
 * Las claves viajan en cabeceras, nunca en la URL.
 */
async function call(url, headers, needsProxy) {
  let target = url, h = { ...headers };
  if (needsProxy || settings.proxyAll) {
    if (!settings.proxyUrl) throw new Error('Este servicio necesita el proxy. Configúralo en Ajustes ⚙');
    target = settings.proxyUrl.replace(/\/$/, '') + '/?url=' + encodeURIComponent(url);
    if (settings.proxyToken) h['X-Proxy-Token'] = settings.proxyToken;
  }
  let res;
  try { res = await fetch(target, { headers: h }); }
  catch (e) {
    throw new Error(needsProxy || settings.proxyAll
      ? 'No se pudo contactar con el proxy'
      : 'Bloqueado por el navegador (CORS). Activa el proxy en Ajustes.');
  }
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) {
    const msg = body?.error?.message || body?.detail?.message || body?.detail || body?.title || body?.message || text.slice(0, 140);
    throw new Error(`HTTP ${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
  }
  return body;
}

/* ============ Proveedores ============
 * fetch(acc) devuelve { value, detail, pct? (0-1 restante) }
 */
const PROVIDERS = {
  anthropic: {
    label: 'Anthropic',
    dashboard: 'https://platform.claude.com/settings/billing',
    proxy: true,
    help: 'Anthropic no tiene un endpoint de "saldo restante". La app calcula: saldo que tenías en una fecha − gasto desde entonces (API de costes, clave Admin sk-ant-admin…). El dato llega con 4–24 h de retraso. Sin clave Admin, deja la clave vacía y se muestra el saldo manual.',
    fields: [
      { k: 'key', label: 'Admin API key (opcional)', type: 'password', ph: 'sk-ant-admin01-…' },
      { k: 'base', label: 'Saldo de créditos (USD) en la fecha de abajo', type: 'number', step: '0.01', req: true },
      { k: 'since', label: 'Fecha de ese saldo', type: 'date', req: true },
    ],
    async fetch(a) {
      const base = parseFloat(a.base) || 0;
      if (!a.key) return { value: fmtMoney(base), detail: `Saldo manual del ${a.since}` };
      const start = new Date(a.since + 'T00:00:00Z');
      const end = new Date();
      let cents = 0, refreshed = null;
      // La API admite como máximo 31 días por petición: troceamos.
      for (let s = new Date(start); s < end;) {
        const e = new Date(Math.min(s.getTime() + 31 * 864e5, end.getTime()));
        let page = null;
        do {
          const q = new URLSearchParams({ starting_at: s.toISOString(), ending_at: e.toISOString(), limit: '1000' });
          if (page) q.set('page', page);
          const r = await call(`https://api.anthropic.com/v1/organizations/analytics/cost?${q}`, {
            'x-api-key': a.key,
            'anthropic-version': '2023-06-01',
            'anthropic-beta': 'analytics-usage-cost-2026-08-24',
          }, true);
          for (const row of r.data || []) cents += parseFloat(row.amount || 0);
          refreshed = r.data_refreshed_at || refreshed;
          page = r.has_more ? r.next_page : null;
        } while (page);
        s = e;
      }
      const spent = cents / 100, left = base - spent;
      return {
        value: fmtMoney(left),
        detail: `Gastado ${fmtMoney(spent)} desde ${a.since}` + (refreshed ? ` · datos hasta ${new Date(refreshed).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })}` : ''),
        pct: base > 0 ? left / base : null,
      };
    },
  },

  elevenlabs: {
    label: 'ElevenLabs',
    dashboard: 'https://elevenlabs.io/app/subscription',
    proxy: false,
    help: 'Créditos (caracteres) restantes del periodo actual. Basta una clave con permiso de lectura de "User".',
    fields: [{ k: 'key', label: 'API key', type: 'password', ph: 'sk_…', req: true }],
    async fetch(a) {
      const r = await call('https://api.elevenlabs.io/v1/user/subscription', { 'xi-api-key': a.key });
      const used = r.character_count ?? 0, limit = r.character_limit ?? 0, left = limit - used;
      const reset = r.next_character_count_reset_unix ? new Date(r.next_character_count_reset_unix * 1000).toLocaleDateString('es-ES') : null;
      return {
        value: `${fmtNum(left)} créditos`,
        detail: `${fmtNum(used)} / ${fmtNum(limit)} usados · plan ${r.tier ?? '?'}` + (reset ? ` · se renueva el ${reset}` : ''),
        pct: limit ? left / limit : null,
      };
    },
  },

  x: {
    label: 'X (Twitter) API',
    dashboard: 'https://console.x.com',
    proxy: true,
    help: 'Uso de posts del proyecto frente a su límite mensual (GET /2/usage/tweets) con el Bearer token de la app. Si usas créditos de pago por uso, añade además el saldo manual.',
    fields: [
      { k: 'key', label: 'Bearer token', type: 'password', ph: 'AAAAAAAA…', req: true },
      { k: 'credits', label: 'Saldo de créditos manual (USD, opcional)', type: 'number', step: '0.01' },
    ],
    async fetch(a) {
      const r = await call('https://api.x.com/2/usage/tweets', { Authorization: `Bearer ${a.key}` }, true);
      const d = r.data || {};
      const used = parseInt(d.project_usage ?? 0, 10), cap = parseInt(d.project_cap ?? 0, 10);
      const credits = a.credits ? ` · créditos ${fmtMoney(parseFloat(a.credits))}` : '';
      if (!cap) return { value: `${fmtNum(used)} posts leídos`, detail: 'Sin límite mensual informado' + credits };
      return {
        value: `${fmtNum(cap - used)} posts`,
        detail: `${fmtNum(used)} / ${fmtNum(cap)} este ciclo` + (d.cap_reset_day ? ` · reinicio día ${d.cap_reset_day}` : '') + credits,
        pct: (cap - used) / cap,
      };
    },
  },

  openrouter: {
    label: 'OpenRouter',
    dashboard: 'https://openrouter.ai/settings/credits',
    proxy: false,
    help: 'Créditos comprados menos consumo total.',
    fields: [{ k: 'key', label: 'API key', type: 'password', ph: 'sk-or-…', req: true }],
    async fetch(a) {
      const r = await call('https://openrouter.ai/api/v1/credits', { Authorization: `Bearer ${a.key}` });
      const t = r.data?.total_credits ?? 0, u = r.data?.total_usage ?? 0;
      return { value: fmtMoney(t - u), detail: `Usado ${fmtMoney(u)} de ${fmtMoney(t)}`, pct: t ? (t - u) / t : null };
    },
  },

  deepseek: {
    label: 'DeepSeek',
    dashboard: 'https://platform.deepseek.com/usage',
    proxy: false,
    help: 'Saldo de la cuenta (GET /user/balance).',
    fields: [{ k: 'key', label: 'API key', type: 'password', ph: 'sk-…', req: true }],
    async fetch(a) {
      const r = await call('https://api.deepseek.com/user/balance', { Authorization: `Bearer ${a.key}` });
      const b = (r.balance_infos || [])[0];
      if (!b) return { value: '—', detail: 'Sin datos de saldo' };
      return { value: fmtMoney(parseFloat(b.total_balance), b.currency), detail: `Recargado ${b.topped_up_balance} · regalo ${b.granted_balance}` };
    },
  },

  manual: {
    label: 'Manual',
    dashboard: '',
    proxy: false,
    help: 'Para servicios sin API de saldo (OpenAI, Google, Runway…): apuntas el saldo y un enlace a su panel.',
    fields: [
      { k: 'amount', label: 'Saldo', type: 'number', step: 'any', req: true },
      { k: 'unit', label: 'Unidad (USD, EUR, tokens, créditos…)', ph: 'USD' },
      { k: 'total', label: 'Total del plan (opcional, para la barra)', type: 'number', step: 'any' },
      { k: 'url', label: 'Enlace al panel (opcional)', type: 'url', ph: 'https://…' },
    ],
    async fetch(a) {
      const n = parseFloat(a.amount) || 0, unit = (a.unit || 'USD').trim();
      const isCur = /^[A-Z]{3}$/.test(unit);
      const total = parseFloat(a.total);
      return {
        value: isCur ? fmtMoney(n, unit) : `${fmtNum(n)} ${unit}`,
        detail: a.updated ? `Anotado el ${new Date(a.updated).toLocaleDateString('es-ES')}` : '',
        pct: total > 0 ? n / total : null,
      };
    },
  },
};

/* ============ Render ============ */
const state = {}; // id -> {loading, result, error}

function render() {
  const list = $('#list');
  list.innerHTML = '';
  $('#empty').classList.toggle('hidden', accounts.length > 0);
  for (const a of accounts) {
    const p = PROVIDERS[a.provider];
    const node = $('#tplCard').content.firstElementChild.cloneNode(true);
    const st = state[a.id] || {};
    const res = st.result || a.cache?.result;
    node.querySelector('.badge').textContent = p.label;
    node.querySelector('.name').textContent = a.name;
    const val = node.querySelector('.value');
    if (st.loading && !res) { val.textContent = 'Cargando…'; val.classList.add('loading'); }
    else if (st.error) { val.textContent = st.error; val.classList.add('err'); }
    else if (res) val.textContent = res.value;
    else val.textContent = '—';
    node.querySelector('.detail').textContent = !st.error && res ? res.detail : '';
    if (res && res.pct != null && !st.error) {
      const bar = node.querySelector('.bar'), pct = Math.max(0, Math.min(1, res.pct));
      bar.classList.remove('hidden');
      bar.classList.toggle('warn', pct < 0.3); bar.classList.toggle('bad', pct < 0.1);
      bar.querySelector('span').style.width = (pct * 100).toFixed(1) + '%';
    }
    node.querySelector('.when').textContent = st.loading ? 'actualizando…' : ago(a.cache?.ts);
    const dash = node.querySelector('.dash'), url = a.url || p.dashboard;
    if (url) dash.href = url; else dash.remove();
    const btn = node.querySelector('.refresh');
    btn.disabled = !!st.loading;
    btn.onclick = () => refresh(a.id);
    node.querySelector('.edit').onclick = () => openAccount(a.id);
    list.appendChild(node);
  }
  const ts = Math.max(0, ...accounts.map((a) => a.cache?.ts || 0));
  $('#lastSync').textContent = ts ? `Última actualización: ${ago(ts)}` : '';
}

async function refresh(id) {
  const a = accounts.find((x) => x.id === id);
  if (!a) return;
  state[id] = { loading: true };
  render();
  try {
    const result = await PROVIDERS[a.provider].fetch(a);
    a.cache = { result, ts: Date.now() };
    save(LS_ACCOUNTS, accounts);
    state[id] = { result };
  } catch (e) {
    state[id] = { error: e.message || String(e) };
  }
  render();
}

async function refreshAll() {
  const b = $('#btnRefresh');
  b.innerHTML = '<span class="spin">⟳</span>';
  await Promise.all(accounts.map((a) => refresh(a.id)));
  b.textContent = '⟳';
}

/* ============ Diálogo de cuenta ============ */
let editingId = null;
const sel = $('#selProvider');
for (const [k, p] of Object.entries(PROVIDERS)) sel.add(new Option(p.label, k));

function drawFields(provider, values = {}) {
  const p = PROVIDERS[provider];
  $('#providerHelp').textContent = p.help + (p.proxy ? ' (Requiere proxy.)' : '');
  const box = $('#dynFields');
  box.innerHTML = '';
  for (const f of p.fields) {
    const l = document.createElement('label');
    l.textContent = f.label;
    const i = document.createElement('input');
    i.name = f.k; i.type = f.type || 'text';
    if (f.ph) i.placeholder = f.ph;
    if (f.step) i.step = f.step;
    if (f.req) i.required = true;
    if (f.type === 'password') i.autocomplete = 'off';
    i.value = values[f.k] ?? (f.type === 'date' ? new Date().toISOString().slice(0, 10) : '');
    l.appendChild(i);
    box.appendChild(l);
  }
}
sel.onchange = () => drawFields(sel.value);

function openAccount(id) {
  editingId = id || null;
  const a = accounts.find((x) => x.id === id);
  const f = $('#formAccount');
  f.reset();
  $('#dlgTitle').textContent = a ? 'Editar cuenta' : 'Nueva cuenta';
  sel.value = a?.provider || 'anthropic';
  sel.disabled = !!a;
  f.name.value = a?.name || '';
  drawFields(sel.value, a || {});
  $('#btnDelete').classList.toggle('hidden', !a);
  $('#dlgAccount').showModal();
}

$('#formAccount').onsubmit = (ev) => {
  ev.preventDefault();
  const fd = Object.fromEntries(new FormData(ev.target));
  const provider = sel.value;
  let a = accounts.find((x) => x.id === editingId);
  if (!a) { a = { id: uid(), provider }; accounts.push(a); }
  a.name = fd.name.trim();
  for (const f of PROVIDERS[provider].fields) a[f.k] = (fd[f.k] ?? '').trim();
  if (provider === 'manual') a.updated = Date.now();
  delete a.cache;
  save(LS_ACCOUNTS, accounts);
  $('#dlgAccount').close();
  render();
  refresh(a.id);
};
$('#btnCancel').onclick = () => $('#dlgAccount').close();
$('#btnDelete').onclick = () => {
  if (!confirm('¿Eliminar esta cuenta del dispositivo?')) return;
  accounts = accounts.filter((x) => x.id !== editingId);
  save(LS_ACCOUNTS, accounts);
  $('#dlgAccount').close();
  render();
};

/* ============ Ajustes ============ */
$('#btnSettings').onclick = () => {
  const f = $('#formSettings');
  f.proxyUrl.value = settings.proxyUrl;
  f.proxyToken.value = settings.proxyToken;
  f.proxyAll.checked = settings.proxyAll;
  $('#dlgSettings').showModal();
};
$('#formSettings').onsubmit = (ev) => {
  ev.preventDefault();
  const f = ev.target;
  settings = { proxyUrl: f.proxyUrl.value.trim(), proxyToken: f.proxyToken.value.trim(), proxyAll: f.proxyAll.checked };
  save(LS_SETTINGS, settings);
  $('#dlgSettings').close();
};
$('#btnExport').onclick = async () => {
  const data = JSON.stringify({ accounts: accounts.map(({ cache, ...r }) => r), settings });
  const blob = new Blob([data], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'saldos-backup.json' });
  if (!confirm('El archivo incluirá tus claves API en texto plano. ¿Continuar?')) return;
  a.click();
};
$('#btnImport').onclick = () => {
  const i = Object.assign(document.createElement('input'), { type: 'file', accept: 'application/json' });
  i.onchange = async () => {
    try {
      const d = JSON.parse(await i.files[0].text());
      if (Array.isArray(d.accounts)) accounts = d.accounts;
      if (d.settings) settings = d.settings;
      save(LS_ACCOUNTS, accounts); save(LS_SETTINGS, settings);
      $('#dlgSettings').close(); render(); refreshAll();
    } catch { alert('Archivo no válido'); }
  };
  i.click();
};

$('#btnAdd').onclick = () => openAccount();
$('#btnRefresh').onclick = refreshAll;

/* ============ Arranque ============ */
render();
if (accounts.length) refreshAll();
setInterval(render, 60_000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    const oldest = Math.min(...accounts.map((a) => a.cache?.ts || 0));
    if (accounts.length && Date.now() - oldest > 15 * 60_000) refreshAll();
  }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
