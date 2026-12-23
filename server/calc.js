// Calculs purs (sans DB) : situation d'un taxi et santé du budget.

const DAY = 86400000;
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
export const addDays = (d, n) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
const sum = (xs) => xs.reduce((s, x) => s + x.amount, 0);

// Part du propriétaire dans un entretien (owner_share en %), arrondie à l'ariary.
export const ownerPart = (m) => Math.round((m.cost * m.owner_share) / 100);
// Entretien partagé :
// - payé par le conducteur : la part du propriétaire est déduite de ce que le conducteur doit (crédit) ;
// - payé par le propriétaire : la part du conducteur s'ajoute à ce qu'il doit.
// - chacun a payé sa part (each) : aucun effet sur le compte du conducteur.
// Un coût déclaré par le conducteur ne compte qu'une fois validé par l'admin.
// Un entretien daté avant le début du suivi (start) est déjà réglé : historique seulement.
export const settledBefore = (m, start) => !!(start && m.date && m.date < start);
export function maintBalance(maint, start) {
  let credit = 0, owed = 0;
  for (const m of maint) {
    if (!m.cost || settledBefore(m, start)) continue;
    if (m.paid_by === 'driver') { if (!m.by_driver || m.confirmed === 1) credit += ownerPart(m); }
    else if (m.paid_by === 'owner') owed += m.cost - ownerPart(m);
    // 'each' : chacun a payé sa part directement, rien à régler entre nous
  }
  return { credit, owed };
}

// Par semaine de contrat (à partir de start_date) : le versement de la semaine est dû en entier d'ici la fin de la semaine.
// - due : semaines commencées × versement + part conducteur des entretiens ; balance < 0 = reste à payer cette semaine
// - arrears : ce qui manque sur les semaines déjà terminées = vrai retard
export function vehicleStatus(v, payments, today, maint = []) {
  const days = Math.max(0, daysBetween(v.start_date, today) + 1);
  const weeks = Math.ceil(days / 7);
  const weekStart = weeks ? addDays(v.start_date, (weeks - 1) * 7) : v.start_date, weekEnd = addDays(weekStart, 6);
  const weekDaysLeft = Math.max(0, daysBetween(today, weekEnd)); // 0 = dernier jour de la semaine
  const rent = weeks * v.weekly_amount;
  const { credit, owed } = maintBalance(maint, v.start_date);
  const due = rent + owed;
  const paid = sum(payments) + credit;
  const balance = paid - due; // >= 0 : semaine réglée / avance
  const arrears = Math.max(0, Math.max(0, weeks - 1) * v.weekly_amount + owed - paid);
  const daily = v.weekly_amount / 7;
  const lateDays = arrears > 0 && daily > 0 ? Math.ceil(arrears / daily) : 0;
  const lastPayment = payments.map((p) => p.date).sort().at(-1) || null;
  // sérieux = rythme réel : payé / dû au prorata des jours (pas pénalisé en début de semaine)
  const pace = Math.round((v.weekly_amount * days) / 7) + owed;
  const score = pace > 0 ? Math.min(100, Math.round((paid / pace) * 100)) : 100;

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
  return { days, weeks, weekStart, weekEnd, weekDaysLeft, rent, due, paid, balance, arrears, lateDays, lastPayment, score, oil, maintCredit: credit, maintOwed: owed };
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
