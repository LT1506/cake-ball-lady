// The JSON API. The web app uses everything here with a login cookie;
// the iOS Shortcut uses only POST /api/health with a personal API token.

const express = require('express');
const logic = require('./logic');

// Settings the settings page may edit: name -> [min, max, whole number?]
const EDITABLE_SETTINGS = {
  base_calories: [800, 6000, true],
  protein_target_g: [0, 500, true],
  workout_addback_pct: [0, 100, false],
  start_weight_lb: [50, 700, false],
  goal_weight_lb: [50, 700, false],
  avg_window_days: [1, 30, true],
  plateau_days: [7, 60, true],
  adjust_step_calories: [0, 1000, true],
  min_base_calories: [800, 6000, true],
};

const SNOOZE_DAYS = 7; // how long "Not now" hides the suggestion
const KG_TO_LB = 2.2046226218;

// A request error with a message that is safe to show the user.
class BadRequest extends Error {}

// Read a number from user input, or throw a readable error.
function number(value, label, { min, max, integer = false }) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new BadRequest(`${label} must be a number.`);
  if (integer && !Number.isInteger(n)) throw new BadRequest(`${label} must be a whole number.`);
  if (n < min || n > max) throw new BadRequest(`${label} must be between ${min} and ${max}.`);
  return n;
}

function date(value, label = 'date') {
  if (!logic.isValidDate(value)) throw new BadRequest(`${label} must look like 2026-01-31.`);
  return value;
}

function foodName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 80) throw new BadRequest('Food name must be 1-80 characters.');
  return name;
}

function createRoutes(db, auth) {
  const router = express.Router();
  router.use(express.json({ limit: '20kb' }));

  // ---------- small database helpers ----------
  const getSettings = (userId) => db.prepare('SELECT * FROM settings WHERE user_id = ?').get(userId);
  const getWeighIns = (userId) =>
    db.prepare('SELECT date, weight_lb, source FROM weigh_ins WHERE user_id = ? ORDER BY date').all(userId);

  // Everything the Today screen needs for one day.
  function daySummary(userId, day, today) {
    const settings = getSettings(userId);
    const entries = db
      .prepare('SELECT id, name, calories, protein_g FROM food_entries WHERE user_id = ? AND date = ? ORDER BY id')
      .all(userId, day);
    const workouts = db
      .prepare('SELECT id, active_calories, source FROM workouts WHERE user_id = ? AND date = ? ORDER BY id')
      .all(userId, day);
    const weighIn = db
      .prepare('SELECT weight_lb, source FROM weigh_ins WHERE user_id = ? AND date = ?')
      .get(userId, day);

    const activeCalories = workouts.reduce((sum, w) => sum + w.active_calories, 0);
    const target = logic.calorieTarget(settings, activeCalories);
    const caloriesEaten = entries.reduce((sum, e) => sum + e.calories, 0);
    const proteinEaten = entries.reduce((sum, e) => sum + e.protein_g, 0);

    return {
      date: day,
      target, // { base, active_calories, add_back, total }
      addback_pct: settings.workout_addback_pct,
      calories: { eaten: caloriesEaten, target: target.total, left: target.total - caloriesEaten },
      protein: {
        eaten: proteinEaten,
        target: settings.protein_target_g,
        left: settings.protein_target_g - proteinEaten,
      },
      entries,
      workouts,
      weigh_in: weighIn || null,
      // Only ever a suggestion: the base target changes when you confirm it.
      suggestion: logic.adjustmentSuggestion(settings, getWeighIns(userId), today),
    };
  }

  // ---------- login ----------
  router.post('/login', auth.login);
  router.post('/logout', auth.logout);

  // ---------- Apple Health (iOS Shortcut) ----------
  // POST /api/health   Authorization: Bearer <token>
  // { "date": "2026-01-31", "active_calories": 412, "weight_lb": 208.4 }
  // Every field is optional. Sending the same day again replaces that day's
  // Health values, so the Shortcut can safely run more than once a day.
  router.post('/health', auth.requireApiToken, (req, res) => {
    const body = req.body || {};
    const settings = getSettings(req.userId);
    const day = body.date == null ? logic.todayInTimezone(settings.timezone) : date(body.date);
    const saved = { date: day };

    if (body.active_calories != null) {
      const active = Math.round(number(body.active_calories, 'active_calories', { min: 0, max: 10000 }));
      db.prepare("DELETE FROM workouts WHERE user_id = ? AND date = ? AND source = 'apple_health'").run(
        req.userId,
        day
      );
      if (active > 0) {
        db.prepare(
          "INSERT INTO workouts (user_id, date, active_calories, source) VALUES (?, ?, ?, 'apple_health')"
        ).run(req.userId, day, active);
      }
      saved.active_calories = active;
    }

    let weight = null;
    if (body.weight_lb != null) weight = number(body.weight_lb, 'weight_lb', { min: 50, max: 700 });
    else if (body.weight_kg != null) weight = number(body.weight_kg, 'weight_kg', { min: 20, max: 320 }) * KG_TO_LB;
    if (weight !== null) {
      weight = Math.round(weight * 10) / 10;
      db.prepare(
        `INSERT INTO weigh_ins (user_id, date, weight_lb, source) VALUES (?, ?, ?, 'apple_health')
         ON CONFLICT (user_id, date) DO UPDATE SET weight_lb = excluded.weight_lb, source = excluded.source`
      ).run(req.userId, day, weight);
      saved.weight_lb = weight;
    }

    const summary = daySummary(req.userId, day, day);
    res.json({ ok: true, saved, calorie_target: summary.target.total, calories_left: summary.calories.left });
  });

  // ---------- everything below needs the login cookie ----------
  router.use(auth.requireSession);

  router.get('/me', (req, res) => res.json({ ok: true }));

  // GET /api/day?date=2026-01-31&today=2026-01-31
  router.get('/day', (req, res) => {
    const day = date(req.query.date);
    const today = req.query.today ? date(req.query.today, 'today') : day;
    res.json(daySummary(req.userId, day, today));
  });

  // ----- food log -----
  // POST /api/food-entries { date, name, calories, protein_g, save_as_food?, food_id? }
  router.post('/food-entries', (req, res) => {
    const b = req.body || {};
    const entry = {
      date: date(b.date),
      name: foodName(b.name),
      calories: Math.round(number(b.calories, 'Calories', { min: 0, max: 10000 })),
      protein_g: number(b.protein_g ?? 0, 'Protein', { min: 0, max: 1000 }),
    };
    db.prepare('INSERT INTO food_entries (user_id, date, name, calories, protein_g) VALUES (?, ?, ?, ?, ?)').run(
      req.userId,
      entry.date,
      entry.name,
      entry.calories,
      entry.protein_g
    );
    if (b.save_as_food) {
      // Save (or update) it in the one-tap list.
      db.prepare(
        `INSERT INTO foods (user_id, name, calories, protein_g) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, name) DO UPDATE SET
           calories = excluded.calories, protein_g = excluded.protein_g, last_used_at = datetime('now')`
      ).run(req.userId, entry.name, entry.calories, entry.protein_g);
    }
    if (b.food_id != null) {
      // Logged from the one-tap list: move it to the front.
      db.prepare("UPDATE foods SET last_used_at = datetime('now') WHERE id = ? AND user_id = ?").run(
        b.food_id,
        req.userId
      );
    }
    res.json({ ok: true });
  });

  router.delete('/food-entries/:id', (req, res) => {
    db.prepare('DELETE FROM food_entries WHERE id = ? AND user_id = ?').run(req.params.id, req.userId);
    res.json({ ok: true });
  });

  // ----- saved foods -----
  router.get('/foods', (req, res) => {
    res.json(
      db
        .prepare('SELECT id, name, calories, protein_g FROM foods WHERE user_id = ? ORDER BY last_used_at DESC, id DESC')
        .all(req.userId)
    );
  });

  router.delete('/foods/:id', (req, res) => {
    db.prepare('DELETE FROM foods WHERE id = ? AND user_id = ?').run(req.params.id, req.userId);
    res.json({ ok: true });
  });

  // ----- workouts -----
  // POST /api/workouts { date, active_calories }
  router.post('/workouts', (req, res) => {
    const b = req.body || {};
    const active = Math.round(number(b.active_calories, 'Active calories', { min: 1, max: 10000 }));
    db.prepare("INSERT INTO workouts (user_id, date, active_calories, source) VALUES (?, ?, ?, 'manual')").run(
      req.userId,
      date(b.date),
      active
    );
    res.json({ ok: true });
  });

  router.delete('/workouts/:id', (req, res) => {
    db.prepare('DELETE FROM workouts WHERE id = ? AND user_id = ?').run(req.params.id, req.userId);
    res.json({ ok: true });
  });

  // ----- weigh-ins (one per day; saving again replaces it) -----
  // PUT /api/weigh-ins { date, weight_lb }
  router.put('/weigh-ins', (req, res) => {
    const b = req.body || {};
    const weight = Math.round(number(b.weight_lb, 'Weight', { min: 50, max: 700 }) * 10) / 10;
    db.prepare(
      `INSERT INTO weigh_ins (user_id, date, weight_lb, source) VALUES (?, ?, ?, 'manual')
       ON CONFLICT (user_id, date) DO UPDATE SET weight_lb = excluded.weight_lb, source = excluded.source`
    ).run(req.userId, date(b.date), weight);
    res.json({ ok: true });
  });

  router.delete('/weigh-ins/:date', (req, res) => {
    db.prepare('DELETE FROM weigh_ins WHERE user_id = ? AND date = ?').run(req.userId, req.params.date);
    res.json({ ok: true });
  });

  // ----- progress -----
  // GET /api/progress?today=2026-01-31
  router.get('/progress', (req, res) => {
    const today = date(req.query.today, 'today');
    const settings = getSettings(req.userId);
    const weighIns = getWeighIns(req.userId);
    const first = weighIns.length ? weighIns[0].date : today;
    res.json({
      stats: logic.progressStats(settings, weighIns, today),
      avg_window_days: settings.avg_window_days,
      // One point per day from the first weigh-in until today.
      points: weighIns.length ? logic.trendSeries(weighIns, first, today, settings.avg_window_days) : [],
    });
  });

  // ----- settings -----
  router.get('/settings', (req, res) => {
    const s = getSettings(req.userId);
    const token = db.prepare('SELECT created_at, last_used_at FROM api_tokens WHERE user_id = ?').get(req.userId);
    res.json({ settings: s, api_token: token || null });
  });

  // PUT /api/settings { base_calories: 2100, ... }  (send only what changed, or everything)
  router.put('/settings', (req, res) => {
    const b = req.body || {};
    const current = getSettings(req.userId);
    const next = {};
    for (const [key, [min, max, integer]] of Object.entries(EDITABLE_SETTINGS)) {
      if (b[key] != null) next[key] = number(b[key], key.replaceAll('_', ' '), { min, max, integer });
    }
    if (b.timezone != null) {
      if (!logic.isValidTimezone(b.timezone)) throw new BadRequest('Unknown time zone. Example: America/Chicago');
      next.timezone = b.timezone;
    }
    const merged = { ...current, ...next };
    if (merged.goal_weight_lb >= merged.start_weight_lb) {
      throw new BadRequest('Goal weight must be below start weight.');
    }
    // Changing the base target by hand restarts the plateau clock, the same
    // as accepting a suggestion would.
    if (next.base_calories != null && next.base_calories !== current.base_calories) {
      next.last_adjustment_date = logic.todayInTimezone(merged.timezone);
    }
    const keys = Object.keys(next);
    if (keys.length) {
      db.prepare(`UPDATE settings SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE user_id = ?`).run(
        ...keys.map((k) => next[k]),
        req.userId
      );
    }
    res.json({ settings: getSettings(req.userId) });
  });

  // ----- the "lower your target?" suggestion -----
  // Accept: re-check that the suggestion still stands, then apply it.
  router.post('/suggestion/accept', (req, res) => {
    const today = date(req.body?.today, 'today');
    const suggestion = logic.adjustmentSuggestion(getSettings(req.userId), getWeighIns(req.userId), today);
    if (!suggestion) throw new BadRequest('There is no suggestion to accept right now.');
    db.prepare('UPDATE settings SET base_calories = ?, last_adjustment_date = ? WHERE user_id = ?').run(
      suggestion.new_base,
      today,
      req.userId
    );
    res.json({ ok: true, base_calories: suggestion.new_base });
  });

  // Not now: hide it for a week.
  router.post('/suggestion/snooze', (req, res) => {
    const today = date(req.body?.today, 'today');
    db.prepare('UPDATE settings SET suggestion_snoozed_until = ? WHERE user_id = ?').run(
      logic.addDays(today, SNOOZE_DAYS),
      req.userId
    );
    res.json({ ok: true });
  });

  // ----- personal API token for the Shortcut -----
  // Returns the new token once. Any previous token stops working.
  router.post('/token', (req, res) => {
    res.json({ token: auth.regenerateApiToken(req.userId) });
  });

  // ---------- errors ----------
  router.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Body must be valid JSON.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  });

  return router;
}

module.exports = { createRoutes };
