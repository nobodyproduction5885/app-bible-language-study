// Quotation presentation is resolved afresh from the selected local edition.
// Portable notes contain only references and placement, never quote authority.
import { normalizePassageWriteup, formatPassageWriteup } from "./passage-writeups.js";
import { projectWriteupQueues } from "./passage-writeup-queues.js";

export async function resolveWriteupScripture(reference, resolvePassage) {
  const target = reference?.target, ref = target?.reference;
  const unavailable = { status: "unavailable", target_id: target?.target_id };
  // A caller-declared historical pack hash is not proof of the current text.
  if (!target || target.edition_id !== target.translation_id ||
      reference.source_pack_id != null || reference.source_revision != null) return unavailable;
  let result;
  try { result = await resolvePassage(target.translation_id, ref); }
  catch { return unavailable; }
  if (result?.status !== "available" || result.translation_id !== target.translation_id ||
      !Array.isArray(result.verses) || result.verses.length !== ref.verse_end - ref.verse_start + 1 ||
      !result.verses.every((row, offset) => row?.chapter === ref.chapter &&
        row.verse === ref.verse_start + offset && typeof row.text === "string" && row.text.trim())) return unavailable;
  return Object.freeze({ status: "available", target_id: target.target_id,
    edition_id: target.edition_id, reference: { ...ref },
    verses: result.verses.map(row => Object.freeze({ ...row })) });
}

export function formatWriteupWithScripture(input, resolved, {
  format = "plain", labelForReference, noticeForEdition = () => "",
} = {}) {
  const record = normalizePassageWriteup(input);
  if (!record.scripture_blocks?.length) return formatPassageWriteup(record, { format });
  if (!["plain", "markdown"].includes(format)) throw new Error("Unsupported copy format.");
  const render = block => {
    const row = record.references.find(ref => ref.target.target_id === block.target_id);
    const passage = resolved.get(block.target_id);
    const ref = row?.target.reference;
    if (!row || passage?.status !== "available" || passage.target_id !== block.target_id ||
        passage.edition_id !== row.target.edition_id ||
        JSON.stringify(passage.reference) !== JSON.stringify(ref) ||
        passage.verses.length !== ref.verse_end - ref.verse_start + 1 ||
        !passage.verses.every((verse, index) => verse.chapter === ref.chapter &&
          verse.verse === ref.verse_start + index && typeof verse.text === "string" && verse.text.trim())) {
      throw new Error("The complete saved Scripture presentation could not be verified. Nothing was copied.");
    }
    const lines = ["Scripture quotation — " + labelForReference(row),
      ...passage.verses.map(verse => verse.chapter + ":" + verse.verse + " " + verse.text)];
    const notice = noticeForEdition(row.target.edition_id);
    if (notice) lines.push("Edition notice: " + notice);
    return lines.map(line => format === "markdown" ? "> " + line : line).join("\n");
  };
  const groups = projectWriteupQueues(record.references, record.scripture_blocks);
  const above = record.scripture_blocks.filter(block => block.placement === "above").map(render);
  const below = record.scripture_blocks.filter(block => block.placement === "below").map(render);
  const supporting = groups.supporting.map(row => "- " + labelForReference(row));
  // Quoted passages carry their own explicit edition/reference labels. Do not
  // repeat those same citations in the trailing reference-only queue.
  return ["Personal Bible study" + (record.title ? ": " + record.title : ""),
    ...(above.length ? ["Scripture above writing:", ...above] : []),
    "Personal interpretation (user-authored):\n" + record.body,
    ...(below.length ? ["Scripture below writing:", ...below] : []),
    ...(supporting.length ? ["Supporting references (edition-scoped; no quotation):\n" +
      supporting.join("\n")] : []),
    "Tags: " + (record.tag_ids.join(", ") || "None")].join("\n\n");
}
