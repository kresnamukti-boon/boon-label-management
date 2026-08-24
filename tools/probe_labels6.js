// Round 6 — pull handleLabelCreate's FULL source (unsliced) via the form's submit listener
// closure, since it is not a global. This is the decisive commit-path source.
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

  // The listener is `(e) => handleLabelCreate(e)` — an arrow wrapper. Its toString() only
  // gives the wrapper, not handleLabelCreate itself. To get the real function we need the
  // wrapper's closure — not directly inspectable via toString(). Instead: temporarily stash a
  // reference by invoking the wrapper's captured identifier through a Function constructor
  // trick is not possible without eval scope access. So: read the listener wrapper source AND
  // separately try common global aliases, then fall back to searching all window functions
  // whose source mentions 'label-code' or 'label-description' (the two form fields), which
  // handleLabelCreate must reference.
  const result = await page.evaluate(`(() => {
    const btn = document.getElementById('label-submit-btn');
    const form = btn && btn.closest('form');
    const listeners = getEventListeners(form);
    const wrapperSrc = (listeners.submit || []).map(l => l.listener.toString());

    // Scan every enumerable window function for one whose source references both
    // 'label-code' and 'label-description' and either 'labels.push' or 'editingLabelId' —
    // the strongest signal for the real handler even if it isn't named handleLabelCreate.
    const candidates = [];
    for (const k in window) {
      let v;
      try { v = window[k]; } catch (e) { continue; }
      if (typeof v !== 'function') continue;
      let src;
      try { src = v.toString(); } catch (e) { continue; }
      if (src.includes('label-code') && src.includes('editingLabelId')) {
        candidates.push({ name: k, source: src });
      }
    }
    return { wrapperSrc, candidateCount: candidates.length, candidates };
  })()`, { includeCommandLineAPI: true });

  console.log(JSON.stringify(result, null, 2));
  page.close();
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
