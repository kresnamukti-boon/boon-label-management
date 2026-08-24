// Round 7 — read the real parsed script source (Debugger domain, no breakpoints, no
// execution) to find handleLabelCreate's full body, since it's closed over and unreachable
// via toString() from outside its module.
'use strict';

const { connect } = require('./cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const urlIncludes = arg('--url-includes', 'annotate');
  const page = await connect({ urlIncludes });
  console.log(`Connected to: ${page.targetInfo.url}\n`);

  await page.enableDebugger();
  const hits = await page.findInScripts('function handleLabelCreate', 4000);
  console.log(`Found in ${hits.length} script(s)`);
  for (const h of hits) {
    console.log(`\n--- ${h.url} (${h.matchCount} match) ---`);
    console.log(h.matches[0]);
  }

  page.close();
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
