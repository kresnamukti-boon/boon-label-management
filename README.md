# Boon Label Management — batch-edit label descriptions

Client-side workflow enhancer for the Constructions Tagger annotation platform
(`constructions-tagger-web.onrender.com`). Pasted into the DevTools console of the live
annotation page — no server, no build step, nothing persists until you click the app's own
**Save**. Everything lives in the page until reload/navigation, then must be re-injected.

A single job page can carry many label entries sharing the same code (the same `D3-S5.01`, the
same `MW1`), each with its own free-text description. The host app only ever lets you edit one
at a time through its own **Create/Edit Label** dialog. This add-on groups the label catalog by
code and lets a whole group be batch-edited at once — either overwriting the whole field, a
find & replace across the group, or a substring selected in one label applied to every other
label in the group that contains it. It can also do the reverse: apply a *different*,
already-existing label to every annotation a group's labels are already sitting on.

This repo is a standalone sibling to `boon-tagger-mask` (the Region Workbench), `boon-ocr`, and
`boon-command-line` (all under `~/Projects/boon-projects/`) — no coupling to any of them. It
mounts its own floating window and never depends on any of them being loaded, in any order (see
"Coexisting with other RW tools" below).

## Files

| File | Purpose |
|---|---|
| `rw_labelmgr.js` | the whole add-on — self-contained: own bootstrap, own floating window, grouping, the four modes, preview/undo, and the commit paths |
| `build_loader.sh` | wraps `rw_labelmgr.js` in the app-ready wait, producing `labels_loader.js` |
| `labels_loader.js` | generated output — paste this |
| `verify_labels.js` | synthetic Node harness (no browser, no network) |
| `tools/` | a zero-dependency CDP client plus the read-only probes used to investigate the host app's real label/annotation data model before writing this add-on — see `CLAUDE.md` for the full findings |

**To rebuild** after editing `rw_labelmgr.js`:
```bash
bash build_loader.sh
```

## Injection

1. Navigate to a Constructions Tagger annotation page.
2. Press **F12** → **Console** tab.
3. Paste the entire contents of `labels_loader.js`, press **Enter**.
4. A dark floating panel — its own window, separate from any other RW-family tool's — appears
   pinned to the **top-right corner** of the browser window, once the page is ready (up to
   ~30s). Drag it anywhere by its **Label Manager** header strip if it's covering something you
   need — `__RW._lblResetPanel()` in the console puts it back top-right. Click the **▼** caret in
   the header to collapse it out of the way without closing it; click the **▶** it becomes to
   expand again.
5. **Open any one label once via the app's own UI first** (e.g. click an existing label pin, or
   New Label then Cancel) if you haven't already this session — the label modal's DOM is built
   lazily on first use, and this add-on's commit step needs it to exist. If you skip this, a
   commit reports `no-modal-dom` rather than silently failing.

Paste again after each page navigation — nothing here persists across a reload, including the
collapsed/expanded state and panel position.

## Coexisting with other RW tools

This add-on builds and owns its own floating window (`#rw-lbl-panel`), completely separate from
whatever DOM `boon-command-line`'s `console_loader.js` or `boon-ocr`'s `ocr_loader.js` might
build. Paste any of the three in any order, any subset of them, on the same page — none of them
mounts into or reads from another's DOM, so there's nothing to conflict. This used to not be
true: an earlier version of this add-on reused `boon-command-line`'s own shared panel, which is
why it used to visually attach itself as a row underneath `boon-command-line`'s command bar
whenever that loader ran first. See `CLAUDE.md`'s "own floating window" round for the fix.

## Label Manager

- The panel is draggable by its **Label Manager** header strip only — click-and-drag anywhere
  else (a group row, a button, inside a textarea) behaves normally instead of moving the panel.
  Clicking the caret at the strip's left edge collapses/expands the panel instead of dragging it.
  Nothing here persists across a reload; a fresh paste always starts back at the top-right
  corner, expanded, and `__RW._lblResetPanel()` returns it there mid-session too.
- **Refresh Groups** re-scans the label catalog and lists every code shared by 2 or more labels
  (check **show single-entry groups** to see codes with only one label too). Click a group to
  open it. Each row reads `code (N labels, M descriptions)` — e.g. `D3-S5.01 (6 labels, 3
  descriptions)` tells you at a glance that those 6 same-code entries actually carry 3 different
  descriptions, without opening the group first; `MW1 (4 labels, 1 description)` tells you the
  opposite, that all 4 agree. A single-entry group's row omits the description count (nothing to
  distinguish it against).
- Every label in the group is selected by default; use **All**/**None** or a row's own checkbox
  to narrow the selection before editing.
- Four modes, chosen from the dropdown:
  - **Whole-field set** — overwrite the code and/or description of every selected label with one
    typed value. Check "Set code" and/or "Set description" to choose which field(s) change.
  - **Find & Replace** — type a find/replace pair, with case-sensitivity, whole-word, and regex
    toggles. A label whose description doesn't contain the find text is left alone and shown as
    skipped in the preview, never silently dropped.
  - **Select-in-one, apply-to-all** — pick a template label from the dropdown, select a run of
    text in its description box with your mouse, type its replacement, then Preview. The exact
    substring you selected is replaced everywhere it appears across every other selected label
    in the group.
  - **Apply another label to these annotations** — the reverse of the other three: instead of
    editing this group's own text, pick a *different*, already-existing label and add it to
    every annotation that carries one of this group's (checked) labels — i.e. "Label A sits on
    10 annotations; add Label B to those same 10." Purely additive — Label A's own refs are left
    alone, an annotation already carrying Label B is skipped. To apply a brand-new label instead
    of an existing one, create it first via the app's own **+ New Label** (it needs a real drawn
    box, which this add-on can't do for you), then **Refresh Groups** and pick it here.
- **Preview** computes every proposed change without touching anything. Changed rows get their
  own checkbox (checked by default) so you can opt any individual label/annotation out before
  applying; unmatched/unchanged rows are shown, not applied. Editing any field, checkbox, mode,
  or selection afterward clears the preview and requires clicking **Preview** again before
  **Apply** can run — Apply always commits exactly what's currently shown, never an older
  computation.
- **Apply**, for the three text-edit modes, commits every checked, changed row one at a time
  through the app's own Create/Edit Label dialog exactly as if you'd edited each by hand (see
  "How committing works" below) — the app's own success toast and a brief modal flash will
  appear once per label in the batch; this is deliberate, not a bug, see **Boundaries**. For
  "Apply another label to these annotations", Apply instead writes each annotation's label list
  directly through the app's own real `window.session` bridge (no modal, no flash — see
  `CLAUDE.md` round 4) and reports each item's outcome on the status line.
- **Undo Last Batch** reverts the most recent Apply. For the three text-edit modes this
  re-submits each label's prior values through the same real form. For an attach batch it
  removes exactly the label refs that batch added, through the same bridge — a real, symmetric
  undo, not a resubmit. Either way this is in-memory, session-only undo — distinct from the
  app's own Ctrl+Z.

### How committing works (read this if a batch reports failures)

This add-on never mutates the label catalog directly. The host app's own dirty-tracking
(`hasPendingChanges`, `modifiedLabels`, canvas/sidebar refresh) lives inside closures this add-on
cannot reach — confirmed by direct investigation, see `CLAUDE.md`. So every commit drives the
app's own **Create/Edit Label** dialog: it opens the dialog for that one label pre-filled, writes
in the new values, and clicks the dialog's own Save button — the exact same code path a human
editing one label by hand would trigger. This is why a batch briefly flashes the dialog open and
closed once per label, and why the status line can report:

- `not-found` — the label wasn't found (already deleted this session).
- `no-modal-dom` — the label dialog's DOM doesn't exist yet this session. Open any one label via
  the app's own UI once, then retry.
- `no-fields` / `no-modal` — the app's own dialog structure changed in a way this add-on doesn't
  recognize. Report this rather than retrying.

**"Apply another label to these annotations" commits differently** — see `CLAUDE.md` round 4.
There's no modal to drive: it writes each annotation's `labels[]` directly, but only through the
app's own confirmed-real `window.session` bridge (`syncAnnLabelData`, `syncAnnotationData`,
`editHistory.push`, `modifiedAnnotations.add`, `renderAnnotations` — the exact same primitives
the app's own bulk label-assign uses), never by guessing at the shape. Status can report:

- `ok` — attached (or, on undo, detached) normally.
- `already` — the annotation already carried the target label; treated as success, not a
  failure.
- `ann-not-found` — the annotation wasn't found (already deleted this session).
- `no-bridge` — `window.session` or one of the properties this depends on isn't there this
  session. Report this rather than retrying; it means the host app changed in a way this add-on
  doesn't recognize.

## Boundaries

- Nothing auto-submits beyond what driving the app's own dialog submit, or its own real
  `window.session` bridge, already does — the app's own Save button is still the only thing that
  ever reaches the backend.
- Page-scoped: reads and edits `annotationState.labels` and, for the attach mode,
  `annotationState.annotations[].labels`, on the current page only. No `fetch`/XHR to any backend
  endpoint, ever.
- This add-on never creates a brand-new label — that needs a human-drawn canvas box even in the
  app's own UI, with no headless equivalent. Attach mode only offers labels that already exist.
- A batch visibly flashes the app's own dialog once per label — an explicit, accepted trade-off
  for guaranteed correctness over guessing at the app's internal bookkeeping. See `CLAUDE.md`
  round 8 for why hand-mutating the catalog directly was rejected.
- This is a bridge tool, not a replacement for engineering review — it stages candidate edits
  through the app's existing dialog/Save flow, nothing more.
