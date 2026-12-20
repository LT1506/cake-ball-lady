// Data layer for the Claude-hosted copy of the tracker.
//
// The normal app talks to a server (src/routes.js). A page hosted by Claude
// has no server, so this file answers the same calls ("GET /day", "POST
// /food-entries", ...) itself and keeps the data in the page's Claude
// database. The screens in public/app.js don't know the difference.
//
// What is stored (collection "tracker", readable and writable by the owner only):
//   tracker/settings      the settings object
//   tracker/foods         { items: [saved foods] }
//   tracker/d-2026-12-20  one document per day: { date, entries, workouts, weight_lb }

(function () {
  const logic = window.logic;

  // Same starting values as src/db.js. Used until settings are saved once.
  const DEFAULT_SETTINGS = {
    base_calories: 2100,
    protein_target_g: 180,
    workout_addback_pct: 50,
    start_weight_lb: 212,
    goal_weight_lb: 182,
    avg_window_days: 7,
    plateau_days: 14,
    adjust_step_calories: 150,
    min_base_calories: 1600,
    timezone: 'America/Chicago',
    last_adjustment_date: null,
    suggestion_snoozed_until: null,
  };

  // name -> [min, max, whole number?]   (same limits as src/routes.js)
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
  const SNOOZE_DAYS = 7;

  // ---------- in-memory copy of the database ----------
  const cache = { settings: null, foods: [], days: new Map() };
  let db = null;
  let status = 'loading'; // 'loading' | 'slow' | 'ready' | 'unavailable'

  window.storeNotice = () =>
    ({
      loading: 'Loading your saved data…',
      slow: "Can't reach your saved data yet. Still trying; what you see may be out of date.",
      unavailable: "Saved data isn't available in this view, so nothing can be saved here. Open the page in Claude while signed in.",
      ready: '',
    })[status];

  const changed = () => window.onStoreChange && window.onStoreChange();

  // ---------- reading ----------
  const getSettings = () => ({ ...DEFAULT_SETTINGS, ...(cache.settings || {}) });

  function getDay(date) {
    const d = cache.days.get(date) || {};
    return {
      date,
      entries: [...(d.entries || [])],
      workouts: [...(d.workouts || [])],
      weight_lb: d.weight_lb ?? null,
      weight_source: d.weight_source ?? null,
    };
  }

  const getWeighIns = () =>
    [...cache.days.values()]
      .filter((d) => typeof d.weight_lb === 'number')
      .map((d) => ({ date: d.date, weight_lb: d.weight_lb }))
      .sort((a, b) => (a.date < b.date ? -1 : 1));

  // ---------- writing ----------
  // Writes to one document happen one at a time, in order.
  const queues = {};
  function write(id, data) {
    if (status === 'unavailable') throw new Error("Saved data isn't available in this view.");
    if (status !== 'ready') throw new Error('Still loading your saved data. Try again in a moment.');
    const ref = db.doc('tracker/' + id);
    const job = (queues[id] || Promise.resolve())
      .catch(() => {})
      .then(() => (data === null ? ref.delete() : ref.set(data)));
    queues[id] = job;
    return job.catch((error) => {
      throw new Error(
        error && error.code === 'quota_exceeded' ? 'Storage is full. Nothing was saved.' : "Couldn't save. Check your connection and try again."
      );
    });
  }

  // Each save updates the in-memory copy only after the database accepted
  // it, so a failed save never shows as if it had worked.
  async function saveDay(day) {
    const empty = !day.entries.length && !day.workouts.length && day.weight_lb === null;
    await write('d-' + day.date, empty ? null : day);
    if (empty) cache.days.delete(day.date);
    else cache.days.set(day.date, day);
  }

  async function saveFoods(items) {
    await write('foods', { items });
    cache.foods = items;
  }

  async function saveSettings(settings) {
    await write('settings', settings);
    cache.settings = settings;
  }

  // ---------- input checks (same messages as the server) ----------
  function number(value, label, { min, max, integer = false }) {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${label} must be a number.`);
    if (integer && !Number.isInteger(n)) throw new Error(`${label} must be a whole number.`);
    if (n < min || n > max) throw new Error(`${label} must be between ${min} and ${max}.`);
    return n;
  }
  function date(value) {
    if (!logic.isValidDate(value)) throw new Error('Date must look like 2026-01-31.');
    return value;
  }
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // ---------- the calls the screens make ----------
  const routes = {
    'GET /day': ({ query }) => {
      const settings = getSettings();
      const day = getDay(date(query.get('date')));
      const today = query.get('today') ? date(query.get('today')) : day.date;
      const activeCalories = day.workouts.reduce((sum, w) => sum + w.active_calories, 0);
      const target = logic.calorieTarget(settings, activeCalories);
      const caloriesEaten = day.entries.reduce((sum, e) => sum + e.calories, 0);
      const proteinEaten = day.entries.reduce((sum, e) => sum + e.protein_g, 0);
      return {
        date: day.date,
        target,
        addback_pct: settings.workout_addback_pct,
        calories: { eaten: caloriesEaten, target: target.total, left: target.total - caloriesEaten },
        protein: { eaten: proteinEaten, target: settings.protein_target_g, left: settings.protein_target_g - proteinEaten },
        entries: day.entries,
        workouts: day.workouts,
        weigh_in: day.weight_lb === null ? null : { weight_lb: day.weight_lb, source: day.weight_source || 'manual' },
        suggestion: logic.adjustmentSuggestion(settings, getWeighIns(), today),
      };
    },

    'GET /foods': () => [...cache.foods].sort((a, b) => (b.last_used || 0) - (a.last_used || 0)),

    'POST /food-entries': async ({ body }) => {
      const day = getDay(date(body.date));
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 80) throw new Error('Food name must be 1-80 characters.');
      const entry = {
        id: newId(),
        name,
        calories: Math.round(number(body.calories, 'Calories', { min: 0, max: 10000 })),
        protein_g: number(body.protein_g ?? 0, 'Protein', { min: 0, max: 1000 }),
      };
      day.entries.push(entry);
      await saveDay(day);

      // Keep the one-tap list up to date.
      const foods = cache.foods.map((f) => ({ ...f }));
      const existing = body.save_as_food ? foods.find((f) => f.name === name) : foods.find((f) => String(f.id) === String(body.food_id));
      if (existing) {
        existing.last_used = Date.now();
        if (body.save_as_food) Object.assign(existing, { calories: entry.calories, protein_g: entry.protein_g });
        await saveFoods(foods);
      } else if (body.save_as_food) {
        foods.push({ id: newId(), name, calories: entry.calories, protein_g: entry.protein_g, last_used: Date.now() });
        await saveFoods(foods);
      }
      return { ok: true };
    },

    'DELETE /food-entries': async ({ id }) => {
      // The id doesn't say which day it is in, so look through the days.
      for (const stored of cache.days.values()) {
        if ((stored.entries || []).some((e) => e.id === id)) {
          const day = getDay(stored.date);
          day.entries = day.entries.filter((e) => e.id !== id);
          await saveDay(day);
        }
      }
      return { ok: true };
    },

    'DELETE /foods': async ({ id }) => {
      await saveFoods(cache.foods.filter((f) => String(f.id) !== id));
      return { ok: true };
    },

    'POST /workouts': async ({ body }) => {
      const day = getDay(date(body.date));
      day.workouts.push({
        id: newId(),
        active_calories: Math.round(number(body.active_calories, 'Active calories', { min: 1, max: 10000 })),
        source: 'manual',
      });
      await saveDay(day);
      return { ok: true };
    },

    'DELETE /workouts': async ({ id }) => {
      for (const stored of cache.days.values()) {
        if ((stored.workouts || []).some((w) => w.id === id)) {
          const day = getDay(stored.date);
          day.workouts = day.workouts.filter((w) => w.id !== id);
          await saveDay(day);
        }
      }
      return { ok: true };
    },

    'PUT /weigh-ins': async ({ body }) => {
      const day = getDay(date(body.date));
      day.weight_lb = Math.round(number(body.weight_lb, 'Weight', { min: 50, max: 700 }) * 10) / 10;
      day.weight_source = 'manual';
      await saveDay(day);
      return { ok: true };
    },

    'DELETE /weigh-ins': async ({ id }) => {
      const day = getDay(date(id));
      day.weight_lb = null;
      day.weight_source = null;
      await saveDay(day);
      return { ok: true };
    },

    'GET /progress': ({ query }) => {
      const today = date(query.get('today'));
      const settings = getSettings();
      const weighIns = getWeighIns();
      return {
        stats: logic.progressStats(settings, weighIns, today),
        avg_window_days: settings.avg_window_days,
        points: weighIns.length ? logic.trendSeries(weighIns, weighIns[0].date, today, settings.avg_window_days) : [],
      };
    },

    'GET /settings': () => ({ settings: getSettings(), api_token: null }),

    'PUT /settings': async ({ body }) => {
      const current = getSettings();
      const next = { ...current };
      for (const [key, [min, max, integer]] of Object.entries(EDITABLE_SETTINGS)) {
        if (body[key] != null) next[key] = number(body[key], key.replaceAll('_', ' '), { min, max, integer });
      }
      if (body.timezone != null) {
        if (!logic.isValidTimezone(body.timezone)) throw new Error('Unknown time zone. Example: America/Chicago');
        next.timezone = body.timezone;
      }
      if (next.goal_weight_lb >= next.start_weight_lb) throw new Error('Goal weight must be below start weight.');
      // Changing the base target by hand restarts the plateau clock.
      if (next.base_calories !== current.base_calories) next.last_adjustment_date = localToday();
      await saveSettings(next);
      return { settings: next };
    },

    'POST /suggestion/accept': async ({ body }) => {
      const today = date(body.today);
      const settings = getSettings();
      const suggestion = logic.adjustmentSuggestion(settings, getWeighIns(), today);
      if (!suggestion) throw new Error('There is no suggestion to accept right now.');
      await saveSettings({ ...settings, base_calories: suggestion.new_base, last_adjustment_date: today });
      return { ok: true, base_calories: suggestion.new_base };
    },

    'POST /suggestion/snooze': async ({ body }) => {
      await saveSettings({ ...getSettings(), suggestion_snoozed_until: logic.addDays(date(body.today), SNOOZE_DAYS) });
      return { ok: true };
    },
  };

  function localToday() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // Stands in for the server: api('DELETE', '/workouts/abc') -> routes['DELETE /workouts']({ id: 'abc' })
  window.localApi = async function (method, path, body) {
    const [pathname, search] = path.split('?');
    const query = new URLSearchParams(search || '');
    let key = `${method} ${pathname}`;
    let id;
    if (!routes[key]) {
      const cut = pathname.lastIndexOf('/');
      key = `${method} ${pathname.slice(0, cut)}`;
      id = decodeURIComponent(pathname.slice(cut + 1));
    }
    if (!routes[key]) throw new Error('Not available in this copy of the app.');
    return routes[key]({ query, body: body || {}, id });
  };

  // ---------- connect to the Claude database ----------
  // One subscription for the whole app. Each delivery replaces the in-memory
  // copy, so changes made on another device show up here too.
  function onData(snap) {
    cache.settings = null;
    cache.foods = [];
    cache.days = new Map();
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      if (doc.id === 'settings') cache.settings = { ...data };
      else if (doc.id === 'foods') cache.foods = Array.isArray(data.items) ? data.items.map((f) => ({ ...f })) : [];
      else if (doc.id.startsWith('d-') && logic.isValidDate(data.date)) cache.days.set(data.date, data);
    }
    // Only a confirmed (not cached) answer proves what is stored, so only
    // then is saving allowed.
    if (!snap.metadata.fromCache) {
      clearTimeout(slowTimer);
      status = 'ready';
    }
    changed();
  }

  const slowTimer = setTimeout(() => {
    if (status === 'loading') {
      status = 'slow';
      changed();
    }
  }, 10000);

  (async () => {
    db = window.claude && window.claude.use ? await window.claude.use('db') : null;
    if (!db) {
      clearTimeout(slowTimer);
      status = 'unavailable';
      return changed();
    }
    db.collection('tracker').limit(1000).onSnapshot(onData, () => {
      clearTimeout(slowTimer);
      status = 'unavailable';
      changed();
    });
  })();
})();
