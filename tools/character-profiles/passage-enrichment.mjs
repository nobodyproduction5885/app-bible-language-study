import assert from "node:assert/strict";
import { reviewGenealogyWordings } from "./genealogy-wordings.mjs";
import { kinshipPassages } from "./kinship-passages.mjs";
import { families, groups } from "./enrichment-families.mjs";
import { alternateNames, biographies, contextualMentions, editionReadings, introductions, narrativeSourceRelations, reviewBoundaries, ties, unnamed } from "./enrichment-narratives.mjs";
import { evidenceKinds, findWording } from "../../app/src/biblical-context/person-profiles.js";
import { personSection } from "./sources.mjs";

import * as thirdEvidence from "./enrichment-iii-evidence.mjs";
import * as thirdRoster from "./enrichment-iii-rosters.mjs";
import { biographies as thirdBiographies } from "./enrichment-iii-narratives.mjs";
import { supported, withheld } from "./enrichment-iii-kinship.mjs";

const personKey = source => "bd-" + source.toLowerCase().replaceAll("_", "-");
function splitNames(names) {
  if (Array.isArray(names)) return names;
  return /[=#]/u.test(names) ? [names] : names.split(" ");
}
const shortRef = (book, locator) => book + ":" + locator;

function listOffsets(text, parent) {
  if (!/^[A-Za-z-]+$/u.test(parent)) return null;
  const heading = new RegExp("\\b(?:sons|daughters|children) of (" + parent + ")\\b(?: (?:were|are))?[:,]?\\s+", "gu");
  for (const match of text.matchAll(heading)) {
    const parentAt = match.index + match[0].indexOf(parent);
    if (findWording(text, parent) !== parentAt) continue;
    let pos = match.index + match[0].length;
    const names = new Map();
    while (pos < text.length) {
      const name = /^[A-Z][a-zA-Z-]*(?=[\s,.;:—]|$)/u.exec(text.slice(pos))?.[0];
      if (!name) break;
      if (findWording(text, name) === pos) names.set(name, pos);
      const separator = /^(?:,\s+(?:and\s+)?|\s+and\s+)/u.exec(text.slice(pos + name.length))?.[0];
      if (!separator) break;
      pos += name.length + separator.length;
    }
    if (names.size) return names;
  }
  return null;
}

export function applyPassageReviews(ctx) {
  const { candidates, entries, bdLinks, stepLinks, partnerSets, reverseSets, manualIds,
    newPerson, attachStep, anchor, verse, id, byName, edges, editions, sourceEdges, evidenceByRef } = ctx;
  const decisions = [], decisionsBySlot = new Map(), evidencePairs = new Map();
  const note = (ref, word, reason, source, section, person) => {
    decisions.push({ref, word, disposition:reason, bibledata:source || null, candidateStep:section?.key || null, linkedStep:person?.step || null, id:person?.id || null});
    return person || null;
  };
  function attest(person, ref, word, edition = "bsb") {
    const existing = person.mentions.find(m => m.ref === ref && m.word === word);
    anchor(person, ref, word, edition, "editorial");
    if (existing) existing.method = "editorial";
  }
  function select(ref, spec) {
    const cacheKey = JSON.stringify([ref, spec]);
    if (decisionsBySlot.has(cacheKey)) return decisionsBySlot.get(cacheKey);
    const result = resolvePerson(ref, spec);
    decisionsBySlot.set(cacheKey, result);
    return result;
  }
  function resolvePerson(ref, spec) {
    const [word, expected] = spec.split(/[=#]/u);
    const isCanonical = spec.includes("#");
    const text = verse(ref, "bsb");
    const start = findWording(text, word);
    assert(start >= 0, "Reviewed BSB wording moved: " + ref + " / " + word);
    const possible = candidates.positions.get(ref + "\t" + word) || [];
    const ids = [...new Set(possible.map(r => r.person))];
    const sections = [...new Set((candidates.mentions.get(ref + "\t" + word) || []).map(f => f.record))];
    const section = sections.length === 1 && personSection(sections[0]) ? sections[0] : null;
    const source = isCanonical ? null : expected || (ids.length === 1 ? ids[0] : null);
    if (expected && !isCanonical) assert(ids.length === 1 && ids[0] === expected, "Reviewed source differs: " + ref + " " + spec);
    let person = isCanonical ? entries.get(id(expected)) : bdLinks.get(source);
    if (isCanonical) assert(person, "Unknown reviewed identity " + expected);
    if (!expected && findWording(text.slice(start + word.length),word) >= 0)
      return note(ref,word,"repeated_wording_requires_review",source,section);
    if (!isCanonical && (!source || source === "YHVH_1")) return note(ref,word,"source_missing_or_competing",source,section);
    // Each first-word anchor must denote the reviewed participant. Editorial #/= mappings
    // are explicit decisions for the cited passage. Conflicting unreviewed joins stay out.
    if (!expected && (!section || ids.length !== 1 || person?.step && person.step !== section.key ||
        partnerSets.get(source)?.size !== 1 || reverseSets.get(section.key)?.size !== 1)) {
      return note(ref,word,"unresolved_crosswalk",source,section);
    }
    if (!isCanonical && section && stepLinks.has(section.key) && stepLinks.get(section.key) !== person) {
      return note(ref,word,"occupied_step_identity",source,section);
    }
    if (!person) {
      const sameLabel = [...entries.values()].some(p => !p.bd && p.label === word);
      if (sameLabel && !expected) return note(ref,word,"unresolved_existing_namesake",source,section);
      const key = personKey(source);
      assert(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key));
      person = newPerson(key,word,"",source,"named",ref,"editorial");
    }
    if (!person.step && section && source && partnerSets.get(source)?.size === 1 && reverseSets.get(section.key)?.size === 1)
      assert(attachStep(person,section));
    attest(person,ref,word);
    person.reviewMethod = "editorial";
    manualIds.add(person.id);
    return note(ref,word,"reviewed_identity",person.bd,section,person);
  }
  function assertion(person, kind, facet, value, text, refs) {
    assert(Object.hasOwn(evidenceKinds,kind) && !["candidate","disputed"].includes(kind));
    assert(refs.every(r => verse(r,"bsb")), "Missing supporting passage " + refs);
    if (person.attributes.some(a => a.text === text && a.refs.includes(refs[0]))) return;
    person.attributes.push({kind,facet,value,text,refs,edition:"bsb"});
  }
  function edge(from, type, to, refs, basis) {
    if (!from || !to) return;
    assert.notEqual(from.id,to.id,"Reviewed relationship collapsed at " + refs.join(" "));
    const account = refs[0].startsWith("matthew:1:") ? "Matthew 1" : byName.get(refs[0].split(":")[0]);
    const descent = ["ancestor","parent"].includes(type);
    const symmetric = ["spouse","sibling","in_law"].includes(type);
    const existing = edges.find(e => e.account === account &&
      (e.from === from.id && e.to === to.id && (e.type === type || descent && ["ancestor","parent"].includes(e.type)) ||
       symmetric && e.type === type && e.from === to.id && e.to === from.id));
    if (!existing) edges.push({from:from.id,type,to:to.id,refs,account,basis});

  }

  for (const [key,label,description,ref,source,sourceWord,step] of introductions) {
    const local = spelling => (candidates.mentions.get(ref+"\t"+spelling) || []).map(hit=>hit.record);
    const sections = [...new Set([...local(label),...local(sourceWord)])];
    if (step) assert(sections.length === 1 && sections[0].key === step && personSection(sections[0]), "Unverified introduction " + ref);
    if (source) {
      const rows = candidates.positions.get(ref+"\t"+sourceWord) || [];
      assert(rows.length && rows.every(row=>row.person === source), "Wrong source spelling " + sourceWord);
    }
    const p = newPerson(key,label,description,source,"named",ref,"editorial");
    if (step) assert(attachStep(p,sections[0]));
    attest(p,ref,label);
    manualIds.add(p.id);
    const disposition = !step ? (source ? "reviewed_withheld_step_join" : "passage_only_identity") :
      !source ? "reviewed_withheld_bibledata_join" : label !== sourceWord ? "reviewed_source_spelling" : "reviewed_introduction";
    note(ref,label,disposition,source,sections[0],p);
  }
  for (const [key,label,description,sourceRef,word] of [...unnamed,...thirdEvidence.unnamed]) {
    const p = newPerson(key,label,description,null,"unnamed",sourceRef,"editorial");
    manualIds.add(p.id);
    attest(p,sourceRef,word);
    note(sourceRef,word,"reviewed_unnamed",null,null,p);
  }
  const beforeFamilyReview = new Set(entries.keys());
  const familyPeople = new Set();
  for (const [chapter, rows] of [...families,...thirdRoster.families]) for (const [v, descriptor, children] of rows) {
    const ref = shortRef(chapter,v);
    const [parent, parentVerse] = descriptor.split("@");
    const parentRef = shortRef(chapter,parentVerse || v);
    const older = select(parentRef,parent);
    const parentWord = parent.split(/[=#]/u)[0];
    const refs = [...new Set([ref,parentRef])];
    for (const word of children.split(" ")) {
      const child = select(ref,word);
      if (!child) continue;
      if (!beforeFamilyReview.has(child.id)) familyPeople.add(child);
      if (!child.description) child.description = "Listed in the family of " + parentWord + " in " + byName.get(chapter.split(":")[0]) + " " + chapter.split(":")[1] + ".";
      edge(older,"ancestor",child,refs,"genealogy");
      if (parentRef !== ref) continue;
      for (const edition of editions) {
        const slots = listOffsets(verse(ref,edition),parentWord);
        if (!slots?.has(word)) continue;
        if (edition === "bsb" && older?.bd && child.bd) {
          const header = new RegExp("\\b(sons|daughters|children) of "+parentWord+"\\b","u").exec(verse(ref,edition));
          if (header && header[1] !== "children") {
            evidencePairs.set(JSON.stringify([child.bd,older.bd,ref]),header[1] === "sons" ? "son" : "daughter");
          }
        }
        attest(child,ref,word,edition);
        if (older) attest(older,ref,parentWord,edition);
      }
    }
  }
  for (const [ref, anchorSpec, alternate] of [...alternateNames,...thirdEvidence.aliases]) {
    const person = select(ref,anchorSpec);
    assert(person, "Unresolved editorial alias " + ref + " " + anchorSpec);
    attest(person,ref,alternate);
    if (!person.aliases.some(a => a.word === alternate && a.ref === ref)) person.aliases.push({word:alternate,ref});
  }
  function reviewGroups(batch) {
    for (const [chapter,value,text,context,slots,existingValue] of batch) for (const [v, words] of Object.entries(slots)) {
      const ref = shortRef(chapter,v), book = chapter.split(":")[0];
      const refs = [...new Set([ref,...context.split(" ").map(r => shortRef(book,r))])];
      for (const word of words.split(" ")) {
        const person = select(ref,word);
        if (!person || existingValue && person.attributes.some(a => a.value === existingValue)) continue;
        assertion(person,"narrator","event",value,text,refs);
        if (!person.description) person.description = value + " in " + byName.get(book) + " " + chapter.split(":")[1] + ".";
      }
    }
  }
  function reviewBiographies(batch) {
    for (const [ref,names,kind,facet,value,text,context = ""] of batch) for (const spec of splitNames(names)) {
      const person = select(ref,spec);
      if (!person) continue;
      const refs = [ref,...context.split(" ").filter(Boolean).map(r => shortRef(ref.split(":")[0],r))];
      assertion(person,kind,facet,value,text,refs);
      if (!person.description) person.description = value;
    }
  }
  function reviewTies(batch) {
    for (const [ref,from,type,to,secondRef = ref,basis = "stated"] of batch) {
      edge(select(ref,from),type,select(secondRef,to),[...new Set([ref,secondRef])],basis);
    }
  }
  reviewGroups(groups);
  reviewBiographies(biographies);
  reviewTies(ties);
  const refsBySource = new Map();
  for (const row of candidates.verses) {
    if (!refsBySource.has(row.person)) refsBySource.set(row.person,new Set());
    refsBySource.get(row.person).add(row.ref);
  }
  function relativeAt(ref, word, source) {
    const mapped = bdLinks.get(source);
    const slots = candidates.positions.get(ref+"\t"+word) || [];
    if (slots.length && slots.every(r=>r.person === source)) {
      if (mapped?.mentions.some(m=>m.ref === ref && m.word === word && (m.editions & 1))) {
        return select(ref,word+"#"+mapped.id.split(":").at(-1));
      }
      const sections = [...new Set((candidates.mentions.get(ref+"\t"+word) || []).map(f=>f.record))];
      const compatible = sections.length === 0 || sections.length === 1 && personSection(sections[0]) &&
        (!stepLinks.has(sections[0].key) || stepLinks.get(sections[0].key) === mapped);
      // This locator also has an independently reviewed directed source relationship
      // and its literal BSB kinship clause. Never extend a competing global crosswalk.
      const sourceRefs = refsBySource.get(source);
      const onePassage = sourceRefs?.size === 1 && sourceRefs.has(ref);
      const established = mapped?.step && sections.length === 1 && sections[0].key === mapped.step;
      const unmappedNamesake = !mapped && [...entries.values()].some(p=>!p.bd && p.label === word);
      if (compatible && !unmappedNamesake && (onePassage || established)) return select(ref,word+"="+source);
    }
    return select(ref,word);
  }
  const sourceRelations = new Map();
  for (const row of candidates.relations) {
    const ref = evidenceByRef.get(row.reference_id);
    sourceRelations.set(JSON.stringify([ref,row.person_id_1,row.relationship_type,row.person_id_2]),row);
  }
  for (const [ref,left,predicate,right] of narrativeSourceRelations) {
    const source = sourceRelations.get(JSON.stringify([ref,left,predicate,right]));
    assert(source?.relationship_category === "explicit", "Narrative source predicate changed at " + ref);
    const a = bdLinks.get(left)?.id, b = bdLinks.get(right)?.id;
    const supported = edges.some(e => {
      if (predicate === "son") return e.from === b && e.to === a && ["parent","ancestor"].includes(e.type);
      if (predicate === "mother") return e.from === a && e.to === b && ["parent","ancestor"].includes(e.type);
      const type = predicate === "wife" ? "spouse" : "sibling";
      return e.type === type && ((e.from === a && e.to === b) || (e.from === b && e.to === a));
    });
    assert(supported, "Reviewed source endpoints lack a corresponding relationship at " + ref);
    sourceEdges.set(source.person_relationship_id,{ref,status:"supports_reviewed_relationship"});
  }
  for (const [ref,name,source,term,relative,otherSource,disposition] of kinshipPassages) {
    const sourceRow = sourceRelations.get(JSON.stringify([ref,source,term,otherSource]));
    assert(sourceRow?.relationship_category === "explicit", "Source relationship changed at " + ref);
    const pattern = new RegExp("\\b(" + name + ")(?:,? (?:the |a )?| was (?:the |a )?)" + term + " of (" + relative + ")\\b","u");
    assert(pattern.test(verse(ref,"bsb")), "Reviewed relationship wording moved: " + ref);
    if (!["reviewed","reported"].includes(disposition)) {
      note(ref,name + " / " + relative,disposition,source,null);
      continue;
    }
    const a = relativeAt(ref,name,source), b = relativeAt(ref,relative,otherSource);
    if (a?.bd !== source || b?.bd !== otherSource) continue;
    const reverse = ["son","daughter"].includes(term);
    const type = ["son","daughter","mother","father"].includes(term) ? "ancestor" :
      ["wife","husband"].includes(term) ? "spouse" : "sibling";
    const basis = disposition === "reported" ? "reported" : type === "ancestor" ? "genealogy" : "stated";
    edge(reverse ? b : a,type,reverse ? a : b,[ref],basis);
    if (!sourceEdges.has(sourceRow.person_relationship_id)) {
      sourceEdges.set(sourceRow.person_relationship_id,{ref,status:"supports_reviewed_relationship"});
    }
    if (!a.description) a.description = name + " is called " + term + " of " + relative + " in " + byName.get(ref.split(":")[0]) + " " + ref.split(":")[1] + ".";
    for (const edition of editions) {
      const text = verse(ref,edition), match = pattern.exec(text);
      if (!match || findWording(text,name) !== match.index ||
          findWording(text,relative) !== match.index + match[0].length-relative.length) continue;
      attest(a,ref,name,edition);
      attest(b,ref,relative,edition);
    }
  }
  // Only newly introduced family-list people with both complete locator inventories
  // confined to reviewed genealogy passages can receive this more specific kind.
  const plainLists = new Set();
  const familyChapters = {
    "genesis:25":[4], "genesis:35":[24], "genesis:36":[11,13,23,26,27,28], "genesis:46":[9,10,11,13,14,16,17,19,21,23,24],
    "exodus:6":[15,17,19,21,22,24], "1_chronicles:1":[28,29,30,31,32,33,35,36,37,38,39,40,41,42],
    "1_chronicles:2":[5,6,8,9,13,14,15,16,25,27,28,31,33,43,47,48], "1_chronicles:3":[6,7,8,18,19,20,22,23,24],
    "1_chronicles:4":[3,6,7,13,16,17,20,25,26], "1_chronicles:6":[1,2,3,16,17,18,19],
    "1_chronicles:7":[1,6,8,10,13,18,19,30,31,32,33,34,35,36,37,38,39],
    "1_chronicles:8":[35], "1_chronicles:9":[41], "1_chronicles:23":[8,9,10,12,15,21,23],
    "1_chronicles:24":[1,20,22,24,25,26,30]
  };
  for (const [chapter,verses] of Object.entries(familyChapters)) for (const v of verses) plainLists.add(chapter+":"+v);
  const sectionsByKey = new Map(candidates.sections.map(s=>[s.key,s]));
  for (const p of familyPeople) {
    const section = sectionsByKey.get(p.step);
    if (!section || section.unparsed || p.attributes.length) continue;
    const refs = [...refsBySource.get(p.bd),...section.forms.flatMap(f=>f.refs)];
    if (refs.length && refs.every(r=>plainLists.has(r))) p.kind = "genealogy-only";
  }
  reviewGroups(thirdRoster.rosters);
  reviewBiographies(thirdBiographies);
  reviewTies(thirdEvidence.ties);
  for (const [ref,slots] of thirdEvidence.mentions) for (const spec of slots) select(ref,spec);
  for (const [key,ref,word] of contextualMentions) attest(entries.get(id(key)),ref,word);
  for (const [classification,ref,word,reason] of [...reviewBoundaries,...thirdEvidence.boundaries]) {
    assert(findWording(verse(ref,"bsb"),word) >= 0, "Boundary no longer applies: " + ref);
    ctx.classified.push({classification,ref,word,reason});
  }
  for (const [key,ref,word,allowed] of [...editionReadings,...thirdEvidence.readings]) {
    const p = entries.get(id(key));
    assert(p, "Missing reviewed edition identity " + key);
    for (const edition of allowed.split(" ")) attest(p,ref,word,edition);
  }
  decisions.push(...reviewGenealogyWordings({entries,editions,verse,attest}));
  for (const row of candidates.relations) {
    if (row.relationship_category !== "explicit" || sourceEdges.has(row.person_relationship_id)) continue;
    const ref = evidenceByRef.get(row.reference_id);
    const k = JSON.stringify([row.person_id_1,row.person_id_2,ref]);
    if (evidencePairs.get(k) === row.relationship_type) sourceEdges.set(row.person_relationship_id,{ref,status:"supports_reviewed_relationship"});
  }
  for (const [ref, left, predicate, right, reason] of withheld) {
    const row = sourceRelations.get(JSON.stringify([ref,left,predicate,right]));
    assert(row && !sourceEdges.has(row.person_relationship_id), "Withheld source claim changed at " + ref);
    ctx.withheldRelations.set(row.person_relationship_id, reason);
  }

  const relationTypes = {
    son:"ancestor", daughter:"ancestor", descendant:"ancestor", father:"ancestor", mother:"parent",
    wife:"spouse", husband:"spouse", sister:"sibling", brother:"sibling"
  };
  for (const [ref,left,predicate,right,basis,context = []] of supported) {
    const row = sourceRelations.get(JSON.stringify([ref,left,predicate,right]));
    assert(row?.relationship_category === "explicit", "Reviewed source claim moved at " + ref);
    const refs = [ref,...context];
    const a = bdLinks.get(left), b = bdLinks.get(right);
    const identified = p => p?.mentions.some(m => refs.includes(m.ref) && (m.editions & 1));
    assert(identified(a) && identified(b), "Missing reviewed endpoint at " + ref + " / " + left + " / " + right);
    const childFirst = ["son","daughter","descendant"].includes(predicate);
    const [from,to] = childFirst ? [b,a] : [a,b];
    const type = relationTypes[predicate];
    assert(type && from !== to, "Unsupported reviewed kinship at " + ref + " / " + predicate);
    if (ref.startsWith("luke:3:") || ref.startsWith("matthew:1:")) {
      // These rows corroborate an existing account-specific slot. They cannot create or bridge a Gospel genealogy.
      const account = ref.startsWith("luke:") ? "Luke 3" : "Matthew 1";
      const linked = edges.some(e => e.account === account && e.from === from.id && e.to === to.id &&
        (e.type === type || type === "ancestor" && e.type === "parent")) ||
        type === "spouse" && edges.some(e => e.account === account && e.type === type && e.from === to.id && e.to === from.id);
      if (!linked) {
        note(ref, a.label + " / " + b.label, "account_edge_not_established",left,null);
        continue;
      }
    } else {
      edge(from,type,to,refs,basis);
    }
    if (!sourceEdges.has(row.person_relationship_id))
      sourceEdges.set(row.person_relationship_id,{ref,status:"supports_reviewed_relationship"});
  }
  return decisions;
}
