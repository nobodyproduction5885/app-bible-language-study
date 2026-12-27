import { biblicalPersonId, validateBiblicalContextBundle } from "../biblical-context.js";
import { createVerseTarget, createTextSpanTarget } from "../semantic-targets.js";

export const evidenceKinds = Object.freeze({
  narrator: "Narrator statement", self: "Self-description", attributed: "Attributed speech",
  action: "Observed action", interpretation: "Project interpretation", tradition: "Attributed tradition",
  candidate: "Unreviewed candidate", disputed: "Unknown or disputed"
});
export const kinship = Object.freeze({
  parent: ["Child", "Parent"], ancestor: ["Descendant", "Ancestor"], spouse: ["Spouse", "Spouse"],
  sibling: ["Sibling", "Sibling"], half_sibling: ["Half-sibling", "Half-sibling"], in_law: ["In-law", "In-law"],
  household: ["Household member", "Household member"], clan: ["Clan member", "Clan member"],
  teacher: ["Student","Teacher"], coworker: ["Fellow worker","Fellow worker"], opponent: ["Opponent in this account","Opponent in this account"],
  possible_parallel: ["Possible parallel", "Possible parallel"]
});
export const relationshipBases = ["stated","birth","legal","adoptive","genealogy","reported","disputed"];
export function profileTarget(ref, edition) {
  return createVerseTarget(ref, edition);
}
export function mentionTarget(mention, edition, text, editionIds) {
  const bit = editionIds.indexOf(edition);
  if (bit < 0 || !(mention.editions & (1 << bit)) || typeof text !== "string") return null;
  const start = findWording(text, mention.word);
  if (start < 0) return null;
  return createTextSpanTarget(profileTarget(mention.ref, edition), {
    char_start: start, char_end: start + mention.word.length, text_snapshot: mention.word
  });
}

// Resolve the same entity, frame, provenance and text-span contracts consumed by
// biblical context. This projection is built only for a requested verse.
export function personPassageContext(directory, rows, ref, edition, text, catalog, actualRevision) {
  if (!catalog.revisions[edition] || catalog.revisions[edition] !== actualRevision) return null;
  const scope=profileTarget(ref,edition);
  if (!scope || !text) return null;
  const sourceId="source:profiles:"+edition, frameId="context:profiles:"+edition+":"+ref;
  const evidence={basis:"explicit",review_status:"project_reviewed",confidence:null,uncertainty:null,
    provenance:[{source_id:sourceId,target:scope,note:"Exact packaged English wording in this verse."}]};
  const entities=new Map(),mentions=[];
  for(const [id,word,editions] of rows) {
    const person=directory.byId.get(id), target=mentionTarget({word,editions,ref},edition,text,catalog.editions);
    if (!person || !target) continue;
    entities.set(id,{id,record_type:"entity",entity_type:"person",label:person.label,identity_scope:null,...evidence});
    mentions.push({id:"mention:profiles:"+id+":"+edition+":"+ref+":"+target.anchor.char_start+":"+target.anchor.char_end,record_type:"entity_mention",
      entity_id:id,scope:target,wording:word,frame_id:frameId,...evidence});
  }
  if(!mentions.length)return null;
  const bundle={id:"context-bundle:profiles:"+edition+":"+ref,schema_version:1,authority:"project_reviewed_character_profiles",
    sources:[{id:sourceId,record_type:"source_reference",source_kind:"bundled_translation",title:edition.toUpperCase(),
      locator:"app/data/verses/"+edition+"/"+scope.reference.book_id+".json",version:actualRevision,rights_reference:"NOTICE.md"}],
    references:[{target:scope,text,source_id:sourceId,source_tokens:[]}],entities:[...entities.values()],mentions,
    frames:[{id:frameId,record_type:"context_frame",frame_kind:"verse",scope,parent_id:null,...evidence}],
    aliases:[],roles:[],relations:[],interpretations:[]};
  validateBiblicalContextBundle(bundle);return bundle;
}

// Use exact, case-sensitive surface text and whole-word boundaries. Wording may
// repeat for the same person. A reviewed mention points to its first qualified span.
export function findWording(text, word) {
  if (!word || !text) return -1;
  let start = text.indexOf(word);
  while (start >= 0) {
    if (!/[\p{L}\p{N}]/u.test(text[start-1] || "") &&
        !/[\p{L}\p{N}]/u.test(text[start+word.length] || "")) return start;
    start = text.indexOf(word, start + word.length);
  }
  return -1;
}

export function createPersonDirectory(catalog, relations) {
  if (catalog?.schema !== 1 || catalog.authority !== "biblical-context" || !Array.isArray(catalog.editions) ||
      new Set(catalog.editions).size !== catalog.editions.length || !catalog.editions.includes("bsb")) throw Error("Invalid person directory");
  const byId = new Map(), related = new Map(), ancestry = new Map();
  for (const p of catalog.people) {
    if (p.id !== biblicalPersonId(p.id.slice("entity:person:".length)) || byId.has(p.id) ||
        !p.label || !p.ref || !profileTarget(p.ref, "bsb") || !["named","unnamed","genealogy-only"].includes(p.kind)) throw Error("Invalid or duplicate person " + p.id);
    byId.set(p.id,p);
    related.set(p.id,[]);
    ancestry.set(p.id,[]);
  }
  const seen = new Set();
  for (const r of relations) {
    const names = Object.hasOwn(kinship,r.type) && kinship[r.type];
    if (!names || !relationshipBases.includes(r.basis) || r.from === r.to || !byId.has(r.from) || !byId.has(r.to) ||
        !r.account || !r.refs?.length || r.refs.some(ref => !profileTarget(ref,"bsb"))) throw Error("Invalid person relationship");
    const pair = names[0] === names[1] ? [r.from,r.to].sort() : [r.from,r.to];
    const key = JSON.stringify([...pair,r.type,r.account,r.basis]);
    if (seen.has(key)) throw Error("Duplicate relationship " + key);
    seen.add(key);
    related.get(r.from).push({id:r.to, label:names[0], edge:r});
    related.get(r.to).push({id:r.from, label:names[1], edge:r});
    if (["parent","ancestor"].includes(r.type) && !["disputed","reported"].includes(r.basis)) ancestry.get(r.from).push(r.to);
  }
  // Iterative topological check is safe for deep genealogies. Each traversal is
  // bounded separately and keeps account and evidence labels attached to the edge.
  const incoming = new Map([...byId.keys()].map(id => [id,0]));
  for (const children of ancestry.values()) for (const child of children) incoming.set(child,incoming.get(child)+1);
  const queue = [...byId.keys()].filter(id => incoming.get(id) === 0);
  for (let i=0; i<queue.length; i++) for (const child of ancestry.get(queue[i])) {
    incoming.set(child,incoming.get(child)-1);
    if (!incoming.get(child)) queue.push(child);
  }
  if (queue.length !== byId.size) throw Error("Conflicting ancestry cycle");
  function lineage(id, direction, depth=2, account="") {
    if (!["ancestors","descendants"].includes(direction)) throw Error("Invalid lineage direction");
    const labels = direction === "ancestors" ? ["Parent","Ancestor"] : ["Child","Descendant"];
    const visited = new Set([id]), work = [{id,level:0}], rows = [];
    let limited = false;
    for (let i=0;i<work.length;i++) {
      const node = work[i];
      if (node.level >= Math.min(5,Math.max(1,depth))) continue;
      for (const next of related.get(node.id) || []) {
        if (!labels.includes(next.label) || (account && next.edge.account !== account)) continue;
        // Never carry a path across competing gospel genealogies or through a qualified claim.
        const gospel = ["Matthew 1","Luke 3"].includes(next.edge.account) ? next.edge.account : node.gospel;
        if (node.gospel && gospel !== node.gospel) continue;
        if (rows.length === 60) { limited = true; break; }
        rows.push({...next,level:node.level+1,via:node.id});
        const key = next.id + "|" + (gospel || "");
        if (!visited.has(key) && !["reported","disputed"].includes(next.edge.basis)) {
          visited.add(key); work.push({id:next.id,level:node.level+1,gospel});
        }
      }
      if (limited) break;
    }
    return {rows,limited};
  }
  function search({query="",book="",testament="",role="",tribe=""}={}) {
    const term = query.trim().toLocaleLowerCase("en");
    return catalog.people.filter(p => (!book || p.books.includes(book)) &&
      (!testament || p.testaments.includes(testament)) && (!role || p.roles.includes(role)) &&
      (!tribe || p.tribes.includes(tribe)) && (!term || p.search.includes(term)));
  }
  return {byId,related,lineage,search};
}
