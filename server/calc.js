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

// Semaines du lundi au dimanche, à partir de la semaine qui contient start_date : le versement de chaque semaine
// est dû en entier d'ici le dimanche (même la 1re semaine, si le contrat commence en milieu de semaine).
export const mondayOf = (d) => addDays(d, -((new Date(d + 'T00:00Z').getUTCDay() + 6) % 7));
// - due : semaines commencées × versement + part conducteur des entretiens ; balance < 0 = reste à payer cette semaine
// - arrears : ce qui manque sur les semaines déjà terminées = vrai retard
// Remise (promo) d'une semaine : la plus forte promo qui couvre le 1er jour de la semaine (vehicle_id null = tous).
export const weekDiscount = (v, weekStart, promos = []) =>
  Math.max(0, ...promos.filter((p) => (p.vehicle_id == null || p.vehicle_id === v.id) && p.date_from <= weekStart && weekStart <= p.date_to).map((p) => p.pct));
// Emprunts : j'emprunte au conducteur (il a « payé d'avance »), je le rembourse en espèces, ou je lui prête (il doit plus).
export function loanBalance(loans = []) {
  let credit = 0, owed = 0;
  for (const l of loans) {
    if (l.kind === 'emprunt') credit += l.amount;
    else if (l.kind === 'remboursement') credit -= l.amount;
    else if (l.kind === 'pret') owed += l.amount;
  }
  return { credit, owed };
}
export function vehicleStatus(v, payments, today, maint = [], loans = [], promos = []) {
  const start = mondayOf(v.start_date);
  const days = Math.max(0, daysBetween(start, today) + 1);
  const weeks = Math.ceil(days / 7);
  const weekStart = weeks ? addDays(start, (weeks - 1) * 7) : start, weekEnd = addDays(weekStart, 6);
  const weekDaysLeft = Math.max(0, daysBetween(today, weekEnd)); // 0 = dernier jour de la semaine
  // versement de chaque semaine commencée, remise déduite
  const weekDue = Array.from({ length: weeks }, (_, i) => Math.round((v.weekly_amount * (100 - weekDiscount(v, addDays(start, i * 7), promos))) / 100));
  const rent = weekDue.reduce((t, x) => t + x, 0);
  const discount = weeks ? weekDiscount(v, weekStart, promos) : 0;
  const m = maintBalance(maint, v.start_date), l = loanBalance(loans);
  const credit = m.credit, owed = m.owed;
  const due = rent + owed + l.owed;
  const paid = sum(payments) + credit + l.credit;
  const balance = paid - due; // >= 0 : semaine réglée / avance
  const arrears = Math.max(0, rent - (weekDue.at(-1) || 0) + owed + l.owed - paid);
  // retard découpé pour le conducteur : les versements couvrent d'abord les semaines passées, puis les dettes (prêts, part d'entretien)
  const pastLeft = Math.min(arrears, Math.max(0, rent - (weekDue.at(-1) || 0) - paid));
  const debtLeft = arrears - pastLeft;
  const weekLeft = Math.max(0, -balance - arrears); // reste sur la semaine en cours
  const weekPaid = Math.max(0, (weekDue.at(-1) || 0) - weekLeft); // déjà couvert sur la semaine en cours
  const daily = v.weekly_amount / 7;
  const lateDays = arrears > 0 && daily > 0 ? Math.ceil(arrears / daily) : 0;
  // semaines pas (entièrement) payées, de la plus ancienne à la plus récente : même ordre que pastLeft / weekLeft
  // (l'argent couvre d'abord les semaines passées, puis les dettes, puis la semaine en cours)
  let pool = paid;
  const unpaidWeeks = weekDue.map((d, i) => {
    if (i === weeks - 1) pool = Math.max(0, pool - owed - l.owed);
    const left = d - Math.min(d, Math.max(0, pool)); pool -= d;
    const from = addDays(start, i * 7);
    return { start: from, end: addDays(from, 6), due: d, left, current: i === weeks - 1 };
  }).filter((w) => w.left > 0);
  const lastPayment = payments.map((p) => p.date).sort().at(-1) || null;
  // sérieux = rythme réel : payé / dû au prorata des jours (pas pénalisé en début de semaine)
  const pace = Math.round(((weekDue.at(-1) ?? v.weekly_amount) * days) / 7) + owed + l.owed;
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
  return { days, weeks, weekStart, weekEnd, weekDaysLeft, rent, discount, due, paid, balance, arrears, pastLeft, debtLeft, weekLeft, weekPaid, unpaidWeeks, lateDays, lastPayment, score, oil, maintCredit: credit, maintOwed: owed, loanCredit: l.credit, loanOwed: l.owed };
}

// level : ok | attention (projection > 80% revenu) | lourd (projection > revenu ou déjà dépassé)
// Budget du mois.
// - fixed : dépenses fixes du mois [{ amount, paid, paidAmount? }] ; payées, elles sont aussi dans expenses (avec fixed_id).
// - dailyBudget : budget du jour choisi (sinon : (revenu − fixes) ÷ jours du mois).
// - firstDay : jour du « nouveau départ » dans ce mois (moyenne et budget du jour comptés à partir de ce jour).
// « Reste » = revenu − dépensé − fixes pas encore payées. Moyenne, projection et budget du jour portent sur les
// dépenses courantes (hors fixes), les fixes sont ajoutées une fois à la projection.
// Catégorie d'une dépense courante : besoin (défaut), plaisir (resto, sortie…), imprévu, épargne (argent mis de côté).
// Imprévus et épargne sortent du budget du jour (comptés une fois, comme les fixes) pour ne pas fausser la moyenne.
export const CATS = ['besoin', 'plaisir', 'imprevu', 'epargne'];
const oneOff = (e) => e.category === 'imprevu' || e.category === 'epargne';
export function budgetHealth(income, expenses, month, today, { fixed = [], dailyBudget: chosen = 0, invest = 0, firstDay = 1 } = {}) {
  const [y, m] = month.split('-').map(Number);
  const dim = new Date(y, m, 0).getDate();
  const current = today.startsWith(month);
  const elapsed = current ? Number(today.slice(8, 10)) : dim;
  const span = dim - firstDay + 1, counted = Math.max(0, elapsed - firstDay + 1); // jours suivis dans le mois
  const spent = sum(expenses);
  const loose = expenses.filter((e) => !e.fixed_id);
  const variable = loose.filter((e) => !oneOff(e)), extra = sum(loose.filter(oneOff));
  const varSpent = sum(variable);
  const cat = (c) => sum(loose.filter((e) => (e.category || 'besoin') === c));
  // paidAmount : déjà payé sur la fixe (une enveloppe hebdo peut être payée en partie) ; sinon tout ou rien selon paid
  const fixedTotal = sum(fixed), fixedPaid = fixed.reduce((t, f) => t + Math.min(f.amount, f.paidAmount ?? (f.paid ? f.amount : 0)), 0), fixedUnpaid = fixedTotal - fixedPaid;
  // vue globale : besoins = fixes du mois + dépenses courantes « besoin »
  const split = { besoin: fixedTotal + cat('besoin'), plaisir: cat('plaisir'), imprevu: cat('imprevu'), epargne: cat('epargne') };
  const avgDaily = counted ? varSpent / counted : 0;
  // invest : achats de marchandise du mois (commerce), comptés une fois comme les fixes
  const projected = (current ? Math.round(fixedTotal + avgDaily * span) + extra : spent + fixedUnpaid) + invest;
  const dailyBudget = chosen > 0 ? chosen : Math.max(0, (income - fixedTotal) / span);
  const todaySpent = sum(variable.filter((e) => e.date === today));
  const remainingDays = dim - elapsed;
  const left = income - spent - fixedUnpaid - invest;
  let level = 'ok';
  if (left < 0 || projected > income) level = 'lourd';
  else if (projected > income * 0.8) level = 'attention';
  const db = Math.round(dailyBudget);
  return {
    income, spent, left, projected, level, split, dim, elapsed, fixedTotal, fixedPaid, fixedUnpaid, invest, varSpent,
    remainingDays: current ? remainingDays : 0,
    // épargne à la fin du mois si le budget du jour est respecté chaque jour restant (aujourd'hui : ce qui reste du budget)
    endSaving: current ? left - Math.max(0, db - todaySpent) - db * remainingDays : left,
    // nombre de jours que le « reste » couvre au rythme du budget du jour (au-delà de la fin du mois si le salaire doit durer)
    daysCovered: db > 0 ? Math.floor(Math.max(0, left) / db) : null,
    // dépenses courantes comparées au budget prévu depuis le début du suivi (> 0 = en avance sur le budget)
    paceGap: db * counted - varSpent,
    avgDaily: Math.round(avgDaily),
    dailyBudget: Math.round(dailyBudget), dailyBudgetChosen: chosen > 0,
    // ce qu'on peut encore dépenser par jour jusqu'à la fin du mois (fixes à payer déjà réservées)
    canSpendPerDay: current && remainingDays > 0 ? Math.max(0, Math.round(left / remainingDays)) : null,
    todaySpent,
    todayHeavy: dailyBudget > 0 && todaySpent > dailyBudget * 1.5,
    savingRate: income > 0 ? Math.round((left / income) * 100) : 0,
  };
}

// Commerce (achats en Chine revendus à Madagascar) : coût de revient au prorata des unités vendues.
// bénéfice = ventes − coût unitaire × unités vendues ; stock = unités restantes × coût unitaire.
export function commerceStats(items, sales) {
  let invested = 0, revenue = 0, cogs = 0, stockValue = 0;
  const out = items.map((it) => {
    const ss = sales.filter((s) => s.item_id === it.id);
    const sold = ss.reduce((t, s) => t + s.qty, 0), rev = ss.reduce((t, s) => t + s.amount, 0);
    const unit = it.qty > 0 ? it.cost / it.qty : 0, left = Math.max(0, it.qty - sold);
    const cost = Math.round(unit * Math.min(sold, it.qty));
    invested += it.cost; revenue += rev; cogs += cost; stockValue += Math.round(unit * left);
    return { ...it, sales: ss, sold, left, revenue: rev, cogs: cost, profit: rev - cost, unit: Math.round(unit) };
  });
  return { items: out, invested, revenue, cogs, profit: revenue - cogs, stockValue, recovered: invested ? Math.round((revenue / invested) * 100) : 0 };
}
