// Round 5 — the decisive probe. handleLabelCreate is the shared create+edit submit handler
// (editLabelCode sets editingLabelId then opens the same form); this is the exact commit path
// rw_labelmgr.js must replicate for an in-place description/code edit.
'use strict';

const { connect } = require('./cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const PROBES = [
  { name: 'handleLabelCreate source (full)', expr: `handleLabelCreate.toString()` },
  { name: 'performDeleteLabel source (full)', expr: `performDeleteLabel.toString()` },
];

async function main() {
  const urlIncludes = arg('--url-includes', 'annotate');
  const page = await connect({ urlIncludes });
  console.log(`Connected to: ${page.targetInfo.url}\n`);

  for (const probe of PROBES) {
    console.log(`\n=== ${probe.name} ===`);
    try {
      const result = await page.evaluate(probe.expr);
      console.log(result);
    } catch (err) {
      console.log('PROBE FAILED:', err.message);
    }
  }

  page.close();
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
