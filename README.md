# Mes Revenus

Budget personnel + suivi des taxis moto / vélo. Un serveur Node (Express + SQLite) sert l'API et l'interface web ; l'APK Android est un wrapper Capacitor de ce même serveur.

## Lancer

```bash
npm install
npm start            # http://localhost:3000  (PORT=xxxx pour changer)
npm test             # tests des calculs (dû, reste, alertes budget)
```

Premier lancement : l'écran demande de créer le compte administrateur. Les conducteurs sont créés depuis l'onglet **Équipe** (numéro + code à 4 chiffres).

Données : `data.db` (SQLite, variable `DB_PATH`). Sauvegarder ce fichier = sauvegarder tout.

## Règles de calcul

- **Dû taxi** = versement semaine ÷ 7 × jours écoulés depuis le début du contrat (jour inclus). Reste = dû − versements.
- **Retard (jours)** = reste ÷ versement journalier.
- **Vidange** : alerte à 90 % de l'intervalle km, ou 3 jours avant l'intervalle en jours.
- **Budget** : revenu du mois = sources + versements taxis reçus ce mois. Projection = moyenne/jour × jours du mois.
  - `attention` si projection > 80 % du revenu, `lourd` si projection ou dépenses > revenu.
- **Sérieux conducteur** = payé ÷ dû (%).
- **Vidange** : prochaine = km dernière vidange + intervalle km, et/ou date dernière vidange + fréquence (2 sem., 1 mois…).

## Rappels (admin et conducteur)

`GET /api/notifications` renvoie les rappels du compte connecté : vidange (90 % des km ou 3 jours avant la date) et versement (dès 2 jours de retard, rouge à 4).

- Ouverture de l'app : popup quand les rappels changent (au plus une fois par jour s'ils sont identiques), pastille sur l'onglet Taxis.
- Navigateur : notification système si l'onglet est en arrière-plan (vérification toutes les 30 min, permission demandée après la première popup).
- APK : notification locale chaque jour à 8 h (`@capacitor/local-notifications`), avec les rappels de la dernière ouverture. Pour du temps réel app fermée, il faudra un push serveur (Firebase Cloud Messaging).

## Déployer (obligatoire pour l'APK et pour les conducteurs)

Il faut un serveur accessible en HTTPS avec disque persistant (SQLite) : VPS, Render, Railway, Fly.io…

```bash
PORT=3000 DB_PATH=/data/data.db node server/index.js
```

## APK Android

1. Mettre l'URL du serveur dans `capacitor.config.json` → `server.url`.
2. Installer un JDK 21 : `brew install --cask temurin@21`.
3. Générer :

```bash
npx cap sync android
cd android && ./gradlew assembleDebug
# APK : android/app/build/outputs/apk/debug/app-debug.apk
```

Pour le Play Store : `./gradlew bundleRelease` avec une clé de signature.
