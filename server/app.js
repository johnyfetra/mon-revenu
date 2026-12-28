import express from 'express';
import pg from 'pg';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { vehicleStatus, budgetHealth, ownerPart, commerceStats, CATS } from './calc.js';
import { analyze, fallbackReply, SYSTEM_PROMPT } from './coach.js';
import { mcpRoute } from './mcp.js';

// Postgres (Neon). Les requêtes s'écrivent avec des ? : converties en $1, $2… ici.
pg.types.setTypeParser(20, Number); // sum()/count() en bigint -> nombre JS
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => '$' + ++i); };
const q = async (sql, ...p) => (await pool.query(toPg(sql), p)).rows;
const one = async (sql, ...p) => (await q(sql, ...p))[0];
const run = async (sql, ...p) => (await pool.query(toPg(sql), p)).rowCount;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, role TEXT NOT NULL, name TEXT NOT NULL, phone TEXT UNIQUE NOT NULL, pin_hash TEXT NOT NULL, photo TEXT);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS login_fails (phone TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, until BIGINT NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS incomes (id SERIAL PRIMARY KEY, month TEXT NOT NULL, source TEXT NOT NULL, amount INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS expenses (id SERIAL PRIMARY KEY, date TEXT NOT NULL, amount INTEGER NOT NULL, note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS vehicles (id SERIAL PRIMARY KEY, type TEXT NOT NULL CHECK (type IN ('moto','velo')), name TEXT NOT NULL,
  plate TEXT DEFAULT '', model TEXT DEFAULT '', driver_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  weekly_amount INTEGER NOT NULL DEFAULT 0, start_date TEXT NOT NULL,
  current_km INTEGER DEFAULT 0, last_oil_km INTEGER DEFAULT 0, last_oil_date TEXT, oil_interval_km INTEGER DEFAULT 0, oil_interval_days INTEGER DEFAULT 0, photo TEXT);
CREATE TABLE IF NOT EXISTS payments (id SERIAL PRIMARY KEY, vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE, date TEXT NOT NULL, amount INTEGER NOT NULL, note TEXT DEFAULT '', confirmed INTEGER);
CREATE TABLE IF NOT EXISTS oil_changes (id SERIAL PRIMARY KEY, vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE, date TEXT NOT NULL, km INTEGER NOT NULL, cost INTEGER DEFAULT 0, by_driver INTEGER DEFAULT 0);
-- 1 = code donné par l'admin, le conducteur doit le changer à la prochaine connexion
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change INTEGER DEFAULT 0;
-- Carnet d'entretien (la table des vidanges sert aussi aux pièces et réparations)
ALTER TABLE oil_changes ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'vidange';
ALTER TABLE oil_changes ADD COLUMN IF NOT EXISTS label TEXT DEFAULT '';
ALTER TABLE oil_changes ADD COLUMN IF NOT EXISTS paid_by TEXT DEFAULT 'owner';
ALTER TABLE oil_changes ADD COLUMN IF NOT EXISTS owner_share INTEGER DEFAULT 100;
ALTER TABLE oil_changes ADD COLUMN IF NOT EXISTS confirmed INTEGER;
ALTER TABLE oil_changes ADD COLUMN IF NOT EXISTS expense_id INTEGER;
CREATE INDEX IF NOT EXISTS oil_vehicle ON oil_changes(vehicle_id);
-- Numéros enregistrés en +261… : ramenés au format local 0… (ignoré si ce numéro existe déjà)
UPDATE users u SET phone = '0' || substr(u.phone, 5) WHERE u.phone ~ '^[+]261[0-9]{9}$' AND NOT EXISTS (SELECT 1 FROM users x WHERE x.phone = '0' || substr(u.phone, 5));
-- Emprunts / prêts avec un conducteur, et promotions (remise en % sur le versement, vehicle_id NULL = tous)
CREATE TABLE IF NOT EXISTS loans (id SERIAL PRIMARY KEY, vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE, date TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('emprunt','remboursement','pret')), amount INTEGER NOT NULL, note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS promos (id SERIAL PRIMARY KEY, vehicle_id INTEGER REFERENCES vehicles(id) ON DELETE CASCADE, date_from TEXT NOT NULL, date_to TEXT NOT NULL, pct INTEGER NOT NULL CHECK (pct BETWEEN 1 AND 100), note TEXT DEFAULT '');
-- Réglages (budget du jour…) et dépenses fixes du mois (loyer, électricité…) cochées « payé » chaque mois
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS fixed_expenses (id SERIAL PRIMARY KEY, label TEXT NOT NULL, amount INTEGER NOT NULL, day INTEGER, active INTEGER NOT NULL DEFAULT 1);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS fixed_id INTEGER REFERENCES fixed_expenses(id);
-- Rentrée d'argent ponctuelle (once=1, datée) : comptée dans le revenu du mois, jamais recopiée au mois suivant
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS once INTEGER DEFAULT 0;
ALTER TABLE incomes ADD COLUMN IF NOT EXISTS date TEXT;
-- Commerce : articles achetés (importés de Mon Colis via ext_id, ou saisis à la main) et leurs ventes
CREATE TABLE IF NOT EXISTS stock_items (id SERIAL PRIMARY KEY, ext_id TEXT UNIQUE, title TEXT NOT NULL, qty INTEGER NOT NULL, cost INTEGER NOT NULL,
  sale_price INTEGER, status TEXT, bought_at TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sales (id SERIAL PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE, date TEXT NOT NULL, qty INTEGER NOT NULL, amount INTEGER NOT NULL, note TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS sales_item ON sales(item_id);
-- photo copiée de Mon Colis (photo_v = empreinte : retéléchargée seulement si elle change)
ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS photo BYTEA;
ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS photo_type TEXT;
ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS photo_v TEXT;
-- Dépense fixe valable de since à until (mois inclus, NULL = sans limite) : la changer ne touche pas les mois passés.
-- skip_fixed : dépense simple qui remplace une dépense fixe pour un mois (cas particulier)
ALTER TABLE fixed_expenses ADD COLUMN IF NOT EXISTS since TEXT;
ALTER TABLE fixed_expenses ADD COLUMN IF NOT EXISTS until TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS skip_fixed INTEGER;
-- per = 'week' : enveloppe payée chaque semaine (carburant…) ; amount = montant par semaine, plusieurs paiements par mois
ALTER TABLE fixed_expenses ADD COLUMN IF NOT EXISTS per TEXT DEFAULT 'month';
CREATE INDEX IF NOT EXISTS payments_vehicle ON payments(vehicle_id);
-- raison donnée par le conducteur quand il conteste un versement
ALTER TABLE payments ADD COLUMN IF NOT EXISTS contest_reason TEXT;
-- noted = jour où l'admin a saisi / corrigé le versement ; auto_ok = 1 : accepté automatiquement (pas de réponse du conducteur)
ALTER TABLE payments ADD COLUMN IF NOT EXISTS noted TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS auto_ok INTEGER;
CREATE INDEX IF NOT EXISTS expenses_date ON expenses(date);
-- besoin | plaisir | imprevu | epargne (null = besoin)
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS category TEXT;
-- 1 = dépense du jour imputée sur une fixe d'après sa description (carburant au fur et à mesure), pas un paiement coché
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS imputed INTEGER;
`;
// Une fois par démarrage (chaque instance serverless) ; IF NOT EXISTS = sans effet si déjà fait.
let ready;
const init = () => (ready ??= pool.query(SCHEMA).catch((e) => { ready = null; throw e; }));

const hash = (pin, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`;
const verify = (pin, stored) => {
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pin, salt, 32));
};
// YYYY-MM-DD à l'heure de Madagascar (le serveur Vercel tourne en UTC)
const TZ = process.env.APP_TZ || 'Indian/Antananarivo';
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: TZ });
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const isMonth = (s) => /^\d{4}-\d{2}$/.test(s);
const prevMonth = (m) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 2, 1)); return d.toISOString().slice(0, 7); };
const monthOf = (b) => (isMonth(b?.month) ? b.month : today().slice(0, 7));
const fm = (n) => `${Math.round(n).toLocaleString('fr-FR').replace(/\u202f/g, '\u00a0')} Ar`;
// Numéro saisi « 034 12 345 67 », « 034-12-345-67 » ou « +261 34 12 345 67 » = 0341234567
const cleanPhone = (p) => String(p || '').replace(/[\s.\-()]/g, '').replace(/^(\+|00)?261(?=\d{9}$)/, '0');
// Photo optionnelle : image déjà réduite côté client, stockée en data URL (~50 Ko). '' = supprimer.
const cleanPhoto = (p) => (p === '' ? '' : typeof p === 'string' && p.length < 400_000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(p) ? p : undefined);
const int = (v) => (Number.isFinite(+v) ? Math.round(+v) : NaN);

const app = express();
app.use(express.json({ limit: '1mb' }));
// Version = empreinte des fichiers de public/ : un déploiement qui change un fichier déclenche la mise à jour des apps.
const VERSION = (() => {
  const h = crypto.createHash('sha1');
  // chemins écrits en dur : un chemin de dossier ferait embarquer tout public/ (dont l'APK de 7 Mo) dans la fonction Vercel
  for (const u of [new URL('../public/index.html', import.meta.url), new URL('../public/app.js', import.meta.url), new URL('../public/style.css', import.meta.url), new URL('../public/manifest.json', import.meta.url)])
    h.update(fs.readFileSync(u));
  return h.digest('hex').slice(0, 10);
})();
const SW = fs.readFileSync(new URL('./sw.js', import.meta.url), 'utf8').replaceAll('__VERSION__', VERSION);
app.get('/sw.js', (_, res) => res.set({ 'content-type': 'text/javascript', 'cache-control': 'no-cache' }).send(SW));
app.get('/api/version', (_, res) => res.json({ version: VERSION }));
app.use('/api', async (_req, _res, next) => { await init(); next(); });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

// --- Auth ---
// Un PIN à 4 chiffres se devine vite : blocage 15 min après 5 échecs par numéro.
// Compteur en base : partagé entre les instances serverless.
app.get('/api/status', async (_, res) => res.json({ setup: !(await one("SELECT 1 FROM users WHERE role='admin'")) }));

app.post('/api/setup', async (req, res) => {
  if (await one("SELECT 1 FROM users WHERE role='admin'")) return bad(res, 'Déjà configuré', 403);
  const { name, phone, pin } = req.body;
  if (!name || !cleanPhone(phone) || !pin || String(pin).length < 4) return bad(res, 'Nom, numéro et mot de passe (4+ caractères) requis');
  await run("INSERT INTO users (role,name,phone,pin_hash) VALUES ('admin',?,?,?)", name, cleanPhone(phone), hash(String(pin)));
  res.json({ ok: true });
});

app.post('/api/login', async (req, res) => {
  const phone = cleanPhone(req.body.phone);
  const f = await one('SELECT n, until FROM login_fails WHERE phone=?', phone);
  if (f && f.until > Date.now()) return bad(res, 'Trop d’essais. Réessayez dans 15 min.', 429);
  const u = await one('SELECT * FROM users WHERE phone=?', phone);
  if (!u || !verify(String(req.body.pin || ''), u.pin_hash)) {
    const n = (f?.n || 0) + 1;
    await run('INSERT INTO login_fails (phone,n,until) VALUES (?,?,?) ON CONFLICT (phone) DO UPDATE SET n=excluded.n, until=excluded.until',
      phone, n >= 5 ? 0 : n, n >= 5 ? Date.now() + 15 * 60000 : 0);
    return bad(res, 'Numéro ou code incorrect', 401);
  }
  await run('DELETE FROM login_fails WHERE phone=?', phone);
  const token = crypto.randomBytes(32).toString('hex');
  await run('INSERT INTO sessions (token,user_id) VALUES (?,?)', token, u.id);
  res.json({ token, user: { id: u.id, role: u.role, name: u.name, mustChange: !!u.must_change } });
});

const auth = (role) => async (req, res, next) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const u = token && (await one('SELECT u.id,u.role,u.name,u.phone,u.must_change FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?', token));
  if (!u) return bad(res, 'Non connecté', 401);
  // code provisoire : rien d'autre n'est accessible avant de l'avoir changé
  if (u.must_change && !['/api/pin', '/api/me', '/api/logout'].includes(req.originalUrl)) return bad(res, 'Changez d’abord votre code', 403);
  if (role && u.role !== role) return bad(res, 'Interdit', 403);
  req.user = u;
  req.token = token;
  next();
};
app.get('/api/me', auth(), (req, res) => res.json(req.user));
// Changement de son propre code (obligatoire pour un conducteur à la 1re connexion)
app.post('/api/pin', auth(), async (req, res) => {
  const pin = String(req.body.pin || '');
  if (req.user.role === 'driver' ? !/^\d{4}$/.test(pin) : pin.length < 4) return bad(res, req.user.role === 'driver' ? 'Code à 4 chiffres' : '4 caractères minimum');
  const u = await one('SELECT pin_hash FROM users WHERE id=?', req.user.id);
  if (verify(pin, u.pin_hash)) return bad(res, 'Choisissez un code différent du code provisoire');
  await run('UPDATE users SET pin_hash=?, must_change=0 WHERE id=?', hash(pin), req.user.id);
  await run('DELETE FROM sessions WHERE user_id=? AND token<>?', req.user.id, req.token); // déconnecte les autres appareils
  res.json({ ok: true });
});
app.post('/api/logout', auth(), async (req, res) => {
  await run('DELETE FROM sessions WHERE token=?', req.token);
  res.json({ ok: true });
});

// --- Helpers taxis ---
// Une requête pour tous les versements et entretiens des véhicules demandés (pas une par véhicule)
// Versement sans réponse du conducteur : accepté automatiquement une fois passé le dimanche de la semaine où il a été noté.
// Appliqué à la lecture (pas de tâche planifiée) : le résultat est le même dès que quelqu'un ouvre l'app.
const mondayOf = (d) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
const autoAccept = () => run('UPDATE payments SET confirmed=1, auto_ok=1 WHERE confirmed IS NULL AND coalesce(noted, date) < ?', mondayOf(today()));
const withStatus = async (vs) => {
  const ids = vs.map((v) => v.id);
  if (ids.length) await autoAccept();
  const [ps, ms, ls, promos] = vs.length ? await Promise.all([
    q('SELECT * FROM payments WHERE vehicle_id = ANY(?) ORDER BY date DESC, id DESC', ids),
    q('SELECT id, vehicle_id, date, km, cost, kind, label, paid_by, owner_share, by_driver, confirmed FROM oil_changes WHERE vehicle_id = ANY(?) ORDER BY date DESC, id DESC', ids),
    q('SELECT * FROM loans WHERE vehicle_id = ANY(?) ORDER BY date DESC, id DESC', ids),
    q('SELECT * FROM promos WHERE vehicle_id IS NULL OR vehicle_id = ANY(?) ORDER BY date_from DESC', ids),
  ]) : [[], [], [], []];
  return vs.map((v) => {
    const of = (xs) => xs.filter((x) => x.vehicle_id === v.id);
    const payments = of(ps), maint = of(ms), loans = of(ls), vp = promos.filter((p) => p.vehicle_id == null || p.vehicle_id === v.id);
    return { ...v, payments, maint, loans, promos: vp, status: vehicleStatus(v, payments, today(), maint, loans, vp) };
  });
};
const vehiclesQuery = 'SELECT v.*, u.name AS driver_name, u.phone AS driver_phone, u.photo AS driver_photo FROM vehicles v LEFT JOIN users u ON u.id=v.driver_id';

// --- Admin ---
const A = express.Router();
A.use(auth('admin'));

// Nouveaux départs du budget (setting budget_start = « date|id du dernier revenu », un par mois, séparés par des virgules) :
// dans le mois d'un départ, revenus et dépenses d'avant sa date sont ignorés ; rien n'est effacé, les autres mois ne changent pas.
// Taxis et entretiens non touchés.
const startsOf = async () => String((await getSetting('budget_start')) || '').split(',').filter(Boolean);
const startOf = async (month) => {
  const [date = '', inc = '0'] = ((await startsOf()).find((x) => x.startsWith(month)) || '').split('|');
  return { since: date, inc: +inc };
};
const INC_SINCE = 'month=? AND (coalesce(once,0)=1 AND date>=? OR coalesce(once,0)=0 AND id>?)';
A.get('/incomes', async (req, res) => { const s = await startOf(req.query.month); res.json(await q(`SELECT * FROM incomes WHERE ${INC_SINCE} ORDER BY id`, req.query.month, s.since, s.inc)); });
A.post('/incomes', async (req, res) => {
  const once = req.body.once ? 1 : 0, amount = int(req.body.amount);
  const source = String(req.body.source || (once ? 'Rentrée d’argent' : '')).trim().slice(0, 80);
  const date = once ? req.body.date || today() : null, month = once ? String(date).slice(0, 7) : req.body.month;
  if ((once && !isDate(date)) || !isMonth(month) || !source || !(amount > 0)) return bad(res, 'Mois, source et montant requis');
  res.json(await one('INSERT INTO incomes (month,source,amount,once,date) VALUES (?,?,?,?,?) RETURNING *', month, source, amount, once, date));
});
// Copie les sources du mois précédent (revenus récurrents)
A.post('/incomes/copy', async (req, res) => {
  const { from, to } = req.body;
  if (!isMonth(from) || !isMonth(to)) return bad(res, 'Mois invalides');
  const n = await run('INSERT INTO incomes (month,source,amount) SELECT ?,source,amount FROM incomes WHERE month=? AND coalesce(once,0)=0', to, from);
  res.json({ copied: n });
});
A.delete('/incomes/:id', async (req, res) => res.json({ ok: !!(await run('DELETE FROM incomes WHERE id=?', int(req.params.id))) }));

A.get('/expenses', async (req, res) => res.json(await q('SELECT * FROM expenses WHERE substr(date,1,7)=? AND date>=? ORDER BY date DESC, id DESC', req.query.month, (await startOf(req.query.month)).since)));
const catOf = (c) => CATS.includes(c) && c !== 'besoin' ? c : null;
A.post('/expenses', async (req, res) => {
  const date = req.body.date || today(), amount = int(req.body.amount);
  if (!isDate(date) || !(amount > 0)) return bad(res, 'Date et montant requis');
  // carburant & co : imputé sur la dépense fixe du même nom, hebdo ou mensuelle (compté en fixe, pas dans le budget du jour) ; fixed_id: 0 = forcer une dépense du jour
  const env = req.body.fixed_id === 0 || req.body.fixed_id === '0' ? null : await envelopeFor(req.body.note, date);
  const e = await one('INSERT INTO expenses (date,amount,note,fixed_id,category,imputed) VALUES (?,?,?,?,?,?) RETURNING *', date, amount, req.body.note || '', env?.id ?? null, catOf(req.body.category), env ? 1 : null);
  res.json({ ...e, envelope: env?.label ?? null });
});
// Modifier une dépense : paiement d'une fixe mensuelle = reste rattaché à sa fixe ; sinon l'imputation sur une enveloppe
// (carburant…) est recalculée d'après la nouvelle description.
A.put('/expenses/:id', async (req, res) => {
  const id = int(req.params.id), date = req.body.date, amount = int(req.body.amount), note = String(req.body.note ?? '').slice(0, 120);
  if (!isDate(date) || !(amount > 0)) return bad(res, 'Date et montant requis');
  const e = await one('SELECT e.*, f.per FROM expenses e LEFT JOIN fixed_expenses f ON f.id=e.fixed_id WHERE e.id=?', id);
  if (!e) return bad(res, 'Dépense introuvable', 404);
  const keep = e.fixed_id && e.per !== 'week' && !e.imputed;
  const env = keep ? null : await envelopeFor(note, date);
  const fixedId = keep ? e.fixed_id : env?.id ?? null;
  res.json({ ...(await one('UPDATE expenses SET date=?, amount=?, note=?, fixed_id=?, category=?, imputed=? WHERE id=? RETURNING *', date, amount, note, fixedId, catOf(req.body.category), keep ? e.imputed : env ? 1 : null, id)), envelope: env?.label ?? null });
});
A.delete('/expenses/:id', async (req, res) => res.json({ ok: !!(await run('DELETE FROM expenses WHERE id=?', int(req.params.id))) }));

A.get('/drivers', async (_, res) => res.json(await q("SELECT id,name,phone,photo FROM users WHERE role='driver' ORDER BY name")));
A.post('/drivers', async (req, res) => {
  const { name, phone, pin } = req.body;
  if (!name || !cleanPhone(phone) || !/^\d{4}$/.test(String(pin))) return bad(res, 'Nom, numéro et code à 4 chiffres requis');
  try {
    res.json(await one("INSERT INTO users (role,name,phone,pin_hash,photo,must_change) VALUES ('driver',?,?,?,?,1) RETURNING id,name,phone", name, cleanPhone(phone), hash(String(pin)), cleanPhoto(req.body.photo) || null));
  } catch {
    bad(res, 'Numéro déjà utilisé');
  }
});
A.put('/drivers/:id', async (req, res) => {
  const id = int(req.params.id);
  const { name, phone, pin } = req.body;
  if (pin && !/^\d{4}$/.test(String(pin))) return bad(res, 'Code à 4 chiffres');
  try {
    await run("UPDATE users SET name=coalesce(?,name), phone=coalesce(?,phone) WHERE id=? AND role='driver'", name || null, cleanPhone(phone) || null, id);
    const photo = cleanPhoto(req.body.photo);
    if (photo !== undefined) await run("UPDATE users SET photo=? WHERE id=? AND role='driver'", photo || null, id);
  } catch {
    return bad(res, 'Numéro déjà utilisé');
  }
  if (pin) {
    await run("UPDATE users SET pin_hash=?, must_change=1 WHERE id=? AND role='driver'", hash(String(pin)), id);
    await run('DELETE FROM sessions WHERE user_id=?', id);
  }
  res.json({ ok: true });
});
A.delete('/drivers/:id', async (req, res) => res.json({ ok: !!(await run("DELETE FROM users WHERE id=? AND role='driver'", int(req.params.id))) }));

const vFields = ['type', 'name', 'plate', 'model', 'driver_id', 'weekly_amount', 'start_date', 'current_km', 'last_oil_km', 'last_oil_date', 'oil_interval_km', 'oil_interval_days', 'photo'];
const cleanVehicle = (b) => {
  const v = {};
  for (const k of vFields) if (b[k] !== undefined) v[k] = b[k] === '' ? null : b[k];
  for (const k of ['weekly_amount', 'current_km', 'last_oil_km', 'oil_interval_km', 'oil_interval_days', 'driver_id']) if (v[k] != null) v[k] = int(v[k]);
  if (v.photo != null && !cleanPhoto(v.photo)) delete v.photo;
  return v;
};
A.get('/vehicles', async (_, res) => res.json(await withStatus(await q(vehiclesQuery + ' ORDER BY v.type, v.name'))));
A.post('/vehicles', async (req, res) => {
  const v = cleanVehicle(req.body);
  if (!['moto', 'velo'].includes(v.type) || !v.name || !isDate(v.start_date || '') || !(v.weekly_amount >= 0)) return bad(res, 'Type, nom, date de début et versement requis');
  const keys = Object.keys(v);
  const r = await one(`INSERT INTO vehicles (${keys}) VALUES (${keys.map(() => '?')}) RETURNING id`, ...keys.map((k) => v[k]));
  res.json({ id: r.id });
});
A.put('/vehicles/:id', async (req, res) => {
  const v = cleanVehicle(req.body);
  delete v.type;
  const keys = Object.keys(v);
  if (!keys.length) return bad(res, 'Rien à modifier');
  await run(`UPDATE vehicles SET ${keys.map((k) => k + '=?')} WHERE id=?`, ...keys.map((k) => v[k]), int(req.params.id));
  res.json({ ok: true });
});
A.delete('/vehicles/:id', async (req, res) => res.json({ ok: !!(await run('DELETE FROM vehicles WHERE id=?', int(req.params.id))) }));

A.post('/vehicles/:id/payments', async (req, res) => {
  const date = req.body.date || today(), amount = int(req.body.amount);
  if (!isDate(date) || !(amount > 0)) return bad(res, 'Date et montant requis');
  res.json(await one('INSERT INTO payments (vehicle_id,date,amount,note,noted) VALUES (?,?,?,?,?) RETURNING *', int(req.params.id), date, amount, req.body.note || '', today()));
});
// Modifiable tant que le conducteur ne l'a pas confirmé ; s'il l'avait contesté, il doit le revérifier.
A.put('/payments/:id', async (req, res) => {
  const date = req.body.date, amount = int(req.body.amount);
  if (!isDate(date || '') || !(amount > 0)) return bad(res, 'Date et montant requis');
  const p = await one('UPDATE payments SET date=?, amount=?, confirmed=NULL, contest_reason=NULL, noted=? WHERE id=? AND confirmed IS DISTINCT FROM 1 RETURNING id', date, amount, today(), int(req.params.id));
  if (!p) return bad(res, 'Versement déjà confirmé (par le conducteur ou automatiquement) : il ne peut plus être modifié', 409);
  res.json({ ok: true });
});
A.delete('/payments/:id', async (req, res) => res.json({ ok: !!(await run('DELETE FROM payments WHERE id=?', int(req.params.id))) }));

// Entretien : vidange, pièce ou réparation. owner_share = % payé par le propriétaire (50 = moitié-moitié).
const KINDS = { vidange: 'Vidange', piece: 'Pièce', reparation: 'Réparation' };
function cleanMaint(b, v) {
  const m = {
    kind: KINDS[b.kind] ? b.kind : 'vidange', label: String(b.label || '').slice(0, 80), date: b.date || today(),
    km: b.km === '' || b.km == null ? v.current_km || 0 : int(b.km), cost: int(b.cost || 0),
    paid_by: ['driver', 'each'].includes(b.paid_by) ? b.paid_by : 'owner', owner_share: b.owner_share === undefined || b.owner_share === '' ? 50 : int(b.owner_share),
  };
  if (m.kind === 'vidange' && v.type !== 'moto') return 'Pas de vidange pour un vélo';
  if (!isDate(m.date) || !(m.km >= 0) || !(m.cost >= 0) || !(m.owner_share >= 0 && m.owner_share <= 100)) return 'Date, km, coût ou partage invalide';
  if (m.kind !== 'vidange' && !m.label) return 'Indiquez la pièce ou la réparation';
  return m;
}
// Une transaction : la ligne d'entretien, les km de vidange, et la dépense si c'est moi qui ai payé. Renvoie la prochaine vidange (km).
async function saveMaint(v, m, byDriver) {
  const c = await pool.connect();
  const x = async (sql, ...p) => (await c.query(toPg(sql), p)).rows[0];
  try {
    await x('BEGIN');
    // ce qui sort de ma poche : tout si j'ai payé le garage, ma part si chacun a payé la sienne, rien si le conducteur a payé
    const out = m.date < v.start_date ? 0 : m.paid_by === 'owner' ? m.cost : m.paid_by === 'each' ? ownerPart(m) : 0; // avant le suivi : déjà réglé
    const e = out > 0 ? await x('INSERT INTO expenses (date,amount,note) VALUES (?,?,?) RETURNING id', m.date, out, `${KINDS[m.kind]}${m.label ? ' ' + m.label : ''} · ${v.name}`) : null;
    await x('INSERT INTO oil_changes (vehicle_id,date,km,cost,by_driver,kind,label,paid_by,owner_share,confirmed,expense_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      v.id, m.date, m.km, m.cost, byDriver, m.kind, m.label, m.paid_by, m.owner_share, byDriver && m.cost > 0 ? null : 1, e?.id ?? null);
    const r = m.kind === 'vidange'
      ? await x('UPDATE vehicles SET last_oil_km=?, last_oil_date=?, current_km=GREATEST(current_km,?) WHERE id=? RETURNING last_oil_km, oil_interval_km', m.km, m.date, m.km, v.id)
      : await x('UPDATE vehicles SET current_km=GREATEST(current_km,?) WHERE id=? RETURNING last_oil_km, oil_interval_km', m.km, v.id);
    await x('COMMIT');
    return r?.oil_interval_km ? r.last_oil_km + r.oil_interval_km : null;
  } catch (err) {
    await x('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}
A.post('/vehicles/:id/maint', async (req, res) => {
  const v = await one('SELECT * FROM vehicles WHERE id=?', int(req.params.id));
  if (!v) return bad(res, 'Véhicule introuvable', 404);
  const m = cleanMaint(req.body, v);
  if (typeof m === 'string') return bad(res, m);
  res.json({ ok: true, nextKm: await saveMaint(v, m, 0) });
});
// Supprime l'entretien, sa dépense, et recalcule la dernière vidange si besoin
A.delete('/maint/:id', async (req, res) => {
  const m = await one('DELETE FROM oil_changes WHERE id=? RETURNING vehicle_id, kind, expense_id', int(req.params.id));
  if (!m) return res.json({ ok: false });
  if (m.expense_id) await run('DELETE FROM expenses WHERE id=?', m.expense_id);
  if (m.kind === 'vidange') {
    const last = await one("SELECT km, date FROM oil_changes WHERE vehicle_id=? AND kind='vidange' ORDER BY date DESC, id DESC LIMIT 1", m.vehicle_id);
    if (last) await run('UPDATE vehicles SET last_oil_km=?, last_oil_date=? WHERE id=?', last.km, last.date, m.vehicle_id);
  }
  res.json({ ok: true });
});
// Valider (1) ou refuser (0) un coût déclaré par le conducteur
A.post('/maint/:id/confirm', async (req, res) => res.json({ ok: !!(await run('UPDATE oil_changes SET confirmed=? WHERE id=? AND by_driver=1', req.body.ok ? 1 : 0, int(req.params.id))) }));

// Emprunt (je lui emprunte), remboursement (je lui rends en espèces), prêt (je lui prête)
A.post('/vehicles/:id/loans', async (req, res) => {
  const date = req.body.date || today(), amount = int(req.body.amount), kind = req.body.kind;
  if (!['emprunt', 'remboursement', 'pret'].includes(kind) || !isDate(date) || !(amount > 0)) return bad(res, 'Type, date et montant requis');
  if (!(await one('SELECT 1 FROM vehicles WHERE id=?', int(req.params.id)))) return bad(res, 'Véhicule introuvable', 404);
  res.json(await one('INSERT INTO loans (vehicle_id,date,kind,amount,note) VALUES (?,?,?,?,?) RETURNING *', int(req.params.id), date, kind, amount, String(req.body.note || '').slice(0, 120)));
});
A.delete('/loans/:id', async (req, res) => res.json({ ok: !!(await run('DELETE FROM loans WHERE id=?', int(req.params.id))) }));
// Promotions : remise en % sur le versement des semaines qui commencent dans la période
A.get('/promos', async (_, res) => res.json(await q('SELECT p.*, v.name AS vehicle_name FROM promos p LEFT JOIN vehicles v ON v.id=p.vehicle_id ORDER BY date_from DESC')));
A.post('/promos', async (req, res) => {
  const { date_from, date_to } = req.body, pct = int(req.body.pct), vid = req.body.vehicle_id ? int(req.body.vehicle_id) : null;
  if (!isDate(date_from || '') || !isDate(date_to || '') || date_to < date_from || !(pct >= 1 && pct <= 100)) return bad(res, 'Période et remise (1 à 100 %) requises');
  res.json(await one('INSERT INTO promos (vehicle_id,date_from,date_to,pct,note) VALUES (?,?,?,?,?) RETURNING *', vid, date_from, date_to, pct, String(req.body.note || '').slice(0, 80)));
});
A.delete('/promos/:id', async (req, res) => res.json({ ok: !!(await run('DELETE FROM promos WHERE id=?', int(req.params.id))) }));

// Texte de l'alerte vidange (km ou date), null si rien à faire
const frDate = (d) => d.split('-').reverse().join('/');
function oilAlert(v) {
  const o = v.status.oil;
  if (!o?.due) return null;
  const why = [];
  if (o.byKm) why.push(o.kmLeft > 0 ? `encore ${fm(o.kmLeft).replace(' Ar', '')} km` : `km dépassé de ${fm(-o.kmLeft).replace(' Ar', '')}`);
  if (o.byDays) why.push(o.daysLeft > 0 ? `prévue le ${frDate(o.nextDate)} (dans ${o.daysLeft} j)` : o.daysLeft === 0 ? 'prévue aujourd’hui' : `date dépassée de ${-o.daysLeft} j (${frDate(o.nextDate)})`);
  return { kind: 'oil', t: (o.kmLeft != null && o.kmLeft <= 0) || (o.daysLeft != null && o.daysLeft <= 0) ? 'bad' : 'warn', m: `Vidange ${v.name} : ${why.join(' · ')}.`, id: v.id };
}
// Rappel versement : rouge si une semaine terminée n'est pas soldée,
// orange s'il reste à payer et que la semaine se termine dans REMIND_DAYS jours ou moins.
const REMIND_DAYS = 2;
function payAlert(v, forDriver) {
  const s = v.status, who = forDriver ? '' : ` (${v.driver_name || 'sans conducteur'})`;
  if (s.arrears > 0) return { kind: 'pay', t: 'bad', id: v.id, m: forDriver ? `${v.name} : semaine précédente pas soldée, retard ${fm(s.arrears)}.` : `${v.name}${who} : retard ${fm(s.arrears)} sur les semaines passées.` };
  if (s.balance < 0 && s.weekDaysLeft <= REMIND_DAYS) {
    const when = s.weekDaysLeft === 0 ? 'aujourd’hui' : `d’ici le ${frDate(s.weekEnd)}`;
    return { kind: 'pay', t: 'warn', id: v.id, m: forDriver ? `${v.name} : pensez à verser ${fm(-s.balance)} ${when}.` : `${v.name}${who} : reste ${fm(-s.balance)} à verser ${when}.` };
  }
  return null;
}
const contestAlert = (v) => {
  const n = v.payments.filter((p) => p.confirmed === 0);
  return n.length ? { kind: 'pay', t: 'bad', id: v.id, m: `${v.name} : ${v.driver_name || 'le conducteur'} conteste ${n.length} versement${n.length > 1 ? 's' : ''} (${n.map((p) => `${frDate(p.date)} ${fm(p.amount)}${p.contest_reason ? ` : « ${p.contest_reason} »` : ''}`).join(', ')}).` } : null;
};
const maintAlert = (v) => {
  const n = v.maint.filter((m) => m.by_driver && m.cost > 0 && m.confirmed == null);
  return n.length ? { kind: 'pay', t: 'warn', id: v.id, m: `${v.name} : ${v.driver_name || 'le conducteur'} déclare ${n.map((m) => `${KINDS[m.kind]}${m.label ? ' ' + m.label : ''} ${fm(m.cost)}`).join(', ')} à valider.` } : null;
};
const notesOf = (vehicles, forDriver) => vehicles.flatMap((v) => [oilAlert(v), payAlert(v, forDriver), forDriver ? null : contestAlert(v), forDriver ? null : maintAlert(v)]).filter(Boolean);

// --- Réglages ---
const getSetting = async (k) => (await one('SELECT value FROM settings WHERE key=?', k))?.value ?? null;
// Budget du jour : enregistré à partir d'un mois (clé daily_budget@AAAA-MM), valable jusqu'au prochain changement.
// Le changer ne modifie pas les mois d'avant. Ancienne clé daily_budget = valeur par défaut.
const dailyOf = async (month) => int((await one("SELECT value FROM settings WHERE key LIKE 'daily_budget@%' AND key<=? ORDER BY key DESC LIMIT 1", 'daily_budget@' + month))?.value ?? (await getSetting('daily_budget')) ?? 0) || 0;
A.get('/settings', async (req, res) => res.json({ daily_budget: await dailyOf(monthOf(req.query)), budget_start: ((await startsOf()).at(-1) || '').split('|')[0] }));
A.put('/settings', async (req, res) => {
  const v = req.body.daily_budget === '' || req.body.daily_budget == null ? 0 : int(req.body.daily_budget);
  if (!(v >= 0)) return bad(res, 'Montant invalide');
  await run('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value=excluded.value', 'daily_budget@' + monthOf(req.body), String(v)); // 0 = automatique
  res.json({ ok: true });
});

// Nouveau départ : date (aujourd'hui au plus tard) ; '' = annuler celui du mois. Les revenus mensuels déjà saisis ce mois-là sont ignorés,
// les dépenses fixes payées avant la date redeviennent « à payer ».
A.put('/budget-start', async (req, res) => {
  const date = String(req.body.date || ''), month = isMonth(req.body.month) ? req.body.month : date.slice(0, 7);
  if (date && (!isDate(date) || date > today())) return bad(res, 'Date invalide (pas dans le futur)');
  if (!isMonth(month)) return bad(res, 'Mois requis');
  const old = (await startsOf()).find((x) => x.startsWith(month));
  // re-choisir la date dans le même mois garde le repère des revenus du premier départ (le nouveau salaire reste compté)
  const inc = old ? old.split('|')[1] : (await one('SELECT coalesce(max(id),0) m FROM incomes')).m;
  const list = (await startsOf()).filter((x) => !x.startsWith(month)).concat(date ? [`${date}|${inc}`] : []).sort();
  await run('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value=excluded.value', 'budget_start', list.join(','));
  res.json({ ok: true });
});

// --- Dépenses fixes : une liste, cochée payée chaque mois (le paiement crée la dépense du mois) ---
// Fixes du mois : payées ce mois, ou valables ce mois (since/until) ; sauf celles passées en dépense simple ce mois-là.
// Enveloppe hebdo : prévu du mois = montant/semaine × jours suivis ÷ 7 ; payée quand les dépenses imputées l'atteignent.
// Fixe mensuelle : un paiement = payée (montant réellement payé).
const fixedOf = async (month, since = '') => {
  const dim = new Date(+month.slice(0, 4), +month.slice(5, 7), 0).getDate(), days = dim - (since ? +since.slice(8, 10) : 1) + 1;
  return (await q(`SELECT f.*, e.n, e.spent, e.last_date, e.checked FROM fixed_expenses f
    LEFT JOIN (SELECT fixed_id, count(*) AS n, sum(amount) AS spent, max(date) AS last_date, count(*) FILTER (WHERE imputed IS NULL) AS checked FROM expenses WHERE fixed_id IS NOT NULL AND substr(date,1,7)=? AND date>=? GROUP BY fixed_id) e ON e.fixed_id=f.id
    WHERE (e.n IS NOT NULL OR (f.active=1 AND coalesce(f.since,'')<=? AND (f.until IS NULL OR f.until>=?)))
      AND NOT EXISTS (SELECT 1 FROM expenses x WHERE x.skip_fixed=f.id AND substr(x.date,1,7)=? AND x.date>=?)
    ORDER BY coalesce(f.day, 99), f.label`, month, since, month, month, month, since)).map(({ n, spent, last_date, checked, ...f }) => {
    const paidAmount = spent || 0, paid_date = last_date || null;
    if (f.per !== 'week' && checked) return { ...f, paid: true, paid_date, paidAmount, amount: paidAmount };
    // mensuelle payée au fur et à mesure (dépenses imputées) : payée quand le prévu est atteint, left = reste du mois
    if (f.per !== 'week') return { ...f, paid: paidAmount >= f.amount, paid_date, paidAmount, amount: Math.max(f.amount, paidAmount), budget: f.amount, left: Math.max(0, f.amount - paidAmount), payments: n || 0 };
    const target = Math.round((f.amount * days) / 7);
    return { ...f, weekly: f.amount, target, paid: paidAmount >= target, paid_date, paidAmount, payments: n || 0, amount: Math.max(target, paidAmount) };
  });
};
// Dépense du jour dont la description correspond à une dépense fixe (« carburant moto » → Carburant) : imputée dessus.
const envelopeFor = async (note, date) => {
  const w = String(note || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((x) => x.length >= 3);
  if (!w.length) return null;
  const month = date.slice(0, 7);
  const envs = await q("SELECT id, label FROM fixed_expenses WHERE active=1 AND coalesce(since,'')<=? AND (until IS NULL OR until>=?)", month, month);
  return envs.find((f) => { const l = f.label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/)[0]; return l.length >= 3 && w.some((x) => x.startsWith(l) || l.startsWith(x)); }) || null;
};
const cleanFixed = (b) => {
  const f = { label: String(b.label || '').trim().slice(0, 60), amount: int(b.amount), day: b.day === '' || b.day == null ? null : int(b.day), per: b.per === 'week' ? 'week' : 'month' };
  return f.label && f.amount > 0 && (f.day === null || (f.day >= 1 && f.day <= 31)) ? f : null;
};
A.get('/fixed', async (req, res) => { const month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7); res.json(await fixedOf(month, (await startOf(month)).since)); });
A.post('/fixed', async (req, res) => {
  const f = cleanFixed(req.body);
  if (!f) return bad(res, 'Nom, montant et jour (1 à 31) valides requis');
  res.json(await one('INSERT INTO fixed_expenses (label,amount,day,since,per) VALUES (?,?,?,?,?) RETURNING *', f.label, f.amount, f.day, monthOf(req.body), f.per));
});
// Modifier à partir du mois choisi : si elle existait avant, l'ancienne version s'arrête au mois précédent
// et une nouvelle prend le relais (les mois passés gardent leur nom et leur montant).
A.put('/fixed/:id', async (req, res) => {
  const f = cleanFixed(req.body), month = monthOf(req.body), id = int(req.params.id);
  if (!f) return bad(res, 'Nom, montant et jour (1 à 31) valides requis');
  const old = await one('SELECT * FROM fixed_expenses WHERE id=?', id);
  if (!old) return bad(res, 'Dépense fixe introuvable', 404);
  if ((old.since || '') >= month) return res.json({ ok: !!(await run('UPDATE fixed_expenses SET label=?, amount=?, day=?, per=? WHERE id=?', f.label, f.amount, f.day, f.per, id)) });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const x = async (sql, ...p) => (await c.query(toPg(sql), p)).rows;
    const [n] = await x('INSERT INTO fixed_expenses (label,amount,day,since,until,per) VALUES (?,?,?,?,?,?) RETURNING id', f.label, f.amount, f.day, month, old.until, f.per);
    await x('UPDATE fixed_expenses SET until=? WHERE id=?', prevMonth(month), id);
    // paiements et remplacements de ce mois et après : rattachés à la nouvelle version
    await x(`UPDATE expenses SET fixed_id=?, note=${old.per === 'week' ? 'note' : 'CASE WHEN imputed=1 THEN note ELSE ? END'} WHERE fixed_id=? AND substr(date,1,7)>=?`, ...(old.per === 'week' ? [n.id, id, month] : [n.id, f.label, id, month]));
    await x('UPDATE expenses SET skip_fixed=? WHERE skip_fixed=? AND substr(date,1,7)>=?', n.id, id, month);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  res.json({ ok: true });
});
// Retirée à partir du mois choisi ; les mois d'avant et les paiements déjà faits ne changent pas
A.delete('/fixed/:id', async (req, res) => {
  const month = monthOf(req.query), id = int(req.params.id);
  const f = await one('SELECT * FROM fixed_expenses WHERE id=?', id);
  if (!f) return bad(res, 'Dépense fixe introuvable', 404);
  res.json({ ok: !!((f.since || '') >= month ? await run('UPDATE fixed_expenses SET active=0 WHERE id=?', id) : await run('UPDATE fixed_expenses SET until=? WHERE id=?', prevMonth(month), id)) });
});
// Cas particulier : ce mois-ci, la dépense fixe est payée comme une dépense simple (comptée dans les dépenses du jour).
// Supprimer cette dépense simple remet la fixe « à payer ».
A.post('/fixed/:id/simple', async (req, res) => {
  const month = monthOf(req.body), id = int(req.params.id), amount = int(req.body.amount);
  const f = await one('SELECT * FROM fixed_expenses WHERE id=?', id);
  if (!f) return bad(res, 'Dépense fixe introuvable', 404);
  if (!(amount > 0)) return bad(res, 'Montant invalide');
  const { since } = await startOf(month);
  let date = month === today().slice(0, 7) ? today() : `${month}-01`;
  if (date < since) date = since; // après un nouveau départ, comptée à partir de sa date
  // dépenses imputées (carburant au fur et à mesure) : gardées, redevenues dépenses du jour
  await run('UPDATE expenses SET fixed_id=NULL, imputed=NULL WHERE fixed_id=? AND imputed=1 AND substr(date,1,7)=? AND date>=?', id, month, since);
  await run('DELETE FROM expenses WHERE (fixed_id=? OR skip_fixed=?) AND substr(date,1,7)=? AND date>=?', id, id, month, since);
  await run('INSERT INTO expenses (date,amount,note,skip_fixed) VALUES (?,?,?,?)', date, amount, String(req.body.note || f.label).slice(0, 120), id);
  res.json({ ok: true });
});
// Cocher / décocher « payé » pour un mois : crée ou supprime la dépense correspondante
A.post('/fixed/:id/pay', async (req, res) => {
  const month = isMonth(req.body.month) ? req.body.month : today().slice(0, 7), id = int(req.params.id);
  const f = await one('SELECT * FROM fixed_expenses WHERE id=?', id);
  if (!f) return bad(res, 'Dépense fixe introuvable', 404);
  const { since } = await startOf(month);
  if (f.per === 'week') {
    if (req.body.paid) await run('INSERT INTO expenses (date,amount,note,fixed_id) VALUES (?,?,?,?)', month === today().slice(0, 7) ? today() : `${month}-01`, f.amount, f.label, id);
    else await run('DELETE FROM expenses WHERE id=(SELECT max(id) FROM expenses WHERE fixed_id=? AND substr(date,1,7)=? AND date>=?)', id, month, since);
    return res.json({ ok: true });
  }
  // après un nouveau départ, le paiement d'avant la date reste dans l'historique : la fixe est à recocher
  await run('DELETE FROM expenses WHERE fixed_id=? AND substr(date,1,7)=? AND date>=? AND imputed IS NULL', id, month, since);
  if (req.body.paid) {
    const { s: spent } = await one('SELECT coalesce(sum(amount),0) s FROM expenses WHERE fixed_id=? AND substr(date,1,7)=? AND date>=?', id, month, since);
    const amount = req.body.amount ? int(req.body.amount) : f.amount - spent;
    if (!req.body.amount && amount <= 0) return res.json({ ok: true }); // déjà atteint par les dépenses imputées
    if (!(amount > 0)) return bad(res, 'Montant invalide');
    // date : aujourd'hui pour le mois en cours, sinon le jour prévu (ou le 1er) du mois choisi
    const dim = new Date(+month.slice(0, 4), +month.slice(5, 7), 0).getDate();
    const date = month === today().slice(0, 7) ? today() : `${month}-${String(Math.min(f.day || 1, dim)).padStart(2, '0')}`;
    await run('INSERT INTO expenses (date,amount,note,fixed_id) VALUES (?,?,?,?)', date, amount, f.label, id);
  }
  res.json({ ok: true });
});

// --- Commerce ---
const dayOf = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: TZ });
A.get('/commerce', async (_, res) => {
  // synchro automatique avec Mon Colis à l'ouverture, au plus toutes les 10 min (une erreur n'empêche pas l'affichage)
  let syncError = null;
  if (process.env.MON_COLIS_KEY && Date.now() - int((await getSetting('mc_synced_at')) || 0) > 600000) syncError = await syncMonColis().then(() => null, (e) => e.message);
  // (pas de « ? » littéral dans le SQL : toPg le prendrait pour un paramètre)
  const [rows, sales] = await Promise.all([q('SELECT id, ext_id, title, qty, cost, sale_price, status, bought_at, photo_v FROM stock_items WHERE archived=0 ORDER BY bought_at DESC, id DESC'), q('SELECT * FROM sales ORDER BY date DESC, id DESC')]);
  const items = rows.map(({ photo_v, ...it }) => ({ ...it, photo_url: photo_v ? `/api/commerce/photo/${it.id}?v=${photo_v}` : null }));
  res.json({ ...commerceStats(items, sales), linked: !!process.env.MON_COLIS_KEY, syncError });
});
// Importe / met à jour les articles du compte admin de Mon Colis (coût de revient calculé là-bas). Les ventes restent ici.
A.post('/commerce/sync', async (_, res) => {
  if (!process.env.MON_COLIS_KEY) return bad(res, 'Liaison Mon Colis non configurée (MON_COLIS_KEY)');
  try { res.json(await syncMonColis()); } catch (e) { bad(res, e.message, 502); }
});
async function syncMonColis() {
  const base = process.env.MON_COLIS_URL || 'https://colis.johnyftr.com';
  const r = await fetch(`${base}/api/export/articles`, { headers: { authorization: `Bearer ${process.env.MON_COLIS_KEY}` }, signal: AbortSignal.timeout(20000) }).catch(() => null);
  if (!r?.ok) throw new Error(`Mon Colis ne répond pas (${r?.status ?? 'réseau'})`);
  const { articles = [] } = await r.json();
  let added = 0, updated = 0;
  const photos = [];
  for (const a of articles) {
    if (!a?.id || !a.title || !(a.qty > 0)) continue;
    const row = await one(`INSERT INTO stock_items (ext_id,title,qty,cost,sale_price,status,bought_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT (ext_id) DO UPDATE SET title=excluded.title, qty=excluded.qty, cost=excluded.cost, sale_price=excluded.sale_price, status=excluded.status
      RETURNING id, photo_v, (xmax = 0) AS inserted`, 'mc:' + a.id, String(a.title).slice(0, 200), int(a.qty), int(a.costAr) || 0, int(a.salePriceAr) || null,
      a.freightPending ? `${a.status || 'En route'} · fret à confirmer` : a.status || null, dayOf(a.createdAt || Date.now()));
    row.inserted ? added++ : updated++;
    if (a.imageV && a.imageV !== row.photo_v) photos.push([row.id, a.id, a.imageV]);
  }
  // photos nouvelles ou changées, 4 à la fois
  for (let i = 0; i < photos.length; i += 4) await Promise.all(photos.slice(i, i + 4).map(async ([id, extId, v]) => {
    const p = await fetch(`${base}/api/export/articles/${extId}/image`, { headers: { authorization: `Bearer ${process.env.MON_COLIS_KEY}` }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    const type = p?.headers.get('content-type') || '';
    if (p?.ok && /^image\/(jpeg|png|webp|gif)$/.test(type)) await run('UPDATE stock_items SET photo=?, photo_type=?, photo_v=? WHERE id=?', Buffer.from(await p.arrayBuffer()), type, v, id);
  }));
  await run('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value=excluded.value', 'mc_synced_at', String(Date.now()));
  return { added, updated };
}
A.post('/commerce/items', async (req, res) => {
  const title = String(req.body.title || '').trim().slice(0, 200), qty = int(req.body.qty), cost = int(req.body.cost), date = req.body.date || today();
  if (!title || !(qty > 0) || !(cost >= 0) || !isDate(date)) return bad(res, 'Nom, quantité, coût total et date requis');
  res.json(await one('INSERT INTO stock_items (title,qty,cost,sale_price,bought_at) VALUES (?,?,?,?,?) RETURNING *', title, qty, cost, int(req.body.sale_price) || null, date));
});
// Retiré de la liste (et du budget) sans perdre l'historique ; un article importé ne revient pas à la synchro
A.delete('/commerce/items/:id', async (req, res) => res.json({ ok: !!(await run('UPDATE stock_items SET archived=1 WHERE id=?', int(req.params.id))) }));
A.post('/commerce/items/:id/sales', async (req, res) => {
  const it = await one('SELECT qty, (SELECT coalesce(sum(qty),0) FROM sales WHERE item_id=stock_items.id) AS sold FROM stock_items WHERE id=?', int(req.params.id));
  if (!it) return bad(res, 'Article introuvable', 404);
  const qty = int(req.body.qty), amount = int(req.body.amount), date = req.body.date || today();
  if (!(qty > 0) || !(amount >= 0) || !isDate(date)) return bad(res, 'Quantité, montant et date requis');
  if (qty > it.qty - it.sold) return bad(res, `Il ne reste que ${it.qty - it.sold} en stock`);
  res.json(await one('INSERT INTO sales (item_id,date,qty,amount,note) VALUES (?,?,?,?,?) RETURNING *', int(req.params.id), date, qty, amount, String(req.body.note || '').slice(0, 120)));
});
A.delete('/sales/:id', async (req, res) => res.json({ ok: !!(await run('DELETE FROM sales WHERE id=?', int(req.params.id))) }));

// Chiffres d'un mois (revenus, dépenses, fixes, santé du budget) : utilisés par le bilan et par le coach
async function monthData(month) {
  const { since, inc } = await startOf(month);
  const [sources, expenses, { s: taxiIncome }, fixed, dailyBudget, { s: salesIncome }, { s: invest }] = await Promise.all([
    q(`SELECT source, amount, coalesce(once,0) AS once FROM incomes WHERE ${INC_SINCE}`, month, since, inc),
    q('SELECT date, amount, note, fixed_id, category FROM expenses WHERE substr(date,1,7)=? AND date>=?', month, since),
    one('SELECT coalesce(sum(amount),0) s FROM payments WHERE substr(date,1,7)=? AND date>=?', month, since),
    fixedOf(month, since),
    dailyOf(month),
    one('SELECT coalesce(sum(s.amount),0) s FROM sales s JOIN stock_items i ON i.id=s.item_id WHERE i.archived=0 AND substr(s.date,1,7)=? AND s.date>=?', month, since),
    one('SELECT coalesce(sum(cost),0) s FROM stock_items WHERE substr(bought_at,1,7)=? AND bought_at>=? AND archived=0', month, since),
  ]);
  // ventes du commerce = revenu du mois ; achats de marchandise du mois = réservés comme une dépense
  const health = budgetHealth(sources.reduce((s, x) => s + x.amount, 0) + taxiIncome + salesIncome, expenses, month, today(), { fixed, dailyBudget: int(dailyBudget || 0) || 0, invest, firstDay: since ? +since.slice(8, 10) : 1 });
  return { month, since, sources, expenses, taxiIncome, salesIncome, fixed, health };
}

// --- Coach : analyse des 6 derniers mois + chat (IA via la passerelle Neon, sinon réponses calculées) ---
async function coachAnalysis() {
  // 6 derniers mois au plus, à partir du premier mois qui a des données (chaque mois coûte une dizaine de requêtes)
  const cur = today().slice(0, 7), list = [cur];
  const { m: first } = await one(`SELECT least((SELECT min(substr(date,1,7)) FROM expenses), (SELECT min(month) FROM incomes), (SELECT min(substr(date,1,7)) FROM payments)) m`);
  while (list.length < 6 && first && prevMonth(list[0]) >= first) list.unshift(prevMonth(list[0]));
  const [months, rows] = await Promise.all([Promise.all(list.map(monthData)), q(vehiclesQuery)]);
  const vs = await withStatus(rows);
  const fleet = { weekly: vs.reduce((t, v) => t + v.weekly_amount, 0), arrears: vs.reduce((t, v) => t + v.status.arrears, 0), late: vs.filter((v) => v.status.arrears > 0).length };
  return analyze(months, today(), fleet);
}
const AI_MODEL = process.env.AI_MODEL || 'gpt-oss-120b';
// Renvoie le texte de l'IA, ou { error } si elle n'est pas joignable (pas de crédits, pas de clé, délai dépassé)
async function askAI(messages, analysis) {
  const base = process.env.NEON_AI_GATEWAY_BASE_URL, key = process.env.NEON_AI_GATEWAY_TOKEN;
  if (!base || !key) return { error: 'Passerelle IA non configurée' };
  try {
    const r = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST', signal: AbortSignal.timeout(45000),
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: AI_MODEL, temperature: 0.3, max_tokens: 900,
        messages: [{ role: 'system', content: `${SYSTEM_PROMPT}\n\nAnalyse du ${analysis.today} :\n${JSON.stringify(analysis)}` }, ...messages] }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { error: r.status === 403 ? 'IA pas encore activée : crédits à ajouter sur Neon (Billing)' : `IA indisponible (${r.status})` };
    const text = j.choices?.[0]?.message?.content?.trim();
    return text ? { text } : { error: 'Réponse IA vide' };
  } catch (e) { return { error: e.name === 'TimeoutError' ? 'IA trop lente' : 'IA injoignable' }; }
}
A.get('/coach', async (_, res) => res.json(await coachAnalysis()));
A.post('/coach/chat', async (req, res) => {
  // historique envoyé par la page : 10 derniers messages, texte seulement
  const messages = (Array.isArray(req.body.messages) ? req.body.messages : []).slice(-10)
    .filter((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }));
  if (messages.at(-1)?.role !== 'user') return bad(res, 'Question requise');
  const analysis = await coachAnalysis(), ai = await askAI(messages, analysis);
  res.json(ai.text ? { reply: ai.text, source: 'ia' } : { reply: fallbackReply(messages.at(-1).content, analysis), source: 'analyse', note: ai.error });
});

// KPI pour décider
A.get('/dashboard', async (req, res) => {
  const month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7);
  const [{ since, sources, expenses, taxiIncome, salesIncome, fixed, health }, todayItems, todayIncomes, rows] = await Promise.all([
    monthData(month),
    q("SELECT e.id, e.amount, e.note, e.category, f.label AS envelope FROM expenses e LEFT JOIN fixed_expenses f ON f.id=e.fixed_id WHERE e.date=? AND (e.fixed_id IS NULL OR f.per='week' OR e.imputed=1) ORDER BY e.id DESC", today()),
    q('SELECT id, amount, source FROM incomes WHERE date=? AND once=1 ORDER BY id DESC', today()),
    q(vehiclesQuery),
  ]);

  const byDay = {};
  for (const e of expenses) if (!e.fixed_id && e.category !== 'imprevu' && e.category !== 'epargne') byDay[e.date] = (byDay[e.date] || 0) + e.amount; // graphique : dépenses courantes
  const full = await withStatus(rows), vehicles = full.map(({ payments, maint, loans, promos, photo, driver_photo, ...v }) => v);
  const fleet = {
    count: vehicles.length,
    weekly: vehicles.reduce((s, v) => s + v.weekly_amount, 0),
    owed: vehicles.reduce((s, v) => s + Math.max(0, -v.status.balance), 0),
    late: vehicles.filter((v) => v.status.arrears > 0).length,
    arrears: vehicles.reduce((s, v) => s + v.status.arrears, 0),
    oilDue: vehicles.filter((v) => v.status.oil?.due).length,
  };

  const advice = [];
  if (health.level === 'lourd') advice.push({ t: 'bad', m: `Dépenses lourdes : projection ${fm(health.projected)} > revenu ${fm(health.income)}. Limitez-vous à ${fm(health.canSpendPerDay ?? 0)}/jour.` });
  else if (health.level === 'attention') advice.push({ t: 'warn', m: `Attention : ${Math.round((health.projected / (health.income || 1)) * 100)}% du revenu sera dépensé à ce rythme.` });
  const day = today().slice(0, 7) === month ? +today().slice(8, 10) : 99;
  // après un nouveau départ, une fixe prévue avant sa date n'est pas « en retard » : juste à payer avec le nouveau budget
  for (const f of fixed) if (!f.paid && f.day && f.day <= day && f.day >= (since ? +since.slice(8, 10) : 1)) advice.push({ t: 'warn', m: `Dépense fixe « ${f.label} » (${fm(f.amount)}, le ${f.day}) pas encore cochée payée.` });
  if (health.todayHeavy) advice.push({ t: 'warn', m: `Aujourd’hui : ${fm(health.todaySpent)} dépensé, budget/jour ${fm(health.dailyBudget)}.` });
  advice.push(...notesOf(full, false));
  if (health.level === 'ok' && health.savingRate >= 20) advice.push({ t: 'good', m: `Bon rythme : ${health.savingRate}% du revenu épargné.` });

  res.json({
    month, since, health, sources, taxiIncome, salesIncome, byDay, fleet, advice, fixed,
    // dépenses du jour une par une ; leur somme = health.todaySpent
    todayItems, todayIncomes,
    ranking: vehicles.map((v) => ({ id: v.id, name: v.name, driver: v.driver_name, score: v.status.score, balance: v.status.balance, arrears: v.status.arrears })).sort((a, b) => b.score - a.score),
  });
});
// Photo d'un article du commerce : l'empreinte v (12 car.) est exigée, l'URL change avec la photo -> cache long
app.get('/api/commerce/photo/:id', async (req, res) => {
  await init();
  const r = await one('SELECT photo, photo_type FROM stock_items WHERE id=? AND photo_v=?', int(req.params.id), String(req.query.v || ''));
  if (!r?.photo) return res.status(404).end();
  res.set({ 'content-type': r.photo_type, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' }).send(r.photo);
});
// Rappels (vidange + versement) pour l'admin ou le conducteur connecté
app.get('/api/notifications', auth(), async (req, res) => {
  const driver = req.user.role === 'driver';
  const vs = driver ? await q(vehiclesQuery + ' WHERE v.driver_id=?', req.user.id) : await q(vehiclesQuery);
  res.json(notesOf(await withStatus(vs), driver));
});
// --- Conducteur ---
app.get('/api/driver/vehicles', auth('driver'), async (req, res) => res.json(await withStatus(await q(vehiclesQuery + ' WHERE v.driver_id=?', req.user.id))));
// Empreinte de tout ce que voit le conducteur : la page l'interroge toutes les quelques secondes et ne recharge que si elle change.
// shortcut: sondage court (pas de WebSocket/SSE) ; suffisant pour quelques conducteurs, passer à un canal temps réel si la flotte grossit.
app.get('/api/driver/sync', auth('driver'), async (req, res) => res.json(await autoAccept().then(() => one(`SELECT md5(concat(
  (SELECT string_agg(concat_ws(',', id, date, amount, confirmed), ';' ORDER BY id) FROM payments WHERE vehicle_id IN (SELECT id FROM vehicles WHERE driver_id=$1)), '|',
  (SELECT string_agg(concat_ws(',', id, date, kind, amount), ';' ORDER BY id) FROM loans WHERE vehicle_id IN (SELECT id FROM vehicles WHERE driver_id=$1)), '|',
  (SELECT string_agg(concat_ws(',', id, cost, paid_by, owner_share, confirmed), ';' ORDER BY id) FROM oil_changes WHERE vehicle_id IN (SELECT id FROM vehicles WHERE driver_id=$1)), '|',
  (SELECT string_agg(concat_ws(',', id, weekly_amount, start_date, current_km, last_oil_km, last_oil_date, oil_interval_km, oil_interval_days), ';' ORDER BY id) FROM vehicles WHERE driver_id=$1), '|',
  (SELECT string_agg(concat_ws(',', id, vehicle_id, date_from, date_to, pct), ';' ORDER BY id) FROM promos))) AS sig`, req.user.id))));
// Le conducteur confirme (1) ou conteste (0, raison obligatoire) un versement saisi par l'admin
app.post('/api/driver/payments/:id/confirm', auth('driver'), async (req, res) => {
  const reason = String(req.body.reason || '').trim().slice(0, 200);
  if (!req.body.ok && !reason) return bad(res, 'Indiquez la raison de la contestation');
  const ok = await run('UPDATE payments SET confirmed=?, contest_reason=? WHERE id=? AND confirmed IS NULL AND vehicle_id IN (SELECT id FROM vehicles WHERE driver_id=?)', req.body.ok ? 1 : 0, req.body.ok ? null : reason, int(req.params.id), req.user.id);
  if (!ok) return bad(res, 'Versement déjà accepté ou introuvable', 409);
  res.json({ ok: true });
});
// Le conducteur déclare un entretien (vidange : km obligatoire). S'il indique un coût, c'est lui qui a payé :
// la part du propriétaire (50 % vidange, 100 % pièce) sera déduite après validation par l'admin.
app.post('/api/driver/maint', auth('driver'), async (req, res) => {
  const v = await one('SELECT * FROM vehicles WHERE id=? AND driver_id=?', int(req.body.vehicle_id), req.user.id);
  if (!v) return res.status(404).json({ error: 'Véhicule introuvable' });
  if (req.body.kind === 'vidange' && !(int(req.body.km) > 0)) return bad(res, 'Kilométrage obligatoire');
  const m = cleanMaint({ ...req.body, date: today(), paid_by: 'driver', owner_share: req.body.kind === 'vidange' ? 50 : 100 }, v);
  if (typeof m === 'string') return bad(res, m);
  res.json({ ok: true, nextKm: await saveMaint(v, m, 1) });
});
app.post('/api/driver/km', auth('driver'), async (req, res) => {
  const km = int(req.body.km);
  if (!(km >= 0)) return bad(res, 'Kilométrage invalide');
  const ok = await run('UPDATE vehicles SET current_km=? WHERE id=? AND driver_id=?', km, int(req.body.vehicle_id), req.user.id);
  res.json({ ok: !!ok });
});

// --- MCP : Claude se connecte à l'app (lecture seule) avec une clé générée dans l'onglet App ---
// La clé n'est jamais stockée : seulement son empreinte SHA-256 (settings.mcp_key_hash).
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
A.get('/mcp-key', async (_, res) => res.json({ active: !!(await getSetting('mcp_key_hash')), created: await getSetting('mcp_key_created') }));
A.post('/mcp-key', async (_, res) => {
  const key = 'mr_' + crypto.randomBytes(24).toString('hex');
  await run("INSERT INTO settings (key,value) VALUES ('mcp_key_hash',?) ON CONFLICT (key) DO UPDATE SET value=excluded.value", sha(key));
  await run("INSERT INTO settings (key,value) VALUES ('mcp_key_created',?) ON CONFLICT (key) DO UPDATE SET value=excluded.value", today());
  res.json({ key }); // montrée une seule fois
});
A.delete('/mcp-key', async (_, res) => { await run("DELETE FROM settings WHERE key IN ('mcp_key_hash','mcp_key_created')"); res.json({ ok: true }); });
const mcpKeyOk = async (req) => {
  const key = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''), stored = await getSetting('mcp_key_hash');
  return !!(key && stored) && crypto.timingSafeEqual(Buffer.from(sha(key), 'hex'), Buffer.from(stored, 'hex'));
};
const MONTH_ARG = { type: 'object', properties: { month: { type: 'string', pattern: '^\\d{4}-\\d{2}$', description: 'Mois AAAA-MM (défaut : mois en cours)' } }, additionalProperties: false };
const NO_ARG = { type: 'object', properties: {}, additionalProperties: false };
const monthArg = (a) => { if (a.month != null && !isMonth(a.month)) throw new Error('month doit être au format AAAA-MM'); return a.month || today().slice(0, 7); };
const fleetOf = async () => (await withStatus(await q(vehiclesQuery))).map(({ photo, driver_photo, driver_phone, ...v }) => v); // ni photos ni téléphones
const KPI_DOC = `Mon Revenu : budget personnel + taxis moto/vélo loués à des conducteurs + petit commerce (achats en Chine revendus). Montants en ariary (Ar), fuseau Indian/Antananarivo.
BUDGET D'UN MOIS (health) :
- income = revenus mensuels + rentrées ponctuelles + versements taxis reçus + ventes commerce du mois.
- spent = toutes les dépenses du mois (fixes payées incluses) ; varSpent = dépenses courantes (hors fixes).
- fixedTotal / fixedPaid / fixedUnpaid = dépenses fixes (loyer, écolage…) cochées « payé » chaque mois.
- left (« Disponible ») = income − spent − fixedUnpaid − invest (achats de marchandise du mois).
- dailyBudget = budget du jour choisi (sinon (income − fixedTotal) ÷ jours) ; todaySpent = dépenses courantes du jour.
- paceGap = budget du jour × jours suivis − dépenses courantes (> 0 = en avance sur le budget).
- endSaving = ce qui restera le dernier jour du mois si le budget du jour est tenu ; daysCovered = jours que « left » tient au budget du jour.
- level : ok | attention (projection > 80 % du revenu) | lourd (projection > revenu ou left < 0).
NOUVEAU DÉPART (budget_start) : dans le mois d'un départ, revenus et dépenses d'avant sa date sont ignorés (rien n'est effacé). Un départ par mois.
CONFIGURATION : budget du jour enregistré par mois (valable jusqu'au prochain changement) ; dépenses fixes versionnées since/until (modifier ne change pas les mois passés) ; une fixe peut être payée en « dépense simple » pour un mois (skip_fixed).
TAXIS (status) : due = semaines commencées × versement (remise promo déduite) + part conducteur des entretiens + prêts ; paid = versements + avances ; balance = paid − due (< 0 = reste à payer) ; arrears = retard sur les semaines finies ; score = sérieux (payé ÷ dû au prorata, %). oil = vidange (prochaine km/date).
COMMERCE : invested = coût total ; revenue = ventes ; cogs = coût des unités vendues ; profit = revenue − cogs ; stockValue = unités restantes au coût.
COACH : score discipline /100 (moitié jours dans le budget du jour, moitié taux d'épargne, 30 % = plein) ; typicalSaving = épargne d'un mois normal = revenus mensuels + taxis attendus (hebdo × 52 ÷ 12) − fixes − budget du jour × 30.
Attention : un 13e mois ou une prime saisis en revenu mensuel gonflent typicalSaving ; ils devraient être des rentrées ponctuelles.`;
const MCP_TOOLS = {
  explain_kpis: { description: 'Définitions de tous les KPI, réglages et règles de calcul de Mon Revenu. À lire en premier.', inputSchema: NO_ARG, run: async () => ({ doc: KPI_DOC }) },
  get_overview: {
    description: 'Bilan d’un mois : santé du budget (disponible, dépenses, fixes, budget du jour, épargne fin de mois, jours couverts), conseils et résumé de la flotte.',
    inputSchema: MONTH_ARG,
    run: async (a) => {
      const month = monthArg(a), [{ since, sources, taxiIncome, salesIncome, fixed, health }, vs] = await Promise.all([monthData(month), fleetOf()]);
      return { month, since, health, sources, taxiIncome, salesIncome, fixed,
        fleet: { count: vs.length, weekly: vs.reduce((t, v) => t + v.weekly_amount, 0), arrears: vs.reduce((t, v) => t + v.status.arrears, 0), owed: vs.reduce((t, v) => t + Math.max(0, -v.status.balance), 0) } };
    },
  },
  get_coach_analysis: { description: 'Analyse du coach sur les 6 derniers mois : score discipline, série, postes de dépense, historique d’épargne, alertes, épargne d’un mois normal.', inputSchema: NO_ARG, run: coachAnalysis },
  get_budget_config: {
    description: 'Configuration du budget : budget du jour du mois, toutes les dépenses fixes (avec since/until), nouveaux départs, revenus du mois.',
    inputSchema: MONTH_ARG,
    run: async (a) => {
      const month = monthArg(a), { since, inc } = await startOf(month);
      const [daily, fixed, starts, dailyHistory, incomes] = await Promise.all([dailyOf(month),
        q('SELECT id, label, amount, day, since, until, active FROM fixed_expenses ORDER BY coalesce(day, 99), label'), startsOf(),
        q("SELECT substr(key, 14) AS from_month, value::int AS daily_budget FROM settings WHERE key LIKE 'daily_budget@%' ORDER BY key"),
        q(`SELECT id, source, amount, coalesce(once,0) AS once, date FROM incomes WHERE ${INC_SINCE} ORDER BY id`, month, since, inc)]);
      return { month, dailyBudget: daily, dailyBudgetHistory: dailyHistory, budgetStarts: starts.map((x) => x.split('|')[0]), startThisMonth: since || null, incomes, fixedExpenses: fixed };
    },
  },
  get_month_details: {
    description: 'Détail d’un mois : chaque revenu, chaque dépense (date, montant, note, fixe ou non) et les dépenses fixes avec leur statut.',
    inputSchema: MONTH_ARG,
    run: async (a) => { const d = await monthData(monthArg(a)); return { month: d.month, since: d.since, sources: d.sources, expenses: d.expenses, fixed: d.fixed, health: d.health }; },
  },
  get_taxis: {
    description: 'Flotte de taxis : chaque véhicule, son conducteur, versement hebdo, dû, payé, reste, retard, sérieux, vidange, versements, entretiens et prêts.',
    inputSchema: NO_ARG, run: fleetOf,
  },
  get_commerce: {
    description: 'Commerce : articles (coût, quantité, vendus, bénéfice), ventes, investi, stock restant, bénéfice net.',
    inputSchema: NO_ARG,
    run: async () => {
      const [items, sales] = await Promise.all([q('SELECT id, title, qty, cost, sale_price, status, bought_at FROM stock_items WHERE archived=0 ORDER BY bought_at DESC'), q('SELECT * FROM sales ORDER BY date DESC')]);
      return commerceStats(items, sales);
    },
  },
  ask_coach: {
    description: 'Pose une question au coach de l’app (réponse calculée par l’app, en français) : « je peux acheter X ? », « si je dépense X par jour ? », etc.',
    inputSchema: { type: 'object', properties: { question: { type: 'string', minLength: 1, maxLength: 500 } }, required: ['question'], additionalProperties: false },
    run: async (a) => { if (typeof a.question !== 'string' || !a.question.trim()) throw new Error('question requise'); return { reply: fallbackReply(a.question, await coachAnalysis()) }; },
  },
};
app.post('/api/mcp', mcpRoute({ // (la table est prête : le middleware /api appelle init())
  tools: MCP_TOOLS, checkKey: mcpKeyOk, info: { name: 'mon-revenu', title: 'Mon Revenu', version: '1.0.0' },
  instructions: 'Données de budget de l’utilisateur (lecture seule). Appelez explain_kpis pour comprendre les chiffres, puis get_overview / get_coach_analysis. Montants en ariary (Ar).',
}));
app.get('/api/mcp', (_, res) => res.status(405).set('allow', 'POST').json({ error: 'MCP : utilisez POST (JSON-RPC)' }));

app.use('/api', A);

app.use((err, req, res, _next) => {
  console.error(err);
  bad(res, 'Erreur serveur', 500);
});

export default app;
