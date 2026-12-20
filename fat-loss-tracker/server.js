// Entry point: wires the database, login, API and static files together.
// Start with: npm start

const path = require('node:path');
const express = require('express');
const { openDatabase } = require('./src/db');
const { createAuth } = require('./src/auth');
const { createRoutes } = require('./src/routes');

const PORT = process.env.PORT || 3000;
const DATABASE_PATH = process.env.DATABASE_PATH || path.join(__dirname, 'data', 'tracker.db');
const APP_PASSWORD = process.env.APP_PASSWORD;

if (!APP_PASSWORD || APP_PASSWORD === 'change-me-to-a-long-passphrase') {
  console.error('Set APP_PASSWORD first (copy .env.example to .env and edit it).');
  process.exit(1);
}

const db = openDatabase(DATABASE_PATH);
const auth = createAuth(db, APP_PASSWORD);

const app = express();
app.set('trust proxy', 1); // hosts put an HTTPS proxy in front; this lets us see that
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});

// The API: JSON in, JSON out, never cached.
app.use(
  '/api',
  (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  },
  createRoutes(db, auth)
);

// The app itself: plain files in public/.
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.listen(PORT, () => console.log(`Fat-loss tracker running at http://localhost:${PORT}`));
