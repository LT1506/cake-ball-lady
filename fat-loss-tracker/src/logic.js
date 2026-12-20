// The rules of the app, as plain functions with no database or web code.
// If you want to change how a number is calculated, this is the file.

// ---------- dates ----------
// Days are plain "YYYY-MM-DD" strings everywhere, which sort correctly as text.

function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// "Today" in a given time zone, for when the phone didn't tell us the date.
function todayInTimezone(timezone, now = new Date()) {
  // en-CA formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
}

function isValidTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ---------- daily targets ----------

// Calorie target for one day:
//   base target + (add-back % of that day's workout active calories)
// Example: base 2100, 400 active calories, 50% add-back -> 2300.
function calorieTarget(settings, activeCalories) {
  const addBack = Math.round((activeCalories * settings.workout_addback_pct) / 100);
  return {
    base: settings.base_calories,
    active_calories: activeCalories,
    add_back: addBack,
    total: settings.base_calories + addBack,
  };
}

// ---------- weight trend ----------

// Rolling average ending on `date`: the mean of every weigh-in in the last
// `windowDays` days (including `date`). Missed days are simply skipped.
// Returns { avg, count }, with avg = null when there are no weigh-ins in the window.
function rollingAverage(weighIns, date, windowDays) {
  const from = addDays(date, -(windowDays - 1));
  const inWindow = weighIns.filter((w) => w.date >= from && w.date <= date);
  if (inWindow.length === 0) return { avg: null, count: 0 };
  const sum = inWindow.reduce((total, w) => total + w.weight_lb, 0);
  return { avg: sum / inWindow.length, count: inWindow.length };
}

// One point per calendar day from `from` to `to`, for the chart:
//   { date, weight (or null if no weigh-in that day), avg (or null) }
function trendSeries(weighIns, from, to, windowDays) {
  const byDate = new Map(weighIns.map((w) => [w.date, w.weight_lb]));
  const points = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    points.push({
      date: d,
      weight: byDate.has(d) ? byDate.get(d) : null,
      avg: rollingAverage(weighIns, d, windowDays).avg,
    });
  }
  return points;
}

// An average is only trusted for the plateau check if it's built from at
// least half the days in the window (4 of 7).
function minWeighInsForAverage(windowDays) {
  return Math.ceil(windowDays / 2);
}

// ---------- auto-adjust suggestion ----------

// Should the app suggest lowering the base target today?
// Yes when the rolling average today is not lower than it was `plateau_days`
// ago. It only ever returns a suggestion; nothing is changed until confirmed.
// Returns null (no suggestion) or { old_base, new_base, avg_now, avg_then, ... }.
function adjustmentSuggestion(settings, weighIns, today) {
  const { avg_window_days: windowDays, plateau_days: plateauDays } = settings;

  // Give a new target the full plateau period to work before judging it.
  if (settings.last_adjustment_date && today < addDays(settings.last_adjustment_date, plateauDays)) {
    return null;
  }
  // "Not now" was tapped recently.
  if (settings.suggestion_snoozed_until && today < settings.suggestion_snoozed_until) return null;

  const newBase = settings.base_calories - settings.adjust_step_calories;
  if (newBase < settings.min_base_calories) return null; // already at the floor

  const compareDate = addDays(today, -plateauDays);
  const now = rollingAverage(weighIns, today, windowDays);
  const then = rollingAverage(weighIns, compareDate, windowDays);
  const needed = minWeighInsForAverage(windowDays);
  if (now.count < needed || then.count < needed) return null; // not enough data

  if (now.avg <= settings.goal_weight_lb) return null; // goal reached
  // Compare at the 0.1 lb precision the app displays, so "204.1 -> 204.1"
  // counts as no drop even if the raw averages differ by a few hundredths.
  const tenths = (lb) => Math.round(lb * 10);
  if (tenths(now.avg) < tenths(then.avg)) return null; // still dropping: all good

  return {
    old_base: settings.base_calories,
    new_base: newBase,
    step: settings.adjust_step_calories,
    plateau_days: plateauDays,
    avg_window_days: windowDays,
    avg_now: now.avg,
    avg_then: then.avg,
    compare_date: compareDate,
  };
}

// ---------- progress toward the goal ----------

function progressStats(settings, weighIns, today) {
  const windowDays = settings.avg_window_days;
  const { avg } = rollingAverage(weighIns, today, windowDays);
  const start = settings.start_weight_lb;
  const goal = settings.goal_weight_lb;
  const totalToLose = start - goal;

  let percent = null;
  if (avg !== null && totalToLose > 0) {
    percent = Math.min(100, Math.max(0, ((start - avg) / totalToLose) * 100));
  }

  // Recent pace: change in the rolling average over the last 14 days, per week.
  const earlier = rollingAverage(weighIns, addDays(today, -14), windowDays).avg;
  const pacePerWeek = avg !== null && earlier !== null ? (earlier - avg) / 2 : null;

  return {
    current_avg: avg,
    start_weight_lb: start,
    goal_weight_lb: goal,
    lost_lb: avg === null ? null : start - avg,
    to_go_lb: avg === null ? null : Math.max(0, avg - goal),
    percent,
    pace_lb_per_week: pacePerWeek,
  };
}

module.exports = {
  isValidDate,
  addDays,
  todayInTimezone,
  isValidTimezone,
  calorieTarget,
  rollingAverage,
  trendSeries,
  minWeighInsForAverage,
  adjustmentSuggestion,
  progressStats,
};
