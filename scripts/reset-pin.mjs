// Réinitialise le code d'un compte directement dans la base (code oublié).
// Usage : node --env-file=.env.local scripts/reset-pin.mjs 0341234567
import pg from 'pg';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';

const phone = String(process.argv[2] || '').replace(/[\s.\-()]/g, '').replace(/^(\+|00)?261(?=\d{9}$)/, '0');
if (!phone) { console.error('Usage : node --env-file=.env.local scripts/reset-pin.mjs <numéro>'); process.exit(1); }
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const pin = (await rl.question('Nouveau code : ')).trim();
rl.close();
if (pin.length < 4) { console.error('4 caractères minimum'); process.exit(1); }

const salt = crypto.randomBytes(16).toString('hex'); // même format que server/app.js
const hash = `${salt}:${crypto.scryptSync(pin, salt, 32).toString('hex')}`;
const c = new pg.Client(process.env.DATABASE_URL);
await c.connect();
const r = await c.query('UPDATE users SET pin_hash=$1 WHERE phone=$2 RETURNING id, role, name', [hash, phone]);
if (!r.rowCount) console.error('Aucun compte avec ce numéro');
else {
  await c.query('DELETE FROM sessions WHERE user_id=$1', [r.rows[0].id]);
  await c.query('DELETE FROM login_fails WHERE phone=$1', [phone]);
  console.log(`Code changé pour ${r.rows[0].name} (${r.rows[0].role}).`);
}
await c.end();
