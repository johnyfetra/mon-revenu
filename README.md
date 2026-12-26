# Mon Revenu

Budget personnel + suivi des taxis moto / vélo. Express + Postgres (Neon), hébergé sur Vercel : https://mon-revenu.vercel.app. L'APK Android (Capacitor) ouvre ce site.

## Lancer

```bash
npm install
vercel env pull .env.local     # récupère DATABASE_URL
node --env-file=.env.local server/index.js   # http://localhost:3070
npm test             # tests des calculs (dû, reste, alertes budget)
```

Premier lancement : l'écran demande de créer le compte administrateur. Les conducteurs sont créés depuis l'onglet **Équipe** (numéro + code à 4 chiffres).

Données : Postgres (variable `DATABASE_URL`). Les tables se créent au premier appel de l'API.

## Règles de calcul

- **Dû taxi** = versement semaine ÷ 7 × jours écoulés depuis le début du contrat (jour inclus). Reste = dû − versements.
- **Entretien** (vidange, pièce, réparation) : coût + payé par (moi / conducteur) + partage (50/50, moi 100 %, conducteur 100 %).
  - Payé par le conducteur : ma part est déduite de ce qu'il doit (après validation si c'est lui qui l'a déclaré).
  - Payé par moi : le coût va dans mes dépenses et sa part s'ajoute à ce qu'il doit.
- **Promotion** : remise en % sur le versement des semaines qui commencent dans la période (un véhicule ou tous).
- **Emprunt** au conducteur = versé d'avance ; **remboursement** en espèces = réduit cette avance ; **prêt** au conducteur = ajouté à ce qu'il doit.
- **Retard (jours)** = reste ÷ versement journalier.
- **Vidange** : alerte à 90 % de l'intervalle km, ou 3 jours avant l'intervalle en jours.
- **Dépenses fixes** : liste (loyer, électricité…) cochée « payé » chaque mois ; cocher crée la dépense. Les fixes non payées sont déjà retirées du « Reste ».
- **Budget du jour** : choisi dans Budget, sinon (revenu − fixes) ÷ jours du mois ; ne compte que les dépenses courantes.
- **Budget** : revenu du mois = sources + versements taxis reçus ce mois. Projection = moyenne/jour × jours du mois.
  - `attention` si projection > 80 % du revenu, `lourd` si projection ou dépenses > revenu.
- **Sérieux conducteur** = payé ÷ dû (%).
- **Versement à confirmer** : le conducteur confirme ou conteste (raison obligatoire, visible par l'admin). Sans réponse, il est accepté automatiquement une fois passé le dimanche de la semaine où l'admin l'a noté ou corrigé.
- **Écran conducteur** : reste de la semaine, semaines précédentes et dettes (prêts, part d'entretien payée par l'admin) séparés ; les versements remboursent d'abord les semaines passées, puis les dettes. Mise à jour toutes les 4 s (`GET /api/driver/sync`), bouton « Synchroniser » en secours.
- **Vidange** : prochaine = km dernière vidange + intervalle km, et/ou date dernière vidange + fréquence (2 sem., 1 mois…).

## Rappels (admin et conducteur)

`GET /api/notifications` renvoie les rappels du compte connecté : vidange (90 % des km ou 3 jours avant la date) et versement (dès 2 jours de retard, rouge à 4).

- Ouverture de l'app : popup quand les rappels changent (au plus une fois par jour s'ils sont identiques), pastille sur l'onglet Taxis.
- Navigateur : notification système si l'onglet est en arrière-plan (vérification toutes les 30 min, permission demandée après la première popup).
- APK : notification locale chaque jour à 8 h (`@capacitor/local-notifications`), avec les rappels de la dernière ouverture. Pour du temps réel app fermée, il faudra un push serveur (Firebase Cloud Messaging).

## Déployer

`vercel --prod` (ou push sur `main` si le dépôt GitHub est relié). `api/index.js` sert l'API, `public/` est servi en statique. Variables : `DATABASE_URL` (Neon), `APP_TZ` (défaut `Indian/Antananarivo`).

## Mises à jour automatiques

Le service worker (`server/sw.js`) met l'app en cache. Sa version = empreinte des fichiers de `public/` : à chaque déploiement qui change un fichier, l'app (web ou APK) télécharge la nouvelle version dès qu'elle est en ligne, puis propose « Redémarrer ». Reconstruire l'APK n'est utile que si la partie native change (icône, plugins, URL).

## APK Android

1. URL du site dans `capacitor.config.json` → `server.url`.
2. JDK 21 : `brew install openjdk@21` puis `export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home`.
3. Générer :

```bash
npx cap sync android
cd android && ./gradlew assembleDebug
# APK : android/app/build/outputs/apk/debug/app-debug.apk
```

Pour le Play Store : `./gradlew bundleRelease` avec une clé de signature.

## Connecter Claude (MCP)

`POST /api/mcp` est un serveur MCP (transport HTTP, JSON-RPC, lecture seule). Il donne à Claude les KPI, la configuration du budget, les taxis, le commerce et l'analyse du coach.

1. Onglet **App** › « Connecter Claude » › **Générer une clé** (affichée une seule fois, seule son empreinte SHA-256 est gardée en base). « Révoquer » coupe l'accès.
2. Claude Code : `claude mcp add --transport http mon-revenu https://mon-revenu.vercel.app/api/mcp --header "Authorization: Bearer <clé>"`.
3. Claude Desktop : la config `mcp-remote` affichée à la création de la clé.

Outils : `explain_kpis`, `get_overview`, `get_coach_analysis`, `get_budget_config`, `get_month_details`, `get_taxis`, `get_commerce`, `ask_coach`. Aucun ne modifie les données ; les téléphones et photos ne sont pas exposés.
