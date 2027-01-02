// Private #147 Reader write-ups, rendered in the existing Study detail pane.
// Drafts and explicit Saved commits share the profile's workspace authority.
import { fetchVerseBook, resolveScripturePassage } from "../data-service.js";
import { currentDetailIntent, isDetailIntentCurrent, setDetail } from "../dom.js";
import { createVerseRangeTarget, createVerseTarget } from "../semantic-targets.js";
import { extractScriptureReferences } from "../references.js";
import {
  deletePassageWriteup, findSavedPassageWriteups, getPassageWriteup,
  getPassageWriteupDraft, getPassageWriteupDraftEntry, findPassageWriteupDrafts,
  savePassageWriteupDraft, discardPassageWriteupDraft, commitPassageWriteupDraft,
} from "../stores.js";
import {
  createPassageWriteupDraft, revisePassageWriteupDraft,
} from "../passage-writeup-drafts.js";
import { resolveWriteupScripture, formatWriteupWithScripture } from "../passage-writeup-scripture.js";
import {
  registerPassageWriteupDraftEditor, queuePassageWriteupWorkspaceWrite,
} from "../passage-writeup-draft-lifecycle.js";
import { DETAIL_VIEW_IDS } from "../ui-contracts.js";
import {
  projectWriteupQueues, placeWriteupBlock, stepWriteupBlock, stepSupportingReference, placeSupportingReference,
} from "../passage-writeup-queues.js";
import { activeWriteupReaderSelection, registerWriteupReaderSelection } from "../writeup-reader-selection.js";
import {
  linkWriteupCrossReference, unlinkWriteupCrossReference,
  dropWriteupCrossReferenceTarget, stepWriteupCrossReference,
  crossReferenceChildren, linkedCrossReferenceTargets, stepRootSupportingReference,
} from "../passage-writeup-crossrefs.js";
import { listTagCatalog, runtimeTagDefinitionId } from "./tags-view.js";

function element(tag, className = "", content = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== null) node.textContent = content;
  return node;
}
function button(label, onClick, className = "mini-button") {
  const item = element("button", className, label);
  item.type = "button";
  item.addEventListener("click", onClick);
  return item;
}
function field(label, input) {
  const wrapper = element("label", "passage-writeup-field");
  wrapper.append(element("span", "", label), input);
  return wrapper;
}
function labelForReference(ctx, row) {
  const target = row.target, ref = target.reference;
  const name = ctx.findBook(ref.book_id)?.name || ref.book_id.replaceAll("_", " ");
  const range = ref.verse_end > ref.verse_start ? "–" + ref.verse_end : "";
  return name + " " + ref.chapter + ":" + ref.verse_start + range +
    " [" + target.edition_id.toUpperCase() + "]";
}
// Only a committed, still-current Reader verse may back the quick action.
// Hover previews, a chapter's first verse and a stale edition are not selections.
function currentPassageTarget(state) {
  const active = state.activeReferenceContext;
  const verse = Number(active?.verse);
  const chapter = Number(active?.chapter);
  if (!active || active.translation_id !== state.translationId ||
      active.book_id !== state.bookId || chapter !== Number(state.chapter) ||
      !Number.isSafeInteger(chapter) || chapter < 1 ||
      !Number.isSafeInteger(verse) || verse < 1 ||
      state.verseBook?.translation?.id !== active.translation_id ||
      state.verseBook?.book?.id !== active.book_id) return null;
  const text = state.verseBook.chapters?.[String(chapter)]?.[String(verse)];
  if (typeof text !== "string" || !text.trim()) return null;
  return createVerseTarget({ translation_id: active.translation_id,
    book_id: active.book_id, chapter, verse_start: verse, verse_end: verse });
}

function verseChoices(chapter) {
  return Object.keys(chapter || {}).map(Number)
    .filter(n => Number.isSafeInteger(n) && n > 0 &&
      typeof chapter[String(n)] === "string" && chapter[String(n)].trim())
    .sort((a, b) => a - b);
}

function writeupTagChoices(state, retainedIds = []) {
  const choices = new Map(listTagCatalog(state).map(tag =>
    [runtimeTagDefinitionId(tag), { id: runtimeTagDefinitionId(tag), label: tag.label || tag.id }]));
  const catalog = listTagCatalog(state, { includeRetired: true });
  for (const id of retainedIds) {
    if (choices.has(id)) continue;
    const known = catalog.find(tag => runtimeTagDefinitionId(tag) === id);
    choices.set(id, { id, label: known
      ? (known.label || known.id) + " (retired)"
      : id.replace(/^tag:/, "").replaceAll("_", " ").replaceAll("-", " ") + " (saved tag)" });
  }
  return [...choices.values()];
}
function newWriteupId() {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (!uuid) throw new Error("Secure note identifiers are unavailable.");
  return "writeup:" + uuid;
}
function nextWriteupTime(saved) {
  const previous = Date.parse(saved?.updated_at || saved?.deleted_at || "");
  return new Date(Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)).toISOString();
}

export function createPassageWriteupsView(ctx) {
  let activeWrap = null;
  const editors = new Map();
  return function showPassageWriteups({ selectedId = null, history = "push", feedback = "", invoker = null, wordCitation = null } = {}) {
    // Reopening the same tool must not replace its unfinished editor or filters.
    if (history === "push" && selectedId === null && activeWrap?.isConnected) {
      setDetail("Write-ups", activeWrap, { viewId: DETAIL_VIEW_IDS.writeups,
        history: "replace", lock: true, invoker: invoker || document.activeElement });
      activeWrap.dispatchEvent(new CustomEvent("detail:restore"));
      return activeWrap;
    }
    if (selectedId && editors.has(selectedId)) {
      const retained = editors.get(selectedId);
      setDetail("Write-ups", retained, { viewId: DETAIL_VIEW_IDS.writeups, history,
        lock: true, invoker: invoker || document.activeElement });
      retained.dispatchEvent(new CustomEvent("detail:restore"));
      return retained;
    }
    const wrap = element("div", "passage-writeups-view");
    wrap.dataset.writeupsView = "true";
    wrap.dataset.detailRestore = "true";
    let restore = () => {};
    let focusTarget = null;
    let attachInitiallySelectedVerse = null;
    let refreshCrossrefs = () => {};
    wrap.addEventListener("detail:restore", () => {
      activeWrap = wrap;
      restore();
      refreshCrossrefs();
      if (wrap.isConnected) focusTarget?.focus({ preventScroll: true });
    });
    const intro = element("p", "passage-writeup-intro",
      "Your private Bible-study notebook. Write your own observations and connect them to Scripture.");
    const status = element("p", "passage-writeup-status", feedback);
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    wrap.append(intro, status);
    const show = options => showPassageWriteups({ history: "replace", ...options });
    const announce = (message, failure = false) => {
      status.textContent = message;
      status.dataset.status = failure ? "error" : "ok";
    };

    if (selectedId === null) {
      wrap.dataset.writeupMode = "list";
      focusTarget = button("New write-up", () => show({ selectedId: "new" }), "mini-button primary-action");
      wrap.append(focusTarget);
      const drafts = element("section", "passage-writeup-drafts");
      drafts.setAttribute("aria-label", "Draft write-ups");
      wrap.append(drafts);
      const query = element("input");
      query.type = "search";
      query.maxLength = 160;
      query.placeholder = "Search titles, interpretations and references";
      query.setAttribute("aria-label", "Search saved write-ups");
      const tag = element("select");
      tag.setAttribute("aria-label", "Filter write-ups by tag");
      const filters = element("details", "passage-writeup-filters");
      filters.append(element("summary", "", "Find saved write-ups"),
        field("Search (optional)", query), field("Filter by tag", tag));
      // Announce only the result count; re-announcing fifty full cards on
      // each search keystroke overwhelms screen-reader navigation.
      const count = element("p", "passage-writeup-count", "0 matching write-ups.");
      count.setAttribute("role", "status");
      count.setAttribute("aria-live", "polite");
      count.setAttribute("aria-atomic", "true");
      const results = element("div", "passage-writeup-results");
      results.setAttribute("role", "region");
      results.setAttribute("aria-label", "Saved write-up results");
      const refresh = () => {
        results.replaceChildren();
        drafts.replaceChildren(element("h3", "", "Drafts"));
        try {
          const entries = findPassageWriteupDrafts(ctx.state);
          for (const draft of entries) {
            const card = element("article", "passage-writeup-draft-card");
            const resume = button("Resume draft: " + (draft.title || "Untitled write-up"),
              () => show({ selectedId: draft.id }), "mini-button passage-writeup-draft-open");
            resume.dataset.writeupId = draft.id;
            card.append(resume, element("p", "passage-writeup-excerpt", draft.body.slice(0, 180)),
              element("p", "passage-writeup-note", draft.base_saved ? "Changes to a Saved note" : "Not yet Saved"));
            drafts.append(card);
          }
          if (!entries.length) drafts.append(element("p", "passage-writeup-note", "No drafts in this profile."));
        } catch {
          drafts.append(element("p", "passage-writeup-note", "Drafts cannot be read safely. My Data can export recovery data; no records were changed."));
        }
        try {
          const found = findSavedPassageWriteups(ctx.state, {
            query: query.value, tag_id: tag.value || null, limit: 50,
          });
          const selectedTag = tag.value;
          const savedTags = Object.values(ctx.state.workspaceStore?.passage_writeups || {})
            .flatMap(note => note.tag_ids || []);
          tag.replaceChildren();
          const allTags = element("option", "", "All tags");
          allTags.value = "";
          tag.append(allTags);
          for (const choice of writeupTagChoices(ctx.state,
            [...savedTags, ...(selectedTag ? [selectedTag] : [])])) {
            const option = element("option", "", choice.label);
            option.value = choice.id;
            tag.append(option);
          }
          tag.value = selectedTag;
          count.textContent = String(found.total_matches) + " matching write-up" +
            (found.total_matches === 1 ? "." : "s.");
          for (const note of found.records) {
            const card = element("article", "passage-writeup-card");
            const name = note.title || labelForReference(ctx, note.references[0]);
            card.setAttribute("aria-label", name);
            card.append(button(name, () =>
              show({ selectedId: note.id }), "mini-button passage-writeup-open"));
            const linked = linkedCrossReferenceTargets(note.cross_reference_links || []);
            const summary = note.references
              .filter(ref => !linked.has(ref.target.target_id))
              .map(ref => {
                const children = crossReferenceChildren(note.cross_reference_links || [],
                  ref.target.target_id);
                return labelForReference(ctx, ref) +
                  (children.length ? " (" + children.length + " cross reference" +
                    (children.length === 1 ? "" : "s") + ")" : "");
              }).join(" · ");
            card.append(element("p", "passage-writeup-source-references", summary));
            card.append(element("p", "passage-writeup-excerpt", note.body.slice(0, 180)));
            results.append(card);
          }
          if (!found.total_matches) results.append(element("p", "passage-writeup-note",
            query.value || tag.value
              ? "No notes match these choices. Clear the search or choose All tags."
              : "Choose New write-up to start a note, then attach the passages you are studying."));
          if (found.more_results) results.append(element("p", "passage-writeup-note",
            "Showing the first 50 matches. Narrow your search to see the remaining saved write-ups."));
        } catch {
          count.textContent = "Saved write-up results unavailable.";
          results.append(element("p", "passage-writeup-note",
            "The write-up collection could not be read safely. No records were changed."));
        }
      };
      query.addEventListener("input", refresh);
      tag.addEventListener("change", refresh);
      wrap.append(filters, count, results);
      refresh();
      restore = refresh;
    } else {
      wrap.dataset.writeupMode = "editor";
      let saved = null;
      let draft = null, previousDraft = null;
      const isNew = selectedId === "new";
      const writeupId = isNew ? newWriteupId() : selectedId;
      let readable = true;
      try {
        saved = isNew ? null : getPassageWriteup(ctx.state, writeupId);
        draft = getPassageWriteupDraft(ctx.state, writeupId);
        previousDraft = getPassageWriteupDraftEntry(ctx.state, writeupId);
      }
      catch { readable = false; announce("This write-up could not be read safely. No records were changed.", true); }
      let flushDraft = async () => {}, lifecycle = null;
      const back = button("Back to saved write-ups", async () => {
        try { await flushDraft(); }
        catch { announce("Draft persistence is not confirmed. Copy recovery text before leaving or retry persistence.", true); return; }
        show({});
      });
      wrap.append(back);
      focusTarget = back;
      let formIsDirty = null;
      if (!readable || (!isNew && !saved && !draft)) {
        wrap.append(element("p", "passage-writeup-note", "This write-up is no longer available."));
      } else {
        editors.set(writeupId, wrap);
        const initial = draft || saved;
        const baseSaved = draft ? draft.base_saved : saved;
        wrap.dataset.writeupId = writeupId;
        wrap.dataset.writeupState = draft || isNew ? "draft" : "saved";
        wrap.dataset.draftStatus = "persisted";
        const persistence = element("p", "passage-writeup-persistence",
          draft ? "Draft kept in this profile. Save explicitly when ready." : saved ? "Saved. Changes will be kept as a separate draft." : "Preparing draft…");
        persistence.setAttribute("role", "status");
        persistence.setAttribute("aria-live", "polite");
        wrap.append(persistence);
        const form = element("form", "passage-writeup-form");
        const title = element("input");
        title.name = "title";
        title.maxLength = 160;
        title.value = initial?.title || "";
        title.placeholder = "Optional study title";
        const body = element("textarea");
        body.name = "body";
        body.rows = 6;
        body.maxLength = 40000;
        body.required = true;
        body.value = initial?.body || "";
        body.placeholder = "Write your own interpretation or observations.";
        focusTarget = body;
        const above = element("section", "passage-writeup-scripture-group");
        const below = element("section", "passage-writeup-scripture-group");
        above.setAttribute("aria-label", "Scripture above writing");
        below.setAttribute("aria-label", "Scripture below writing");
        above.dataset.quoteQueue = "above";
        below.dataset.quoteQueue = "below";
        form.append(above, field("Personal interpretation", body), below);
        let selection = draft?.selection || { start: 0, end: 0, direction: "none" };
        body.setSelectionRange(selection.start, selection.end, selection.direction);
        const tagIds = new Set(initial?.tag_ids || []);
        const selectedTagIds = () => [...tagIds].sort();
        const options = element("details", "passage-writeup-options");
        options.append(element("summary", "", "Title and tags (optional)"),
          field("Title (optional)", title));
        const tagSection = element("fieldset", "passage-writeup-tags");
        tagSection.append(element("legend", "", "Tags"));
        const tagChoices = element("div", "passage-writeup-tag-choices");
        tagSection.append(tagChoices);
        options.append(tagSection);
        function renderTags() {
          tagChoices.replaceChildren();
          for (const choice of writeupTagChoices(ctx.state, [...(saved?.tag_ids || []), ...tagIds])) {
            const toggle = button(choice.label, () => {
              if (pending || stale) return;
              if (tagIds.has(choice.id)) tagIds.delete(choice.id);
              else if (tagIds.size < 32) tagIds.add(choice.id);
              else { announce("Choose at most 32 tags for one write-up.", true); return; }
              toggle.setAttribute("aria-pressed", String(tagIds.has(choice.id)));
              changed();
              announce("Draft tags updated. Saved notes change only when you choose Save.");
            }, "mini-button passage-writeup-tag");
            toggle.dataset.tagId = choice.id;
            toggle.setAttribute("aria-label", choice.label);
            toggle.setAttribute("aria-pressed", String(tagIds.has(choice.id)));
            toggle.disabled = Boolean(pending) || stale;
            tagChoices.append(toggle);
          }
          if (!tagChoices.childElementCount) tagChoices.append(element("p", "passage-writeup-note",
            "No tags are available. You can save the note without tags."));
        }
        let originalFields = JSON.stringify([title.value, body.value, selectedTagIds(),
          initial?.references || [], initial?.scripture_blocks || [], initial?.cross_reference_links || []]);

        function savedRecordIsCurrent() {
          try { return JSON.stringify(getPassageWriteup(ctx.state, saved.id)) === JSON.stringify(saved); }
          catch { return false; }
        }
        let pending = "";
        let stale = false;
        let save = null;
        let saveConflict = Boolean(draft && JSON.stringify(baseSaved) !== JSON.stringify(saved));
        let saveFailure = false;
        let referenceRequest = 0;
        let pendingReferenceOrigin = null;
        let rowSelection = null;
        let completed = null;
        let consent = null, erase = null;
        let syncReferenceControls = () => {};
        let syncRecoveryControls = () => {};
        let syncCrossrefControls = () => {};
        let rowEditor = null;
        function setPending(kind) {
          pending = kind;
          // Source verification must not interrupt typing or move the caret.
          // Save and passage choices remain unavailable until verification ends.
          for (const control of form.elements) {
            const isWritingField = control === body || control === title;
            control.disabled = stale || (Boolean(kind) && (kind !== "reference" || !isWritingField));
          }
          back.disabled = ["save", "delete", "discard"].includes(kind);
          for (const control of wrap.querySelectorAll(".passage-writeup-copy button")) {
            control.disabled = Boolean(kind);
          }
          if (consent) consent.disabled = Boolean(kind) || stale;
          if (erase) erase.disabled = Boolean(kind) || stale || !consent.checked;
          if (save) save.disabled = Boolean(kind) || stale || saveConflict;
          form.setAttribute("aria-busy", String(Boolean(kind)));
          syncReferenceControls();
          rowSelection?.refresh();
          syncRecoveryControls();
        }
        let references = (initial?.references || []).map(ref => ({
          target: { ...ref.target, reference: { ...ref.target.reference } },
          source_pack_id: ref.source_pack_id, source_revision: ref.source_revision,
        }));
        let scriptureBlocks = (initial?.scripture_blocks || []).map(block => ({ ...block }));
        let crossrefLinks = (initial?.cross_reference_links || []).map(link => ({ ...link }));
        let crossrefMetadataActive = Object.hasOwn(initial || {}, "cross_reference_links");
        let version = 0, confirmedVersion = 0, writing = null, draftError = null;
        const fields = () => ({ title: title.value, body: body.value,
          tag_ids: selectedTagIds(), references, scripture_blocks: scriptureBlocks,
          ...(crossrefMetadataActive ? { cross_reference_links: crossrefLinks } : {}),
          selection: { ...selection } });
        function rememberCaret() {
          selection = { start: body.selectionStart, end: body.selectionEnd, direction: body.selectionDirection };
        }
        function restoreCaret() {
          body.focus({ preventScroll: true });
          body.setSelectionRange(selection.start, selection.end, selection.direction);
        }
        function changed() {
          version += 1;
          wrap.dataset.writeupState = "draft";
          wrap.dataset.draftStatus = draftError ? "error" : "pending";
          persistence.textContent = draftError ? "Draft persistence failed. Your writing remains here; use recovery text." : "Keeping draft…";
          syncRecoveryControls();
          if (!draftError) void flushDraft().catch(() => {});
        }
        flushDraft = () => {
          if (draftError) return Promise.reject(draftError);
          if (writing) return writing;
          if (confirmedVersion === version) return Promise.resolve();
          writing = (async () => {
            while (confirmedVersion !== version) {
              const savingVersion = version, snapshot = structuredClone(fields());
              const now = nextWriteupTime(draft || previousDraft || baseSaved);
              const next = draft ? revisePassageWriteupDraft(draft, snapshot, {
                expected_revision: draft.revision, updated_at: now,
              }) : createPassageWriteupDraft({ id: writeupId, base_saved: baseSaved,
                ...snapshot, created_at: now, updated_at: now }, { previous: previousDraft });
              draft = await queuePassageWriteupWorkspaceWrite(() => savePassageWriteupDraft(ctx.state, next, {
                expected_revision: draft?.revision ?? previousDraft?.revision ?? 0,
                begin_session: !draft,
              }));
              previousDraft = draft;
              confirmedVersion = savingVersion;
            }
            wrap.dataset.draftStatus = "persisted";
            preserveVisibleWriterFocus(() => {
              persistence.textContent = "Draft kept in this profile. Saved notes change only when you choose Save.";
            });
            syncRecoveryControls();
            lifecycle?.settled();
          })().catch(error => {
            draftError = error;
            wrap.dataset.draftStatus = "error";
            preserveVisibleWriterFocus(() => {
              persistence.textContent = "Draft persistence not confirmed. Your writing remains here. " + error.message;
            });
            syncRecoveryControls();
            throw error;
          }).finally(() => { writing = null; });
          return writing;
        };
        lifecycle = registerPassageWriteupDraftEditor({ flush: () => flushDraft(),
          hasUnconfirmedChanges: () => confirmedVersion !== version || Boolean(draftError) });
        body.addEventListener("input", () => { rememberCaret(); changed(); });
        title.addEventListener("input", changed);
        for (const event of ["select", "keyup", "click", "blur"]) body.addEventListener(event, () => {
          const before = JSON.stringify(selection);
          rememberCaret();
          if (JSON.stringify(selection) !== before && (draft || version)) changed();
        });
        let scriptureRequest = 0;
        let draggedPassageId = null;
        let dragIntent = null;
        let queuePointerAction = false;
        const noticeForEdition = id => ctx.state.manifest?.translations?.find(row => row.id === id)?.license_note || "";

        function focusQueueAction(targetId, action) {
          if (queuePointerAction) return;
          const candidates = [...form.querySelectorAll("[data-queue-action]")].filter(node =>
            node.dataset.queueTargetId === targetId && !node.disabled);
          const next = candidates.find(node => node.dataset.queueAction === action) || candidates[0];
          if (next) next.focus({ preventScroll: true });
          else body.focus({ preventScroll: true });
          revealWithinStudy(next || body);
        }

        function revealWithinStudy(node) {
          const pane = wrap.closest("#detailContent");
          if (!pane || !node.isConnected) return;
          const bounds = pane.getBoundingClientRect(), rect = node.getBoundingClientRect();
          const top = bounds.top + pane.clientTop, bottom = top + pane.clientHeight;
          if (rect.top < top) pane.scrollTop += rect.top - top;
          else if (rect.bottom > bottom) pane.scrollTop += rect.bottom - bottom;
        }

        function visibleWithinStudy(node) {
          const pane = wrap.closest("#detailContent");
          if (!pane || !node?.isConnected) return false;
          const bounds = pane.getBoundingClientRect(), rect = node.getBoundingClientRect();
          const top = bounds.top + pane.clientTop;
          return rect.top >= top - 1 && rect.bottom <= top + pane.clientHeight + 1;
        }

        function preserveVisibleWriterFocus(update) {
          const focused = document.activeElement;
          const keepVisible = (focused === body || focused?.matches("[data-queue-action]")) &&
            visibleWithinStudy(focused);
          update();
          if (keepVisible) revealWithinStudy(focused);
        }

        function updatePlacement(targetId, placement, beforeId = null, focusAction = "placement") {
          if (pending || stale || !references.some(row => row.target.target_id === targetId)) return;
          let moved, reordered = references;
          try {
            moved = placeWriteupBlock(scriptureBlocks, targetId, placement, placement === "reference" ? null : beforeId);
            if (placement === "reference") reordered = placeSupportingReference(references, moved, targetId, beforeId);
          }
          catch (error) { announce(error.message, true); return; }
          if (JSON.stringify(moved) === JSON.stringify(scriptureBlocks) &&
              JSON.stringify(reordered) === JSON.stringify(references)) return;
          scriptureBlocks = moved;
          references = reordered;
          changed(); renderReferences();
          announce("Passage placement updated in the draft. Saved notes change only when you choose Save.");
          if (focusAction) focusQueueAction(targetId, focusAction);
        }

        function reorderQuotation(targetId, direction) {
          if (pending || stale) return;
          const next = stepWriteupBlock(scriptureBlocks, targetId, direction);
          if (JSON.stringify(next) === JSON.stringify(scriptureBlocks)) return;
          scriptureBlocks = next;
          changed(); renderReferences();
          announce("Scripture quotation order updated in the draft.");
          focusQueueAction(targetId, direction < 0 ? "up" : "down");
        }

        function reorderSupporting(targetId, direction) {
          if (pending || stale) return;
          const next = crossrefLinks.length
            ? stepRootSupportingReference(references, scriptureBlocks, crossrefLinks, targetId, direction)
            : stepSupportingReference(references, scriptureBlocks, targetId, direction);
          if (JSON.stringify(next) === JSON.stringify(references)) return;
          references = next;
          changed(); renderReferences();
          announce("Supporting reference order updated in the draft.");
          focusQueueAction(targetId, direction < 0 ? "up" : "down");
        }

        function removeAttached(targetId) {
          if (pending || stale) return;
          const removedIndex = [...form.querySelectorAll('[data-queue-action="remove"]')]
            .findIndex(node => node.dataset.queueTargetId === targetId);
          references = references.filter(row => row.target.target_id !== targetId);
          scriptureBlocks = scriptureBlocks.filter(block => block.target_id !== targetId);
          crossrefLinks = dropWriteupCrossReferenceTarget(crossrefLinks, targetId);
          changed(); renderReferences();
          announce("Passage removed. Its linked children remain as references unless separately removed; Saved notes are unchanged until Save.");
          const remaining = [...form.querySelectorAll('[data-queue-action="remove"]:not(:disabled)')];
          const next = remaining[Math.min(Math.max(0, removedIndex), remaining.length - 1)];
          (next || body).focus({ preventScroll: true });
          if (!queuePointerAction) revealWithinStudy(next || body);
        }

        // Drag is limited to a visible handle; the rest of the Scripture text
        // remains selectable. Keyboard buttons provide the same reorder actions.
        function dragHandle(targetId) {
          const handle = element("span", "passage-writeup-queue-handle", "⠿");
          handle.title = "Drag to reorder or change Scripture group";
          handle.setAttribute("aria-hidden", "true");
          handle.draggable = true;
          handle.addEventListener("dragstart", event => {
            if (pending || stale || activeWriteupReaderSelection() !== rowEditor ||
                !references.some(row => row.target.target_id === targetId)) {
              event.preventDefault(); return;
            }
            draggedPassageId = targetId;
            dragIntent = currentDetailIntent();
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", targetId);
            }
          });
          handle.addEventListener("dragend", () => { draggedPassageId = null; dragIntent = null; });
          return handle;
        }

        function wireQueueDrop(node, placement, beforeId = null) {
          const currentDrag = () => draggedPassageId && !pending && !stale &&
            activeWriteupReaderSelection() === rowEditor && isDetailIntentCurrent(dragIntent);
          node.addEventListener("dragover", event => {
            if (!currentDrag()) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          });
          node.addEventListener("drop", event => {
            if (!currentDrag()) return;
            event.preventDefault(); event.stopPropagation();
            const id = draggedPassageId;
            draggedPassageId = null;
            dragIntent = null;
            if (id === beforeId) return;
            // A drop in the bottom half of a card inserts after that card;
            // empty-group drops append. Keyboard movement stays equivalent.
            let before = beforeId;
            if (beforeId && event.clientY >
                node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2) {
              const group = placement === "reference"
                ? projectWriteupQueues(references, scriptureBlocks).supporting
                  .filter(row => !linkedCrossReferenceTargets(crossrefLinks).has(row.target.target_id))
                  .map(row => ({ target_id: row.target.target_id }))
                : scriptureBlocks.filter(block => block.placement === placement);
              const index = group.findIndex(block => block.target_id === beforeId);
              before = group[index + 1]?.target_id || null;
            }
            updatePlacement(id, placement, before, null);
            restoreCaret();
            revealWithinStudy(body);
          });
        }
        wireQueueDrop(above, "above");
        wireQueueDrop(below, "below");

        function queueButton(label, targetId, action, run, disabled = false) {
          const control = button(label, event => {
            queuePointerAction = event.detail > 0;
            try {
              run();
              if (queuePointerAction) { restoreCaret(); revealWithinStudy(body); }
            } finally { queuePointerAction = false; }
          }, "mini-button passage-writeup-queue-button");
          control.dataset.queueTargetId = targetId;
          control.dataset.queueAction = action;
          control.disabled = disabled || Boolean(pending) || stale;
          return control;
        }


        // Children are ordered *within* their source verse and are never
        // promoted into the Above/Below quote queues or duplicated in the
        // ordinary supporting-reference list.
        function stepLinkedChild(anchorId, childId, direction) {
          if (pending || stale) return;
          const next = stepWriteupCrossReference(crossrefLinks, anchorId, childId, direction);
          if (JSON.stringify(next) === JSON.stringify(crossrefLinks)) return;
          crossrefLinks = next;
          crossrefMetadataActive = true;
          changed(); renderReferences();
          announce("Cross-reference order updated in this draft.");
          const action = direction < 0 ? "up" : "down";
          const nextButton = [...form.querySelectorAll("[data-crossref-parent-id][data-queue-action]")]
            .find(node => node.dataset.crossrefParentId === anchorId &&
              node.dataset.queueTargetId === childId && node.dataset.queueAction === action);
          if (nextButton && !queuePointerAction) nextButton.focus({ preventScroll: true });
        }

        function removeLinkedChild(anchorId, childId) {
          if (pending || stale) return;
          const next = unlinkWriteupCrossReference(crossrefLinks, anchorId, childId);
          if (next.length === crossrefLinks.length) return;
          crossrefLinks = next;
          crossrefMetadataActive = true;
          // The x explicitly removes this child attachment. Retain an
          // underlying reference used by a separate parent or quotation.
          if (!crossrefLinks.some(link => link.child_target_id === childId) &&
              !scriptureBlocks.some(block => block.target_id === childId)) {
            references = references.filter(row => row.target.target_id !== childId);
          }
          changed(); renderReferences();
          announce("Cross reference removed from this source verse. Other sources are unchanged.");
        }

        const collapsedCrossrefGroups = new Set();
        function renderLinkedChildren(parentId) {
          const ids = crossReferenceChildren(crossrefLinks, parentId);
          if (!ids.length) return null;
          const parent = references.find(row => row.target.target_id === parentId);
          const details = element("details", "passage-writeup-linked-crossrefs");
          details.open = !collapsedCrossrefGroups.has(parentId);
          details.dataset.crossrefParentId = parentId;
          details.addEventListener("toggle", () => {
            if (!details.isConnected) return;
            if (details.open) collapsedCrossrefGroups.delete(parentId);
            else collapsedCrossrefGroups.add(parentId);
          });
          details.append(element("summary", "", "Cross references (" + ids.length + ")"));
          const rows = element("div", "passage-writeup-linked-list");
          rows.setAttribute("role", "list");
          rows.setAttribute("aria-label", "Cross references under " + labelForReference(ctx, parent));
          ids.forEach((childId, index) => {
            const row = references.find(entry => entry.target.target_id === childId);
            if (!row) return;
            const label = labelForReference(ctx, row);
            const entry = element("div", "passage-writeup-linked-child");
            entry.dataset.targetId = childId;
            entry.setAttribute("role", "listitem");
            const title = element("strong", "passage-writeup-linked-label", label);
            const actions = element("div", "passage-writeup-linked-actions");
            const up = queueButton("↑", childId, "up", () =>
              stepLinkedChild(parentId, childId, -1), index === 0);
            up.dataset.crossrefParentId = parentId;
            up.setAttribute("aria-label", "Move " + label + " earlier under " + labelForReference(ctx, parent));
            const down = queueButton("↓", childId, "down", () =>
              stepLinkedChild(parentId, childId, 1), index === ids.length - 1);
            down.dataset.crossrefParentId = parentId;
            down.setAttribute("aria-label", "Move " + label + " later under " + labelForReference(ctx, parent));
            const remove = queueButton("×", childId, "remove", () =>
              removeLinkedChild(parentId, childId));
            remove.dataset.crossrefParentId = parentId;
            remove.classList.add("passage-writeup-linked-remove");
            remove.setAttribute("aria-label", "Remove cross reference " + label + " from " + labelForReference(ctx, parent));
            actions.append(up, down, remove);
            const preview = element("div", "passage-writeup-linked-preview", "Verifying this edition…");
            entry.append(title, actions, preview);
            rows.append(entry);
            const renderedParent = parentId;
            void resolveScripturePassage(row.target.translation_id, row.target.reference).then(result => {
              if (!entry.isConnected || !crossrefLinks.some(link =>
                  link.anchor_target_id === renderedParent && link.child_target_id === childId)) return;
              const expected = row.target.reference, verses = result?.verses || [];
              if (result?.status !== "available" ||
                  result.translation_id !== row.target.translation_id ||
                  verses.length !== expected.verse_end - expected.verse_start + 1 ||
                  !verses.every((verse, i) =>
                    verse.chapter === expected.chapter && verse.verse === expected.verse_start + i &&
                    typeof verse.text === "string" && verse.text.trim())) {
                preview.textContent = "This passage cannot currently be verified in the selected edition.";
                return;
              }
              preview.replaceChildren(...verses.map(verse =>
                element("p", "", verse.chapter + ":" + verse.verse + " " + verse.text)));
            }).catch(() => {
              if (entry.isConnected) preview.textContent = "Passage preview unavailable; the attachment is retained.";
            });
          });
          details.append(rows);
          return details;
        }
        async function renderScripture() {
          const request = ++scriptureRequest;
          const groups = projectWriteupQueues(references, scriptureBlocks);
          for (const [placement, group, rows] of [
            ["above", above, groups.above], ["below", below, groups.below],
          ]) {
            group.replaceChildren(element("h3", "passage-writeup-queue-heading",
              placement === "above" ? "Scripture above writing" : "Scripture below writing"));
            if (!rows.length) {
              group.append(element("p", "passage-writeup-queue-empty",
                "Drag a reference here or choose Quote " + placement + " below."));
            }
          }
          for (const block of scriptureBlocks) {
            const reference = references.find(row => row.target.target_id === block.target_id);
            if (!reference) continue;
            const label = labelForReference(ctx, reference);
            const groupIds = scriptureBlocks.filter(item => item.placement === block.placement)
              .map(item => item.target_id);
            const position = groupIds.indexOf(block.target_id);
            const card = element("figure", "passage-writeup-scripture");
            card.dataset.targetId = block.target_id;
            const caption = element("figcaption", "passage-writeup-queue-caption");
            caption.append(dragHandle(block.target_id),
              element("span", "passage-writeup-queue-label", label));
            const actions = element("div", "passage-writeup-queue-tools");
            const up = queueButton("↑", block.target_id, "up", () =>
              reorderQuotation(block.target_id, -1), position <= 0);
            up.setAttribute("aria-label", "Move earlier " + label);
            const down = queueButton("↓", block.target_id, "down", () =>
              reorderQuotation(block.target_id, 1), position >= groupIds.length - 1);
            down.setAttribute("aria-label", "Move later " + label);
            const other = block.placement === "above" ? "below" : "above";
            const across = queueButton(other === "above" ? "Above" : "Below",
              block.target_id, "placement", () => updatePlacement(block.target_id, other));
            across.setAttribute("aria-label", "Move " + label + " " + other + " writing");
            const citation = queueButton("Reference", block.target_id, "reference", () =>
              updatePlacement(block.target_id, "reference", null, "reference"));
            citation.setAttribute("aria-label", "Keep " + label + " as reference only");
            const remove = queueButton("×", block.target_id, "remove", () =>
              removeAttached(block.target_id));
            remove.setAttribute("aria-label", "Remove passage " + label);
            actions.append(up, down, across, citation, remove);
            caption.append(actions);
            card.append(caption);
            wireQueueDrop(card, block.placement, block.target_id);
            const quote = element("blockquote", "", "Verifying the complete passage…");
            card.append(quote);
            const linked = renderLinkedChildren(block.target_id);
            if (linked) card.append(linked);
            (block.placement === "above" ? above : below).append(card);
            void resolveWriteupScripture(reference, resolveScripturePassage).then(result => {
              if (request !== scriptureRequest || !card.parentNode) return;
              const focused = document.activeElement;
              const keepFocusVisible = (focused === body || focused?.matches("[data-queue-action]")) &&
                visibleWithinStudy(focused);
              quote.replaceChildren();
              card.dataset.scriptureStatus = result.status;
              if (result.status !== "available") {
                quote.append(element("p", "",
                  "This exact passage cannot currently be verified. Your writing and reference are retained; no other edition was substituted."));
                card.append(button("Retry Scripture", () => void renderScripture()));
                if (keepFocusVisible) revealWithinStudy(focused);
                return;
              }
              for (const verse of result.verses) {
                const line = element("p");
                line.append(element("span", "passage-writeup-verse-number",
                  verse.chapter + ":" + verse.verse + " "), document.createTextNode(verse.text));
                quote.append(line);
              }
              const notice = noticeForEdition(reference.target.edition_id);
              if (notice) card.append(element("p", "passage-writeup-note", notice));
              if (keepFocusVisible) revealWithinStudy(focused);
            });
          }
        }
        const referenceSection = element("fieldset", "passage-writeup-references");
        referenceSection.append(element("legend", "", "Referenced Scripture"));
        referenceSection.firstElementChild.textContent = "Supporting references";
        referenceSection.dataset.quoteQueue = "reference";
        wireQueueDrop(referenceSection, "reference");
        const selectedReferences = element("div", "passage-writeup-reference-list");
        selectedReferences.setAttribute("role", "list");
        selectedReferences.setAttribute("aria-label", "Supporting references only");
        const emptyReferences = element("p", "passage-writeup-note");
        function renderReferences() {
          selectedReferences.replaceChildren();
          const groups = projectWriteupQueues(references, scriptureBlocks);
          const nestedChildren = linkedCrossReferenceTargets(crossrefLinks);
          const supportingParents = groups.supporting.filter(row => !nestedChildren.has(row.target.target_id));
          emptyReferences.textContent = references.length
            ? "No reference-only passages. Quoted passages appear above or below your writing."
            : "Select Reader verses or use Add another passage. References are initially citation only.";
          emptyReferences.hidden = supportingParents.length > 0;
          supportingParents.forEach((row, index) => {
            const label = labelForReference(ctx, row);
            const targetId = row.target.target_id;
            const item = element("div", "passage-writeup-reference passage-writeup-supporting-reference");
            item.setAttribute("role", "listitem");
            item.dataset.targetId = targetId;
            wireQueueDrop(item, "reference", targetId);
            item.append(dragHandle(targetId), element("span", "passage-writeup-queue-label", label));
            const actions = element("div", "passage-writeup-queue-tools");
            const up = queueButton("↑", targetId, "up", () =>
              reorderSupporting(targetId, -1), index === 0);
            up.setAttribute("aria-label", "Move earlier supporting reference " + label);
            const down = queueButton("↓", targetId, "down", () =>
              reorderSupporting(targetId, 1), index === supportingParents.length - 1);
            down.setAttribute("aria-label", "Move later supporting reference " + label);
            const toAbove = queueButton("Quote above", targetId, "placement", () =>
              updatePlacement(targetId, "above"));
            toAbove.setAttribute("aria-label", "Quote " + label + " above writing");
            const toBelow = queueButton("Quote below", targetId, "placement", () =>
              updatePlacement(targetId, "below"));
            toBelow.setAttribute("aria-label", "Quote " + label + " below writing");
            const remove = queueButton("×", targetId, "remove", () => removeAttached(targetId));
            remove.setAttribute("aria-label", "Remove passage " + label);
            actions.append(up, down, toAbove, toBelow, remove);
            item.append(actions);
            const linked = renderLinkedChildren(targetId);
            if (linked) item.append(linked);
            selectedReferences.append(item);
          });
          syncReferenceControls();
          void renderScripture();
          rowSelection?.refresh();
        }
        referenceSection.append(selectedReferences, emptyReferences);
        const currentHint = element("p", "passage-writeup-note");

        // Read-only discovery uses the existing Reader cross-reference pack.
        // A label alone is not authoritative Scripture: all previews and
        // attachments use the edition-scoped passage resolver.
        const crossrefs = element("details", "passage-writeup-crossrefs");
        crossrefs.open = true;
        crossrefs.dataset.loadState = "idle";
        const crossrefSummary = element("summary", "", "Cross references");
        const crossrefStatus = element("p", "passage-writeup-note",
          "Choose a Reader verse to see its cross references.");
        crossrefStatus.setAttribute("role", "status");
        const attachCrossrefSource = button("Attach selected source verse", () => {
          const source = sourceForCrossrefs();
          if (source) void addVerifiedTarget(source, "crossref-source");
        }, "mini-button passage-writeup-crossref-source");
        attachCrossrefSource.hidden = true;
        const crossrefList = element("div", "passage-writeup-crossref-list");
        crossrefList.setAttribute("role", "list");
        crossrefList.setAttribute("aria-label", "Verified cross-reference suggestions");
        const crossrefMore = button("Show more cross references", () => showMoreCrossrefs());
        crossrefMore.hidden = true;
        const crossrefRetry = button("Retry cross references", () => void loadCrossrefs());
        crossrefRetry.hidden = true;
        crossrefs.append(crossrefSummary, crossrefStatus,
          attachCrossrefSource, crossrefList, crossrefMore, crossrefRetry);
        let crossrefRequest = 0;
        let crossrefContext = null;
        let crossrefRowSource = null;
        let crossrefCandidates = [];
        let crossrefVisibleCount = 0;
        let crossrefActionSyncs = [];
        const crossrefPageSize = 10;

        function sourceForCrossrefs() {
          const row = crossrefRowSource;
          if (row && row.route === window.location.hash &&
              row.profile === ctx.state.userStorageProfile &&
              row.target.translation_id === ctx.state.translationId &&
              row.target.reference.book_id === ctx.state.bookId &&
              row.target.reference.chapter === Number(ctx.state.chapter)) return row.target;
          crossrefRowSource = null;
          const current = currentPassageTarget(ctx.state);
          if (current) return current;
          // Never infer a source from the first attached verse of a chapter.
          // The owner must deliberately select the Reader verse.
          return null;
        }

        function crossrefIsCurrent() {
          const current = crossrefContext;
          return Boolean(current && crossrefs.open && wrap.isConnected && !stale &&
            rowEditor && activeWriteupReaderSelection() === rowEditor &&
            ctx.state.translationId === current.translation &&
            sourceForCrossrefs()?.target_id === current.sourceId &&
            ctx.state.bookId === current.book &&
            Number(ctx.state.chapter) === current.chapter &&
            ctx.state.userStorageProfile === current.profile &&
            window.location.hash === current.route &&
            isDetailIntentCurrent(current.intent));
        }

        function showMoreCrossrefs() {
          if (!crossrefIsCurrent() || pending || stale) return;
          const request = crossrefRequest;
          const source = sourceForCrossrefs();
          const sourceLabel = labelForReference(ctx, { target: source });
          const next = Math.min(crossrefCandidates.length, crossrefVisibleCount + crossrefPageSize);
          for (let index = crossrefVisibleCount; index < next; index += 1) {
            const { target, label, source: origin } = crossrefCandidates[index];
            const card = element("div", "passage-writeup-crossref-card");
            card.setAttribute("role", "listitem");
            card.dataset.targetId = target.target_id;
            const heading = element("strong", "passage-writeup-crossref-label", label);
            const preview = element("div", "passage-writeup-crossref-preview",
              "Verifying the passage in " + target.edition_id.toUpperCase() + "…");
            const add = button("+ Add under " + sourceLabel, () =>
              void attachLinkedTarget(target), "mini-button passage-writeup-crossref-pick");
            add.setAttribute("aria-label", "Attach " + label + " as a cross reference under " + sourceLabel);
            const status = element("span", "passage-writeup-crossref-state");
            const actions = element("div", "passage-writeup-crossref-actions");
            actions.append(add, status);
            const meta = element("span", "passage-writeup-note",
              origin === "treasury" ? "Treasury" : "Cross reference");
            card.append(heading, meta, preview, actions);
            crossrefList.append(card);
            let ready = false;
            const sync = () => {
              const anchored = Boolean(source && references.some(row =>
                row.target.target_id === source.target_id));
              const linked = crossrefLinks.some(link =>
                link.anchor_target_id === source?.target_id &&
                link.child_target_id === target.target_id);
              const quoted = scriptureBlocks.some(block => block.target_id === target.target_id);
              add.textContent = linked ? "✓ Linked beneath " + sourceLabel : "+ Add under " + sourceLabel;
              add.disabled = Boolean(pending) || stale || !ready || linked || quoted ||
                !anchored || !crossrefIsCurrent() ||
                (!references.some(row => row.target.target_id === target.target_id) && references.length >= 64);
              status.textContent = linked ? "Saved in this draft's cross references" :
                quoted ? "This verse is already a quotation; move it to Supporting references first." :
                  !anchored ? "Attach the selected source verse first." : "";
            };
            crossrefActionSyncs.push(sync);
            sync();
            void resolveScripturePassage(target.translation_id, target.reference)
              .then(result => {
                if (request !== crossrefRequest || !card.isConnected || !crossrefIsCurrent()) return;
                preview.replaceChildren();
                const expected = target.reference, verses = result?.verses || [];
                if (result?.status !== "available" ||
                    result.translation_id !== target.translation_id ||
                    verses.length !== expected.verse_end - expected.verse_start + 1 ||
                    !verses.every((verse, i) =>
                      verse.chapter === expected.chapter &&
                      verse.verse === expected.verse_start + i &&
                      typeof verse.text === "string" && verse.text.trim())) {
                  preview.textContent = result?.message ||
                    "The complete passage is not available in this edition.";
                  return;
                }
                for (const verse of verses) {
                  preview.append(element("p", "", verse.chapter + ":" + verse.verse + " " + verse.text));
                }
                ready = true;
                sync();
              }).catch(() => {
                if (request !== crossrefRequest || !card.isConnected || !crossrefIsCurrent()) return;
                preview.textContent = "The passage could not be verified. Nothing can be attached.";
              });
          }
          crossrefVisibleCount = next;
          crossrefMore.hidden = next >= crossrefCandidates.length;
          syncCrossrefControls();
        }

        async function attachLinkedTarget(target) {
          if (!crossrefIsCurrent() || pending || stale || !wrap.isConnected) return;
          const source = sourceForCrossrefs();
          const anchorId = source?.target_id, childId = target?.target_id;
          if (!anchorId || !childId || anchorId === childId ||
              source.target_type !== "verse" ||
              !references.some(row => row.target.target_id === anchorId)) {
            announce("Attach a selected single Reader verse before linking its cross references.", true);
            return;
          }
          if (crossrefLinks.some(link => link.anchor_target_id === anchorId &&
              link.child_target_id === childId)) return;
          if (scriptureBlocks.some(block => block.target_id === childId)) {
            announce("This passage is a quotation. Keep it as a supporting reference before linking it.", true);
            return;
          }
          const already = references.some(row => row.target.target_id === childId);
          if ((!already && references.length >= 64) || crossrefLinks.length >= 128) {
            announce("The write-up has reached its passage or link limit.", true);
            return;
          }
          const request = ++referenceRequest, intent = currentDetailIntent();
          pendingReferenceOrigin = "crossrefs";
          setPending("reference");
          announce("Verifying the exact cross-reference text in the Reader edition…");
          let verified;
          try { verified = await resolveScripturePassage(target.translation_id, target.reference); }
          catch { verified = { status: "error" }; }
          finally {
            if (request === referenceRequest) {
              pendingReferenceOrigin = null;
              setPending("");
            }
          }
          if (request !== referenceRequest || !isDetailIntentCurrent(intent) ||
              !crossrefIsCurrent() || sourceForCrossrefs()?.target_id !== anchorId) return;
          const expected = target.reference, verses = verified?.verses || [];
          if (verified?.status !== "available" ||
              verified.translation_id !== target.translation_id ||
              verses.length !== expected.verse_end - expected.verse_start + 1 ||
              !verses.every((verse, i) =>
                verse.chapter === expected.chapter && verse.verse === expected.verse_start + i &&
                typeof verse.text === "string" && verse.text.trim())) {
            announce("This cross reference is unavailable in the selected edition; nothing was added.", true);
            return;
          }
          const nextReferences = already ? references : [...references,
            { target, source_pack_id: null, source_revision: null }];
          let nextLinks;
          try {
            nextLinks = linkWriteupCrossReference(nextReferences, crossrefLinks, anchorId,
              childId, scriptureBlocks);
          } catch (error) {
            announce(error.message, true);
            return;
          }
          if (nextLinks.length === crossrefLinks.length) return;
          references = nextReferences;
          crossrefLinks = nextLinks;
          crossrefMetadataActive = true;
          changed();
          renderReferences();
          syncCrossrefControls();
          announce("Cross reference added beneath " + labelForReference(ctx, { target: source }) +
            ". It remains until removed.");
        }

        syncCrossrefControls = () => {
          const source = sourceForCrossrefs();
          const anchored = Boolean(source && references.some(row => row.target.target_id === source.target_id));
          attachCrossrefSource.hidden = !source || anchored || !crossrefIsCurrent();
          attachCrossrefSource.disabled = Boolean(pending) || stale || !crossrefIsCurrent();
          if (source) attachCrossrefSource.textContent = "Attach " +
            labelForReference(ctx, { target: source }) + " as source verse";
          for (const update of crossrefActionSyncs) update();
          crossrefMore.disabled = Boolean(pending) || stale;
          crossrefRetry.disabled = Boolean(pending) || stale;
        };

        async function loadCrossrefs() {
          if (!crossrefs.open || !wrap.isConnected) return;
          const source = sourceForCrossrefs();
          const request = ++crossrefRequest;
          crossrefContext = null;
          crossrefCandidates = [];
          crossrefActionSyncs = [];
          crossrefVisibleCount = 0;
          crossrefList.replaceChildren();
          crossrefMore.hidden = true;
          crossrefRetry.hidden = true;
          crossrefs.dataset.loadState = "idle";
          crossrefSummary.textContent = "Cross references";
          if (!source) {
            crossrefStatus.textContent = "Select a Reader verse to see its cross references. No verse is assumed.";
            return;
          }
          if (source.target_type !== "verse") {
            crossrefStatus.textContent = "Select one Reader verse to see its cross references.";
            return;
          }
          crossrefSummary.textContent = "Cross references for " +
            labelForReference(ctx, { target: source });
          if (ctx.isFeatureEnabled?.("cross-references") === false ||
              ctx.canUseCapability?.("crossrefs") === false) {
            crossrefStatus.textContent = "Cross references are not available in this profile.";
            return;
          }
          const state = ctx.state;
          crossrefContext = { translation: state.translationId, book: state.bookId,
            sourceId: source.target_id,
            chapter: Number(state.chapter), profile: state.userStorageProfile,
            route: window.location.hash, intent: currentDetailIntent() };
          crossrefs.dataset.loadState = "loading";
          crossrefStatus.textContent = "Loading cross references for the selected Reader verse…";
          let loaded;
          try { loaded = await ctx.ensureReaderDataset("crossrefs"); }
          catch { loaded = { status: "error" }; }
          if (request !== crossrefRequest || !crossrefIsCurrent()) return;
          syncCrossrefControls();
          if (loaded?.status !== "loaded") {
            crossrefs.dataset.loadState = "unavailable";
            crossrefStatus.textContent = loaded?.status === "unavailable"
              ? "Cross-reference data is not available in this profile."
              : "Cross references could not be loaded. Retry without changing the write-up.";
            crossrefRetry.hidden = loaded?.status !== "error";
            return;
          }
          const data = loaded.data?.verses?.[source.reference.chapter + ":" + source.reference.verse_start];
          const rows = [...(data?.cross_references || []), ...(data?.treasury || [])];
          const seen = new Set();
          let unmapped = 0;
          for (const item of rows.slice(0, 80)) {
            const first = Number(item?.verse_start), last = Number(item?.verse_end ?? item?.verse_start);
            const chapter = Number(item?.chapter), finalChapter = Number(item?.chapter_end ?? item?.chapter);
            const sourceLabel = String(item?.label || "");
            // The existing parser checks both the displayed book identity and
            // the full numeric span. Do not trust a label that describes a
            // different passage, a shortened comma-list or an ambiguous alias.
            const parsedLabels = sourceLabel
              ? extractScriptureReferences(sourceLabel, ctx.state.manifest?.books || [])
              : [];
            const parsed = parsedLabels.length === 1 && !parsedLabels[0].unsupported
              ? parsedLabels[0].reference : null;
            if (!ctx.findBook(item?.book_id) ||
                ![first, last, chapter, finalChapter].every(n => Number.isSafeInteger(n) && n > 0) ||
                finalChapter !== chapter || last < first ||
                (sourceLabel && (!parsed || parsed.book_id !== item.book_id ||
                  parsed.chapter !== chapter || parsed.chapter_end !== finalChapter ||
                  parsed.verse_start !== first || parsed.verse_end !== last))) {
              unmapped += 1;
              continue;
            }
            const input = { translation_id: source.translation_id, book_id: item.book_id,
              chapter, verse_start: first, verse_end: last };
            let target;
            try {
              target = last === first ? createVerseTarget(input) : createVerseRangeTarget(input);
            } catch { unmapped += 1; continue; }
            if (seen.has(target.target_id)) continue;
            seen.add(target.target_id);
            crossrefCandidates.push({
              target, label: labelForReference(ctx, { target }), source: item.source,
            });
          }
          crossrefs.dataset.loadState = "ready";
          crossrefStatus.textContent = crossrefCandidates.length
            ? "Read the exact " + source.edition_id.toUpperCase() +
              " passage, then add it beneath the selected Reader verse." +
              (unmapped ? " Some multi-part or unmapped labels are excluded." : "")
            : "No directly attachable cross references were found for this Reader verse." +
              (unmapped ? " Some labels are not completely mapped." : "");
          showMoreCrossrefs();
        }
        refreshCrossrefs = () => { if (crossrefs.open) void loadCrossrefs(); };
        crossrefs.addEventListener("toggle", () => {
          if (!crossrefs.open) {
            crossrefRequest += 1;
            crossrefContext = null;
            if (pending === "reference" && pendingReferenceOrigin === "crossrefs") {
              referenceRequest += 1;
              pendingReferenceOrigin = null;
              setPending("");
              announce("Cross-reference attachment cancelled. No passage was added.");
            }
          } else if (crossrefs.dataset.loadState !== "loading") {
            refreshCrossrefs();
          }
        });
        const chooser = element("details", "passage-writeup-chooser");
        chooser.dataset.loadState = "idle";
        const chooseSummary = element("summary", "", "Add another passage");
        const choiceStatus = element("p", "passage-writeup-note", "Choose a translation, book and verse or range.");
        choiceStatus.setAttribute("role", "status");
        const choiceFields = element("div", "passage-writeup-reference-form");
        const choicePreview = element("div", "passage-writeup-choice-preview",
          "Choose a passage to preview its text before adding.");
        choicePreview.dataset.status = "idle";
        choicePreview.setAttribute("aria-live", "polite");
        const edition = element("select");
        edition.setAttribute("aria-label", "Passage translation");
        for (const translation of ctx.state.manifest?.translations || []) {
          const opt = element("option", "", translation.code || translation.id.toUpperCase());
          opt.value = translation.id;
          edition.append(opt);
        }
        edition.value = ctx.state.translationId;
        const book = element("select");
        book.setAttribute("aria-label", "Passage book");
        for (const entry of ctx.state.manifest?.books || []) {
          const opt = element("option", "", entry.name);
          opt.value = entry.id;
          book.append(opt);
        }
        book.value = ctx.state.bookId;
        const chapter = element("select");
        chapter.setAttribute("aria-label", "Passage chapter");
        const start = element("select");
        start.setAttribute("aria-label", "First verse");
        const end = element("select");
        end.setAttribute("aria-label", "Last verse (optional)");
        choiceFields.append(field("Translation", edition), field("Book", book),
          field("Chapter", chapter), field("First verse", start),
          field("Last verse (optional)", end));
        let choicesBook = null;
        let choicesRequest = 0;
        function choicesMatch() {
          return chooser.dataset.loadState === "ready" &&
            choicesBook?.translation?.id === edition.value && choicesBook?.book?.id === book.value;
        }
        function fillNumbers(select, values, preferred, emptyLabel = null) {
          select.replaceChildren();
          if (emptyLabel !== null) {
            const empty = element("option", "", emptyLabel);
            empty.value = "";
            select.append(empty);
          }
          for (const value of values) {
            const opt = element("option", "", String(value));
            opt.value = String(value);
            select.append(opt);
          }
          if ([...select.options].some(opt => opt.value === String(preferred))) select.value = String(preferred);
        }
        function renderChoicePreview() {
          choicePreview.replaceChildren();
          choicePreview.dataset.status = "unavailable";
          if (!choicesMatch()) {
            choicePreview.textContent = "Choose an available passage to preview.";
            return;
          }
          const verseData = choicesBook.chapters?.[chapter.value] || {};
          const first = Number(start.value);
          const last = end.value ? Number(end.value) : first;
          const text = [];
          for (let verse = first; verse <= last; verse += 1) {
            const value = verseData[String(verse)];
            if (!Number.isSafeInteger(verse) || verse < 1 ||
                typeof value !== "string" || !value.trim()) {
              choicePreview.textContent = "The complete selected passage is unavailable.";
              return;
            }
            text.push({ verse, value });
          }
          if (!text.length) {
            choicePreview.textContent = "Select a verse to preview.";
            return;
          }
          const name = ctx.findBook(book.value)?.name || book.value;
          choicePreview.append(element("strong", "", "Preview · " + name + " " +
            chapter.value + ":" + first + (last > first ? "–" + last : "") +
            " [" + edition.value.toUpperCase() + "]"));
          for (const line of text) {
            choicePreview.append(element("p", "", line.verse + " " + line.value));
          }
          choicePreview.dataset.status = "ready";
        }
        function updateLastVerse() {
          const preferred = end.value;
          const values = verseChoices(choicesBook?.chapters?.[chapter.value])
            .filter(value => value > Number(start.value));
          fillNumbers(end, values, preferred, "Single verse");
          renderChoicePreview();
          syncReferenceControls();
        }
        function updateVerses(preferred = start.value) {
          fillNumbers(start, verseChoices(choicesBook?.chapters?.[chapter.value]), preferred);
          updateLastVerse();
        }
        function interruptChoices() {
          choicesRequest += 1;
          choicesBook = null;
          chooser.dataset.loadState = "interrupted";
          choiceStatus.textContent = "Passage choices interrupted. Choose Retry passage choices.";
          syncReferenceControls();
        }
        async function loadChoices() {
          if (stale || !wrap.isConnected || !chooser.open) return;
          const translationId = edition.value, bookId = book.value;
          const request = ++choicesRequest;
          const detailIntent = currentDetailIntent();
          const preferredChapter = chapter.value || String(ctx.state.chapter);
          const preferredVerse = start.value;
          choicesBook = null;
          chooser.dataset.loadState = "loading";
          choicePreview.dataset.status = "idle";
          choicePreview.textContent = "Loading the selected edition...";
          choiceStatus.textContent = "Loading available chapters and verses...";
          chapter.replaceChildren(); start.replaceChildren(); end.replaceChildren();
          syncReferenceControls();
          let loaded;
          try { loaded = await fetchVerseBook(translationId, bookId); }
          catch { loaded = null; }
          if (request !== choicesRequest) return;
          if (!wrap.isConnected || !chooser.open || !isDetailIntentCurrent(detailIntent) ||
              edition.value !== translationId || book.value !== bookId) {
            interruptChoices();
            return;
          }
          const numbers = loaded?.translation?.id === translationId && loaded?.book?.id === bookId
            ? Object.keys(loaded.chapters || {}).map(Number)
              .filter(n => Number.isSafeInteger(n) && n > 0 && verseChoices(loaded.chapters[String(n)]).length)
              .sort((a, b) => a - b) : [];
          if (!numbers.length) {
            chooser.dataset.loadState = "unavailable";
            choiceStatus.textContent = "Passage choices are unavailable in this edition. Choose another book or retry.";
            syncReferenceControls();
            return;
          }
          choicesBook = loaded;
          chooser.dataset.loadState = "ready";
          fillNumbers(chapter, numbers, preferredChapter);
          updateVerses(preferredVerse);
          choiceStatus.textContent = "Choose a single verse or an inclusive range. Reader location stays unchanged.";
          syncReferenceControls();
        }
        const retryChoices = button("Retry passage choices", () => void loadChoices());
        retryChoices.hidden = true;
        chapter.addEventListener("change", () => updateVerses());
        start.addEventListener("change", updateLastVerse);
        end.addEventListener("change", () => { renderChoicePreview(); syncReferenceControls(); });
        edition.addEventListener("change", () => void loadChoices());
        book.addEventListener("change", () => void loadChoices());
        chooser.addEventListener("toggle", () => {
          if (chooser.open && chooser.dataset.loadState === "idle") void loadChoices();
          else if (!chooser.open && chooser.dataset.loadState === "loading") interruptChoices();
          if (!chooser.open && pending === "reference" && pendingReferenceOrigin === "chooser") {
            referenceRequest += 1;
            pendingReferenceOrigin = null;
            setPending("");
            announce("Passage check interrupted. Reopen Add another passage to retry.", true);
          }
        });
        const add = button("Add passage", () => {
          if (pending || stale || !wrap.isConnected || !choicesMatch() ||
              choicePreview.dataset.status !== "ready") return;
          const chapterNumber = Number(chapter.value);
          const firstVerse = Number(start.value);
          const lastVerse = end.value ? Number(end.value) : firstVerse;
          const available = verseChoices(choicesBook?.chapters?.[chapter.value]);
          if (!ctx.state.manifest?.books?.some(row => row.id === book.value) ||
              !ctx.state.manifest?.translations?.some(row => row.id === edition.value) ||
              !Number.isSafeInteger(chapterNumber) || chapterNumber < 1 ||
              !Number.isSafeInteger(firstVerse) || firstVerse < 1 ||
              !Number.isSafeInteger(lastVerse) || lastVerse < firstVerse ||
              !available.includes(firstVerse) || !available.includes(lastVerse) ||
              references.length >= 64) {
            announce("Choose a valid edition and ordered chapter/verse range (at most 64).", true);
            return;
          }
          const input = { translation_id: edition.value, book_id: book.value,
            chapter: chapterNumber, verse_start: firstVerse, verse_end: lastVerse };
          void addVerifiedTarget(lastVerse > firstVerse ? createVerseRangeTarget(input) : createVerseTarget(input), "chooser");
        });
        async function addVerifiedTarget(target, origin, rowIntent = null) {
          if (pending || stale || !wrap.isConnected) return;
          if (!target || references.length >= 64 ||
              references.some(ref => ref.target.target_id === target.target_id)) {
            announce("This passage is invalid or already in the write-up.", true);
            return;
          }
          const request = ++referenceRequest;
          const detailIntent = currentDetailIntent();
          pendingReferenceOrigin = origin;
          setPending("reference");
          announce("Checking the exact passage in the selected translation...");
          let verified;
          try { verified = await resolveScripturePassage(target.translation_id, target.reference); }
          catch { verified = { status: "error" }; }
          finally {
            if (request === referenceRequest) {
              pendingReferenceOrigin = null;
              setPending("");
            }
          }
          if (request !== referenceRequest) return;
          if (!wrap.isConnected || !isDetailIntentCurrent(detailIntent) ||
              (origin === "chooser" && !chooser.open) ||
              (["crossrefs", "crossref-source"].includes(origin) && !crossrefIsCurrent()) ||
              (origin === "row" && !rowIntent?.isCurrent()) ||
              (origin === "initial" &&
                currentPassageTarget(ctx.state)?.target_id !== target.target_id)) {
            announce("Passage check interrupted. Choose Add passage to retry.", true);
            return;
          }
          if (verified?.status !== "available" || verified.translation_id !== target.translation_id ||
              (origin === "row" && (verified.verses?.length !== 1 ||
                verified.verses[0].chapter !== target.reference.chapter ||
                verified.verses[0].verse !== target.reference.verse_start ||
                typeof verified.verses[0].text !== "string" || !verified.verses[0].text.trim()))) {
            announce("The full passage is unavailable in that edition. Nothing was added.", true);
            return;
          }
          if (origin === "word") {
            const { word, start, end, code, translationId, ref, chapter, verse } = wordCitation;
            const passage = verified.verses?.[0];
            if (passage?.chapter !== chapter || passage.verse !== verse ||
                passage.text?.slice(start, end) !== word) {
              announce("The selected wording could not be verified. No citation was added.", true);
              return;
            }
            const prefix = "“" + word + "” · " + translationId.toUpperCase() + " " + ref + " · " + code + "\n\n";
            if (prefix.length + body.value.length > body.maxLength) {
              announce("There is no space for this citation.", true);
              return;
            }
            const caret = body.selectionStart;
            body.value = prefix + body.value;
            body.setSelectionRange(caret + prefix.length, caret + prefix.length);
            rememberCaret();
          }
          references = [...references, { target, source_pack_id: null, source_revision: null }];
          changed();
          renderReferences();
          // An auto-filled suggestion alone is not an unsaved user edit.
          // Keep the original baseline if the owner has already started typing.
          if (origin === "initial" && !saved && !body.value &&
              !title.value && selectedTagIds().length === 0) {
            originalFields = JSON.stringify([title.value, body.value, selectedTagIds(), references, scriptureBlocks, crossrefLinks]);
          }
          if (origin === "chooser") {
            chooser.open = false;
            restoreCaret();
          } else if (origin !== "initial" && origin !== "row" && origin !== "crossref-source") restoreCaret();
          announce(origin === "word" ? "Word and verse verified in " + wordCitation.translationId.toUpperCase() + "."
            : origin === "initial"
            ? "The selected Reader verse was attached to the new write-up. Add more passages or remove it."
            : "Verified passage added. Scripture text is not included in the saved note.");
        }
        chooser.append(chooseSummary, choiceStatus, choiceFields, choicePreview, retryChoices, add);
        referenceSection.append(currentHint, crossrefs, chooser);
        form.append(referenceSection, options);
        syncReferenceControls = () => {
          const locked = Boolean(pending) || stale;
          currentHint.textContent = references.length >= 64
            ? "This note has 64 passages. Remove one before adding another."
            : "Click or tap a Reader verse to attach or remove it. Use Add another passage for another book, translation, or range.";
          const ready = choicesMatch() && choicePreview.dataset.status === "ready";
          for (const control of [chapter, start, end]) control.disabled = locked || !choicesMatch();
          add.disabled = locked || !ready;
          retryChoices.hidden = !["unavailable", "interrupted"].includes(chooser.dataset.loadState);
          retryChoices.disabled = locked || chooser.dataset.loadState === "loading";
          chooser.setAttribute("aria-busy", String(chooser.dataset.loadState === "loading"));
          syncCrossrefControls();
        };
        renderReferences();
        renderTags();
        syncReferenceControls();
        const profile = ctx.state.userStorageProfile;
        const readerIdentity = () => JSON.stringify([ctx.state.translationId, ctx.state.bookId,
          ctx.state.chapter, window.location.hash]);
        let rowRoute = readerIdentity();
        rowEditor = {
          isCurrent: () => form.isConnected && !completed && !stale &&
            ctx.state.userStorageProfile === profile && readerIdentity() === rowRoute,
          targetForRow: row => {
            const verse = Number(row.dataset.verse), state = ctx.state;
            if (!rowEditor.isCurrent() || !Number.isSafeInteger(verse) || verse < 1 ||
                state.verseBook?.translation?.id !== state.translationId ||
                state.verseBook?.book?.id !== state.bookId ||
                row.dataset.refKey !== `${state.bookId}:${Number(state.chapter)}:${verse}` ||
                typeof state.verseBook.chapters?.[String(state.chapter)]?.[String(verse)] !== "string") return null;
            return createVerseTarget({ translation_id: state.translationId, book_id: state.bookId,
              chapter: Number(state.chapter), verse_start: verse, verse_end: verse });
          },
          contains: target => references.some(row => {
            const ref = row.target.reference, wanted = target.reference;
            return row.target.edition_id === target.edition_id && ref.book_id === wanted.book_id &&
              ref.chapter === wanted.chapter && ref.verse_start <= wanted.verse_start &&
              ref.verse_end >= wanted.verse_start;
          }),
          interrupt: () => {
            draggedPassageId = null;
            dragIntent = null;
            if (pending !== "reference") return;
            referenceRequest += 1;
            pendingReferenceOrigin = null;
            setPending("");
            announce("Passage check interrupted. Nothing was changed; select a verse to retry.", true);
          },
          toggle: async (target, { keyboard }) => {
            if (!rowEditor.isCurrent()) return;
            // Reader-row selection is intercepted by the writer and does not
            // update activeReferenceContext. Explicitly honor the clicked row
            // as the cross-reference source, including when toggling it off.
            crossrefRowSource = { target, route: window.location.hash,
              profile: ctx.state.userStorageProfile };
            refreshCrossrefs();
            if (!keyboard) restoreCaret();
            if (pending) {
              if (pending !== "reference") {
                announce("Wait for the current write-up action to finish before selecting a verse.", true);
                return;
              }
              rowEditor.interrupt();
              announce("The pending passage check was cancelled. Select the verse again to retry.", true);
              return;
            }
            const exact = references.find(row => row.target.target_id === target.target_id);
            if (exact) {
              references = references.filter(row => row !== exact);
              scriptureBlocks = scriptureBlocks.filter(block => block.target_id !== target.target_id);
              crossrefLinks = dropWriteupCrossReferenceTarget(crossrefLinks, target.target_id);
              changed(); renderReferences();
              announce("Verse removed from the draft, including its placed quotation. Saved notes are unchanged until Save.");
              return;
            }
            if (rowEditor.contains(target)) {
              announce("This verse belongs to an attached range. Use Add another passage and the reference Remove action to change that range; its other verses and quotation were kept.", true);
              return;
            }
            if (references.length >= 64) {
              announce("This note has 64 passages. Remove one before selecting another verse.", true);
              return;
            }
            const route = rowRoute, intent = currentDetailIntent();
            await addVerifiedTarget(target, "row", { isCurrent: () => rowEditor.isCurrent() &&
              activeWriteupReaderSelection() === rowEditor && readerIdentity() === route && isDetailIntentCurrent(intent) });
          },
        };
        rowSelection = registerWriteupReaderSelection(wrap, rowEditor);
        form.prepend(element("p", "passage-writeup-note",
          "Select Reader verses for this draft: click or tap a verse to check it; select it again to remove it. Use the verse checkboxes with the keyboard. Attached ranges stay intact."));
        // A committed, currently loaded Reader verse is the only safe default.
        // Reuse the existing source-verification path; never infer verse 1.
        if (!saved && isNew && wordCitation) {
          // A companion-column citation is independent of the primary Reader
          // edition. Verify the captured passage and offsets before inserting.
          const { translationId, bookId, chapter, verse } = wordCitation;
          const target = createVerseTarget({ translation_id: translationId, book_id: bookId,
            chapter, verse_start: verse, verse_end: verse });
          attachInitiallySelectedVerse = () => void addVerifiedTarget(target, "word");
        } else if (!saved && isNew) {
          const selected = currentPassageTarget(ctx.state);
          if (selected) {
            attachInitiallySelectedVerse = () => {
              if (activeWrap === wrap && wrap.isConnected &&
                  currentPassageTarget(ctx.state)?.target_id === selected.target_id &&
                  references.length === 0) {
                void addVerifiedTarget(selected, "initial");
              }
            };
          }
        }
        formIsDirty = () => JSON.stringify([title.value, body.value, selectedTagIds(),
          references, scriptureBlocks, crossrefLinks]) !== originalFields;
        save = element("button", "mini-button primary-action",
          saved ? "Save changes" : "Save write-up");
        save.type = "submit";
        save.disabled = saveConflict;
        const actions = element("div", "passage-writeup-actions");
        const discard = button("Discard draft", async () => {
          if (pending || !window.confirm("Discard this draft? Your Saved note will not change.")) return;
          setPending("discard");
          try {
            await flushDraft();
            if (draft) await queuePassageWriteupWorkspaceWrite(() => discardPassageWriteupDraft(ctx.state, writeupId, {
              expected_revision: draft.revision, deleted_at: nextWriteupTime(draft),
            }));
            lifecycle.detach();
            editors.delete(writeupId);
            completed = { feedback: "Draft discarded. Saved notes are unchanged." };
            show(completed);
          } catch (error) { announce("Discard not confirmed. " + error.message, true); }
          finally { setPending(""); }
        });
        actions.append(save, discard);
        form.append(actions);
        form.addEventListener("submit", async event => {
          event.preventDefault();
          if (pending || stale || !wrap.isConnected) return;
          if (saveConflict) { announce("Saved revision changed. Your draft is retained; compare before replacing any Saved note.", true); showComparison(); return; }
          if (!references.length) {
            announce("Add at least one verified Scripture passage before saving.", true);
            return;
          }
          saveFailure = false;
          syncRecoveryControls();
          setPending("save");
          try {
            if (!draft || confirmedVersion === 0) changed();
            await flushDraft();
            const result = await queuePassageWriteupWorkspaceWrite(() => commitPassageWriteupDraft(ctx.state, writeupId, {
              expected_revision: draft.revision, updated_at: nextWriteupTime(draft),
            }));
            // Study history retains this DOM while another tool is open. Keep
            // the committed identity even then, so returning cannot create a duplicate.
            saved = result;
            selectedId = result.id;
            lifecycle.detach();
            editors.delete(writeupId);
            completed = { selectedId, feedback: "Write-up saved in this profile." };
            if (wrap.isConnected) show(completed);
          } catch (error) {
            saveFailure = true;
            syncRecoveryControls();
            announce("Save not confirmed. Your draft is retained. " + error.message, true);
            if (saved || baseSaved) showComparison();
            else recovery.open = true;
          } finally { setPending(""); }
        });
        wrap.append(form);
        // Routine drafts autosave; these tools are optional unless a storage
        // failure or a Saved revision conflict actually requires attention.
        const recovery = element("details", "passage-writeup-recovery");
        const recoverySummary = element("summary", "", "Draft tools (optional)");
        const recoveryExplanation = element("p", "passage-writeup-note",
          "Drafts are kept automatically in this profile. These tools are optional.");
        const localRecovery = element("textarea");
        localRecovery.readOnly = true;
        localRecovery.hidden = true;
        localRecovery.rows = 6;
        localRecovery.setAttribute("aria-label", "Local draft recovery text");
        const compare = element("div", "passage-writeup-comparison");
        function showComparison() {
          recovery.open = true;
          compare.replaceChildren();
          let latest;
          try { latest = getPassageWriteup(ctx.state, writeupId); }
          catch { /* A missing or unreadable Saved note cannot erase the editor. */ }
          compare.append(element("h3", "", "Saved text available in this window"),
            element("p", "passage-writeup-note",
              latest ? "Revision " + latest.revision + ": " + (latest.title || "Untitled") :
                "No readable Saved version is available in this window."));
          if (latest) compare.append(element("pre", "passage-writeup-comparison-text", latest.body));
          compare.append(element("p", "passage-writeup-note",
            "This is not a live comparison with another tab. Your draft above remains unchanged. If the Saved note changed elsewhere, copy your draft text before reloading."));
        }
        const compareSaved = button("View Saved version", showComparison);
        const copyDraft = button("Copy draft text", async () => {
          const text = "Local draft recovery (user-authored; not a Saved note)\n\n" + title.value + "\n\n" + body.value +
            "\n\nReferences:\n" + references.map(row => labelForReference(ctx, row)).join("\n");
          let copied;
          try { copied = await ctx.platform?.files?.copyText(text); }
          catch { /* A read-only manual copy path remains available. */ }
          if (copied?.status !== "copied") {
            localRecovery.value = text; localRecovery.hidden = false;
            localRecovery.focus(); localRecovery.select();
          }
          announce(copied?.status === "copied" ? "Draft text copied for safekeeping." :
            "Select and copy the draft text shown here.");
        });
        const retryDraft = button("Retry saving draft", async () => {
          if (pending || !draftError) return;
          draftError = null;
          syncRecoveryControls();
          try {
            await flushDraft();
            restoreCaret();
          } catch { /* Status retains the failure and recovery controls. */ }
        });
        const discardUnconfirmed = button("Discard unconfirmed edits…", () => {
          if (pending || !draftError || !window.confirm(
            "Discard only changes that were not confirmed in draft storage? Your previously stored Draft and Saved note remain unchanged.")) return;
          draftError = null; confirmedVersion = version;
          lifecycle.detach(); editors.delete(writeupId);
          completed = { feedback: "Unconfirmed editor changes discarded. Persisted drafts and Saved notes are unchanged." };
          show(completed);
        });
        recovery.append(recoverySummary, recoveryExplanation, copyDraft,
          compareSaved, retryDraft, discardUnconfirmed, localRecovery, compare);
        syncRecoveryControls = () => {
          const storageFailed = Boolean(draftError);
          const conflict = Boolean(saveConflict);
          recoverySummary.textContent = storageFailed || conflict || saveFailure
            ? "Draft needs attention" : "Draft tools (optional)";
          recoveryExplanation.textContent = storageFailed
            ? "Draft storage has not been confirmed. Your words remain in the editor. Copy your text before retrying or discarding unconfirmed edits."
            : conflict
              ? "A Saved version has changed or is unavailable. Your current writing is separate. Copy your draft text before reloading or comparing."
              : saveFailure
                ? "Saving this write-up was not confirmed. Your writing remains here. Copy your draft text, then retry Save."
                : "Your draft is kept automatically in this profile. These optional tools copy plain text or show a Saved version. " +
                  (ctx.isFeatureEnabled?.("my-data") !== false
                    ? "For a complete data backup, use My Data."
                    : "A copy of plain text is not a complete data backup. My Data is unavailable in this profile.");
          compareSaved.hidden = !(saved || baseSaved || conflict);
          retryDraft.hidden = !storageFailed;
          discardUnconfirmed.hidden = !storageFailed;
          retryDraft.disabled = Boolean(pending) || stale;
          discardUnconfirmed.disabled = Boolean(pending) || stale;
        };
        wrap.append(recovery);
        syncRecoveryControls();
        if (isNew) changed();

        if (saved) {
          const copying = element("section", "passage-writeup-copy");
          copying.append(element("h3", "", "Copy saved write-up"));
          const copyStatus = element("p", "passage-writeup-note",
            "Only the Saved note is copied. Inserted Scripture is verified again in its exact edition; draft edits are excluded.");
          copyStatus.setAttribute("role", "status");
          copyStatus.setAttribute("aria-live", "polite");
          const manual = element("textarea");
          manual.readOnly = true;
          manual.hidden = true;
          manual.rows = 6;
          manual.setAttribute("aria-label", "Select and copy saved write-up");
          async function copy(format) {
            if (pending || !wrap.isConnected) return;
            let current;
            try { current = getPassageWriteup(ctx.state, saved.id); }
            catch { current = null; }
            if (!current) { restore(); return; }
            const detailIntent = currentDetailIntent();
            setPending("copy");
            try {
              const resolved = new Map();
              await Promise.all((current.scripture_blocks || []).map(async block => {
                const reference = current.references.find(row => row.target.target_id === block.target_id);
                resolved.set(block.target_id, await resolveWriteupScripture(reference, resolveScripturePassage));
              }));
              if (!wrap.isConnected || !isDetailIntentCurrent(detailIntent) ||
                  JSON.stringify(getPassageWriteup(ctx.state, saved.id)) !== JSON.stringify(current)) return;
              const text = formatWriteupWithScripture(current, resolved, { format,
                labelForReference: row => labelForReference(ctx, row), noticeForEdition });
              let result;
              try { result = await ctx.platform?.files?.copyText(text); }
              catch { /* Retain a manual copy path. */ }
              if (!wrap.isConnected || !isDetailIntentCurrent(detailIntent)) return;
              try {
                if (JSON.stringify(getPassageWriteup(ctx.state, saved.id)) !== JSON.stringify(current)) { restore(); return; }
              } catch { restore(); return; }
              if (result?.status === "copied") {
                manual.value = ""; manual.hidden = true;
                copyStatus.textContent = "Saved write-up copied.";
                return;
              }
              manual.value = text;
              manual.hidden = false;
              manual.focus();
              manual.select();
              copyStatus.textContent = "Copy the highlighted saved write-up manually.";
            } catch (error) {
              manual.value = ""; manual.hidden = true;
              copyStatus.textContent = error.message;
            } finally { setPending(""); }
          }
          const copyActions = element("div", "passage-writeup-actions");
          copyActions.append(button("Copy plain text", () => void copy("plain")),
            button("Copy Markdown", () => void copy("markdown")));
          copying.append(copyStatus, copyActions, manual);
          wrap.append(copying);

          const confirm = element("details", "passage-writeup-delete");
          confirm.append(element("summary", "", "Delete this write-up…"));
          confirm.append(element("p", "passage-writeup-note",
            "The active note body will be removed. Earlier explicit recovery backups may still contain its contents."));
          consent = element("input");
          consent.type = "checkbox";
          const acknowledgment = field("I want to delete this saved write-up", consent);
          erase = button("Confirm deletion", async () => {
            if (pending || stale || !consent.checked || !wrap.isConnected) return;
            if (!savedRecordIsCurrent()) { restore(); return; }
            setPending("delete");
            try {
              await flushDraft();
              await queuePassageWriteupWorkspaceWrite(() => deletePassageWriteup(ctx.state, saved.id, {
                expected_revision: saved.revision, deleted_at: nextWriteupTime(saved),
              }));
              lifecycle.detach();
              editors.delete(writeupId);
              completed = {
                feedback: "The write-up was removed from active saved study.",
              };
              if (wrap.isConnected) show(completed);
            } catch {
              announce("Deletion not confirmed. Reopen your saved notes before retrying.", true);
            } finally { setPending(""); }
          }, "mini-button passage-writeup-delete-confirm");
          erase.disabled = true;
          consent.addEventListener("change", () => { erase.disabled = !consent.checked || pending; });
          confirm.append(acknowledgment, erase);
          wrap.append(confirm);
        }
        restore = () => {
          rowRoute = readerIdentity();
          rowSelection.refresh();
          if (chooser.dataset.loadState === "loading") interruptChoices();
          syncReferenceControls();
          renderTags();
          if (pending === "reference") {
            referenceRequest += 1;
            pendingReferenceOrigin = null;
            setPending("");
            announce("Passage check interrupted. Choose Add passage to retry.", true);
          }
          if (completed) { show(completed); return; }
          if (draft && !writing && !pending) {
            let currentDraft;
            try { currentDraft = getPassageWriteupDraft(ctx.state, writeupId); } catch { currentDraft = null; }
            if (JSON.stringify(currentDraft) !== JSON.stringify(draft)) {
              if (confirmedVersion === version && !draftError) {
                lifecycle.detach(); editors.delete(writeupId);
                show({ selectedId: currentDraft || getPassageWriteup(ctx.state, writeupId) ? writeupId : null,
                  feedback: "Write-ups refreshed from the restored workspace." });
              } else {
                draftError = new Error("The persisted draft changed. Keep recovery text before reloading; local edits were not overwritten.");
                wrap.dataset.draftStatus = "error";
                persistence.textContent = draftError.message;
                syncRecoveryControls();
              }
              return;
            }
          }
          if (!saved) return;
          let current;
          try { current = getPassageWriteup(ctx.state, saved.id); }
          catch { current = null; }
          if (!current) {
            if (draft || confirmedVersion !== version) {
              saveConflict = Boolean(baseSaved);
              setPending(pending);
              announce("The Saved note is no longer available. Your separate draft is retained for recovery and comparison.", true);
              showComparison();
              return;
            }
            // Do not reveal deleted bodies or stale manual-copy text from a
            // retained Study history node. Persistence retains its own tombstone.
            wrap.replaceChildren(intro, status, back,
              element("p", "passage-writeup-note", "This write-up is no longer available."));
            formIsDirty = null;
            focusTarget = back;
          } else if (JSON.stringify(current) !== JSON.stringify(saved)) {
            for (const manual of wrap.querySelectorAll(".passage-writeup-copy textarea")) {
              manual.value = ""; manual.hidden = true;
            }
            if (!formIsDirty() && !draft) {
              lifecycle.detach();
              editors.delete(writeupId);
              show({ selectedId: saved.id });
            }
            else {
              saveConflict = true;
              setPending(pending);
              announce("This Saved write-up changed while you were away. Your separate draft remains available; compare the Saved revision before saving.", true);
              showComparison();
            }
          }
        };
      }
    }
    setDetail("Write-ups", wrap, {
      viewId: DETAIL_VIEW_IDS.writeups, history, lock: true, invoker,
    });
    activeWrap = wrap;
    refreshCrossrefs();
    if (history === "replace") focusTarget?.focus({ preventScroll: true });
    else if (history === "push") {
      // The mobile drawer initially focuses its header on an animation frame.
      // Move focus to this new tool after that transition so it is discoverable.
      window.requestAnimationFrame(() => {
        if (activeWrap === wrap && wrap.isConnected) focusTarget?.focus({ preventScroll: true });
      });
    }
    attachInitiallySelectedVerse?.();
    return wrap;
  };
}
