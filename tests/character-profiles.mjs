import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createPersonDirectory, profileTarget, mentionTarget, evidenceKinds, personPassageContext } from "../app/src/biblical-context/person-profiles.js";
import { createJohn10ContextFixture } from "../app/src/biblical-context/john10-fixture.js";
const read=p=>JSON.parse(readFileSync(new URL("../"+p,import.meta.url),"utf8"));
const prefix="app/data/character-profiles/";
const catalog=read(prefix+"catalog.json"), edges=read(prefix+"relations.json"), coverage=read("docs/source-review/character-profile-coverage.json");
const start=performance.now(), model=createPersonDirectory(catalog,edges);
const id=s=>"entity:person:"+s, get=s=>model.byId.get(id(s));
assert.equal(catalog.editions.length,10);assert.equal(coverage.books.length,66);
assert.equal(catalog.primary,"bsb"); assert.equal(coverage.counts.profiles,model.byId.size);
assert.equal(coverage.counts.attributes,Object.values(coverage.counts.attributesByEvidence).reduce((a,b)=>a+b,0));
const shardMap=new Map(), bookMap=new Map(), observed=new Map(), bd=new Set(), step=new Set();
function text(ref,e) {
  const [b,c,v]=ref.split(":"),key=e+"/"+b;
  if(!bookMap.has(key))bookMap.set(key,read("app/data/verses/"+key+".json"));
  return bookMap.get(key).chapters[c]?.[v];
}
let checked=0, spanCount=0;
for(const p of catalog.people) {
  if(!shardMap.has(p.shard))shardMap.set(p.shard,read(prefix+"profiles/"+p.shard+".json"));
  const detail=shardMap.get(p.shard)[p.id];
  assert.equal(p.id,detail.id);assert(detail.mentions.length);
  if(detail.bd) {assert(!bd.has(detail.bd));bd.add(detail.bd);}
  if(detail.step) {assert(!step.has(detail.step));step.add(detail.step);}
  assert.notEqual(detail.bd,"YHVH_1");
  for(const f of detail.forms) if(f.transliteration) {
    assert(detail.bd && f.transliterationLabel && f.form);
    assert(p.search.includes(f.transliteration.toLowerCase()));
  }
  for (const a of detail.attributes) {assert(Object.hasOwn(evidenceKinds,a.kind) && a.edition==="bsb" && a.text);for(const r of a.refs)assert(text(r,"bsb"));}
  for(const m of detail.mentions) {
    assert(m.editions>0 && m.editions<1024);spanCount++;
    const bk=m.ref.split(":")[0]; if(!observed.has(bk))observed.set(bk,{});
    const dict=observed.get(bk);(dict[m.ref]??=[]).push([p.id,m.word,m.editions]);
    for(const [i,e] of catalog.editions.entries()) if(m.editions & (1<<i)) {
      const target=mentionTarget(m,e,text(m.ref,e),catalog.editions);
      assert.equal(target?.target_type,"text_span",p.id+" "+m.ref+" "+e);assert.equal(target.edition_id,e);
      assert.equal(target.anchor.text_snapshot,m.word);checked++;
    }
  }
}
assert.equal(spanCount,coverage.counts.qualifiedSpans);
assert.equal(checked,coverage.books.reduce((a,b)=>a+Object.values(b.editions).reduce((n,e)=>n+e.verified,0),0));
for(const b of coverage.books) {
  const index=read(prefix+"mentions/"+b.book+".json"), expected=observed.get(b.book)||{};
  assert.deepEqual(Object.keys(index).sort(),Object.keys(expected).sort());
  for(const ref of Object.keys(index)) {
    assert.deepEqual(index[ref].map(JSON.stringify).sort(),expected[ref].map(JSON.stringify).sort());
    for(const [bit,edition] of catalog.editions.entries()) {
      const assigned=new Map();
      for(const [person,word,mask] of index[ref]) if(mask & (1<<bit)) {
        assert(!assigned.has(word) || assigned.get(word)===person,"Conflicting wording identity at "+edition+" "+ref+" "+word);
        assigned.set(word,person);
      }
    }
  }
}
assert.deepEqual([...model.byId.keys()].filter(x=>x===id("jesus")),[id("jesus")]);
assert(createJohn10ContextFixture(read("app/data/verses/bsb/john.json")).entities.some(x=>x.id===id("jesus")));
for(const s of ["abraham","sarah","isaac","hagar","ishmael","jacob","esau","leah","rachel","joseph-rachel","moses","aaron","miriam","ruth","boaz","obed","jesse","david","solomon","mary-jesus","joseph-mary","jesus","peter","john-zebedee","paul"]) assert(get(s),s);
for(const name of ["Mary","James","John","Joseph","Judas","Simon","Zechariah","Abijah"]) assert(model.search({query:name}).filter(p=>p.label===name || shardMap.get(p.shard)[p.id].aliases.some(a=>a.word===name)).length>=2,name);
assert(model.search({query:"Cephas"}).some(p=>p===get("peter")));
assert(model.search({tribe:"Benjamin"}).includes(get("paul")));
assert(model.search({role:"Prophetess",testament:"OT",book:"exodus"}).includes(get("miriam")));
assert.equal(get("pharaoh-daughter").kind,"unnamed");assert.equal(get("achim").kind,"genealogy-only");
assert(model.related.get(id("moses")).some(x=>x.label==="Parent" && x.id===id("pharaoh-daughter") && x.edge.basis==="adoptive"));
assert(model.lineage(id("joseph-mary"),"ancestors",3,"Matthew 1").rows.some(x=>x.id===id("jacob-matthan")));
assert(!model.lineage(id("joseph-mary"),"ancestors",3,"Matthew 1").rows.some(x=>x.id===id("heli")));
assert(model.lineage(id("joseph-mary"),"ancestors",3,"Luke 3").rows.some(x=>x.id===id("heli")));
const sample=edges[0];
for(const bad of [{...sample,to:sample.from},{...sample,to:id("missing")},{...sample,refs:[]}]) assert.throws(()=>createPersonDirectory(catalog,[bad]));
assert.throws(()=>createPersonDirectory(catalog,[sample,sample]),/Duplicate/);
assert.throws(()=>createPersonDirectory(catalog,[sample,{...sample,from:sample.to,to:sample.from}]),/cycle/);
const m=shardMap.get(get("jesus").shard)[id("jesus")].mentions.find(x=>x.ref==="acts:8:37");
assert(!text(m.ref,"bsb"));assert(mentionTarget(m,"kjv",text(m.ref,"kjv"),catalog.editions));
assert.equal(mentionTarget(m,"bsb",text(m.ref,"kjv"),catalog.editions),null);
assert.equal(mentionTarget(m,"kjv","Other wording",catalog.editions),null);
assert(profileTarget("john:10:23","bsb").target_id);
const verseKey="john:10:23", hits=read(prefix+"mentions/john.json")[verseKey];
const selected=personPassageContext(model,hits,verseKey,"kjv",text(verseKey,"kjv"),catalog,catalog.revisions.kjv);
assert.equal(selected.entities.find(x=>x.id===id("jesus")).entity_type,"person");
assert(selected.mentions.every(x=>x.scope.edition_id==="kjv" && x.scope.target_type==="text_span"));
assert.equal(personPassageContext(model,hits,verseKey,"kjv",text(verseKey,"kjv"),catalog,"wrong-source"),null);
assert.equal(personPassageContext(model,hits,verseKey,"bsb","unrelated text",catalog,catalog.revisions.bsb),null);
assert(coverage.books.every(b=>b.profiles>0 && Object.keys(b.editions).length===10));
assert.equal(Object.values(coverage.counts.bibleDataRows).reduce((a,b)=>a+b,0)+coverage.books.reduce((n,b)=>n+b.sentinel,0),44267);
assert(coverage.books.every(b=>Object.values(b.rowDispositions).reduce((n,v)=>n+v,0)===b.sourceRows));
assert(coverage.classifiedPassages.some(b=>b.classification==="symbolic") && coverage.classifiedPassages.some(b=>b.classification==="parable"));
// New directed and attributed claims remain inspectable in their original canonical profiles.
const detail = key => shardMap.get(get(key).shard)[id(key)];
const identityCounts=coverage.counts.bibleDataIdentityDispositions;
assert.equal(identityCounts.qualified_crosswalk,bd.size);
assert.equal(identityCounts.divine_source_convention,1);
assert.equal(identityCounts.unresolved+identityCounts.divine_source_convention,coverage.counts.unresolvedBibleData);
for(const [key,edition,ref,word] of [
  ["bd-nympha-1","kjv","colossians:4:15","Nymphas"],["bd-keziah-1","drb","job:42:14","Cassia"]
]) {
  assert(model.search({query:word}).includes(get(key)));
  const record=detail(key), mention=record.mentions.find(m=>m.ref===ref && m.word===word);
  assert(mentionTarget(mention,edition,text(ref,edition),catalog.editions));
  assert.equal(mentionTarget(mention,"bsb",text(ref,"bsb"),catalog.editions),null);
  assert(!record.aliases.some(a=>a.word===word));
}
for(const [key,ref] of [["bd-joseph-11","acts:1:23"],["bd-judas-5","acts:15:22"]]) {
  assert(detail(key).aliases.some(a=>a.word==="Barsabbas" && a.ref===ref));
  assert(model.search({query:"Barsabbas"}).includes(get(key)));
}
assert(detail("bd-kelaiah-1").aliases.some(a=>a.word==="Kelita" && a.ref==="ezra:10:23"));
assert.equal(detail("bd-eleazar-2").bd,"Eleazar_2");
assert(!detail("eleazar-aaron").mentions.some(m=>m.ref==="1_samuel:7:1"));
assert.equal(detail("bd-hanun-2").ref,"nehemiah:3:13");
assert.equal(detail("bd-hanun-3").ref,"nehemiah:3:30");
assert(edges.some(e=>e.from===id("bd-zalaph-1") && e.to===id("bd-hanun-3") && e.type==="parent"));
assert(!edges.some(e=>e.from===id("bd-joshaphat-1") && e.to===id("bd-hanan-3")));
assert(edges.some(e=>e.from===id("bd-hiel-1") && e.to===id("bd-segub-1") && e.type==="parent"));
assert(!detail("bd-segub-2").mentions.some(m=>m.ref==="1_kings:16:34"));
assert.match(detail("bd-baana-1").description,/son of Ahilud/);
assert.match(detail("bd-baana-2").description,/son of Hushai/);
assert(!edges.some(e=>e.type==="parent" && e.from===id("bd-korah-4") && e.to===id("bd-tappuah-1")));
assert(edges.some(e=>e.type==="parent" && e.from===id("daughter-sheshan") && e.to===id("bd-attai-1")));
assert(detail("cupbearer-joseph").attributes.some(a=>a.kind==="self" && a.refs.includes("genesis:41:9")));
assert(!detail("baker-joseph").mentions.some(m=>m.ref==="genesis:41:9"));
assert(detail("bd-nympha-1").attributes.some(a=>a.edition==="bsb" && a.kind==="attributed"));
const tabitha = detail("bd-tabitha-1");
assert.equal(tabitha.bd,"Tabitha_1");
assert.equal(tabitha.reviewMethod,"editorial");
assert(tabitha.aliases.some(a=>a.word==="Dorcas" && a.ref==="acts:9:36"));
for (const w of ["Tabitha","Dorcas"]) assert.equal(tabitha.mentions.find(m=>m.ref==="acts:9:36" && m.word===w)?.editions,1023);
assert(detail("bd-tertius-1").attributes.some(a=>a.kind==="self" && a.refs.includes("romans:16:22")));
assert(detail("enoch-jude").attributes.some(a=>a.kind==="tradition" && a.refs.includes("jude:1:14")));
assert.notEqual(detail("bd-jesus-1").id,detail("jesus").id);
assert.equal(detail("bd-jesus-1").bd,"Jesus_1");
assert.equal(detail("epaphras-colossians").bd,null);
assert.equal(detail("epaphroditus").bd,"Epaphroditus_1");
assert(!detail("epaphroditus").mentions.some(m=>m.ref==="colossians:4:12"));
assert.equal(detail("rufus-romans").bd,null);
assert(!detail("rufus-romans").mentions.some(m=>m.ref==="mark:15:21"));
assert.equal(detail("bd-demetrius-2").step,null);
assert(detail("widow-nain").kind==="unnamed");
assert(edges.some(e=>e.from===id("widow-nain") && e.to===id("son-widow-nain") && e.type==="parent" && e.basis==="stated"));
assert(edges.some(e=>e.from===id("rahab") && e.to===id("boaz") && e.account==="Matthew 1"));
assert(!edges.some(e=>e.from===id("naomi") && e.to===id("obed") && ["parent","ancestor"].includes(e.type)));
assert.equal(detail("bd-simon-9").step,null);
assert(!detail("bd-simon-9").mentions.some(m=>m.ref==="acts:10:32" && m.word==="Simon"));
assert.equal(detail("sosthenes-acts").bd,null);
assert.equal(detail("sosthenes-acts").step,null);
assert.equal(detail("bd-tertius-1").mentions.find(m=>m.ref==="romans:16:22" && m.word==="Tertius")?.editions,1023);
assert(detail("bd-gideon-1").aliases.some(a=>a.word==="Jerubbaal" && a.ref==="judges:6:32"));
assert(edges.some(e=>e.from===id("bd-eve-1") && e.to===id("bd-abel-1") && e.basis==="birth" && e.refs.includes("genesis:4:2")));
assert.notEqual(detail("centurion-cross-matthew").id,detail("centurion-cross-luke").id);
assert(coverage.unnamedDiscovery.generic_legal_case>0 && coverage.unnamedDiscovery.named_in_passage>0);
const sadoc=detail("bd-zadok-7").mentions.find(m=>m.ref==="matthew:1:14" && m.word==="Sadoc");
assert(mentionTarget(sadoc,"kjv",text(sadoc.ref,"kjv"),catalog.editions));
assert(!detail("sala-luke").mentions.some(m=>m.ref==="luke:3:32" && m.word==="Salmon"));
assert(!detail("arni-luke").mentions.some(m=>m.ref==="luke:3:33" && m.word==="Aram"));
assert.equal(coverage.counts.editorial,[...shardMap.values()].flatMap(Object.values).filter(p=>p.reviewMethod==="editorial").length);
assert.equal(coverage.counts.aliases,[...shardMap.values()].flatMap(Object.values).reduce((n,p)=>n+p.aliases.length,0));
for (const [subdir,expected] of [["profiles",[...shardMap.keys()]],["mentions",coverage.books.map(b=>b.book)]]) {
  const files=readdirSync(new URL("../"+prefix+subdir+"/",import.meta.url));
  assert.deepEqual(files.sort(),expected.map(k=>k+".json").sort(),"Unexpected or missing "+subdir+" shard");
}
const elapsed=performance.now()-start;
const traversalStart=performance.now();
for(const p of catalog.people) for(const dir of ["ancestors","descendants"]) assert(model.lineage(p.id,dir,999).rows.length<=60);
console.log(JSON.stringify({status:"PASS",profiles:catalog.people.length,checkedEditionAnchors:checked,uniqueSpans:spanCount,
  relationships:edges.length,validationMs:Math.round(elapsed),allTraversalsMs:Math.round(performance.now()-traversalStart)}));
