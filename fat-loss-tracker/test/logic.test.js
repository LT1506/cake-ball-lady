// Tests for the core rules. Run with: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../src/logic');
const { DEFAULT_SETTINGS } = require('../src/db');

const settings = { ...DEFAULT_SETTINGS, last_adjustment_date: null, suggestion_snoozed_until: null };

// Build daily weigh-ins: weightFor(i) for i = 0..days-1 starting at `start`.
function weighIns(start, days, weightFor) {
  return Array.from({ length: days }, (_, i) => ({
    date: logic.addDays(start, i),
    weight_lb: weightFor(i),
  }));
}

test('rest day target is the base target', () => {
  assert.equal(logic.calorieTarget(settings, 0).total, 2100);
});

test('workout day adds back half the active calories (400 -> 2300)', () => {
  const t = logic.calorieTarget(settings, 400);
  assert.equal(t.add_back, 200);
  assert.equal(t.total, 2300);
});

test('rolling average uses the last 7 days only and skips missed days', () => {
  const w = [
    { date: '2026-01-01', weight_lb: 300 }, // outside the window
    { date: '2026-01-04', weight_lb: 210 },
    { date: '2026-01-08', weight_lb: 208 },
  ];
  assert.deepEqual(logic.rollingAverage(w, '2026-01-08', 7), { avg: 209, count: 2 });
  assert.deepEqual(logic.rollingAverage(w, '2026-02-01', 7), { avg: null, count: 0 });
});

test('no suggestion while the average is dropping', () => {
  const w = weighIns('2026-01-01', 30, (i) => 212 - i * 0.15);
  assert.equal(logic.adjustmentSuggestion(settings, w, '2026-01-30'), null);
});

test('flat for 14 days suggests lowering the base by 150', () => {
  const w = weighIns('2026-01-01', 30, () => 205);
  const s = logic.adjustmentSuggestion(settings, w, '2026-01-30');
  assert.equal(s.old_base, 2100);
  assert.equal(s.new_base, 1950);
});

test('a drop too small to show at 0.1 lb still counts as stalled', () => {
  const w = weighIns('2026-01-01', 30, (i) => 205.02 - i * 0.002);
  assert.ok(logic.adjustmentSuggestion(settings, w, '2026-01-30'));
});

test('no suggestion without enough weigh-ins', () => {
  const w = weighIns('2026-01-25', 6, () => 205); // nothing from 14 days ago
  assert.equal(logic.adjustmentSuggestion(settings, w, '2026-01-30'), null);
});

test('no suggestion right after an adjustment, while snoozed, or at the floor', () => {
  const w = weighIns('2026-01-01', 30, () => 205);
  const today = '2026-01-30';
  assert.equal(logic.adjustmentSuggestion({ ...settings, last_adjustment_date: '2026-01-20' }, w, today), null);
  assert.equal(logic.adjustmentSuggestion({ ...settings, suggestion_snoozed_until: '2026-02-03' }, w, today), null);
  assert.equal(logic.adjustmentSuggestion({ ...settings, base_calories: 1700 }, w, today), null);
  // ...but it comes back once the 14 days are up.
  assert.ok(logic.adjustmentSuggestion({ ...settings, last_adjustment_date: '2026-01-16' }, w, today));
});

test('progress toward goal', () => {
  const w = weighIns('2026-01-01', 30, () => 197);
  const p = logic.progressStats(settings, w, '2026-01-30');
  assert.equal(p.current_avg, 197);
  assert.equal(p.lost_lb, 15);
  assert.equal(p.to_go_lb, 15);
  assert.equal(p.percent, 50);
  assert.equal(p.pace_lb_per_week, 0);
});

test('date helpers', () => {
  assert.equal(logic.addDays('2026-02-28', 1), '2026-03-01');
  assert.ok(logic.isValidDate('2026-12-20'));
  assert.ok(!logic.isValidDate('2026-02-30'));
  assert.equal(logic.todayInTimezone('America/Chicago', new Date('2026-06-02T03:00:00Z')), '2026-06-01');
});
