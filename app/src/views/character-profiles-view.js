import { DATA_ROOT } from "../config.js";
import { fetchJson, resolveScripturePassage } from "../data-service.js";
import { parseReaderRoute } from "../routing.js";
import { createPersonDirectory, evidenceKinds, mentionTarget, profileTarget, personPassageContext } from "../biblical-context/person-profiles.js";

const data = name => fetchJson(DATA_ROOT + "/character-profiles/" + name + ".json");
const node = (tag, text = "", css = "") => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (css) el.className = css;
  return el;
};
const button = (label, fn, css = "study-set-button") => {
  const el = node("button",label,css);
  el.type = "button"; el.addEventListener("click",fn); return el;
};
function disclosure(title) {
  const wrap = node("details"); wrap.append(node("summary",title)); return wrap;
}
function field(label, control) {
  control.setAttribute("aria-label",label);
  const el=node("label","","profile-field");el.append(node("span",label),control);return el;
}
function choice(first, values) {
  const el=node("select");
  if(first) el.add(new Option(first,""));
  for(const entry of values) el.add(Array.isArray(entry)?new Option(entry[1],entry[0]):new Option(entry,entry));
  return el;
}
const group = () => node("div","","profile-actions");
const focus = el => { if(el?.isConnected) el.focus({preventScroll:true}); };
const pageSize=24;
export async function mountProfiles(ctx,wrap,scope) {
  const [catalog,relations]=await Promise.all([data("catalog"),data("relations")]);
  const directoryModel=createPersonDirectory(catalog,relations);
  const {byId,related,lineage,search}=directoryModel;
  const edition=scope?.translation_id || ctx.state.translationId;
  const names = new Map(ctx.state.manifest.books.map(b=>[b.id,b.name]));
  const origin=parseReaderRoute();
  const scopeRef=scope ? [scope.reference.book_id,scope.reference.chapter,scope.reference.verse_start].join(":")
    : !origin.home && origin.verse ? [origin.bookId,origin.chapter,origin.verse].join(":") : null;
  const pretty = ref => {const [b,c,v]=ref.split(":");return (names.get(b)||b)+" "+c+":"+v;};
  const refLabel = (ref,ed=edition)=>pretty(ref)+" · "+ed.toUpperCase();
  function current() { return wrap.isConnected && ctx.state.translationId===edition; }
  let epoch=0, trail=[], priorSelection=null;
  const filters={query:"",book:"",testament:"",role:"",tribe:""}, q=node("input");
  q.type="search";q.placeholder="Name, title or attribute";q.autocomplete="off";
  const books=choice("All books",[...names]), testaments=choice("Both testaments",[["OT","Old Testament"],["NT","New Testament"]]);
  const facets=key=>[...new Set(catalog.people.flatMap(p=>p[key]))].sort();
  const roles=choice("All roles",facets("roles")), tribes=choice("All tribes",facets("tribes"));
  const filterBox=disclosure("Filter profiles");
  const controls=node("div","","profile-filters");
  controls.append(field("Testament",testaments),field("Book",books),field("Role",roles),field("Tribe",tribes));
  filterBox.append(controls);
  const results=node("ul","","profile-results"), count=node("p","","profile-muted"), pagination=group();
  count.setAttribute("role","status");
  const labelCounts = new Map();
  for (const person of catalog.people) labelCounts.set(person.label,(labelCounts.get(person.label) || 0) + 1);
  let page=0;
  function paintResults() {
    const found=search(filters);
    count.textContent=found.length+" "+(found.length===1?"profile":"profiles")+(found.length?" · "+(page*pageSize+1)+"–"+Math.min(found.length,(page+1)*pageSize):"");
    results.replaceChildren();pagination.replaceChildren();
    for(const p of found.slice(page*pageSize,(page+1)*pageSize)) {
      const li=node("li"), link=button(p.label,()=>void openProfile(p.id),"profile-person");
      link.dataset.person=p.id;
      const context = p.description && labelCounts.get(p.label) > 1 ? p.description + " · " + pretty(p.ref) : p.description || pretty(p.ref);
      link.append(node("small",context));
      li.append(link);results.append(li);
    }
    for(const [dir,label] of [[-1,"Previous profiles"],[1,"Next profiles"]]) {
      if(dir<0?page>0:(page+1)*pageSize<found.length) pagination.append(button(label,()=>{page+=dir;paintResults();focus(results.querySelector("button"));}));
    }
  }
  q.addEventListener("input",()=>{filters.query=q.value;page=0;paintResults();});
  for(const [el,key] of [[books,"book"],[testaments,"testament"],[roles,"role"],[tribes,"tribe"]])
    el.addEventListener("change",()=>{filters[key]=el.value;page=0;paintResults();});
  const contextBox=node("section","","profile-context");
  function directory(returnFocus=false) {
    epoch++;trail=[];wrap.replaceChildren();
    wrap.append(field("Find a person",q),filterBox);
    if(scopeRef) wrap.append(contextBox);
    const coverage=disclosure("About coverage and sources");
    coverage.append(node("p","This directory includes "+catalog.people.length+" people with reviewed evidence. The census covers 66 books. Unresolved names, unnamed people and relationships are still under review. BSB is the primary reference edition."),
      node("p","Person labels and original forms use selected metadata from STEPBible.org at Tyndale House Cambridge and Brady Stephenson’s BibleData (CC BY 4.0). The project reconciled records, checked local wording and wrote the profile notes. Full credits appear in the bundled notices."));
    coverage.addEventListener("toggle",async()=>{
      if(!coverage.open || coverage.dataset.loaded) return;
      coverage.dataset.loaded="true";
      try {
        const ledger=await data("coverage");
        const selected=ledger.books.find(b=>b.book===(filters.book||ctx.state.bookId));
        if(selected)coverage.append(node("p",(names.get(selected.book)||selected.book)+" · "+selected.profiles+" profiles, "+selected.mentions+" reviewed wordings, "+selected.sourceOnly+" source-only rows."));
        const counts=ledger.counts.bibleDataIdentityDispositions;
        const detail=counts?" Of these, "+counts.unresolved+" remain unresolved and "+counts.divine_source_convention+" has an attributed divine-source convention.":"";
        coverage.append(node("p",ledger.counts.unresolvedBibleData+" BibleData identity records have no profile crosswalk."+detail));
        for(const b of ledger.boundaries.filter(b=>["parable","symbolic","ambiguous"].includes(b.classification)).slice(0,6)) {
          coverage.append(node("p",pretty(b.ref)+" · "+b.classification+" · "+b.reason));
        }
      } catch {delete coverage.dataset.loaded;}
    });
    wrap.append(count,results,pagination,coverage);paintResults();
    const selected=returnFocus && priorSelection && [...results.querySelectorAll("button")].find(el=>el.dataset.person===priorSelection);
    focus(selected||q);
  }
  async function showContext() {
    if(!scopeRef) return;
    const [book]=scopeRef.split(":");
    contextBox.replaceChildren(node("h4","People in "+refLabel(scopeRef)));
    try {
      const [index,passage,packs]=await Promise.all([data("mentions/"+book),resolveScripturePassage(edition,profileTarget(scopeRef,edition).reference),fetchJson(DATA_ROOT+"/package-manifest.json")]);
      const revision=packs.feature_packs.find(p=>p.id==="translation-"+edition)?.sha256;
      const bundle=passage.status==="available" && personPassageContext(directoryModel,index[scopeRef]||[],scopeRef,edition,passage.verses[0].text,catalog,revision);
      const ids=new Set((bundle?.entities||[]).map(p=>p.id));
      const links=group();
      for(const id of ids) links.append(button(byId.get(id).label,()=>void openProfile(id)));
      contextBox.append(ids.size?links:node("p","No reviewed mention at this location in "+edition.toUpperCase()+"."));
    } catch {contextBox.append(button("Retry passage lookup",()=>void showContext()));}
  }
  function evidenceControls(refs, host) {
    const groupEl=group();
    for(const ref of refs) groupEl.append(button(pretty(ref),()=>void preview(ref,host),"profile-ref"));
    host.append(groupEl);
  }
  let previewSequence=0;
  async function preview(ref,host,mention=null) {
    const sequence=++previewSequence, gen=epoch;
    wrap.querySelector(".profile-preview")?.remove();
    const box=node("div","","profile-preview");box.setAttribute("role","status");
    box.textContent="Loading "+refLabel(ref)+"…";host.append(box);
    const target=profileTarget(ref,edition);
    const [passage, packs]=await Promise.all([
      resolveScripturePassage(edition,target.reference),
      fetchJson(DATA_ROOT+"/package-manifest.json").catch(()=>null)
    ]);
    if (sequence!==previewSequence || gen!==epoch || !current() || !box.isConnected) return;
    box.replaceChildren(node("strong",refLabel(ref)));
    const revision=packs?.feature_packs?.find(pack=>pack.id==="translation-"+edition)?.sha256;
    if(!revision || revision!==catalog.revisions[edition]) {
      box.append(node("p","The reviewed edition source could not be verified."),button("Retry passage",()=>void preview(ref,host,mention)));
      return;
    }
    if(passage.status!=="available") {
      box.append(node("p","This passage is unavailable in "+edition.toUpperCase()+"."));
      if(passage.status==="error") box.append(button("Retry passage",()=>void preview(ref,host,mention)));
      return;
    }
    const text=passage.verses[0].text, line=node("p");
    const span=mention && mentionTarget(mention,edition,text,catalog.editions);
    if(span) {const {char_start, char_end}=span.anchor;line.append(text.slice(0,char_start),node("mark",text.slice(char_start,char_end)),text.slice(char_end));}
    else line.textContent=text;
    box.append(line,button("Open in Reader",async()=>{
      if(!current() || gen!==epoch || !box.isConnected) return;
      const ok=await ctx.goToRoute({translationId:edition,bookId:target.reference.book_id,chapter:String(target.reference.chapter),verse:String(target.reference.verse_start)},
        {requireExactTranslation:true,isCurrent:()=>current() && gen===epoch && box.isConnected,preserveDetailView:"character-profiles",revealReaderOnDrawer:true});
      if(!ok && current()) box.append(node("p","Reader navigation was unavailable."));
    }));
  }
  function lineageView(p) {
    const el=disclosure("Explore ancestors and descendants");
    const direction=choice(null,[["ancestors","Ancestors"],["descendants","Descendants"]]);
    const accounts=choice("All accounts",[...new Set(relations.map(r=>r.account))].sort());
    const generations=choice(null,["1","2","3","4","5"]);generations.value="2";
    const widgets=node("div","","profile-filters");widgets.append(field("Direction",direction),field("Account",accounts),field("Generations",generations));
    const format=choice(null,[["list","List"],["diagram","Diagram"]]);
    widgets.append(field("Lineage display",format));
    const list=node("ol","","profile-lineage");const status=node("p","","profile-muted");status.setAttribute("role","status");
    function show() {
      const {rows,limited}=lineage(p.id,direction.value,Number(generations.value),accounts.value);
      list.replaceChildren();list.classList.toggle("profile-diagram",format.value==="diagram");
      if(format.value==="diagram") {
        const root=node("li",p.label,"profile-root");root.setAttribute("aria-label","Selected person "+p.label);list.append(root);
      }
      const levels=new Map();
      for(const item of rows) {
        let parent=list;
        if(format.value==="diagram") {
          if(!levels.has(item.level)) {
            const generation=node("li","","profile-generation");
            const label=node("strong",(direction.value==="ancestors"?"Ancestors":"Descendants")+" · step "+item.level);
            const cards=node("ul","","profile-nodes");
            generation.append(label,cards);list.append(generation);levels.set(item.level,cards);
          }
          parent=levels.get(item.level);
        }
        const li=node("li");li.dataset.level=String(item.level);
        li.append(node("small","Step "+item.level+" · "+item.label+" of "+byId.get(item.via).label),
          button(byId.get(item.id).label,()=>void openProfile(item.id),"profile-ref"),node("small",item.edge.account+" · "+item.edge.basis));
        parent.append(li);
      }
      status.textContent=limited?"Showing 60 connections. Select an account or a closer generation." :rows.length+(rows.length===1?" connection":" connections")+" in this view.";
    }
    for(const select of [direction,accounts,generations,format]) select.addEventListener("change",show);
    el.addEventListener("toggle",()=>{if(el.open)show();});el.append(widgets,status,list);return el;
  }
  async function openProfile(id,back=false) {
    if(!byId.has(id)) return;
    if(!trail.length) priorSelection=id;
    if(!back) trail.push(id);
    const gen=++epoch;
    const returnBtn=button("Directory",()=>directory(true));
    const nav=group();nav.append(returnBtn);
    if(trail.length>1) nav.append(button("Previous person",()=>{trail.pop();void openProfile(trail.at(-1),true);}));
    const p=byId.get(id), title=node("h3",p.label);title.tabIndex=-1;
    wrap.replaceChildren(nav,title,node("p",p.description||"Named at "+pretty(p.ref)+"."));focus(title);
    let record;
    try {record=(await data("profiles/"+p.shard))[id];if(!record)throw Error("Missing profile");}
    catch {
      if(gen===epoch && current()) {
        const message = node("p","The profile details could not be loaded.");
        message.setAttribute("role","status");
        wrap.append(message,button("Retry profile",()=>void openProfile(id,true)));
      }
      return;
    }
    if(gen!==epoch) return;
    if(!record.attributes.length) {
      const evidence=node("div");evidence.append(node("small","Identifying passage"));evidenceControls([p.ref],evidence);wrap.append(evidence);
    }
    const alternate=record.aliases.map(a=>a.word);
    if(alternate.length) wrap.append(node("p","Also called "+alternate.join(" · "),"profile-muted"));
    if(record.attributes.length) {
      const box=node("section");box.append(node("h4","Life and character"));
      for(const a of record.attributes) {
        const block=node("article","","profile-assertion");
        block.append(node("small",evidenceKinds[a.kind]+" · "+a.edition.toUpperCase()),node("p",a.text));evidenceControls(a.refs,block);box.append(block);
      }
      wrap.append(box);
    } else wrap.append(node("p",record.kind==="genealogy-only"?"The reviewed evidence identifies this person in a genealogy. Further biographical details are unknown.":"No biographical assertions have been reviewed for this profile.","profile-muted"));
    const direct=related.get(id);
    if(direct.length) {
      const family=node("section");family.append(node("h4","Family and related people"));
      for(const item of direct) {
        const row=node("div","","profile-kin");
        row.append(node("small",item.label+" · "+item.edge.account+" · "+item.edge.basis),button(byId.get(item.id).label,()=>void openProfile(item.id),"profile-ref"));
        if(item.edge.note)row.append(node("p",item.edge.note));
        evidenceControls(item.edge.refs,row);family.append(row);
      }
      wrap.append(family,lineageView(p));
    } else wrap.append(node("p","Family relationships remain unverified.","profile-muted"));
    const mentions=disclosure("Scripture mentions");
    const verified=record.mentions.filter(m=>m.editions & (1<<catalog.editions.indexOf(edition)));
    const list=group(), wordingsPerPassage=new Map();
    for (const m of verified) wordingsPerPassage.set(m.ref,(wordingsPerPassage.get(m.ref) || 0) + 1);
    let limit=0;
    function more() {
      list.querySelector("[data-more]")?.remove();
      for(const m of verified.slice(limit,limit+20)) {
        const label = wordingsPerPassage.get(m.ref) > 1 ? pretty(m.ref) + " · " + m.word : pretty(m.ref);
        list.append(button(label,()=>void preview(m.ref,mentions,m),"profile-ref"));
      }
      limit+=20;
      if(limit<verified.length){const next=button("More mentions",more);next.dataset.more="true";list.append(next);}
    }
    // Passage previews use the latched edition and verify the saved span against the actual verse.
    mentions.append(node("p",wordingsPerPassage.size+" reviewed passage"+(wordingsPerPassage.size===1?"":"s")+" in "+edition.toUpperCase()+"."),list);
    more();
    if(!verified.length) evidenceControls([p.ref],mentions);
    const otherRefs=[...new Set(record.mentions.filter(m=>!(m.editions & (1<<catalog.editions.indexOf(edition)))).map(m=>m.ref))].filter(ref=>!wordingsPerPassage.has(ref));
    if(otherRefs.length) {
      const other=disclosure("References verified in other editions ("+otherRefs.length+")");
      let offset=0;
      const add=()=>{
        other.querySelector("[data-more]")?.remove();
        evidenceControls(otherRefs.slice(offset,offset+20),other);offset+=20;
        if(offset<otherRefs.length){const next=button("More references",add);next.dataset.more="true";other.append(next);}
      };
      other.append(node("p","Open a reference to check passage availability in "+edition.toUpperCase()+". Mention wording here is unverified."));add();mentions.append(other);
    }
    wrap.append(mentions);
    const source=disclosure("Evidence and original forms");
    source.append(node("p",record.reviewMethod==="editorial"?"Project-reviewed identity and passage evidence.":"Partial profile. Two source identities and an explicit personal construction agree at the reviewed locator."),
      node("p","Canonical identity · "+id),node("p","Primary text · BSB · "+catalog.revisions.bsb));
    if(record.bd)source.append(node("p","BibleData record · "+record.bd));
    if(record.step)source.append(node("p","STEP individual · "+record.step));
    if(record.forms.length) source.append(node("p","STEP name forms · "+record.forms.map(x=>x.form+(x.transliteration?" ("+x.transliteration+", BibleData "+x.transliterationLabel+")":"")).join(" · ")));
    if(id==="entity:person:jesus")source.append(node("p","BibleData assigns Jesus labels to YHVH_1. That source convention is retained in the review ledger."));
    wrap.append(source);
    if(!origin.home && origin.bookId && origin.translationId===edition) {
      wrap.append(button("Return to starting passage",()=>{if(current())void ctx.goToRoute(origin,{requireExactTranslation:true,preserveDetailView:"character-profiles",revealReaderOnDrawer:true});}));
    }
  }
  directory();void showContext();
}
