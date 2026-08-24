// Follow-up read-only probe — round 2. Settles what round 1 left open:
// - the shape of annotationState.labels / .tags (likely the real catalog holding descriptions)
// - where the edit-history array actually lives, since bare `editHistory` is undefined
'use strict';

const { connect } = require('./cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const PROBES = [
  {
    name: 'annotationState.labels (the catalog?)',
    expr: `(() => {
      const l = annotationState.labels;
      if (l == null) return { value: null };
      if (Array.isArray(l)) return { isArray: true, length: l.length, sample: l.slice(0, 8) };
      const keys = Object.keys(l);
      return { isArray: false, keyCount: keys.length, sampleKeys: keys.slice(0, 8),
        sampleEntries: keys.slice(0, 8).map(k => ({ key: k, value: l[k] })) };
    })()`,
  },
  {
    name: 'annotationState.tags (for comparison)',
    expr: `(() => {
      const t = annotationState.tags;
      if (t == null) return { value: null };
      if (Array.isArray(t)) return { isArray: true, length: t.length, sample: t.slice(0, 5) };
      const keys = Object.keys(t);
      return { isArray: false, keyCount: keys.length, sampleEntries: keys.slice(0, 5).map(k => ({ key: k, value: t[k] })) };
    })()`,
  },
  {
    name: 'createHistoryEntry source (to find how/where it is pushed)',
    expr: `(() => {
      try { return { source: createHistoryEntry.toString().slice(0, 1500) }; }
      catch (e) { return { error: e.message }; }
    })()`,
  },
  {
    name: 'saveAnnotationChanges source (first 1500 chars)',
    expr: `(() => {
      try { return { source: saveAnnotationChanges.toString().slice(0, 1500) }; }
      catch (e) { return { error: e.message }; }
    })()`,
  },
  {
    name: 'window keys mentioning history/edit/undo (bare-global search)',
    expr: `(() => {
      const hits = [];
      for (const k in window) {
        if (/history|undo|edit/i.test(k)) hits.push(k);
      }
      return hits;
    })()`,
  },
  {
    name: 'a label entry cross-referenced against annotationState.labels catalog',
    expr: `(() => {
      const ann = annotationState.annotations.find(a => Array.isArray(a.labels) && a.labels.length > 0);
      if (!ann) return { error: 'no annotation with labels found' };
      const entry = ann.labels[0];
      const catalog = annotationState.labels;
      let catalogMatch = null;
      if (catalog && !Array.isArray(catalog)) catalogMatch = catalog[entry.id] || catalog[entry.code] || null;
      if (Array.isArray(catalog)) catalogMatch = catalog.find(c => c.id === entry.id || c.code === entry.code) || null;
      return { annotationLabelEntry: entry, catalogMatch };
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
