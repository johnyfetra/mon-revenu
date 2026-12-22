// Service worker : l'app s'ouvre depuis le cache, la nouvelle version se télécharge en arrière-plan.
// La version est remplacée par le serveur (empreinte des fichiers) : il change à chaque déploiement.
const C = 'mon-revenu-__VERSION__';
const SHELL = ['/', 'app.js', 'style.css', 'manifest.json', 'logo.png', 'favicon.png', 'icon-192.png'];

self.addEventListener('install', (e) => e.waitUntil(caches.open(C).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))));
// pas d'activation automatique : l'app demande à l'utilisateur de redémarrer
self.addEventListener('message', (e) => e.data === 'skip' && self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== C).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request)));
});
