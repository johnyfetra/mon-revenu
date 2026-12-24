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
  assert.match(fallbackReply('Combien je peux épargner ?', a), /Si rien ne change : 200\s000\sAr dépensés de plus/); // épargne négative dite en clair
  assert.match(fallbackReply('où va mon argent', a), /repas/);
  assert.match(fallbackReply('à quoi faire attention', a), /Loyer/);
});

test('cerveau : montants écrits de plusieurs façons', async () => {
  const { parseAmounts } = await import('./coach.js');
  assert.deepEqual(parseAmounts('un téléphone à 800k'), [800000]);
  assert.deepEqual(parseAmounts('800 000 Ar'), [800000]);
  assert.deepEqual(parseAmounts('1,5 million'), [1500000]);
  assert.deepEqual(parseAmounts('objectif 5M'), [5000000]);
  assert.deepEqual(parseAmounts('mon 13e mois'), []); // pas un montant
});

test('cerveau : comprend la phrase (fautes, sans accents, malgache)', async () => {
  const { understand } = await import('./coach.js');
  const a = analyze([cur], '2026-12-24');
  const i = (q) => understand(q, a).intent;
  assert.equal(i('mon salire dec est avec 13 emem c pouquoi il est doublé'), 'exceptional');
  assert.equal(i('est ce que je peux acheter un telephone a 800k'), 'afford');
  assert.equal(i('si je dépense 50 000 par jour ?'), 'whatif');
  assert.equal(i('je veux epargner 2 millions par mois'), 'goal');
  assert.equal(i('combien jai depense en taxi be'), 'category');
  assert.equal(i('j ai dépensé combien hier'), 'yesterday');
  assert.equal(i('quel est mon epagne'), 'saving'); // faute de frappe
  assert.equal(i('ohatrinona ny tahiry'), 'saving'); // malgache
  assert.equal(i('donne moi des conseils'), 'advice');
  assert.equal(i('mes charges fixes'), 'fixed');
});

test('cerveau : réponses calculées', () => {
  const a = analyze([cur], '2026-12-24');
  assert.match(fallbackReply('mon salaire est doublé avec le 13e mois', a), /salaire normal est de 500\s000\sAr/);
  assert.match(fallbackReply('je peux acheter un truc à 100k ?', a), /^Oui/);
  assert.match(fallbackReply('je peux acheter une voiture à 50 millions ?', a), /^Pas maintenant/);
  assert.match(fallbackReply('si je dépense 20 000 par jour', a), /Si vous dépensez 20\s000\sAr par jour/);
});
