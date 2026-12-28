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
  const variable = cur.expenses.filter((e) => !e.fixed_id && e.category !== 'imprevu' && e.category !== 'epargne'); // comme le budget du jour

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
  const varTotal = sum(variable), counts = {}, byDay = {};
  for (const e of variable) { counts[category(e.note)] = (counts[category(e.note)] || 0) + 1; byDay[e.date] = (byDay[e.date] || 0) + e.amount; }
  const categories = Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([name, total]) => ({ name, total, share: pct(total, varTotal), count: counts[name] }));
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
    split: h.split, todaySpent: h.todaySpent, varSpent: varTotal, paceGap: h.paceGap, endSaving: h.endSaving, savingRate,
    daysCovered: h.daysCovered, typicalSaving, yearlySaving: typicalSaving * 12, monthlyIncome: monthly, taxisPerMonth: taxis,
    avgSaving, history, topCategories, alerts, good, fleetArrears: fleet.arrears, remainingDays: h.remainingDays,
    categories, byDay, sources: cur.sources.map(({ source, amount, once }) => ({ source, amount, once: !!once })),
    fixed: cur.fixed.map(({ label, amount, day, paid }) => ({ label, amount, day, paid })),
  };
}

// ---------- Petit cerveau (sans IA) : comprend la phrase, en extrait montants et période, calcule la réponse ----------
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, ' ');
// distance d'édition (fautes de frappe : « epagne », « depence »)
const lev = (a, b) => {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
};
// un mot de la phrase « ressemble » à un mot-clé : même début (racine) ou 1 faute (2 pour les mots longs)
const like = (w, k) => w === k || (k.length >= 4 && w.startsWith(k)) || (w.length >= 4 && lev(w, k) <= (k.length >= 8 ? 2 : 1));
// Montants : « 800k », « 800 000 », « 1,5 million », « 2M », « 50 000 Ar », « 3 millions »
export function parseAmounts(text) {
  const out = [], t = norm(text);
  const re = /(\d+(?:[.,]\d+)?(?:[\s .]\d{3})*)\s*(k|mille|m\b|millions?|mln|ar\b|ariary)?/g;
  for (let m; (m = re.exec(t));) {
    let raw = m[1].replace(/[\s ]/g, ''), unit = m[2] || '';
    raw = /[.,]\d{3}$/.test(raw) && !/^\d+[.,]\d{1,2}$/.test(raw) ? raw.replace(/[.,]/g, '') : raw.replace(',', '.');
    let n = parseFloat(raw);
    if (unit === 'k' || unit === 'mille') n *= 1000;
    else if (/^m|^mln/.test(unit)) n *= 1e6;
    if (n >= 100 || unit) out.push(Math.round(n)); // ignore « 13e mois », « 3 jours »
  }
  return out;
}
const daysIn = (t) => { const m = norm(t).match(/(\d+)\s*(jours?|j\b|andro)/); return m ? +m[1] : null; };
// Intentions : mots-clés français (et quelques mots malgaches), chacun avec un poids
const INTENTS = {
  exceptional: ['13e', '13eme', 'treizieme', 'prime', 'bonus', 'double', 'exceptionnel', 'gratification', 'avance'],
  afford: ['acheter', 'achat', 'acquerir', 'offrir', 'payer', 'permettre', 'mividy', 'commander', 'prendre'],
  goal: ['objectif', 'but', 'atteindre', 'viser', 'reunir', 'rassembler', 'tanjona'],
  whatif: ['si', 'raha'],
  saving: ['epargne', 'epargner', 'economie', 'economiser', 'cote', 'garder', 'tahiry', 'mitahiry', 'reserve'],
  spent: ['depense', 'depenser', 'depensee', 'lany', 'coute', 'sorti', 'utilise', 'claque'],
  where: ['ou', 'categorie', 'poste', 'quoi', 'repartition'],
  left: ['reste', 'restant', 'disponible', 'sisa', 'solde', 'combien', 'ohatrinona', 'vola', 'argent', 'tenir', 'tiens', 'dure'],
  alert: ['attention', 'risque', 'danger', 'alerte', 'probleme', 'surveiller', 'mefier', 'inquiet', 'grave'],
  advice: ['conseil', 'conseiller', 'ameliorer', 'mieux', 'comment', 'aide', 'astuce', 'strategie', 'torohevitra', 'reduire', 'diminuer'],
  fixed: ['fixe', 'fixes', 'charge', 'charges', 'loyer', 'facture', 'abonnement', 'ecolage', 'electricite', 'jirama', 'internet'],
  taxi: ['taxi', 'taxis', 'moto', 'velo', 'bicyclette', 'conducteur', 'chauffeur', 'versement', 'vidange'],
  today: ['aujourd', 'aujourdhui', 'jour', 'androany', 'ce soir', 'maintenant'],
  yesterday: ['hier', 'omaly'],
  week: ['semaine', 'herinandro'],
  score: ['score', 'discipline', 'note', 'serieux', 'progres', 'evolution', 'tendance'],
  salary: ['salaire', 'paie', 'paye', 'karama', 'revenu', 'mois', 'decembre', 'dec'],
  hello: ['bonjour', 'salut', 'bonsoir', 'manao', 'salama', 'coucou', 'hello', 'merci', 'misaotra'],
  situation: ['situation', 'bilan', 'resume', 'point', 'etat', 'ou en suis', 'global'],
};
export function understand(text, a) {
  const t = norm(text), words = t.split(/[^a-z0-9]+/).filter(Boolean), amounts = parseAmounts(text);
  const score = {};
  for (const [k, keys] of Object.entries(INTENTS)) score[k] = keys.reduce((s, key) => s + (key.includes(' ') ? (t.includes(key) ? 1 : 0) : words.some((w) => like(w, key)) ? 1 : 0), 0);
  // nom d'une catégorie de dépense citée (« combien en taxi-be », « mon goute »)
  const cat = (a.categories || []).find((c) => words.some((w) => w.length >= 3 && like(w, c.name)));
  const perMonth = /par mois|chaque mois|mensuel|\/ ?mois/.test(t), perDay = /par jour|chaque jour|\/ ?jour|journalier/.test(t);
  const pick = () => {
    if ((score.exceptional && score.salary) || /\b13\s*(e|eme|em|ieme)/.test(t)) return 'exceptional';
    if (amounts.length && score.whatif && (perDay || score.spent)) return 'whatif';
    if (amounts.length && (score.goal || (score.saving && !score.afford))) return 'goal';
    if (amounts.length && (score.afford || /puis.je|est.ce que je peux|je peux|ai.je les moyens|possible/.test(t))) return 'afford';
    if (cat && (score.spent || score.left || score.where)) return 'category';
    if (score.yesterday) return 'yesterday';
    if (score.week && (score.spent || score.left)) return 'week';
    const order = ['alert', 'advice', 'saving', 'fixed', 'taxi', 'score', 'where', 'today', 'spent', 'situation', 'left', 'hello'];
    let best = null;
    for (const k of order) if (score[k] && (!best || score[k] > score[best])) best = k;
    if (best === 'where' && !score.spent && !score.left) best = null;
    return best || 'unknown';
  };
  return { intent: pick(), amounts, amount: amounts[0] ?? null, days: daysIn(text), cat, perMonth, perDay };
}

const plusDays = (d, n) => addDays(d, n);
const dmy = (d) => new Date(d + 'T00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
// mois normal avec un autre budget du jour ou un autre revenu mensuel
const monthSave = (a, { daily = a.dailyBudget, income = a.monthlyIncome } = {}) => income + a.taxisPerMonth - a.fixedTotal - daily * 30;
// « 300 000 Ar épargnés par mois » ou, si c'est négatif, « 200 000 Ar de plus dépensés que ce qui entre chaque mois »
const perMonth = (n) => (n >= 0 ? `${fm(n)} épargnés par mois (${fm(n * 12)} sur un an)` : `${fm(-n)} dépensés de plus que ce qui entre chaque mois`);

export function fallbackReply(question, a) {
  const u = understand(question, a), A = u.amount, db = a.dailyBudget;
  const list = (xs) => xs.map((x) => `• ${x.m}`).join('\n');
  switch (u.intent) {
    case 'exceptional': {
      // « mon salaire de décembre est doublé (13e mois) » : le mois normal doit se baser sur la moitié
      const salary = (a.sources || []).filter((s) => !s.once).sort((x, y) => y.amount - x.amount)[0];
      const normal = A && salary && A < salary.amount ? A : salary ? Math.round(salary.amount / 2) : null;
      if (!salary || !normal) return 'Je ne vois pas de revenu mensuel ce mois-ci. Ajoutez votre salaire normal en « Revenu mensuel » et le 13e mois en « Rentrée ponctuelle ».';
      const extra = salary.amount - normal, real = monthSave(a, { income: a.monthlyIncome - extra });
      return [`Bien vu : si « ${salary.source} » (${fm(salary.amount)}) contient le 13e mois, votre salaire normal est de ${fm(normal)}.`,
        `Mois normal corrigé : ${perMonth(real)}, au lieu de ${fm(a.typicalSaving)} avec le 13e mois.`,
        `Le 13e mois (${fm(extra)}) est un bonus : gardez-le de côté, il ne doit pas servir de base.`,
        `Pour que l’app calcule juste : Budget › Revenus, mettez « ${salary.source} » à ${fm(normal)} en revenu mensuel et ajoutez « 13e mois » ${fm(extra)} en rentrée ponctuelle.`].join('\n');
    }
    case 'afford': {
      const after = a.available - A;
      if (after >= 0) {
        const days = db ? Math.floor(after / db) : null, share = a.typicalSaving > 0 ? Math.round((A / a.typicalSaving) * 100) : null;
        return [`Oui, c’est possible : il vous resterait ${fm(after)} disponibles (au lieu de ${fm(a.available)}).`,
          days != null ? `À ${fm(db)} par jour, cet argent tiendrait encore ${days} jours (jusqu’au ${dmy(plusDays(a.today, days))}).` : '',
          `Fin du mois : ${fm(a.endSaving - A)} épargnés au lieu de ${fm(a.endSaving)}.`,
          share != null ? (share > 50 ? `Attention : c’est ${share} % de ce que vous épargnez en un mois normal. Si ce n’est pas urgent, attendez ou payez en plusieurs fois.` : `Cela représente ${share} % d’un mois d’épargne : raisonnable si c’est utile.`) : ''].filter(Boolean).join('\n');
      }
      const months = a.typicalSaving > 0 ? Math.ceil((A - Math.max(0, a.available)) / a.typicalSaving) : null;
      return [`Pas maintenant : il manque ${fm(-after)} (disponible ${fm(a.available)}).`,
        months != null ? `En épargnant ${fm(a.typicalSaving)} par mois, vous l’aurez dans ${months} mois.` : 'Avec le budget actuel, vous n’épargnez rien chaque mois : réduisez d’abord le budget du jour.'].join('\n');
    }
    case 'whatif': {
      const d = A, save = monthSave(a, { daily: d }), endM = a.available - Math.max(0, d - a.todaySpent) - d * Math.max(0, (a.remainingDays ?? 0));
      return [`Si vous dépensez ${fm(d)} par jour :`,
        `• mois normal : ${fm(save)} épargnés (${save >= a.typicalSaving ? '+' : '−'}${fm(Math.abs(save - a.typicalSaving))} par rapport à ${fm(db)}/jour) ;`,
        `• fin de ce mois : ${fm(endM)} ;`,
        `• l’argent disponible tient ${Math.floor(Math.max(0, a.available) / d)} jours.`,
        save < 0 ? 'Ce rythme vous fait perdre de l’argent chaque mois.' : ''].filter(Boolean).join('\n');
    }
    case 'goal': {
      if (u.perMonth) {
        const daily = Math.floor((a.monthlyIncome + a.taxisPerMonth - a.fixedTotal - A) / 30);
        return daily > 0
          ? `Pour épargner ${fm(A)} par mois, limitez vos dépenses courantes à ${fm(daily)} par jour (aujourd’hui : ${fm(db)}/jour).${daily < db ? ` Il faut baisser de ${fm(db - daily)} par jour.` : ' Votre budget actuel le permet déjà.'}`
          : `${fm(A)} par mois, c’est plus que ce qui reste après vos fixes (${fm(a.monthlyIncome + a.taxisPerMonth - a.fixedTotal)}). Objectif à revoir, ou réduire les dépenses fixes.`;
      }
      const months = a.typicalSaving > 0 ? Math.ceil(A / a.typicalSaving) : null;
      return months != null
        ? `Pour réunir ${fm(A)} : environ ${months} mois en épargnant ${fm(a.typicalSaving)} par mois (vers ${new Date(a.today + 'T00:00').getMonth() + months > 11 ? 'l’année prochaine' : 'cette année'}). Pour aller plus vite, chaque tranche de 5 000 Ar en moins par jour fait 150 000 Ar de plus par mois.`
        : 'Vous n’épargnez rien en un mois normal pour l’instant : baissez d’abord le budget du jour.';
    }
    case 'category': {
      const c = u.cat;
      return `« ${c.name} » : ${fm(c.total)} ce mois, ${c.share} % de vos dépenses courantes${c.count > 1 ? ` (${c.count} fois)` : ''}.${c.share >= 30 ? ' C’est votre plus gros poste : c’est là qu’il est le plus facile d’économiser.' : ''}`;
    }
    case 'yesterday': { const d = plusDays(a.today, -1), v = (a.byDay || {})[d] || 0; return `Hier (${dmy(d)}) : ${fm(v)} de dépenses courantes${db ? `, ${v > db ? `${fm(v - db)} au-dessus du` : `${fm(db - v)} sous le`} budget du jour` : ''}.`; }
    case 'week': {
      let t = 0; for (let i = 0; i < 7; i++) t += (a.byDay || {})[plusDays(a.today, -i)] || 0;
      return `7 derniers jours : ${fm(t)} de dépenses courantes, soit ${fm(Math.round(t / 7))} par jour en moyenne${db ? ` (budget ${fm(db)})` : ''}.`;
    }
    case 'saving': return [`Si rien ne change : ${perMonth(a.typicalSaving)}.`,
      `Calcul : revenus mensuels ${fm(a.monthlyIncome)} + taxis ${fm(a.taxisPerMonth)} − fixes ${fm(a.fixedTotal)} − ${fm(db)} × 30 jours.`,
      `Fin de ce mois : ${fm(a.endSaving)} (${a.savingRate} % du revenu) si vous tenez ${fm(db)} par jour.`,
      a.avgSaving != null ? `Moyenne des mois passés : ${fm(a.avgSaving)}.` : '',
      (a.sources || []).some((s) => s.once) ? '' : 'Si un revenu de ce mois est exceptionnel (13e mois, prime), dites-le moi : le mois normal sera recalculé.'].filter(Boolean).join('\n');
    case 'alert': return a.alerts.length ? `Points à surveiller :\n${list(a.alerts)}${a.good.length ? `\n\nCe qui va bien :\n${list(a.good)}` : ''}` : `Rien d’inquiétant.${a.good.length ? `\n${list(a.good)}` : ''}`;
    case 'advice': {
      const tips = [];
      if (a.topCategories[0]) tips.push(`Votre plus gros poste est « ${a.topCategories[0].name} » (${fm(a.topCategories[0].total)}, ${a.topCategories[0].share} %) : commencez par là.`);
      tips.push(`Baisser le budget du jour de 5 000 Ar = ${fm(150000)} de plus épargnés par mois, ${fm(1800000)} par an.`);
      if (a.fixedUnpaid) tips.push(`Payez d’abord les fixes (${fm(a.fixedUnpaid)} restants) dès la paie, puis vivez sur le reste.`);
      tips.push(`Dès la paie, mettez ${fm(Math.max(0, Math.round(a.typicalSaving * 0.8 / 10000) * 10000))} de côté (80 % de l’épargne prévue) pour ne pas y toucher.`);
      if (a.fleetArrears) tips.push(`Récupérez les ${fm(a.fleetArrears)} de retard des taxis.`);
      return `Mes conseils :\n${tips.map((x) => `• ${x}`).join('\n')}`;
    }
    case 'fixed': return (a.fixed || []).length ? `Dépenses fixes du mois (${fm(a.fixedTotal)}, ${fm(a.fixedUnpaid)} à payer) :\n${a.fixed.map((f) => `• ${f.label} : ${fm(f.amount)} ${f.paid ? '— payée' : f.day ? `— le ${f.day}` : '— à payer'}`).join('\n')}` : 'Aucune dépense fixe enregistrée.';
    case 'taxi': return a.fleetArrears > 0 ? `Les taxis ont ${fm(a.fleetArrears)} de retard. Ils rapportent environ ${fm(a.taxisPerMonth)} par mois quand tout est payé.` : `Aucun retard de versement. Les taxis rapportent environ ${fm(a.taxisPerMonth)} par mois.`;
    case 'score': return `Score discipline : ${a.score}/100. ${a.disciplinePct} % des jours suivis dans le budget du jour (${a.trackedDays} j)${a.streak ? `, série de ${a.streak} j` : ''}. Épargne prévue : ${a.savingRate} % du revenu.${a.overDays.length ? `\nJours dépassés : ${a.overDays.map((d) => `${dmy(d.date)} (+${fm(d.over)})`).join(', ')}.` : ''}`;
    case 'where': case 'spent': return a.topCategories.length ? `Dépenses courantes ce mois : ${fm(a.varSpent)}.\n${a.topCategories.map((c) => `• ${c.name} : ${fm(c.total)} (${c.share} %)`).join('\n')}` : 'Aucune dépense courante enregistrée ce mois.';
    case 'today': return db ? `Aujourd’hui : ${fm(a.todaySpent)} dépensé sur ${fm(db)}. ${a.todaySpent >= db ? 'Plus aucune dépense courante aujourd’hui.' : `Il reste ${fm(db - a.todaySpent)}.`}` : 'Aucun budget du jour choisi : réglez-le dans Budget › Configuration.';
    case 'hello': return /merci|misaotra/.test(norm(question)) ? 'Avec plaisir ! Revenez quand vous voulez.' : 'Bonjour ! Demandez-moi votre situation, combien vous pouvez épargner, si vous pouvez acheter quelque chose (ex. « je peux acheter un téléphone à 800 000 ? »), ou « si je dépense 30 000 par jour ? ».';
    case 'left': case 'situation': default: return [
      u.intent === 'unknown' ? 'Je n’ai pas bien compris, voici votre situation. Vous pouvez me demander : « je peux acheter X ? », « si je dépense X par jour ? », « combien en repas ? », « objectif 5 millions ».\n' : '',
      `Disponible : ${fm(a.available)} (revenu ${fm(a.income)} − dépensé − fixes à payer ${fm(a.fixedUnpaid)}).`,
      a.daysCovered != null ? `À ${fm(db)} par jour, cet argent tient ${a.daysCovered} jours.` : '',
      `Fin du mois : ${fm(a.endSaving)}. Mois normal : ${fm(a.typicalSaving)} épargnés.`,
      `Score discipline : ${a.score}/100.`,
      a.alerts.length ? `\nÀ surveiller :\n${list(a.alerts.slice(0, 3))}` : '',
    ].filter(Boolean).join('\n');
  }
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
