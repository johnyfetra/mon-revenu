// Lancement local : DATABASE_URL=postgres://… node server/index.js (sur Vercel : api/index.js)
import express from 'express';
import { fileURLToPath } from 'node:url';
import app from './app.js';

// En local, Express sert aussi public/ (sur Vercel, c'est le CDN)
app.use(express.static(fileURLToPath(new URL('../public', import.meta.url)), { setHeaders: (res) => res.set('cache-control', 'no-cache') }));

const port = process.env.PORT || 3070; // 3000 est pris par une autre app sur ce Mac
app.listen(port, () => console.log(`Mon Revenu sur http://localhost:${port}`));
