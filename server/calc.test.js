import test from 'node:test';
import assert from 'node:assert/strict';
import { vehicleStatus, budgetHealth } from './calc.js';

test('taxi: dû proratisé, reste et retard', () => {
  const v = { type: 'moto', start_date: '2026-12-01', weekly_amount: 70000, current_km: 1900, last_oil_km: 0, oil_interval_km: 2000 };
  const s = vehicleStatus(v, [{ date: '2026-12-03', amount: 30000 }, { date: '2026-12-06', amount: 30000 }], '2026-12-14');
  assert.equal(s.due, 140000); // 14 jours = 2 semaines
  assert.equal(s.paid, 60000);
  assert.equal(s.balance, -80000);
  assert.equal(s.lateDays, 8);
  assert.equal(s.lastPayment, '2026-12-06');
  assert.equal(s.oil.due, true);
  assert.equal(s.oil.nextKm, 2000);
  assert.equal(s.oil.kmLeft, 100);
});

test('taxi: tout payé', () => {
  const s = vehicleStatus({ type: 'velo', start_date: '2026-12-01', weekly_amount: 7000 }, [{ date: '2026-12-07', amount: 7000 }], '2026-12-07');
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
