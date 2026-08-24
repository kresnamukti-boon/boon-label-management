// Follow-up read-only probe — round 4. Finds the actual label-edit commit path: deleteLabel's
// source (as a template for how a label mutation pushes to editHistory), and the label
// submit button's real event listeners via the DevTools console-utils getEventListeners API
// (requires includeCommandLineAPI).
'use strict';

const { connect } = require('./cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const PROBES = [
  { name: 'deleteLabel source', expr: `deleteLabel.toString().slice(0, 3000)`, api: false },
  { name: 'copyLabel source', expr: `copyLabel.toString().slice(0, 2000)`, api: false },
  {
    name: 'label-submit-btn listeners (via getEventListeners)',
    expr: `(() => {
      const btn = document.getElementById('label-submit-btn');
      if (!btn) return { error: 'no #label-submit-btn' };
      try {
        const listeners = getEventListeners(btn);
        return Object.fromEntries(Object.entries(listeners).map(([type, arr]) =>
          [type, arr.map(l => l.listener.toString().slice(0, 2000))]
        ));
      } catch (e) { return { error: e.message }; }
    })()`,
    api: true,
  },
  {
    name: 'label form element + its submit listeners',
    expr: `(() => {
      const btn = document.getElementById('label-submit-btn');
      const form = btn && btn.closest('form');
      if (!form) return { error: 'no enclosing form found for label-submit-btn' };
      try {
        const listeners = getEventListeners(form);
        return {
          formId: form.id,
          types: Object.keys(listeners),
          submitListeners: (listeners.submit || []).map(l => l.listener.toString().slice(0, 3000)),
        };
      } catch (e) { return { error: e.message }; }
    })()`,
    api: true,
  },
];

async function main() {
  const urlIncludes = arg('--url-includes', 'annotate');
  const page = await connect({ urlIncludes });
  console.log(`Connected to: ${page.targetInfo.url}\n`);

  for (const probe of PROBES) {
    console.log(`\n=== ${probe.name} ===`);
    try {
      const result = await page.evaluate(probe.expr, { includeCommandLineAPI: probe.api });
      console.log(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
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
