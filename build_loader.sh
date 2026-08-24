#!/usr/bin/env bash
# Rebuild labels_loader.js from rw_labelmgr.js after editing it.
set -euo pipefail
cd "$(dirname "$0")"

OUT=labels_loader.js

cat > "$OUT" <<'HEADER'
/* Boon Label Management — console loader.
 * Usage: F12 -> Console -> paste this entire block -> Enter.
 * Groups annotationState.labels by shared code and lets a whole group be batch-edited.
 * Paste again after each page navigation. Nothing persists server-side until you Save. */
(async function(){
  function ready(){
    return typeof annotationState !== 'undefined' && Array.isArray(annotationState.labels);
  }
  // wait for app (up to 30s) — safe to paste immediately on page load
  for (let i=0; i<60 && !ready(); i++) await new Promise(r=>setTimeout(r,500));
  if (!ready()){ console.warn('[RW] app not ready after 30s — try pasting again once the page renders'); return; }
  await new Promise(r=>setTimeout(r,600)); // let the page settle
HEADER

# Just rw_labelmgr.js now — it's fully self-contained (own window.__RW bootstrap, own
# #rw-lbl-panel) and no longer needs a separate core/bootstrap file loaded first. See
# CLAUDE.md's "own floating window" round for why rw_core.js was retired.
echo "// ===== rw_labelmgr.js =====" >> "$OUT"
cat rw_labelmgr.js >> "$OUT"
printf '\n' >> "$OUT"

cat >> "$OUT" <<'FOOTER'
  console.log('[RW] label manager ready: ' + __RW._lblGroups().length + ' groups found.');
})()
FOOTER

node --check "$OUT" && echo "rebuilt $OUT ($(wc -c < "$OUT") bytes) — syntax OK"
