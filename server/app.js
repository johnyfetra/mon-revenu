import express from 'express';
import pg from 'pg';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { vehicleStatus, budgetHealth } from './calc.js';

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
CREATE INDEX IF NOT EXISTS payments_vehicle ON payments(vehicle_id);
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
const fm = (n) => `${Math.round(n).toLocaleString('fr-FR').replace(/\u202f/g, '\u00a0')} Ar`;
// Numéro saisi « 034 12 345 67 » ou « 034-12-345-67 » = 0341234567
const cleanPhone = (p) => String(p || '').replace(/[\s.\-]/g, '');
// Photo optionnelle : image déjà réduite côté client, stockée en data URL (~50 Ko). '' = supprimer.
const cleanPhoto = (p) => (p === '' ? '' : typeof p === 'string' && p.length < 400_000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(p) ? p : undefined);
const int = (v) => (Number.isFinite(+v) ? Math.round(+v) : NaN);

const app = express();
app.use(express.json({ limit: '1mb' }));
const PUB = fileURLToPath(new URL('../public', import.meta.url));
// Version = empreinte des fichiers de public/ : un déploiement qui change un fichier déclenche la mise à jour des apps.
const VERSION = (() => {
  const h = crypto.createHash('sha1');
  for (const f of fs.readdirSync(PUB).sort()) if (fs.statSync(`${PUB}/${f}`).isFile()) h.update(f).update(fs.readFileSync(`${PUB}/${f}`));
  return h.digest('hex').slice(0, 10);
})();
const SW = fs.readFileSync(new URL('./sw.js', import.meta.url), 'utf8').replaceAll('__VERSION__', VERSION);
app.get('/sw.js', (_, res) => res.set({ 'content-type': 'text/javascript', 'cache-control': 'no-cache' }).send(SW));
app.get('/api/version', (_, res) => res.json({ version: VERSION }));
app.use(express.static(PUB, { setHeaders: (res) => res.set('cache-control', 'no-cache') }));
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
// Une requête pour tous les versements des véhicules demandés (pas une par véhicule)
const withStatus = async (vs) => {
  const ps = vs.length ? await q('SELECT * FROM payments WHERE vehicle_id = ANY(?) ORDER BY date DESC, id DESC', vs.map((v) => v.id)) : [];
  return vs.map((v) => { const payments = ps.filter((p) => p.vehicle_id === v.id); return { ...v, payments, status: vehicleStatus(v, payments, today()) }; });
};
const vehiclesQuery = 'SELECT v.*, u.name AS driver_name, u.phone AS driver_phone, u.photo AS driver_photo FROM vehicles v LEFT JOIN users u ON u.id=v.driver_id';

// --- Admin ---
const A = express.Router();
A.use(auth('admin'));

A.get('/incomes', async (req, res) => res.json(await q('SELECT * FROM incomes WHERE month=? ORDER BY id', req.query.month)));
A.post('/incomes', async (req, res) => {
  const { month, source } = req.body, amount = int(req.body.amount);
  if (!isMonth(month) || !source || !(amount >= 0)) return bad(res, 'Mois, source et montant requis');
  res.json(await one('INSERT INTO incomes (month,source,amount) VALUES (?,?,?) RETURNING *', month, source, amount));
});
// Copie les sources du mois précédent (revenus récurrents)
A.post('/incomes/copy', async (req, res) => {
  const { from, to } = req.body;
  if (!isMonth(from) || !isMonth(to)) return bad(res, 'Mois invalides');
  const n = await run('INSERT INTO incomes (month,source,amount) SELECT ?,source,amount FROM incomes WHERE month=?', to, from);
  res.json({ copied: n });
});
A.delete('/incomes/:id', async (req, res) => res.json({ ok: !!(await run('DELETE FROM incomes WHERE id=?', int(req.params.id))) }));

A.get('/expenses', async (req, res) => res.json(await q('SELECT * FROM expenses WHERE substr(date,1,7)=? ORDER BY date DESC, id DESC', req.query.month)));
A.post('/expenses', async (req, res) => {
  const date = req.body.date || today(), amount = int(req.body.amount);
  if (!isDate(date) || !(amount > 0)) return bad(res, 'Date et montant requis');
  res.json(await one('INSERT INTO expenses (date,amount,note) VALUES (?,?,?) RETURNING *', date, amount, req.body.note || ''));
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
A.get('/vehicles', async (_, res) => {
  const vs = await withStatus(await q(vehiclesQuery + ' ORDER BY v.type, v.name'));
  const oils = await q('SELECT id, vehicle_id, date, km, cost, by_driver FROM oil_changes ORDER BY date DESC, id DESC');
  res.json(vs.map((v) => ({ ...v, oils: oils.filter((o) => o.vehicle_id === v.id) })));
});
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
  res.json(await one('INSERT INTO payments (vehicle_id,date,amount,note) VALUES (?,?,?,?) RETURNING *', int(req.params.id), date, amount, req.body.note || ''));
});
A.delete('/payments/:id', async (req, res) => res.json({ ok: !!(await run('DELETE FROM payments WHERE id=?', int(req.params.id))) }));

// Vidange + mise à jour du véhicule (+ dépense) dans une seule transaction ; renvoie le km de la prochaine.
async function saveOil(id, date, km, cost, byDriver) {
  const c = await pool.connect();
  const x = (sql, ...p) => c.query(toPg(sql), p);
  try {
    await x('BEGIN');
    await x('INSERT INTO oil_changes (vehicle_id,date,km,cost,by_driver) VALUES (?,?,?,?,?)', id, date, km, cost, byDriver);
    const v = (await x('UPDATE vehicles SET last_oil_km=?, last_oil_date=?, current_km=GREATEST(current_km,?) WHERE id=? RETURNING last_oil_km, oil_interval_km', km, date, km, id)).rows[0];
    // le coût de la vidange est aussi une dépense
    if (cost > 0) await x('INSERT INTO expenses (date,amount,note) VALUES (?,?,?)', date, cost, 'Vidange');
    await x('COMMIT');
    return v?.oil_interval_km ? v.last_oil_km + v.oil_interval_km : null;
  } catch (e) {
    await x('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
A.get('/vehicles/:id/oil', async (req, res) => res.json(await q('SELECT * FROM oil_changes WHERE vehicle_id=? ORDER BY date DESC', int(req.params.id))));
A.post('/vehicles/:id/oil', async (req, res) => {
  const date = req.body.date || today(), km = int(req.body.km), cost = int(req.body.cost || 0);
  if (!isDate(date) || !(km >= 0)) return bad(res, 'Date et kilométrage requis');
  if (!(await one('SELECT 1 FROM vehicles WHERE id=?', int(req.params.id)))) return bad(res, 'Véhicule introuvable', 404);
  res.json({ ok: true, nextKm: await saveOil(int(req.params.id), date, km, cost, 0) });
});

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
// Rappel versement dès 2 jours de retard (versements tous les 2-4 jours), rouge à partir de 4.
const LATE_REMIND = 2;
function payAlert(v, forDriver) {
  const s = v.status;
  if (s.lateDays < LATE_REMIND) return null;
  const left = fm(-s.balance);
  return {
    kind: 'pay', t: s.lateDays >= 4 ? 'bad' : 'warn', id: v.id,
    m: forDriver ? `${v.name} : pensez à verser ${left} (retard ~${s.lateDays} j).` : `${v.name} (${v.driver_name || 'sans conducteur'}) : reste ${left} à verser (~${s.lateDays} j de retard).`,
  };
}
const contestAlert = (v) => {
  const n = v.payments.filter((p) => p.confirmed === 0);
  return n.length ? { kind: 'pay', t: 'bad', id: v.id, m: `${v.name} : ${v.driver_name || 'le conducteur'} conteste ${n.length} versement${n.length > 1 ? 's' : ''} (${n.map((p) => `${frDate(p.date)} ${fm(p.amount)}`).join(', ')}).` } : null;
};
const notesOf = (vehicles, forDriver) => vehicles.flatMap((v) => [oilAlert(v), payAlert(v, forDriver), forDriver ? null : contestAlert(v)]).filter(Boolean);

// KPI pour décider
A.get('/dashboard', async (req, res) => {
  const month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7);
  const [sources, expenses, { s: taxiIncome }, todayItems, rows] = await Promise.all([
    q('SELECT source, amount FROM incomes WHERE month=?', month),
    q('SELECT date, amount, note FROM expenses WHERE substr(date,1,7)=?', month),
    one('SELECT coalesce(sum(amount),0) s FROM payments WHERE substr(date,1,7)=?', month),
    q('SELECT id, amount, note FROM expenses WHERE date=? ORDER BY id DESC', today()),
    q(vehiclesQuery),
  ]);
  const health = budgetHealth(sources.reduce((s, x) => s + x.amount, 0) + taxiIncome, expenses, month, today());

  const byDay = {};
  for (const e of expenses) byDay[e.date] = (byDay[e.date] || 0) + e.amount;
  const full = await withStatus(rows), vehicles = full.map(({ payments, photo, driver_photo, ...v }) => v);
  const fleet = {
    count: vehicles.length,
    weekly: vehicles.reduce((s, v) => s + v.weekly_amount, 0),
    owed: vehicles.reduce((s, v) => s + Math.max(0, -v.status.balance), 0),
    late: vehicles.filter((v) => v.status.balance < 0).length,
    oilDue: vehicles.filter((v) => v.status.oil?.due).length,
  };

  const advice = [];
  if (health.level === 'lourd') advice.push({ t: 'bad', m: `Dépenses lourdes : projection ${fm(health.projected)} > revenu ${fm(health.income)}. Limitez-vous à ${fm(health.canSpendPerDay ?? 0)}/jour.` });
  else if (health.level === 'attention') advice.push({ t: 'warn', m: `Attention : ${Math.round((health.projected / (health.income || 1)) * 100)}% du revenu sera dépensé à ce rythme.` });
  if (health.todayHeavy) advice.push({ t: 'warn', m: `Aujourd’hui : ${fm(health.todaySpent)} dépensé, budget/jour ${fm(health.dailyBudget)}.` });
  advice.push(...notesOf(full, false));
  if (health.level === 'ok' && health.savingRate >= 20) advice.push({ t: 'good', m: `Bon rythme : ${health.savingRate}% du revenu épargné.` });

  res.json({
    month, health, sources, taxiIncome, byDay, fleet, advice,
    // dépenses du jour une par une ; leur somme = health.todaySpent
    todayItems,
    ranking: vehicles.map((v) => ({ id: v.id, name: v.name, driver: v.driver_name, score: v.status.score, balance: v.status.balance })).sort((a, b) => b.score - a.score),
  });
});
// Rappels (vidange + versement) pour l'admin ou le conducteur connecté
app.get('/api/notifications', auth(), async (req, res) => {
  const driver = req.user.role === 'driver';
  const vs = driver ? await q(vehiclesQuery + ' WHERE v.driver_id=?', req.user.id) : await q(vehiclesQuery);
  res.json(notesOf(await withStatus(vs), driver));
});
// --- Conducteur ---
app.get('/api/driver/vehicles', auth('driver'), async (req, res) => res.json(await withStatus(await q(vehiclesQuery + ' WHERE v.driver_id=?', req.user.id))));
// Le conducteur confirme (1) ou conteste (0) un versement saisi par l'admin
app.post('/api/driver/payments/:id/confirm', auth('driver'), async (req, res) => {
  const ok = await run('UPDATE payments SET confirmed=? WHERE id=? AND vehicle_id IN (SELECT id FROM vehicles WHERE driver_id=?)', req.body.ok ? 1 : 0, int(req.params.id), req.user.id);
  res.json({ ok: !!ok });
});
// Le conducteur déclare une vidange faite : km obligatoire, pas de coût (c'est l'admin qui gère l'argent)
app.post('/api/driver/oil', auth('driver'), async (req, res) => {
  const km = int(req.body.km);
  const v = await one("SELECT id FROM vehicles WHERE id=? AND driver_id=? AND type='moto'", int(req.body.vehicle_id), req.user.id);
  if (!v) return res.status(404).json({ error: 'Véhicule introuvable' });
  if (!(km > 0)) return bad(res, 'Kilométrage obligatoire');
  res.json({ ok: true, nextKm: await saveOil(v.id, today(), km, 0, 1) });
});
app.post('/api/driver/km', auth('driver'), async (req, res) => {
  const km = int(req.body.km);
  if (!(km >= 0)) return bad(res, 'Kilométrage invalide');
  const ok = await run('UPDATE vehicles SET current_km=? WHERE id=? AND driver_id=?', km, int(req.body.vehicle_id), req.user.id);
  res.json({ ok: !!ok });
});

app.use('/api', A);

app.use((err, req, res, _next) => {
  console.error(err);
  bad(res, 'Erreur serveur', 500);
});

export default app;
