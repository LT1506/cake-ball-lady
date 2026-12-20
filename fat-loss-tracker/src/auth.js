// Two ways in:
//   1. The web app: log in once with APP_PASSWORD, get a long-lived cookie.
//   2. The iOS Shortcut: sends "Authorization: Bearer <personal API token>".
//
// Both end the same way: req.userId is set. Route code only ever looks at
// req.userId, so swapping this for real accounts later doesn't touch the routes.

const crypto = require('node:crypto');
const { DEFAULT_USER_ID } = require('./db');

const SESSION_COOKIE = 'session';
const SESSION_DAYS = 90;
const MAX_FAILED_LOGINS = 10; // per 15 minutes, across everyone
const FAILED_LOGIN_WINDOW_MS = 15 * 60 * 1000;

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');

// Compare two strings without leaking how many characters matched.
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function createAuth(db, appPassword) {
  let failedLogins = []; // timestamps of recent wrong passwords

  // POST /api/login  { "password": "..." }
  function login(req, res) {
    const now = Date.now();
    failedLogins = failedLogins.filter((t) => now - t < FAILED_LOGIN_WINDOW_MS);
    if (failedLogins.length >= MAX_FAILED_LOGINS) {
      return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
    }
    if (!safeEqual(req.body?.password ?? '', appPassword)) {
      failedLogins.push(now);
      return res.status(401).json({ error: 'Wrong password.' });
    }

    const token = randomToken();
    const expires = new Date(now + SESSION_DAYS * 24 * 60 * 60 * 1000);
    db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
      sha256(token),
      DEFAULT_USER_ID,
      expires.toISOString().slice(0, 19).replace('T', ' ')
    );
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true, // page scripts can't read it
      sameSite: 'lax', // other sites can't make requests with it
      secure: req.secure, // HTTPS-only when served over HTTPS
      expires,
      path: '/',
    });
    res.json({ ok: true });
  }

  function logout(req, res) {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  }

  // Middleware: the request must carry a valid login cookie.
  function requireSession(req, res, next) {
    const token = readCookie(req, SESSION_COOKIE);
    const row =
      token &&
      db
        .prepare("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > datetime('now')")
        .get(sha256(token));
    if (!row) return res.status(401).json({ error: 'Not logged in.' });
    req.userId = row.user_id;
    next();
  }

  // Middleware: the request must carry a valid personal API token.
  function requireApiToken(req, res, next) {
    const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    const row =
      match && db.prepare('SELECT id, user_id FROM api_tokens WHERE token_hash = ?').get(sha256(match[1].trim()));
    if (!row) return res.status(401).json({ error: 'Missing or invalid API token.' });
    db.prepare("UPDATE api_tokens SET last_used_at = datetime('now') WHERE id = ?").run(row.id);
    req.userId = row.user_id;
    next();
  }

  // Make a new personal API token, replacing any old one. The token itself is
  // returned once and never stored; only its hash is kept.
  function regenerateApiToken(userId) {
    const token = 'flt_' + randomToken();
    db.prepare('DELETE FROM api_tokens WHERE user_id = ?').run(userId);
    db.prepare('INSERT INTO api_tokens (user_id, token_hash) VALUES (?, ?)').run(userId, sha256(token));
    return token;
  }

  return { login, logout, requireSession, requireApiToken, regenerateApiToken };
}

module.exports = { createAuth };
