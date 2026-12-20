// Database setup. One SQLite file holds everything.
//
// Every table has a user_id column even though there is only one user today.
// To add accounts later you add a real login that picks the user id; the
// tables and queries already know how to keep users apart.

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

// The single user everything belongs to for now.
const DEFAULT_USER_ID = 1;

// Starting values for the settings page. Change them in the app, not here:
// these are only used the first time the database is created.
const DEFAULT_SETTINGS = {
  base_calories: 2100, // rest-day calorie target
  protein_target_g: 180, // same every day
  workout_addback_pct: 50, // % of workout active calories added back
  start_weight_lb: 212,
  goal_weight_lb: 182,
  avg_window_days: 7, // rolling average length
  plateau_days: 14, // no drop for this long -> suggest a cut
  adjust_step_calories: 150, // size of the suggested cut
  min_base_calories: 1600, // never suggest going below this
  timezone: 'America/Chicago', // used only when the server must guess "today"
};

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- One row of settings per user.
    CREATE TABLE IF NOT EXISTS settings (
      user_id               INTEGER PRIMARY KEY REFERENCES users(id),
      base_calories         INTEGER NOT NULL,
      protein_target_g      INTEGER NOT NULL,
      workout_addback_pct   REAL    NOT NULL,
      start_weight_lb       REAL    NOT NULL,
      goal_weight_lb        REAL    NOT NULL,
      avg_window_days       INTEGER NOT NULL,
      plateau_days          INTEGER NOT NULL,
      adjust_step_calories  INTEGER NOT NULL,
      min_base_calories     INTEGER NOT NULL,
      timezone              TEXT    NOT NULL,
      -- Bookkeeping for the "lower your target?" suggestion:
      last_adjustment_date     TEXT,  -- last day the base target changed
      suggestion_snoozed_until TEXT   -- "not now" hides it until this day
    );

    -- Saved foods for one-tap logging.
    CREATE TABLE IF NOT EXISTS foods (
      id           INTEGER PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES users(id),
      name         TEXT    NOT NULL,
      calories     INTEGER NOT NULL,
      protein_g    REAL    NOT NULL,
      last_used_at TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_id, name)
    );

    -- What was eaten. Dates are plain YYYY-MM-DD strings in the user's local day.
    CREATE TABLE IF NOT EXISTS food_entries (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      date       TEXT    NOT NULL,
      name       TEXT    NOT NULL,
      calories   INTEGER NOT NULL,
      protein_g  REAL    NOT NULL,
      created_at TEXT    NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS food_entries_day ON food_entries (user_id, date);

    -- Workouts. source is 'manual' (typed in) or 'apple_health' (from the Shortcut).
    CREATE TABLE IF NOT EXISTS workouts (
      id              INTEGER PRIMARY KEY,
      user_id         INTEGER NOT NULL REFERENCES users(id),
      date            TEXT    NOT NULL,
      active_calories INTEGER NOT NULL,
      source          TEXT    NOT NULL DEFAULT 'manual',
      created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS workouts_day ON workouts (user_id, date);

    -- One morning weigh-in per day.
    CREATE TABLE IF NOT EXISTS weigh_ins (
      id        INTEGER PRIMARY KEY,
      user_id   INTEGER NOT NULL REFERENCES users(id),
      date      TEXT    NOT NULL,
      weight_lb REAL    NOT NULL,
      source    TEXT    NOT NULL DEFAULT 'manual',
      UNIQUE (user_id, date)
    );

    -- Browser logins. Only a hash of the cookie value is stored.
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id),
      expires_at TEXT    NOT NULL
    );

    -- Personal API tokens (for the iOS Shortcut). Only a hash is stored.
    CREATE TABLE IF NOT EXISTS api_tokens (
      id           INTEGER PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES users(id),
      token_hash   TEXT    NOT NULL UNIQUE,
      created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT
    );
  `);

  // First run: create the single user and their default settings.
  db.prepare('INSERT OR IGNORE INTO users (id, name) VALUES (?, ?)').run(DEFAULT_USER_ID, 'Me');
  const cols = Object.keys(DEFAULT_SETTINGS);
  db.prepare(
    `INSERT OR IGNORE INTO settings (user_id, ${cols.join(', ')})
     VALUES (?, ${cols.map(() => '?').join(', ')})`
  ).run(DEFAULT_USER_ID, ...Object.values(DEFAULT_SETTINGS));

  return db;
}

module.exports = { openDatabase, DEFAULT_USER_ID, DEFAULT_SETTINGS };
