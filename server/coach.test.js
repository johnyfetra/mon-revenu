import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetHealth } from './calc.js';
import { analyze, fallbackReply } from './coach.js';

// mois en cours : départ le 22, budget 30 000/jour, dépassé le 23
const exp = [{ date: '2026-12-22', amount: 20000, note: 'Taxi-be matin' }, { date: '2026-12-23', amount: 45000, note: 'repas midi' }, { date: '2026-12-24', amount: 10000, note: 'taxi-be' }];
const fixed = [{ label: 'Loyer', amount: 300000, day: 25, paid: false }];
const cur = { month: '2026-12', since: '2026-12-22', sources: [{ source: 'Salaire', amount: 1000000, once: 0 }], expenses: exp, fixed,
  health: budgetHealth(1000000, exp, '2026-12', '2026-12-24', { fixed, dailyBudget: 30000, firstDay: 22 }) };

test('coach: discipline, série, postes de dépense, alertes', () => {
  const a = analyze([cur], '2026-12-24', { weekly: 70000, arrears: 0, late: 0 });
  assert.equal(a.trackedDays, 3);
  assert.equal(a.disciplinePct, 67); // 2 jours sur 3 dans le budget
  assert.equal(a.streak, 1); // seul aujourd'hui depuis le dépassement du 23
  assert.deepEqual(a.overDays.map((d) => d.over), [15000]);
  assert.equal(a.topCategories[0].name, 'repas');
  assert.equal(a.topCategories[1].name, 'taxi'); // « Taxi-be matin » + « taxi-be » regroupés
  assert.equal(a.topCategories[1].total, 30000);
  assert.ok(a.alerts.some((x) => x.m.includes('Loyer'))); // à payer dans moins de 3 jours
  assert.equal(a.typicalSaving, 1000000 + Math.round((70000 * 52) / 12) - 300000 - 30000 * 30);
});

test('coach: réponse sans IA selon la question', () => {
  const a = analyze([cur], '2026-12-24');
  assert.match(fallbackReply('Combien je peux épargner ?', a), /par mois/);
  assert.match(fallbackReply('où va mon argent', a), /repas/);
  assert.match(fallbackReply('à quoi faire attention', a), /Loyer/);
});
