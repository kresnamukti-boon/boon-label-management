// Read-only live check: pastes labels_loader.js into the real annotation page and confirms the
// panel installs and groups correctly — no commit, no undo, no mutation of annotationState.
'use strict';

const fs = require('fs');
const path = require('path');
const { connect } = require('../tools/cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const urlIncludes = arg('--url-includes', 'annotate');
  const page = await connect({ urlIncludes });
  console.log(`Connected to: ${page.targetInfo.url}\n`);

  const loader = fs.readFileSync(path.join(__dirname, '..', 'labels_loader.js'), 'utf8');
  // Guard against a stale install from an earlier paste this session.
  await page.evaluate(`(() => { delete window.__RWlabelsInstalled; delete window.__RW; })()`);

  const installResult = await page.evaluate(loader);
  console.log('=== paste result ===');
  console.log(installResult);

  const check = await page.evaluate(`(() => {
    const groups = window.__RW._lblGroups();
    const root = document.getElementById('rw-lbl-root');
    const groupListChildren = document.getElementById('rw-lbl-group-list')._children
      ? null // real DOM has no _children, that's stub-only
      : undefined;
    return {
      installed: !!window.__RWlabelsInstalled,
      panelExists: !!root,
      groupCount: groups.length,
      topGroups: groups.slice(0, 5).map(g => ({ code: g.code, count: g.count })),
      groupListHTML_present: !!document.getElementById('rw-lbl-group-list'),
    };
  })()`);
  console.log('\n=== read-only panel check ===');
  console.log(JSON.stringify(check, null, 2));

  page.close();
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
