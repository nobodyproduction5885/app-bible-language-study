// App-owned adapter for the one historical Parables of Jesus table format.
// It does not evaluate theological equivalence or grant source-image rights.
export const ORIGINAL_PARABLES_SHA256 = "5203ad3e638c301b219a00bec1a49977736790e8b6a72abf7ef9959c03f4d0bd";

export function adaptProposedParablesIndex(source) {
  if (source?.format !== "bibleapp:study-set" || source.schema_version !== 1 ||
      source.set_id !== "parables-of-jesus" || !Array.isArray(source.groups) ||
      !Array.isArray(source.sources) || source.sources.length !== 1 ||
      source.sources[0].id !== "source:photographed-table") {
    throw new TypeError("Unrecognized historical Parables source.");
  }
  const sourceId = "photographed-table";
  return {
    format: "bibleapp:study-set",
    schema_version: 1,
    set_id: source.set_id,
    title: source.title,
    status: "needs_review",
    description: "Recovered reference index, not an editor-approved parallel alignment. Scripture comes only from the selected local edition; source-image rights and proposed Gospel relationships are unverified.",
    sources: [{
      source_id: sourceId,
      title: source.sources[0].title + " (photographed reference table)",
      kind: "transcription",
      rights_status: source.sources[0].rights_status,
      note: "Transcribed from an owner-supplied photograph; page/publisher rights not established. Original source preserved in docs/study-sets.",
    }],
    groups: source.groups.map(group => ({
      group_id: group.id,
      title: group.title,
      category: group.kind,
      review: {
        status: "needs_review",
        source_id: sourceId,
        note: [
          "Proposed Scripture grouping from a photographed reference table; compare only after separate review.",
          group.editorial_note || "",
          ...(group.review_flags || []).map(flag => "Review flag: " + flag + "."),
        ].filter(Boolean).join(" "),
      },
      editorial: {
        source_id: sourceId,
        label: group.original_table_label,
        position: group.source_position.panel + " panel, row " + group.source_position.row,
        note: group.editorial_note || "Original photograph transcription; editorial relationship review pending.",
      },
      members: group.members.map((member, i) => ({
        member_id: group.id + "-" + member.book_id + "-" + (i + 1),
        book_id: member.book_id,
        relation: member.relation,
        segments: member.segments.map(segment => ({
          chapter: segment.chapter,
          verse_start: segment.verse_start,
          verse_end: segment.verse_end,
          ...(segment.part ? { part: segment.part } : {}),
        })),
      })),
    })),
  };
}
