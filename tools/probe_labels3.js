// Follow-up read-only probe — round 3. Settles the editHistory object's real shape/methods,
// and inspects editLabelCode (and any sibling label-editing function) since that is likely the
// app's own sanctioned way to mutate a label field.
'use strict';

const { connect } = require('./cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const PROBES = [
  {
    name: 'editHistory object shape (methods + own props)',
    expr: `(() => {
      if (typeof editHistory === 'undefined') return { error: 'truly undefined' };
      const proto = Object.getPrototypeOf(editHistory);
      const ctorName = proto && proto.constructor && proto.constructor.name;
      const protoMethods = proto ? Object.getOwnPropertyNames(proto) : [];
      const ownProps = Object.getOwnPropertyNames(editHistory);
      let entriesPreview = null;
      for (const p of ownProps) {
        if (Array.isArray(editHistory[p])) { entriesPreview = { prop: p, length: editHistory[p].length, sample: editHistory[p].slice(-3) }; break; }
      }
      return { typeofValue: typeof editHistory, ctorName, protoMethods, ownProps, entriesPreview };
    })()`,
  },
  {
    name: 'window function names mentioning "label" (case-insensitive)',
    expr: `(() => {
      const hits = [];
      for (const k in window) {
        if (/label/i.test(k) && typeof window[k] === 'function') hits.push(k);
      }
      return hits;
    })()`,
  },
  {
    name: 'editLabelCode source',
    expr: `(() => {
      try { return { source: editLabelCode.toString().slice(0, 3000) }; }
      catch (e) { return { error: e.message }; }
    })()`,
  },
];

async function main() {
  const urlIncludes = arg('--url-includes', 'annotate');
  const page = await connect({ urlIncludes });
  console.log(`Connected to: ${page.targetInfo.url}\n`);

  for (const probe of PROBES) {
    console.log(`\n=== ${probe.name} ===`);
    try {
      const result = await page.evaluate(probe.expr);
      console.log(JSON.stringify(result, null, 2));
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
