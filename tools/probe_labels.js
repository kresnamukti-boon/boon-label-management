// Read-only live inspection of the Constructions Tagger annotation page's label data model.
// Evaluates and dumps only — never writes to annotationState, never clicks anything, never
// calls a host function that mutates state. Run this against a real logged-in annotation page
// before writing rw_labelmgr.js; see README.md "Live probe (phase 0)" for how to launch Chrome.
//
// Usage: node tools/probe_labels.js [--url-includes <substring>]
'use strict';

const { connect } = require('./cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

// Each probe is a self-contained expression string (no host-side helper functions assumed to
// exist) so it can also be pasted into DevTools by hand to sanity-check a surprising result.
const PROBES = [
  {
    name: 'annotationState top-level shape',
    expr: `(() => {
      if (typeof annotationState === 'undefined') return { error: 'annotationState is undefined' };
      const keys = Object.keys(annotationState);
      const anns = annotationState.annotations;
      return {
        keys,
        annotationsIsArray: Array.isArray(anns),
        annotationCount: Array.isArray(anns) ? anns.length : null,
        currentTag: annotationState.currentTag || null,
        currentTool: annotationState.currentTool || null,
        mode: annotationState.mode || null,
        pageId: annotationState.pageId || null,
      };
    })()`,
  },
  {
    name: 'label field shape — first annotations with a non-empty labels array',
    expr: `(() => {
      if (typeof annotationState === 'undefined' || !Array.isArray(annotationState.annotations)) {
        return { error: 'no annotationState.annotations' };
      }
      const withLabels = annotationState.annotations.filter(
        a => Array.isArray(a.labels) && a.labels.length > 0
      );
      return {
        annotationsWithLabels: withLabels.length,
        totalAnnotations: annotationState.annotations.length,
        samples: withLabels.slice(0, 5).map(a => ({
          annotationId: a.id,
          annotationKeys: Object.keys(a),
          hasData: !!a._data,
          dataKeys: a._data ? Object.keys(a._data) : null,
          labels: a.labels,
        })),
      };
    })()`,
  },
  {
    name: 'label code frequency table (grouping premise check)',
    expr: `(() => {
      if (typeof annotationState === 'undefined' || !Array.isArray(annotationState.annotations)) {
        return { error: 'no annotationState.annotations' };
      }
      const counts = {};
      let labelEntryCount = 0;
      for (const a of annotationState.annotations) {
        if (!Array.isArray(a.labels)) continue;
        for (const l of a.labels) {
          labelEntryCount++;
          // Try a few plausible field names since the real one is unconfirmed.
          const key = (l && (l.code ?? l.name ?? l.label ?? l.title ?? JSON.stringify(l)));
          counts[key] = (counts[key] || 0) + 1;
        }
      }
      return { labelEntryCount, counts };
    })()`,
  },
  {
    name: 'editHistory action-type vocabulary (the update-verb question)',
    expr: `(() => {
      if (typeof editHistory === 'undefined' || !Array.isArray(editHistory)) {
        return { error: 'editHistory is undefined or not an array' };
      }
      const types = {};
      for (const e of editHistory) {
        const t = e && e.type;
        types[t] = (types[t] || 0) + 1;
      }
      const labelish = editHistory.filter(
        e => e && e.targetType && String(e.targetType).toLowerCase().includes('label')
      ).slice(0, 3);
      return { totalEntries: editHistory.length, typeCounts: types, labelishSamples: labelish };
    })()`,
  },
  {
    name: 'host function availability',
    expr: `(() => ({
      createHistoryEntry: typeof createHistoryEntry,
      saveAnnotationChanges: typeof saveAnnotationChanges,
      hasPendingAnnotationChanges: typeof hasPendingAnnotationChanges,
      pendingNow: (typeof hasPendingAnnotationChanges === 'function') ? hasPendingAnnotationChanges() : null,
    }))()`,
  },
  {
    name: 'label modal DOM (present only if opened at least once this session)',
    expr: `(() => {
      const modal = document.getElementById('label-modal');
      if (!modal) return { present: false };
      const describe = (id) => {
        const el = document.getElementById(id);
        return el ? { tag: el.tagName, type: el.type || null, value: el.value } : null;
      };
      return {
        present: true,
        titleText: (document.getElementById('label-modal-title') || {}).textContent || null,
        code: describe('label-code'),
        description: describe('label-description'),
      };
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
