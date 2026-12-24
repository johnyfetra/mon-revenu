// Coach budget : analyse pure (sans DB) de la situation, et réponses de secours quand l'IA n'est pas disponible.
import { addDays } from './calc.js';

const sum = (xs) => xs.reduce((s, x) => s + x.amount, 0);
const fm = (n) => `${Math.round(n).toLocaleString('fr-FR').replace(/ /g, ' ')} Ar`;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
// « Taxi-be matin » et « taxi-be » = même poste : premier mot, minuscules, sans accents
const category = (note) => (String(note || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[\s,;·:/-]+/)[0] || 'sans description');

// months : données de monthData(), du plus ancien au mois en cours (dernier). fleet : { weekly, arrears, late }.
export function analyze(months, today, fleet = { weekly: 0, arrears: 0, late: 0 }) {
  const cur = months.at(-1), h = cur.health, db = h.dailyBudget;
  const variable = cur.expenses.filter((e) => !e.fixed_id);

  // Discipline : jours suivis (depuis le nouveau départ ou le 1er) où les dépenses courantes restent dans le budget du jour
  const first = cur.since || `${cur.month}-01`, days = [];
  for (let d = first; d <= today && d.startsWith(cur.month); d = addDays(d, 1)) days.push({ date: d, spent: sum(variable.filter((e) => e.date === d)) });
  const within = days.filter((d) => !db || d.spent <= db).length;
  let streak = 0;
  for (let i = days.length - 1; i >= 0 && (!db || days[i].spent <= db); i--) streak++;
  const overDays = db ? days.filter((d) => d.spent > db).map((d) => ({ date: d.date, spent: d.spent, over: d.spent - db })) : [];

  // Où va l'argent : dépenses courantes du mois regroupées par premier mot de la description
  const cats = {};
  for (const e of variable) cats[category(e.note)] = (cats[category(e.note)] || 0) + e.amount;
  const varTotal = sum(variable);
  const topCategories = Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, total]) => ({ name, total, share: pct(total, varTotal) }));

  // Historique : ce qui reste à la fin de chaque mois (le mois en cours : projection si le budget du jour est tenu)
  const history = months.map((m) => {
    const x = m.health, done = m !== cur, saved = done ? x.left : x.endSaving;
    return { month: m.month, income: x.income, spent: x.spent + x.invest, fixed: x.fixedTotal, saved, rate: pct(saved, x.income), projected: !done };
  }).filter((m) => m.income > 0 || m.spent > 0);
  const past = history.filter((m) => !m.projected && m.income > 0);
  const avgSaving = past.length ? Math.round(past.reduce((t, m) => t + m.saved, 0) / past.length) : null;

  // Épargne d'un mois normal si rien ne change (même calcul que le bilan)
  const monthly = cur.sources.filter((x) => !x.once).reduce((t, x) => t + x.amount, 0);
  const taxis = Math.round((fleet.weekly * 52) / 12);
  const typicalSaving = monthly + taxis - h.fixedTotal - db * 30;

  const disciplinePct = pct(within, days.length || 1);
  const savingRate = pct(h.endSaving, h.income);
  // Score sur 100 : moitié discipline du budget du jour, moitié taux d'épargne (30 % ou plus = plein)
  const score = Math.round(disciplinePct / 2 + Math.min(100, Math.max(0, (savingRate / 30) * 100)) / 2);

  const day = +today.slice(8, 10), alerts = [], good = [];
  if (db && h.todaySpent > db) alerts.push({ t: 'bad', m: `Budget du jour dépassé de ${fm(h.todaySpent - db)} aujourd’hui.` });
  else if (db && h.todaySpent === db) alerts.push({ t: 'warn', m: 'Budget du jour atteint : plus aucune dépense courante aujourd’hui.' });
  if (h.paceGap < 0) alerts.push({ t: 'bad', m: `Depuis le début du suivi, vous avez dépensé ${fm(-h.paceGap)} de plus que prévu.` });
  // en retard seulement si la date tombe dans la période suivie (après un nouveau départ, celles d'avant sont juste « à payer »)
  const from = +first.slice(8, 10);
  for (const f of cur.fixed) if (!f.paid && f.day && f.day <= day + 3) {
    const late = f.day < day && f.day >= from;
    alerts.push({ t: late ? 'bad' : 'warn', m: `« ${f.label} » (${fm(f.amount)}) ${late ? `prévue le ${f.day}, pas encore payée` : f.day < from ? 'à payer avec le nouveau budget' : `à payer le ${f.day}`}.` });
  }
  if (h.endSaving < 0) alerts.push({ t: 'bad', m: `À ce rythme, il manquera ${fm(-h.endSaving)} à la fin du mois.` });
  else if (h.income > 0 && savingRate < 20) alerts.push({ t: 'warn', m: `Épargne prévue faible : ${savingRate} % du revenu (visez 20 % ou plus).` });
  if (fleet.arrears > 0) alerts.push({ t: 'warn', m: `Taxis : ${fm(fleet.arrears)} de retard de versement (${fleet.late} véhicule${fleet.late > 1 ? 's' : ''}).` });
  if (topCategories[0] && topCategories[0].share >= 40 && varTotal >= db * 3) alerts.push({ t: 'warn', m: `« ${topCategories[0].name} » fait ${topCategories[0].share} % de vos dépenses courantes (${fm(topCategories[0].total)}).` });
  if (streak >= 3) good.push({ t: 'good', m: `${streak} jours de suite dans le budget du jour.` });
  if (h.paceGap > 0) good.push({ t: 'good', m: `${fm(h.paceGap)} d’avance sur le budget prévu.` });
  if (savingRate >= 30) good.push({ t: 'good', m: `Épargne prévue : ${savingRate} % du revenu.` });

  return {
    month: cur.month, since: cur.since, today, score, disciplinePct, streak, trackedDays: days.length, overDays,
    available: h.left, income: h.income, fixedUnpaid: h.fixedUnpaid, fixedTotal: h.fixedTotal, dailyBudget: db,
    todaySpent: h.todaySpent, varSpent: varTotal, paceGap: h.paceGap, endSaving: h.endSaving, savingRate,
    daysCovered: h.daysCovered, typicalSaving, yearlySaving: typicalSaving * 12, monthlyIncome: monthly, taxisPerMonth: taxis,
    avgSaving, history, topCategories, alerts, good, fleetArrears: fleet.arrears,
  };
}

// Réponse sans IA : choisie selon les mots de la question, construite avec les chiffres de l'analyse
export function fallbackReply(question, a) {
  const q = String(question || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const list = (xs) => xs.map((x) => `• ${x.m}`).join('\n');
  if (/epargn|econom|mettre de cote|garder/.test(q)) return [
    `Si rien ne change, vous épargnez ${fm(a.typicalSaving)} par mois, soit ${fm(a.yearlySaving)} sur un an.`,
    `Calcul : revenus mensuels ${fm(a.monthlyIncome)} + taxis ${fm(a.taxisPerMonth)} − fixes ${fm(a.fixedTotal)} − ${fm(a.dailyBudget)} × 30 jours.`,
    `Ce mois-ci, il restera ${fm(a.endSaving)} le dernier jour si vous tenez ${fm(a.dailyBudget)} par jour (${a.savingRate} % du revenu).`,
    a.avgSaving != null ? `Moyenne des mois passés : ${fm(a.avgSaving)} épargnés par mois.` : '',
  ].filter(Boolean).join('\n');
  if (/attention|risque|danger|alerte|probleme|surveill|faire/.test(q)) return a.alerts.length
    ? `Points à surveiller :\n${list(a.alerts)}${a.good.length ? `\n\nCe qui va bien :\n${list(a.good)}` : ''}`
    : `Rien d’inquiétant pour l’instant.${a.good.length ? `\n${list(a.good)}` : ''}`;
  if (/depens|categor|ou va|poste/.test(q)) return a.topCategories.length
    ? `Vos dépenses courantes ce mois (${fm(a.varSpent)}) :\n${a.topCategories.map((c) => `• ${c.name} : ${fm(c.total)} (${c.share} %)`).join('\n')}`
    : 'Aucune dépense courante enregistrée ce mois.';
  if (/taxi|moto|velo|conducteur|versement/.test(q)) return a.fleetArrears > 0
    ? `Les taxis ont ${fm(a.fleetArrears)} de retard. Ils rapportent environ ${fm(a.taxisPerMonth)} par mois quand tout est payé.`
    : `Aucun retard de versement. Les taxis rapportent environ ${fm(a.taxisPerMonth)} par mois.`;
  if (/jour|aujourd/.test(q)) return a.dailyBudget
    ? `Aujourd’hui : ${fm(a.todaySpent)} dépensé sur ${fm(a.dailyBudget)}. ${a.todaySpent >= a.dailyBudget ? 'Plus aucune dépense courante aujourd’hui.' : `Il reste ${fm(a.dailyBudget - a.todaySpent)}.`} ${a.streak ? `${a.streak} jour(s) de suite dans le budget.` : ''}`
    : 'Aucun budget du jour choisi : réglez-le dans Budget › Configuration.';
  return [
    `Disponible : ${fm(a.available)} (revenu ${fm(a.income)} − dépensé − fixes à payer ${fm(a.fixedUnpaid)}).`,
    a.daysCovered != null ? `À ${fm(a.dailyBudget)} par jour, cet argent tient ${a.daysCovered} jours.` : '',
    `Fin du mois prévue : ${fm(a.endSaving)} épargnés. Mois normal : ${fm(a.typicalSaving)}.`,
    `Score discipline : ${a.score}/100 (${a.disciplinePct} % des jours dans le budget).`,
    a.alerts.length ? `\nÀ surveiller :\n${list(a.alerts.slice(0, 3))}` : '',
  ].filter(Boolean).join('\n');
}

// Consignes de l'IA : coach en français, uniquement les chiffres fournis
export const SYSTEM_PROMPT = `Tu es le coach budget de l'application « Mon Revenu » (Madagascar, montants en ariary, « Ar »).
Ton rôle : aider l'utilisateur à maîtriser son budget, épargner et garder de la discipline.
Règles :
- Réponds en français, court et concret (5 à 8 lignes max), avec des chiffres.
- Utilise UNIQUEMENT les chiffres de l'analyse JSON fournie. N'invente jamais un montant. Si une donnée manque, dis-le.
- Termine par une action précise à faire (ex. « limitez-vous à X Ar/jour jusqu'au … »).
- Pas de conseil d'investissement financier (actions, crypto) : reste sur le budget, l'épargne et les dépenses.
Définitions : available = revenu − dépensé − fixes à payer ; endSaving = ce qui restera le dernier jour du mois si le budget du jour est tenu ;
typicalSaving = épargne d'un mois normal (revenus mensuels + taxis − fixes − budget du jour × 30) ; daysCovered = jours que l'argent disponible tient au budget du jour ;
paceGap > 0 = en avance sur le budget prévu ; score = discipline /100 ; history = mois passés (saved = ce qui restait).`;
