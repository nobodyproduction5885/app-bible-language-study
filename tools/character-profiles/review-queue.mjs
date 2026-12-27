import { createHash } from "node:crypto";
import { personSection } from "./sources.mjs";

const fingerprint = value => createHash("sha256").update(value,"utf8").digest("hex");
const bump = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };

// Full working rows stay in private review storage. The digest-keyed disposition
// report can be inspected independently without redistributing upstream tables.
export function buildReviewQueue({books,candidates,bdLinks,stepLinks,sourceEdges,withheldRelations,evidenceByRef,unnamed,decisions,classified}) {
  const byBook = new Map(books.map(b => [b.id,{book:b.id,occurrences:[],relations:[],unnamed:[],passageReviews:[]}]));
  const links = new Map(), supporting = new Map(), relationDecisions = [];
  for (const row of candidates.relations) {
    for (const source of new Set([row.person_id_1,row.person_id_2])) {
      links.set(source,(links.get(source) || 0) + 1);
    }
    const ref = evidenceByRef.get(row.reference_id);
    const matched = sourceEdges.get(row.person_relationship_id);
    const endpoints = [row.person_id_1,row.person_id_2];
    const canonical = endpoints.map(s => bdLinks.get(s)?.id || null);
    const reason = matched?.status || withheldRelations.get(row.person_relationship_id) || (endpoints.includes("YHVH_1") ? "attributed_divine" :
      row.relationship_category !== "explicit" ? "nonexplicit_source_claim" :
      canonical.includes(null) ? "unresolved_endpoint" : "passage_kinship_review_needed");
    const item = {row:fingerprint(row.person_relationship_id),ref,disposition:reason};
    relationDecisions.push(item);
    if (ref) byBook.get(ref.split(":")[0]).relations.push({...item,source:endpoints,canonical,predicate:row.relationship_type});
  }
  for (const row of candidates.verses) if (row.person !== "NA") {
    if (!supporting.has(row.person)) supporting.set(row.person,new Set());
    supporting.get(row.person).add(row.ref);
  }
  for (const r of candidates.verses) {
    if (r.person === "NA") continue;
    const sections = [...new Set((candidates.mentions.get(r.ref + "\t" + r.word) || []).map(x => x.record))];
    const sourceIds = [...new Set((candidates.positions.get(r.ref + "\t" + r.word) || []).map(x => x.person))];
    const p = bdLinks.get(r.person);
    const actionable = r.status === "source_only" && sections.length === 1 && personSection(sections[0]) && sourceIds.length === 1;
    const priority = actionable ? (p ? 1 : 0) : ["crosswalk_conflict","competing_identity"].includes(r.status) ? 2 :
      ["attributed_divine_convention","superscription_outside_verse_contract","qualified_primary_mention"].includes(r.status) ? 4 : 3;
    byBook.get(r.ref.split(":")[0]).occurrences.push({row:r.row,ref:r.ref,source:r.person,word:r.word,canonical:p?.id || null,
      sections:sections.map(s => ({key:s.key,canonical:stepLinks.get(s.key)?.id || null})),competingSources:sourceIds,
      disposition:r.status,priority,relatedSourceRows:links.get(r.person) || 0});
  }
  for (const item of unnamed) byBook.get(item.ref.split(":")[0]).unnamed.push(item);
  for (const item of [...decisions,...classified]) byBook.get(item.ref.split(":")[0]).passageReviews.push(item);
  const summary = [];
  for (const b of byBook.values()) {
    b.occurrences.sort((a,z) => a.priority-z.priority || a.row-z.row);
    const counts = group => {
      const totals = {};
      for (const item of group) bump(totals,item.disposition || item.status || item.classification);
      return totals;
    };
    summary.push({book:b.book,occurrences:counts(b.occurrences),relations:counts(b.relations),
      unnamed:counts(b.unnamed),passageReviews:counts(b.passageReviews)});
  }
  return {
    work:{schema:1,priority:["unresolved identity with local candidate agreement","known identity with local candidate agreement",
      "competing identity or crosswalk","requires contextual review","qualified or ineligible for ordinary person resolution"],
      supportingPassages:Object.fromEntries([...supporting].map(([s,refs]) => [s,[...refs]])),books:[...byBook.values()]},
    report:{schema:1,books:summary,decisions,sourceRelationships:relationDecisions}
  };
}
