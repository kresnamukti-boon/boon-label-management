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
label in the group that contains it.

This repo is a standalone sibling to `boon-tagger-mask` (the Region Workbench), `boon-ocr`, and
`boon-command-line` (all under `~/Projects/boon-projects/`) — no coupling to any of them.

## Files

| File | Purpose |
|---|---|
| `rw_core.js` | vendored from `boon-command-line` — minimal `__RW` + panel bootstrap this add-on mounts into |
| `rw_labelmgr.js` | the add-on itself — grouping, the three edit modes, preview/undo, and the commit path |
| `build_loader.sh` | concatenates `rw_core.js` + `rw_labelmgr.js` into `labels_loader.js` |
| `labels_loader.js` | generated output — paste this |
| `verify_labels.js` | synthetic Node harness (no browser, no network) |
| `tools/` | a zero-dependency CDP client plus the read-only probes used to investigate the host app's real label data model before writing this add-on — see `CLAUDE.md` for the full findings |

**To rebuild** after editing `rw_labelmgr.js`:
```bash
bash build_loader.sh
```

## Injection

1. Navigate to a Constructions Tagger annotation page.
2. Press **F12** → **Console** tab.
3. Paste the entire contents of `labels_loader.js`, press **Enter**.
4. A dark floating panel appears pinned to the **top-right corner** of the browser window, once
   the page is ready (up to ~30s). Drag it anywhere by its **Label Manager** header strip if it's
   covering something you need — `__RW._lblResetPanel()` in the console puts it back top-right.
5. **Open any one label once via the app's own UI first** (e.g. click an existing label pin, or
   New Label then Cancel) if you haven't already this session — the label modal's DOM is built
   lazily on first use, and this add-on's commit step needs it to exist. If you skip this, a
   commit reports `no-modal-dom` rather than silently failing.

Paste again after each page navigation — nothing here persists across a reload.

## Label Manager

- The panel is draggable by its **Label Manager** header strip only — click-and-drag anywhere
  else (a group row, a button, inside a textarea) behaves normally instead of moving the panel.
  It doesn't persist across a reload; a fresh paste always starts back at the top-right corner,
  and `__RW._lblResetPanel()` returns it there mid-session too.
- **Refresh Groups** re-scans the label catalog and lists every code shared by 2 or more labels
  (check **show single-entry groups** to see codes with only one label too). Click a group to
  open it.
- Every label in the group is selected by default; use **All**/**None** or a row's own checkbox
  to narrow the selection before editing.
- Three edit modes, chosen from the dropdown:
  - **Whole-field set** — overwrite the code and/or description of every selected label with one
    typed value. Check "Set code" and/or "Set description" to choose which field(s) change.
  - **Find & Replace** — type a find/replace pair, with case-sensitivity, whole-word, and regex
    toggles. A label whose description doesn't contain the find text is left alone and shown as
    skipped in the preview, never silently dropped.
  - **Select-in-one, apply-to-all** — pick a template label from the dropdown, select a run of
    text in its description box with your mouse, type its replacement, then Preview. The exact
    substring you selected is replaced everywhere it appears across every other selected label
    in the group.
- **Preview** computes every proposed change without touching anything. Changed rows get their
  own checkbox (checked by default) so you can opt any individual label out before applying;
  unmatched/unchanged rows are shown, not applied. Editing any field, checkbox, mode, or
  selection afterward clears the preview and requires clicking **Preview** again before **Apply**
  can run — Apply always commits exactly what's currently shown, never an older computation.
- **Apply** commits every checked, changed row — one at a time, through the app's own Create/Edit
  Label dialog exactly as if you'd edited each by hand (see "How committing works" below). The
  app's own success toast and a brief modal flash will appear once per label in the batch — this
  is deliberate, not a bug; see **Boundaries**.
- **Undo Last Batch** reverts the most recent Apply by re-submitting each label's prior values
  through the same real form. This is in-memory, session-only undo — distinct from the app's own
  Ctrl+Z.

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

## Boundaries

- Nothing auto-submits beyond what driving the app's own dialog submit already does — the app's
  own Save button is still the only thing that ever reaches the backend.
- Page-scoped: reads and edits `annotationState.labels` on the current page only. No `fetch`/XHR
  to any backend endpoint, ever.
- A batch visibly flashes the app's own dialog once per label — an explicit, accepted trade-off
  for guaranteed correctness over guessing at the app's internal bookkeeping. See `CLAUDE.md`
  round 8 for why hand-mutating the catalog directly was rejected.
- This is a bridge tool, not a replacement for engineering review — it stages candidate edits
  through the app's existing dialog/Save flow, nothing more.
