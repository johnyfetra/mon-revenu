// Mon Revenu — SPA sans dépendance. Admin : budget + taxis. Conducteur : sa situation.
const CUR = 'Ar';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (n) => Math.round(n || 0).toLocaleString('fr-FR').replace(/\u202f/g, '\u00a0'); // espace fine trop étroite dans Archivo
const money = (n) => `${fmt(n)} ${CUR}`;
const today = () => new Date().toLocaleDateString('sv-SE');
const fdate = (d) => new Date(d + 'T00:00').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const fmonth = (m) => new Date(m + '-01T00:00').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 2, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

// Icônes au trait, dessinées pour l'app (grille 24).
// Icônes au trait arrondi (style iOS), 24×24
const ICONS = {
  trash: '<path d="M4.5 7h15M10 11v5.5M14 11v5.5M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2"/>',
  chat: '<path d="M5 18.5V6.5A2.5 2.5 0 017.5 4h9A2.5 2.5 0 0119 6.5v7a2.5 2.5 0 01-2.5 2.5H9l-4 3.5z"/><path d="M9 9h6M9 12.5h4"/>',
  bag: '<path d="M5 8h14l-1 11.5a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 016 19.5z"/><path d="M9 8V6.5a3 3 0 016 0V8"/>',
  sync: '<path d="M20 11a8 8 0 00-14.5-4.5L4 8M4 13a8 8 0 0014.5 4.5L20 16"/><path d="M4 4v4h4M20 20v-4h-4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  edit: '<path d="M4 20h4L18.5 9.5a2.1 2.1 0 00-3-3L5 17v3z"/><path d="M14 8l2 2"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M5 19h14"/>',
  home: '<rect x="3.5" y="12" width="4" height="8" rx="1.5"/><rect x="10" y="7" width="4" height="13" rx="1.5"/><rect x="16.5" y="3.5" width="4" height="16.5" rx="1.5"/>',
  budget: '<path d="M4 8V7a2 2 0 012-2h11.5"/><rect x="3" y="8" width="18" height="12" rx="3"/><circle cx="16.5" cy="14" r="1.2"/>',
  moto: '<circle cx="5.5" cy="16.5" r="3.2"/><circle cx="18.5" cy="16.5" r="3.2"/><path d="M5.5 16.5h5.5l2.5-5.5h3l2 5.5M14.5 6h2.5l1.2 5M8 11h5.5"/>',
  velo: '<circle cx="5.5" cy="16.5" r="3.5"/><circle cx="18.5" cy="16.5" r="3.5"/><path d="M5.5 16.5L9 9h6l3.5 7.5M9 9l3 7.5L15 9M8 6h3M14.5 9l-1-3H16"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 010 6.8M18.5 14.8c1.6.8 2.6 2.6 3 5.2"/>',
  out: '<path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3"/><path d="M10 16l-4-4 4-4M6 12h9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M7 7l10 10M17 7L7 17"/>',
  drop: '<path d="M12 3.5s6 6.6 6 10.5a6 6 0 01-12 0c0-3.9 6-10.5 6-10.5z"/>',
  next: '<path d="M9.5 6l6 6-6 6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z"/>',
};
const LOGO = '<img class="logo" src="logo.png" alt="">';
const icon = (k) => `<svg class="i" viewBox="0 0 24 24">${ICONS[k]}</svg>`;

// Thème : choix mémorisé (clair/sombre), sinon celui du système.
const darkNow = () => (document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
const themeBtn = () => `<button class="icon theme-btn" data-theme-toggle aria-label="Mode clair / sombre">${icon(darkNow() ? 'sun' : 'moon')}</button>`;
try { if (localStorage.theme) document.documentElement.dataset.theme = localStorage.theme; } catch {}
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-theme-toggle]')) return;
  const t = darkNow() ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  try { localStorage.theme = t; } catch {}
  render();
});

const state = { token: localStorage.token, user: JSON.parse(localStorage.user || 'null'), tab: 'home', month: today().slice(0, 7) };

// Cache des lectures : l'écran s'affiche tout de suite avec la dernière réponse connue,
// puis se met à jour en arrière-plan si les données ont changé. Toute écriture vide le cache.
const cache = new Map();
let rerender;
async function api(path, opts = {}) {
  const get = !opts.method && !opts.body;
  if (!get) cache.clear();
  const hit = get && cache.get(path);
  if (hit) {
    if (Date.now() - hit.t > 3000 && !hit.p) hit.p = fetchApi(path, opts).then((d) => {
      const changed = JSON.stringify(d) !== hit.s;
      cache.set(path, { d, s: JSON.stringify(d), t: Date.now() });
      // pas de rafraîchissement pendant une saisie
      if (changed && !$('#app').contains(document.activeElement)) clearTimeout(rerender), (rerender = setTimeout(render, 50));
    }).catch(() => { hit.p = null; });
    return structuredClone(hit.d);
  }
  const d = await fetchApi(path, opts);
  if (get) cache.set(path, { d, s: JSON.stringify(d), t: Date.now() });
  return get ? structuredClone(d) : d;
}
async function fetchApi(path, opts) {
  const r = await fetch('/api' + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (state.token || '') },
    body: opts.body && JSON.stringify(opts.body),
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && state.token) { logout(); throw new Error('Session expirée'); }
  if (!r.ok) throw new Error(data.error || 'Erreur');
  return data;
}
function toast(m) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), 2200); }
const safe = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };
const formData = (f) => Object.fromEntries(new FormData(f));

function sheet(html, onSubmit) {
  const s = $('#sheet'); $('.sheet-body', s).innerHTML = html; s.hidden = false;
  s.onclick = (e) => { if (e.target === s) closeSheet(); };
  const f = $('form', s);
  if (f && onSubmit) f.onsubmit = safe(async (e) => { e.preventDefault(); await onSubmit(formData(f), f); });
  $('input', s)?.focus();
}
// Popup de confirmation maison (remplace confirm() du navigateur). Résout true si on valide.
// detail : { label, amount } de la ligne concernée, affiché dans la popup (on voit ce qu'on supprime)
// Une popup à la fois : les suivantes attendent (sinon « Redémarrer » pouvait être écrasée par « Rappels »).
let askQ = Promise.resolve();
function ask(...a) { const p = askQ.then(() => askNow(...a)); askQ = p.catch(() => { }); return p; }
function askNow(title, text = '', ok = 'Supprimer', danger = true, ic = danger ? 'trash' : 'out', detail = null) {
  const d = $('#dialog');
  d.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t">
    <div class="dlg-ic ${danger ? 'bad' : ''}">${icon(ic)}</div>
    <h3 id="dlg-t">${esc(title)}</h3>${detail ? `<div class="dlg-item"><span>${esc(detail.label || '—')}</span><b>${esc(detail.amount || '')}</b></div>` : ''}${text ? `<p>${esc(text)}</p>` : ''}
    <div class="dlg-act"><button class="ghost" data-a="0">Annuler</button><button class="${danger ? 'danger-btn' : 'acc'}" data-a="1">${esc(ok)}</button></div></div>`;
  d.hidden = false;
  $('[data-a="1"]', d).focus();
  return new Promise((res) => {
    const done = (v) => { d.hidden = true; document.removeEventListener('keydown', key); res(v); };
    const key = (e) => { if (e.key === 'Escape') done(false); };
    document.addEventListener('keydown', key);
    d.onclick = (e) => { const b = e.target.closest('[data-a]'); if (b) done(b.dataset.a === '1'); else if (e.target === d) done(false); };
  });
}
const closeSheet = () => ($('#sheet').hidden = true);
const field = (label, name, attrs = '') => `<div class="fld"><label>${label}</label><input name="${name}" ${attrs}></div>`;
const numField = (label, name, attrs = '') => field(label, name, `type="number" inputmode="numeric" ${attrs}`);
const kpi = (label, value, cls = '') => `<div class="kpi"><small>${label}</small><b class="${cls}">${value}</b></div>`;
const hero = (label, amount, cls = '') => `<div class="hero"><span class="eyebrow">${label}</span><b class="${cls}">${fmt(amount)}<sup>${CUR}</sup></b>`;
const empty = (m) => `<p class="empty">${m}</p>`;

function logout() { api('/logout', { method: 'POST' }).catch(() => {}); localStorage.removeItem('token'); localStorage.removeItem('user'); Object.assign(state, { token: null, user: null, sig: null, pending: null, dtab: 'home' }); render(); }

// ---------- Connexion ----------
async function renderLogin() {
  $('#tabs').hidden = true;
  const { setup } = await api('/status');
  $('#app').innerHTML = `<form class="login">
    <div class="brand">${LOGO}<h1>Mon Revenu</h1></div>
    <div style="position:absolute;top:12px;right:12px">${themeBtn()}</div><p class="eyebrow">${setup ? 'Premier lancement — compte administrateur' : 'Carnet de caisse · connexion'}</p>
    ${setup ? field('Votre nom', 'name', 'required') : ''}
    ${field('Téléphone', 'phone', 'type="tel" inputmode="tel" required autocomplete="username"')}
    ${field(setup ? 'Mot de passe (4 caractères min.)' : 'Code', 'pin', `type="password" required class="${setup ? '' : 'pin'}" autocomplete="current-password"`)}
    <button class="full acc">${setup ? 'Créer le compte' : 'Entrer'}</button>
    ${window.Capacitor ? '' : `<a class="dl-link" href="MonRevenu.apk" download>${icon('download')} Télécharger l’app Android</a>`}</form>`;
  $('form').onsubmit = safe(async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (setup) await api('/setup', { body: d });
    const r = await api('/login', { body: d });
    localStorage.token = r.token; localStorage.user = JSON.stringify(r.user);
    Object.assign(state, { token: r.token, user: r.user, tab: 'home' });
    render();
  });
}

// Code provisoire donné par l'admin : le conducteur choisit le sien avant d'accéder à l'app.
function renderPinChange() {
  $('#tabs').hidden = true;
  $('#app').innerHTML = `<form class="login">
    <div class="brand">${LOGO}<h1>Mon Revenu</h1></div>
    <p class="eyebrow">Bonjour ${esc(state.user.name)} · choisissez votre code</p>
    <p class="mute" style="font-size:13px;margin:0 0 8px">Le code reçu est provisoire. Choisissez un code à 4 chiffres que vous seul connaissez.</p>
    ${field('Nouveau code', 'pin', 'type="password" inputmode="numeric" pattern="\\d{4}" maxlength="4" required class="pin" autocomplete="new-password"')}
    ${field('Confirmer le code', 'pin2', 'type="password" inputmode="numeric" pattern="\\d{4}" maxlength="4" required class="pin" autocomplete="new-password"')}
    <button class="full acc">Enregistrer mon code</button>
    <button type="button" class="ghost full" id="out" style="margin-top:8px">Se déconnecter</button></form>`;
  $('#out').onclick = logout;
  $('form').onsubmit = safe(async (e) => {
    e.preventDefault();
    const d = formData(e.target);
    if (d.pin !== d.pin2) return toast('Les deux codes ne sont pas identiques');
    await api('/pin', { body: { pin: d.pin } });
    state.user.mustChange = false; localStorage.user = JSON.stringify(state.user);
    toast('Code enregistré'); render();
  });
}

// ---------- Admin ----------
const TABS = [['home', 'home', 'Bilan'], ['coach', 'chat', 'Coach'], ['budget', 'budget', 'Budget'], ['taxis', 'moto', 'Taxis'], ['commerce', 'bag', 'Commerce'], ['drivers', 'users', 'Équipe'], ['app', 'download', 'App']];
// Web large = tableau de bord pro ; APK (Capacitor) ou petit écran = interface mobile.
const isDesk = () => !window.Capacitor && matchMedia('(min-width: 960px)').matches;
function renderTabs() {
  const n = $('#tabs'), desk = isDesk(); n.hidden = false;
  n.innerHTML = (desk ? `<div class="side-brand">${LOGO}<span>Mon Revenu<small>Administration</small></span></div><p class="side-sec">Gestion</p>` : '')
    + TABS.map(([k, i, l]) => `<a href="#" data-t="${k}" class="${state.tab === k ? 'on' : ''}">${icon(i)}${l}${k === 'taxis' && state.notes?.length ? `<i class="nbadge">${state.notes.length}</i>` : ''}</a>`).join('')
    + (desk ? `<div class="side-user"><i class="avatar">${esc(state.user.name.slice(0, 2).toUpperCase())}</i><span>${esc(state.user.name)}<small>Administrateur</small></span>${themeBtn()}<button class="icon" data-out aria-label="Déconnexion">${icon('out')}</button></div>` : '');
  n.onclick = (e) => {
    if (e.target.closest('[data-out]')) { ask('Se déconnecter ?', 'Vous devrez saisir à nouveau votre numéro et votre code.', 'Se déconnecter', false).then((ok) => ok && logout()); return; }
    const a = e.target.closest('a'); if (!a) return; e.preventDefault(); closeSheet(); state.tab = a.dataset.t; render();
  };
}
const monthPicker = () => `<input type="month" class="month" value="${state.month}" onchange="state.month=this.value;render()">`;
const topBar = (title, extra = '') => `<div class="bar"><h1>${title}</h1>${extra}</div>`;
const LEVEL = { ok: ['good', 'Budget sain'], attention: ['warn', 'Dépenses en hausse'], lourd: ['bad', 'Dépenses lourdes'] };

// Jauge : graduations = part du revenu dépensée ; repère orange = où vous devriez être à cette date.
function ticks(spent, income, elapsed, dim, cls) {
  const N = 40, on = income ? Math.min(N, Math.round((spent / income) * N)) : N, mark = Math.min(N - 1, Math.round((elapsed / dim) * N) - 1);
  return `<div class="ticks">${Array.from({ length: N }, (_, i) => `<i class="${i < on ? 'on ' + cls : i === mark ? 'mark' : ''}"></i>`).join('')}</div>`;
}

// Budget du jour : atteint (= 0 restant) ou dépassé
const dayTag = (spent, budget) => !budget || spent < budget ? '' : spent === budget ? '<span class="badge warn">Budget atteint</span>' : `<span class="badge bad">Dépassé de ${money(spent - budget)}</span>`;
// Chiffres qui aident à décider, chacun avec une ligne qui dit d'où il vient
const mkpi = (label, value, sub = '', cls = '') => `<div class="kpi"><small>${label}</small><b class="${cls}">${value}</b>${sub ? `<span class="sub">${sub}</span>` : ''}</div>`;
const plusDays = (d, n) => { const x = new Date(d + 'T00:00'); x.setDate(x.getDate() + n); return x.toLocaleDateString('sv-SE'); };
const decisionKpis = (h, d) => [
  mkpi('Revenu', money(h.income), d.since ? `depuis le ${fdate(d.since)}` : 'ce mois'),
  mkpi('Fixes à payer', money(h.fixedUnpaid), `payé ${money(h.fixedPaid)} sur ${money(h.fixedTotal)}`, h.fixedUnpaid ? 'warn' : 'good'),
  mkpi('Dépenses courantes', money(h.varSpent), h.dailyBudget ? (h.paceGap === 0 ? 'pile dans le budget prévu' : h.paceGap > 0 ? `${money(h.paceGap)} sous le budget prévu` : `${money(-h.paceGap)} au-dessus du budget prévu`) : '', h.paceGap < 0 ? 'bad' : ''),
  todayLeftKpi(h),
  mkpi('Épargne fin de mois', money(h.endSaving), h.remainingDays || h.dailyBudget ? `si ${money(h.dailyBudget)} / jour jusqu’au ${h.dim}` : 'à la fin du mois', h.endSaving < 0 ? 'bad' : 'good'),
  h.daysCovered != null ? mkpi('Votre argent tient', `${fmt(h.daysCovered)} jours`, `jusqu’au ${fdate(plusDays(today(), h.daysCovered))} à ${money(h.dailyBudget)} / jour`, 'acc-t') : mkpi('Votre argent tient', '—', 'choisissez un budget du jour'),
].join('');
// Épargne d'un mois normal si la situation reste la même : revenus mensuels + taxis attendus − fixes − budget du jour × 30
const savingPlan = (d) => {
  const h = d.health, monthly = d.sources.filter((x) => !x.once).reduce((t, x) => t + x.amount, 0);
  const taxis = Math.round((d.fleet.weekly * 52) / 12), daily = h.dailyBudget * 30, save = monthly + taxis - h.fixedTotal - daily;
  const line = (l, v, sub = '', cls = '') => `<div class="row"><div class="grow">${l}${sub ? `<small>${sub}</small>` : ''}</div><span class="num ${cls}">${v}</span></div>`;
  return `<div class="plan"><div class="plan-head"><div><h2>Épargne par mois</h2><small class="mute">si votre situation reste comme aujourd’hui</small></div>
      <b class="${save < 0 ? 'bad' : 'good'}">${money(save)}</b></div>
    ${line('Revenus mensuels', '+' + money(monthly), d.sources.filter((x) => !x.once).map((x) => esc(x.source)).join(', ') || 'aucun revenu mensuel', 'good')}
    ${line('Taxis attendus', '+' + money(taxis), `${money(d.fleet.weekly)} / semaine × 52 ÷ 12`, 'good')}
    ${line('Dépenses fixes', '−' + money(h.fixedTotal), '', 'bad')}
    ${line('Dépenses du jour', '−' + money(daily), `${money(h.dailyBudget)} / jour × 30`, 'bad')}
    <div class="plan-foot"><span>Fin de ce mois</span><b class="${h.endSaving < 0 ? 'bad' : ''}">${money(h.endSaving)}</b><span>Sur un an</span><b class="${save < 0 ? 'bad' : ''}">${money(save * 12)}</b></div>
    <small class="mute">${monthly + taxis > 0 ? `Vous gardez ${Math.round((save / (monthly + taxis)) * 100)} % de ce qui entre chaque mois.` : ''} Ventes du commerce et rentrées ponctuelles non comptées.</small></div>`;
};
const todayLeftKpi = (h) => { const sub = `dépensé ${money(h.todaySpent)} sur ${money(h.dailyBudget)}`; return h.dailyBudget && h.todaySpent >= h.dailyBudget
  ? mkpi(h.todaySpent > h.dailyBudget ? 'Budget du jour dépassé' : 'Budget du jour atteint', h.todaySpent > h.dailyBudget ? '+' + money(h.todaySpent - h.dailyBudget) : money(0), sub, h.todaySpent > h.dailyBudget ? 'bad' : 'warn')
  : mkpi('Reste aujourd’hui', money(h.dailyBudget - h.todaySpent), sub, 'good'); };
// Catégories d'une dépense courante (null = besoin) ; imprévu et épargne sont hors budget du jour
const CATS = [['besoin', 'Besoin'], ['plaisir', 'Plaisir (resto, sortie…)'], ['imprevu', 'Imprévu'], ['epargne', 'Épargne (mis de côté)']];
const ONEOFF = ['imprevu', 'epargne'];
const catSelect = (cur) => `<select name="category" aria-label="Catégorie">${CATS.map(([k, l]) => `<option value="${k}" ${k === (cur || 'besoin') ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
// « Payé sur » : imputer la dépense sur une dépense fixe (carburant au fur et à mesure). Ajout : vide = d'après la description ;
// modification : 0 = la détacher (dépense du jour)
const fixSelect = (cur, edit) => (state.fixed || []).length ? `<select name="fixed_id" aria-label="Payé sur"><option value="${edit ? 0 : ''}">Dépense du jour</option>${state.fixed.map((f) => `<option value="${f.id}" ${f.id == cur ? 'selected' : ''}>Sur la dépense fixe « ${esc(f.label)} »</option>`).join('')}</select>` : '';
const catTag = (c) => c && c !== 'besoin' ? `<small>${CATS.find(([k]) => k === c)?.[1].split(' (')[0]}${ONEOFF.includes(c) ? ' · hors budget du jour' : ''}</small>` : '';
// Vue globale du mois : besoins (fixes compris), plaisirs, imprévus, épargne, et ce qui reste, en % du revenu
const splitBlock = (h) => { const t = h.income || 1, r = (l, v, sub, cls = '') => `<div class="row"><div class="grow">${l}<small>${sub} · ${Math.round((v / t) * 100)} % du revenu</small><span class="bars"><i style="width:${Math.min(100, Math.round((v / t) * 100))}%"></i></span></div><span class="num ${cls}">${money(v)}</span></div>`;
  return `<h2>Où va mon argent</h2>${r('Besoins', h.split.besoin, 'fixes + dépenses courantes')}${r('Plaisirs', h.split.plaisir, 'resto, sorties…', 'warn')}${r('Imprévus', h.split.imprevu, 'réparations, santé…', 'bad')}${r('Épargne', h.split.epargne, 'mis de côté', 'good')}${r('Pas encore dépensé', Math.max(0, h.left), 'disponible', h.left < 0 ? 'bad' : '')}`; };
// Toutes les petites dépenses du jour, additionnées automatiquement.
const todayBlock = (d) => `<div class="today">
  <div class="today-head"><span>Aujourd’hui · ${d.todayItems.filter((e) => !e.envelope).length} dépense${d.todayItems.filter((e) => !e.envelope).length > 1 ? 's' : ''}</span><b class="num ${d.health.todayHeavy ? 'bad' : ''}">${money(d.health.todaySpent)}</b></div>
  ${d.todayItems.map((e) => `<div class="row sub tap" ${eeAttrs(e, today())}><div class="grow">${esc(e.note) || '—'}${e.envelope ? `<small>imputé sur « ${esc(e.envelope)} » · hors budget du jour</small>` : catTag(e.category)}</div><span class="num ${e.envelope || ONEOFF.includes(e.category) ? 'mute' : ''}">${money(e.amount)}</span><button class="del" data-exp="${e.id}" aria-label="Supprimer">${icon('x')}</button></div>`).join('')}
  ${(d.todayIncomes || []).map((i) => `<div class="row sub"><div class="grow">${esc(i.source)}<small>rentrée d’argent</small></div><span class="num good">+${money(i.amount)}</span><button class="del" data-inc="${i.id}" aria-label="Supprimer">${icon('x')}</button></div>`).join('')}
  ${d.health.dailyBudget ? `<small class="mute tap" data-budget>Budget du jour ${money(d.health.dailyBudget)} · ${d.health.todaySpent >= d.health.dailyBudget ? '' : `reste ${money(d.health.dailyBudget - d.health.todaySpent)}`}</small>${dayTag(d.health.todaySpent, d.health.dailyBudget)}` : ''}
</div>`;
function wireToday(d) {
  const f = $('#quick');
  // Dépense / Rentrée d'argent : même saisie, montant + description
  const seg = $('.seg', f.parentNode);
  seg && (seg.onclick = (e) => {
    const b = e.target.closest('[data-mode]'); if (!b) return;
    f.dataset.mode = b.dataset.mode;
    seg.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('on', x === b));
    const inc = b.dataset.mode === 'inc';
    f.note.placeholder = inc ? 'Description (vente, prime, petit travail…)' : 'Description (café, taxi-be, repas…)';
    $('button.full', f).innerHTML = `${icon('plus')} ${inc ? 'Ajouter la rentrée' : 'Ajouter la dépense'}`;
    $('button.full', f).classList.toggle('inc', inc);
    f.category.hidden = inc; if (f.fixed_id) f.fixed_id.hidden = inc;
  });
  f.onsubmit = safe(async (e) => {
    e.preventDefault();
    const x = formData(e.target);
    if (f.dataset.mode === 'inc') {
      await api('/incomes', { body: { once: 1, source: x.note, amount: x.amount, date: x.date || today() } });
      toast(`+${money(x.amount)} ajouté au revenu du mois`);
    } else {
      const date = x.date || today(), r = await api('/expenses', { body: { ...x, date } });
      toast(r.envelope ? `${money(x.amount)} imputé sur « ${r.envelope} » (dépense fixe, hors budget du jour)` : date !== today() ? `+${money(x.amount)} noté le ${fdate(date)}` : `+${money(x.amount)} · total du jour ${money(d.health.todaySpent + Math.round(+x.amount))}`);
    }
    render();
  });
}
// Dépenses fixes du mois : cases à cocher « payé » (cocher crée la dépense, décocher la retire)
// enveloppe hebdo (carburant) : la case ajoute un paiement d'une semaine ; progression payé / prévu
const fixedList = (fixed) => fixed.map((f) => f.per === 'week' ? `<div class="row">
  <button class="chk ${f.paid ? 'on' : ''}" data-fx="${f.id}" data-paid="${f.paid ? 1 : 0}" aria-label="${f.paid ? 'Retirer le dernier paiement' : `Ajouter un paiement de ${money(f.weekly)}`}">${f.paid ? icon('check') : ''}</button>
  <div class="grow tap" data-fe="${f.id}">${esc(f.label)}<small>${money(f.weekly)} / semaine · ${f.payments} paiement${f.payments > 1 ? 's' : ''} ce mois</small><span class="bars env"><i style="width:${Math.min(100, Math.round((f.paidAmount / (f.target || 1)) * 100))}%"></i></span></div>
  <span class="num ${f.paid ? 'mute' : ''}">${money(f.paidAmount)}<small class="mute"> / ${money(f.target)}</small></span></div>` : f.budget ? `<div class="row">
  <button class="chk ${f.paid ? 'on' : ''}" data-fx="${f.id}" data-paid="0" aria-label="Payer le reste (${money(f.left)})">${f.paid ? icon('check') : ''}</button>
  <div class="grow tap" data-fe="${f.id}">${esc(f.label)}<small>${f.left ? `reste ${money(f.left)} ce mois` : f.paidAmount > f.budget ? `dépassé de ${money(f.paidAmount - f.budget)}` : 'budget du mois atteint'} · ${f.payments} dépense${f.payments > 1 ? 's' : ''}</small><span class="bars env"><i style="width:${Math.min(100, Math.round((f.paidAmount / f.budget) * 100))}%"></i></span></div>
  <span class="num ${f.paidAmount > f.budget ? 'bad' : f.paid ? 'mute' : ''}">${money(f.paidAmount)}<small class="mute"> / ${money(f.budget)}</small></span></div>` : `<div class="row">
  <button class="chk ${f.paid ? 'on' : ''}" data-fx="${f.id}" data-paid="${f.paid ? 1 : 0}" aria-label="${f.paid ? 'Marquer non payé' : 'Marquer payé'}">${f.paid ? icon('check') : ''}</button>
  <div class="grow tap" data-fe="${f.id}">${esc(f.label)}<small>${f.paid ? `payé le ${fdate(f.paid_date)}` : f.day ? `prévu le ${f.day}` : 'à payer ce mois'}</small></div>
  <span class="num ${f.paid ? 'mute' : ''}">${money(f.amount)}</span></div>`).join('');
const fixedHead = (h) => `<small class="mute">Payé ${money(h.fixedPaid)} sur ${money(h.fixedTotal)}${h.fixedUnpaid ? ` · reste ${money(h.fixedUnpaid)} à payer (déjà réservé dans « Reste »)` : ' · tout est payé'}</small>`;
// done : après enregistrement (par défaut : fermer et redessiner)
function fixedForm(f = {}, done = () => { closeSheet(); render(); }) {
  sheet(`<form><h1>${f.id ? 'Modifier' : 'Nouvelle dépense fixe'}</h1>
    ${field('Nom', 'label', `required value="${esc(f.label)}" placeholder="Loyer, électricité, internet…"`)}
    <div class="fld"><label>Fréquence</label><select name="per"><option value="month">Par mois (payée une fois)</option><option value="week" ${f.per === 'week' ? 'selected' : ''}>Par semaine (carburant… payée chaque semaine)</option></select></div>
    ${numField('Montant (par mois ou par semaine)', 'amount', `required min="1" value="${f.id ? (f.per === 'week' ? f.weekly : f.amount) : ''}"`)}
    ${numField('Jour du mois (facultatif)', 'day', `min="1" max="31" value="${f.day ?? ''}" placeholder="ex. 5"`)}
    <small class="mute">Elle revient chaque mois à partir de ${fmonth(state.month)}. Les mois d’avant ne changent pas. Par mois : cochez-la quand elle est payée. Par semaine : chaque dépense du jour dont la description commence par son nom (ex. « Carburant moto ») est imputée dessus, hors budget du jour.</small>
    <button class="full">Enregistrer</button>${f.id ? `<button type="button" class="ghost full" id="simF">Payer en dépense simple en ${fmonth(state.month)}</button><button type="button" class="ghost full danger" id="delF">Retirer à partir de ${fmonth(state.month)}</button>` : ''}</form>`,
  async (d) => { await api(f.id ? '/fixed/' + f.id : '/fixed', { method: f.id ? 'PUT' : 'POST', body: { ...d, month: state.month } }); done(); });
  $('#delF') && ($('#delF').onclick = safe(async () => { if (await ask('Retirer cette dépense fixe ?', `Elle ne reviendra plus à partir de ${fmonth(state.month)}. Les mois d’avant et les paiements déjà faits ne changent pas.`, 'Retirer')) { await api(`/fixed/${f.id}?month=${state.month}`, { method: 'DELETE' }); done(); } }));
  // cas particulier : ce mois-ci, payée comme une dépense courante (elle sort des fixes du mois)
  $('#simF') && ($('#simF').onclick = () => sheet(`<form><h1>Dépense simple</h1>
    ${numField('Montant', 'amount', `required min="1" value="${f.amount}"`)}${field('Description', 'note', `value="${esc(f.label)}"`)}
    <small class="mute">« ${esc(f.label)} » ne compte plus comme dépense fixe en ${fmonth(state.month)} : elle passe dans les dépenses du jour. Supprimez cette dépense pour la remettre en fixe. Les autres mois ne changent pas.</small>
    <button class="full">Enregistrer</button></form>`,
  async (d) => { await api(`/fixed/${f.id}/simple`, { body: { ...d, month: state.month } }); toast('Passée en dépense simple ce mois'); done(); }));
}
// Clic sur une case ou une ligne de dépense fixe ; renvoie true si traité
async function onFixed(e, fixed) {
  const c = e.target.closest('[data-fx]'), r = e.target.closest('[data-fe]');
  if (c) { await api(`/fixed/${c.dataset.fx}/pay`, { body: { month: state.month, paid: c.dataset.paid !== '1' } }); render(); return true; }
  if (r) { const f = fixed.find((x) => x.id == r.dataset.fe); fixedForm({ ...f, amount: f.amount }); return true; }
  return false;
}
const dailyFields = (h) => `${numField(`Budget du jour à partir de ${fmonth(state.month)}`, 'daily_budget', `min="0" value="${h.dailyBudgetChosen ? h.dailyBudget : ''}" placeholder="Automatique"`)}
    <small class="mute">Vide = automatique : (revenu − dépenses fixes) ÷ jours du mois${h.dailyBudgetChosen ? '' : `, soit ${money(h.dailyBudget)} ce mois`}. Les mois d’avant gardent leur budget.</small>`;
function budgetForm(h) {
  sheet(`<form><h1>Budget du jour</h1>${dailyFields(h)}<button class="full">Enregistrer</button></form>`,
  async (d) => { await api('/settings', { method: 'PUT', body: { ...d, month: state.month } }); closeSheet(); toast('Budget du jour enregistré'); render(); });
}
// Configuration du budget : budget du jour, dépenses fixes, nouveau départ (tout s'applique à partir du mois affiché)
async function budgetConfig() {
  const d = await api('/dashboard?month=' + state.month), h = d.health, done = () => { closeSheet(); render(); };
  sheet(`<div class="vd"><div class="vd-l"><h1>Configuration</h1><small class="mute">Les changements s’appliquent à partir de ${fmonth(state.month)}. Les mois d’avant ne bougent pas.</small>
      <form id="cfgDaily"><h2>Budget du jour</h2>${dailyFields(h)}<button class="full">Enregistrer le budget du jour</button></form>
      <h2>Nouveau départ</h2>
      <div class="row tap" data-restart><div class="grow">${d.since ? `Budget repris le ${fdate(d.since)}` : 'Repartir de zéro ce mois'}<small>ignorer les revenus et dépenses déjà saisis (taxis : historique gardé)</small></div><span class="mute">${icon('next')}</span></div>
    </div><div class="vd-r">
      <div class="sec-head"><div><h2>Dépenses fixes <span>${d.fixed.length}</span></h2><small class="mute">Touchez une ligne pour la modifier, la retirer ou la payer en dépense simple.</small></div>
        <div class="sec-act"><button class="acc" id="cfgAddFix">${icon('plus')} Dépense fixe</button></div></div>
      ${d.fixed.map((f) => `<div class="row tap" data-cfe="${f.id}"><div class="grow">${esc(f.label)}<small>${f.per === 'week' ? `${money(f.weekly)} / semaine · ${money(f.target)} prévus ce mois` : f.day ? `le ${f.day} du mois` : 'jour libre'}${f.paid ? ' · payée ce mois' : ''}</small></div><span class="num">${money(f.per === 'week' ? f.weekly : f.amount)}${f.per === 'week' ? '<small class="mute"> /sem.</small>' : ''}</span><span class="mute">${icon('next')}</span></div>`).join('') || empty('Aucune dépense fixe.')}
      <div class="row"><div class="grow">Total par mois</div><b class="num">${money(h.fixedTotal)}</b></div>
    </div></div>`);
  $('#cfgDaily').onsubmit = safe(async (e) => { e.preventDefault(); await api('/settings', { method: 'PUT', body: { ...formData(e.target), month: state.month } }); toast('Budget du jour enregistré'); done(); });
  $('#cfgAddFix').onclick = () => fixedForm({}, done);
  $('.sheet-body').onclick = (e) => {
    const r = e.target.closest('[data-cfe]'); if (r) return fixedForm(d.fixed.find((x) => x.id == r.dataset.cfe), done);
    if (e.target.closest('[data-restart]')) restartForm(d.since);
  };
}
// Nouveau départ : le budget du mois repart de cette date (taxis, entretiens et commerce gardent leur historique)
function restartForm(since) {
  sheet(`<form><h1>Nouveau départ</h1>
    ${field('Commencer le budget le', 'date', `type="date" required max="${today()}" value="${since || today()}"`)}
    <small class="mute">Dans ce mois, les revenus et dépenses d’avant cette date ne comptent plus (les revenus mensuels déjà saisis non plus : ajoutez le nouveau salaire). Les dépenses fixes repassent « à payer » : cochez-les quand vous les payez. Les mois précédents restent consultables. Taxis, vidanges et versements ne changent pas.</small>
    <button class="full">Commencer</button>${since ? '<button type="button" class="ghost full danger" id="delStart">Annuler le nouveau départ</button>' : ''}</form>`,
  async (d) => { await api('/budget-start', { method: 'PUT', body: d }); closeSheet(); toast('Nouveau départ enregistré'); render(); });
  $('#delStart') && ($('#delStart').onclick = safe(async () => { if (await ask('Annuler le nouveau départ ?', 'Les anciens revenus et dépenses du mois seront de nouveau comptés.', 'Annuler le départ')) { await api('/budget-start', { method: 'PUT', body: { date: '', month: since.slice(0, 7) } }); closeSheet(); render(); } }));
}

// Modifier / supprimer une dépense (montant, description, date) ; l'imputation carburant est recalculée par le serveur
function expenseForm(x) {
  sheet(`<form><h1>Modifier la dépense</h1>${numField('Montant', 'amount', `required min="1" value="${x.amount}"`)}${field('Description', 'note', `value="${esc(x.note)}" placeholder="Café, taxi-be, repas…"`)}${field('Date', 'date', `type="date" required value="${x.date}"`)}
    ${x.fixed ? '' : `<div class="fld"><label>Catégorie</label>${catSelect(x.category)}</div>${state.fixed?.length ? `<div class="fld"><label>Payé sur</label>${fixSelect(x.fid, true)}</div>` : ''}`}
    ${x.fixed ? '<small class="mute">Paiement d’une dépense fixe : il reste rattaché à cette fixe.</small>' : '<small class="mute">Une description qui commence par le nom d’une dépense fixe hebdo (ex. « Carburant ») l’impute dessus, hors budget du jour.</small>'}
    <button class="full">Enregistrer</button><button type="button" class="ghost full danger" id="delE">Supprimer la dépense</button></form>`,
  async (d) => { const r = await api('/expenses/' + x.id, { method: 'PUT', body: d }); closeSheet(); toast(r.envelope ? `Modifiée · imputée sur « ${r.envelope} »` : 'Dépense modifiée'); render(); });
  $('#delE').onclick = safe(async () => { if (await ask('Supprimer cette dépense ?', 'Les totaux seront recalculés.', 'Supprimer', true, 'trash', { label: x.note, amount: money(+x.amount) })) { await api('/expenses/' + x.id, { method: 'DELETE' }); closeSheet(); render(); } });
}
// attributs d'une ligne de dépense touchable (data-ee) : ouvre expenseForm
const eeAttrs = (e, date = e.date) => `data-ee="${e.id}" data-amt="${e.amount}" data-note="${esc(e.note || '')}" data-date="${date}" data-cat="${e.category || ''}" data-fid="${e.envelope ? e.fixed_id || '' : ''}"${e.fixed_id && !e.envelope ? ' data-fixed="1"' : ''}`;
const editExp = (e) => { const r = e.target.closest('[data-ee]'); if (!r) return false; const v = r.dataset; expenseForm({ id: v.ee, amount: v.amt, note: v.note, date: v.date, category: v.cat, fid: v.fid, fixed: !!v.fixed }); return true; };

const rowDetail = (el) => { const r = el.closest('.row'); return r ? { label: r.querySelector('.grow')?.childNodes[0]?.textContent?.trim(), amount: r.querySelector('.num')?.textContent?.trim() } : null; };
const delToday = async (e) => {
  const b = e.target.closest('[data-exp],[data-inc]');
  if (!b) return editExp(e);
  if (b.dataset.inc) { if (await ask('Supprimer cette rentrée ?', 'Le revenu du mois sera recalculé.', 'Supprimer', true, 'trash', rowDetail(b))) { await api('/incomes/' + b.dataset.inc, { method: 'DELETE' }); render(); } return true; }
  if (await ask('Supprimer cette dépense ?', 'Le total du jour sera recalculé.', 'Supprimer', true, 'trash', rowDetail(b))) { await api('/expenses/' + b.dataset.exp, { method: 'DELETE' }); render(); }
  return true;
};

async function renderHome() {
  const d = await api('/dashboard?month=' + state.month);
  state.fixed = d.fixed;
  const h = d.health, [lc, lt] = LEVEL[h.level];
  const pct = h.income ? Math.round((h.spent / h.income) * 100) : 100;
  const days = Array.from({ length: h.dim }, (_, i) => `${state.month}-${String(i + 1).padStart(2, '0')}`);
  const max = Math.max(1, h.dailyBudget * 1.15, ...days.map((x) => d.byDay[x] || 0));
  $('#app').innerHTML = `<div class="bar"><span class="eyebrow" style="flex:1">${fmonth(state.month)}</span>${monthPicker()}${themeBtn()}<button class="icon" id="out" aria-label="Déconnexion">${icon('out')}</button></div>
    ${hero('Disponible', h.left, h.left < 0 ? 'bad' : '')}
      <span class="verdict ${lc}">${lt}</span>${h.daysCovered != null ? `<span class="mute">tient ${fmt(h.daysCovered)} jours à ${money(h.dailyBudget)} / jour</span>` : ''}${h.fixedUnpaid ? `<span class="mute">dont ${money(h.fixedUnpaid)} de dépenses fixes encore à payer</span>` : ''}</div>
    <h2>Aujourd’hui</h2>
    <div class="seg"><button type="button" data-mode="exp" class="on">Dépense</button><button type="button" data-mode="inc">Rentrée d’argent</button></div>
    <form class="expq" id="quick" data-mode="exp">
      <input name="amount" type="number" inputmode="numeric" min="1" placeholder="Montant (Ar)" aria-label="Montant" required>
      <input name="note" placeholder="Description (café, taxi-be, repas…)" aria-label="Description" enterkeyhint="done">
      ${catSelect()}${fixSelect()}
      <input name="date" type="date" value="${today()}" max="${today()}" aria-label="Date" required>
      <button class="full">${icon('plus')} Ajouter la dépense</button>
    </form>
    ${todayBlock(d)}
    ${d.fixed.length ? `<h2>Dépenses fixes <span>${d.fixed.filter((f) => !f.paid).length} à payer</span></h2>${fixedHead(h)}${fixedList(d.fixed)}` : ''}
    ${ticks(h.spent, h.income, h.elapsed, h.dim, lc)}
    <div class="scale"><span>${pct}% du revenu dépensé</span><span>jour ${h.elapsed}/${h.dim}</span></div>
    <h2>Le mois</h2>
    <div class="grid">${decisionKpis(h, d)}</div>
    ${splitBlock(h)}
    ${savingPlan(d)}
    ${d.advice.length ? `<h2>À retenir <span>${d.advice.length}</span></h2>${d.advice.map((a) => `<div class="alert ${a.t}">${esc(a.m)}</div>`).join('')}` : ''}
    <h2>Dépenses par jour</h2>
    <div class="chart">${days.map((x) => `<i title="${fdate(x)} : ${money(d.byDay[x])}" class="${(d.byDay[x] || 0) > h.dailyBudget ? 'over' : ''} ${x === today() ? 'today' : ''}" style="height:${((d.byDay[x] || 0) / max) * 100}%"></i>`).join('')}
      <div class="limit" style="bottom:${(h.dailyBudget / max) * 100}%"><span>${fmt(h.dailyBudget)}/j</span></div></div>
    <div class="axis"><span>1</span><span>${Math.ceil(h.dim / 2)}</span><span>${h.dim}</span></div>
    <h2>Taxis <span>${d.fleet.count}</span></h2>
    <div class="grid grid3">${kpi('Encaissé', money(d.taxiIncome))}${kpi('Retards', money(d.fleet.arrears), d.fleet.arrears ? 'bad' : 'good')}${kpi('Attendu / sem.', money(d.fleet.weekly))}</div>
    ${d.ranking.length ? `<h2>Sérieux des conducteurs</h2>${d.ranking.map((r) => `<div class="row"><div class="grow">${esc(r.driver || '—')}<small>${esc(r.name)}</small></div>
      <span class="num ${r.arrears ? 'bad' : 'good'}">${r.arrears ? 'retard ' + money(r.arrears) : 'à jour'}</span>
      <span class="bars"><i style="width:${r.score}%"></i></span><span class="score ${r.score >= 95 ? 'good' : r.score >= 80 ? 'warn' : 'bad'}">${r.score}%</span></div>`).join('')}` : ''}`;
  $('#out').onclick = async () => (await ask('Se déconnecter ?', 'Vous devrez saisir à nouveau votre numéro et votre code.', 'Se déconnecter', false)) && logout();
  wireToday(d);
  $('#app').onclick = safe(async (e) => { if (e.target.closest('[data-budget]')) return budgetForm(h); if (!(await onFixed(e, d.fixed))) await delToday(e); });
}

async function renderHomeDesk() {
  const [d, vs] = await Promise.all([api('/dashboard?month=' + state.month), api('/vehicles')]);
  state.fixed = d.fixed;
  const h = d.health, [lc, lt] = LEVEL[h.level];
  const pct = h.income ? Math.round((h.spent / h.income) * 100) : 100;
  const days = Array.from({ length: h.dim }, (_, i) => `${state.month}-${String(i + 1).padStart(2, '0')}`);
  const max = Math.max(1, h.dailyBudget * 1.15, ...days.map((x) => d.byDay[x] || 0));
  $('#app').innerHTML = `<header class="dhead"><div><span class="eyebrow">${fmonth(state.month)} · jour ${h.elapsed}/${h.dim}</span><h1>Bilan</h1></div>
      <form class="quick" id="quick"><input name="amount" type="number" inputmode="numeric" min="1" placeholder="Montant (Ar)" required><input name="note" placeholder="Description">${catSelect()}${fixSelect()}<input name="date" type="date" value="${today()}" max="${today()}" aria-label="Date" required><button aria-label="Ajouter">${icon('plus')}</button></form>
      ${monthPicker()}</header>
    <div class="strip">
      <div class="kpi big"><small>Disponible</small><b class="${h.left < 0 ? 'bad' : ''}">${money(h.left)}</b><span class="sub">revenu − dépensé − fixes à payer</span><span class="verdict ${lc}">${lt}</span></div>
      ${decisionKpis(h, d)}
    </div>
    <div class="dgrid"><div class="dcol">
      <section class="panel"><h2>Dépenses par jour <span>${money(h.spent)}</span></h2>
        <div class="chart">${days.map((x) => `<i title="${fdate(x)} : ${money(d.byDay[x])}" class="${(d.byDay[x] || 0) > h.dailyBudget ? 'over' : ''} ${x === today() ? 'today' : ''}" style="height:${((d.byDay[x] || 0) / max) * 100}%"></i>`).join('')}
          <div class="limit" style="bottom:${(h.dailyBudget / max) * 100}%"><span>budget ${fmt(h.dailyBudget)}/j</span></div></div>
        <div class="axis">${days.filter((_, i) => i % 5 === 0 || i === h.dim - 1).map((x) => `<span>${+x.slice(8)}</span>`).join('')}</div>
        ${ticks(h.spent, h.income, h.elapsed, h.dim, lc)}
        <div class="scale"><span>${pct}% du revenu dépensé</span><span>repère orange = rythme normal à cette date</span></div>
      </section>
      <section class="panel"><h2>Ce mois</h2>
        <div class="grid g4">${kpi('Épargne', h.savingRate + ' %', h.savingRate < 0 ? 'bad' : '')}${kpi('Aujourd’hui', money(h.todaySpent), h.todayHeavy ? 'bad' : '')}
          ${kpi('Taxis encaissé', money(d.taxiIncome))}${kpi('Retards taxis', money(d.fleet.arrears), d.fleet.arrears ? 'bad' : 'good')}</div>
        ${savingPlan(d)}
        ${splitBlock(h)}
        <h2 style="margin-top:20px">À retenir <span>${d.advice.length}</span></h2>
        <div class="alerts">${d.advice.map((a) => `<div class="alert ${a.t}">${esc(a.m)}</div>`).join('') || empty('Rien à signaler.')}</div>
      </section></div>
      <aside class="panel">${todayBlock(d)}${d.fixed.length ? `<h2>Dépenses fixes <span>${d.fixed.filter((f) => !f.paid).length} à payer</span></h2>${fixedHead(h)}${fixedList(d.fixed)}` : ''}
      </aside>
    </div>
    <section class="panel"><h2>Flotte <span>${d.fleet.count} véhicules · ${money(d.fleet.weekly)} attendus / sem.</span></h2>${taxiTable(vs)}</section>`;
  wireToday(d);
  $('#app').onclick = safe(async (e) => { if (e.target.closest('[data-budget]')) return budgetForm(d.health); if (await onFixed(e, d.fixed)) return; if (await delToday(e)) return; const c = e.target.closest('[data-v]'); if (c) vehicleDetail(vs.find((v) => v.id == c.dataset.v)); });
}

// Budget : résumé en 4 cartes, puis une section à la fois (Revenus | Dépenses fixes | Dépenses du jour)
const BTABS = [['inc', 'Revenus'], ['fix', 'Dépenses fixes'], ['exp', 'Dépenses du jour']];
async function renderBudget() {
  const [inc, exp, d] = await Promise.all([api('/incomes?month=' + state.month), api('/expenses?month=' + state.month), api('/dashboard?month=' + state.month)]);
  const h = d.health, tab = state.btab || 'inc';
  state.fixed = d.fixed;
  const monthly = inc.filter((i) => !i.once), once = inc.filter((i) => i.once);
  const cur = exp.filter((e) => !e.fixed_id), curTotal = cur.reduce((t, x) => t + x.amount, 0);
  const week = new Set(d.fixed.filter((f) => f.per === 'week').map((f) => f.id)), labels = Object.fromEntries(d.fixed.map((f) => [f.id, f.label]));
  // dépenses du jour + celles imputées sur une fixe (carburant au fur et à mesure)
  const envs = Object.fromEntries(exp.filter((x) => x.fixed_id && (x.imputed || week.has(x.fixed_id))).map((x) => [x.fixed_id, labels[x.fixed_id]]));
  const byDay = {};
  for (const e of exp.filter((x) => !x.fixed_id || x.imputed || week.has(x.fixed_id))) (byDay[e.date] ||= []).push(e);
  const incRow = (i) => `<div class="row"><div class="grow">${esc(i.source)}${i.once ? `<small>${fdate(i.date)}</small>` : ''}</div><span class="num good">+${money(i.amount)}</span><button class="del" data-inc="${i.id}" aria-label="Supprimer">${icon('x')}</button></div>`;
  const bodies = {
    inc: `<div class="sec-head"><div><h2>Revenus du mois</h2><small class="mute">Tout ce qui entre ce mois : sources mensuelles, rentrées ponctuelles et versements des taxis.</small></div>
        <div class="sec-act">${d.since || state.month === today().slice(0, 7) ? `<button class="ghost" data-restart>${icon('next')} Nouveau départ</button>` : ''}<button class="ghost" id="addOnce">${icon('plus')} Rentrée ponctuelle</button><button class="acc" id="addInc">${icon('plus')} Revenu mensuel</button></div></div>
      <h3>Chaque mois <span>${money(monthly.reduce((t, x) => t + x.amount, 0))}</span></h3>
      ${monthly.map(incRow).join('') || empty('Salaire, loyer perçu… Ajoutez-les ou reprenez ceux du mois précédent.')}
      ${monthly.length ? '' : '<button class="ghost" id="copyInc">Reprendre le mois précédent</button>'}
      <h3>Rentrées ponctuelles <span>${money(once.reduce((t, x) => t + x.amount, 0))}</span></h3>
      ${once.map(incRow).join('') || empty('Vente, prime, petit travail… comptés une seule fois.')}
      ${d.since ? `<h3>Nouveau départ</h3>
      <div class="row tap" data-restart><div class="grow">${d.since ? `Budget repris le ${fdate(d.since)}` : 'Repartir de zéro ce mois'}<small>${d.since ? 'revenus et dépenses d’avant ignorés · touchez pour changer' : 'ignorer les revenus et dépenses déjà saisis (taxis : historique gardé)'}</small></div><span class="mute">${icon('next')}</span></div>` : ''}
      <h3>Taxis <span>${money(d.taxiIncome)}</span></h3>
      <div class="row"><div class="grow">Versements reçus ce mois<small>ajoutés automatiquement depuis l’onglet Taxis</small></div><span class="num good">+${money(d.taxiIncome)}</span></div>
      ${d.salesIncome || d.health.invest ? `<h3>Commerce <span>${money(d.salesIncome - d.health.invest)}</span></h3>
      <div class="row"><div class="grow">Ventes du mois<small>depuis l’onglet Commerce</small></div><span class="num good">+${money(d.salesIncome)}</span></div>
      ${d.health.invest ? `<div class="row"><div class="grow">Achats de marchandise du mois<small>réservés dans le reste</small></div><span class="num bad">−${money(d.health.invest)}</span></div>` : ''}` : ''}`,
    fix: `<div class="sec-head"><div><h2>Dépenses fixes</h2><small class="mute">Loyer, électricité, internet… saisies une fois, cochées quand elles sont payées.</small></div>
        <div class="sec-act"><button class="acc" id="addFix">${icon('plus')} Dépense fixe</button></div></div>
      ${d.fixed.length ? `<div class="progress"><i style="width:${h.fixedTotal ? Math.round((h.fixedPaid / h.fixedTotal) * 100) : 0}%"></i></div>${fixedHead(h)}<div class="list">${fixedList(d.fixed)}</div>` : empty('Aucune dépense fixe. Ajoutez votre loyer, vos abonnements…')}`,
    exp: `<div class="sec-head"><div><h2>Dépenses du jour</h2><small class="mute">Les petites dépenses courantes, regroupées par jour (hors dépenses fixes).</small></div>
        <div class="sec-act"><button class="acc" id="addExp">${icon('plus')} Dépense</button></div></div>
      <div class="row tap" data-budget><div class="grow">Budget du jour<small>${h.dailyBudgetChosen ? 'montant choisi · touchez pour changer' : 'automatique : (revenu − fixes) ÷ jours du mois · touchez pour choisir'}</small></div><span class="num">${money(h.dailyBudget)}</span><span class="mute">${icon('next')}</span></div>
      ${Object.entries(byDay).map(([day, list]) => { const t = list.filter((x) => !x.fixed_id && !ONEOFF.includes(x.category)).reduce((s, x) => s + x.amount, 0); return `<h3>${fdate(day)} ${dayTag(t, h.dailyBudget)}<span class="${t > h.dailyBudget ? 'bad' : t === h.dailyBudget ? 'warn' : ''}">${money(t)}</span></h3>
        ${list.map((e) => `<div class="row tap" ${eeAttrs({ ...e, envelope: !!envs[e.fixed_id] })}><div class="grow">${esc(e.note) || '—'}${e.skip_fixed ? '<small>à la place de la dépense fixe · supprimer pour la remettre</small>' : ''}${e.fixed_id ? `<small>imputé sur « ${esc(envs[e.fixed_id])} » · dépense fixe, hors budget du jour</small>` : catTag(e.category)}</div><span class="num ${e.fixed_id || ONEOFF.includes(e.category) ? 'mute' : ''}">${money(e.amount)}</span><button class="del" data-exp="${e.id}" aria-label="Supprimer">${icon('x')}</button></div>`).join('')}`; }).join('') || empty('Aucune dépense ce mois.')}`,
  };
  $('#app').innerHTML = `${topBar('Budget', `<button class="ghost" id="cfg">${icon('edit')} Configuration</button>${monthPicker()}`)}
    <div class="sum">
      <div class="sum-c"><span class="sum-i good">${icon('download')}</span><small>Revenu du mois</small><b>${money(h.income)}</b></div>
      <div class="sum-c"><span class="sum-i warn">${icon('check')}</span><small>Dépenses fixes</small><b>${money(h.fixedTotal)}</b><em>${h.fixedUnpaid ? `${money(h.fixedUnpaid)} à payer` : 'tout payé'}</em></div>
      <div class="sum-c"><span class="sum-i acc">${icon('budget')}</span><small>Dépenses courantes</small><b>${money(curTotal)}</b><em>${money(h.dailyBudget)} / jour prévu</em></div>
      <div class="sum-c main"><span class="sum-i">${icon('home')}</span><small>Disponible</small><b class="${h.left < 0 ? 'bad' : ''}">${money(h.left)}</b><em>${h.daysCovered != null ? `tient ${fmt(h.daysCovered)} jours à ${money(h.dailyBudget)} / jour` : 'après fixes à payer'}</em></div>
    </div>
    ${splitBlock(h)}
    ${isDesk() ? `<div class="bgrid">${BTABS.map(([k]) => `<section class="bsec b-${k}">${bodies[k]}</section>`).join('')}</div>` // grand écran : les 3 sections côte à côte
    : `<div class="seg big">${BTABS.map(([k, l]) => `<button type="button" data-bt="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div>
    <section class="bsec">${bodies[tab]}</section>`}`;
  const on = (id, fn) => $(id) && ($(id).onclick = fn);
  on('#addInc', () => sheet(`<form><h1>Revenu mensuel</h1>${field('Source', 'source', 'required placeholder="Salaire, loyer perçu…"')}${numField('Montant par mois', 'amount', 'required min="1"')}<small class="mute">Repris chaque mois avec « Reprendre le mois précédent ».</small><button class="full">Ajouter</button></form>`,
    async (x) => { await api('/incomes', { body: { ...x, month: state.month } }); closeSheet(); render(); }));
  on('#addOnce', () => sheet(`<form><h1>Rentrée ponctuelle</h1>${numField('Montant', 'amount', 'required min="1"')}${field('Description', 'source', 'placeholder="Vente, prime, petit travail…"')}${field('Date', 'date', `type="date" required value="${state.month === today().slice(0, 7) ? today() : state.month + '-01'}"`)}
    <small class="mute">Comptée une seule fois, dans le mois de cette date.</small><button class="full">Ajouter</button></form>`,
    async (x) => { await api('/incomes', { body: { ...x, once: 1 } }); closeSheet(); render(); }));
  on('#copyInc', safe(async () => { const r = await api('/incomes/copy', { body: { from: prevMonth(state.month), to: state.month } }); toast(`${r.copied} source(s) reprise(s)`); render(); }));
  on('#addFix', () => fixedForm());
  on('#cfg', safe(budgetConfig));
  on('#addExp', () => sheet(`<form><h1>Dépense</h1>${numField('Montant', 'amount', 'required min="1"')}${field('Description', 'note', 'placeholder="Café, taxi-be, repas…"')}${field('Date', 'date', `type="date" value="${today()}" required`)}<div class="fld"><label>Catégorie</label>${catSelect()}</div>${state.fixed?.length ? `<div class="fld"><label>Payé sur</label>${fixSelect()}</div>` : ''}<button class="full">Ajouter</button></form>`,
    async (x) => { const r = await api('/expenses', { body: x }); closeSheet(); if (r.envelope) toast(`Imputé sur « ${r.envelope} » (dépense fixe, hors budget du jour)`); render(); }));
  $('#app').onclick = safe(async (e) => {
    const t = e.target.closest('[data-bt]'); if (t) { state.btab = t.dataset.bt; return render(); }
    if (e.target.closest('[data-budget]')) return budgetForm(h);
    if (e.target.closest('[data-restart]')) return restartForm(d.since);
    if (await onFixed(e, d.fixed)) return;
    const b = e.target.closest('[data-inc],[data-exp]');
    if (!b) return editExp(e);
    if (!(await ask(b.dataset.inc ? 'Supprimer ce revenu ?' : 'Supprimer cette dépense ?', 'Le montant sera retiré du budget.', 'Supprimer', true, 'trash', rowDetail(b)))) return;
    await api(b.dataset.inc ? '/incomes/' + b.dataset.inc : '/expenses/' + b.dataset.exp, { method: 'DELETE' });
    render();
  });
}

// Période de la semaine en cours : « 21–27 déc. »
const weekLabel = (s) => s.weeks ? `semaine du ${fdate(s.weekStart)} au ${fdate(s.weekEnd)}` : '';
const statusBadge = (s) => s.balance < 0
  ? `<span class="badge bad">Doit ${money(-s.balance)}</span>${s.arrears > 0 ? `<small class="bad">dont retard ${money(s.arrears)}</small>` : ''}`
  : `<span class="badge good">${s.balance > 0 ? 'Avance ' + money(s.balance) : 'Soldé'}</span>`;
// Historique des semaines non payées (cumulées), la plus ancienne en premier
const unpaidList = (s) => s.unpaidWeeks?.length ? `<h2>Semaines non payées <span>${s.unpaidWeeks.length}</span></h2>${s.unpaidWeeks.map((w) => `<div class="row"><div class="grow">Semaine du ${fdate(w.start)} au ${fdate(w.end)}<small class="${w.current ? 'mute' : 'bad'}">${w.current ? 'semaine en cours' : 'en retard'}${w.left < w.due ? ` · payé ${money(w.due - w.left)} sur ${money(w.due)}` : ''}</small></div><span class="num bad">${money(w.left)}</span></div>`).join('')}` : '';
const oilBadge = (v) => v.status.oil?.due ? '<span class="badge warn">Vidange</span>' : '';
// Photo optionnelle : réduite à 480 px (JPEG) dans le navigateur avant envoi.
const thumb = (src, fallback) => src ? `<img class="ph" src="${esc(src)}" alt="">` : fallback;
const photoField = (label, cur) => `<label>${label} <span class="mute">· optionnel</span></label>
  <div class="photo-in"><span class="ph-prev">${thumb(cur, icon('plus'))}</span><input type="file" accept="image/*"><input type="hidden" name="photo" disabled>
  ${cur ? '<button type="button" class="ghost" data-rm>Retirer</button>' : ''}</div>`;
function wirePhoto() {
  const box = $('.sheet-body .photo-in'); if (!box) return;
  const [file, hid] = box.querySelectorAll('input'), prev = $('.ph-prev', box);
  file.onchange = safe(async () => {
    const f = file.files[0]; if (!f) return;
    const img = await createImageBitmap(f), k = Math.min(1, 480 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    hid.value = c.toDataURL('image/jpeg', 0.8); hid.disabled = false; prev.innerHTML = thumb(hid.value);
  });
  $('[data-rm]', box) && ($('[data-rm]', box).onclick = () => { hid.value = ''; hid.disabled = false; prev.innerHTML = icon('plus'); });
}
const PSTAT = { 1: ['good', 'Confirmé'], 0: ['bad', 'Contesté'] };
const payStat = (p) => { const [c, l] = p.auto_ok ? ['good', 'Accepté auto'] : PSTAT[p.confirmed] || ['mute', 'En attente']; return `<span class="badge ${c}">${l}</span>`; };

const plate = (v) => (v.plate ? `<span class="plate">${esc(v.plate)}</span>` : '');

// Tableau de flotte (desktop) : une ligne par véhicule, montants en Ar.
const taxiTable = (vs) => vs.length ? `<table class="tbl"><thead><tr><th>Véhicule</th><th>Conducteur</th><th class="r">Versement / sem.</th><th class="r">Dû</th><th class="r">Payé</th><th class="r">Reste</th><th class="r">Retard</th><th>Sérieux</th><th>Vidange</th></tr></thead><tbody>
  ${vs.map((v) => { const s = v.status, o = s.oil; return `<tr class="tap" data-v="${v.id}">
    <td><span class="tcell">${v.photo ? `<img class="ph mini" src="${esc(v.photo)}" alt="">` : icon(v.type)}<b>${esc(v.name)}</b>${plate(v)}</span></td><td>${esc(v.driver_name || '—')}</td>
    <td class="r num">${fmt(v.weekly_amount)}</td><td class="r num">${fmt(s.due)}</td><td class="r num good">${fmt(s.paid)}</td>
    <td class="r num ${s.balance < 0 ? 'bad' : 'good'}">${s.balance < 0 ? fmt(-s.balance) : s.balance > 0 ? '+' + fmt(s.balance) : 'soldé'}</td>
    <td class="r num ${s.arrears ? 'bad' : 'mute'}">${s.arrears ? fmt(s.arrears) : '—'}</td>
    <td><span class="bars"><i style="width:${s.score}%"></i></span> <span class="num ${s.score >= 95 ? 'good' : s.score >= 80 ? 'warn' : 'bad'}">${s.score}%</span></td>
    <td>${!o ? '<span class="mute">—</span>' : o.due ? '<span class="badge warn">À faire</span>' : `<span class="num mute">${o.kmLeft != null ? fmt(o.kmLeft) + ' km' : 'OK'}</span>`}</td></tr>`; }).join('')}</tbody></table>` : empty('Aucun taxi. Ajoutez une moto ou un vélo.');

async function renderTaxis() {
  const vs = await api('/vehicles');
  $('#app').innerHTML = `${topBar('Taxis', `<button class="ghost" id="promo">Promotions</button><button class="acc" id="addV">${icon('plus')}Ajouter</button>`)}
    ${isDesk() ? taxiTable(vs) : vs.map((v) => `<div class="taxi" data-v="${v.id}"><div class="ic">${thumb(v.photo, icon(v.type))}</div>
      <div class="grow" style="flex:1;min-width:0"><b>${esc(v.name)}</b>${plate(v)}<br><small class="mute">${esc(v.driver_name || 'Sans conducteur')} · ${money(v.weekly_amount)}/sem.</small></div>
      <div style="text-align:right;display:grid;gap:4px;justify-items:end">${statusBadge(v.status)}${oilBadge(v)}</div></div>`).join('') || empty('Aucun taxi. Ajoutez une moto ou un vélo.')}`;
  $('#addV').onclick = () => vehicleForm();
  $('#promo').onclick = safe(promosSheet);
  $('#app').onclick = (e) => { const c = e.target.closest('[data-v]'); if (c) vehicleDetail(vs.find((v) => v.id == c.dataset.v)); };
}

async function vehicleForm(v = { type: 'moto', start_date: today() }) {
  const drivers = await api('/drivers');
  const moto = v.type === 'moto';
  sheet(`<form><h1>${v.id ? 'Modifier' : 'Nouveau taxi'}</h1>
    ${v.id ? '' : `<div class="fld"><label>Type</label><select name="type" id="vt"><option value="moto">Moto</option><option value="velo">Vélo</option></select></div>`}
    ${field('Nom', 'name', `required value="${esc(v.name)}" placeholder="Moto 1"`)}
    <div class="fld"><label>Conducteur</label><select name="driver_id"><option value="">— Aucun —</option>${drivers.map((d) => `<option value="${d.id}" ${d.id === v.driver_id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
    <div class="grid" style="border:0"><div>${numField('Versement / semaine', 'weekly_amount', `required value="${v.weekly_amount ?? ''}"`)}</div>
      <div>${field('Début du contrat', 'start_date', `type="date" required value="${v.start_date}"`)}</div></div>
    <div id="motoF" ${moto ? '' : 'hidden'}>
      <div class="grid" style="border:0"><div>${field('Immatriculation', 'plate', `value="${esc(v.plate)}"`)}</div><div>${field('Marque / modèle', 'model', `value="${esc(v.model)}"`)}</div>
      </div><h2>Configuration vidange</h2><div class="grid" style="border:0">
      <div>${numField('Vidange tous les (km)', 'oil_interval_km', `value="${v.oil_interval_km ?? 2000}"`)}</div><div><label>Et/ou tous les</label><select name="oil_interval_days">${oilFreq(v.oil_interval_days ?? 30)}</select></div>
      <div>${numField('Km actuel', 'current_km', `value="${v.current_km ?? 0}"`)}</div><div>${numField('Km dernière vidange', 'last_oil_km', `value="${v.last_oil_km ?? 0}"`)}</div>
      <div>${field('Date dernière vidange', 'last_oil_date', `type="date" value="${v.last_oil_date || today()}"`)}</div></div>
    </div>
    ${photoField('Photo du véhicule', v.photo)}
    <button class="full">Enregistrer</button></form>`,
  async (d) => { await api(v.id ? '/vehicles/' + v.id : '/vehicles', { method: v.id ? 'PUT' : 'POST', body: d }); closeSheet(); render(); });
  wirePhoto();
  $('#vt') && ($('#vt').onchange = (e) => ($('#motoF').hidden = e.target.value !== 'moto'));
}

const FREQ = [[0, 'Pas de rappel date'], [14, '2 semaines'], [21, '3 semaines'], [30, '1 mois'], [45, '1 mois ½'], [60, '2 mois'], [90, '3 mois']];
const oilFreq = (cur) => (FREQ.some(([d]) => d === cur) ? FREQ : [...FREQ, [cur, `${cur} jours`]]).map(([d, l]) => `<option value="${d}" ${d === cur ? 'selected' : ''}>${l}</option>`).join('');
const oilDate = (v, o) => o.nextDate ? `<div class="row">${icon('drop')}<div class="grow">Prochaine date <b class="num ${o.daysLeft <= 0 ? 'bad' : o.byDays ? 'warn' : ''}">${fdate(o.nextDate)}</b><small>${o.daysLeft > 0 ? `dans ${o.daysLeft} j` : o.daysLeft === 0 ? 'aujourd’hui' : `dépassée de ${-o.daysLeft} j`} · dernière vidange le ${fdate(v.last_oil_date)}</small></div></div>` : '';

// Carnet d'entretien : qui a payé, partage, effet sur ce que doit le conducteur.
const KIND = { vidange: 'Vidange', piece: 'Pièce', reparation: 'Réparation' };
const SHARE = [[50, 'Moitié-moitié (50/50)'], [100, 'Moi 100 %'], [0, 'Conducteur 100 %']];
const shareLabel = (n) => (SHARE.find(([k]) => k === n) || [, `Moi ${n} %`])[1];
const ownerPart = (m) => Math.round((m.cost * m.owner_share) / 100);
// Ce que l'entretien change entre moi et le conducteur, en clair
function maintEffect(m, v) {
  if (!m.cost) return '';
  if (v && m.date < v.start_date) return '<small class="mute">Avant le début du suivi · déjà réglé</small>';
  const mine = ownerPart(m), his = m.cost - mine;
  if (m.paid_by === 'each') return `<small class="mute">Chacun a payé sa part (moi ${money(mine)}, lui ${money(his)}) · rien à régler</small>`;
  if (m.paid_by === 'driver') {
    if (m.by_driver && m.confirmed !== 1) return m.confirmed === 0 ? '<span class="badge bad">Refusé</span>' : '<span class="badge mute">À valider</span>';
    return mine ? `<small class="good">Il a avancé ma part : ${money(mine)} déduits de ce qu’il doit</small>` : '';
  }
  return his ? `<small class="warn">J’ai avancé sa part : il me doit ${money(his)} en plus</small>` : '';
}
const PAID = { owner: 'garage payé par moi', driver: 'garage payé par le conducteur', each: 'chacun sa part' };
const maintRow = (m, admin, v) => `<div class="row sub"><div class="grow">${KIND[m.kind]}${m.label ? ' · ' + esc(m.label) : ''}<small>${fdate(m.date)} · ${fmt(m.km)} km${m.cost ? ` · ${PAID[m.paid_by]} · ${shareLabel(m.owner_share)}` : ''}${m.by_driver ? ' · déclaré par le conducteur' : ''}</small>${maintEffect(m, v)}</div>
  <span class="num">${m.cost ? money(m.cost) : '—'}</span>${admin && m.by_driver && m.cost && m.confirmed == null ? `<button class="ghost" data-mc="${m.id}" data-ok="1">Valider</button><button class="ghost danger" data-mc="${m.id}" data-ok="0">Refuser</button>` : ''}${admin ? `<button class="del" data-md="${m.id}" aria-label="Supprimer">${icon('x')}</button>` : ''}</div>`;
// Détail du dû : loyer + part conducteur des entretiens ; payé : versements + part propriétaire avancée par le conducteur
const maintNote = (s) => s.maintOwed || s.maintCredit ? `<small class="mute">Versements ${money(s.rent)}${s.maintOwed ? ` + entretien ${money(s.maintOwed)}` : ''} à payer${s.maintCredit ? ` · entretien avancé par le conducteur : −${money(s.maintCredit)}` : ''}</small>` : '';
// Emprunts / prêts avec le conducteur
const LOAN = { emprunt: ['J’ai emprunté', 'good', 'il ne me verse pas cette somme'], remboursement: ['Je l’ai remboursé', 'warn', 'en espèces'], pret: ['Je lui ai prêté', 'warn', 'il me le rendra avec ses versements'] };
const DLOAN = { emprunt: 'Le propriétaire vous a emprunté', remboursement: 'Il vous a remboursé', pret: 'Il vous a prêté' };
const loanRow = (l, admin) => `<div class="row sub"><div class="grow">${admin ? LOAN[l.kind][0] : DLOAN[l.kind]}${l.note ? ' · ' + esc(l.note) : ''}<small>${fdate(l.date)}${admin ? ' · ' + LOAN[l.kind][2] : ''}</small></div>
  <span class="num ${LOAN[l.kind][1]}">${money(l.amount)}</span>${admin ? `<button class="del" data-ld="${l.id}" aria-label="Supprimer">${icon('x')}</button>` : ''}</div>`;
const loanSummary = (s) => s.loanCredit || s.loanOwed ? `<small class="mute">${s.loanCredit > 0 ? `Je lui dois encore jusqu’à ${money(s.loanCredit)} (compté comme versé d’avance)` : ''}${s.loanCredit < 0 ? `Remboursé en trop : ${money(-s.loanCredit)}` : ''}${s.loanOwed ? `${s.loanCredit ? ' · ' : ''}Prêté : ${money(s.loanOwed)} (ajouté à ce qu’il doit)` : ''}</small>` : '';
function loanForm(v, kind, onDone) {
  sheet(`<form><h1>${LOAN[kind][0]}</h1><input type="hidden" name="kind" value="${kind}">
    ${numField('Montant', 'amount', 'required')}${field('Date', 'date', `type="date" value="${today()}"`)}${field('Note (facultatif)', 'note', 'placeholder="Pourquoi ?"')}
    <small class="mute">${{ emprunt: 'Compté comme un versement d’avance : il ne paiera pas cette somme sur ses prochains versements.', remboursement: 'Vous lui rendez de l’argent en espèces : cela réduit son avance.', pret: 'Ajouté à ce qu’il doit, il le rendra avec ses versements.' }[kind]}</small>
    <button class="full">Enregistrer</button></form>`,
  async (d) => { await api(`/vehicles/${v.id}/loans`, { body: d }); toast('Enregistré'); onDone(); });
}
const promoTag = (s) => s.discount ? ` · <b class="good">promo −${s.discount} %</b>` : '';
async function promosSheet() {
  const [ps, vs] = await Promise.all([api('/promos'), api('/vehicles')]);
  sheet(`<form><h1>Promotions</h1><p class="mute" style="font-size:13px;margin:0 0 8px">Remise sur le versement des semaines qui commencent dans la période (ex. fêtes : −50 %).</p>
    <div class="grid" style="border:0"><div>${numField('Remise (%)', 'pct', 'required min="1" max="100" value="50"')}</div>
    <div><label>Véhicule</label><select name="vehicle_id"><option value="">Tous</option>${vs.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select></div>
    <div>${field('Du', 'date_from', `type="date" required value="${today()}"`)}</div><div>${field('Au', 'date_to', 'type="date" required')}</div></div>
    ${field('Note', 'note', 'placeholder="Fêtes de fin d’année"')}
    <button class="full">Ajouter la promotion</button></form>
    <h2>En place <span>${ps.length}</span></h2>
    ${ps.map((p) => `<div class="row sub"><div class="grow">−${p.pct} % · ${esc(p.vehicle_name || 'Tous les véhicules')}<small>du ${fdate(p.date_from)} au ${fdate(p.date_to)}${p.note ? ' · ' + esc(p.note) : ''}</small></div><button class="del" data-pd="${p.id}" aria-label="Supprimer">${icon('x')}</button></div>`).join('') || empty('Aucune promotion.')}`,
  async (d) => { await api('/promos', { body: d }); toast('Promotion ajoutée'); promosSheet(); render(); });
  $('.sheet-body').onclick = safe(async (e) => { const b = e.target.closest('[data-pd]'); if (b && (await ask('Supprimer cette promotion ?', 'Les versements dus seront recalculés.'))) { await api('/promos/' + b.dataset.pd, { method: 'DELETE' }); promosSheet(); render(); } });
}

function maintForm(v, kind, onDone) {
  const moto = v.type === 'moto';
  sheet(`<form><h1>${kind === 'vidange' ? 'Vidange faite' : 'Pièce / réparation'}</h1>
    ${kind === 'vidange' ? '<input type="hidden" name="kind" value="vidange">' : `<div class="fld"><label>Type</label><select name="kind"><option value="piece">Pièce changée</option><option value="reparation">Réparation</option></select></div>
    ${field('Quoi ?', 'label', 'required placeholder="Chaîne, plaquettes, pneu…"')}`}
    ${moto ? numField(kind === 'vidange' ? 'Km du compteur' : 'Km du compteur (facultatif)', 'km', `${kind === 'vidange' ? 'required' : ''} value="${v.current_km || ''}"`) : ''}
    ${numField('Coût', 'cost', 'placeholder="0"')}
    <div class="fld"><label>Partage du coût</label><select name="owner_share">${SHARE.map(([k, l]) => `<option value="${k}" ${k === (kind === 'vidange' ? 50 : 100) ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="fld"><label>Qui a payé le garage ?</label><select name="paid_by">
      <option value="driver">Le conducteur a tout payé (je lui déduis ma part)</option>
      <option value="owner">J’ai tout payé (il me rembourse sa part)</option>
      <option value="each">Chacun a payé sa part directement</option></select></div>
    ${field('Date', 'date', `type="date" value="${today()}"`)}
    <p class="alert" id="mx" hidden></p>
    <button class="full">Enregistrer</button></form>`,
  async (d) => { const r = await api(`/vehicles/${v.id}/maint`, { body: d }); toast(r.nextKm != null && kind === 'vidange' ? `Vidange enregistrée · prochaine à ${fmt(r.nextKm)} km` : 'Entretien enregistré'); onDone(); });
  // explication en direct de l'effet sur le compte du conducteur et sur mes dépenses
  const f = $('.sheet-body form'), out = $('#mx');
  const explain = () => {
    const cost = +f.cost.value || 0, share = +f.owner_share.value, mine = Math.round((cost * share) / 100), his = cost - mine;
    out.hidden = !cost;
    out.textContent = { driver: `Le conducteur a payé ${money(cost)}. Ma part (${money(mine)}) est déduite de ce qu’il doit. Rien dans mes dépenses.`,
      owner: `J’ai payé ${money(cost)} (dans mes dépenses). Sa part (${money(his)}) s’ajoute à ce qu’il me doit.`,
      each: `Chacun a payé sa part : moi ${money(mine)} (dans mes dépenses), lui ${money(his)}. Rien à régler entre nous.` }[f.paid_by.value];
  };
  f.oninput = explain;
}

function vehicleDetail(v) {
  const s = v.status, o = s.oil;
  sheet(`<div class="vd"><div class="vd-l"><div class="bar"><div class="taxi" style="border:0;padding:0;flex:1;cursor:default"><div class="ic">${thumb(v.photo, icon(v.type))}</div><div><h1>${esc(v.name)}${plate(v)}</h1><small class="mute">${v.driver_photo ? `<img class="ph mini" src="${esc(v.driver_photo)}" alt="">` : ''}${esc(v.driver_name || 'Sans conducteur')}${v.model ? ' · ' + esc(v.model) : ''}</small></div></div><button class="ghost" id="edit">Modifier</button></div>
    ${hero(s.balance < 0 ? 'Reste à payer cette semaine' : s.balance > 0 ? 'Avance' : 'Semaine réglée', Math.abs(s.balance), s.balance < 0 ? (s.arrears ? 'bad' : 'warn') : 'good')}
      <span class="mute">${weekLabel(s)} · ${money(v.weekly_amount)}/sem.${promoTag(s)}${s.lastPayment ? ` · dernier versement ${fdate(s.lastPayment)}` : ''}</span></div>
    <div class="grid grid3">${kpi(`Dû · ${s.weeks} sem.`, money(s.due))}${kpi('Payé', money(s.paid), 'good')}${kpi('Retard', s.arrears ? money(s.arrears) : '—', s.arrears ? 'bad' : '')}</div>${maintNote(s)}${unpaidList(s)}
    <form class="quick" id="pay" style="margin-top:12px"><input name="amount" type="number" inputmode="numeric" placeholder="Versement reçu" required><input name="date" type="date" value="${today()}"><button aria-label="Ajouter">${icon('plus')}</button></form>
    <h2>Versements <span>${v.payments.length}</span></h2>${v.payments.map((p) => `<div class="row"><div class="grow">${fdate(p.date)}${p.contest_reason ? `<small class="bad">« ${esc(p.contest_reason)} »</small>` : ''}</div>${payStat(p)}<span class="num">${money(p.amount)}</span>${p.confirmed === 1 ? '' : `<button class="del" data-pe="${p.id}" aria-label="Modifier">${icon('edit')}</button>`}<button class="del" data-p="${p.id}" aria-label="Supprimer">${icon('x')}</button></div>`).join('') || empty('Aucun versement.')}
    </div><div class="vd-r">
    ${o ? `<h2>Vidange ${o.due ? '<span class="warn">à faire</span>' : '<span class="good">OK</span>'}</h2>
      <div class="row">${icon('drop')}<div class="grow">${o.nextKm != null ? `Prochaine vidange à <b class="num">${fmt(o.nextKm)} km</b>` : 'Intervalle de vidange non défini'}<small>${o.kmLeft != null ? (o.kmLeft > 0 ? `encore ${fmt(o.kmLeft)} km` : `dépassée de ${fmt(-o.kmLeft)} km`) + ' · ' : ''}compteur ${fmt(v.current_km)} km · tous les ${fmt(v.oil_interval_km)} km</small></div><button class="ghost" id="km">Km</button></div>${oilDate(v, o)}
` : ''}
    <h2>Entretien <span>${v.maint.length}</span></h2>
    ${v.maint.length ? `<small class="mute">Total ${money(v.maint.reduce((t, m) => t + m.cost, 0))} · ma part ${money(v.maint.reduce((t, m) => t + ownerPart(m), 0))}</small>` : ''}
    <div class="bar">${v.type === 'moto' ? `<button class="ghost" data-mf="vidange">${icon('drop')} Vidange faite</button>` : ''}<button class="ghost" data-mf="piece">${icon('plus')} Pièce / réparation</button></div>
    ${v.maint.map((m) => maintRow(m, true, v)).join('') || empty('Aucun entretien noté.')}
    <h2>Emprunts / prêts <span>${v.loans.length}</span></h2>${loanSummary(s)}
    <div class="bar"><button class="ghost" data-lf="emprunt">J’ai emprunté</button><button class="ghost" data-lf="remboursement">J’ai remboursé</button><button class="ghost" data-lf="pret">Je prête</button></div>
    ${v.loans.map((l) => loanRow(l, true)).join('')}
    <button class="ghost danger" id="delV" style="margin-top:12px">Supprimer ce taxi</button></div></div>`);
  const reload = async () => { const all = await api('/vehicles'); render(); vehicleDetail(all.find((x) => x.id === v.id)); };
  $('#edit').onclick = () => vehicleForm(v);
  $('#pay').onsubmit = safe(async (e) => { e.preventDefault(); await api(`/vehicles/${v.id}/payments`, { body: formData(e.target) }); toast('Versement enregistré'); reload(); });
  $('#km') && ($('#km').onclick = () => sheet(`<form><h1>Kilométrage</h1>${numField('Km compteur', 'current_km', `required value="${v.current_km}"`)}<button class="full">Enregistrer</button></form>`,
    async (d) => { await api('/vehicles/' + v.id, { method: 'PUT', body: d }); reload(); }));
  $('#delV').onclick = safe(async () => { if (!(await ask('Supprimer ce taxi ?', 'Le véhicule, ses versements et son historique de vidange seront effacés.'))) return; await api('/vehicles/' + v.id, { method: 'DELETE' }); closeSheet(); render(); });
  $('.sheet-body').addEventListener('click', safe(async (e) => {
    const b = e.target.closest('[data-p],[data-pe],[data-mf],[data-md],[data-mc],[data-lf],[data-ld]'); if (!b) return;
    if (b.dataset.lf) return loanForm(v, b.dataset.lf, reload);
    if (b.dataset.ld) { if (await ask('Supprimer cette ligne ?', 'Le reste à payer sera recalculé.')) { await api('/loans/' + b.dataset.ld, { method: 'DELETE' }); reload(); } return; }
    if (b.dataset.pe) {
      const p = v.payments.find((x) => x.id == b.dataset.pe);
      return sheet(`<form><h1>Modifier le versement</h1>${numField('Montant', 'amount', `required value="${p.amount}"`)}${field('Date', 'date', `type="date" required value="${p.date}"`)}
        <small class="mute">Modifiable tant que le conducteur ne l’a pas confirmé. Il devra le vérifier à nouveau.</small><button class="full">Enregistrer</button></form>`,
      async (d) => { await api('/payments/' + p.id, { method: 'PUT', body: d }); toast('Versement modifié'); reload(); });
    }
    if (b.dataset.mf) return maintForm(v, b.dataset.mf, reload);
    if (b.dataset.mc) { await api(`/maint/${b.dataset.mc}/confirm`, { body: { ok: b.dataset.ok === '1' } }); toast(b.dataset.ok === '1' ? 'Entretien validé' : 'Entretien refusé'); return reload(); }
    if (b.dataset.md) { if (await ask('Supprimer cet entretien ?', 'Sa dépense et son effet sur ce que doit le conducteur seront retirés.')) { await api('/maint/' + b.dataset.md, { method: 'DELETE' }); reload(); } return; }
    if (await ask('Supprimer ce versement ?', 'Le reste à payer sera recalculé.')) { await api('/payments/' + b.dataset.p, { method: 'DELETE' }); reload(); }
  }));
}

async function renderDrivers() {
  const ds = await api('/drivers');
  $('#app').innerHTML = `${topBar('Équipe', `<button class="acc" id="addD">${icon('plus')}Ajouter</button>`)}
    ${ds.map((d) => `<div class="row tap" data-d="${d.id}">${thumb(d.photo, `<i class="avatar">${esc(d.name.slice(0, 2).toUpperCase())}</i>`)}<div class="grow"><b>${esc(d.name)}</b><small class="num">${esc(d.phone)}</small></div><span class="mute">${icon('next')}</span></div>`).join('') || empty('Aucun conducteur.')}
    <p class="mute" style="font-size:12px;margin-top:14px">Chaque conducteur se connecte avec son numéro et son code à 4 chiffres.</p>`;
  const form = (d = {}) => (sheet(`<form><h1>${d.id ? 'Modifier' : 'Nouveau conducteur'}</h1>${field('Nom', 'name', `required value="${esc(d.name)}"`)}${field('Téléphone', 'phone', `type="tel" required value="${esc(d.phone)}"`)}
    ${field(d.id ? 'Nouveau code (vide = inchangé)' : 'Code à 4 chiffres', 'pin', `inputmode="numeric" pattern="\\d{4}" maxlength="4" class="pin" ${d.id ? '' : 'required'}`)}
    ${photoField('Photo du conducteur', d.photo)}
    <button class="full">Enregistrer</button>${d.id ? '<button type="button" class="ghost danger" id="delD" style="margin-top:8px">Supprimer ce conducteur</button>' : ''}</form>`,
  async (x) => { await api(d.id ? '/drivers/' + d.id : '/drivers', { method: d.id ? 'PUT' : 'POST', body: x }); closeSheet(); render(); }), wirePhoto());
  $('#addD').onclick = () => form();
  $('#app').onclick = (e) => {
    const r = e.target.closest('[data-d]'); if (!r) return;
    const d = ds.find((x) => x.id == r.dataset.d); form(d);
    $('#delD').onclick = safe(async () => { if (!(await ask('Supprimer ce conducteur ?', 'Son compte sera supprimé et ses véhicules n’auront plus de conducteur.'))) return; await api('/drivers/' + d.id, { method: 'DELETE' }); closeSheet(); render(); });
  };
}

// ---------- Commerce : achats en Chine (Mon Colis) revendus ici ----------
// État de vente d'un article ; statut de transport sans la mention « fret à confirmer »
const saleState = (it) => (it.left === 0 ? 'vendu' : it.sold ? 'partiel' : 'stock');
const SALE = { stock: ['En stock', ''], partiel: ['En partie vendu', 'warn'], vendu: ['Tout vendu', 'good'] };
const transport = (it) => (it.status || '').split(' · ')[0] || 'Sans statut';
// couleur de la pastille de transport
const trTone = (t) => (/retrait|récupéré/i.test(t) ? 'good' : /douane|retenu/i.test(t) ? 'warn' : /perdu|lost/i.test(t) ? 'bad' : /transit/i.test(t) ? 'blue' : '');
const avgPrice = (it) => (it.sold ? Math.round(it.revenue / it.sold) : 0);
const margin = (it) => (it.cogs ? Math.round((it.profit / it.cogs) * 100) : 0);
async function renderCommerce() {
  const c = await api('/commerce');
  const f = (state.cf ||= { q: '', sale: '', tr: '' });
  const trs = [...new Set(c.items.map(transport))].sort();
  const list = c.items.filter((it) => (!f.q || it.title.toLowerCase().includes(f.q.toLowerCase())) && (!f.sale || saleState(it) === f.sale) && (!f.tr || transport(it) === f.tr));
  const count = (k) => c.items.filter((it) => saleState(it) === k).length;
  const cards = (state.cview ??= localStorage.getItem('cview') || 'list') === 'cards';
  const tags = (it, st) => `<span class="tags"><span class="badge ${SALE[st][1]}">${SALE[st][0]}${st === 'partiel' ? ` ${it.sold}/${it.qty}` : st === 'stock' && it.qty > 1 ? ` · ${it.qty}` : ''}</span><span class="badge ${trTone(transport(it))}">${esc(transport(it))}</span></span>`;
  const img = (it) => it.photo_url ? `<img src="${esc(it.photo_url)}" alt="" loading="lazy">` : icon('bag');
  const profit = (it) => it.sold ? `<b class="${it.profit < 0 ? 'bad' : 'good'}">${it.profit >= 0 ? '+' : ''}${money(it.profit)}</b><small>net · ${margin(it)} %</small>` : '<small class="mute">pas vendu</small>';
  const price = (it) => `Coût ${money(it.unit)} / u${it.sold ? ` · vendu à ${money(avgPrice(it))} / u` : it.sale_price ? ` · prix conseillé ${money(it.sale_price)}` : ''}`;
  $('#app').innerHTML = `${topBar('Commerce', `${c.linked ? `<button class="ghost" id="sync">${icon('sync')} Mon Colis</button>` : ''}<button class="acc" id="addItem">${icon('plus')} Article</button>`)}
    ${c.syncError ? `<p class="alert bad">${esc(c.syncError)}</p>` : ''}
    <div class="sum">
      <div class="sum-c"><span class="sum-i warn">${icon('bag')}</span><small>Investi</small><b>${money(c.invested)}</b><em>${c.recovered} % récupéré</em></div>
      <div class="sum-c"><span class="sum-i good">${icon('download')}</span><small>Ventes</small><b>${money(c.revenue)}</b></div>
      <div class="sum-c"><span class="sum-i acc">${icon('budget')}</span><small>Stock restant</small><b>${money(c.stockValue)}</b><em>au prix d’achat</em></div>
      <div class="sum-c main"><span class="sum-i">${icon('home')}</span><small>Bénéfice net</small><b class="${c.profit < 0 ? 'bad' : ''}">${money(c.profit)}</b><em>ventes − coût des unités vendues</em></div>
    </div>
    <div class="seg big">${[['', `Tous ${c.items.length}`], ['stock', `En stock ${count('stock')}`], ['partiel', `En partie ${count('partiel')}`], ['vendu', `Vendus ${count('vendu')}`]].map(([k, l]) => `<button type="button" data-sf="${k}" class="${f.sale === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="filters"><input type="search" id="cq" placeholder="Rechercher un article" value="${esc(f.q)}" aria-label="Rechercher">
      <select id="ctr" aria-label="Statut de transport"><option value="">Tous les statuts</option>${trs.map((t) => `<option ${t === f.tr ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
    <section class="bsec">
      <div class="sec-head"><div><h2>Articles <span>${list.length}</span></h2><small class="mute">Touchez un article pour noter une vente à son prix.</small></div>
        <div class="seg view">${[['list', 'Liste'], ['cards', 'Cartes']].map(([k, l]) => `<button type="button" data-cv="${k}" class="${state.cview === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      ${!list.length ? '' : cards ? `<div class="cards">${list.map((it) => { const st = saleState(it); return `<div class="pcard tap" data-it="${it.id}"><span class="pc-img">${img(it)}</span>
        <div class="pc-body"><b class="t">${esc(it.title)}</b>${tags(it, st)}<small class="mute">${price(it)}</small><div class="pr">${profit(it)}</div></div></div>`; }).join('')}</div>`
        : list.map((it) => { const st = saleState(it); return `<div class="row tap item" data-it="${it.id}"><span class="pimg">${img(it)}</span>
        <div class="grow"><b class="t">${esc(it.title)}</b>${tags(it, st)}<small>${price(it)}</small></div>
        <div class="pr">${profit(it)}</div></div>`; }).join('')}
        ${list.length ? '' : empty(c.items.length ? 'Aucun article pour ce filtre.' : c.linked ? 'Aucun article. Touchez « Mon Colis » pour importer vos achats.' : 'Aucun article. Ajoutez vos achats avec « + Article ».')}
    </section>
    <p class="mute" style="font-size:12px">Bénéfice net = prix de vente − coût de revient (article + fret + frais) des unités vendues. Dans le budget : achat = dépense du mois d’achat, vente = revenu du mois de la vente.</p>`;
  $('#sync') && ($('#sync').onclick = safe(async () => { toast('Synchronisation…'); const r = await api('/commerce/sync', { method: 'POST' }); toast(`${r.added} nouveau(x), ${r.updated} mis à jour`); render(); }));
  $('#addItem').onclick = () => sheet(`<form><h1>Nouvel article</h1>${field('Nom', 'title', 'required placeholder="Écouteurs, chaussures…"')}
    <div class="grid" style="border:0"><div>${numField('Quantité', 'qty', 'required min="1" value="1"')}</div><div>${numField('Coût total (Ar)', 'cost', 'required min="0"')}</div></div>
    ${numField('Prix de vente prévu / unité (facultatif)', 'sale_price', 'min="0"')}${field('Date d’achat', 'date', `type="date" required value="${today()}"`)}
    <small class="mute">Coût total = achat + transport + frais, pour toutes les unités.</small><button class="full">Ajouter</button></form>`,
    async (d) => { await api('/commerce/items', { body: d }); closeSheet(); render(); });
  // filtres : la recherche ne redessine que la liste (le champ garde le focus)
  $('#cq').oninput = (e) => { f.q = e.target.value; clearTimeout(f.t); f.t = setTimeout(() => { render().then(() => { const i = $('#cq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 250); };
  $('#ctr').onchange = (e) => { f.tr = e.target.value; render(); };
  $('#app').onclick = (e) => {
    const sf = e.target.closest('[data-sf]'); if (sf) { f.sale = sf.dataset.sf; return render(); }
    const cv = e.target.closest('[data-cv]'); if (cv) { state.cview = cv.dataset.cv; try { localStorage.setItem('cview', cv.dataset.cv); } catch { } return render(); }
    const r = e.target.closest('[data-it]'); if (r) itemSheet(c.items.find((x) => x.id == r.dataset.it));
  };
}
function itemSheet(it) {
  const unit = it.qty ? it.cost / it.qty : 0; // coût unitaire exact (it.unit est arrondi pour l'affichage)
  const price = it.sale_price || avgPrice(it) || it.unit;
  sheet(`<div class="vd"><div class="vd-l">${it.photo_url ? `<img class="pbig" src="${esc(it.photo_url)}" alt="">` : ''}<h1>${esc(it.title)}</h1>
    <small class="mute">Acheté le ${fdate(it.bought_at)} · ${esc(transport(it))}${(it.status || '').includes('fret à confirmer') ? ' · fret à confirmer' : ''}</small>
    <div class="grid grid3" style="margin-top:12px">${kpi('Vendus', `${it.sold} / ${it.qty}`)}${kpi('Coût / unité', money(it.unit))}${kpi('Vendu à / unité', it.sold ? money(avgPrice(it)) : '—')}</div>
    <div class="grid" style="margin-top:8px">${kpi('Encaissé', money(it.revenue))}${kpi(`Bénéfice net${it.sold ? ` · ${margin(it)} %` : ''}`, money(it.profit), it.profit < 0 ? 'bad' : 'good')}</div>
    ${it.ext_id ? `<a class="ghost-link" href="https://colis.johnyftr.com/admin/articles" target="_blank" rel="noopener">Voir le suivi dans Mon Colis ${icon('next')}</a>` : ''}
    </div><div class="vd-r">
    ${it.left ? `<form id="sale"><h2>Nouvelle vente</h2><div class="grid" style="border:0"><div>${numField('Quantité', 'qty', `required min="1" max="${it.left}" value="1"`)}</div><div>${numField('Prix de vente / unité', 'price', `required min="0" value="${price}"`)}</div></div>
      ${field('Date', 'date', `type="date" required value="${today()}"`)}<p class="alert" id="sx"></p><button class="full">Enregistrer la vente</button></form>` : '<p class="alert good">Tout est vendu.</p>'}
    <h2>Ventes <span>${it.sales.length}</span></h2>
    ${it.sales.map((x) => { const p = Math.round(x.amount - unit * x.qty); return `<div class="row"><div class="grow">${x.qty} × ${money(Math.round(x.amount / x.qty))}<small>${fdate(x.date)} · bénéfice net <b class="${p < 0 ? 'bad' : 'good'}">${money(p)}</b></small></div><span class="num good">+${money(x.amount)}</span><button class="del" data-sd="${x.id}" aria-label="Supprimer">${icon('x')}</button></div>`; }).join('') || empty('Aucune vente.')}
    <button class="ghost full danger" id="delIt">Retirer cet article</button></div></div>`);
  const f = $('#sale');
  if (f) {
    // aperçu en direct : total encaissé et bénéfice net de cette vente
    const show = () => { const q = +f.qty.value || 0, total = (+f.price.value || 0) * q, p = Math.round(total - unit * q); $('#sx').className = 'alert ' + (p >= 0 ? 'good' : 'bad'); $('#sx').textContent = `Total ${money(total)} · coût ${money(Math.round(unit * q))} · bénéfice net ${money(p)}`; };
    f.oninput = show; show();
    f.onsubmit = safe(async (e) => { e.preventDefault(); const d = formData(f); await api(`/commerce/items/${it.id}/sales`, { body: { qty: d.qty, amount: Math.round((+d.price || 0) * (+d.qty || 0)), date: d.date } }); toast('Vente enregistrée'); closeSheet(); render(); });
  }
  $('#delIt').onclick = safe(async () => { if (await ask('Retirer cet article ?', 'Il disparaît de la liste et du budget. Ses ventes aussi.', 'Retirer')) { await api('/commerce/items/' + it.id, { method: 'DELETE' }); closeSheet(); render(); } });
  $('.sheet-body').onclick = safe(async (e) => { const b = e.target.closest('[data-sd]'); if (b && (await ask('Supprimer cette vente ?', 'Le stock et le bénéfice seront recalculés.'))) { await api('/sales/' + b.dataset.sd, { method: 'DELETE' }); closeSheet(); render(); } });
}

// ---------- Coach : analyse de la situation + chat ----------
const ASK = ['Quelle est ma situation ?', 'Combien je peux épargner par mois ?', 'À quoi dois-je faire attention ?', 'Où va mon argent ?', 'Comment épargner plus ?'];
// texte du coach : échappé, **gras** et retours à la ligne
const richText = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
const loadChat = () => { try { return JSON.parse(localStorage.getItem('coachChat') || '[]'); } catch { return []; } };
const saveChat = (c) => { try { localStorage.setItem('coachChat', JSON.stringify(c.slice(-30))); } catch { } };
async function renderCoach() {
  const a = await api('/coach'), chat = (state.chat ??= loadChat());
  const tone = a.score >= 75 ? 'good' : a.score >= 50 ? 'warn' : 'bad';
  const maxSaved = Math.max(1, ...a.history.map((m) => Math.abs(m.saved)));
  const msgs = () => (chat.length ? chat : [{ role: 'assistant', content: 'Bonjour ! Je suis votre coach budget. Je lis vos revenus, dépenses, fixes et taxis pour vous dire où vous en êtes. Posez-moi une question ou touchez une suggestion.' }])
    .map((m) => `<div class="msg ${m.role === 'user' ? 'me' : 'bot'}"><div>${richText(m.content)}</div>${m.source === 'analyse' ? '<small>réponse calculée sans IA</small>' : ''}</div>`).join('');
  $('#app').innerHTML = `${topBar('Coach', '<span class="mute" style="font-size:13px">analyse mise à jour à chaque ouverture</span>')}
    <div class="coach">
      <div class="coach-l">
        <section class="panel score-card">
          <div class="ring ${tone}" style="--p:${a.score}"><b>${a.score}</b><small>/100</small></div>
          <div><h2>Score discipline</h2><p class="mute">${a.disciplinePct} % des jours dans le budget du jour (${a.trackedDays} j suivis)${a.streak ? ` · série de ${a.streak} j` : ''}, épargne prévue ${a.savingRate} %.</p></div>
        </section>
        <section class="panel"><h2>Votre situation</h2>
          <div class="grid g4">${mkpi('Disponible', money(a.available), 'après fixes à payer')}${mkpi('Fin de ce mois', money(a.endSaving), `si ${money(a.dailyBudget)} / jour`, a.endSaving < 0 ? 'bad' : 'good')}
            ${mkpi('Épargne / mois', money(a.typicalSaving), 'si rien ne change', a.typicalSaving < 0 ? 'bad' : 'good')}${mkpi('L’argent tient', a.daysCovered != null ? `${fmt(a.daysCovered)} j` : '—', a.dailyBudget ? `à ${money(a.dailyBudget)} / jour` : '')}</div>
          ${[...a.alerts, ...a.good].map((x) => `<div class="alert ${x.t}">${esc(x.m)}</div>`).join('') || empty('Rien à signaler.')}
        </section>
        <section class="panel"><h2>Où va l’argent <span>${money(a.varSpent)} ce mois</span></h2>
          ${a.topCategories.map((c) => `<div class="cat"><span>${esc(c.name)}</span><i><b style="width:${c.share}%"></b></i><span class="num">${money(c.total)} · ${c.share} %</span></div>`).join('') || empty('Aucune dépense courante ce mois.')}
          <h2 style="margin-top:18px">Épargne par mois</h2>
          <div class="hist">${a.history.map((m) => `<div class="${m.saved < 0 ? 'neg' : ''} ${m.projected ? 'proj' : ''}" title="${fmonth(m.month)} : ${money(m.saved)}"><i style="height:${Math.round((Math.abs(m.saved) / maxSaved) * 100)}%"></i><small>${fmonth(m.month).slice(0, 4)}</small></div>`).join('') || empty('Pas encore d’historique.')}</div>
          <small class="mute">${a.avgSaving != null ? `Moyenne des mois passés : ${money(a.avgSaving)}. ` : ''}Barre claire = mois en cours (prévision).</small>
        </section>
      </div>
      <section class="panel chat">
        <div class="chat-head"><span class="sum-i acc">${icon('chat')}</span><div><b>Coach budget</b><small class="mute">vos chiffres, expliqués</small></div>${chat.length ? '<button class="ghost" id="chatClear">Effacer</button>' : ''}</div>
        <div class="msgs" id="msgs">${msgs()}</div>
        <div class="chips">${ASK.map((x) => `<button type="button" class="ghost" data-ask="${esc(x)}">${esc(x)}</button>`).join('')}</div>
        <form class="quick" id="chatF"><input name="q" placeholder="Posez une question sur votre budget…" autocomplete="off" required maxlength="500"><button aria-label="Envoyer">${icon('next')}</button></form>
      </section>
    </div>`;
  const box = $('#msgs'), f = $('#chatF');
  box.scrollTop = box.scrollHeight;
  const send = safe(async (text) => {
    if (!text.trim() || f.dataset.busy) return;
    f.dataset.busy = 1; chat.push({ role: 'user', content: text.trim() }); box.innerHTML = msgs() + '<div class="msg bot typing"><div><i></i><i></i><i></i></div></div>'; box.scrollTop = box.scrollHeight;
    try {
      const r = await api('/coach/chat', { body: { messages: chat.map(({ role, content }) => ({ role, content })) } });
      chat.push({ role: 'assistant', content: r.reply, source: r.source });
      if (r.note && !state.aiNote) { state.aiNote = 1; toast(r.note); }
    } catch (e) { chat.pop(); throw e; } finally { delete f.dataset.busy; saveChat(chat); box.innerHTML = msgs(); box.scrollTop = box.scrollHeight; }
  });
  f.onsubmit = (e) => { e.preventDefault(); const t = f.q.value; f.q.value = ''; send(t); };
  $('.chips').onclick = (e) => { const b = e.target.closest('[data-ask]'); if (b) send(b.dataset.ask); };
  $('#chatClear') && ($('#chatClear').onclick = () => { chat.length = 0; saveChat(chat); render(); });
}

// Téléchargement de l'APK Android (pour moi et pour les conducteurs)
const APK = new URL('MonRevenu.apk', location.origin + '/').href;
async function renderApp() {
  const mk = await api('/mcp-key');
  $('#app').innerHTML = `${topBar('Application')}
    <section class="panel-ish">
      <div class="taxi" style="cursor:default;border:0"><div class="ic">${LOGO}</div><div><b>Mon Revenu pour Android</b><br><small class="mute">APK · environ 7 Mo · mises à jour automatiques</small></div></div>
      <a class="full acc btn-dl" href="MonRevenu.apk" download>${icon('download')} Télécharger l’APK</a>
      <h2>Envoyer aux conducteurs</h2>
      <div class="quick"><input value="${APK}" readonly aria-label="Lien de téléchargement"><button id="copy" aria-label="Copier">${navigator.share ? 'Partager' : 'Copier'}</button></div>
      <h2>Installer</h2>
      <ol class="steps">
        <li>Ouvrir le lien sur le téléphone Android et télécharger le fichier.</li>
        <li>Ouvrir <b>MonRevenu.apk</b> et autoriser l’installation depuis cette source.</li>
        <li>Lancer « Mon Revenu », accepter les notifications, se connecter avec son numéro et son code.</li>
      </ol>
      <p class="mute" style="font-size:12px">Pas besoin de réinstaller : l’app télécharge ses mises à jour quand elle est en ligne et propose de redémarrer.</p>
    </section>
    <section class="panel-ish mcp-sec">
      <div class="taxi" style="cursor:default;border:0"><div class="ic">${icon('chat')}</div><div><b>Connecter Claude (MCP)</b><br><small class="mute">Claude lit vos KPI, votre configuration, vos taxis et votre commerce. Lecture seule : il ne peut rien modifier.</small></div></div>
      <div class="row"><div class="grow">Clé d’accès<small>${mk.active ? `active depuis le ${fdate(mk.created)}` : 'aucune clé : Claude ne peut pas se connecter'}</small></div><span class="badge ${mk.active ? 'good' : ''}">${mk.active ? 'Active' : 'Inactive'}</span></div>
      <div class="sec-act" style="margin-top:12px"><button class="acc" id="mcpNew">${mk.active ? 'Nouvelle clé' : 'Générer une clé'}</button>${mk.active ? '<button class="ghost danger" id="mcpOff">Révoquer</button>' : ''}</div>
      <p class="mute" style="font-size:12px">Une nouvelle clé remplace l’ancienne. Révoquer coupe l’accès de Claude immédiatement.</p>
    </section>`;
  const mcpUrl = `${location.origin}/api/mcp`;
  $('#mcpNew').onclick = safe(async () => {
    if (mk.active && !(await ask('Remplacer la clé ?', 'L’ancienne clé ne marchera plus : il faudra mettre la nouvelle dans Claude.', 'Remplacer', false))) return;
    const { key } = await api('/mcp-key', { method: 'POST' });
    const code = `claude mcp add --transport http mon-revenu ${mcpUrl} --header "Authorization: Bearer ${key}"`;
    const desk = JSON.stringify({ mcpServers: { 'mon-revenu': { command: 'npx', args: ['-y', 'mcp-remote', mcpUrl, '--header', 'Authorization:${MR_AUTH}'], env: { MR_AUTH: `Bearer ${key}` } } } }, null, 2);
    sheet(`<h1>Clé Claude créée</h1>
      <p class="alert warn">Copiez-la maintenant : elle ne sera plus jamais affichée. Ne la partagez pas, elle donne accès à vos chiffres.</p>
      <label>Clé</label><div class="quick"><input value="${esc(key)}" readonly aria-label="Clé MCP"><button data-cp="${esc(key)}">Copier</button></div>
      <h2>Claude Code (terminal)</h2><pre class="code">${esc(code)}</pre><button class="ghost" data-cp="${esc(code)}">Copier la commande</button>
      <h2>Claude Desktop</h2><small class="mute">Réglages › Développeur › Modifier la config, puis collez dans claude_desktop_config.json (Node.js requis) :</small><pre class="code">${esc(desk)}</pre><button class="ghost" data-cp="${esc(desk)}">Copier la config</button>
      <button class="full" id="mcpDone" style="margin-top:16px">J’ai copié la clé</button>`);
    $('.sheet-body').onclick = safe(async (e) => { const b = e.target.closest('[data-cp]'); if (b) { await navigator.clipboard.writeText(b.dataset.cp); toast('Copié'); } });
    $('#mcpDone').onclick = () => { closeSheet(); render(); };
  });
  $('#mcpOff') && ($('#mcpOff').onclick = safe(async () => {
    if (!(await ask('Révoquer la clé ?', 'Claude ne pourra plus lire vos données jusqu’à ce que vous génériez une nouvelle clé.', 'Révoquer'))) return;
    await api('/mcp-key', { method: 'DELETE' }); toast('Clé révoquée'); render();
  }));
  $('#copy').onclick = safe(async () => {
    if (navigator.share) return navigator.share({ title: 'Mon Revenu', text: 'Installez l’app Mon Revenu :', url: APK }).catch(() => { });
    await navigator.clipboard.writeText(APK); toast('Lien copié');
  });
}

// ---------- Conducteur ----------
// Accueil : seulement le reste à payer et les versements notés par le propriétaire à confirmer.
// Dettes : prêts et parts d'entretien avancées par le propriétaire. Ma moto : vidange, entretien, historique.
const DTABS = [['home', 'home', 'Accueil'], ['oil', 'drop', 'Vidange'], ['debts', 'budget', 'Dettes'], ['moto', 'moto', 'Mon taxi']];
const sundayOf = (d) => plusDays(d, (7 - new Date(d + 'T00:00').getDay()) % 7);
const dayWord = (d) => d === today() ? 'aujourd’hui' : d === plusDays(today(), -1) ? 'hier' : 'le ' + fdate(d);
const pendingOf = (vs) => vs.flatMap((v) => v.payments.filter((p) => p.confirmed == null));
const payRow = (p) => `<div class="row"><div class="grow">${fdate(p.date)}${p.contest_reason ? `<small class="bad">Contesté : « ${esc(p.contest_reason)} »</small>` : ''}</div>${payStat(p)}<span class="num">${money(p.amount)}</span></div>`;
// Ce que le conducteur doit en plus des versements (prêts, sa part d'entretien) et ce qui est en sa faveur
function debtLines(v) {
  const owe = [], favor = [];
  for (const l of v.loans) (l.kind === 'pret' ? owe : favor).push({ l: DLOAN[l.kind] + (l.note ? ' · ' + l.note : ''), d: l.date, a: l.kind === 'remboursement' ? -l.amount : l.amount });
  for (const m of v.maint) {
    if (!m.cost || m.date < v.start_date) continue;
    const what = KIND[m.kind] + (m.label ? ' · ' + m.label : '');
    if (m.paid_by === 'owner' && m.cost > ownerPart(m)) owe.push({ l: `${what} · votre part (payée par le propriétaire)`, d: m.date, a: m.cost - ownerPart(m) });
    if (m.paid_by === 'driver' && ownerPart(m) && (!m.by_driver || m.confirmed === 1)) favor.push({ l: `${what} · part du propriétaire avancée par vous`, d: m.date, a: ownerPart(m) });
  }
  return { owe, favor };
}
const lineRow = (x, cls) => `<div class="row sub"><div class="grow">${esc(x.l)}<small>${fdate(x.d)}</small></div><span class="num ${cls}">${x.a < 0 ? '−' + money(-x.a) : money(x.a)}</span></div>`;

function driverHome(vs) {
  const pend = pendingOf(vs);
  return `${pend.map((p) => `<div class="notif" data-pid="${p.id}"><div class="grow"><b>Vous avez payé ${money(p.amount)} ${dayWord(p.date)}</b><small>Noté par le propriétaire · sans réponse, accepté automatiquement après le ${fdate(sundayOf(p.noted || p.date))}</small></div>
      <div class="notif-act"><button class="acc" data-cf="${p.id}" data-ok="1">${icon('check')}Confirmer</button><button class="ghost danger" data-cf="${p.id}" data-ok="0">Contester</button></div></div>`).join('')}
    ${(state.notes || []).filter((n) => n.kind === 'oil').map((n) => `<div class="alert ${n.t} tap" data-go="oil">${esc(n.m)} ›</div>`).join('')}
    ${vs.map((v) => { const s = v.status, total = s.weekLeft + s.pastLeft + s.debtLeft; return `<section class="pay-card">
      ${vs.length > 1 ? `<small class="mute">${esc(v.name)}</small>` : ''}
      <div class="pay-big ${s.weekLeft ? 'bad' : 'good'}"><small>${s.weekLeft ? 'Reste à payer cette semaine' : 'Semaine payée'}</small><b>${s.weekLeft ? fmt(s.weekLeft) : icon('check') + ' 0'}<sup>${CUR}</sup></b></div>
      <div class="pay-line good"><span>Déjà payé cette semaine</span><b>${money(s.weekPaid)}</b></div>
      ${s.balance > 0 ? `<div class="pay-line good"><span>Payé d’avance</span><b>${money(s.balance)}</b></div>` : ''}
      ${s.pastLeft ? `<div class="pay-line bad"><span>Semaines précédentes</span><b>${money(s.pastLeft)}</b></div>` : ''}
      ${s.debtLeft ? `<div class="pay-line bad tap" data-go="debts"><span>Dettes à rembourser ›</span><b>${money(s.debtLeft)}</b></div>` : ''}
      ${s.pastLeft || s.debtLeft ? `<div class="pay-line bad total"><span>Total à payer</span><b>${money(total)}</b></div>` : ''}
      <small class="mute">${weekLabel(s)} · ${money(v.weekly_amount)}/sem.${promoTag(s)}</small>
      ${unpaidList(s)}
    </section>`; }).join('') || empty('Aucun véhicule assigné.')}`;
}
function driverDebts(vs) {
  return vs.map((v) => { const s = v.status, { owe, favor } = debtLines(v); return `<section style="margin-bottom:24px">
    ${vs.length > 1 ? `<h2>${esc(v.name)}</h2>` : ''}
    ${hero(s.debtLeft ? 'Dettes à rembourser' : 'Aucune dette à rembourser', s.debtLeft, s.debtLeft ? 'bad' : 'good')}<span class="mute">Remboursées avec vos versements, après les semaines passées.</span></div>
    <h2>Ce que vous devez <span>${owe.length}</span></h2>${owe.map((x) => lineRow(x, 'bad')).join('') || empty('Aucun prêt ni entretien à rembourser.')}
    ${favor.length ? `<h2>En votre faveur <span>${favor.length}</span></h2><small class="mute">Déjà déduit de ce que vous devez.</small>${favor.map((x) => lineRow(x, 'good')).join('')}` : ''}
  </section>`; }).join('') || empty('Aucun véhicule assigné.');
}
function driverMoto(vs) {
  return vs.map((v) => { const s = v.status, o = s.oil; return `<section style="margin-bottom:28px">
    <div class="taxi" style="cursor:default"><div class="ic">${thumb(v.photo, icon(v.type))}</div><div class="grow" style="flex:1"><b>${esc(v.name)}</b>${plate(v)}<br><small class="mute">${money(v.weekly_amount)} / semaine</small></div>${statusBadge(s)}</div>
    <h2>Entretien <span>${v.maint.length}</span></h2>
    <div class="bar"><button class="ghost" data-dm="${v.id}" data-k="piece">${icon('plus')} Pièce / réparation</button></div>
    ${v.maint.map((m) => maintRow(m, false, v)).join('')}
    <h2>Mes versements <span>${v.payments.length}</span></h2>
    <div class="grid grid3">${kpi(`Dû · ${s.weeks} sem.`, money(s.due))}${kpi('Payé', money(s.paid), 'good')}${kpi('Retard', s.arrears ? money(s.arrears) : '—', s.arrears ? 'bad' : '')}</div>${maintNote(s)}${unpaidList(s)}
    ${v.payments.map(payRow).join('') || empty('Aucun versement.')}
  </section>`; }).join('') || empty('Aucun véhicule assigné.');
}
// Vidange (motos) : état en gros, km du compteur à saisir, bouton « vidange faite », historique
function driverOil(vs) {
  const motos = vs.filter((v) => v.status.oil);
  return motos.map((v) => { const o = v.status.oil, late = (o.kmLeft != null && o.kmLeft <= 0) || (o.daysLeft != null && o.daysLeft <= 0);
    const cls = late ? 'bad' : o.due ? 'warn' : 'good', pct = v.oil_interval_km ? Math.min(100, Math.round((o.kmSince / v.oil_interval_km) * 100)) : 0;
    const done = v.maint.filter((m) => m.kind === 'vidange');
    return `<section class="pay-card">
      ${motos.length > 1 ? `<small class="mute">${esc(v.name)}</small>` : ''}
      <div class="pay-big ${cls}"><small>${late ? 'Vidange dépassée' : o.due ? 'Vidange à faire bientôt' : 'Vidange OK'}</small>
        <b>${o.kmLeft == null ? fmt(o.kmSince) : fmt(Math.abs(o.kmLeft))}<sup>km</sup></b></div>
      <small class="mute">${o.kmLeft == null ? 'depuis la dernière vidange' : o.kmLeft > 0 ? 'restants avant la prochaine vidange' : 'de dépassement : faites la vidange'}</small>
      ${v.oil_interval_km ? `<div class="oil-bar ${cls}"><i style="width:${pct}%"></i></div>` : ''}
      ${o.nextKm != null ? `<div class="pay-line"><span>Prochaine vidange</span><b>${fmt(o.nextKm)} km</b></div>` : ''}
      ${o.nextDate ? `<div class="pay-line ${o.daysLeft <= 0 ? 'bad' : o.byDays ? 'warn' : ''}"><span>Au plus tard le</span><b>${fdate(o.nextDate)}</b></div>` : ''}
      <div class="pay-line"><span>Compteur actuel</span><b>${fmt(v.current_km)} km</b></div>
      <label>Km du compteur aujourd’hui</label>
      <form class="quick" data-km="${v.id}"><input name="km" type="number" inputmode="numeric" min="${v.current_km || 0}" placeholder="${fmt(v.current_km)}" required><button>OK</button></form>
      <button class="full acc" data-dm="${v.id}" data-k="vidange">${icon('check')} J’ai fait la vidange</button>
    </section>
    <h2>Vidanges faites <span>${done.length}</span></h2>${done.map((m) => maintRow(m, false, v)).join('') || empty('Aucune vidange notée.')}`; }).join('') || empty('Pas de moto : rien à suivre pour la vidange.');
}
async function renderDriver() {
  const vs = await api('/driver/vehicles'), tab = state.dtab || 'home', n = pendingOf(vs).length;
  state.pending = new Set(pendingOf(vs).map((p) => p.id));
  const t = $('#tabs'); t.hidden = false;
  const oilDue = vs.filter((v) => v.status.oil?.due).length;
  t.innerHTML = DTABS.filter(([k]) => k !== 'oil' || vs.some((v) => v.status.oil)).map(([k, i, l]) => `<a href="#" data-dt="${k}" class="${tab === k ? 'on' : ''}">${icon(i)}${l}${k === 'home' && n ? `<i class="nbadge">${n}</i>` : k === 'oil' && oilDue ? `<i class="nbadge">!</i>` : ''}</a>`).join('');
  t.onclick = (e) => { const a = e.target.closest('[data-dt]'); if (a) { e.preventDefault(); state.dtab = a.dataset.dt; render(); } };
  $('#app').innerHTML = `<div class="bar"><span class="eyebrow" style="flex:1">Bonjour ${esc(state.user.name)}</span><button class="icon" id="sync" aria-label="Synchroniser">${icon('sync')}</button>${themeBtn()}<button class="icon" id="out" aria-label="Déconnexion">${icon('out')}</button></div>
    ${{ home: driverHome, oil: driverOil, debts: driverDebts, moto: driverMoto }[tab](vs)}`;
  $('#out').onclick = logout;
  // si le temps réel n'est pas passé (réseau coupé…) : recharge tout et cherche une mise à jour de l'app
  $('#sync').onclick = safe(async () => { cache.clear(); state.sig = null; await api('/driver/vehicles'); navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => { }); await render(); toast('À jour'); });
  $('#app').onclick = safe(async (e) => {
    const g = e.target.closest('[data-go]'); if (g) { state.dtab = g.dataset.go; return render(); }
    const b = e.target.closest('[data-cf]'); if (!b) return;
    // clic = geste utilisateur : on peut demander la permission des notifications (nouveaux versements app en arrière-plan)
    if (window.Notification?.permission === 'default' && !window.Capacitor) Notification.requestPermission();
    const p = vs.flatMap((v) => v.payments).find((x) => x.id == b.dataset.cf);
    if (b.dataset.ok === '1') { await api(`/driver/payments/${p.id}/confirm`, { body: { ok: true } }); toast('Versement confirmé'); return render(); }
    sheet(`<form><h1>Contester ce versement</h1><div class="dlg-item"><span>${fdate(p.date)}</span><b>${money(p.amount)}</b></div>
      <div class="fld"><label>Pourquoi ?</label><textarea name="reason" required maxlength="200" rows="3" placeholder="Ex. : j’ai versé 25 000 Ar, pas 20 000"></textarea></div>
      <small class="mute">Le propriétaire verra votre raison et pourra corriger le montant.</small><button class="full danger-btn">Contester</button></form>`,
    async (d) => { if (!d.reason.trim()) return toast('Indiquez la raison'); await api(`/driver/payments/${p.id}/confirm`, { body: { ok: false, reason: d.reason } }); closeSheet(); toast('Versement contesté'); render(); });
  });
  document.querySelectorAll('[data-dm]').forEach((b) => (b.onclick = () => {
    const v = vs.find((x) => x.id == b.dataset.dm), oil = b.dataset.k === 'vidange';
    sheet(`<form><h1>${oil ? 'Vidange faite' : 'Pièce / réparation'}</h1><input type="hidden" name="kind" value="${oil ? 'vidange' : 'piece'}">
      ${oil ? '' : field('Quoi ?', 'label', 'required placeholder="Chaîne, plaquettes, pneu…"')}
      ${v.type === 'moto' ? numField(oil ? 'Km du compteur à la vidange' : 'Km du compteur (facultatif)', 'km', `${oil ? 'required min="1"' : ''} value="${v.current_km || ''}"`) : ''}
      ${numField('Ce que j’ai payé (facultatif)', 'cost', 'placeholder="0"')}
      <small class="mute">${oil ? 'La vidange se partage moitié-moitié : la part du propriétaire sera déduite de ce que vous devez, après sa validation.' : 'La part du propriétaire sera déduite de ce que vous devez, après sa validation.'}</small>
      <button class="full">Enregistrer</button></form>`,
      async (d) => { const r = await api('/driver/maint', { body: { ...d, vehicle_id: v.id } }); closeSheet(); toast(oil && r.nextKm != null ? `Vidange notée · prochaine à ${fmt(r.nextKm)} km` : 'Entretien noté'); render(); });
  }));
  document.querySelectorAll('[data-km]').forEach((f) => (f.onsubmit = safe(async (e) => { e.preventDefault(); await api('/driver/km', { body: { vehicle_id: f.dataset.km, km: f.km.value } }); toast('Km mis à jour'); render(); })));
}
// Temps réel côté conducteur : empreinte des données toutes les 4 s (30 s onglet caché). Si elle change, l'écran se recharge
// et chaque nouveau versement à confirmer s'annonce (notification système si l'app est en arrière-plan).
let syncTick = 0;
async function driverSync() {
  if (state.user?.role !== 'driver' || state.user.mustChange || (document.hidden && syncTick++ % 8)) return;
  const { sig } = await fetchApi('/driver/sync', {}).catch(() => ({}));
  if (!sig || sig === state.sig) return;
  const first = !state.sig; state.sig = sig;
  if (first) return;
  cache.clear();
  const before = state.pending || new Set(), vs = await api('/driver/vehicles');
  const fresh = pendingOf(vs).filter((p) => !before.has(p.id));
  if (fresh.length) {
    const title = 'Mon Revenu · versement à confirmer', body = fresh.map((p) => `Vous avez payé ${money(p.amount)} ${dayWord(p.date)}`).join('\n');
    const ln = window.Capacitor?.Plugins?.LocalNotifications;
    if (ln) (await ln.requestPermissions().catch(() => ({}))).display === 'granted' && ln.schedule({ notifications: [{ id: 2, title, body }] }).catch(() => { });
    else if (document.hidden && window.Notification?.permission === 'granted') new Notification(title, { body, icon: 'icon-192.png', tag: 'versement' });
    else toast(fresh.length > 1 ? `${fresh.length} nouveaux versements à confirmer` : body);
  }
  // pas de rechargement pendant une saisie (raison de contestation, km…)
  if ($('#sheet').hidden && !$('#app').contains(document.activeElement)) render(); else state.pending = new Set(pendingOf(vs).map((p) => p.id));
}
setInterval(driverSync, 4000);

// Rappels vidange + versement (admin et conducteur) : popup à l'ouverture quand ils changent,
// notification système si l'onglet est en arrière-plan, notification locale quotidienne dans l'APK.
const store = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { } };
const noteTitle = (n) => `Mon Revenu · ${n} rappel${n > 1 ? 's' : ''}`;
async function apkNotes(notes) {
  const ln = window.Capacitor?.Plugins?.LocalNotifications;
  if (!ln) return;
  // shortcut: contenu figé à la dernière ouverture de l'app ; pour du temps réel app fermée, passer au push serveur (FCM).
  await ln.cancel({ notifications: [{ id: 1 }] }).catch(() => { });
  if (!notes.length || (await ln.requestPermissions()).display !== 'granted') return;
  await ln.schedule({ notifications: [{ id: 1, title: noteTitle(notes.length), body: notes.map((n) => n.m).join('\n'), schedule: { on: { hour: 8, minute: 0 }, allowWhileIdle: true } }] });
}
async function checkNotes() {
  let notes = await api('/notifications').catch(() => null);
  if (!notes) return;
  state.notes = notes;
  apkNotes(notes).catch(() => { });
  const admin = state.user.role === 'admin';
  // conducteur : le reste à payer est déjà sur l'accueil (en temps réel), la popup ne sert qu'à la vidange
  if (!admin) notes = notes.filter((n) => n.kind === 'oil');
  const key = 'notesSeen:' + state.user.id, sig = today() + notes.map((n) => n.m).join('|');
  if (!notes.length || store(key) === sig) return;
  store(key, sig);
  if (!admin && state.dtab === 'oil') return; // déjà sur l'onglet Vidange
  if (document.hidden) {
    if (window.Notification?.permission === 'granted') new Notification(noteTitle(notes.length), { body: notes.map((n) => n.m).join('\n'), icon: 'icon-192.png', tag: 'rappels' });
    return;
  }
  const oilOnly = notes.every((n) => n.kind === 'oil');
  ask(oilOnly ? 'Vidange à prévoir' : 'Rappels', notes.map((n) => n.m).join('\n'), admin ? 'Voir les taxis' : 'Voir la vidange', false, oilOnly ? 'drop' : 'moto').then((ok) => {
    // clic = geste utilisateur : seul moment où le navigateur accepte de demander la permission
    if (window.Notification?.permission === 'default' && !window.Capacitor) Notification.requestPermission();
    if (ok && admin && state.tab !== 'taxis') { state.tab = 'taxis'; render(); }
    if (ok && !admin && state.dtab !== 'oil') { state.dtab = 'oil'; render(); }
  });
}
setInterval(() => state.token && checkNotes().then(() => state.user?.role === 'admin' && renderTabs()), 30 * 60 * 1000);

const render = safe(async () => {
  $('#app').onclick = null;
  if (!state.token) { document.body.classList.remove('desk'); return renderLogin(); }
  if (state.user.mustChange) { document.body.classList.remove('desk'); return renderPinChange(); }
  document.body.classList.toggle('desk', state.user.role === 'admin' && isDesk());
  // rappels et écran chargés en parallèle (pas l'un après l'autre)
  const notes = checkNotes();
  if (state.user.role === 'driver') { await notes; return renderDriver(); }
  renderTabs();
  notes.then(() => state.user && renderTabs());
  await { home: isDesk() ? renderHomeDesk : renderHome, budget: renderBudget, taxis: renderTaxis, commerce: renderCommerce, drivers: renderDrivers, app: renderApp, coach: renderCoach }[state.tab]();
});
matchMedia('(min-width: 960px)').addEventListener('change', render);

// Mises à jour : le service worker télécharge la nouvelle version en ligne, puis on propose de redémarrer.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    // « Plus tard » : redemandé à la prochaine vérification tant que la mise à jour attend
    let asking = false;
    const prompt = (w) => { if (asking) return; asking = true; ask('Mise à jour prête', 'Une nouvelle version de Mon Revenu a été téléchargée. Redémarrez pour l’utiliser.', 'Redémarrer', false, 'next').then((ok) => { asking = false; if (ok) w.postMessage('skip'); }); };
    const waiting = () => reg.waiting && navigator.serviceWorker.controller && prompt(reg.waiting);
    waiting();
    reg.onupdatefound = () => { const w = reg.installing; w.onstatechange = () => w.state === 'installed' && navigator.serviceWorker.controller && prompt(w); };
    const check = () => { waiting(); if (navigator.onLine) reg.update().catch(() => { }); };
    // APK : Capacitor ne signale pas le retour dans l'app (pas de visibilitychange) -> vérif toutes les 5 min + au focus
    setInterval(check, 5 * 60 * 1000);
    addEventListener('online', check);
    addEventListener('focus', check);
    document.addEventListener('visibilitychange', () => !document.hidden && check());
  }).catch(() => { });
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading) { reloading = true; location.reload(); } });
}
render();
