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
// ===== rw_labelmgr.js =====
/* Boon Label Management — batch-edit label descriptions grouped by shared code.
 * Usage: F12 -> Console -> paste this entire block -> Enter. Fully standalone — no other
 * RW-family loader (boon-command-line's console_loader.js, boon-ocr's ocr_loader.js) needs to
 * be pasted first, and none of them needs to run after this one either. This tool mounts its
 * OWN floating window (#rw-lbl-panel), never the shared #rw-panel some other RW tool may also
 * build — see "own floating window" below for why.
 * Groups annotationState.labels by code and lets a whole group be batch-edited: a whole-field
 * overwrite, a find & replace across the group, or a substring selected in one label's
 * description applied to every other label in the group containing it. Nothing persists
 * server-side until you click the app's own Save. Paste again after each page navigation.
 * Full design history + the live investigation this is built against: CLAUDE.md. */
(function(){
  // Install flag lives on its own global, not on a property of __RW: a base workbench loader
  // (boon-tagger-mask's rw_install.js) replaces window.__RW wholesale, which would wipe a
  // vlabels marker and let a re-paste register a second set of panel/state. Mirrors boon-ocr's
  // own rw_ocr.js, which uses the identical pattern for the identical reason.
  if (window.__RWlabelsInstalled) return 'label manager already installed';
  window.__RWlabelsInstalled = true;
  // Soft-shared namespace, not a hard dependency: this add-on used to require rw_core.js to
  // have already built a shared #rw-panel/#rw-list (`if (!RW || !RW.vcore) return 'need
  // rw_core.js first'`), which is exactly why it used to visually attach itself underneath
  // boon-command-line's own panel whenever that loader ran first — both tools were mounting
  // into the one shared #rw-list. Every property this file writes onto window.__RW below is
  // uniquely prefixed (`_lbl…`/`vlabels`), so sharing the object name costs nothing and keeps
  // one namespace a console user can inspect across every installed RW tool — but nothing here
  // ever reads a property another tool wrote, and nothing here mounts into another tool's DOM.
  const RW = window.__RW = window.__RW || {};
  RW.vlabels = true;

  /* ---------- config ---------- */
  // Delay between each label's own form-submit commit, so the host app's own modal
  // open/close/re-render has a moment to settle before the next one starts.
  RW._lblSubmitDelayMs = RW._lblSubmitDelayMs != null ? RW._lblSubmitDelayMs : 60;
  // Groups at or below this size are hidden by default in the group list — this tool exists
  // for repeated labels, not one-off ones.
  RW._lblMinGroupSize = RW._lblMinGroupSize != null ? RW._lblMinGroupSize : 2;

  /* ---------- state ---------- */
  RW._lblActiveGroupCode = null;
  RW._lblSelectedIds = new Set();
  RW._lblLastProposals = null;   // the most recently computed preview, keyed by labelId (or by
                                  // annotationId — see RW._lblLastProposalKind)
  RW._lblLastProposalKind = null;    // 'label' (edit text) | 'attach' (apply to annotations)
  RW._lblLastAttachTarget = null;    // {id, code} of the label an 'attach' preview would apply
  RW._lblUndoStack = [];         // [{kind, items}] — kind 'label': [{labelId, beforeCode,
                                  // beforeDescription}]; kind 'attach': [{annotationId, labelId}]
  RW._lblCommitAbort = false;
  RW._lblCommitting = false;

  /* ---------- pure helpers (no DOM) ---------- */

  // Groups the live label catalog by code, excluding soft-deleted entries (label._deleted) —
  // mirroring the host app's own editLabelCode guard. Returns [{code, count, entries,
  // distinctDescriptionCount}], sorted by count descending. `entries` holds the real catalog
  // objects (read here, never mutated directly — see CLAUDE.md "Design invariants").
  // `distinctDescriptionCount` — the number of distinct (trimmed) description strings among the
  // group's entries — exists because the group list only ever showed `code (count)`: a group of
  // several same-code labels carrying genuinely different descriptions (a real, expected catalog
  // shape — see CLAUDE.md's live investigation) looked identical, at the list level, to a group
  // where every entry says the same thing. This is what lets the list row flag that difference
  // without requiring a click into the group first.
  RW._lblGroups = function(){
    const cat = (typeof annotationState !== 'undefined' && Array.isArray(annotationState.labels))
      ? annotationState.labels : [];
    const byCode = new Map();
    for (const l of cat){
      if (!l || l._deleted) continue;
      const code = l.code != null ? String(l.code) : '';
      if (!byCode.has(code)) byCode.set(code, []);
      byCode.get(code).push(l);
    }
    const groups = [];
    for (const [code, entries] of byCode){
      const distinctDescriptionCount = new Set(entries.map((l) => (l.description || '').trim())).size;
      groups.push({ code, count: entries.length, entries, distinctDescriptionCount });
    }
    groups.sort((a, b) => b.count - a.count);
    return groups;
  };

  // Scans annotationState.annotations for every annotation carrying a label ref whose `code`
  // matches. Mirrors RW._lblGroups' own defensive conventions: tolerates a missing/non-array
  // `annotations` (returns []), and skips a ref pointing at a soft-deleted catalog entry (a
  // deleted label's ref can still be sitting in an annotation's `labels[]` — CLAUDE.md's
  // soft-delete convention). `labelIdFilter`, when given, is the Set of catalog-entry ids the
  // group's own per-row checkboxes currently have checked — this narrows the annotation set to
  // "reachable via one of THESE checked entries" for free, reusing the existing selection UI.
  // Returns [{annotationId, annotation, viaLabelIds}] — annotation objects are the real
  // catalog-adjacent state, read here, never mutated by this function.
  RW._lblAnnotationsForCode = function(code, labelIdFilter){
    const anns = (typeof annotationState !== 'undefined' && Array.isArray(annotationState.annotations))
      ? annotationState.annotations : [];
    const cat = (typeof annotationState !== 'undefined' && Array.isArray(annotationState.labels))
      ? annotationState.labels : [];
    const deletedIds = new Set(cat.filter((l) => l && l._deleted).map((l) => String(l.id)));
    const out = [];
    for (const a of anns){
      if (!a || a._deleted || !Array.isArray(a.labels)) continue;
      const viaLabelIds = [];
      for (const ref of a.labels){
        if (!ref || ref.code !== code) continue;
        if (deletedIds.has(String(ref.id))) continue;
        if (labelIdFilter && !labelIdFilter.has(ref.id)) continue;
        viaLabelIds.push(ref.id);
      }
      if (viaLabelIds.length) out.push({ annotationId: a.id, annotation: a, viaLabelIds });
    }
    return out;
  };

  // Computes, for each annotation entry, whether `target` ({id, code}) is already among its
  // label refs. Shaped like RW._lblComputeProposals' output ({matched, changed, before, after})
  // so the preview machinery can treat a label-text edit and an annotation-attach the same way
  // up to the render/apply split. `matched` is always true here — there's no "no match" concept
  // for attach, only "already has it" (changed:false) vs "would add it" (changed:true).
  RW._lblComputeAttachPlan = function(annEntries, target){
    const out = [];
    for (const e of annEntries){
      const ids = Array.isArray(e.annotation.labels) ? e.annotation.labels.map((l) => l && l.id) : [];
      const already = ids.some((id) => String(id) === String(target.id));
      out.push({
        annotationId: e.annotationId,
        before: { hasLabel: already },
        after: { hasLabel: true },
        matched: true,
        changed: !already,
      });
    }
    return out;
  };

  // Escapes a literal string for embedding in a RegExp.
  RW._lblEscapeRegex = function(s){
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  };

  // Builds a compiled, reusable global-flag RegExp from find-mode options. Returns {re} on
  // success or {error} on an invalid pattern — never throws.
  RW._lblBuildFindMatcher = function(find, opts){
    opts = opts || {};
    if (!find) return { error: 'find text is empty' };
    let pattern = opts.regex ? find : RW._lblEscapeRegex(find);
    if (opts.wholeWord) pattern = '\\b' + pattern + '\\b';
    let flags = 'g';
    if (!opts.caseSensitive) flags += 'i';
    try { return { re: new RegExp(pattern, flags) }; }
    catch (e){ return { error: 'invalid pattern: ' + e.message }; }
  };

  // Applies a compiled matcher's find/replace to one string. A global-flag RegExp's lastIndex
  // resets to 0 on every String.replace call, so the same matcher is safe to reuse across many
  // calls in a loop — no per-entry recompilation needed.
  RW._lblApplyReplace = function(text, matcher, replace){
    text = text == null ? '' : String(text);
    let matched = false;
    const result = text.replace(matcher.re, () => { matched = true; return replace; });
    return { matched, result };
  };

  // Computes a proposed edit for every entry, without mutating anything.
  //   mode 'set':     params = { setCode, setDescription, newCode, newDescription }
  //   mode 'replace': params = { matcher, replace }
  // Returns [{ labelId, code, before:{code,description}, after:{code,description}, matched, changed }]
  RW._lblComputeProposals = function(entries, mode, params){
    const out = [];
    for (const l of entries){
      const beforeCode = l.code || '';
      const beforeDesc = l.description || '';
      let afterCode = beforeCode;
      let afterDesc = beforeDesc;
      let matched = false;
      if (mode === 'set'){
        if (params.setCode) afterCode = params.newCode;
        if (params.setDescription) afterDesc = params.newDescription;
        matched = true;
      } else if (mode === 'replace'){
        const r = RW._lblApplyReplace(beforeDesc, params.matcher, params.replace);
        afterDesc = r.result;
        matched = r.matched;
      }
      const changed = afterCode !== beforeCode || afterDesc !== beforeDesc;
      out.push({
        labelId: l.id, code: l.code,
        before: { code: beforeCode, description: beforeDesc },
        after: { code: afterCode, description: afterDesc },
        matched, changed,
      });
    }
    return out;
  };

  /* ---------- commit: drive the host app's own form, never hand-mutate ---------- */
  // See CLAUDE.md round 8: hasPendingChanges / modifiedLabels / renderAnnotations /
  // scheduleSidebarUpdate / showEditActions are all closure-private inside the host bundle and
  // cannot be set directly. The only correct commit path is to trigger the real
  // #label-form submit exactly as a human editing one label would, so the host's own
  // handleLabelCreate runs and updates every one of those on our behalf.
  function sleep(ms){ return new Promise((r) => setTimeout(r, ms)); }

  // Drives one label's edit through the host app's real modal + submit. Returns a status
  // string ('ok' | 'no-modal' | 'no-modal-dom' | 'no-fields' | 'not-found') — never throws.
  //
  // Every field lookup inside the host's own editLabelCode is optional-chained
  // (`if (titleEl) titleEl.textContent = ...`), so if the label modal's DOM was never created
  // this session (it's built lazily on first open, like the sibling repo's reference-prompt
  // modal), editLabelCode silently no-ops past the missing elements instead of throwing. Check
  // for the modal's DOM existing at all BEFORE calling it, so that case is reported distinctly
  // from a genuinely deleted/missing label — see CLAUDE.md "Known limitation."
  RW._lblCommitOne = async function(labelId, newCode, newDescription){
    if (typeof editLabelCode !== 'function') return 'no-modal';
    const titleEl = document.getElementById('label-modal-title');
    if (!titleEl) return 'no-modal-dom';
    editLabelCode(labelId);
    const codeInp = document.getElementById('label-code');
    const descInp = document.getElementById('label-description');
    const submitBtn = document.getElementById('label-submit-btn');
    if (!codeInp || !descInp || !submitBtn) return 'no-fields';
    // A genuinely not-found/deleted label leaves edit mode never engaged — the title stays
    // whatever it was (typically 'Create New Label').
    if (titleEl.textContent !== 'Edit Label') return 'not-found';
    codeInp.value = newCode;
    codeInp.dispatchEvent(new Event('input', { bubbles: true }));
    codeInp.dispatchEvent(new Event('change', { bubbles: true }));
    descInp.value = newDescription;
    descInp.dispatchEvent(new Event('input', { bubbles: true }));
    descInp.dispatchEvent(new Event('change', { bubbles: true }));
    submitBtn.click();
    await sleep(RW._lblSubmitDelayMs);
    return 'ok';
  };

  // Batch-commits a list of {labelId, code, description} (the intended FINAL values, not a
  // diff — see RW._lblComputeProposals). Snapshots prior values for undo before touching
  // anything. Sequential, not parallel — each commit opens/closes the one shared host modal.
  RW.lblCommitBatch = async function(items){
    if (RW._lblCommitting){ RW._lblCommitStatus('a batch is already running'); return; }
    if (!items.length){ RW._lblCommitStatus('nothing to apply'); return; }
    RW._lblCommitting = true;
    RW._lblCommitAbort = false;
    const cat = annotationState.labels;
    const undoItems = [];
    let done = 0, failed = 0;
    const failureReasons = new Set();
    for (const item of items){
      if (RW._lblCommitAbort) break;
      const before = cat.find((l) => l.id === item.labelId);
      const beforeCode = before ? before.code : null;
      const beforeDescription = before ? before.description : null;
      RW._lblCommitStatus('applying ' + (done + 1) + '/' + items.length + ' — ' + item.code);
      const result = await RW._lblCommitOne(item.labelId, item.code, item.description);
      if (result === 'ok'){
        undoItems.push({ labelId: item.labelId, beforeCode, beforeDescription });
        done++;
      } else {
        failed++;
        failureReasons.add(result);
      }
    }
    if (undoItems.length) RW._lblUndoStack.push({ items: undoItems });
    let summary = 'applied ' + done + '/' + items.length;
    if (failed) summary += ', ' + failed + ' failed (' + Array.from(failureReasons).join(', ') + ')';
    if (failureReasons.has('no-modal-dom')) summary += ' — open any label once via the app\'s own "New Label" or an existing pin first, then retry';
    summary += done ? '. Click the app\'s own Save to persist.' : '.';
    RW._lblCommitStatus(summary);
    RW._lblCommitting = false;
    return { done, failed };
  };

  // Reverts the most recent batch by re-committing each item's prior values — a real new
  // 'edit_label' history entry per label, not a special undo verb. In-memory session undo,
  // distinct from the app's own Ctrl+Z.
  RW.undoLastLabelBatch = async function(){
    const batch = RW._lblUndoStack.pop();
    if (!batch){ RW._lblCommitStatus('nothing to undo'); return; }
    if (batch.kind === 'attach'){
      RW._lblCommitting = true;
      RW._lblCommitAbort = false;
      const batchId = 'undo_assign_label_' + batch.items.length + '_' + (batch.items[0] ? batch.items[0].labelId : '');
      let done = 0;
      for (const item of batch.items){
        if (RW._lblCommitAbort) break;
        RW._lblCommitStatus('undoing ' + (done + 1) + '/' + batch.items.length);
        const result = RW._lblDetachOne(item.annotationId, item.labelId, batchId);
        if (result === 'ok' || result === 'not-present') done++;
        await sleep(RW._lblSubmitDelayMs);
      }
      if (typeof window.session === 'object' && window.session && typeof window.session.renderAnnotations === 'function'){
        window.session.renderAnnotations();
      }
      RW._lblCommitStatus('undone ' + done + '/' + batch.items.length + '. Click the app\'s own Save to persist.');
      RW._lblCommitting = false;
      return;
    }
    RW._lblCommitting = true;
    RW._lblCommitAbort = false;
    let done = 0;
    for (const item of batch.items){
      if (RW._lblCommitAbort) break;
      RW._lblCommitStatus('undoing ' + (done + 1) + '/' + batch.items.length);
      const result = await RW._lblCommitOne(item.labelId, item.beforeCode, item.beforeDescription);
      if (result === 'ok') done++;
    }
    RW._lblCommitStatus('undone ' + done + '/' + batch.items.length + '. Click the app\'s own Save to persist.');
    RW._lblCommitting = false;
  };

  /* ---------- attach commit: the annotation<->label edge, via the confirmed window.session
   * bridge — see CLAUDE.md's "annotation-label attach" investigation round.
   *
   * selection_popup.js's own applyLabelToAll(items, newLabelId) IS the host's real code for
   * exactly this — but it's closure-private inside that file's IIFE (never attached to window,
   * confirmed unreachable). Every primitive it depends on, though, IS a confirmed-reachable
   * property of the real window.session bridge object: syncAnnLabelData, syncAnnotationData,
   * modifiedAnnotations (a real Set), editHistory (a real EditHistory instance), and
   * renderAnnotations. window.session.state was confirmed identical (===) to annotationState,
   * and window.session.state.annotations/.labels are the exact same arrays — so this is not a
   * parallel copy. RW._lblAttachOne below inlines applyLabelToAll's own single-item logic
   * (verbatim, read via Debugger.getScriptSource) using only these confirmed globals — it is
   * not a guess at what the host does, it's the same code, just not wrapped in the host's
   * closure-private function. ---------- */

  // One (annotation, label) edge. Returns a status string — 'ok' | 'already' | 'ann-not-found'
  // | 'no-bridge' (window.session or one of the properties it exposes isn't there — a future
  // host deploy could change this; never throws). `batchId` groups every entry in one attach
  // batch under the app's own Ctrl+Z as a single undo step, matching selection_popup.js's own
  // convention.
  RW._lblAttachOne = function(annotationId, labelId, code, batchId){
    if (typeof window.session !== 'object' || !window.session
        || typeof window.session.syncAnnLabelData !== 'function'
        || typeof window.session.syncAnnotationData !== 'function'
        || !window.session.editHistory || typeof window.session.editHistory.push !== 'function'
        || !(window.session.modifiedAnnotations instanceof Set)){
      return 'no-bridge';
    }
    const anns = (typeof annotationState !== 'undefined' && Array.isArray(annotationState.annotations))
      ? annotationState.annotations : [];
    const ann = anns.find((a) => a && String(a.id) === String(annotationId));
    if (!ann || ann._deleted) return 'ann-not-found';
    if (!Array.isArray(ann.labels)) ann.labels = [];
    if (ann.labels.some((l) => l && String(l.id) === String(labelId))) return 'already';
    const before = JSON.parse(JSON.stringify(ann));
    ann.labels.push({ id: labelId, code: code });
    window.session.syncAnnLabelData(ann);
    window.session.syncAnnotationData(ann);
    window.session.editHistory.push({
      type: 'assign_label',
      description: 'Assign label "' + code + '" (bulk)',
      icon: 'link',
      targetId: ann.id,
      before, after: JSON.parse(JSON.stringify(ann)),
      batchId: batchId || null,
    });
    if (!String(ann.id).startsWith('temp_')) window.session.modifiedAnnotations.add(ann.id);
    return 'ok';
  };

  // The exact inverse of RW._lblAttachOne — removes one (annotation, label) edge. This is what
  // makes attach-batch undo fully symmetric and safe (unlike the label-text edit path, which has
  // no real "detach" analogue and must resubmit prior values through the host's modal instead).
  RW._lblDetachOne = function(annotationId, labelId, batchId){
    if (typeof window.session !== 'object' || !window.session
        || typeof window.session.syncAnnLabelData !== 'function'
        || typeof window.session.syncAnnotationData !== 'function'
        || !window.session.editHistory || typeof window.session.editHistory.push !== 'function'
        || !(window.session.modifiedAnnotations instanceof Set)){
      return 'no-bridge';
    }
    const anns = (typeof annotationState !== 'undefined' && Array.isArray(annotationState.annotations))
      ? annotationState.annotations : [];
    const ann = anns.find((a) => a && String(a.id) === String(annotationId));
    if (!ann || ann._deleted) return 'ann-not-found';
    if (!Array.isArray(ann.labels) || !ann.labels.some((l) => l && String(l.id) === String(labelId))) return 'not-present';
    const before = JSON.parse(JSON.stringify(ann));
    ann.labels = ann.labels.filter((l) => !l || String(l.id) !== String(labelId));
    window.session.syncAnnLabelData(ann);
    window.session.syncAnnotationData(ann);
    window.session.editHistory.push({
      type: 'assign_label',
      description: 'Unassign label (undo bulk attach)',
      icon: 'link',
      targetId: ann.id,
      before, after: JSON.parse(JSON.stringify(ann)),
      batchId: batchId || null,
    });
    if (!String(ann.id).startsWith('temp_')) window.session.modifiedAnnotations.add(ann.id);
    return 'ok';
  };

  // Batch-attaches [{annotationId, labelId, code}] — same reentrancy guard, cooperative abort,
  // progress reporting, and Set-deduped failure accounting as RW.lblCommitBatch. Unlike that
  // path, this never opens/flashes a host modal (the bridge mutates + syncs directly), so the
  // inter-item RW._lblSubmitDelayMs wait isn't load-bearing here — kept anyway for a consistent
  // progress-reporting cadence and in case a future host change makes renderAnnotations costly.
  RW.lblAttachBatch = async function(items){
    if (RW._lblCommitting){ RW._lblCommitStatus('a batch is already running'); return; }
    if (!items.length){ RW._lblCommitStatus('nothing to apply'); return; }
    RW._lblCommitting = true;
    RW._lblCommitAbort = false;
    const batchId = 'assign_label_' + (items[0] ? items[0].labelId : '') + '_' + items.length;
    const undoItems = [];
    let done = 0, failed = 0;
    const failureReasons = new Set();
    for (const item of items){
      if (RW._lblCommitAbort) break;
      RW._lblCommitStatus('applying ' + (done + 1) + '/' + items.length + ' — ' + item.code);
      const result = RW._lblAttachOne(item.annotationId, item.labelId, item.code, batchId);
      if (result === 'ok'){
        undoItems.push({ annotationId: item.annotationId, labelId: item.labelId });
        done++;
      } else if (result === 'already'){
        done++; // already in the desired end state — not a failure, mirrors the preview's own
                 // "unchanged" rows never being offered a checkbox in the first place
      } else {
        failed++;
        failureReasons.add(result);
      }
      await sleep(RW._lblSubmitDelayMs);
    }
    if (undoItems.length) RW._lblUndoStack.push({ kind: 'attach', items: undoItems });
    if (typeof window.session === 'object' && window.session && typeof window.session.renderAnnotations === 'function'){
      window.session.renderAnnotations();
    }
    let summary = 'applied ' + done + '/' + items.length;
    if (failed) summary += ', ' + failed + ' failed (' + Array.from(failureReasons).join(', ') + ')';
    summary += done ? '. Click the app\'s own Save to persist.' : '.';
    RW._lblCommitStatus(summary);
    RW._lblCommitting = false;
    return { done, failed };
  };

  /* ---------- panel UI ---------- */
  const UI = RW.ui || { BTN: 'font-size:11px;padding:2px 6px;', NUM: 'font-size:11px;padding:1px 4px;width:44px;text-align:right;', LBL: 'font-size:10px;opacity:0.7;margin-left:4px;' };

  function mkEl(tag, attrs, cssText){
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) el[k] = attrs[k];
    if (cssText) el.style.cssText = cssText;
    return el;
  }

  function mkBtn(id, text, title, onClick){
    const b = mkEl('button', { id, type: 'button', innerText: text, title }, UI.BTN + 'margin:2px;');
    b.addEventListener('click', onClick);
    return b;
  }

  function truncate(s, n){
    s = s || '';
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function clearChildren(el){
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  // A labelled `<input>` field: a text node caption followed by the input itself.
  function mkFieldRow(labelText, inputEl){
    const row = mkEl('div', {}, 'font-size:11px;margin:2px 0;');
    row.appendChild(document.createTextNode(labelText + ' '));
    row.appendChild(inputEl);
    return row;
  }

  // A <label> wrapping one checkbox plus a trailing text node — the recurring shape for
  // every checkbox row in this panel (select-all/none rows, per-entry rows, toggles).
  function mkCheckboxRow(id, text, checked, onChange){
    const row = mkEl('label', {}, 'display:block;font-size:11px;');
    const cb = mkEl('input', { type: 'checkbox', id, checked: !!checked });
    if (onChange) cb.addEventListener('change', onChange);
    row.appendChild(cb);
    row.appendChild(document.createTextNode(' ' + text));
    return row;
  }

  // Own floating window, never the shared #rw-panel. This add-on used to reuse a shared
  // #rw-panel/#rw-list that boon-command-line's own rw_core.js also builds/owns — reusing it
  // is exactly why, whenever boon-command-line's loader ran first, this add-on's whole UI
  // visually attached itself as a row underneath boon-command-line's own command bar, inside
  // the one shared box. #rw-lbl-panel is a completely separate DOM subtree with its own unique
  // ids throughout (every id in this file is `rw-lbl-…`), so it cannot collide with — or be
  // nested under — boon-command-line's `#rw-panel`/`#rw-cmd-row`/`#rw-collapse` or boon-ocr's
  // per-field controls, in any load order, whether those tools are present at all, and whether
  // they're pasted before or after this one.
  function ensurePanel(){
    let panel = document.getElementById('rw-lbl-panel');
    if (panel) return panel;
    // top/right set as individual style properties, not folded into the cssText string below —
    // matches this file's own established convention (see the old ensurePanelPositioned this
    // replaced) so the position is readable back via panel.style.top/.right the same way both
    // a real browser and this repo's synthetic DOM stub behave (the stub's style object doesn't
    // parse a cssText string into individual properties the way a real CSSStyleDeclaration does).
    panel = mkEl('div', { id: 'rw-lbl-panel' },
      'position:fixed;z-index:2147483646;background:#222;border:1px solid #666;'
      + 'border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,0.5);padding:8px;font-size:12px;color:#eee;'
      + 'max-width:340px;max-height:80vh;overflow-y:auto;');
    panel.style.top = '12px';
    panel.style.right = '12px';
    document.body.appendChild(panel);
    return panel;
  }

  // Injects one <style> covering every field this panel builds. The host page's own Tailwind
  // preflight sets `color: inherit` on form controls, so an <input>/<textarea>/<select> here
  // inherits #rw-lbl-panel's light `color:#eee` for its TEXT while keeping the browser's
  // default WHITE field background — white text would be the usual problem on a dark host, but
  // here it's the opposite: light text on a still-white field is what went invisible.
  // A stylesheet (not per-element cssText) reaches ::placeholder and <option>, which inline
  // styles can't, and covers every field site this panel has (RW._lblBuildModeUI, RW._lblOpenGroup)
  // plus anything added later, in one place.
  function ensurePanelStyle(){
    if (document.getElementById('rw-lbl-style')) return;
    const style = mkEl('style', { id: 'rw-lbl-style' });
    style.textContent = [
      '#rw-lbl-panel input:not([type="checkbox"]):not([type="radio"]), #rw-lbl-panel textarea, #rw-lbl-panel select {',
      '  background:#000; color:#eee; border:1px solid #666; border-radius:3px; padding:1px 3px;',
      '}',
      '#rw-lbl-panel select option { background:#000; color:#eee; }',
      '#rw-lbl-panel input::placeholder, #rw-lbl-panel textarea::placeholder { color:#888; }',
      // Checkboxes are excluded from the black-background rule above on purpose: Chrome paints
      // the box itself from background-color, so a black box would read as permanently checked.
      // accent-color is the correct knob for a legible box+checkmark on a dark panel.
      '#rw-lbl-panel input[type="checkbox"] { accent-color:#4a9eff; }',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  // Writes into this panel's own status line (#rw-lbl-status) plus a console.log — deliberately
  // its own function under its own name, never a shared `RW._commitStatus`. boon-command-line's
  // own rw_core.js ALSO defines a plain `RW._commitStatus` (writing into ITS panel's
  // #rw-commit-status); if this file wrote the same property name, whichever tool's loader ran
  // LAST would silently clobber the other's status hookup, and status text could end up in the
  // wrong tool's window regardless. Uniquely-named, it can't collide by construction.
  RW._lblCommitStatus = function(msg){
    const el = document.getElementById('rw-lbl-status');
    if (el) el.innerText = msg;
    console.log('[RW]', msg);
  };

  /* ---------- draggable, collapsible panel ---------- */
  // Ports boon-command-line's own draggable-panel design (its rw_cmdline.js, round 13) onto
  // this add-on's own #rw-lbl-panel instead of the shared one — this repo deliberately doesn't
  // vendor that module, so without this the panel stays wherever ensurePanel() put it for the
  // whole session, with no way to move it off whatever it's covering. Same pointer-event
  // lifecycle: document-level capture-phase pointermove/up/cancel listeners added per drag and
  // really removed on teardown, several independent teardown paths so a drag can never get
  // stuck "active", and the panel's rect resolved once per drag, never mid-drag. The two
  // ownership guards the shared-panel version needed (`RW._cmdOwnsPanelPosition`,
  // `document.getElementById('rw-collapse')`) are gone — they existed only to defer to whichever
  // *other* tool owned the shared panel, and there is no other tool that can ever own this one.
  RW._lblPanelDrag = true;        // subordinate disable flag
  RW._lblPanelThreshold = 3;      // px (Manhattan) before a press counts as a real drag, not a click
  RW._lblPanelUserMoved = false;  // once true, a reset is needed to go back to the top-right default
  RW._lblPanelExpanded = true;    // collapse state — in-memory only, matches this family's own
                                   // no-persistence-across-reloads convention (a fresh paste
                                   // always starts expanded, same as it always starts top-right)

  const dragState = { active: false, dragging: false, startX: 0, startY: 0, rect: null };

  function clampBox(left, top, width, height){
    const maxLeft = Math.max(0, window.innerWidth - width);
    const maxTop = Math.max(0, window.innerHeight - height);
    return { left: Math.min(Math.max(0, left), maxLeft), top: Math.min(Math.max(0, top), maxTop) };
  }

  // Console escape hatch + the only place outside a live drag that needs to clamp a stale
  // position back on-screen (a resize after the user moved the panel). A no-op before any drag
  // has happened — the default top-right anchor is already viewport-relative and needs no clamp.
  RW._lblClampPanel = function(){
    const panel = document.getElementById('rw-lbl-panel');
    if (!panel || !RW._lblPanelUserMoved) return;
    const r = panel.getBoundingClientRect();
    const c = clampBox(r.left, r.top, r.width, r.height);
    panel.style.left = c.left + 'px';
    panel.style.top = c.top + 'px';
  };

  // The only way back to the default top-right layout, since this project persists nothing
  // across pages/reloads — a fresh paste already starts there on its own; this is for resetting
  // mid-session.
  RW._lblResetPanel = function(){
    RW._lblPanelUserMoved = false;
    const panel = document.getElementById('rw-lbl-panel');
    if (!panel) return;
    panel.style.left = ''; panel.style.bottom = '';
    panel.style.top = '12px'; panel.style.right = '12px';
  };

  // Toggles the body between shown/hidden, swaps the caret glyph/title, and keeps
  // RW._lblPanelExpanded as the one source of truth other code can read.
  RW._lblSetPanelExpanded = function(on){
    RW._lblPanelExpanded = !!on;
    const body = document.getElementById('rw-lbl-body');
    const caret = document.getElementById('rw-lbl-collapse');
    if (body) body.style.display = RW._lblPanelExpanded ? '' : 'none';
    if (caret){
      caret.innerHTML = RW._lblPanelExpanded ? '&#9660;' : '&#9654;';
      caret.title = RW._lblPanelExpanded ? 'Collapse Label Manager' : 'Expand Label Manager';
    }
  };

  function panelOnPointerMove(e){
    if (!dragState.active) return;
    if (typeof e.buttons === 'number' && (e.buttons & 1) === 0){ panelOnPointerEnd(); return; }
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    const panel = document.getElementById('rw-lbl-panel');
    if (!dragState.dragging){
      if (Math.abs(dx) + Math.abs(dy) <= RW._lblPanelThreshold) return;
      dragState.dragging = true;
      dragState.rect = panel.getBoundingClientRect(); // cached once — never re-read mid-drag
      // First real movement converts the right-anchored panel to a left-anchored one, from its
      // own live rect, so it never double-anchors and stretches between both edges.
      panel.style.left = dragState.rect.left + 'px';
      panel.style.right = 'auto';
    }
    const r = dragState.rect;
    const c = clampBox(r.left + dx, r.top + dy, r.width, r.height);
    panel.style.left = c.left + 'px';
    panel.style.top = c.top + 'px';
  }

  function panelOnPointerEnd(){
    if (!dragState.active) return;
    dragState.active = false;
    panelRemoveListeners();
    if (dragState.dragging) RW._lblPanelUserMoved = true;
    dragState.dragging = false;
  }
  function panelOnLostCapture(){ panelOnPointerEnd(); }
  function panelOnWindowBlur(){ panelOnPointerEnd(); }

  function panelAddListeners(){
    document.addEventListener('pointermove', panelOnPointerMove, true);
    document.addEventListener('pointerup', panelOnPointerEnd, true);
    document.addEventListener('pointercancel', panelOnPointerEnd, true);
    const header = document.getElementById('rw-lbl-header');
    if (header && header.addEventListener) header.addEventListener('lostpointercapture', panelOnLostCapture);
  }
  function panelRemoveListeners(){
    document.removeEventListener('pointermove', panelOnPointerMove, true);
    document.removeEventListener('pointerup', panelOnPointerEnd, true);
    document.removeEventListener('pointercancel', panelOnPointerEnd, true);
    const header = document.getElementById('rw-lbl-header');
    if (header && header.removeEventListener) header.removeEventListener('lostpointercapture', panelOnLostCapture);
  }

  function panelOnPointerDown(e){
    if (!RW._lblPanelDrag) return;
    if (e.button !== 0) return; // left button only
    const panel = document.getElementById('rw-lbl-panel');
    if (!panel) return;
    const header = document.getElementById('rw-lbl-header');
    if (!header) return;
    let n = e.target, hops = 0, onHeader = false;
    while (n && n.nodeType === 1 && hops++ < 32){
      if (n === header) { onHeader = true; break; }
      if (n === panel) break;
      n = n.parentElement;
    }
    if (!onHeader) return;

    dragState.active = true;
    dragState.dragging = false;
    dragState.startX = e.clientX;
    dragState.startY = e.clientY;
    if (e.target && e.target.setPointerCapture){
      try { e.target.setPointerCapture(e.pointerId); } catch (_err) { /* not connected — ignore */ }
    }
    panelAddListeners();
  }

  // #rw-lbl-panel's first child — a grab strip carrying the collapse caret and a title. The
  // caret has its own click handler (toggle collapse); the header itself only arms a
  // potential drag on pointerdown, so a plain click on the caret and a real drag on the rest
  // of the strip coexist without any extra event suppression (mirrors how boon-command-line's
  // own header handles a click-to-collapse caret sitting inside its own drag handle).
  // position:sticky matters because #rw-lbl-panel has its own overflow-y:auto — without it,
  // this strip would scroll out of reach on a page with many groups.
  function ensurePanelHeader(panel){
    if (document.getElementById('rw-lbl-header')) return;
    const header = mkEl('div', { id: 'rw-lbl-header' },
      'cursor:move;user-select:none;font-weight:bold;font-size:12px;padding:2px 4px;margin:-8px -8px 6px;'
      + 'border-bottom:1px solid #444;position:sticky;top:0;background:#222;display:flex;align-items:center;gap:6px;');
    const caret = mkEl('span', { id: 'rw-lbl-collapse', innerHTML: '&#9660;', title: 'Collapse Label Manager' },
      'font-size:11px;cursor:pointer;flex:none;');
    // No stopPropagation needed: unlike boon-command-line's own header, #rw-lbl-header has no
    // click handler of its own for this to shadow — only pointerdown (to arm a potential drag)
    // and this caret's own click (to toggle collapse) are ever listened for.
    caret.addEventListener('click', () => RW._lblSetPanelExpanded(!RW._lblPanelExpanded));
    header.appendChild(caret);
    header.appendChild(document.createTextNode('Label Manager'));
    panel.insertBefore(header, panel.firstChild);
    panel.addEventListener('pointerdown', panelOnPointerDown, true);
    if (window.addEventListener) window.addEventListener('blur', panelOnWindowBlur);
    if (window.addEventListener) window.addEventListener('resize', RW._lblClampPanel);
  }

  // Builds the whole panel once, idempotently: own window, own header/collapse, own status
  // line, then the existing toolbar/group-list/detail into #rw-lbl-body.
  RW._lblBuildPanel = function(){
    const panel = ensurePanel();
    ensurePanelStyle();
    ensurePanelHeader(panel);
    if (document.getElementById('rw-lbl-root')) return;
    const status = mkEl('div', { id: 'rw-lbl-status' }, 'font-size:11px;opacity:0.8;margin-bottom:4px;min-height:14px;');
    const body = mkEl('div', { id: 'rw-lbl-body' });
    body.appendChild(status);
    panel.appendChild(body);

    const root = mkEl('div', { id: 'rw-lbl-root' });
    const toolbar = mkEl('div', { id: 'rw-lbl-toolbar' });
    root.appendChild(toolbar);
    root.appendChild(mkEl('div', { id: 'rw-lbl-group-list' }, 'max-height:120px;overflow-y:auto;margin:4px 0;'));
    root.appendChild(mkEl('div', { id: 'rw-lbl-detail' }));
    body.appendChild(root);

    toolbar.appendChild(mkBtn('rw-lbl-refresh', 'Refresh Groups', 'Re-scan annotationState.labels for groups sharing a code', () => RW._lblRefreshGroups()));
    toolbar.appendChild(mkCheckboxRow('rw-lbl-show-singles', 'show single-entry groups', false, () => RW._lblRenderGroups()));
    toolbar.appendChild(mkBtn('rw-lbl-undo', 'Undo Last Batch', 'Reverts the most recent batch apply by re-submitting each label\'s prior values', () => RW.undoLastLabelBatch()));

    RW._lblRenderGroups();
  };

  // "Refresh Groups" needs to do more than RW._lblRenderGroups() alone: that function only
  // rebuilds the #rw-lbl-group-list rows (code + count). It never touches an already-open
  // group's #rw-lbl-detail — in particular the attach-mode "existing label" <select>, whose
  // <option> list is a snapshot of annotationState.labels taken once, at the moment
  // RW._lblOpenGroup built it. A label created via the app's own "+ New Label" AFTER a group
  // was opened therefore never appeared in that dropdown no matter how many times Refresh
  // Groups was clicked — a real reported bug, since attaching a just-created label is the
  // exact workflow this add-on's attach mode exists for. Re-opening the active group rebuilds
  // that dropdown (and everything else in the detail view) from the current catalog; the mode
  // <select>'s value is preserved across the rebuild so a user mid-way through setting up an
  // attach doesn't get bounced back to "Whole-field set". Per this repo's own stale-preview
  // invariant, re-opening also invalidates any preview that existed — appropriate here since
  // the underlying label list just changed.
  RW._lblRefreshGroups = function(){
    RW._lblRenderGroups();
    if (RW._lblActiveGroupCode == null) return;
    const modeEl = document.getElementById('rw-lbl-mode');
    const prevMode = modeEl ? modeEl.value : null;
    RW._lblOpenGroup(RW._lblActiveGroupCode);
    if (prevMode){
      const newModeEl = document.getElementById('rw-lbl-mode');
      if (newModeEl){
        newModeEl.value = prevMode;
        newModeEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  };

  // Renders the group list. Groups at/below RW._lblMinGroupSize are hidden unless the
  // "show single-entry groups" checkbox is checked.
  RW._lblRenderGroups = function(){
    const container = document.getElementById('rw-lbl-group-list');
    if (!container) return;
    const showSingles = (document.getElementById('rw-lbl-show-singles') || {}).checked;
    const groups = RW._lblGroups().filter((g) => showSingles || g.count > RW._lblMinGroupSize - 1 && g.count >= RW._lblMinGroupSize);
    clearChildren(container);
    if (!groups.length){
      container.appendChild(mkEl('div', { innerText: 'No groups found.' }, UI.LBL));
      return;
    }
    for (const g of groups){
      const row = mkEl('div', {}, 'cursor:pointer;padding:2px 4px;font-size:11px;');
      row.innerText = RW._lblGroupRowText(g);
      row.title = 'Click to open this group';
      row.addEventListener('click', () => RW._lblOpenGroup(g.code));
      container.appendChild(row);
    }
  };

  // The group-list row's own text — split out so it's testable without a DOM. A single-entry
  // group never shows a description count (there's nothing to distinguish it against); a
  // multi-entry group always does, even when every entry agrees (e.g. "4 labels, 1 description"
  // reads as confirmably uniform, distinct from "4 labels, 3 descriptions" needing a closer
  // look) — this is precisely the information that used to be invisible until you opened the
  // group, per a real user report.
  RW._lblGroupRowText = function(g){
    const labelWord = g.count === 1 ? 'label' : 'labels';
    let text = g.code + '  (' + g.count + ' ' + labelWord;
    if (g.count > 1){
      const dc = g.distinctDescriptionCount;
      text += ', ' + dc + ' description' + (dc === 1 ? '' : 's');
    }
    return text + ')';
  };

  // Any input that could change what a computed proposal would be — the mode, any Find &
  // Replace field/checkbox, any Whole-field-set field/checkbox, any template field, or which
  // labels are selected — invalidates a previously-run Preview. Without this, editing a field
  // AFTER Preview but BEFORE Apply silently commits whatever the STALE preview computed instead
  // of what's now configured on screen — confirmed as a real live bug: Preview ran once under
  // one setup, the Find & Replace fields were then finalized to a different setup, and Apply
  // committed the first, no-longer-visible proposal instead. Enforces this repo's own "preview
  // before apply, always" design invariant as code, not just documentation.
  RW._lblInvalidatePreview = function(){
    if (!RW._lblLastProposals) return;
    RW._lblLastProposals = null;
    RW._lblLastProposalKind = null;
    RW._lblLastAttachTarget = null;
    const list = document.getElementById('rw-lbl-preview-list');
    if (list) clearChildren(list);
    RW._lblCommitStatus('inputs changed — Preview again before Apply');
  };

  // Opens a group's detail view: per-entry checkboxes, mode selector, preview/apply.
  RW._lblOpenGroup = function(code){
    RW._lblActiveGroupCode = code;
    RW._lblLastProposals = null;
    RW._lblLastProposalKind = null;
    RW._lblLastAttachTarget = null;
    const group = RW._lblGroups().find((g) => g.code === code);
    const detail = document.getElementById('rw-lbl-detail');
    if (!detail || !group) return;
    RW._lblSelectedIds = new Set(group.entries.map((l) => l.id));

    clearChildren(detail);
    detail.appendChild(mkEl('div', { innerText: 'Group: ' + code + ' (' + group.entries.length + ' labels)' }, 'font-weight:bold;font-size:11px;margin-top:4px;'));

    const rows = mkEl('div', { id: 'rw-lbl-rows' }, 'max-height:100px;overflow-y:auto;font-size:11px;margin:4px 0;');
    for (const l of group.entries){
      rows.appendChild(mkCheckboxRow('rw-lbl-row-' + l.id, truncate(l.description || '(no description)', 60), true, (e) => {
        if (e.target.checked) RW._lblSelectedIds.add(l.id); else RW._lblSelectedIds.delete(l.id);
        RW._lblInvalidatePreview();
      }));
    }
    detail.appendChild(rows);

    const selectBar = mkEl('div', {});
    selectBar.appendChild(mkBtn('rw-lbl-select-all', 'All', 'Select every label in this group', () => {
      group.entries.forEach((l) => { RW._lblSelectedIds.add(l.id); const el = document.getElementById('rw-lbl-row-' + l.id); if (el) el.checked = true; });
      RW._lblInvalidatePreview();
    }));
    selectBar.appendChild(mkBtn('rw-lbl-select-none', 'None', 'Deselect every label in this group', () => {
      RW._lblSelectedIds.clear();
      group.entries.forEach((l) => { const el = document.getElementById('rw-lbl-row-' + l.id); if (el) el.checked = false; });
      RW._lblInvalidatePreview();
    }));
    detail.appendChild(selectBar);

    detail.appendChild(RW._lblBuildModeUI(group));

    const previewBtn = mkBtn('rw-lbl-preview', 'Preview', 'Compute proposed changes for every selected label — nothing is applied yet', () => RW._lblRunPreview(group));
    detail.appendChild(previewBtn);
    detail.appendChild(mkEl('div', { id: 'rw-lbl-preview-list' }, 'max-height:140px;overflow-y:auto;font-size:11px;margin:4px 0;'));
    const applyBtn = mkBtn('rw-lbl-apply', 'Apply', 'Commit every checked, matched row through the app\'s own label form', () => RW._lblRunApply());
    detail.appendChild(applyBtn);
  };

  // Builds the mode-selector + mode-specific fields. Three modes share one result shape via
  // RW._lblComputeProposals: 'set' (whole-field overwrite), 'replace' (find & replace across
  // the group), 'template' (a substring selected in one label applied to every other label
  // containing it — internally just 'replace' with the find text taken from a selection).
  RW._lblBuildModeUI = function(group){
    const wrap = mkEl('div', { id: 'rw-lbl-mode-wrap' }, 'border:1px solid #444;padding:4px;margin:4px 0;');
    const modeSel = mkEl('select', { id: 'rw-lbl-mode' }, UI.BTN);
    ['set', 'replace', 'template', 'attach'].forEach((m) => {
      const label = m === 'set' ? 'Whole-field set' : m === 'replace' ? 'Find & Replace'
        : m === 'template' ? 'Select-in-one, apply-to-all' : 'Apply another label to these annotations';
      modeSel.appendChild(mkEl('option', { value: m, innerText: label }));
    });
    wrap.appendChild(modeSel);

    const setPane = mkEl('div', { id: 'rw-lbl-pane-set' });
    const setCodeRow = mkEl('div', {}, 'font-size:11px;margin:2px 0;');
    const setCodeOn = mkEl('input', { type: 'checkbox', id: 'rw-lbl-set-code-on' });
    setCodeOn.addEventListener('change', () => RW._lblInvalidatePreview());
    setCodeRow.appendChild(setCodeOn);
    setCodeRow.appendChild(document.createTextNode(' Set code: '));
    const setCodeInp = mkEl('input', { type: 'text', id: 'rw-lbl-set-code' }, UI.NUM + 'width:120px;');
    setCodeInp.addEventListener('input', () => RW._lblInvalidatePreview());
    setCodeRow.appendChild(setCodeInp);
    setPane.appendChild(setCodeRow);
    setPane.appendChild(mkCheckboxRow('rw-lbl-set-desc-on', 'Set description:', false, () => RW._lblInvalidatePreview()));
    const setDescInp = mkEl('textarea', { id: 'rw-lbl-set-desc', rows: 3 }, 'width:95%;font-size:11px;');
    setDescInp.addEventListener('input', () => RW._lblInvalidatePreview());
    setPane.appendChild(setDescInp);

    const replacePane = mkEl('div', { id: 'rw-lbl-pane-replace' });
    const findInp = mkEl('input', { type: 'text', id: 'rw-lbl-find' }, 'width:70%;font-size:11px;');
    findInp.addEventListener('input', () => RW._lblInvalidatePreview());
    replacePane.appendChild(mkFieldRow('Find:', findInp));
    const replaceInp = mkEl('input', { type: 'text', id: 'rw-lbl-replace' }, 'width:70%;font-size:11px;');
    replaceInp.addEventListener('input', () => RW._lblInvalidatePreview());
    replacePane.appendChild(mkFieldRow('Replace:', replaceInp));
    replacePane.appendChild(mkCheckboxRow('rw-lbl-opt-case', 'case-sensitive', false, () => RW._lblInvalidatePreview()));
    replacePane.appendChild(mkCheckboxRow('rw-lbl-opt-word', 'whole word', false, () => RW._lblInvalidatePreview()));
    replacePane.appendChild(mkCheckboxRow('rw-lbl-opt-regex', 'regex', false, () => RW._lblInvalidatePreview()));

    const templatePane = mkEl('div', { id: 'rw-lbl-pane-template' });
    const templateSel = mkEl('select', { id: 'rw-lbl-template-select' }, UI.BTN);
    group.entries.forEach((l) => templateSel.appendChild(mkEl('option', { value: l.id, innerText: truncate(l.description || '(empty)', 40) })));
    const templateText = mkEl('textarea', { id: 'rw-lbl-template-text', rows: 3 }, 'width:95%;font-size:11px;');
    function syncTemplateText(){
      const l = group.entries.find((e) => e.id === templateSel.value);
      templateText.value = (l && l.description) || '';
    }
    templateSel.addEventListener('change', () => { syncTemplateText(); RW._lblInvalidatePreview(); });
    templatePane.appendChild(mkEl('div', { innerText: 'Template label:' }, UI.LBL));
    templatePane.appendChild(templateSel);
    templateText.addEventListener('input', () => RW._lblInvalidatePreview());
    // The selected SUBSTRING, not just the box's text, drives this mode's computation — a
    // 'select' event (mouse or keyboard selection change) changes that just as much as typing.
    templateText.addEventListener('select', () => RW._lblInvalidatePreview());
    templatePane.appendChild(templateText);
    templatePane.appendChild(mkEl('div', { innerText: 'Select text above, type its replacement, then Preview:' }, UI.LBL));
    const templateReplacementInp = mkEl('input', { type: 'text', id: 'rw-lbl-template-replacement' }, 'width:95%;font-size:11px;');
    templateReplacementInp.addEventListener('input', () => RW._lblInvalidatePreview());
    templatePane.appendChild(templateReplacementInp);
    syncTemplateText();

    // 'attach' pane — the other side of this feature: instead of editing the group's own text,
    // pick a DIFFERENT existing label and add it to every annotation that carries a label from
    // this group (per code, narrowed by whichever rows above are checked). Only an EXISTING
    // catalog entry can be picked here — creating a brand-new label requires a human-drawn
    // canvas bounding box even in the host app's own "+ New Label" flow (confirmed live: its
    // create path is gated on a real mouse-drawn bbox with no headless equivalent), so there is
    // no safe way for this add-on to create one inline. The hint text below tells the user the
    // one-time manual step instead of silently doing nothing.
    const attachPane = mkEl('div', { id: 'rw-lbl-pane-attach' });
    attachPane.appendChild(mkEl('div', { innerText: 'Apply an existing label to every annotation under this code:' }, UI.LBL));
    const attachSel = mkEl('select', { id: 'rw-lbl-attach-existing' }, UI.BTN + 'width:95%;');
    attachSel.appendChild(mkEl('option', { value: '', innerText: '— choose a label —' }));
    const nonDeletedCat = (typeof annotationState !== 'undefined' && Array.isArray(annotationState.labels))
      ? annotationState.labels.filter((l) => l && !l._deleted) : [];
    for (const l of nonDeletedCat){
      attachSel.appendChild(mkEl('option', { value: l.id, innerText: (l.code || '(no code)') + ' — ' + truncate(l.description || '', 30) }));
    }
    attachSel.addEventListener('change', () => RW._lblInvalidatePreview());
    attachPane.appendChild(attachSel);
    attachPane.appendChild(mkEl('div', {
      innerText: 'To apply a brand-new label instead: create it first via the app\'s own "+ New Label" (it needs a real drawn box, which this add-on can\'t do for you), then click "Refresh Groups" and pick it above.',
    }, UI.LBL + 'margin-top:4px;'));

    wrap.appendChild(setPane);
    wrap.appendChild(replacePane);
    wrap.appendChild(templatePane);
    wrap.appendChild(attachPane);
    function syncPanes(){
      setPane.style.display = modeSel.value === 'set' ? '' : 'none';
      replacePane.style.display = modeSel.value === 'replace' ? '' : 'none';
      templatePane.style.display = modeSel.value === 'template' ? '' : 'none';
      attachPane.style.display = modeSel.value === 'attach' ? '' : 'none';
    }
    modeSel.addEventListener('change', () => { syncPanes(); RW._lblInvalidatePreview(); });
    syncPanes();
    return wrap;
  };

  // Reads the mode UI and computes proposals for the currently selected labels — mutates
  // nothing. RW._lblLastProposals is keyed by labelId so RW._lblRunApply can re-read
  // per-row opt-outs the preview rendered.
  RW._lblRunPreview = function(group){
    const mode = document.getElementById('rw-lbl-mode').value;
    const selected = group.entries.filter((l) => RW._lblSelectedIds.has(l.id));
    let proposals;
    RW._lblLastAttachTarget = null;

    if (mode === 'set'){
      const setCode = document.getElementById('rw-lbl-set-code-on').checked;
      const setDescription = document.getElementById('rw-lbl-set-desc-on').checked;
      if (!setCode && !setDescription){ RW._lblCommitStatus('check "Set code" and/or "Set description" first'); return; }
      proposals = RW._lblComputeProposals(selected, 'set', {
        setCode, newCode: document.getElementById('rw-lbl-set-code').value,
        setDescription, newDescription: document.getElementById('rw-lbl-set-desc').value,
      });
    } else if (mode === 'replace'){
      const find = document.getElementById('rw-lbl-find').value;
      const replace = document.getElementById('rw-lbl-replace').value;
      const matcher = RW._lblBuildFindMatcher(find, {
        caseSensitive: document.getElementById('rw-lbl-opt-case').checked,
        wholeWord: document.getElementById('rw-lbl-opt-word').checked,
        regex: document.getElementById('rw-lbl-opt-regex').checked,
      });
      if (matcher.error){ RW._lblCommitStatus(matcher.error); return; }
      proposals = RW._lblComputeProposals(selected, 'replace', { matcher, replace });
    } else if (mode === 'template'){
      const templateEl = document.getElementById('rw-lbl-template-text');
      const start = templateEl.selectionStart, end = templateEl.selectionEnd;
      if (start == null || end == null || start === end){ RW._lblCommitStatus('select a run of text in the template box first'); return; }
      const findText = templateEl.value.slice(start, end);
      const replace = document.getElementById('rw-lbl-template-replacement').value;
      const matcher = RW._lblBuildFindMatcher(findText, { caseSensitive: true, wholeWord: false, regex: false });
      if (matcher.error){ RW._lblCommitStatus(matcher.error); return; }
      proposals = RW._lblComputeProposals(selected, 'replace', { matcher, replace });
    } else if (mode === 'attach'){
      const targetId = document.getElementById('rw-lbl-attach-existing').value;
      if (!targetId){ RW._lblCommitStatus('pick a label to apply first'); return; }
      const cat = (typeof annotationState !== 'undefined' && Array.isArray(annotationState.labels))
        ? annotationState.labels : [];
      const targetLabel = cat.find((l) => l && !l._deleted && String(l.id) === String(targetId));
      if (!targetLabel){ RW._lblCommitStatus('selected label not found — Refresh Groups and try again'); return; }
      const selectedLabelIds = new Set(selected.map((l) => l.id));
      const annEntries = RW._lblAnnotationsForCode(group.code, selectedLabelIds);
      if (!annEntries.length){ RW._lblCommitStatus('no annotations found under this code, for the currently checked labels'); return; }
      proposals = RW._lblComputeAttachPlan(annEntries, { id: targetLabel.id, code: targetLabel.code });
      RW._lblLastAttachTarget = { id: targetLabel.id, code: targetLabel.code };
    } else {
      return; // unknown mode value — defensive, should be unreachable via the real <select>
    }

    RW._lblLastProposalKind = mode === 'attach' ? 'attach' : 'label';
    RW._lblLastProposals = proposals;
    if (RW._lblLastProposalKind === 'attach') RW._lblRenderAttachPreview(proposals);
    else RW._lblRenderPreview(proposals);
  };

  RW._lblRenderPreview = function(proposals){
    const list = document.getElementById('rw-lbl-preview-list');
    clearChildren(list);
    for (const p of proposals){
      const row = mkEl('div', {}, 'padding:2px 0;border-bottom:1px solid #333;');
      if (!p.matched){
        row.innerText = 'skipped (no match): ' + truncate(p.before.description, 50);
        row.style.opacity = '0.5';
      } else if (!p.changed){
        row.innerText = 'unchanged: ' + truncate(p.before.description, 50);
        row.style.opacity = '0.5';
      } else {
        const cb = mkEl('input', { type: 'checkbox', id: 'rw-lbl-apply-' + p.labelId, checked: true });
        row.appendChild(cb);
        row.appendChild(document.createTextNode(
          ' ' + truncate(p.before.description, 40) + '  →  ' + truncate(p.after.description, 40)
        ));
      }
      list.appendChild(row);
    }
  };

  // Renders an 'attach' preview — one row per candidate annotation, greyed with no checkbox
  // when it already carries the target label (nothing to do, same convention as an unmatched
  // row in RW._lblRenderPreview), otherwise a checked-by-default opt-out checkbox. Reuses the
  // same #rw-lbl-preview-list container as the label-text preview — only one preview kind is
  // ever showing at a time. Checkbox ids use a distinct rw-lbl-annapply- namespace (annotation
  // ids), never rw-lbl-apply- (label ids), so the two proposal kinds' rows can never collide.
  RW._lblRenderAttachPreview = function(proposals){
    const list = document.getElementById('rw-lbl-preview-list');
    clearChildren(list);
    const target = RW._lblLastAttachTarget;
    list.appendChild(mkEl('div', {
      innerText: (target ? 'Applying: ' + target.code : '') + '  —  ' + proposals.length + ' annotation(s)',
    }, UI.LBL));
    for (const p of proposals){
      const row = mkEl('div', {}, 'padding:2px 0;border-bottom:1px solid #333;');
      if (!p.changed){
        row.innerText = 'already has this label — annotation ' + truncate(String(p.annotationId), 12);
        row.style.opacity = '0.5';
      } else {
        const cb = mkEl('input', { type: 'checkbox', id: 'rw-lbl-annapply-' + p.annotationId, checked: true });
        row.appendChild(cb);
        row.appendChild(document.createTextNode(' annotation ' + truncate(String(p.annotationId), 12)));
      }
      list.appendChild(row);
    }
  };

  // Commits every checked, matched+changed row from the last preview. Branches on
  // RW._lblLastProposalKind so an attach preview can never be fed to RW.lblCommitBatch (which
  // would read p.after.description off what are actually annotation rows) and vice versa.
  RW._lblRunApply = function(){
    if (!RW._lblLastProposals){ RW._lblCommitStatus('run Preview first'); return; }
    if (RW._lblLastProposalKind === 'attach'){
      const target = RW._lblLastAttachTarget;
      if (!target){ RW._lblCommitStatus('run Preview first'); return; }
      const items = RW._lblLastProposals
        .filter((p) => p.changed)
        .filter((p) => {
          const cb = document.getElementById('rw-lbl-annapply-' + p.annotationId);
          return cb ? cb.checked : false;
        })
        .map((p) => ({ annotationId: p.annotationId, labelId: target.id, code: target.code }));
      RW.lblAttachBatch(items);
      return;
    }
    const items = RW._lblLastProposals
      .filter((p) => p.matched && p.changed)
      .filter((p) => {
        const cb = document.getElementById('rw-lbl-apply-' + p.labelId);
        return cb ? cb.checked : false;
      })
      .map((p) => ({ labelId: p.labelId, code: p.after.code, description: p.after.description }));
    RW.lblCommitBatch(items);
  };

  RW._lblBuildPanel();
  return 'RW label manager up: ' + RW._lblGroups().length + ' groups found';
})()

  console.log('[RW] label manager ready: ' + __RW._lblGroups().length + ' groups found.');
})()
