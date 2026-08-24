// Live write+undo test — the one deliberate, user-approved mutation of a real job's real label
// data in this whole investigation. Picks one entry from a real duplicate-code group, drives
// the real RW._lblCommitOne commit path to append a clearly-marked temporary description, then
// drives it again to restore the exact original value, verifying byte-for-byte equality before
// declaring success. Never proceeds past a failed check. Never clicks Save.
'use strict';

const { connect } = require('../tools/cdp');

function arg(flag, fallback) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const MARKER = ' [[TEMP-VERIFY-boon-label-mgmt — should never persist]]';

async function main() {
  const urlIncludes = arg('--url-includes', 'annotate');
  const page = await connect({ urlIncludes });
  console.log(`Connected to: ${page.targetInfo.url}\n`);

  // Confirm the module is installed (from the prior read-only check) and pick a target.
  const target = await page.evaluate(`(() => {
    if (!window.__RW || !window.__RW.vlabels) return { error: 'module not installed — run tools/live_check_readonly.js first' };
    const groups = window.__RW._lblGroups();
    const group = groups.find(g => g.code === 'D3-S5.01') || groups[0];
    if (!group) return { error: 'no groups found' };
    const entry = group.entries[0];
    return { groupCode: group.code, groupCount: group.count, labelId: entry.id, originalCode: entry.code, originalDescription: entry.description };
  })()`);
  console.log('=== target ===');
  console.log(JSON.stringify(target, null, 2));
  if (target.error) { console.error('ABORT:', target.error); page.close(); process.exit(1); }

  const testDescription = target.originalDescription + MARKER;

  console.log('\n=== step 1: commit the marked test value ===');
  const commit1 = await page.evaluate(`window.__RW._lblCommitOne(${JSON.stringify(target.labelId)}, ${JSON.stringify(target.originalCode)}, ${JSON.stringify(testDescription)})`);
  console.log('commit result:', commit1);

  const afterCommit = await page.evaluate(`(() => {
    const l = annotationState.labels.find(l => l.id === ${JSON.stringify(target.labelId)});
    return { description: l ? l.description : null, pending: (typeof hasPendingAnnotationChanges === 'function') ? hasPendingAnnotationChanges() : null };
  })()`);
  console.log('after commit:', JSON.stringify(afterCommit, null, 2));

  if (commit1 !== 'ok' || afterCommit.description !== testDescription) {
    console.error('\nABORT: the test commit did not take effect as expected — NOT attempting restore blindly.');
    console.error('Manual check needed on the live page before leaving it.');
    page.close();
    process.exit(1);
  }
  if (!afterCommit.pending) {
    console.warn('\nWARNING: hasPendingAnnotationChanges() did not read true after a real commit — worth investigating, but proceeding to restore since the description change itself is confirmed.');
  }

  console.log('\n=== step 2: restore the exact original value ===');
  const commit2 = await page.evaluate(`window.__RW._lblCommitOne(${JSON.stringify(target.labelId)}, ${JSON.stringify(target.originalCode)}, ${JSON.stringify(target.originalDescription)})`);
  console.log('restore result:', commit2);

  const afterRestore = await page.evaluate(`(() => {
    const l = annotationState.labels.find(l => l.id === ${JSON.stringify(target.labelId)});
    return { code: l ? l.code : null, description: l ? l.description : null };
  })()`);
  console.log('after restore:', JSON.stringify(afterRestore, null, 2));

  const restored = commit2 === 'ok' && afterRestore.code === target.originalCode && afterRestore.description === target.originalDescription;
  console.log('\n=== RESULT ===');
  console.log(restored ? 'PASS: live write + undo round-trip confirmed, byte-for-byte restored. Save was never clicked.' : 'FAIL: restore did not match original exactly — manual check needed on the live page.');

  page.close();
  process.exit(restored ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
