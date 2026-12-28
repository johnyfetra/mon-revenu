import test from 'node:test';
import assert from 'node:assert/strict';
import { vehicleStatus, budgetHealth, commerceStats } from './calc.js';

test('taxi: dû proratisé, reste et retard', () => {
  const v = { type: 'moto', start_date: '2026-11-30', weekly_amount: 70000, current_km: 1900, last_oil_km: 0, oil_interval_km: 2000 };
  const s = vehicleStatus(v, [{ date: '2026-12-03', amount: 30000 }, { date: '2026-12-06', amount: 30000 }], '2026-12-13');
  assert.equal(s.due, 140000); // 14 jours = 2 semaines
  assert.equal(s.paid, 60000);
  assert.equal(s.balance, -80000); // reste à payer d'ici la fin de la semaine 2
  assert.equal(s.arrears, 10000); // semaine 1 (70 000) pas entièrement payée
  assert.equal(s.lateDays, 1);
  assert.deepEqual(s.unpaidWeeks.map((w) => [w.start, w.left, w.current]), [['2026-11-30', 10000, false], ['2026-12-07', 70000, true]]);
  assert.equal(s.lastPayment, '2026-12-06');
  assert.equal(s.oil.due, true);
  assert.equal(s.oil.nextKm, 2000);
  assert.equal(s.oil.kmLeft, 100);
});

test('taxi: tout payé', () => {
  const s = vehicleStatus({ type: 'velo', start_date: '2026-11-30', weekly_amount: 7000 }, [{ date: '2026-12-06', amount: 7000 }], '2026-12-06');
  assert.equal(s.balance, 0);
  assert.equal(s.lateDays, 0);
  assert.equal(s.oil, null);
});

test('budget: alerte quand la projection dépasse le revenu', () => {
  const ex = [{ date: '2026-12-01', amount: 50000 }, { date: '2026-12-10', amount: 50000 }];
  const h = budgetHealth(300000, ex, '2026-12', '2026-12-10');
  assert.equal(h.projected, 310000);
  assert.equal(h.level, 'lourd');
  assert.equal(budgetHealth(500000, ex, '2026-12', '2026-12-10').level, 'ok');
  assert.equal(budgetHealth(360000, ex, '2026-12', '2026-12-10').level, 'attention');
});

test('vidange: date prochaine et alerte à 3 jours', () => {
  const v = { type: 'moto', start_date: '2026-11-01', weekly_amount: 0, current_km: 100, last_oil_km: 0, oil_interval_km: 2000, last_oil_date: '2026-11-22', oil_interval_days: 30 };
  let o = vehicleStatus(v, [], '2026-12-10').oil;
  assert.equal(o.nextDate, '2026-12-22');
  assert.equal(o.daysLeft, 12);
  assert.equal(o.due, false);
  o = vehicleStatus(v, [], '2026-12-19').oil;
  assert.equal(o.due, true);
  assert.equal(o.byDays, true);
  assert.equal(vehicleStatus(v, [], '2026-12-24').oil.daysLeft, -2);
});

test('entretien partagé : vidange 50/50 payée par le conducteur, pièce payée par moi', () => {
  const v = { type: 'moto', start_date: '2026-11-30', weekly_amount: 70000 };
  const pay = [{ date: '2026-12-05', amount: 40000 }];
  // 7 jours = 70 000 dû ; vidange 20 000 payée par le conducteur, partagée 50/50 -> 10 000 déduits
  let s = vehicleStatus(v, pay, '2026-12-06', [{ cost: 20000, owner_share: 50, paid_by: 'driver' }]);
  assert.equal(s.due, 70000);
  assert.equal(s.paid, 50000);
  assert.equal(s.balance, -20000);
  // pièce 30 000 payée par moi, conducteur 100 % -> il doit 30 000 de plus
  s = vehicleStatus(v, pay, '2026-12-06', [{ cost: 30000, owner_share: 0, paid_by: 'owner' }]);
  assert.equal(s.due, 100000);
  // déclarée par le conducteur, pas encore validée -> rien
  s = vehicleStatus(v, pay, '2026-12-06', [{ cost: 20000, owner_share: 50, paid_by: 'driver', by_driver: 1, confirmed: null }]);
  assert.equal(s.paid, 40000);
});

test('entretien : chacun a payé sa part, rien à régler', () => {
  const s = vehicleStatus({ type: 'moto', start_date: '2026-11-30', weekly_amount: 70000 }, [], '2026-12-06', [{ cost: 40000, owner_share: 50, paid_by: 'each' }]);
  assert.equal(s.due, 70000);
  assert.equal(s.paid, 0);
});

test('entretien daté avant le début du suivi : déjà réglé, sans effet', () => {
  const v = { type: 'moto', start_date: '2026-12-21', weekly_amount: 70000 };
  const s = vehicleStatus(v, [], '2026-12-22', [{ date: '2026-12-17', cost: 40000, owner_share: 50, paid_by: 'owner' }]);
  assert.equal(s.due, 70000);
  assert.equal(s.maintOwed, 0);
});

test('semaine : 80 000 dus pour la semaine, 25 000 payés -> reste 55 000, pas de retard', () => {
  const s = vehicleStatus({ type: 'moto', start_date: '2026-12-21', weekly_amount: 80000 }, [{ date: '2026-12-22', amount: 25000 }], '2026-12-23');
  assert.equal(s.balance, -55000);
  assert.equal(s.arrears, 0);
  assert.equal(s.weekEnd, '2026-12-27');
  assert.equal(s.weekDaysLeft, 4);
  // semaine 2 : la semaine 1 n'est pas soldée -> retard 55 000
  assert.equal(vehicleStatus({ type: 'moto', start_date: '2026-12-21', weekly_amount: 80000 }, [{ date: '2026-12-22', amount: 25000 }], '2026-12-28').arrears, 55000);
});

test('promo fêtes -50 % et emprunt au conducteur', () => {
  const v = { id: 1, type: 'moto', start_date: '2026-12-21', weekly_amount: 80000 };
  const promos = [{ vehicle_id: null, date_from: '2026-12-28', date_to: '2027-01-03', pct: 50 }];
  // semaine 2 (28/12) à moitié prix : 80 000 + 40 000
  let s = vehicleStatus(v, [{ date: '2026-12-22', amount: 80000 }], '2026-12-29', [], [], promos);
  assert.equal(s.rent, 120000);
  assert.equal(s.discount, 50);
  assert.equal(s.balance, -40000);
  assert.equal(s.arrears, 0);
  // j'emprunte 100 000 : il a de l'avance ; je rembourse 30 000 en espèces
  s = vehicleStatus(v, [], '2026-12-23', [], [{ kind: 'emprunt', amount: 100000 }, { kind: 'remboursement', amount: 30000 }]);
  assert.equal(s.balance, -10000);
  assert.equal(s.loanCredit, 70000);
});

test('budget : dépenses fixes réservées et budget du jour choisi', () => {
  // revenu 600 000 ; loyer 200 000 payé (dans les dépenses), électricité 50 000 pas encore payée
  const ex = [{ date: '2026-12-01', amount: 200000, fixed_id: 1 }, { date: '2026-12-10', amount: 20000 }];
  const fixed = [{ amount: 200000, paid: true }, { amount: 50000, paid: false }];
  let h = budgetHealth(600000, ex, '2026-12', '2026-12-10', { fixed });
  assert.equal(h.left, 330000); // 600 000 − 220 000 − 50 000
  assert.equal(h.fixedUnpaid, 50000);
  assert.equal(h.avgDaily, 2000); // hors loyer
  assert.equal(h.projected, 312000); // 250 000 fixes + 2 000 × 31
  assert.equal(h.dailyBudget, 11290); // (600 000 − 250 000) / 31
  assert.equal(h.todaySpent, 20000);
  h = budgetHealth(600000, ex, '2026-12', '2026-12-10', { fixed, dailyBudget: 15000 });
  assert.equal(h.dailyBudget, 15000);
  assert.equal(h.todayHeavy, false);
});

test('commerce : bénéfice sur les unités vendues et stock restant', () => {
  const c = commerceStats([{ id: 1, qty: 10, cost: 500000 }], [{ item_id: 1, qty: 4, amount: 300000 }, { item_id: 1, qty: 2, amount: 140000 }]);
  const it = c.items[0];
  assert.equal(it.sold, 6);
  assert.equal(it.left, 4);
  assert.equal(it.cogs, 300000); // 6 × 50 000
  assert.equal(it.profit, 140000);
  assert.equal(c.stockValue, 200000);
  assert.equal(c.recovered, 88);
  // achats du mois réservés dans le reste
  assert.equal(budgetHealth(1000000, [], '2026-12', '2026-12-10', { invest: 500000 }).left, 500000);
});

test('budget: nouveau départ en cours de mois', () => {
  // départ le 23, aujourd'hui le 24 : 2 jours suivis sur 9 restants
  const ex = [{ date: '2026-12-23', amount: 20000 }, { date: '2026-12-24', amount: 10000 }];
  const h = budgetHealth(900000, ex, '2026-12', '2026-12-24', { firstDay: 23 });
  assert.equal(h.avgDaily, 15000);
  assert.equal(h.projected, 135000); // 15 000 × 9 jours
  assert.equal(h.dailyBudget, 100000); // 900 000 / 9
  assert.equal(h.canSpendPerDay, 124286); // (900 000 − 30 000) / 7
});

test('budget: métriques de décision (épargne fin de mois, jours couverts)', () => {
  // revenu 6,5 M, fixes 1,38 M à payer, 30 000 dépensés aujourd'hui (le 24), budget 30 000/jour
  const h = budgetHealth(6500000, [{ date: '2026-12-24', amount: 30000 }], '2026-12', '2026-12-24',
    { fixed: [{ amount: 1380000, paid: false }], dailyBudget: 30000, firstDay: 24 });
  assert.equal(h.left, 5090000);
  assert.equal(h.endSaving, 5090000 - 30000 * 7); // 7 jours restants après aujourd'hui
  assert.equal(h.daysCovered, 169);
  assert.equal(h.paceGap, 0);
});

test('budget: enveloppe carburant payée chaque semaine, sans double compte', () => {
  // carburant 25 000/semaine sur 31 jours = 110 714 prévus ; 2 pleins de 25 000 déjà payés (dans expenses avec fixed_id)
  const fixed = [{ amount: 110714, paid: false, paidAmount: 50000 }, { amount: 300000, paid: true }];
  const ex = [{ date: '2026-12-03', amount: 25000, fixed_id: 9 }, { date: '2026-12-10', amount: 25000, fixed_id: 9 }, { date: '2026-12-01', amount: 300000, fixed_id: 1 }, { date: '2026-12-10', amount: 20000 }];
  const h = budgetHealth(1000000, ex, '2026-12', '2026-12-10', { fixed, dailyBudget: 10000 });
  assert.equal(h.fixedPaid, 350000);
  assert.equal(h.fixedUnpaid, 60714); // reste du carburant à prévoir
  assert.equal(h.left, 1000000 - 370000 - 60714); // carburant compté une seule fois
  assert.equal(h.varSpent, 20000); // les pleins ne mangent pas le budget du jour
  assert.equal(h.todaySpent, 20000);
});

test('taxi conducteur: semaine en cours, semaines passées et dettes séparées', () => {
  const v = { type: 'velo', start_date: '2026-11-30', weekly_amount: 70000 };
  // semaine 1 payée à moitié, prêt 20 000, on est en semaine 2
  const s = vehicleStatus(v, [{ date: '2026-12-03', amount: 35000 }], '2026-12-09', [], [{ kind: 'pret', amount: 20000 }]);
  assert.equal(s.pastLeft, 35000);
  assert.equal(s.debtLeft, 20000);
  assert.equal(s.weekLeft, 70000);
  assert.equal(s.pastLeft + s.debtLeft + s.weekLeft, -s.balance);
  // semaine passée soldée, prêt remboursé en partie, semaine en cours commencée
  const t = vehicleStatus(v, [{ date: '2026-12-03', amount: 80000 }, { date: '2026-12-09', amount: 30000 }], '2026-12-09', [], [{ kind: 'pret', amount: 20000 }]);
  assert.equal(t.pastLeft, 0);
  assert.equal(t.debtLeft, 0);
  assert.equal(t.weekLeft, 50000);
});

test('budget: plaisirs, imprévus et épargne', () => {
  const ex = [{ date: '2026-12-01', amount: 10000 }, { date: '2026-12-02', amount: 30000, category: 'plaisir' },
    { date: '2026-12-03', amount: 50000, category: 'imprevu' }, { date: '2026-12-10', amount: 100000, category: 'epargne' }];
  const h = budgetHealth(1000000, ex, '2026-12', '2026-12-10', { fixed: [{ amount: 200000, paid: false }] });
  assert.deepEqual(h.split, { besoin: 210000, plaisir: 30000, imprevu: 50000, epargne: 100000 });
  assert.equal(h.varSpent, 40000); // imprévu et épargne hors budget du jour
  assert.equal(h.todaySpent, 0);
  assert.equal(h.left, 1000000 - 190000 - 200000);
  assert.equal(h.projected, 200000 + 4000 * 31 + 150000);
});

test('taxi: semaines du lundi au dimanche, contrat commencé un mardi', () => {
  const s = vehicleStatus({ type: 'moto', start_date: '2026-12-22', weekly_amount: 75000 }, [], '2026-12-28');
  assert.equal(s.weekStart, '2026-12-28');
  assert.equal(s.due, 150000);
  assert.equal(s.arrears, 75000);
  assert.deepEqual(s.unpaidWeeks.map((w) => w.start), ['2026-12-21', '2026-12-28']);
});
