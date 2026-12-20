// The whole front end. No framework and no build step:
//   1. `state` says which screen and which day we're looking at.
//   2. render() fetches what that screen needs and writes HTML into <main>.
//   3. Taps and form submits call the API, then render() again.

const view = document.querySelector('#view');
const tabs = document.querySelector('#tabs');
const toastEl = document.querySelector('#toast');

const state = {
  tab: 'today', // 'today' | 'progress' | 'settings' | 'login'
  date: localToday(), // the day shown on the Today screen
  range: 90, // days shown on the chart (0 = all)
  removingFoods: false, // "Edit" mode for the saved-food chips
  newToken: null, // a just-generated API token, shown once
};

// ---------- small helpers ----------

// Today's date on this phone, as YYYY-MM-DD.
function localToday() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// "2026-12-20" -> "Sun, Dec 20"
function prettyDate(dateStr, options = { weekday: 'short', month: 'short', day: 'numeric' }) {
  return new Date(dateStr + 'T00:00:00Z').toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
}

// Always escape text that came from user input before putting it in HTML.
function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const int = (n) => Math.round(n).toLocaleString('en-US'); // 2300 -> "2,300"
const one = (n) => (Math.round(n * 10) / 10).toLocaleString('en-US'); // 208.44 -> "208.4"
const lb = (n) => Number(n).toFixed(1); // weights always show one decimal: "204.0"
const percent = (part, whole) => (whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0);

let toastTimer;
function toast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 3000);
}

// Call the server. Returns the JSON, or throws an Error with a readable message.
async function api(method, path, body) {
  // The Claude-hosted copy has no server: store.js answers the same calls.
  if (window.localApi) return window.localApi(method, path, body);
  let response;
  try {
    response = await fetch('/api' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Can't reach the server. Check your connection.");
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== '/login') {
    state.tab = 'login';
    render();
    throw new Error('Please log in.');
  }
  if (!response.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

// ---------- screens ----------

async function render() {
  tabs.hidden = state.tab === 'login';
  for (const button of tabs.querySelectorAll('button')) {
    if (button.dataset.tab === state.tab) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  try {
    if (state.tab === 'login') renderLogin();
    else if (state.tab === 'today') await renderToday();
    else if (state.tab === 'progress') await renderProgress();
    else if (state.tab === 'settings') await renderSettings();
  } catch (error) {
    if (state.tab !== 'login') toast(error.message);
  }
  // Claude-hosted copy only: say so while saved data is loading or unreachable.
  const notice = window.storeNotice ? window.storeNotice() : '';
  if (notice) view.insertAdjacentHTML('afterbegin', `<p class="card muted">${esc(notice)}</p>`);
}

function renderLogin() {
  view.innerHTML = `
    <div class="login">
      <img src="/icons/icon-192.png" alt="">
      <h1>Fat-Loss Tracker</h1>
      <form data-form="login" class="stack">
        <input type="password" name="password" placeholder="Password" aria-label="Password"
               autocomplete="current-password" required>
        <button class="btn block">Log in</button>
      </form>
    </div>`;
}

// ----- Today -----
async function renderToday() {
  const today = localToday();
  const [day, foods] = await Promise.all([
    api('GET', `/day?date=${state.date}&today=${today}`),
    api('GET', '/foods'),
  ]);
  const isToday = state.date === today;
  const { calories, protein, target } = day;
  const over = calories.left < 0;
  const proteinDone = protein.left <= 0;

  const targetLine = target.add_back
    ? `${int(target.base)} base + ${int(target.add_back)} back from workout (${one(day.addback_pct)}% of ${int(target.active_calories)})`
    : `Rest-day target`;

  const suggestion = day.suggestion && isToday ? `
    <section class="card banner">
      <h2>Weight has stalled</h2>
      <p>Your ${day.suggestion.avg_window_days}-day average hasn't dropped in ${day.suggestion.plateau_days} days
         (${lb(day.suggestion.avg_then)} → ${lb(day.suggestion.avg_now)} lb).
         Lower your base target from ${int(day.suggestion.old_base)} to
         <strong>${int(day.suggestion.new_base)}</strong> calories?</p>
      <div class="row">
        <button class="btn" data-action="accept-suggestion">Lower to ${int(day.suggestion.new_base)}</button>
        <button class="btn secondary" data-action="snooze-suggestion">Not now</button>
      </div>
    </section>` : '';

  view.innerHTML = `
    <header class="daynav">
      <button data-action="prev-day" aria-label="Previous day">‹</button>
      <div>
        <h1>${isToday ? 'Today' : prettyDate(state.date)}</h1>
        <p class="muted">${isToday ? prettyDate(state.date) : '<button class="link" data-action="go-today">Back to today</button>'}</p>
      </div>
      <button data-action="next-day" aria-label="Next day" ${isToday ? 'disabled' : ''}>›</button>
    </header>

    ${suggestion}

    <section class="card">
      <p class="label">${over ? 'Calories over target' : 'Calories left'}</p>
      <p class="big ${over ? 'over' : ''}">${int(Math.abs(calories.left))}</p>
      <div class="bar ${over ? 'over' : ''}"><span style="width:${percent(calories.eaten, calories.target)}%"></span></div>
      <p class="num">${int(calories.eaten)} eaten of <strong>${int(calories.target)}</strong></p>
      <p class="muted">${targetLine}</p>
    </section>

    <section class="card">
      <p class="label">${proteinDone ? 'Protein target hit' : 'Protein left'}</p>
      <p class="big">${proteinDone ? '✓' : one(protein.left)} <small>${proteinDone ? '' : 'g'}</small></p>
      <div class="bar ${proteinDone ? 'good' : ''}"><span style="width:${percent(protein.eaten, protein.target)}%"></span></div>
      <p class="num">${one(protein.eaten)} g eaten of <strong>${int(protein.target)} g</strong></p>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Log food</h2>
        ${foods.length ? `<button class="link" data-action="toggle-remove-foods">${state.removingFoods ? 'Done' : 'Edit saved'}</button>` : ''}
      </div>
      ${foods.length ? `
        <div class="chips">
          ${foods.map((f) => `
            <button class="chip ${state.removingFoods ? 'removing' : ''}"
                    data-action="${state.removingFoods ? 'remove-food' : 'log-food'}" data-id="${f.id}"
                    data-name="${esc(f.name)}" data-calories="${f.calories}" data-protein="${f.protein_g}">
              ${esc(f.name)}<small>${int(f.calories)} cal · ${one(f.protein_g)} g</small>
            </button>`).join('')}
        </div>
        ${state.removingFoods ? '<p class="muted">Tap a saved food to remove it.</p>' : ''}` : ''}
      <form data-form="food" class="stack">
        <input type="text" name="name" placeholder="Food name" aria-label="Food name" maxlength="80" required autocomplete="off">
        <div class="row">
          <input type="number" name="calories" placeholder="Calories" aria-label="Calories" inputmode="numeric" min="0" max="10000" required>
          <input type="number" name="protein_g" placeholder="Protein (g)" aria-label="Protein in grams" inputmode="decimal" min="0" max="1000" step="any">
          <button class="btn fixed">Add</button>
        </div>
        <label class="check"><input type="checkbox" name="save_as_food"> Save for one-tap logging</label>
      </form>
      ${day.entries.length ? `
        <ul class="list">
          ${day.entries.map((e) => `
            <li>
              <span class="grow">${esc(e.name)}</span>
              <span class="meta">${int(e.calories)} cal · ${one(e.protein_g)} g</span>
              <button class="x" data-action="delete-entry" data-id="${e.id}" aria-label="Remove ${esc(e.name)}">✕</button>
            </li>`).join('')}
        </ul>` : '<p class="muted">Nothing logged yet.</p>'}
    </section>

    <section class="card">
      <h2>Workout</h2>
      <form data-form="workout" class="row">
        <input type="number" name="active_calories" placeholder="Active calories" aria-label="Active calories" inputmode="numeric" min="1" max="10000" required>
        <button class="btn fixed">Add</button>
      </form>
      ${day.workouts.length ? `
        <ul class="list">
          ${day.workouts.map((w) => `
            <li>
              <span class="grow">${int(w.active_calories)} active cal${w.source === 'apple_health' ? ' <span class="muted">· Apple Health</span>' : ''}</span>
              <button class="x" data-action="delete-workout" data-id="${w.id}" aria-label="Remove workout">✕</button>
            </li>`).join('')}
        </ul>` : '<p class="muted" style="margin-top:8px">No workout logged: rest-day target.</p>'}
    </section>

    <section class="card">
      <h2>Morning weigh-in</h2>
      <form data-form="weigh-in" class="row">
        <input type="number" name="weight_lb" placeholder="Weight (lb)" aria-label="Weight in pounds" inputmode="decimal" min="50" max="700" step="any"
               value="${day.weigh_in ? day.weigh_in.weight_lb : ''}" required>
        <button class="btn fixed">${day.weigh_in ? 'Update' : 'Save'}</button>
      </form>
      ${day.weigh_in ? `
        <p class="muted" style="margin-top:4px">
          Saved${day.weigh_in.source === 'apple_health' ? ' from Apple Health' : ''}.
          <button class="link" data-action="delete-weigh-in">Remove</button>
        </p>` : ''}
    </section>`;
}

// ----- Progress -----
async function renderProgress() {
  const data = await api('GET', `/progress?today=${localToday()}`);
  const s = data.stats;
  const windowLabel = `${data.avg_window_days}-day average`;
  const points = state.range ? data.points.slice(-state.range) : data.points;
  const weighIns = data.points.filter((p) => p.weight !== null).reverse().slice(0, 14);
  const dash = '–';

  view.innerHTML = `
    <header class="daynav"><span></span><div><h1>Progress</h1></div><span></span></header>

    <div class="tiles">
      <div class="tile"><p class="value">${s.current_avg === null ? dash : lb(s.current_avg)}</p><p class="label">${windowLabel} (lb)</p></div>
      <div class="tile"><p class="value">${s.lost_lb === null ? dash : lb(s.lost_lb)}</p><p class="label">lb lost</p></div>
      <div class="tile"><p class="value">${s.to_go_lb === null ? dash : lb(s.to_go_lb)}</p><p class="label">lb to go</p></div>
    </div>

    <section class="card">
      <div class="card-head">
        <h2>Toward ${one(s.goal_weight_lb)} lb</h2>
        <span class="muted num">${s.percent === null ? '' : Math.round(s.percent) + '%'}</span>
      </div>
      <div class="bar good"><span style="width:${s.percent || 0}%"></span></div>
      <div class="ends muted num"><span>Start ${one(s.start_weight_lb)}</span><span>Goal ${one(s.goal_weight_lb)}</span></div>
      ${s.pace_lb_per_week === null ? '' : `
        <p class="muted" style="margin-top:8px">Last 14 days:
          ${Math.abs(s.pace_lb_per_week) < 0.05 ? 'no change' : `${one(Math.abs(s.pace_lb_per_week))} lb/week ${s.pace_lb_per_week > 0 ? 'down' : 'up'}`}.</p>`}
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Weight</h2>
        <div class="segmented" role="group" aria-label="Chart range">
          ${[[30, '30d'], [90, '90d'], [0, 'All']].map(([days, label]) =>
            `<button data-action="range" data-days="${days}" aria-pressed="${state.range === days}">${label}</button>`).join('')}
        </div>
      </div>
      ${points.length ? `
        <div class="chart" id="chart"></div>
        <div class="legend">
          <span><i class="k-dot"></i>Daily weigh-in</span>
          <span><i class="k-avg"></i>${windowLabel}</span>
          <span><i class="k-goal"></i>Goal</span>
        </div>` : '<p class="muted">No weigh-ins yet. Log your morning weight on the Today tab.</p>'}
    </section>

    ${weighIns.length ? `
      <section class="card">
        <h2>Recent weigh-ins</h2>
        <ul class="list">
          ${weighIns.map((p) => `
            <li>
              <span class="grow">${prettyDate(p.date)}</span>
              <span class="meta">${lb(p.weight)} lb · avg ${lb(p.avg)}</span>
            </li>`).join('')}
        </ul>
      </section>` : ''}`;

  if (points.length) drawChart(document.querySelector('#chart'), points, s.goal_weight_lb, windowLabel);
}

// Draws the weight chart as SVG: gray dots for each weigh-in, a blue line for
// the rolling average, and a dashed line at the goal. Touch or hover to read values.
function drawChart(el, points, goal, windowLabel) {
  const W = el.clientWidth || 340;
  const H = 220;
  const m = { top: 14, right: 12, bottom: 22, left: 34 }; // margins around the plot

  // Y scale: cover every value and the goal, rounded out to whole "steps".
  const values = points.flatMap((p) => [p.weight, p.avg]).filter((v) => v !== null);
  const lo = Math.min(goal, ...values);
  const hi = Math.max(goal, ...values);
  const step = [1, 2, 5, 10, 20, 50].find((s) => (hi - lo) / s <= 7) || 100;
  const yMin = Math.floor((lo - 0.5) / step) * step;
  const yMax = Math.ceil((hi + 0.5) / step) * step;
  const x = (i) => m.left + (points.length === 1 ? 0.5 : i / (points.length - 1)) * (W - m.left - m.right);
  const y = (v) => m.top + ((yMax - v) / (yMax - yMin)) * (H - m.top - m.bottom);

  let svg = '';
  for (let v = yMin; v <= yMax; v += step) {
    svg += `<line class="grid" x1="${m.left}" x2="${W - m.right}" y1="${y(v)}" y2="${y(v)}"/>
            <text class="axis" x="${m.left - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  }

  // Date labels: first, middle and last day.
  const labelAt = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
  labelAt.forEach((i, n) => {
    const anchor = labelAt.length === 1 ? 'middle' : n === 0 ? 'start' : n === labelAt.length - 1 ? 'end' : 'middle';
    svg += `<text class="axis" x="${x(i)}" y="${H - 4}" text-anchor="${anchor}">${prettyDate(points[i].date, { month: 'short', day: 'numeric' })}</text>`;
  });

  // Goal line.
  svg += `<line class="goal" x1="${m.left}" x2="${W - m.right}" y1="${y(goal)}" y2="${y(goal)}"/>
          <text class="goal-label" x="${W - m.right}" y="${y(goal) - 5}" text-anchor="end">Goal ${one(goal)}</text>`;

  // Daily weigh-ins.
  const r = points.length > 120 ? 1.8 : 2.6;
  points.forEach((p, i) => {
    if (p.weight !== null) svg += `<circle class="dot" cx="${x(i)}" cy="${y(p.weight)}" r="${r}"/>`;
  });

  // Rolling average line (breaks wherever there's no average).
  let path = '';
  let penDown = false;
  points.forEach((p, i) => {
    if (p.avg === null) return (penDown = false);
    path += `${penDown ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.avg).toFixed(1)}`;
    penDown = true;
  });
  svg += `<path class="avg" d="${path}"/>`;
  const last = points.length - 1;
  if (points[last].avg !== null) svg += `<circle class="end" cx="${x(last)}" cy="${y(points[last].avg)}" r="4.5"/>`;

  svg += `<line class="cross" id="cross" y1="${m.top}" y2="${H - m.bottom}" visibility="hidden"/>`;
  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img"
         aria-label="Daily weight and ${windowLabel}. The same numbers are listed under Recent weigh-ins.">${svg}</svg>
    <div class="tip" hidden></div>`;

  // Touch / hover: show the nearest day's numbers.
  const cross = el.querySelector('#cross');
  const tip = el.querySelector('.tip');
  function show(event) {
    const box = el.getBoundingClientRect();
    const px = event.clientX - box.left;
    const i = Math.max(0, Math.min(last, Math.round(((px - m.left) / (W - m.left - m.right)) * last))) || 0;
    const p = points[i];
    cross.setAttribute('x1', x(i));
    cross.setAttribute('x2', x(i));
    cross.setAttribute('visibility', 'visible');
    tip.innerHTML = `<strong>${prettyDate(p.date)}</strong><br>
      Weigh-in: ${p.weight === null ? 'none' : lb(p.weight) + ' lb'}<br>
      ${windowLabel}: ${p.avg === null ? 'none' : lb(p.avg) + ' lb'}`;
    tip.hidden = false;
    const left = Math.max(0, Math.min(W - tip.offsetWidth, x(i) - tip.offsetWidth / 2));
    tip.style.left = left + 'px';
  }
  function hide() {
    cross.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  }
  el.addEventListener('pointerdown', show);
  el.addEventListener('pointermove', show);
  el.addEventListener('pointerleave', hide);
  el.addEventListener('pointercancel', hide);
}

// ----- Settings -----
// Each row: [setting name, label, hint, step]
const SETTING_FIELDS = [
  ['base_calories', 'Base calorie target', 'Your rest-day target.', 1],
  ['workout_addback_pct', 'Workout add-back (%)', 'Share of workout active calories added to the target.', 'any'],
  ['protein_target_g', 'Protein target (g)', 'Same every day.', 1],
  ['start_weight_lb', 'Start weight (lb)', '', 'any'],
  ['goal_weight_lb', 'Goal weight (lb)', '', 'any'],
  ['avg_window_days', 'Weight average (days)', 'Length of the rolling average.', 1],
  ['plateau_days', 'Plateau length (days)', 'No drop in the average for this long triggers a suggestion.', 1],
  ['adjust_step_calories', 'Suggested cut (calories)', 'How much the suggestion lowers the base target.', 1],
  ['min_base_calories', 'Lowest base target', 'The app never suggests going below this.', 1],
];

async function renderSettings() {
  const { settings, api_token: token } = await api('GET', '/settings');
  const endpoint = `${location.origin}/api/health`;

  view.innerHTML = `
    <header class="daynav"><span></span><div><h1>Settings</h1></div><span></span></header>

    <section class="card">
      <h2>Targets and rules</h2>
      <form data-form="settings">
        ${SETTING_FIELDS.map(([key, label, hint, step]) => `
          <label class="field">
            <span class="name">${label}</span>
            <span class="hint">${hint}</span>
            <input type="number" name="${key}" value="${settings[key]}" step="${step}" inputmode="decimal" required>
          </label>`).join('')}
        <label class="field">
          <span class="name">Time zone</span>
          <span class="hint">Only used when the Apple Health Shortcut doesn't send a date.</span>
          <input type="text" name="timezone" value="${esc(settings.timezone)}" autocapitalize="off" autocomplete="off" required>
        </label>
        <button class="btn block" style="margin-top:8px">Save settings</button>
      </form>
    </section>

    ${window.localApi ? `
    <section class="card stack">
      <h2>Apple Health</h2>
      <p class="muted">This copy runs inside Claude and saves to your Claude account. It has no address an iOS Shortcut can send to; that needs the deployed server version described in the README.</p>
    </section>` : `
    <section class="card stack">
      <h2>Apple Health (iOS Shortcut)</h2>
      <p class="muted">Your Shortcut sends active calories and weight to this address, using a personal API token. The README shows the exact setup.</p>
      <p class="token">${esc(endpoint)}</p>
      ${state.newToken ? `
        <p><strong>Your new token</strong> (shown only once, copy it now):</p>
        <p class="token" id="token">${esc(state.newToken)}</p>
        <button class="btn secondary block" data-action="copy-token">Copy token</button>` : `
        <p class="muted">${token
          ? `A token exists (created ${esc(token.created_at.slice(0, 10))}, ${token.last_used_at ? 'last used ' + esc(token.last_used_at.slice(0, 10)) : 'never used'}).`
          : 'No token yet.'}</p>
        <button class="btn secondary block" data-action="new-token">${token ? 'Replace token' : 'Create token'}</button>`}
    </section>

    <section class="card">
      <button class="btn secondary block" data-action="logout">Log out</button>
    </section>`}`;
}

// ---------- actions: taps on anything with data-action ----------

const actions = {
  'prev-day': () => (state.date = addDays(state.date, -1)),
  'next-day': () => (state.date = addDays(state.date, 1)),
  'go-today': () => (state.date = localToday()),
  range: (el) => (state.range = Number(el.dataset.days)),
  'toggle-remove-foods': () => (state.removingFoods = !state.removingFoods),

  'log-food': async (el) => {
    await api('POST', '/food-entries', {
      date: state.date,
      name: el.dataset.name,
      calories: Number(el.dataset.calories),
      protein_g: Number(el.dataset.protein),
      food_id: el.dataset.id,
    });
    toast(`Logged ${el.dataset.name}`);
  },
  'remove-food': (el) => api('DELETE', `/foods/${el.dataset.id}`),
  'delete-entry': (el) => api('DELETE', `/food-entries/${el.dataset.id}`),
  'delete-workout': (el) => api('DELETE', `/workouts/${el.dataset.id}`),
  'delete-weigh-in': () => api('DELETE', `/weigh-ins/${state.date}`),

  'accept-suggestion': async () => {
    const result = await api('POST', '/suggestion/accept', { today: localToday() });
    toast(`Base target is now ${int(result.base_calories)}`);
  },
  'snooze-suggestion': () => api('POST', '/suggestion/snooze', { today: localToday() }),

  'new-token': async () => {
    if (!confirm('Create a new API token? Any existing token stops working.')) return;
    state.newToken = (await api('POST', '/token')).token;
  },
  'copy-token': async () => {
    await navigator.clipboard.writeText(state.newToken);
    toast('Token copied');
  },
  logout: async () => {
    await api('POST', '/logout');
    state.tab = 'login';
  },
};

document.addEventListener('click', async (event) => {
  const tabButton = event.target.closest('[data-tab]');
  if (tabButton) {
    state.tab = tabButton.dataset.tab;
    state.newToken = null;
    if (state.tab === 'today') state.date = localToday();
    await render();
    return window.scrollTo(0, 0); // each screen starts at the top
  }
  const el = event.target.closest('[data-action]');
  if (!el) return;
  try {
    await actions[el.dataset.action](el);
  } catch (error) {
    toast(error.message);
  }
  render();
});

// ---------- forms: anything with data-form ----------

const forms = {
  login: async (f) => {
    await api('POST', '/login', { password: f.password });
    state.tab = 'today';
    state.date = localToday();
  },
  food: (f) =>
    api('POST', '/food-entries', {
      date: state.date,
      name: f.name,
      calories: Number(f.calories),
      protein_g: f.protein_g === '' ? 0 : Number(f.protein_g),
      save_as_food: f.save_as_food === 'on',
    }),
  workout: (f) => api('POST', '/workouts', { date: state.date, active_calories: Number(f.active_calories) }),
  'weigh-in': async (f) => {
    await api('PUT', '/weigh-ins', { date: state.date, weight_lb: Number(f.weight_lb) });
    toast('Weigh-in saved');
  },
  settings: async (f) => {
    const body = { timezone: f.timezone.trim() };
    for (const [key] of SETTING_FIELDS) body[key] = Number(f[key]);
    await api('PUT', '/settings', body);
    toast('Settings saved');
  },
};

document.addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-form]');
  if (!form) return;
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(form)); // { name: value, ... }
  try {
    await forms[form.dataset.form](fields);
    render();
  } catch (error) {
    toast(error.message); // keep what was typed so it can be fixed
  }
});

// ---------- start ----------

// Coming back to the app on a new day should show the new day.
let lastSeenDay = localToday();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || state.tab === 'login') return;
  const today = localToday();
  if (today !== lastSeenDay) {
    lastSeenDay = today;
    state.date = today;
  }
  // Don't redraw (and wipe) a form someone is in the middle of typing in.
  if (!isTyping()) render();
});

// True while a field is focused or holds text that hasn't been saved yet.
// Redrawing then would wipe it.
const isTyping = () =>
  (view.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') ||
  [...view.querySelectorAll('input:not([type=checkbox])')].some((input) => input.value !== input.defaultValue);

if (window.localApi) {
  // Claude-hosted copy: redraw when saved data arrives or changes on another
  // device, but never under someone's fingers; catch up when they finish.
  let stale = false;
  window.onStoreChange = () => (isTyping() ? (stale = true) : render());
  view.addEventListener('focusout', () => setTimeout(() => stale && !isTyping() && ((stale = false), render()), 0));
  // Keep the open screen across page updates.
  const hot = window.claude?.hot;
  hot?.snapshot?.(() => ({ tab: state.tab, date: state.date, range: state.range }));
  const start = (saved) => {
    if (saved && saved.tab && saved.tab !== 'login') Object.assign(state, { tab: saved.tab, date: saved.date || state.date, range: saved.range ?? state.range });
    render();
  };
  hot?.ready ? hot.ready(start) : start(hot?.data ?? {});
} else {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  render();
}
