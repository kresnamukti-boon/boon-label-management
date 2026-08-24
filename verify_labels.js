// Synthetic Node harness for rw_labelmgr.js — no browser, no network, no wasm. Loads the real
// shipped module source off disk (never a reimplementation) against a hand-rolled DOM stub, and
// drives real registered listeners via dispatched events wherever that class of bug could
// otherwise go untested (boon-tagger-mask's round-7 elbow bug — a click-handler bug that
// survived five rounds because every test called the detection function directly — is the
// cautionary precedent this harness follows).
'use strict';

const fs = require('fs');
const path = require('path');

let pass = 0, fail = 0;
function ok(cond, name){
  if (cond) pass++;
  else { fail++; console.error('FAIL: ' + name); }
}

/* ---------- minimal DOM stub ---------- */

function makeStubWindow(){
  const registry = new Map();
  function registerId(el){ if (el && el.id) registry.set(el.id, el); }
  function unregisterId(el){ if (el && el.id && registry.get(el.id) === el) registry.delete(el.id); }

  function createElement(tag){
    let _id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,          // matches real DOM — the panel drag's ancestor walk checks this
      _children: [],
      _parent: null,
      _listeners: {},
      style: { cssText: '' },
      value: '',
      checked: false,
      type: '',
      title: '',
      innerText: '',
      textContent: '',
      selectionStart: null,
      selectionEnd: null,
      get id(){ return _id; },
      set id(v){ unregisterId(this); _id = v; registerId(this); },
      get firstChild(){ return this._children.length ? this._children[0] : null; },
      get parentElement(){ return this._parent || null; },
      setPointerCapture(){}, releasePointerCapture(){},
      appendChild(child){ this._children.push(child); child._parent = this; registerId(child); return child; },
      insertBefore(child, ref){
        const idx = this._children.indexOf(ref);
        if (idx === -1) this._children.push(child); else this._children.splice(idx, 0, child);
        child._parent = this; registerId(child); return child;
      },
      removeChild(child){
        const i = this._children.indexOf(child);
        if (i !== -1) this._children.splice(i, 1);
        unregisterId(child);
        return child;
      },
      querySelector(sel){
        if (sel[0] !== '#') return null;
        const wantId = sel.slice(1);
        const stack = this._children.slice();
        while (stack.length){
          const c = stack.shift();
          if (c.id === wantId) return c;
          if (c._children) stack.push(...c._children);
        }
        return null;
      },
      addEventListener(type, fn){ (this._listeners[type] = this._listeners[type] || []).push(fn); },
      removeEventListener(type, fn){
        const arr = this._listeners[type];
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i !== -1) arr.splice(i, 1);
      },
      dispatchEvent(evt){
        // A real Event instance (constructed via `new Event(...)`, as rw_labelmgr.js itself
        // does for input/change) has a read-only `target` getter — only a plain stub-event
        // object (from `_fire`) accepts this assignment.
        try { if (evt.target == null) evt.target = this; } catch (e) { /* real Event: target is read-only, fine */ }
        const arr = (this._listeners[evt.type] || []).slice();
        for (const fn of arr) fn(evt);
        return true;
      },
      _fire(type, props){
        const evt = Object.assign({ type, bubbles: true, target: this }, props || {});
        this.dispatchEvent(evt);
        return evt;
      },
      click(){ this._fire('click', {}); },
      focus(){},
      getBoundingClientRect(){ return { left: 0, top: 0, width: 100, height: 100 }; },
    };
    return el;
  }

  const body = createElement('body');
  const head = createElement('head');
  const docListeners = {};
  const documentStub = {
    body,
    head,
    createElement,
    createTextNode(text){ return { tagName: null, textContent: text, nodeValue: text }; },
    getElementById(id){ return registry.get(id) || null; },
    // Document-level listeners — the panel drag's own pointermove/up/cancel live here, exactly
    // as rw_labelmgr.js registers them (document.addEventListener(..., true)); this stub ignores
    // the capture flag, same as every element's own addEventListener above.
    addEventListener(type, fn){ (docListeners[type] = docListeners[type] || []).push(fn); },
    removeEventListener(type, fn){
      const arr = docListeners[type]; if (!arr) return;
      const i = arr.indexOf(fn); if (i !== -1) arr.splice(i, 1);
    },
    _fire(type, props){
      const evt = Object.assign({ type, target: documentStub }, props || {});
      (docListeners[type] || []).slice().forEach((fn) => fn(evt));
      return evt;
    },
  };

  const winListeners = {};
  const win = {
    document: documentStub,
    innerWidth: 1200,
    innerHeight: 800,
    // window-level listeners — 'blur' (drag teardown) and 'resize' (RW._lblClampPanel).
    addEventListener(type, fn){ (winListeners[type] = winListeners[type] || []).push(fn); },
    removeEventListener(type, fn){
      const arr = winListeners[type]; if (!arr) return;
      const i = arr.indexOf(fn); if (i !== -1) arr.splice(i, 1);
    },
    _fire(type, props){
      const evt = Object.assign({ type }, props || {});
      (winListeners[type] || []).slice().forEach((fn) => fn(evt));
      return evt;
    },
  };

  return { win, doc: documentStub, byId: (id) => registry.get(id) || null };
}

function loadModule(win, extraGlobals){
  const src = fs.readFileSync(path.join(__dirname, 'rw_labelmgr.js'), 'utf8');
  const sandbox = Object.assign({
    window: win,
    document: win.document,
    annotationState: win.annotationState,
    editLabelCode: win.editLabelCode,
    Event: global.Event || function(type, opts){ this.type = type; this.bubbles = !!(opts && opts.bubbles); },
    setTimeout,
  }, extraGlobals || {});
  const fn = new Function(...Object.keys(sandbox), src + '\n//# sourceURL=rw_labelmgr.js');
  fn(...Object.values(sandbox));
  return win.__RW;
}

// Prepares a window for loadModule() — no pre-built #rw-panel/#rw-list, no pre-seeded __RW.
// rw_labelmgr.js is now fully self-contained (own window.__RW bootstrap, own #rw-lbl-panel — see
// its own "own floating window" comment for why), so nothing here needs to simulate a separate
// core/bootstrap file's contract anymore. Name kept for the ~150 existing call sites; the body
// now only wires up ancillary window plumbing other code paths still rely on.
function seedCore(win){
  win.window = win; // some code paths read window.__RW explicitly
  win.document.defaultView = win;
  global.window = win; // module reads bare `window` too, but sandbox already injects it directly
  return win;
}

function makeLabel(id, code, description, extra){
  return Object.assign({ id, code, description }, extra || {});
}

function makeAnnotation(id, labels, extra){
  return Object.assign({ id, labels: labels || [] }, extra || {});
}

// Fakes the real window.session bridge that RW._lblAttachOne / RW._lblDetachOne call into —
// see CLAUDE.md's "annotation-label attach" investigation round. Live-confirmed properties:
// syncAnnLabelData, syncAnnotationData, renderAnnotations (all functions), editHistory (an
// object with .push), modifiedAnnotations (a real Set), and state === win.annotationState by
// identity. This stub validates RW's OWN driving logic (finds the annotation, pushes the ref,
// calls these exact primitives, builds the history entry, marks modified) — it does not
// reimplement the host's real syncAnnLabelData/syncAnnotationData bodies, since those aren't
// what this add-on's own correctness depends on; it depends on calling them.
function makeFakeSessionBridge(win){
  win.session = {
    state: win.annotationState,
    syncAnnLabelData(ann){
      win._syncAnnLabelDataCalls = (win._syncAnnLabelDataCalls || 0) + 1;
      if (ann && ann._data) ann._data.label_ids = (ann.labels || []).map((l) => String(l.id));
    },
    syncAnnotationData(ann){
      win._syncAnnotationDataCalls = (win._syncAnnotationDataCalls || 0) + 1;
    },
    renderAnnotations(){
      win._renderCount = (win._renderCount || 0) + 1;
    },
    editHistory: { log: [], push(entry){ this.log.push(entry); } },
    modifiedAnnotations: new Set(),
  };
  return win.session;
}

// Builds a fake host: annotationState.labels + a label-modal DOM stand-in (title/code/
// description/submit-btn) + editLabelCode + the submit button's click listener that mutates
// the catalog exactly like the real handleLabelCreate's edit branch does. This validates
// RW._lblCommitOne's OWN driving logic (calls editLabelCode, sets fields, dispatches events,
// checks the title gate, clicks submit) without reimplementing the host's real closure-private
// function — see CLAUDE.md's live investigation for why that function can't be reproduced here.
function makeFakeHost(win, labels, opts){
  opts = opts || {};
  win.annotationState = { labels };
  win._submitLog = [];
  win._inputEventCount = 0;

  if (!opts.omitModalDom){
    const title = win.document.createElement('div'); title.id = 'label-modal-title'; title.textContent = 'Create New Label';
    win.document.body.appendChild(title);
    if (!opts.omitFields){
      const codeInp = win.document.createElement('input'); codeInp.id = 'label-code';
      codeInp.addEventListener('input', () => { win._inputEventCount++; });
      win.document.body.appendChild(codeInp);
      const descInp = win.document.createElement('textarea'); descInp.id = 'label-description';
      descInp.addEventListener('input', () => { win._inputEventCount++; });
      win.document.body.appendChild(descInp);
    }
    const submitBtn = win.document.createElement('button'); submitBtn.id = 'label-submit-btn';
    win.document.body.appendChild(submitBtn);
  }

  let editingId = null;
  win.editLabelCode = function(labelId){
    const label = win.annotationState.labels.find((l) => String(l.id) === String(labelId));
    if (!label || label._deleted) return;
    editingId = labelId;
    const titleEl = win.document.getElementById('label-modal-title');
    const codeInp = win.document.getElementById('label-code');
    const descInp = win.document.getElementById('label-description');
    if (titleEl) titleEl.textContent = 'Edit Label';
    if (codeInp) codeInp.value = label.code || '';
    if (descInp) descInp.value = label.description || '';
  };

  const submitBtn = win.document.getElementById('label-submit-btn');
  if (submitBtn){
    submitBtn.addEventListener('click', () => {
      if (editingId == null) return;
      const label = win.annotationState.labels.find((l) => String(l.id) === String(editingId));
      const newCode = win.document.getElementById('label-code').value;
      const newDesc = win.document.getElementById('label-description').value;
      label.code = newCode;
      label.description = newDesc;
      win._submitLog.push({ labelId: label.id, code: newCode, description: newDesc });
      const titleEl = win.document.getElementById('label-modal-title');
      if (titleEl) titleEl.textContent = 'Create New Label';
      editingId = null;
    });
  }

  return win;
}

/* ---------- async test runner ---------- */

async function main(){

  /* ===== 1. RW._lblGroups — grouping, _deleted filter, sort order ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [
      makeLabel('a', 'W1', 'first'),
      makeLabel('b', 'W1', 'second'),
      makeLabel('c', 'W1', 'third'),
      makeLabel('d', 'X2', 'lone'),
      makeLabel('e', 'D3', 'deleted one', { _deleted: true }),
    ] };
    const RW = loadModule(win);
    const groups = RW._lblGroups();
    ok(groups.length === 2, '1a: two groups (deleted entry excluded)');
    ok(groups[0].code === 'W1' && groups[0].count === 3, '1b: W1 group has 3 entries, sorted first');
    ok(groups[1].code === 'X2' && groups[1].count === 1, '1c: X2 group has 1 entry');
    ok(!groups.some((g) => g.code === 'D3'), '1d: soft-deleted label never forms its own group');

    // distinctDescriptionCount + the group-list row text it feeds — a group of same-code
    // entries carrying genuinely different descriptions used to be indistinguishable, at the
    // list level, from one where every entry says the same thing.
    ok(groups[0].distinctDescriptionCount === 3, '1e: W1\'s 3 entries have 3 distinct descriptions ("first"/"second"/"third")');
    ok(groups[1].distinctDescriptionCount === 1, '1f: a single-entry group trivially has 1 distinct description');
    ok(RW._lblGroupRowText(groups[0]) === 'W1  (3 labels, 3 descriptions)', '1g: row text surfaces the mixed-description case');
    ok(RW._lblGroupRowText(groups[1]) === 'X2  (1 label)', '1h: a single-entry group\'s row omits the description count entirely (nothing to distinguish)');
  }
  {
    // Fresh window+module — loadModule() closes over annotationState at load time, so this
    // needs its own pair rather than reassigning win.annotationState on the one above.
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [
      makeLabel('a', 'MW1', 'same text'),
      makeLabel('b', 'MW1', 'same text'),
      makeLabel('c', 'MW1', ' same text '), // whitespace-only difference — still counts as the same
      makeLabel('d', 'MW1', ''),
      makeLabel('e', 'MW1', null), // no description at all — treated the same as ''
    ] };
    const RW = loadModule(win);
    const uniformGroups = RW._lblGroups();
    ok(uniformGroups[0].distinctDescriptionCount === 2, '1i: trimmed-equal descriptions collapse to one; a genuinely empty/absent description is its own distinct value');
    ok(RW._lblGroupRowText(uniformGroups[0]) === 'MW1  (5 labels, 2 descriptions)', '1j: row text for a mostly-uniform group with one real outlier');
  }

  /* ===== 2. RW._lblBuildFindMatcher / RW._lblApplyReplace ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [] };
    const RW = loadModule(win);

    const m1 = RW._lblBuildFindMatcher('STUD', { caseSensitive: false });
    ok(!m1.error, '2a: literal matcher builds without error');
    ok(RW._lblApplyReplace('2x4 stud wall', m1, 'X').matched, '2b: case-insensitive literal match');

    const m2 = RW._lblBuildFindMatcher('STUD', { caseSensitive: true });
    ok(!RW._lblApplyReplace('2x4 stud wall', m2, 'X').matched, '2c: case-sensitive literal does not match lowercase');
    ok(RW._lblApplyReplace('2x4 STUD wall', m2, 'X').matched, '2d: case-sensitive literal matches exact case');

    const m3 = RW._lblBuildFindMatcher('cat', { wholeWord: true, caseSensitive: false });
    ok(!RW._lblApplyReplace('concatenate', m3, 'X').matched, '2e: whole-word guard rejects a substring match');
    ok(RW._lblApplyReplace('a cat sat', m3, 'X').matched, '2f: whole-word guard accepts a real word match');

    const m4 = RW._lblBuildFindMatcher('\\d+', { regex: true, caseSensitive: true });
    ok(RW._lblApplyReplace('R-30', m4, 'N').result === 'R-N', '2g: regex mode compiles and replaces');

    const m5 = RW._lblBuildFindMatcher('[', { regex: true });
    ok(!!m5.error, '2h: an invalid regex reports an error object, never throws');

    const m6 = RW._lblBuildFindMatcher('.', { regex: false, caseSensitive: true });
    ok(RW._lblApplyReplace('a.b', m6, 'X').result === 'aXb' && !RW._lblApplyReplace('aXb', m6, 'X').result.includes('..'), '2i: literal mode escapes regex metacharacters');

    // Reusing one compiled global-flag matcher across many calls must not leak lastIndex state.
    const m7 = RW._lblBuildFindMatcher('a', { caseSensitive: true });
    const r1 = RW._lblApplyReplace('a', m7, 'X');
    const r2 = RW._lblApplyReplace('a', m7, 'X');
    ok(r1.matched && r2.matched, '2j: a reused global matcher matches independently on every call');
  }

  /* ===== 3. RW._lblComputeProposals ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [] };
    const RW = loadModule(win);
    const entries = [
      makeLabel('a', 'W1', 'first note'),
      makeLabel('b', 'W1', 'second note'),
      makeLabel('c', 'W1', 'nothing relevant here'),
    ];

    const setProps = RW._lblComputeProposals(entries, 'set', { setCode: false, setDescription: true, newDescription: 'ALL SAME' });
    ok(setProps.every((p) => p.after.description === 'ALL SAME' && p.matched && p.changed), '3a: whole-field set overwrites every entry');
    ok(setProps.every((p) => p.after.code === p.before.code), '3b: whole-field set leaves code untouched when setCode is false');

    const matcher = RW._lblBuildFindMatcher('note', { caseSensitive: false }).re ? RW._lblBuildFindMatcher('note', { caseSensitive: false }) : null;
    const repProps = RW._lblComputeProposals(entries, 'replace', { matcher, replace: 'annotation' });
    ok(repProps[0].matched && repProps[0].changed && repProps[0].after.description === 'first annotation', '3c: replace mode matches and rewrites entry 1');
    ok(repProps[2].matched === false && repProps[2].changed === false, '3d: replace mode marks a non-matching entry as skipped, not force-changed');

    const noopProps = RW._lblComputeProposals([makeLabel('z', 'W1', 'same')], 'set', { setCode: false, setDescription: true, newDescription: 'same' });
    ok(noopProps[0].matched && !noopProps[0].changed, '3e: setting a field to its own current value is matched but not "changed"');
  }

  /* ===== 4. Panel building (DOM-driven) ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [
      makeLabel('a', 'W1', 'x'), makeLabel('b', 'W1', 'y'), makeLabel('c', 'W1', 'z'),
      makeLabel('d', 'X2', 'lone'),
    ] };
    const RW = loadModule(win);
    ok(!!win.document.getElementById('rw-lbl-root'), '4a: panel root is built on load');
    ok(!!win.document.getElementById('rw-lbl-group-list'), '4b: group list container exists');
    RW._lblBuildPanel();
    ok(win.document.body._children.filter((c) => c.id === 'rw-lbl-panel').length === 1, '4c: RW._lblBuildPanel is idempotent (safe to call twice, no duplicate root)');

    // The panel is this add-on's own top-level window, built by this file itself (not a
    // separately-loaded core module) and given an explicit fixed position outright — no
    // "static position" fallback risk (a real host page confirmed one landing fully off-screen
    // when nothing ever set an explicit offset) since nothing else can ever have gotten there first.
    const panel = win.document.getElementById('rw-lbl-panel');
    ok(!!panel && panel._parent === win.document.body, '4g0: the panel is its own top-level element, appended directly to document.body');
    ok(!!panel.style.top && !!panel.style.right, '4g: the panel is given an explicit fixed position rather than being left to fall back to its static position');

    // X2 has only 1 entry (<= default RW._lblMinGroupSize of 2) — hidden until "show singles".
    const groupList = win.document.getElementById('rw-lbl-group-list');
    const rowTexts = () => groupList._children.map((c) => c.innerText);
    ok(rowTexts().some((t) => t.indexOf('W1') === 0), '4d: W1 (count 3) is listed by default');
    ok(!rowTexts().some((t) => t.indexOf('X2') === 0), '4e: X2 (count 1) is hidden by default');
    ok(rowTexts().some((t) => t === 'W1  (3 labels, 3 descriptions)'), '4h: the group row shows the distinct-description count, not just the entry count');
    const showSingles = win.document.getElementById('rw-lbl-show-singles');
    showSingles.checked = true;
    showSingles._fire('change', {});
    ok(rowTexts().some((t) => t.indexOf('X2') === 0), '4f: checking "show singles" reveals the X2 group');
  }

  /* ===== 5. Opening a group: rows, select all/none ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [ makeLabel('a', 'W1', 'first'), makeLabel('b', 'W1', 'second') ] };
    const RW = loadModule(win);
    RW._lblOpenGroup('W1');
    ok(RW._lblSelectedIds.has('a') && RW._lblSelectedIds.has('b'), '5a: opening a group selects every entry by default');

    win.document.getElementById('rw-lbl-select-none')._fire('click', {});
    ok(RW._lblSelectedIds.size === 0, '5b: "None" clears the selection set');
    ok(win.document.getElementById('rw-lbl-row-a').checked === false, '5c: "None" also unchecks the row checkboxes');

    win.document.getElementById('rw-lbl-select-all')._fire('click', {});
    ok(RW._lblSelectedIds.size === 2, '5d: "All" reselects every entry');

    // Unchecking one row's checkbox directly updates the selection set via its real listener.
    const rowA = win.document.getElementById('rw-lbl-row-a');
    rowA.checked = false;
    rowA._fire('change', { target: rowA });
    ok(!RW._lblSelectedIds.has('a') && RW._lblSelectedIds.has('b'), '5e: unchecking one row removes only that label from the selection');
  }

  /* ===== 6. Preview across all three modes ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [
      makeLabel('a', 'W1', 'concrete wall, 8 inch'),
      makeLabel('b', 'W1', 'concrete wall, 6 inch'),
      makeLabel('c', 'W1', 'unrelated text'),
    ] };
    const RW = loadModule(win);
    const group = RW._lblGroups()[0];

    // mode: set
    RW._lblOpenGroup('W1');
    win.document.getElementById('rw-lbl-mode').value = 'set';
    win.document.getElementById('rw-lbl-set-desc-on').checked = true;
    win.document.getElementById('rw-lbl-set-desc').value = 'REPLACED';
    RW._lblRunPreview(group);
    ok(RW._lastProposalsAllMatch = RW._lblLastProposals.every((p) => p.after.description === 'REPLACED'), '6a: whole-field set mode proposes the same value for every selected entry');

    // mode: replace
    win.document.getElementById('rw-lbl-mode').value = 'replace';
    win.document.getElementById('rw-lbl-find').value = 'concrete wall';
    win.document.getElementById('rw-lbl-replace').value = 'concrete panel';
    RW._lblRunPreview(group);
    ok(RW._lblLastProposals[0].after.description === 'concrete panel, 8 inch', '6b: find & replace mode rewrites a matching entry');
    ok(RW._lblLastProposals[2].matched === false, '6c: find & replace mode marks the non-matching entry as skipped');

    // mode: template (select-in-one, apply-to-all)
    win.document.getElementById('rw-lbl-mode').value = 'template';
    const templateText = win.document.getElementById('rw-lbl-template-text');
    templateText.value = 'concrete wall, 8 inch';
    templateText.selectionStart = 9; templateText.selectionEnd = 14; // "wall,"
    win.document.getElementById('rw-lbl-template-replacement').value = 'panel,';
    RW._lblRunPreview(group);
    ok(RW._lblLastProposals[0].after.description === 'concrete panel, 8 inch', '6d: template mode replaces the selected substring in the template entry');
    ok(RW._lblLastProposals[1].after.description === 'concrete panel, 6 inch', '6e: template mode applies the same substring edit to every other matching entry');
    ok(RW._lblLastProposals[2].matched === false, '6f: template mode skips an entry that never contained the selected substring');

    // template mode with no selection reports a status rather than throwing
    templateText.selectionStart = 3; templateText.selectionEnd = 3;
    RW._lblRunPreview(group);
    ok(win.document.getElementById('rw-lbl-status').innerText.indexOf('select a run of text') !== -1, '6g: an empty template selection reports a clear status message');
  }

  /* ===== 7. Preview rendering + apply respects per-row opt-out ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [ makeLabel('a', 'W1', 'aa'), makeLabel('b', 'W1', 'bb') ] };
    makeFakeHost(win, win.annotationState.labels);
    const RW = loadModule(win);
    RW._lblCommitAbort = false;
    RW._lblOpenGroup('W1');
    const group = RW._lblGroups()[0];
    win.document.getElementById('rw-lbl-mode').value = 'set';
    win.document.getElementById('rw-lbl-set-desc-on').checked = true;
    win.document.getElementById('rw-lbl-set-desc').value = 'NEW';
    RW._lblRunPreview(group);

    ok(!!win.document.getElementById('rw-lbl-apply-a') && !!win.document.getElementById('rw-lbl-apply-b'), '7a: a checked-by-default apply checkbox is rendered per changed row');

    // Opt out of label "b" before applying.
    win.document.getElementById('rw-lbl-apply-b').checked = false;
    RW._lblRunApply();
    await new Promise((r) => setTimeout(r, 50));
    ok(win.annotationState.labels.find((l) => l.id === 'a').description === 'NEW', '7b: the still-checked row was committed');
    ok(win.annotationState.labels.find((l) => l.id === 'b').description === 'bb', '7c: the opted-out row was left untouched');
    ok(win._inputEventCount > 0, '7d: committing dispatches real input events on the host fields');
  }

  /* ===== 8. RW._lblCommitOne — every status path ===== */
  {
    // ok path
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'W1', 'old') ] };
      makeFakeHost(win, win.annotationState.labels);
      const RW = loadModule(win);
      const result = await RW._lblCommitOne('a', 'W1', 'new text');
      ok(result === 'ok', '8a: a normal commit returns "ok"');
      ok(win.annotationState.labels[0].description === 'new text', '8b: the catalog entry is genuinely updated through the driven form');
      ok(win._submitLog.length === 1 && win._submitLog[0].labelId === 'a', '8c: exactly one submit was recorded');
    }
    // not-found path (label id doesn't exist, but modal DOM does)
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'W1', 'old') ] };
      makeFakeHost(win, win.annotationState.labels);
      const RW = loadModule(win);
      const result = await RW._lblCommitOne('missing-id', 'W1', 'x');
      ok(result === 'not-found', '8d: a nonexistent label id reports "not-found", not a crash');
    }
    // no-modal path (editLabelCode not even defined)
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'W1', 'old') ] };
      makeFakeHost(win, win.annotationState.labels);
      delete win.editLabelCode;
      const RW = loadModule(win);
      const result = await RW._lblCommitOne('a', 'W1', 'x');
      ok(result === 'no-modal', '8e: a missing editLabelCode global reports "no-modal"');
    }
    // no-modal-dom path (modal DOM never created this session — the lazy-creation edge case)
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'W1', 'old') ] };
      makeFakeHost(win, win.annotationState.labels, { omitModalDom: true });
      win.editLabelCode = function(){}; // a real global, just no DOM behind it yet
      const RW = loadModule(win);
      const result = await RW._lblCommitOne('a', 'W1', 'x');
      ok(result === 'no-modal-dom', '8f: an absent #label-modal-title reports "no-modal-dom", distinct from "not-found"');
    }
    // no-fields path (title exists, but the code/description inputs don't)
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'W1', 'old') ] };
      makeFakeHost(win, win.annotationState.labels, { omitFields: true });
      const RW = loadModule(win);
      const result = await RW._lblCommitOne('a', 'W1', 'x');
      ok(result === 'no-fields', '8g: missing #label-code/#label-description reports "no-fields"');
    }
  }

  /* ===== 9. RW.lblCommitBatch — sequential commit, undo stack, abort, guard ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [
      makeLabel('a', 'W1', 'a-old'), makeLabel('b', 'W1', 'b-old'), makeLabel('c', 'W1', 'c-old'),
    ] };
    makeFakeHost(win, win.annotationState.labels);
    const RW = loadModule(win);

    const r = await RW.lblCommitBatch([
      { labelId: 'a', code: 'W1', description: 'a-new' },
      { labelId: 'b', code: 'W1', description: 'b-new' },
      { labelId: 'c', code: 'W1', description: 'c-new' },
    ]);
    ok(r.done === 3 && r.failed === 0, '9a: a clean 3-item batch reports 3 done, 0 failed');
    ok(win._submitLog.map((s) => s.labelId).join(',') === 'a,b,c', '9b: commits happen in the given order, one at a time');
    ok(RW._lblUndoStack.length === 1 && RW._lblUndoStack[0].items.length === 3, '9c: exactly one undo batch is recorded, with all 3 items');

    await RW.undoLastLabelBatch();
    ok(win.annotationState.labels.every((l) => l.description.endsWith('-old')), '9d: undo restores every label\'s prior description');
    ok(RW._lblUndoStack.length === 0, '9e: undo pops the batch off the stack');

    await RW.undoLastLabelBatch();
    ok(win.document.getElementById('rw-lbl-status').innerText === 'nothing to undo', '9f: undoing an empty stack reports a clear status, not a crash');
  }

  // Partial failure: one item's label doesn't exist.
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [ makeLabel('a', 'W1', 'a-old'), makeLabel('c', 'W1', 'c-old') ] };
    makeFakeHost(win, win.annotationState.labels);
    const RW = loadModule(win);
    const r = await RW.lblCommitBatch([
      { labelId: 'a', code: 'W1', description: 'a-new' },
      { labelId: 'missing', code: 'W1', description: 'x' },
      { labelId: 'c', code: 'W1', description: 'c-new' },
    ]);
    ok(r.done === 2 && r.failed === 1, '9g: a batch with one missing label still commits the other two');
    ok(RW._lblUndoStack[0].items.length === 2, '9h: only the successful commits are recorded for undo');
  }

  // Abort mid-batch.
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [
      makeLabel('a', 'W1', '1'), makeLabel('b', 'W1', '2'), makeLabel('c', 'W1', '3'), makeLabel('d', 'W1', '4'),
    ] };
    makeFakeHost(win, win.annotationState.labels);
    const RW = loadModule(win);
    RW._lblSubmitDelayMs = 5;
    const p = RW.lblCommitBatch([
      { labelId: 'a', code: 'W1', description: 'x' }, { labelId: 'b', code: 'W1', description: 'x' },
      { labelId: 'c', code: 'W1', description: 'x' }, { labelId: 'd', code: 'W1', description: 'x' },
    ]);
    await new Promise((r) => setTimeout(r, 3));
    RW._lblCommitAbort = true;
    const r = await p;
    ok(r.done < 4, '9i: setting the abort flag mid-batch stops before every item runs');
  }

  // Concurrency guard: a second batch call while one is already running is refused.
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = { labels: [ makeLabel('a', 'W1', '1'), makeLabel('b', 'W1', '2') ] };
    makeFakeHost(win, win.annotationState.labels);
    const RW = loadModule(win);
    RW._lblSubmitDelayMs = 20;
    const p1 = RW.lblCommitBatch([{ labelId: 'a', code: 'W1', description: 'x' }]);
    const r2 = await RW.lblCommitBatch([{ labelId: 'b', code: 'W1', description: 'y' }]);
    ok(r2 === undefined, '9j: a concurrent batch call is refused while one is already running');
    await p1;
    ok(win.annotationState.labels.find((l) => l.id === 'b').description === '2', '9k: the refused batch never touched its target label');
  }

  /* ===== 10. Panel styling, collapse, and dragging ===== */
  {
    // Style injection.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const styleTag = win.document.getElementById('rw-lbl-style');
      ok(!!styleTag, '10a: a <style> tag is injected on load');
      ok(win.document.head._children.indexOf(styleTag) !== -1, '10b: the style tag lands in document.head');
      ok(styleTag.textContent.indexOf('#rw-lbl-panel') !== -1 && styleTag.textContent.indexOf('background:#000') !== -1,
        '10c: the stylesheet targets #rw-lbl-panel fields with a dark background');
      RW._lblBuildPanel(); // idempotent re-call
      ok(win.document.head._children.filter((c) => c.id === 'rw-lbl-style').length === 1,
        '10d: re-running RW._lblBuildPanel never duplicates the style tag');
    }

    // Header presence/shape — no ownership guards anymore (own panel, nothing else can own it).
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const header = win.document.getElementById('rw-lbl-header');
      ok(!!header, '10e: a header strip is inserted');
      ok(panel.firstChild === header, '10f: the header is the panel\'s first child');
      ok(header.style.cssText.indexOf('cursor:move') !== -1, '10g: the header is styled as a grab handle');
    }

    // Collapse/expand: the caret toggles #rw-lbl-body's visibility and its own glyph/title.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const body = win.document.getElementById('rw-lbl-body');
      const caret = win.document.getElementById('rw-lbl-collapse');
      ok(RW._lblPanelExpanded === true, '10h: the panel starts expanded');
      ok(body.style.display !== 'none', '10i: the body is visible by default');
      caret._fire('click', {});
      ok(RW._lblPanelExpanded === false, '10j: clicking the caret collapses the panel');
      ok(body.style.display === 'none', '10k: collapsing hides #rw-lbl-body');
      ok(caret.innerHTML === '&#9654;', '10l: the caret glyph flips to the collapsed (▶) form');
      caret._fire('click', {});
      ok(RW._lblPanelExpanded === true && body.style.display !== 'none' && caret.innerHTML === '&#9660;',
        '10m: clicking the caret again re-expands, restoring the body and the ▼ glyph');
      RW._lblSetPanelExpanded(false);
      ok(RW._lblPanelExpanded === false && body.style.display === 'none',
        '10n: RW._lblSetPanelExpanded is callable directly, not only via the caret click');
    }

    // Clicking the caret (a plain press+release, no movement) must never be treated as a drag,
    // even though it sits inside the same draggable header strip.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const caret = win.document.getElementById('rw-lbl-collapse');
      panel.getBoundingClientRect = () => ({ left: 500, top: 100, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 10, clientY: 10, button: 0, target: caret, pointerId: 50 });
      win.document._fire('pointerup', { clientX: 10, clientY: 10 });
      caret._fire('click', {});
      ok(RW._lblPanelUserMoved === false, '10o: a click on the caret is never treated as a drag');
      ok(!panel.style.left, '10p: the panel never moves from a click on the caret');
      ok(RW._lblPanelExpanded === false, '10q: the caret\'s own click handler still fires normally alongside the header\'s drag-arming');
    }

    // Sub-threshold press+release is a click, never a drag.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const header = win.document.getElementById('rw-lbl-header');
      panel.getBoundingClientRect = () => ({ left: 500, top: 100, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 10, clientY: 10, button: 0, target: header, pointerId: 1 });
      win.document._fire('pointermove', { clientX: 11, clientY: 11, buttons: 1 }); // dx+dy=2, threshold is 3
      win.document._fire('pointerup', { clientX: 11, clientY: 11 });
      ok(RW._lblPanelUserMoved === false, '10r: a sub-threshold press+release is never treated as a drag');
      ok(!panel.style.left, '10s: the panel\'s position is never touched by a sub-threshold press');
    }

    // A press outside the header (e.g. on #rw-lbl-group-list) never starts a drag.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const groupList = win.document.getElementById('rw-lbl-group-list');
      panel.getBoundingClientRect = () => ({ left: 500, top: 100, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 10, clientY: 10, button: 0, target: groupList, pointerId: 2 });
      win.document._fire('pointermove', { clientX: 400, clientY: 400, buttons: 1 });
      win.document._fire('pointerup', { clientX: 400, clientY: 400 });
      ok(RW._lblPanelUserMoved === false, '10t: pressing on #rw-lbl-group-list (not the header) never starts a drag');
      ok(!panel.style.left, '10u: the panel never moves from a press outside the header');
    }

    // A real drag past the threshold converts right-anchoring to left/top and moves by the delta.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const header = win.document.getElementById('rw-lbl-header');
      panel.style.right = '12px'; panel.style.top = '12px'; // the real starting anchor from ensurePanel()
      panel.getBoundingClientRect = () => ({ left: 500, top: 100, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 550, clientY: 120, button: 0, target: header, pointerId: 3 });
      win.document._fire('pointermove', { clientX: 560, clientY: 130, buttons: 1 }); // dx=10, dy=10
      ok(panel.style.left === '510px' && panel.style.top === '110px' && panel.style.right === 'auto',
        '10v: crossing the drag threshold converts right-anchoring to left/top and moves by the pointer delta');
      win.document._fire('pointerup', { clientX: 560, clientY: 130 });
      ok(RW._lblPanelUserMoved === true, '10w: releasing after a real drag marks the panel as user-moved');
    }

    // Clamping at both extremes of the viewport.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const header = win.document.getElementById('rw-lbl-header');
      panel.getBoundingClientRect = () => ({ left: 10, top: 10, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 0, clientY: 0, button: 0, target: header, pointerId: 4 });
      win.document._fire('pointermove', { clientX: 5000, clientY: 5000, buttons: 1 });
      // innerWidth 1200, innerHeight 800 (stub defaults) -> maxLeft 900, maxTop 600.
      ok(panel.style.left === '900px' && panel.style.top === '600px', '10x: dragging far past the bottom-right clamps to the viewport edge');
      win.document._fire('pointerup', { clientX: 5000, clientY: 5000 });
    }
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const header = win.document.getElementById('rw-lbl-header');
      panel.getBoundingClientRect = () => ({ left: 500, top: 500, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 0, clientY: 0, button: 0, target: header, pointerId: 5 });
      win.document._fire('pointermove', { clientX: -5000, clientY: -5000, buttons: 1 });
      ok(panel.style.left === '0px' && panel.style.top === '0px', '10y: dragging far past the top-left clamps to the viewport edge');
      win.document._fire('pointerup', { clientX: -5000, clientY: -5000 });
    }

    // Every teardown path really ends the drag — a further move afterward is ignored, not
    // merely visually settled.
    function startRealDrag(win, panel, header, pointerId){
      panel.getBoundingClientRect = () => ({ left: 100, top: 100, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 0, clientY: 0, button: 0, target: header, pointerId });
      win.document._fire('pointermove', { clientX: 20, clientY: 20, buttons: 1 }); // real drag: left=120, top=120
    }
    const teardowns = [
      { name: 'pointerup', fire: (win) => win.document._fire('pointerup', { clientX: 20, clientY: 20 }) },
      { name: 'pointercancel', fire: (win) => win.document._fire('pointercancel', { clientX: 20, clientY: 20 }) },
      { name: 'lostpointercapture', fire: (win) => win.document.getElementById('rw-lbl-header')._fire('lostpointercapture', {}) },
      { name: 'window blur', fire: (win) => win._fire('blur', {}) },
      { name: 'buttons cleared mid-drag', fire: (win) => win.document._fire('pointermove', { clientX: 30, clientY: 30, buttons: 0 }) },
    ];
    teardowns.forEach((t, i) => {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const header = win.document.getElementById('rw-lbl-header');
      startRealDrag(win, panel, header, 100 + i);
      t.fire(win);
      const settledLeft = panel.style.left;
      win.document._fire('pointermove', { clientX: 900, clientY: 900, buttons: 1 });
      ok(panel.style.left === settledLeft, '10z-' + t.name + ': a move after ' + t.name + ' is ignored, drag stays ended');
    });

    // The subordinate disable flag turns the whole feature off.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      RW._lblPanelDrag = false;
      const panel = win.document.getElementById('rw-lbl-panel');
      const header = win.document.getElementById('rw-lbl-header');
      panel.getBoundingClientRect = () => ({ left: 500, top: 100, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 0, clientY: 0, button: 0, target: header, pointerId: 6 });
      win.document._fire('pointermove', { clientX: 200, clientY: 200, buttons: 1 });
      win.document._fire('pointerup', { clientX: 200, clientY: 200 });
      ok(!panel.style.left && RW._lblPanelUserMoved === false, '10aa: RW._lblPanelDrag = false disables dragging entirely');
    }

    // RW._lblResetPanel() restores the default top-right anchor.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const header = win.document.getElementById('rw-lbl-header');
      panel.getBoundingClientRect = () => ({ left: 500, top: 100, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 0, clientY: 0, button: 0, target: header, pointerId: 7 });
      win.document._fire('pointermove', { clientX: 30, clientY: 30, buttons: 1 });
      win.document._fire('pointerup', { clientX: 30, clientY: 30 });
      ok(RW._lblPanelUserMoved === true, 'precondition: panel was dragged before reset');
      RW._lblResetPanel();
      ok(RW._lblPanelUserMoved === false && panel.style.top === '12px' && panel.style.right === '12px',
        '10ab: RW._lblResetPanel() clears the moved flag and re-pins top-right');
    }

    // A window resize clamps a dragged (but not yet moved) panel back on-screen.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      const header = win.document.getElementById('rw-lbl-header');
      panel.getBoundingClientRect = () => ({ left: 500, top: 100, width: 300, height: 200 });
      panel._fire('pointerdown', { clientX: 0, clientY: 0, button: 0, target: header, pointerId: 8 });
      win.document._fire('pointermove', { clientX: 30, clientY: 30, buttons: 1 });
      win.document._fire('pointerup', { clientX: 30, clientY: 30 });
      // Simulate a shrunk viewport leaving the dragged panel off-screen.
      panel.getBoundingClientRect = () => ({ left: 1150, top: -50, width: 300, height: 200 });
      win._fire('resize', {});
      ok(panel.style.left === '900px' && panel.style.top === '0px',
        '10ac: a resize clamps a previously-dragged panel back fully on-screen');
    }

    // Resize never touches a panel that was never dragged (still on its default anchor).
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [] };
      const RW = loadModule(win);
      const panel = win.document.getElementById('rw-lbl-panel');
      win._fire('resize', {});
      ok(!panel.style.left, '10ad: resize never writes a pixel-left position onto a panel still on its default anchor');
    }
  }

  /* ===== 11. Stale-preview invalidation — the real live bug ===== */
  {
    // The literal reported scenario: Preview runs once under one setup ("set" mode overwriting
    // description to "test"), the fields are then reconfigured to a genuinely different setup
    // (Find & Replace, "code" -> "test") without clicking Preview again — Apply must refuse
    // rather than silently commit the first, no-longer-visible proposal.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'AN02', 'code number') ] };
      makeFakeHost(win, win.annotationState.labels);
      const RW = loadModule(win);
      RW._lblOpenGroup('AN02');
      const group = RW._lblGroups()[0];

      // First: "Whole-field set", description -> "test" (matches the observed committed value).
      win.document.getElementById('rw-lbl-mode').value = 'set';
      win.document.getElementById('rw-lbl-set-desc-on').checked = true;
      win.document.getElementById('rw-lbl-set-desc').value = 'test';
      RW._lblRunPreview(group);
      ok(RW._lblLastProposals[0].after.description === 'test', '11a: precondition — the first preview really does propose a whole-field overwrite to "test"');

      // Then: switch to Find & Replace and finalize different fields — via real events, the way
      // typing/selecting in a browser actually fires them — without ever clicking Preview again.
      win.document.getElementById('rw-lbl-mode')._fire('change', {});
      win.document.getElementById('rw-lbl-mode').value = 'replace';
      win.document.getElementById('rw-lbl-mode')._fire('change', {});
      win.document.getElementById('rw-lbl-find').value = 'code';
      win.document.getElementById('rw-lbl-find')._fire('input', {});
      win.document.getElementById('rw-lbl-replace').value = 'test';
      win.document.getElementById('rw-lbl-replace')._fire('input', {});
      win.document.getElementById('rw-lbl-opt-word').checked = true;
      win.document.getElementById('rw-lbl-opt-word')._fire('change', {});

      ok(RW._lblLastProposals === null, '11b: reconfiguring any field after Preview invalidates it — the stale "test" overwrite is gone');
      RW._lblRunApply();
      ok(win.document.getElementById('rw-lbl-status').innerText === 'run Preview first', '11c: Apply refuses to run on a stale/absent preview instead of committing it');
      ok(win.annotationState.labels[0].description === 'code number', '11d: the label is never touched — this is the load-bearing regression guard for the live bug');

      // Running Preview again now correctly proposes the partial replace, not a full overwrite.
      RW._lblRunPreview(group);
      ok(RW._lblLastProposals[0].after.description === 'test number', '11e: a fresh Preview under the finalized Find & Replace setup proposes the correct partial replace');
    }

    // Every other input that can desync a preview from what's on screen, one at a time.
    function freshPreview(){
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'W1', 'aa'), makeLabel('b', 'W1', 'bb') ] };
      const RW = loadModule(win);
      RW._lblOpenGroup('W1');
      const group = RW._lblGroups()[0];
      win.document.getElementById('rw-lbl-mode').value = 'set';
      win.document.getElementById('rw-lbl-set-desc-on').checked = true;
      win.document.getElementById('rw-lbl-set-desc').value = 'X';
      RW._lblRunPreview(group);
      ok(!!RW._lblLastProposals, 'precondition: a preview exists');
      return { win, RW };
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-row-b')._fire('change', { target: { checked: false } });
      ok(RW._lblLastProposals === null, '11f: unchecking a per-row selection checkbox invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-select-none')._fire('click', {});
      ok(RW._lblLastProposals === null, '11g: the "None" selection button invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-select-all')._fire('click', {});
      ok(RW._lblLastProposals === null, '11h: the "All" selection button invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-set-code-on')._fire('change', {});
      ok(RW._lblLastProposals === null, '11i: toggling "Set code" invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-set-code')._fire('input', {});
      ok(RW._lblLastProposals === null, '11j: editing the "Set code" text invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-set-desc')._fire('input', {});
      ok(RW._lblLastProposals === null, '11k: editing the "Set description" textarea invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-opt-case')._fire('change', {});
      ok(RW._lblLastProposals === null, '11l: toggling "case-sensitive" invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-opt-regex')._fire('change', {});
      ok(RW._lblLastProposals === null, '11m: toggling "regex" invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-template-select')._fire('change', {});
      ok(RW._lblLastProposals === null, '11n: changing the template label selector invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-template-text')._fire('input', {});
      ok(RW._lblLastProposals === null, '11o: editing the template text invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-template-text')._fire('select', {});
      ok(RW._lblLastProposals === null, '11p: changing the template box\'s own text selection invalidates the preview');
    }
    {
      const { win, RW } = freshPreview();
      win.document.getElementById('rw-lbl-template-replacement')._fire('input', {});
      ok(RW._lblLastProposals === null, '11q: editing the template replacement text invalidates the preview');
    }

    // Invalidating before any preview ever ran is a harmless no-op — it must not overwrite the
    // status line with "inputs changed" noise when there was nothing to invalidate.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'W1', 'aa'), makeLabel('b', 'W1', 'bb') ] };
      const RW = loadModule(win);
      RW._lblOpenGroup('W1');
      const statusBefore = win.document.getElementById('rw-lbl-status').innerText;
      win.document.getElementById('rw-lbl-find')._fire('input', {});
      ok(win.document.getElementById('rw-lbl-status').innerText === statusBefore, '11r: invalidating with no prior preview is a silent no-op');
    }

    // The preview list DOM is actually cleared, not just the data — otherwise a stale row stays
    // visibly checked while claiming (via status) that a fresh Preview is needed.
    {
      const { win, RW } = freshPreview();
      const list = win.document.getElementById('rw-lbl-preview-list');
      ok(list._children.length > 0, 'precondition: the preview list has rendered rows');
      win.document.getElementById('rw-lbl-find')._fire('input', {});
      ok(list._children.length === 0, '11s: invalidation also clears the rendered preview list, not only RW._lblLastProposals');
    }
  }

  /* ===== 12. RW._lblAnnotationsForCode / RW._lblComputeAttachPlan (pure) ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = {
      labels: [
        makeLabel('A1', 'D3-S5.01', 'first'),
        makeLabel('A2', 'D3-S5.01', 'second'),
        makeLabel('X9', 'D3-S5.01', 'deleted one', { _deleted: true }),
        makeLabel('B1', 'MW1', 'target label'),
      ],
      annotations: [
        makeAnnotation('ann1', [{ id: 'A1', code: 'D3-S5.01' }]),
        makeAnnotation('ann2', [{ id: 'A2', code: 'D3-S5.01' }]),
        makeAnnotation('ann3', [{ id: 'X9', code: 'D3-S5.01' }]),                                    // only via a deleted label
        makeAnnotation('ann4', [{ id: 'A1', code: 'D3-S5.01' }, { id: 'A2', code: 'D3-S5.01' }]),     // two refs, same code
        makeAnnotation('ann5', [{ id: 'B1', code: 'MW1' }]),                                          // unrelated code
        makeAnnotation('ann6', [{ id: 'A1', code: 'D3-S5.01' }], { _deleted: true }),                 // deleted annotation
      ],
    };
    const RW = loadModule(win);

    const entries = RW._lblAnnotationsForCode('D3-S5.01');
    const ids = entries.map((e) => e.annotationId).sort();
    ok(ids.join(',') === 'ann1,ann2,ann4', '12a: annotations found by code, excluding a ref-only-via-deleted-label match and a deleted annotation');

    const ann4Entry = entries.find((e) => e.annotationId === 'ann4');
    ok(ann4Entry.viaLabelIds.length === 2, '12b: an annotation carrying two same-code refs reports both');

    const filtered = RW._lblAnnotationsForCode('D3-S5.01', new Set(['A1']));
    ok(filtered.map((e) => e.annotationId).sort().join(',') === 'ann1,ann4', '12c: labelIdFilter narrows to annotations reachable via one of the given entry ids');

    const empty = RW._lblAnnotationsForCode('NOPE');
    ok(empty.length === 0, '12d: an unmatched code returns an empty array, not a crash');

    const plan = RW._lblComputeAttachPlan(entries, { id: 'B1', code: 'MW1' });
    ok(plan.every((p) => p.matched && p.changed), '12e: attach plan proposes adding the target to every annotation lacking it');

    const already = RW._lblComputeAttachPlan(
      [{ annotationId: 'ann5', annotation: win.annotationState.annotations.find((a) => a.id === 'ann5') }],
      { id: 'B1', code: 'MW1' }
    );
    ok(already[0].matched && !already[0].changed, '12f: an annotation already carrying the target label is matched but not changed');

    // A missing/non-array annotations key is tolerated, not a crash — mirrors RW._lblGroups'
    // own tolerance of a missing annotationState.labels.
    win.annotationState.annotations = undefined;
    ok(RW._lblAnnotationsForCode('D3-S5.01').length === 0, '12g: a missing annotationState.annotations is tolerated, returns []');
  }

  /* ===== 13. Attach mode — preview, apply via the window.session bridge, undo, cross-routing guard ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = {
      labels: [
        makeLabel('A1', 'D3-S5.01', 'first'),
        makeLabel('A2', 'D3-S5.01', 'second'),
        makeLabel('B1', 'MW1', 'target label'),
      ],
      annotations: [
        makeAnnotation('ann1', [{ id: 'A1', code: 'D3-S5.01' }]),
        makeAnnotation('ann2', [{ id: 'A2', code: 'D3-S5.01' }]),
        makeAnnotation('ann3', [{ id: 'A1', code: 'D3-S5.01' }, { id: 'B1', code: 'MW1' }]), // already has target
      ],
    };
    const RW = loadModule(win);
    RW._lblSubmitDelayMs = 5;
    const bridge = makeFakeSessionBridge(win);
    RW._lblOpenGroup('D3-S5.01');
    let group = RW._lblGroups().find((g) => g.code === 'D3-S5.01');

    win.document.getElementById('rw-lbl-mode').value = 'attach';
    win.document.getElementById('rw-lbl-attach-existing').value = 'B1';
    RW._lblRunPreview(group);

    ok(RW._lblLastProposalKind === 'attach', '13a: preview under attach mode is tagged with the attach kind');
    ok(!!win.document.getElementById('rw-lbl-annapply-ann1') && !!win.document.getElementById('rw-lbl-annapply-ann2'), '13b: a checked-by-default checkbox is rendered for each annotation lacking the target label');
    ok(!win.document.getElementById('rw-lbl-annapply-ann3'), '13c: an annotation already carrying the target label gets no checkbox (nothing to opt into)');

    // Opt annotation 2 out before applying.
    win.document.getElementById('rw-lbl-annapply-ann2').checked = false;
    RW._lblRunApply();
    await new Promise((r) => setTimeout(r, 30));

    const ann1 = win.annotationState.annotations.find((a) => a.id === 'ann1');
    const ann2 = win.annotationState.annotations.find((a) => a.id === 'ann2');
    ok(ann1.labels.some((l) => l.id === 'B1'), '13d: the still-checked annotation gets the target label attached');
    ok(!ann2.labels.some((l) => l.id === 'B1'), '13e: the opted-out annotation is left untouched');
    ok(bridge.modifiedAnnotations.has('ann1') && !bridge.modifiedAnnotations.has('ann2'), '13f: only the actually-attached annotation is marked modified via the real bridge');
    ok(bridge.editHistory.log.some((e) => e.type === 'assign_label' && e.targetId === 'ann1'), '13g: a real assign_label history entry is pushed through window.session.editHistory');
    ok(win._renderCount > 0, '13h: window.session.renderAnnotations is called after the batch');

    ok(RW._lblUndoStack[RW._lblUndoStack.length - 1].kind === 'attach', '13i: the undo stack records this as an attach-kind batch');
    await RW.undoLastLabelBatch();
    ok(!ann1.labels.some((l) => l.id === 'B1'), '13j: undo detaches exactly what was attached');
    ok(ann1.labels.some((l) => l.id === 'A1'), "13k: undo leaves the annotation's other, pre-existing labels alone");

    // Cross-routing guard: an attach preview must never be fed to RW.lblCommitBatch.
    RW._lblOpenGroup('D3-S5.01');
    group = RW._lblGroups().find((g) => g.code === 'D3-S5.01');
    win.document.getElementById('rw-lbl-mode').value = 'attach';
    win.document.getElementById('rw-lbl-attach-existing').value = 'B1';
    RW._lblRunPreview(group);
    let attachBatchCalled = false, commitBatchCalled = false;
    const realAttachBatch = RW.lblAttachBatch, realCommitBatch = RW.lblCommitBatch;
    RW.lblAttachBatch = async (items) => { attachBatchCalled = true; return realAttachBatch(items); };
    RW.lblCommitBatch = async (items) => { commitBatchCalled = true; return realCommitBatch(items); };
    RW._lblRunApply();
    await new Promise((r) => setTimeout(r, 30));
    ok(attachBatchCalled && !commitBatchCalled, '13l: an attach preview routes to lblAttachBatch, never lblCommitBatch');
    RW.lblAttachBatch = realAttachBatch; RW.lblCommitBatch = realCommitBatch;

    // Invalidation: the attach-target select is a new control that changes what a proposal
    // would be, so per CLAUDE.md's stale-preview invariant it must invalidate too.
    RW._lblOpenGroup('D3-S5.01');
    group = RW._lblGroups().find((g) => g.code === 'D3-S5.01');
    win.document.getElementById('rw-lbl-mode').value = 'attach';
    win.document.getElementById('rw-lbl-attach-existing').value = 'B1';
    RW._lblRunPreview(group);
    ok(!!RW._lblLastProposals, 'precondition: a preview exists');
    win.document.getElementById('rw-lbl-attach-existing')._fire('change', {});
    ok(RW._lblLastProposals === null, '13m: changing the attach-target select invalidates the preview');
    ok(RW._lblLastAttachTarget === null, '13n: invalidation also clears the resolved attach target');
  }

  /* ===== 14. RW._lblAttachOne / RW._lblDetachOne — every status path ===== */
  {
    // no-bridge: window.session was never set up this session.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('B1', 'MW1', 'x') ], annotations: [ makeAnnotation('ann1', []) ] };
      const RW = loadModule(win);
      ok(RW._lblAttachOne('ann1', 'B1', 'MW1', 'b1') === 'no-bridge', '14a: a missing window.session bridge reports "no-bridge", never throws');
      ok(RW._lblDetachOne('ann1', 'B1', 'b1') === 'no-bridge', '14b: the same guard applies to detach');
    }
    // ann-not-found / already, with a real bridge present.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('B1', 'MW1', 'x') ], annotations: [ makeAnnotation('ann1', [{ id: 'B1', code: 'MW1' }]) ] };
      const RW = loadModule(win);
      makeFakeSessionBridge(win);
      ok(RW._lblAttachOne('missing', 'B1', 'MW1') === 'ann-not-found', '14c: attaching to a nonexistent annotation id reports ann-not-found');
      ok(RW._lblAttachOne('ann1', 'B1', 'MW1') === 'already', '14d: attaching a label the annotation already carries reports "already"');
      ok(win.annotationState.annotations[0].labels.length === 1, '14e: the "already" case never pushes a duplicate ref');
      ok(RW._lblDetachOne('missing', 'B1') === 'ann-not-found', '14f: detaching from a nonexistent annotation reports ann-not-found');
    }
    // not-present: detaching a label the annotation never had.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('B1', 'MW1', 'x') ], annotations: [ makeAnnotation('ann1', []) ] };
      const RW = loadModule(win);
      makeFakeSessionBridge(win);
      ok(RW._lblDetachOne('ann1', 'B1') === 'not-present', '14g: detaching a label the annotation never had reports "not-present"');
    }
  }

  /* ===== 15. RW.lblAttachBatch — partial failure, abort, concurrency guard (mirrors section 9) ===== */
  {
    // Partial failure: one item's annotation doesn't exist.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = {
        labels: [ makeLabel('B1', 'MW1', 'x') ],
        annotations: [ makeAnnotation('a1', []), makeAnnotation('a2', []) ],
      };
      const RW = loadModule(win);
      makeFakeSessionBridge(win);
      const r = await RW.lblAttachBatch([
        { annotationId: 'a1', labelId: 'B1', code: 'MW1' },
        { annotationId: 'missing', labelId: 'B1', code: 'MW1' },
        { annotationId: 'a2', labelId: 'B1', code: 'MW1' },
      ]);
      ok(r.done === 2 && r.failed === 1, '15a: a batch with one missing annotation still attaches the other two');
      ok(RW._lblUndoStack[RW._lblUndoStack.length - 1].items.length === 2, '15b: only the successful attaches are recorded for undo');
    }
    // Abort mid-batch.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = {
        labels: [ makeLabel('B1', 'MW1', 'x') ],
        annotations: [ makeAnnotation('a1', []), makeAnnotation('a2', []), makeAnnotation('a3', []), makeAnnotation('a4', []) ],
      };
      const RW = loadModule(win);
      makeFakeSessionBridge(win);
      RW._lblSubmitDelayMs = 5;
      const p = RW.lblAttachBatch([
        { annotationId: 'a1', labelId: 'B1', code: 'MW1' }, { annotationId: 'a2', labelId: 'B1', code: 'MW1' },
        { annotationId: 'a3', labelId: 'B1', code: 'MW1' }, { annotationId: 'a4', labelId: 'B1', code: 'MW1' },
      ]);
      await new Promise((r) => setTimeout(r, 3));
      RW._lblCommitAbort = true;
      const r = await p;
      ok(r.done < 4, '15c: setting the abort flag mid-attach-batch stops before every item runs');
    }
    // Concurrency guard — shares RW._lblCommitting with the label-edit path.
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = {
        labels: [ makeLabel('B1', 'MW1', 'x') ],
        annotations: [ makeAnnotation('a1', []), makeAnnotation('a2', []) ],
      };
      const RW = loadModule(win);
      makeFakeSessionBridge(win);
      RW._lblSubmitDelayMs = 20;
      const p1 = RW.lblAttachBatch([{ annotationId: 'a1', labelId: 'B1', code: 'MW1' }]);
      const r2 = await RW.lblAttachBatch([{ annotationId: 'a2', labelId: 'B1', code: 'MW1' }]);
      ok(r2 === undefined, '15d: a concurrent attach batch call is refused while one is already running');
      await p1;
      ok(!win.annotationState.annotations.find((a) => a.id === 'a2').labels.some((l) => l.id === 'B1'), '15e: the refused batch never touched its target annotation');
    }
  }

  /* ===== 16. RW._lblRefreshGroups — Refresh Groups must pick up a label created after the
   * group was opened (the newly-created label wasn't appearing in the attach dropdown, a real
   * reported bug, because RW._lblRenderGroups alone never rebuilds the open group's detail —
   * see rw_labelmgr.js's own comment on RW._lblRefreshGroups) ===== */
  {
    const win = seedCore(makeStubWindow().win);
    win.annotationState = {
      labels: [
        makeLabel('A1', 'D3-S5.01', 'first'),
        makeLabel('A2', 'D3-S5.01', 'second'),
      ],
      annotations: [],
    };
    const RW = loadModule(win);
    RW._lblOpenGroup('D3-S5.01');

    // Switch to attach mode before the new label exists — this is the exact reported sequence:
    // a user already mid-way through setting up an attach, who then goes and creates a new
    // label via the app's own UI.
    win.document.getElementById('rw-lbl-mode').value = 'attach';
    win.document.getElementById('rw-lbl-mode')._fire('change', {});
    const optionCodesBefore = win.document.getElementById('rw-lbl-attach-existing')._children.map((o) => o.innerText);
    ok(!optionCodesBefore.some((t) => t.indexOf('NEW-CODE') === 0), 'precondition: the not-yet-created label is absent from the dropdown');

    // Simulate the app's own "+ New Label" flow creating a fresh catalog entry mid-session.
    win.annotationState.labels.push(makeLabel('NEW1', 'NEW-CODE', 'brand new'));

    RW._lblRefreshGroups();

    const optionCodesAfter = win.document.getElementById('rw-lbl-attach-existing')._children.map((o) => o.innerText);
    ok(optionCodesAfter.some((t) => t.indexOf('NEW-CODE') === 0), '16a: Refresh Groups rebuilds the open group\'s attach dropdown, picking up a label created after it was opened');
    ok(win.document.getElementById('rw-lbl-mode').value === 'attach', '16b: Refresh Groups preserves the previously selected mode across the rebuild');
    ok(win.document.getElementById('rw-lbl-pane-attach').style.display !== 'none', '16c: the attach pane stays visible after refresh (mode-change re-synced the panes)');

    // No group open yet — Refresh Groups must still just re-render the group list, not throw.
    const win2 = seedCore(makeStubWindow().win);
    win2.annotationState = { labels: [ makeLabel('a', 'W1', 'x'), makeLabel('b', 'W1', 'y') ], annotations: [] };
    const RW2 = loadModule(win2);
    let threw = false;
    try { RW2._lblRefreshGroups(); } catch (e) { threw = true; }
    ok(!threw, '16d: Refresh Groups with no group open is a safe no-op beyond re-rendering the group list');
  }

  /* ===== 17. Cross-tool independence — the actual reported bug ===== */
  // Reported live: when boon-command-line's own loader had already run, this add-on's UI
  // visually attached itself as a row underneath boon-command-line's own command bar, because
  // both tools mounted into the one shared #rw-panel/#rw-list. Fixed by giving this add-on its
  // own #rw-lbl-panel, touched by nothing else. These tests simulate boon-command-line's real
  // DOM shape (#rw-panel, its #rw-collapse header caret, a #rw-cmd-row command bar) in both
  // possible load orders and confirm neither tool's DOM is ever touched by the other.
  {
    // boon-command-line loaded FIRST.
    {
      const win = seedCore(makeStubWindow().win);
      const cmdPanel = win.document.createElement('div'); cmdPanel.id = 'rw-panel';
      const cmdCollapse = win.document.createElement('span'); cmdCollapse.id = 'rw-collapse';
      const cmdRow = win.document.createElement('div'); cmdRow.id = 'rw-cmd-row';
      cmdPanel.appendChild(cmdCollapse);
      cmdPanel.appendChild(cmdRow);
      win.document.body.appendChild(cmdPanel);
      const cmdPanelChildCountBefore = cmdPanel._children.length;

      win.annotationState = { labels: [ makeLabel('a', 'W1', 'x') ] };
      loadModule(win);

      const lblPanel = win.document.getElementById('rw-lbl-panel');
      ok(!!lblPanel, '17a: this add-on\'s own panel is still built when boon-command-line\'s #rw-panel already exists');
      ok(lblPanel !== cmdPanel, '17b: the two panels are genuinely different elements, not the same shared one');
      ok(lblPanel._parent === win.document.body, '17c: this add-on\'s panel is its own top-level child of document.body, not nested inside #rw-panel');
      ok(cmdPanel._children.length === cmdPanelChildCountBefore, '17d: boon-command-line\'s own #rw-panel is never appended into — no row gets added underneath its command bar');
      ok(win.document.getElementById('rw-lbl-root')._parent !== cmdPanel && win.document.getElementById('rw-lbl-root')._parent !== cmdRow,
        '17e: this add-on\'s content never lands inside boon-command-line\'s panel or command-bar row');
      // The reverse holds too: this add-on never disturbs boon-command-line's own elements.
      ok(win.document.getElementById('rw-collapse') === cmdCollapse, '17f: boon-command-line\'s own #rw-collapse caret is untouched (this add-on\'s is #rw-lbl-collapse, a different id)');
      ok(win.document.getElementById('rw-lbl-collapse') !== cmdCollapse, '17g: the two collapse carets are distinct elements under distinct ids');
    }

    // boon-command-line loaded SECOND (this add-on already built its panel first).
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'W1', 'x') ] };
      const RW = loadModule(win);
      const lblPanel = win.document.getElementById('rw-lbl-panel');
      const lblHeader = win.document.getElementById('rw-lbl-header');
      ok(!!lblPanel && !!lblHeader, 'precondition: this add-on\'s panel/header exist before the other tool loads');

      // Simulate boon-command-line's rw_core.js running now, building its own #rw-panel fresh.
      const cmdPanel = win.document.createElement('div'); cmdPanel.id = 'rw-panel';
      win.document.body.appendChild(cmdPanel);

      ok(win.document.getElementById('rw-lbl-panel') === lblPanel, '17h: this add-on\'s panel is unaffected by a #rw-panel appearing afterward');
      ok(win.document.getElementById('rw-lbl-header') === lblHeader, '17i: this add-on\'s header is unaffected by a #rw-panel appearing afterward');
      ok(RW._lblGroups().length === 1, '17j: this add-on keeps working normally regardless of what mounts afterward');
    }

    // Neither tool loaded at all — this add-on still works completely standalone (mirrors
    // boon-ocr's own "works entirely alone" convention).
    {
      const win = seedCore(makeStubWindow().win);
      win.annotationState = { labels: [ makeLabel('a', 'W1', 'x') ] };
      const RW = loadModule(win);
      ok(!!win.document.getElementById('rw-lbl-panel'), '17k: this add-on builds its own panel with no other RW-family tool present at all');
      ok(RW._lblGroups().length === 1, '17l: normal operation with no other tool present');
    }
  }

  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}

main();
