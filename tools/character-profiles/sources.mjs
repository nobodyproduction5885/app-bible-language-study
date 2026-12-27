import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { parseCsv } from "../audit-character-profile-inputs.mjs";

const sourceCodes = "GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV".split(" ");
const stepCodes = "Gen Exo Lev Num Deu Jos Jdg Rut 1Sa 2Sa 1Ki 2Ki 1Ch 2Ch Ezr Neh Est Job Psa Pro Ecc Sng Isa Jer Lam Ezk Dan Hos Jol Amo Oba Jon Mic Nam Hab Zep Hag Zec Mal Mat Mrk Luk Jhn Act Rom 1Co 2Co Gal Eph Php Col 1Th 2Th 1Ti 2Ti Tit Phm Heb Jas 1Pe 2Pe 1Jn 2Jn 3Jn Jud Rev".toLowerCase().split(" ");
const sha = data => createHash("sha256").update(data).digest("hex");
export const addTo = (map,key,value) => {
  if (!map.has(key)) map.set(key,[]);
  map.get(key).push(value);
};
export function readCandidates(root,lock,books) {
  assert(isAbsolute(root) && books.length === 66);
  const base = realpathSync(root);
  const consumed = {};
  function input(source,file) {
    const descriptor = lock.sources.find(s=>s.id===source).files.find(f=>f.path===file);
    const target = realpathSync(resolve(base,source,file));
    const rel = relative(base,target);
    assert(rel && !isAbsolute(rel) && !rel.startsWith(".."+sep));
    const bytes = readFileSync(target);
    assert.equal(bytes.length,descriptor.size_bytes);
    assert.equal(createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex"),descriptor.git_blob_sha1);
    consumed[source+"/"+file] = sha(bytes);
    return new TextDecoder("utf-8",{fatal:true}).decode(bytes);
  }
  const csv = name => parseCsv(input("bibledata","BibleData-"+name+".csv"));
  const persons=csv("Person"), labels=csv("PersonLabel"), relations=csv("PersonRelationship"), verseRows=csv("PersonVerse");
  const codeMap = new Map(sourceCodes.map((code,i)=>[code,books[i].id]));
  const stepMap = new Map(stepCodes.map((code,i)=>[code,books[i].id]));
  const counts = new Map(), positions = new Map();
  const verses = verseRows.map((v,index)=>{
    const [,code,c,n] = /^(\w+) (\d+):(\d+)$/.exec(v.reference_id) || [];
    assert(codeMap.has(code) && +c && (+n || code==="PSA" && n==="0"), "Unmapped BibleData reference "+v.reference_id);
    const ref=codeMap.get(code)+":"+c+":"+n;
    const ordinal=(counts.get(v.person_verse_id)||0)+1;
    counts.set(v.person_verse_id,ordinal);
    const row={row:index+2,sequence:v.person_verse_sequence,key:v.person_verse_id,ordinal,ref,
      person:v.person_id,label:v.person_label_id,word:v.person_label,status:v.person_id==="NA"?"no_person_sentinel":"source_only"};
    if (v.person_id!=="NA") addTo(positions,ref+"\t"+v.person_label,row);
    return row;
  });
  const stepFile=lock.sources.find(s=>s.id==="step").files.find(f=>f.path.includes("TIPNR")).path;
  const text=input("step",stepFile), sections=[], mentions=new Map(), names=new Map();
  let record=null, header=false;
  for(const raw of text.split(/\r?\n/u)) {
    const fields=raw.trimEnd().split("\t"), first=fields[0].trim();
    if (first.startsWith("$========== ")) {
      header=true; record={marker:first.slice(12).trim(),forms:[],ambiguous:false,unparsed:0};
      sections.push(record); continue;
    }
    if (!record) continue;
    if (header) {
      const delimiter=first.indexOf("=");
      record.key=delimiter<0?first:first.slice(0,delimiter);
      record.type=(fields[8]||"").trim();
      record.name=record.key.split("@")[0]; header=false;
      addTo(names,record.name.toLowerCase(),record);
      continue;
    }
    if(first.startsWith("@Ambiguity=")) { record.ambiguous ||= Boolean(first.slice(11).trim()); continue; }
    if(!first.startsWith("– ") || first==="– Total") continue;
    const formKey=(fields[1]||"").trim(), name=formKey.split(/[|@]/u)[0];
    const original=(fields[2]||"").split("=").at(-1)?.trim();
    const kind=first.slice(2);
    const refs=[];
    for(const token of (fields[4]||"").split(/;\s*/u)) {
      if (!token.trim()) continue;
      const match=/^(\w+)\.(\d+)\.(\d+)([a-z]?)$/.exec(token.trim());
      if(!match || !stepMap.has(match[1].toLowerCase())) { record.unparsed++; continue; }
      const ref=stepMap.get(match[1].toLowerCase())+":"+match[2]+":"+match[3];
      refs.push(ref);
      if (["Named","Greek","Spelled","Aramaic"].includes(kind)) addTo(mentions,ref+"\t"+name,{record,original,kind});
    }
    record.forms.push({name,kind,original,refs});
  }
  const identities=new Map(persons.map(p=>[p.person_id,p]));
  assert.equal(identities.size,3009);
  return {persons,labels,relations,verses,positions,sections,mentions,names,identities,consumed};
}

// Each accepted signature explicitly puts the same named person in a textual role.
// Metonymy, lists, titles alone and bare name matches have no promotion rule.
const individualGrammar = [
  ["speaker",/^(?: (?:then |also |again )?(?:said|replied|answered|asked|declared|prayed|wept|married|begged|testified|confessed)\b)/u],
  ["personal action",/^ (?:reigned|married|died|begot|begat|fathered|prophesied|bowed|knelt|slept with|tore his robes|tore her clothes)\b/u],
  ["personal status",/^(?: king of | queen of |,? (?:his|her) (?:wife|husband|sister|brother|firstborn|son|daughter)\b| (?:his|her) son\b)/u],
  ["personal office",/^(?:,? the |, a | was (?:a |the ))(?:priest|prophet|prophetess|scribe|cupbearer|physician|governor|commander|gatekeeper|tax collector|king|queen)\b/u],
  ["named kin",/^(?: (?:was (?:the )?)?(?:the )?(?:father|mother|son|daughter|wife|husband|brother|sister) of\b|(?:,? (?:the )?(?:son|daughter|wife|husband|brother|sister) of\b))/u],
  ["genealogical formula",/^(?: became the father of\b| was (?:\d+|[a-z-]+) years old when\b)/u]
];
export function personalConstruction(text,word,start) {
  if(start<0 || !/^[A-Z][a-zA-Z-]{1,36}$/.test(word)) return null;
  const before=text.slice(0,start), after=text.slice(start+word.length);
  for(const [kind,re] of individualGrammar) if(re.test(after)) return kind;
  if (/\b(?:the |a |his |her )?(?:father|mother|husband|wife|brother|sister|daughter|son) of $/u.test(before)) return "named kin";
  if (/\b(?:named (?:his|her) (?:son|daughter|wife)|(?:servant’s|servant's|wife’s|wife's) name was|Greet(?: my beloved)?) $/u.test(before)) return "personal introduction";
  if (/\b(?:a (?:man|woman|priest|prophet|scribe|disciple|servant) (?:named|called)|(?:the |a )(?:prophet|prophetess|priest|scribe|physician)) $/u.test(before)) return "personal introduction";
  // Only plain, uninterrupted lists under an explicit sons/daughters heading.
  const clause=text.slice(0,start+word.length).split(/[.;!?]/u).at(-1).trimStart();
  if (/^(?:(?:(?:And |Now )?[Tt]he |These (?:are|were) the )(?:sons|daughters|children) of [A-Z][\p{L}’-]+(?: were|:)|(?:[A-Z][\p{L}’-]+) had (?:[a-z]+ )?(?:sons|daughters):)\s+/u.test(clause)) {
    const list=clause.replace(/^.*?(?: were|:)\s+/u,"");
    if (/^(?:[A-Z][\p{L}-]+(?:, (?:and )?| and ))*[A-Z][\p{L}-]+$/u.test(list)) return "explicit family roster";
  }
  return null;
}
export function personSection(s) {
  return s.marker==="PERSON(s)" && ["Male","Female"].includes(s.type) && !s.ambiguous && !s.key.includes("?");
}
export function reviewClass(record) {
  if(record.marker==="PLACE+PERSON") return "mixed_person_place";
  if(record.marker==="PLACE") return "place";
  if(record.type==="Group") return "collective";
  if(record.type==="Supernatural") return "divine_or_supernatural";
  if(record.marker!=="PERSON(s)") return "other_or_symbolic";
  if(record.ambiguous || record.key.includes("?")) return "ambiguous";
  return personSection(record)?"candidate_person":"unclassified_person_marker";
}
