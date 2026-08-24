#!/usr/bin/env bash
# Rebuild labels_loader.js from rw_core.js + rw_labelmgr.js after editing either source module.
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

FIRST=1
# rw_core.js must load first — it creates window.__RW and the shared panel that
# rw_labelmgr.js mounts into.
for f in rw_core.js rw_labelmgr.js; do
  if [ $FIRST -eq 0 ]; then printf ';\n' >> "$OUT"; fi
  FIRST=0
  echo "// ===== $f =====" >> "$OUT"
  cat "$f" >> "$OUT"
  printf '\n' >> "$OUT"
done

cat >> "$OUT" <<'FOOTER'
  console.log('[RW] label manager ready: ' + __RW._lblGroups().length + ' groups found.');
})()
FOOTER

node --check "$OUT" && echo "rebuilt $OUT ($(wc -c < "$OUT") bytes) — syntax OK"
