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
// ===== rw_core.js =====
// RW core — NATIVE-TOOLS-ONLY BRANCH: minimal bootstrap replacing rw_install.js's
// scaffolding. Creates window.__RW, a bare #rw-panel/#rw-list for rw_cmdline.js
// to mount into, and RW._commitStatus. No region/mask/annotation machinery —
// see CLAUDE.md's "A dedicated branch" section for why this branch exists.
//
// Load after rw_panelux.js, before rw_cmdline.js.
(function(){
  if (window.__RW && window.__RW.vcore) return 'RW core already installed';

  const RW = window.__RW = window.__RW || {};
  RW.vcore = true;
  RW.enabled = (window.__RWgate ? window.__RWgate.enabled : true);

  // Reuse #rw-panel if the workbench's rw_install.js already built one — this
  // is meant as a minimal FALLBACK bootstrap for when the real workbench isn't
  // present, not a competitor to it. First-loaded owns the panel's mount/style.
  let panel = document.getElementById('rw-panel');
  if (!panel){
    panel = document.createElement('div');
    panel.id = 'rw-panel';
    // Fixed bottom-center overlay pinned to the canvas viewport (positioned by
    // rw_cmdline.js's RW._cmdRepositionOverlay, which also stays pinned on
    // resize). Appended to document.body, not the side rail, so it neither
    // scrolls nor pans with the drawing. z-index is set one below the 32-bit
    // signed max so no app-owned element (the annotation canvas wrapper, the
    // right rail, toolbars, modals) can stack above it — a plain high-but-finite
    // value like 99990 was occluded on a real job once the panel left the
    // rail and became a sibling of the app's own content. The one thing that
    // DOES deliberately stack above the panel is rw_cmdline.js's own
    // #rw-cmd-menu autocomplete dropdown, at the true max (2147483647) — it
    // used to render behind the panel and get clipped by the header strip.
    panel.style.cssText = 'position:fixed;z-index:2147483646;background:#222;border:1px solid #666;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,0.5);padding:8px;font-size:12px;color:#eee;';
    panel.innerHTML = '<div id="rw-list"></div>'; // title bar + killswitch added by rw_panelux.js's retrofit()
    document.body.appendChild(panel);
    // Only the tool that actually built the fixed overlay owns its
    // positioning — RW._cmdRepositionOverlay/the drag handlers check this
    // before writing style.left/top/bottom, so they no-op instead of
    // dislocating a panel some other tool mounted differently (e.g. embedded
    // in #right-rail-content with position:relative).
    RW._cmdOwnsPanelPosition = true;
  }

  RW._commitStatus = function(msg){
    const el = document.getElementById('rw-commit-status');
    if (el) el.innerText = msg;
    console.log('[RW]', msg);
  };
  if (panel && !document.getElementById('rw-commit-status')){
    const s = document.createElement('div');
    s.id = 'rw-commit-status';
    s.style.cssText = 'font-size:11px;opacity:0.8;margin-bottom:4px;min-height:14px;';
    panel.insertBefore(s, document.getElementById('rw-list'));
  }

  return 'RW core up: minimal panel scaffolding installed';
})()

;
// ===== rw_labelmgr.js =====
/* Boon Label Management — batch-edit label descriptions grouped by shared code.
 * Usage: F12 -> Console -> paste this entire block (after rw_core.js) -> Enter.
 * Groups annotationState.labels by code and lets a whole group be batch-edited: a whole-field
 * overwrite, a find & replace across the group, or a substring selected in one label's
 * description applied to every other label in the group containing it. Nothing persists
 * server-side until you click the app's own Save. Paste again after each page navigation.
 * Full design history + the live investigation this is built against: CLAUDE.md. */
(function(){
  const RW = window.__RW;
  if (!RW || !RW.vcore) return 'need rw_core.js first';
  // Install flag lives on its own global, not on __RW: a base workbench loader
  // (boon-tagger-mask's rw_install.js) replaces window.__RW wholesale, which would wipe a
  // vlabels marker and let a re-paste register a second set of panel/state.
  if (window.__RWlabelsInstalled) return 'label manager already installed';
  window.__RWlabelsInstalled = true;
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
  RW._lblLastProposals = null;   // the most recently computed preview, keyed by labelId
  RW._lblUndoStack = [];         // [{ts, items:[{labelId, beforeCode, beforeDescription}]}]
  RW._lblCommitAbort = false;
  RW._lblCommitting = false;

  /* ---------- pure helpers (no DOM) ---------- */

  // Groups the live label catalog by code, excluding soft-deleted entries (label._deleted) —
  // mirroring the host app's own editLabelCode guard. Returns [{code, count, entries}],
  // sorted by count descending. `entries` holds the real catalog objects (read here, never
  // mutated directly — see CLAUDE.md "Design invariants").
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
    for (const [code, entries] of byCode) groups.push({ code, count: entries.length, entries });
    groups.sort((a, b) => b.count - a.count);
    return groups;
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
    if (RW._lblCommitting){ RW._commitStatus('a batch is already running'); return; }
    if (!items.length){ RW._commitStatus('nothing to apply'); return; }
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
      RW._commitStatus('applying ' + (done + 1) + '/' + items.length + ' — ' + item.code);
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
    RW._commitStatus(summary);
    RW._lblCommitting = false;
    return { done, failed };
  };

  // Reverts the most recent batch by re-committing each item's prior values — a real new
  // 'edit_label' history entry per label, not a special undo verb. In-memory session undo,
  // distinct from the app's own Ctrl+Z.
  RW.undoLastLabelBatch = async function(){
    const batch = RW._lblUndoStack.pop();
    if (!batch){ RW._commitStatus('nothing to undo'); return; }
    RW._lblCommitting = true;
    RW._lblCommitAbort = false;
    let done = 0;
    for (const item of batch.items){
      if (RW._lblCommitAbort) break;
      RW._commitStatus('undoing ' + (done + 1) + '/' + batch.items.length);
      const result = await RW._lblCommitOne(item.labelId, item.beforeCode, item.beforeDescription);
      if (result === 'ok') done++;
    }
    RW._commitStatus('undone ' + done + '/' + batch.items.length + '. Click the app\'s own Save to persist.');
    RW._lblCommitting = false;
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

  // rw_core.js's own panel is `position:fixed` with no top/left/right/bottom — real
  // positioning is meant to come from boon-command-line's rw_cmdline.js
  // (RW._cmdRepositionOverlay), a module this repo deliberately doesn't vendor. Without an
  // explicit offset the browser falls back to the element's "static position" — confirmed
  // live to land fully off-screen (top: 935px on a 935px-tall viewport). Give it a fixed,
  // visible default, but only if nothing has already positioned it (another tool's own
  // repositioning logic, if one happens to be loaded alongside this, owns it instead).
  function ensurePanelPositioned(){
    const panel = document.getElementById('rw-panel');
    if (!panel) return;
    if (panel.style.top || panel.style.right || panel.style.left || panel.style.bottom) return;
    panel.style.top = '12px';
    panel.style.right = '12px';
    panel.style.maxWidth = '340px';
    panel.style.maxHeight = '80vh';
    panel.style.overflowY = 'auto';
  }

  // Injects one <style> covering every field this panel builds. The host page's own Tailwind
  // preflight sets `color: inherit` on form controls, so an <input>/<textarea>/<select> here
  // inherits #rw-panel's light `color:#eee` (rw_core.js) for its TEXT while keeping the
  // browser's default WHITE field background — white text would be the usual problem on a dark
  // host, but here it's the opposite: light text on a still-white field is what went invisible.
  // A stylesheet (not per-element cssText) reaches ::placeholder and <option>, which inline
  // styles can't, and covers every field site this panel has (RW._lblBuildModeUI, RW._lblOpenGroup)
  // plus anything added later, in one place.
  function ensurePanelStyle(){
    if (document.getElementById('rw-lbl-style')) return;
    const style = mkEl('style', { id: 'rw-lbl-style' });
    style.textContent = [
      '#rw-panel input:not([type="checkbox"]):not([type="radio"]), #rw-panel textarea, #rw-panel select {',
      '  background:#000; color:#eee; border:1px solid #666; border-radius:3px; padding:1px 3px;',
      '}',
      '#rw-panel select option { background:#000; color:#eee; }',
      '#rw-panel input::placeholder, #rw-panel textarea::placeholder { color:#888; }',
      // Checkboxes are excluded from the black-background rule above on purpose: Chrome paints
      // the box itself from background-color, so a black box would read as permanently checked.
      // accent-color is the correct knob for a legible box+checkmark on a dark panel.
      '#rw-panel input[type="checkbox"] { accent-color:#4a9eff; }',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  /* ---------- draggable panel ---------- */
  // Ports boon-command-line's own draggable-#rw-panel design (its rw_cmdline.js, round 13) —
  // this repo deliberately doesn't vendor that module, so without this the panel stays pinned
  // wherever ensurePanelPositioned() put it for the whole session, with no way to move it off
  // whatever it's covering. Same pointer-event lifecycle: document-level capture-phase
  // pointermove/up/cancel listeners added per drag and really removed on teardown, several
  // independent teardown paths so a drag can never get stuck "active", and the panel's rect
  // resolved once per drag, never mid-drag.
  RW._lblPanelDrag = true;        // subordinate disable flag
  RW._lblPanelThreshold = 3;      // px (Manhattan) before a press counts as a real drag, not a click
  RW._lblPanelUserMoved = false;  // once true, ensurePanelPositioned's own "already positioned"
                                   // guard (it checks style.left/top/right/bottom) stops re-pinning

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
    const panel = document.getElementById('rw-panel');
    if (!panel || !RW._lblPanelUserMoved) return;
    const r = panel.getBoundingClientRect();
    const c = clampBox(r.left, r.top, r.width, r.height);
    panel.style.left = c.left + 'px';
    panel.style.top = c.top + 'px';
  };

  // The only way back to the default top-right layout, since this project persists nothing
  // across pages/reloads — a fresh paste already re-pins on its own; this is for resetting
  // mid-session.
  RW._lblResetPanel = function(){
    RW._lblPanelUserMoved = false;
    const panel = document.getElementById('rw-panel');
    if (!panel) return;
    panel.style.left = ''; panel.style.top = ''; panel.style.right = ''; panel.style.bottom = '';
    ensurePanelPositioned();
  };

  function panelOnPointerMove(e){
    if (!dragState.active) return;
    if (typeof e.buttons === 'number' && (e.buttons & 1) === 0){ panelOnPointerEnd(); return; }
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    const panel = document.getElementById('rw-panel');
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
    // Same ownership check RW._cmdRepositionOverlay/boon-command-line's own drag use — never
    // move a panel some other tool mounted/positions differently.
    if (!RW._cmdOwnsPanelPosition) return;
    if (e.button !== 0) return; // left button only
    const panel = document.getElementById('rw-panel');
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

  // Inserted as #rw-panel's first child (before #rw-commit-status) — a grab strip. Deliberately
  // has no click handler at all (unlike boon-command-line's own header, which also toggles
  // collapse on click and so needs to swallow one post-drag click) — nothing to suppress here.
  // position:sticky matters because ensurePanelPositioned() gives the panel its own
  // overflow-y:auto — without it, this strip would scroll out of reach on a page with many
  // groups.
  function ensurePanelHeader(){
    if (document.getElementById('rw-lbl-header')) return;
    if (!RW._cmdOwnsPanelPosition) return;
    if (document.getElementById('rw-collapse')) return; // rw_panelux.js's own header already owns this panel
    const panel = document.getElementById('rw-panel');
    if (!panel) return;
    const header = mkEl('div', { id: 'rw-lbl-header', innerText: 'Label Manager' },
      'cursor:move;user-select:none;font-weight:bold;font-size:12px;padding:2px 4px;margin:-8px -8px 6px;border-bottom:1px solid #444;position:sticky;top:0;background:#222;');
    panel.insertBefore(header, panel.firstChild);
    panel.addEventListener('pointerdown', panelOnPointerDown, true);
    if (window.addEventListener) window.addEventListener('blur', panelOnWindowBlur);
    if (window.addEventListener) window.addEventListener('resize', RW._lblClampPanel);
  }

  // Builds the whole panel section once, idempotently, into #rw-list.
  RW._lblBuildPanel = function(){
    ensurePanelPositioned();
    ensurePanelStyle();
    ensurePanelHeader();
    if (document.getElementById('rw-lbl-root')) return;
    const list = document.getElementById('rw-list');
    if (!list) return;
    const root = mkEl('div', { id: 'rw-lbl-root' }, 'border-top:1px solid #444;margin-top:6px;padding-top:6px;');
    const toolbar = mkEl('div', { id: 'rw-lbl-toolbar' });
    root.appendChild(toolbar);
    root.appendChild(mkEl('div', { id: 'rw-lbl-group-list' }, 'max-height:120px;overflow-y:auto;margin:4px 0;'));
    root.appendChild(mkEl('div', { id: 'rw-lbl-detail' }));
    list.appendChild(root);

    toolbar.appendChild(mkBtn('rw-lbl-refresh', 'Refresh Groups', 'Re-scan annotationState.labels for groups sharing a code', () => RW._lblRenderGroups()));
    toolbar.appendChild(mkCheckboxRow('rw-lbl-show-singles', 'show single-entry groups', false, () => RW._lblRenderGroups()));
    toolbar.appendChild(mkBtn('rw-lbl-undo', 'Undo Last Batch', 'Reverts the most recent batch apply by re-submitting each label\'s prior values', () => RW.undoLastLabelBatch()));

    RW._lblRenderGroups();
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
      row.innerText = g.code + '  (' + g.count + ')';
      row.title = 'Click to open this group';
      row.addEventListener('click', () => RW._lblOpenGroup(g.code));
      container.appendChild(row);
    }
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
    const list = document.getElementById('rw-lbl-preview-list');
    if (list) clearChildren(list);
    RW._commitStatus('inputs changed — Preview again before Apply');
  };

  // Opens a group's detail view: per-entry checkboxes, mode selector, preview/apply.
  RW._lblOpenGroup = function(code){
    RW._lblActiveGroupCode = code;
    RW._lblLastProposals = null;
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
    ['set', 'replace', 'template'].forEach((m) => {
      const label = m === 'set' ? 'Whole-field set' : m === 'replace' ? 'Find & Replace' : 'Select-in-one, apply-to-all';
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

    wrap.appendChild(setPane);
    wrap.appendChild(replacePane);
    wrap.appendChild(templatePane);
    function syncPanes(){
      setPane.style.display = modeSel.value === 'set' ? '' : 'none';
      replacePane.style.display = modeSel.value === 'replace' ? '' : 'none';
      templatePane.style.display = modeSel.value === 'template' ? '' : 'none';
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

    if (mode === 'set'){
      const setCode = document.getElementById('rw-lbl-set-code-on').checked;
      const setDescription = document.getElementById('rw-lbl-set-desc-on').checked;
      if (!setCode && !setDescription){ RW._commitStatus('check "Set code" and/or "Set description" first'); return; }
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
      if (matcher.error){ RW._commitStatus(matcher.error); return; }
      proposals = RW._lblComputeProposals(selected, 'replace', { matcher, replace });
    } else {
      const templateEl = document.getElementById('rw-lbl-template-text');
      const start = templateEl.selectionStart, end = templateEl.selectionEnd;
      if (start == null || end == null || start === end){ RW._commitStatus('select a run of text in the template box first'); return; }
      const findText = templateEl.value.slice(start, end);
      const replace = document.getElementById('rw-lbl-template-replacement').value;
      const matcher = RW._lblBuildFindMatcher(findText, { caseSensitive: true, wholeWord: false, regex: false });
      if (matcher.error){ RW._commitStatus(matcher.error); return; }
      proposals = RW._lblComputeProposals(selected, 'replace', { matcher, replace });
    }

    RW._lblLastProposals = proposals;
    RW._lblRenderPreview(proposals);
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

  // Commits every checked, matched+changed row from the last preview.
  RW._lblRunApply = function(){
    if (!RW._lblLastProposals){ RW._commitStatus('run Preview first'); return; }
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
