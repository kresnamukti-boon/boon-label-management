// Round 9 — read-only investigation of the missing piece rounds 1-8 never needed: how (if at
// all) the host app associates a label with an annotation. Rounds 1-8 fully mapped label-TEXT
// editing (`handleLabelCreate`'s edit branch) but explicitly scoped out `annotationState
// .annotations[].labels` (CLAUDE.md round 1: "this add-on never needs to touch the per-
// annotation `labels[]` references at all"). This probe exists because a new feature now does.
//
// Evaluates and dumps only. Never assigns to annotationState/editHistory, never dispatches a
// DOM event, never clicks anything, never sets a breakpoint (Debugger.enable here only replays
// already-parsed script text, exactly as rounds 5-7 used it).
//
// Usage: node tools/probe_labels9.js [--url-includes <substring>]
'use strict';

const { connect } = require('./cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

// Each probe is a self-contained expression string, matching every prior round's convention so
// any one of these can also be pasted into DevTools by hand to sanity-check a surprising result.
const PROBES = [
  {
    name: '1. annotation shape — full keys + labels[] ref shape + _data mirror check',
    expr: `(() => {
      if (typeof annotationState === 'undefined' || !Array.isArray(annotationState.annotations)) {
        return { error: 'no annotationState.annotations' };
      }
      const withLabels = annotationState.annotations.filter(
        a => Array.isArray(a.labels) && a.labels.length > 0
      );
      return {
        totalAnnotations: annotationState.annotations.length,
        annotationsWithLabels: withLabels.length,
        samples: withLabels.slice(0, 5).map(a => ({
          annotationId: a.id,
          annotationKeys: Object.keys(a),
          deleted: !!a._deleted,
          hasData: !!a._data,
          dataKeys: a._data ? Object.keys(a._data) : null,
          dataLabelsMirror: a._data ? a._data.labels : undefined,
          labels: a.labels,
        })),
      };
    })()`,
  },
  {
    name: '2. annotations-per-label frequency tables (by id and by code)',
    expr: `(() => {
      if (typeof annotationState === 'undefined' || !Array.isArray(annotationState.annotations)) {
        return { error: 'no annotationState.annotations' };
      }
      const byId = {}, byCode = {};
      for (const a of annotationState.annotations) {
        if (a._deleted || !Array.isArray(a.labels)) continue;
        for (const ref of a.labels) {
          if (!ref) continue;
          if (ref.id != null) byId[ref.id] = (byId[ref.id] || 0) + 1;
          if (ref.code != null) byCode[ref.code] = (byCode[ref.code] || 0) + 1;
        }
      }
      return { byId, byCode };
    })()`,
  },
  {
    name: '3. copy/paste/move/delete family — full source via toString()',
    expr: `(() => {
      const names = ['copyLabel', 'copySelectedLabel', 'pasteLabel', 'resolvePastedLabels', 'moveLabelBbox', 'deleteLabel'];
      const out = {};
      for (const n of names) {
        try { out[n] = (typeof window[n] === 'function') ? window[n].toString() : { typeofResult: typeof window[n] }; }
        catch (e) { out[n] = { error: e.message }; }
      }
      return out;
    })()`,
  },
  {
    name: '4a. bundle grep — candidate write-site needles',
    expr: null, // handled specially in main(): one findInScripts call per needle
    needles: [
      '.labels.push',
      'annotation.labels',
      'source_label_id',
      'modifiedAnnotations',
      'add_label',
      'assignLabel',
      'attachLabel',
      'attach',
    ],
  },
  {
    name: '4b. handleLabelCreate — full source (the CREATE branch this time, not just edit)',
    expr: null, // handled specially: findInScripts with a large context window
    findInScriptsNeedle: 'function handleLabelCreate',
    contextChars: 6000,
  },
  {
    name: '5. createHistoryEntry(\'...\') call-site verb vocabulary',
    expr: null,
    findInScriptsNeedle: "createHistoryEntry('",
    contextChars: 120,
    collectVerbsOnly: true,
  },
  {
    name: '6. reachability sweep of plausible annotation-write globals',
    expr: `(() => {
      const names = ['modifiedAnnotations', 'hasPendingChanges', 'state', 'pendingAnnotations',
        'selectedAnnotationId', 'selectedAnnotation', 'currentAnnotation', 'activeAnnotation'];
      const out = {};
      for (const name of names) {
        try { out[name] = { reachable: true, type: eval('typeof ' + name) }; }
        catch (e) { out[name] = { reachable: false, error: e.message }; }
      }
      return out;
    })()`,
  },
  {
    name: '7. host UI surface — candidate DOM controls for attaching a label to an annotation',
    expr: `(() => {
      const ids = ['label-select', 'annotation-label-select', 'add-label-btn', 'assign-label-btn',
        'label-picker', 'annotation-labels-list', 'label-context-menu'];
      const found = ids.filter((id) => !!document.getElementById(id));
      // Broader sweep: any element whose id contains "label" AND ("assign"|"attach"|"add"|"pick")
      const broad = Array.from(document.querySelectorAll('[id]'))
        .map((el) => el.id)
        .filter((id) => /label/i.test(id) && /assign|attach|add|pick|apply/i.test(id));
      return { exactIdsFound: found, broadIdMatches: broad };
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
      if (probe.expr) {
        const result = await page.evaluate(probe.expr);
        console.log(JSON.stringify(result, null, 2));
        continue;
      }
      if (probe.needles) {
        await page.enableDebugger();
        for (const needle of probe.needles) {
          const hits = await page.findInScripts(needle, 300);
          console.log(`  needle "${needle}": ${hits.length} script(s) matched`);
          for (const h of hits) {
            console.log(`    --- ${h.url} (${h.matchCount} match) ---`);
            for (const m of h.matches.slice(0, 3)) console.log('    ' + m.replace(/\n/g, '\n    '));
          }
        }
        continue;
      }
      if (probe.findInScriptsNeedle) {
        await page.enableDebugger();
        const hits = await page.findInScripts(probe.findInScriptsNeedle, probe.contextChars || 400);
        console.log(`Found in ${hits.length} script(s)`);
        if (probe.collectVerbsOnly) {
          const verbs = new Set();
          for (const h of hits) {
            for (const m of h.matches) {
              const mm = m.match(/createHistoryEntry\('([^']+)'/);
              if (mm) verbs.add(mm[1]);
            }
          }
          console.log('Distinct verbs seen at createHistoryEntry(\'...\') call sites:', Array.from(verbs));
        } else {
          for (const h of hits) {
            console.log(`\n--- ${h.url} (${h.matchCount} match) ---`);
            console.log(h.matches[0]);
          }
        }
        continue;
      }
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
