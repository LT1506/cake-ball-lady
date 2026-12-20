// Builds claude-artifact/index.html: a single-file copy of the app that can be
// published as a page on Claude (no server). Run: node claude-artifact/build.js
//
// It glues together files that already exist, unchanged:
//   public/styles.css   the styles
//   src/logic.js        the rules
//   claude-artifact/store.js   stands in for the server, saves to Claude's database
//   public/app.js       the screens

const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// src/logic.js is written for Node. For the browser, wrap it and hang its
// functions on window.logic instead of module.exports.
const logic = `(function () {\n${read('src/logic.js').replace('module.exports =', 'window.logic =')}\n})();`;

// The tab bar markup comes straight from public/index.html.
const tabs = read('public/index.html').match(/<nav id="tabs"[\s\S]*?<\/nav>/)[0];

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Fat-Loss Tracker</title>
<meta name="claude:search" content="A personal fat-loss tracker app. Log food, workouts and a morning weigh-in each day and see calories and protein left against daily targets. A progress screen charts daily weight with a rolling average and progress toward a goal weight. Also called a calorie counter, macro tracker or cutting diary.">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<style>
${read('public/styles.css')}
</style>
</head>
<body>
<main id="view" aria-live="polite"></main>
${tabs}
<div id="toast" class="toast" role="status" hidden></div>
<script>
${logic}
</script>
<script>
${read('claude-artifact/store.js')}
</script>
<script>
${read('public/app.js')}
</script>
</body>
</html>
`;

fs.writeFileSync(path.join(__dirname, 'index.html'), html);
console.log(`Wrote claude-artifact/index.html (${Math.round(html.length / 1024)} KB)`);
