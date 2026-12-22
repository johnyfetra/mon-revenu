// Calculs purs (sans DB) : situation d'un taxi et santé du budget.

const DAY = 86400000;
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
export const addDays = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const sum = (xs) => xs.reduce((s, x) => s + x.amount, 0);

// Dû = versement semaine proratisé par jour depuis la date de début (jour inclus).
export function vehicleStatus(v, payments, today) {
  const days = Math.max(0, daysBetween(v.start_date, today) + 1);
  const due = Math.round((v.weekly_amount * days) / 7);
  const paid = sum(payments);
  const balance = paid - due; // >= 0 : à jour / avance
  const daily = v.weekly_amount / 7;
  const lateDays = balance < 0 && daily > 0 ? Math.ceil(-balance / daily) : 0;
  const lastPayment = payments.map((p) => p.date).sort().at(-1) || null;
  const score = due > 0 ? Math.min(100, Math.round((paid / due) * 100)) : 100;

  let oil = null;
  if (v.type === 'moto') {
    const kmSince = (v.current_km || 0) - (v.last_oil_km || 0);
    const daysSince = v.last_oil_date ? daysBetween(v.last_oil_date, today) : null;
    const byKm = v.oil_interval_km > 0 && kmSince >= v.oil_interval_km * 0.9;
    const byDays = v.oil_interval_days > 0 && daysSince !== null && daysSince >= v.oil_interval_days - 3;
    const byDate = v.oil_interval_days > 0 && v.last_oil_date;
    oil = {
      kmSince, daysSince, due: byKm || byDays, byKm, byDays,
      kmLeft: v.oil_interval_km ? v.oil_interval_km - kmSince : null,
      nextKm: v.oil_interval_km ? (v.last_oil_km || 0) + v.oil_interval_km : null,
      nextDate: byDate ? addDays(v.last_oil_date, v.oil_interval_days) : null,
      daysLeft: byDate ? v.oil_interval_days - daysSince : null, // < 0 : date dépassée
    };
  }
  return { days, due, paid, balance, lateDays, lastPayment, score, oil };
}

// level : ok | attention (projection > 80% revenu) | lourd (projection > revenu ou déjà dépassé)
export function budgetHealth(income, expenses, month, today) {
  const [y, m] = month.split('-').map(Number);
  const dim = new Date(y, m, 0).getDate();
  const current = today.startsWith(month);
  const elapsed = current ? Number(today.slice(8, 10)) : dim;
  const spent = sum(expenses);
  const avgDaily = elapsed ? spent / elapsed : 0;
  const projected = current ? Math.round(avgDaily * dim) : spent;
  const dailyBudget = income / dim;
  const todaySpent = sum(expenses.filter((e) => e.date === today));
  const remainingDays = dim - elapsed;
  const left = income - spent;
  let level = 'ok';
  if (spent > income || projected > income) level = 'lourd';
  else if (projected > income * 0.8) level = 'attention';
  return {
    income, spent, left, projected, level, dim, elapsed,
    avgDaily: Math.round(avgDaily),
    dailyBudget: Math.round(dailyBudget),
    // ce qu'on peut encore dépenser par jour jusqu'à la fin du mois
    canSpendPerDay: current && remainingDays > 0 ? Math.max(0, Math.round(left / remainingDays)) : null,
    todaySpent,
    todayHeavy: dailyBudget > 0 && todaySpent > dailyBudget * 1.5,
    savingRate: income > 0 ? Math.round((left / income) * 100) : 0,
  };
}
