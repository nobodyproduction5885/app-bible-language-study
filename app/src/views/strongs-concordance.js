import { fetchLexiconEntry, fetchVerseBook } from "../data-service.js";
import { bereanForms, dictionaryNeighbors, dictionaryText } from "./word-summary.js";
import { verseLinks, phrases } from "../paired-words.js";
import { closeStudyWorkspace, isMobileStudyWorkspaceOpen } from "../portrait-workspace.js";

const pageSize = 20;
const count = (n, singular, plural=singular+"s") => n.toLocaleString("en-US")+" "+(n===1 ? singular : plural);

function element(tag, css, text) {
  const node = document.createElement(tag);
  if (css) node.className=css;
  if (text!=null) node.textContent=text;
  return node;
}

function action(label, css, onClick) {
  const node=element("button",css,label);
  node.type="button";
  node.addEventListener("click",onClick);
  return node;
}

function script(text, code) {
  const node=element("bdi","",text);
  node.lang=code.startsWith("G") ? "grc" : "he";
  node.dir=node.lang==="grc" ? "ltr" : "rtl";
  return node;
}

function verseExcerpt(data, ch, v, code) {
  const text=data.chapters[ch][v];
  const excerpt=element("p","sc-verse");
  let offset=0;
  for(const [start,end,id] of data.word_links?.[ch]?.[v] || []) {
    if(id!==code) continue;
    excerpt.append(text.slice(offset,start),element("mark","",text.slice(start,end)));
    offset=end;
  }
  excerpt.append(text.slice(offset));
  return excerpt;
}

function section(css, label, open = false) {
  const block = element("details", "sc-section " + css);
  block.open = open;
  block.append(element("summary", "", label));
  return block;
}

function comparisonBlock(source) {
  const block = section("sc-comparison", source.lines.length > 1 ? "Verse comparison" : "In this verse", true);
  for (const line of source.lines) {
    const verse = element("p", "sc-verse");
    verse.dataset.translation = line.tid;
    verse.append(element("strong", "sc-edition", line.tid.toUpperCase()));
    let offset = 0;
    for (const link of line.links) {
      if (!link.css) continue;
      verse.append(line.text.slice(offset, link.start),
        element(link.css === "sc-alternative" ? "span" : "mark", link.css, link.text));
      offset = link.end;
    }
    verse.append(line.text ? line.text.slice(offset) : "No main text for this verse.");
    block.append(verse);
  }
  if (source.explanation) block.append(element("p", "sc-explanation", source.explanation));
  return block;
}

function onExpand(block, render) {
  function toggle() {
    if (!block.open) return;
    block.removeEventListener("toggle", toggle);
    const body = element("div", "sc-section-body", "Loading…");
    block.append(body);
    render(body).catch(() => { body.textContent = "The local study data could not be read."; });
  }
  block.addEventListener("toggle", toggle);
  return block;
}

function grammarBlock(item, source, books) {
  return onExpand(section("sc-grammar", "Grammar and form"), async body => {
    const [n, ch, v] = item.uses[0] || [];
    const book = source ? { id: source.bookId } : books[n - 1];
    const chapter = source?.chapter ?? ch;
    const verse = source?.verse ?? v;
    const ref = source?.ref || (book && book.name + " " + ch + ":" + v);
    const forms = await bereanForms(book?.id, chapter, verse, item.strong_code,
      source?.translationId === "bsb" ? source.index : null);
    const note = source?.translationId === "kjv" ? "KJV tags do not include grammar. " : "";
    if (!forms.length) {
      body.textContent = note + "No BSB form for " + item.strong_code + (ref ? " in " + ref : "") + ".";
      return;
    }
    body.replaceChildren(element("p", "sc-explanation", note + (source ? "BSB · " : "BSB example · ") + ref));
    for (const [, original, roman, parsing, code, , , , language, description] of forms) {
      const line = element("p", "sc-inflection");
      const form = script(original, code);
      if (language === "aramaic") form.lang = "arc";
      line.append(form, "  ", element("i", "", roman));
      body.append(line, element("p", "", description || parsing || "No parsing supplied."));
    }
  });
}

function examplesBlock(item, books, translations) {
  return onExpand(section("sc-translations", "Translation examples"), async body => {
    const examples = await Promise.all(translations.map(async tid => {
      const uses = tid === "kjv" ? item.kjv_uses : item.uses;
      const group = element("div", "sc-samples");
      group.append(element("strong", "sc-edition", tid.toUpperCase()));
      const seen = new Set();
      // Bound the sample so common words don't load an entire Bible.
      const sample = uses.slice(0, 40);
      for (const [n, ch, v] of sample) {
        const book = books[n - 1];
        const data = await fetchVerseBook(tid, book.id);
        for (const text of phrases(verseLinks(data, ch, v, item.strong_code))) {
          const normalized = text.toLowerCase();
          if (seen.has(normalized)) continue;
          seen.add(normalized);
          const line = element("p", "sc-sample");
          line.append(element("span", "", text), element("small", "", book.name + " " + ch + ":" + v));
          group.append(line);
          if (seen.size === 3) return group;
        }
      }
      if (!seen.size) group.append(element("p", "sc-explanation", uses.length
        ? "No linked wording in the sampled verses." : "No uses tagged with this number."));
      return group;
    }));
    body.replaceChildren(...examples, element("p", "sc-explanation",
      "Up to three distinct phrases from the first 40 tagged verses in each translation."));
  });
}

// One modal for a reader session. The last entry, filter, page and scroll position
// stay available from the chapter toolbar after following an occurrence.
export function createConcordance(ctx) {
  const books=ctx.state.manifest.books;
  const dialog=element("dialog","sc-dialog");
  dialog.setAttribute("aria-label","Strong’s dictionary and concordance");
  dialog.addEventListener("keydown",event=>event.stopPropagation());
  const bar=element("header","sc-bar");
  const form=element("form","sc-form");
  const input=element("input","sc-input");
  input.placeholder="G3056 or H430";
  input.setAttribute("aria-label","Strong’s number");
  input.maxLength=12;
  input.autocomplete="off";
  const lookup=element("button","sc-lookup","Look up");
  lookup.type="submit";
  form.append(input,lookup);
  const close=action("Close","sc-close",()=>dialog.close());
  bar.append(element("strong","sc-title","Strong’s"), form,close);
  const notice=element("div","sc-notice");
  notice.setAttribute("role","status");
  const panels=element("div","sc-panels");
  const left=element("section","sc-entry"), right=element("section","sc-usage");
  panels.append(left,right);
  dialog.append(bar,notice,panels);
  document.body.append(dialog);
  const launcher=action("Strong’s","sc-launch",()=>open());
  launcher.setAttribute("aria-haspopup","dialog");
  launcher.title="Open the dictionary and concordance";
  document.querySelector(".chapter-heading-title").append(launcher);

  let entry=null, generation=0, listGeneration=0, lastFocus=null;
  let currentPage=0, filter="", lastScroll=0;
  let selected=ctx.state.translationId || "bsb";
  const comparison=ctx.state.manifest.comparison;
  let activeList=null;
  const history=[];
  let resumeFollowing = false;
  dialog.addEventListener("cancel", () => { resumeFollowing = true; });
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) {
      resumeFollowing = true;
      dialog.close();
    }
  });
  function open(code, source, invoker, usageTranslation) {
    if (!dialog.open) {
      lastFocus=invoker || document.activeElement;
      dialog.showModal();
      if (code) close.focus();
      else if(entry) activeList?.focus({preventScroll:true});
      else input.focus();
    }
    if(code) {
      history.length=0;
      void load(code, source, false, { selected: usageTranslation });
    } else if(!entry) {
      selected=ctx.state.translationId;
      examples();
    }
    else {
      if(activeList) activeList.scrollTop=lastScroll;
      notice.textContent="";
    }
    const cite = left.querySelector(".sc-cite");
    if (cite) cite.disabled = Boolean(document.querySelector(".passage-writeup-form"));
  }
  dialog.addEventListener("close",()=>{
    lastScroll=activeList?.scrollTop||0;
    if(lastFocus?.isConnected) lastFocus.focus({preventScroll:true});
    if (resumeFollowing) ctx.wordStudy.release();
    resumeFollowing = false;
  });
  function examples() {
    left.replaceChildren(element("h2","","Look up a word"),
      element("p","","Choose a linked phrase in the reader or enter a Strong’s number above."));
    right.replaceChildren(element("h3","","Try a word"));
    for (const [id,label] of [["H7462","Shepherd"],["H7225","Beginning"],["G3056","Word"],["G26","Love"]]) {
      right.append(action(id+"  ·  "+label,"sc-example",()=>load(id)));
    }
  }
  form.addEventListener("submit",event=>{
    event.preventDefault();
    const match=/^([gh])\s*0*([1-9]\d{0,3})$/i.exec(input.value.trim());
    if(!match) {
      notice.textContent="Enter H or G followed by a number, such as H430 or G3056.";
      return;
    }
    void load(match[1].toUpperCase()+match[2],null,true);
  });

  async function load(code,source=null,remember=false,restore=null) {
    const request=++generation;
    notice.textContent="Looking up "+code+"…";
    input.value=code;
    const result=await fetchLexiconEntry(code).catch(()=>null);
    if(request!==generation) return;
    if(!result?.uses) {
      notice.textContent="No local dictionary entry found for "+code+". Check the number or the edition files.";
      if(!entry) examples();
      return;
    }
    if(remember && entry && entry.strong_code!==code) {
      history.push({code:entry.strong_code,page:currentPage,filter,scroll:activeList?.scrollTop,source:entrySource,selected});
      if(history.length>30) history.shift();
    }
    selected=restore?.selected || source?.translationId || selected;
    entry=result;
    entrySource=source;
    launcher.textContent="Strong’s · "+code;
    launcher.title="Return to "+code+" and its verses";
    filter=restore?.filter||"";
    currentPage=restore?.page||0;
    notice.textContent="";
    showDefinition(entry,source);
    showUsage(entry,restore?.scroll||0);
    panels.scrollTop=left.scrollTop=0;
  }
  let entrySource=null;
  function showDefinition(item,source) {
    const id=item.strong_code;
    left.replaceChildren();
    if(history.length) {
      left.append(action("‹ Back to "+history.at(-1).code,"sc-back",()=>{
        const last=history.pop();
        void load(last.code,last.source,false,last);
      }));
    }
    const lang=id[0]==="G" ? "Greek" : /Aramaic/i.test(item.derivation) ? "Aramaic" : "Hebrew";
    const title=element("h2","sc-lemma");
    title.append(script(item.original_word,id));
    const head = element("div", "sc-entry-head");
    head.append(element("div", "sc-code", lang + " · " + id));
    if (source?.start != null) {
      const cite = action("Cite in a note", "sc-cite", () => {
        lastFocus = null;
        dialog.close();
        ctx.wordStudy.cite(source, launcher);
      });
      cite.disabled = Boolean(document.querySelector(".passage-writeup-form"));
      head.append(cite);
    }
    left.append(head,title,
      element("div","sc-roman",item.transliteration+(item.pronunciation?"  ·  "+item.pronunciation:"")));
    if (source?.ref) {
      const ctxLine=element("p","sc-context",(source.translationId ? source.translationId.toUpperCase()+" · " : "")+source.ref);
      if(source.word) ctxLine.append("  ·  ",source.word);
      left.append(ctxLine, comparisonBlock(source));
    }
    const related = target => load(target, null, true);
    function linkedText(text, css) {
      const paragraph = element("p", css);
      paragraph.append(dictionaryText(text, id, related));
      return paragraph;
    }
    const origin = section("sc-origin", "Word origin", true);
    const distinct = item.derivation && item.derivation !== item.short_definition;
    origin.append(linkedText(distinct ? item.derivation : "No separate origin is given in this entry.", ""));
    left.append(element("h3", "", "Definition"),
      linkedText(item.short_definition || item.derivation, "sc-definition"),
      origin, grammarBlock(item, source, books), examplesBlock(item, books, comparison || ["bsb"]));
    if(item.kjv) {
      const details=element("details","sc-kjv");
      details.append(element("summary","","KJV renderings"),element("p","",item.kjv));
      left.append(details);
    }
    left.append(dictionaryNeighbors(id, related));
    left.append(element("p","sc-credit",comparison
      ? "James Strong · Open Scriptures, CC BY-SA. Counts follow the tags in each translation. The same wording can have different tags."
      : "James Strong · Open Scriptures, CC BY-SA. Occurrences follow the Berean translation tables."));
  }
  function showUsage(item,restoreScroll) {
    right.replaceChildren();
    const id=item.strong_code;
    const translationId=selected;
    const isKjv=translationId==="kjv";
    const uses=isKjv ? item.kjv_uses : item.uses;
    const total=isKjv ? item.kjv_occurrences : item.occurrences;
    ++listGeneration;
    activeList=null;
    if(comparison) {
      const versions=element("div","sc-versions");
      versions.setAttribute("role","group");
      versions.setAttribute("aria-label","Concordance translation");
      for (const tid of comparison) {
        const version=action(tid.toUpperCase(),"sc-version",()=>{
          if(selected===tid) return;
          selected=tid;
          filter="";
          currentPage=0;
          showUsage(item,0);
          right.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
        });
        version.dataset.translation=tid;
        version.setAttribute("aria-pressed",String(tid===translationId));
        versions.append(version);
      }
      right.append(versions);
    }
    const byBook=new Map();
    for(const [n] of uses) byBook.set(n,(byBook.get(n)||0)+1);
    right.append(element("h3","sc-totals",count(total,"use")+" in "+count(uses.length,"verse")));
    if(!uses.length){
      right.append(element("p","","No occurrences in the "+translationId.toUpperCase()+" are tagged with this number."));
      return;
    }
    const controls=element("div","sc-controls");
    const picker=element("select","sc-book");
    picker.setAttribute("aria-label","Filter occurrences by book");
    picker.add(new Option("All books ("+byBook.size+")",""));
    for(const [n,total] of byBook) picker.add(new Option(books[n-1].name+" ("+total+")",String(n)));
    picker.value=filter;
    const status=element("span","sc-position");
    status.setAttribute("aria-live","polite");
    const earlier=action("‹ Previous","sc-prev",()=>{currentPage--;void page();});
    const later=action("Next ›","sc-next",()=>{currentPage++;void page();});
    const list=element("div","sc-list");
    list.tabIndex=0;
    list.setAttribute("role","region");
    list.setAttribute("aria-label","Matching verses");
    activeList=list;
    controls.append(picker,earlier,later);
    right.append(controls,status,list);
    picker.addEventListener("change",()=>{
      filter=picker.value;
      currentPage=0;
      void page();
    });
    async function page(scroll=0) {
      const request=++listGeneration;
      const filtered=filter ? uses.filter(row=>String(row[0])===filter) : uses;
      const offset=currentPage*pageSize;
      const rows=filtered.slice(offset,offset+pageSize);
      earlier.disabled=currentPage<=0;
      later.disabled=offset+rows.length>=filtered.length;
      status.textContent="Verses "+(offset+1)+"–"+(offset+rows.length)+" of "+filtered.length.toLocaleString("en-US");
      list.replaceChildren(element("p","","Loading verses…"));
      try {
        const cards=await Promise.all(rows.map(async ([n,ch,v,forms])=>{
          const book=books[n-1];
          const data=await fetchVerseBook(translationId,book.id);
          const ref=book.name+" "+ch+":"+v;
          const card=element("article","sc-row");
          const heading=element("div","sc-row-head");
          const jump=action(ref,"sc-reference",async ()=>{
            if(isMobileStudyWorkspaceOpen()) closeStudyWorkspace({restoreFocus:false});
            const primary=ctx.state.compare && ctx.state.companion ? ctx.state.translationId : translationId;
            const ok=await ctx.goToRoute({translationId:primary,bookId:book.id,chapter:String(ch),verse:String(v)},{writeUrl:true});
            if(!ok || !dialog.open || request!==listGeneration) return;
            lastFocus=launcher;
            dialog.close();
            const target=document.querySelector('.verse-row[data-verse="'+v+'"]');
            target?.querySelectorAll('.sc-word[data-translation="'+translationId+'"][data-strong-code="'+id+'"]').forEach(node=>node.classList.add("sc-hit"));
            target?.scrollIntoView({block:"center"});
          });
          jump.title="Read "+ref+" in context";
          heading.append(jump);
          const amount=isKjv ? forms : forms.length;
          if(amount>1) heading.append(element("span","sc-count",count(amount,"use")));
          if (!isKjv) {
            const variants=element("span","sc-forms");
            variants.append(script([...new Set(forms)].join("  ·  "),id));
            heading.append(variants);
          }
          card.append(heading,verseExcerpt(data,ch,v,id));
          return card;
        }));
        if(request!==listGeneration || entry!==item) return;
        list.replaceChildren(...cards);
        list.scrollTop=scroll;
        lastScroll=scroll;
      } catch {
        if(request!==listGeneration || entry!==item)return;
        list.replaceChildren(element("p","","Could not read this page from the local Bible files."),
          action("Try again","",()=>page()));
      }
    }
    void page(restoreScroll);
  }
  return {open};
}
