// Round 8 — decisive check: are hasPendingChanges/modifiedLabels/renderAnnotations/
// scheduleSidebarUpdate/showEditActions reachable as bare globals, or truly closure-private?
// If private, the safe commit strategy is to DRIVE the app's own #label-form submit per label
// (exactly the "stage through the app's own flow" boundary every sibling repo already holds),
// not to hand-roll the mutation.
'use strict';

const { connect } = require('./cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const NAMES = ['hasPendingChanges', 'modifiedLabels', 'renderAnnotations', 'scheduleSidebarUpdate', 'showEditActions', 'state', 'pendingLabels', 'tempLabelCounter'];

async function main() {
  const urlIncludes = arg('--url-includes', 'annotate');
  const page = await connect({ urlIncludes });
  console.log(`Connected to: ${page.targetInfo.url}\n`);

  const reachability = await page.evaluate(`(() => {
    const out = {};
    for (const name of ${JSON.stringify(NAMES)}) {
      try {
        out[name] = { reachable: true, type: eval('typeof ' + name) };
      } catch (e) {
        out[name] = { reachable: false, error: e.message };
      }
    }
    return out;
  })()`);
  console.log('=== bare-identifier reachability ===');
  console.log(JSON.stringify(reachability, null, 2));

  await page.enableDebugger();
  const hits = await page.findInScripts('function hasPendingAnnotationChanges', 800);
  console.log('\n=== hasPendingAnnotationChanges source (does it read the same flag?) ===');
  for (const h of hits) console.log(h.matches[0]);

  const identityCheck = await page.evaluate(`(() => {
    // If window.annotationState is literally the module's "state" object, this exposed
    // function (confirmed on window) should read it correctly — indirect identity evidence.
    return { pendingNow: hasPendingAnnotationChanges(), labelsLen: annotationState.labels.length };
  })()`);
  console.log('\n=== indirect identity check ===');
  console.log(JSON.stringify(identityCheck, null, 2));

  page.close();
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
