import express from 'express';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { vehicleStatus, budgetHealth } from './calc.js';

const db = new Database(process.env.DB_PATH || 'data.db');
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, name TEXT NOT NULL, phone TEXT UNIQUE NOT NULL, pin_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS incomes (id INTEGER PRIMARY KEY, month TEXT NOT NULL, source TEXT NOT NULL, amount INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY, date TEXT NOT NULL, amount INTEGER NOT NULL, note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS vehicles (id INTEGER PRIMARY KEY, type TEXT NOT NULL CHECK (type IN ('moto','velo')), name TEXT NOT NULL,
  plate TEXT DEFAULT '', model TEXT DEFAULT '', driver_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  weekly_amount INTEGER NOT NULL DEFAULT 0, start_date TEXT NOT NULL,
  current_km INTEGER DEFAULT 0, last_oil_km INTEGER DEFAULT 0, last_oil_date TEXT, oil_interval_km INTEGER DEFAULT 0, oil_interval_days INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY, vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE, date TEXT NOT NULL, amount INTEGER NOT NULL, note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS oil_changes (id INTEGER PRIMARY KEY, vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE, date TEXT NOT NULL, km INTEGER NOT NULL, cost INTEGER DEFAULT 0);
`);
// Anciens numéros saisis avec espaces : on les normalise (ignoré si doublon).
try { db.exec("UPDATE users SET phone=replace(replace(replace(phone,' ',''),'.',''),'-','')"); } catch {}

const hash = (pin, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`;
const verify = (pin, stored) => {
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pin, salt, 32));
};
const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD, heure locale du serveur
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const isMonth = (s) => /^\d{4}-\d{2}$/.test(s);
const fm = (n) => `${Math.round(n).toLocaleString('fr-FR').replace(/\u202f/g, '\u00a0')} Ar`;
// Numéro saisi « 034 12 345 67 » ou « 034-12-345-67 » = 0341234567
const cleanPhone = (p) => String(p || '').replace(/[\s.\-]/g, '');
const int = (v) => (Number.isFinite(+v) ? Math.round(+v) : NaN);

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

// --- Auth ---
// Un PIN à 4 chiffres se devine vite : blocage 15 min après 5 échecs par numéro.
// shortcut: compteur en mémoire, remis à zéro au redémarrage ; passer en DB si multi-instance.
const fails = new Map();
app.get('/api/status', (_, res) => res.json({ setup: !db.prepare("SELECT 1 FROM users WHERE role='admin'").get() }));

app.post('/api/setup', (req, res) => {
  if (db.prepare("SELECT 1 FROM users WHERE role='admin'").get()) return bad(res, 'Déjà configuré', 403);
  const { name, phone, pin } = req.body;
  if (!name || !cleanPhone(phone) || !pin || String(pin).length < 4) return bad(res, 'Nom, numéro et mot de passe (4+ caractères) requis');
  db.prepare("INSERT INTO users (role,name,phone,pin_hash) VALUES ('admin',?,?,?)").run(name, cleanPhone(phone), hash(String(pin)));
  res.json({ ok: true });
});

app.post('/api/login', (req, res) => {
  const phone = cleanPhone(req.body.phone);
  const f = fails.get(phone);
  if (f && f.until > Date.now()) return bad(res, 'Trop d’essais. Réessayez dans 15 min.', 429);
  const u = db.prepare('SELECT * FROM users WHERE phone=?').get(phone);
  if (!u || !verify(String(req.body.pin || ''), u.pin_hash)) {
    const n = (f?.n || 0) + 1;
    fails.set(phone, { n: n >= 5 ? 0 : n, until: n >= 5 ? Date.now() + 15 * 60000 : 0 });
    return bad(res, 'Numéro ou code incorrect', 401);
  }
  fails.delete(phone);
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token,user_id) VALUES (?,?)').run(token, u.id);
  res.json({ token, user: { id: u.id, role: u.role, name: u.name } });
});

const auth = (role) => (req, res, next) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const u = token && db.prepare('SELECT u.id,u.role,u.name,u.phone FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').get(token);
  if (!u) return bad(res, 'Non connecté', 401);
  if (role && u.role !== role) return bad(res, 'Interdit', 403);
  req.user = u;
  req.token = token;
  next();
};
app.get('/api/me', auth(), (req, res) => res.json(req.user));
app.post('/api/logout', auth(), (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token=?').run(req.token);
  res.json({ ok: true });
});

// --- Helpers taxis ---
const paymentsOf = (id) => db.prepare('SELECT * FROM payments WHERE vehicle_id=? ORDER BY date DESC, id DESC').all(id);
const withStatus = (v) => {
  const payments = paymentsOf(v.id);
  return { ...v, payments, status: vehicleStatus(v, payments, today()) };
};
const vehiclesQuery = 'SELECT v.*, u.name AS driver_name, u.phone AS driver_phone FROM vehicles v LEFT JOIN users u ON u.id=v.driver_id';

// --- Admin ---
const A = express.Router();
A.use(auth('admin'));

A.get('/incomes', (req, res) => res.json(db.prepare('SELECT * FROM incomes WHERE month=? ORDER BY id').all(req.query.month)));
A.post('/incomes', (req, res) => {
  const { month, source } = req.body, amount = int(req.body.amount);
  if (!isMonth(month) || !source || !(amount >= 0)) return bad(res, 'Mois, source et montant requis');
  res.json(db.prepare('INSERT INTO incomes (month,source,amount) VALUES (?,?,?) RETURNING *').get(month, source, amount));
});
// Copie les sources du mois précédent (revenus récurrents)
A.post('/incomes/copy', (req, res) => {
  const { from, to } = req.body;
  if (!isMonth(from) || !isMonth(to)) return bad(res, 'Mois invalides');
  const n = db.prepare('INSERT INTO incomes (month,source,amount) SELECT ?,source,amount FROM incomes WHERE month=?').run(to, from).changes;
  res.json({ copied: n });
});
A.delete('/incomes/:id', (req, res) => res.json({ ok: !!db.prepare('DELETE FROM incomes WHERE id=?').run(req.params.id).changes }));

A.get('/expenses', (req, res) => res.json(db.prepare("SELECT * FROM expenses WHERE substr(date,1,7)=? ORDER BY date DESC, id DESC").all(req.query.month)));
A.post('/expenses', (req, res) => {
  const date = req.body.date || today(), amount = int(req.body.amount);
  if (!isDate(date) || !(amount > 0)) return bad(res, 'Date et montant requis');
  res.json(db.prepare('INSERT INTO expenses (date,amount,note) VALUES (?,?,?) RETURNING *').get(date, amount, req.body.note || ''));
});
A.delete('/expenses/:id', (req, res) => res.json({ ok: !!db.prepare('DELETE FROM expenses WHERE id=?').run(req.params.id).changes }));

A.get('/drivers', (_, res) => res.json(db.prepare("SELECT id,name,phone FROM users WHERE role='driver' ORDER BY name").all()));
A.post('/drivers', (req, res) => {
  const { name, phone, pin } = req.body;
  if (!name || !cleanPhone(phone) || !/^\d{4}$/.test(String(pin))) return bad(res, 'Nom, numéro et code à 4 chiffres requis');
  try {
    res.json(db.prepare("INSERT INTO users (role,name,phone,pin_hash) VALUES ('driver',?,?,?) RETURNING id,name,phone").get(name, cleanPhone(phone), hash(String(pin))));
  } catch {
    bad(res, 'Numéro déjà utilisé');
  }
});
A.put('/drivers/:id', (req, res) => {
  const { name, phone, pin } = req.body;
  if (pin && !/^\d{4}$/.test(String(pin))) return bad(res, 'Code à 4 chiffres');
  try {
    db.prepare("UPDATE users SET name=coalesce(?,name), phone=coalesce(?,phone) WHERE id=? AND role='driver'").run(name || null, cleanPhone(phone) || null, req.params.id);
  } catch {
    return bad(res, 'Numéro déjà utilisé');
  }
  if (pin) {
    db.prepare('UPDATE users SET pin_hash=? WHERE id=?').run(hash(String(pin)), req.params.id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(req.params.id);
  }
  res.json({ ok: true });
});
A.delete('/drivers/:id', (req, res) => res.json({ ok: !!db.prepare("DELETE FROM users WHERE id=? AND role='driver'").run(req.params.id).changes }));

const vFields = ['type', 'name', 'plate', 'model', 'driver_id', 'weekly_amount', 'start_date', 'current_km', 'last_oil_km', 'last_oil_date', 'oil_interval_km', 'oil_interval_days'];
const cleanVehicle = (b) => {
  const v = {};
  for (const k of vFields) if (b[k] !== undefined) v[k] = b[k] === '' ? null : b[k];
  for (const k of ['weekly_amount', 'current_km', 'last_oil_km', 'oil_interval_km', 'oil_interval_days', 'driver_id']) if (v[k] != null) v[k] = int(v[k]);
  return v;
};
const oilsOf = db.prepare('SELECT id, date, km, cost FROM oil_changes WHERE vehicle_id=? ORDER BY date DESC, id DESC');
A.get('/vehicles', (_, res) => res.json(db.prepare(vehiclesQuery + ' ORDER BY v.type, v.name').all().map((v) => ({ ...withStatus(v), oils: oilsOf.all(v.id) }))));
A.post('/vehicles', (req, res) => {
  const v = cleanVehicle(req.body);
  if (!['moto', 'velo'].includes(v.type) || !v.name || !isDate(v.start_date || '') || !(v.weekly_amount >= 0)) return bad(res, 'Type, nom, date de début et versement requis');
  const keys = Object.keys(v);
  const r = db.prepare(`INSERT INTO vehicles (${keys}) VALUES (${keys.map(() => '?')})`).run(...keys.map((k) => v[k]));
  res.json({ id: r.lastInsertRowid });
});
A.put('/vehicles/:id', (req, res) => {
  const v = cleanVehicle(req.body);
  delete v.type;
  const keys = Object.keys(v);
  if (!keys.length) return bad(res, 'Rien à modifier');
  db.prepare(`UPDATE vehicles SET ${keys.map((k) => k + '=?')} WHERE id=?`).run(...keys.map((k) => v[k]), req.params.id);
  res.json({ ok: true });
});
A.delete('/vehicles/:id', (req, res) => res.json({ ok: !!db.prepare('DELETE FROM vehicles WHERE id=?').run(req.params.id).changes }));

A.post('/vehicles/:id/payments', (req, res) => {
  const date = req.body.date || today(), amount = int(req.body.amount);
  if (!isDate(date) || !(amount > 0)) return bad(res, 'Date et montant requis');
  res.json(db.prepare('INSERT INTO payments (vehicle_id,date,amount,note) VALUES (?,?,?,?) RETURNING *').get(req.params.id, date, amount, req.body.note || ''));
});
A.delete('/payments/:id', (req, res) => res.json({ ok: !!db.prepare('DELETE FROM payments WHERE id=?').run(req.params.id).changes }));

A.get('/vehicles/:id/oil', (req, res) => res.json(db.prepare('SELECT * FROM oil_changes WHERE vehicle_id=? ORDER BY date DESC').all(req.params.id)));
A.post('/vehicles/:id/oil', (req, res) => {
  const date = req.body.date || today(), km = int(req.body.km), cost = int(req.body.cost || 0);
  if (!isDate(date) || !(km >= 0)) return bad(res, 'Date et kilométrage requis');
  db.transaction(() => {
    db.prepare('INSERT INTO oil_changes (vehicle_id,date,km,cost) VALUES (?,?,?,?)').run(req.params.id, date, km, cost);
    db.prepare('UPDATE vehicles SET last_oil_km=?, last_oil_date=?, current_km=max(current_km,?) WHERE id=?').run(km, date, km, req.params.id);
    // le coût de la vidange est aussi une dépense
    if (cost > 0) db.prepare('INSERT INTO expenses (date,amount,note) VALUES (?,?,?)').run(date, cost, 'Vidange');
  })();
  const v = db.prepare('SELECT last_oil_km, oil_interval_km FROM vehicles WHERE id=?').get(req.params.id);
  res.json({ ok: true, nextKm: v?.oil_interval_km ? v.last_oil_km + v.oil_interval_km : null });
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
const notesOf = (vehicles, forDriver) => vehicles.flatMap((v) => [oilAlert(v), payAlert(v, forDriver)]).filter(Boolean);

// KPI pour décider
A.get('/dashboard', (req, res) => {
  const month = isMonth(req.query.month) ? req.query.month : today().slice(0, 7);
  const sources = db.prepare('SELECT source, amount FROM incomes WHERE month=?').all(month);
  const expenses = db.prepare('SELECT date, amount, note FROM expenses WHERE substr(date,1,7)=?').all(month);
  const taxiIncome = db.prepare('SELECT coalesce(sum(amount),0) s FROM payments WHERE substr(date,1,7)=?').get(month).s;
  const health = budgetHealth(sources.reduce((s, x) => s + x.amount, 0) + taxiIncome, expenses, month, today());

  const byDay = {};
  for (const e of expenses) byDay[e.date] = (byDay[e.date] || 0) + e.amount;
  const vehicles = db.prepare(vehiclesQuery).all().map(withStatus).map(({ payments, ...v }) => v);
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
  advice.push(...notesOf(vehicles, false));
  if (health.level === 'ok' && health.savingRate >= 20) advice.push({ t: 'good', m: `Bon rythme : ${health.savingRate}% du revenu épargné.` });

  res.json({
    month, health, sources, taxiIncome, byDay, fleet, advice,
    // dépenses du jour une par une ; leur somme = health.todaySpent
    todayItems: db.prepare('SELECT id, amount, note FROM expenses WHERE date=? ORDER BY id DESC').all(today()),
    ranking: vehicles.map((v) => ({ id: v.id, name: v.name, driver: v.driver_name, score: v.status.score, balance: v.status.balance })).sort((a, b) => b.score - a.score),
  });
});
// Rappels (vidange + versement) pour l'admin ou le conducteur connecté
app.get('/api/notifications', auth(), (req, res) => {
  const driver = req.user.role === 'driver';
  const vs = driver ? db.prepare(vehiclesQuery + ' WHERE v.driver_id=?').all(req.user.id) : db.prepare(vehiclesQuery).all();
  res.json(notesOf(vs.map(withStatus), driver));
});
// --- Conducteur ---
app.get('/api/driver/vehicles', auth('driver'), (req, res) => res.json(db.prepare(vehiclesQuery + ' WHERE v.driver_id=?').all(req.user.id).map(withStatus)));
app.post('/api/driver/km', auth('driver'), (req, res) => {
  const km = int(req.body.km);
  if (!(km >= 0)) return bad(res, 'Kilométrage invalide');
  const ok = db.prepare('UPDATE vehicles SET current_km=? WHERE id=? AND driver_id=?').run(km, req.body.vehicle_id, req.user.id).changes;
  res.json({ ok: !!ok });
});

app.use('/api', A);

app.use((err, req, res, _next) => {
  console.error(err);
  bad(res, 'Erreur serveur', 500);
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Mes Revenus sur http://localhost:${port}`));
