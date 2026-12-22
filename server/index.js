// Lancement local : DATABASE_URL=postgres://… node server/index.js (sur Vercel : api/index.js)
import app from './app.js';

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Mon Revenu sur http://localhost:${port}`));
