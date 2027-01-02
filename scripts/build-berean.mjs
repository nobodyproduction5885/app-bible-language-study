#!/usr/bin/env node
// Convert the pinned Berean Bible text, translation tables and Open Scriptures dictionaries.
// Data and the desktop inventory live outside Git. No third-party runtime dependencies.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, existsSync, realpathSync, renameSync, mkdtempSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, resolve, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { indexTerms } from "../app/tools/generate-search-indexes.mjs";
import { testamentForBook } from "../app/src/reference-context.js";
import { validateDistributionManifest } from "../app/src/physical-pack-contract.js";

const repo = fileURLToPath(new URL("../", import.meta.url));
const sources = {
  "bsb.txt": "2ac3af1de52d4e68261cba91d85c320b7eadc6560e830d99e591767b8ff5ca96",
  "bsb_tables.tsv": "aa2a9a0f004d015738cd1839c7c56c3be2549e0d4f4537090c2017268c223c60",
};
const textId = "berean-standard-2026";
const kjvTranslation = { id:"kjv", name:"King James Version", code:"KJV", language:"English" };
const kjvSource = {
  url:"https://ebible.org/Scriptures/eng-kjv2006_usfx.zip",
  details:"https://ebible.org/details.php?id=eng-kjv2006",
  sha256:"a2080392f1dff253fe156f27fac9b0feea9254ab8e77314d13bb5cd22a8b6b53",
  credit:"King James (Authorized) Version, 1769 text with Strong’s tags. Courtesy of CrossWire Bible Society and eBible.org. See the publisher’s notices, including UK restrictions.",
  treatment:"USFX numbered verse text with whitespace normalized, paragraph symbols and footnotes excluded. Psalm titles precede verse 1. Each KJV link comes from its own w element. The KJV concordance counts these tags and the cards show dictionary forms in English order.",
};

function loadKjv(folder,books,records,dictionary,emit) {
  const archive=join(folder,"eng-kjv2006_usfx.zip");
  ensure(digest(readFileSync(archive))===kjvSource.sha256,"Unexpected KJV source revision");
  const python=process.env.PYTHON || (process.platform==="win32" ? "python.exe":"python3");
  const output=execFileSync(python,["-I","-X","utf8",join(repo,"scripts","read-kjv.py"),archive],
    {windowsHide:true,encoding:"utf8",maxBuffer:32*1024*1024});
  const data=JSON.parse(output);
  const forms=Object.create(null);
  const counts={verses:0,occurrences:0,used:0,psalm_titles:0};
  for(const entry of dictionary.values()) {
    entry.kjv_uses=[];
    entry.kjv_occurrences=0;
  }
  for(const book of books) {
    const item=data[book.number-1];
    item.book=book;
    item.translation=kjvTranslation;
    const bsb=records.get(book.id).chapters;
    ensure(Object.keys(item.chapters).length===book.chapters,"KJV chapter mismatch");
    counts.psalm_titles+=Object.keys(item.titles).length;
    for (const [ch,verses] of Object.entries(item.chapters)) {
      ensure(JSON.stringify(Object.keys(verses))===JSON.stringify(Object.keys(bsb[ch])),"KJV verse mismatch "+book.id+" "+ch);
      for (const [v,text] of Object.entries(verses)) {
        ensure(text.trim(),"Empty KJV verse");
        counts.verses++;
        const seen=new Map();
        let cursor=0;
        for (const [start,end,code] of item.word_links[ch][v]) {
          ensure(cursor<=start && start<end && end<=text.length,"Invalid KJV word");
          cursor=end;
          const entry=dictionary.get(code);
          ensure(entry,"Missing dictionary entry for "+code);
          forms[code] ||= [entry.original_word,entry.transliteration,
            entry.language==="hebrew" && /Aramaic/i.test(entry.derivation) ? "aramaic" : entry.language];
          if(!seen.has(code)) {
            const row=[book.number,Number(ch),Number(v),0];
            seen.set(code,row);
            entry.kjv_uses.push(row);
          }
          seen.get(code)[3]++;
          entry.kjv_occurrences++;
          counts.occurrences++;
        }
      }
    }
  }
  counts.used=Object.keys(forms).length;
  ensure(counts.verses===31102 && counts.occurrences===349308 && counts.used===14057 && counts.psalm_titles===116,"Unexpected KJV coverage");
  emit("kjv/dictionary-forms.json",forms);
  return {data,counts};
}

const translation = { id: "bsb", name: "Berean Standard Bible", code: "BSB", language: "English" };
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const idHash = items => "sha256:" + digest(JSON.stringify(items));
const ensure = (ok, label) => { if (!ok) throw new Error(label); };
const decode = bytes => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const expectedChapters = [50,40,27,36,34,24,21,4,31,24,22,25,29,36,10,13,10,42,150,31,12,8,66,52,5,48,12,14,3,9,1,4,7,3,3,3,2,14,4,28,16,24,21,28,16,16,13,6,6,4,4,5,3,6,4,3,1,13,5,5,3,5,1,1,1,22];
const blankReferences = [
  "Matthew 17:21","Matthew 18:11","Matthew 23:14","Mark 7:16","Mark 9:44","Mark 9:46",
  "Mark 11:26","Mark 15:28","Luke 17:36","Luke 23:17","John 5:4","Acts 8:37","Acts 15:34",
  "Acts 24:7","Acts 28:29","Romans 16:24",
];

const dictionaryRev = "0acd2f251c2d35ff8db2dece4e0593979d3ac223";
const dictionaryLicense = "Strong’s dictionaries by James Strong. JSON © 2009, 2010 Open Scriptures, CC BY-SA. Reorganized by number with a Berean occurrence index. See data/source-manifest.json.";
const dictionaryHashes = {
  hebrew:"5ce6aeed551c709f49bcfa341cadf2f34bc7599b85d9de9e6ac2ecbf60fc3739",
  greek:"7624ee738ae47e80f1a352223e28a26d011c9cd4898822cee52f47a010c04efd",
};

function dictionaries(folder) {
  const entries = new Map(), notices = [];
  for (const [language, sha256] of Object.entries(dictionaryHashes)) {
    const file = "strongs-"+language+"-dictionary.js";
    const url = "https://raw.githubusercontent.com/openscriptures/strongs/"+dictionaryRev+"/"+language+"/"+file;
    const bytes = readFileSync(join(folder,file));
    ensure(digest(bytes) === sha256,"Unexpected edition of "+file);
    // Parse only the literal JSON payload. Never run downloaded code.
    const text = decode(bytes);
    const data = JSON.parse(text.slice(text.indexOf("{"),text.lastIndexOf("}")+1));
    notices.push({url,sha256,language,notice:text.slice(0,text.indexOf("*/")+2)});
    const prefix = language==="hebrew" ? "H":"G";
    ensure(Object.keys(data).length===(prefix==="H"?8674:5523),"Incomplete dictionary");
    for (const [code,d] of Object.entries(data)) {
      const number=Number(code.slice(1));
      const origin = d.derivation?.trim() || "";
      const meaning = d.strongs_def?.trim() || "";
      ensure(code===prefix+number && number>0 && d.lemma && (origin || meaning),"Invalid entry "+code);
      entries.set(code, {
        strong_code:code, language, original_word:d.lemma, transliteration:d.translit||d.xlit||"",
        pronunciation:d.pron||"", derivation:origin, short_definition:meaning||origin,
        kjv:d.kjv_def?.trim()||"", occurrences:0, uses:[],
      });
    }
  }
  return {entries,notices};
}

function outputDictionaries(entries, emit) {
  const chunks = new Map();
  let occurrences=0, active=0;
  for (const entry of entries.values()) {
    const part = Math.floor(Number(entry.strong_code.slice(1))/1000)*1000;
    const path = "lexicon/"+entry.language+"/"+String(part).padStart(4,"0")+".json";
    if (!chunks.has(path)) chunks.set(path,{entries:{}});
    chunks.get(path).entries[entry.strong_code]=entry;
    occurrences+=entry.occurrences;
    if (entry.occurrences) active++;
  }
  ensure(occurrences===437587 && active===13876,"Strong’s coverage changed");
  for (const [path,chunk] of chunks) emit(path,chunk);
  return {hebrew:8674,greek:5523,used:active,occurrences};
}

// Match in the publisher's English order, before the Hebrew/Greek sort.
// Require an exact sequence of word tokens. The only extra phrases in the
// plain text are documented gaps. Keep supplied words in the reader unlinked.
function concordanceLinks(text, rows, ref) {
  const words = [...text.matchAll(/[\p{L}\p{N}]+/gu)];
  const gap = {"Exodus 38:28":"of silver","Judges 16:14":"Then she tightened it"}[ref];
  if (gap) {
    const offset=text.indexOf(gap);
    const first=words.findIndex(w=>w.index===offset);
    ensure(first>=0 && text.lastIndexOf(gap)===offset,"Unexpected extra wording at "+ref);
    words.splice(first,gap.split(" ").length);
  }
  const links=[];
  let i=0;
  for (const row of rows) {
    const {tuple}=row;
    const wording=tuple[6];
    const supplied=[...wording.matchAll(/\[[^\]]*\]/gu)];
    let range;
    for (const piece of wording.matchAll(/[\p{L}\p{N}]+/gu)) {
      const word=words[i++];
      ensure(word && word[0].toLowerCase()===piece[0].toLowerCase(),"BSB order mismatch at "+ref);
      if (!tuple[4] || supplied.some(m=>m.index<=piece.index && piece.index<m.index+m[0].length)) {
        range=null;
        continue;
      }
      const end=word.index+word[0].length;
      if (range) range[1]=end;
      else {
        range=[word.index,end,tuple[4],tuple[0]];
        links.push(range);
      }
    }
  }
  ensure(i===words.length || (!rows.length && ref==="Nehemiah 7:68"),"Unmapped text at "+ref);
  return links;
}

function addVerseStudy(record,chapter,verse,rows,ref,dictionary) {
  const ranges=concordanceLinks(record.chapters[chapter][verse],rows,ref);
  record.word_links ||= {};
  (record.word_links[chapter] ||= {})[verse]=ranges;
  const seen=new Map();
  for (const {tuple} of rows) {
    const code=tuple[4];
    if (!code) continue;
    const entry=dictionary.get(code);
    ensure(entry,"Missing Strong’s entry "+code);
    if (!seen.has(code)) {
      const forms=[];
      seen.set(code,forms);
      entry.uses.push([record.book.number,Number(chapter),Number(verse),forms]);
    }
    entry.occurrences++;
    seen.get(code).push(tuple[1]);
  }
}

export function parseText(source) {
  const lines = source.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  const notices = lines.splice(0,2).map(line => line.trim());
  ensure(lines.shift() === "Verse\tBerean Standard Bible", "Unexpected BSB header");
  const refs = new Map(), records = new Map(), blanks = [];
  for (const line of lines) {
    const [ref, text, extra] = line.split("\t");
    const match = /^(.+) ([1-9]\d*):([1-9]\d*)$/.exec(ref);
    ensure(match && text !== undefined && extra === undefined && !refs.has(ref), "Duplicate or invalid verse record: " + ref);
    const [, label, chapter, verse] = match;
    const id = label === "Psalm" ? "psalms" : label === "Song of Solomon" ? "songs" : label.toLowerCase().replaceAll(" ", "_");
    const testament = testamentForBook(id);
    ensure(testament, "Unknown book: " + label);
    if (!records.has(id)) {
      const book = {id, name: id === "psalms" ? "Psalms" : label, testament, number: records.size+1, chapters: 0};
      records.set(id, {book, translation, chapters:{}});
    }
    const record = records.get(id);
    ensure(record.book.number === records.size, "Non-contiguous book: " + id);
    if (chapter !== String(record.book.chapters)) {
      ensure(Number(chapter) === ++record.book.chapters, "Chapter gap: " + ref);
      record.chapters[chapter] = {};
    }
    const verses = record.chapters[chapter];
    ensure(Number(verse) === Object.keys(verses).length+1, "Verse gap: " + ref);
    if (!text) blanks.push(ref);
    verses[verse] = text;
    refs.set(ref,{id,chapter,verse});
  }
  return {records,refs,blanks,notices};
}

// Keep every source form, including those without a number. A bare English
// expansion or a placeholder row is not evidence of a source-language word.
export function sourceRow(fields) {
  if (!fields[5]) return null;
  const language = fields[4].toLowerCase();
  const greek = language === "greek";
  const sort = fields[greek ? 1 : 0];
  const code = fields[greek ? 11 : 10];
  ensure(["hebrew","aramaic","greek"].includes(language) && /^\d+(\.\d+)?$/.test(sort), "Invalid language or sort key");
  ensure(!fields[greek ? 10 : 11] && (!code || /^[1-9]\d*$/.test(code)), "Invalid Strong’s identifier");
  const wording = fields[18].replace(/<p class=\|(?:indent2|list2)\|>/g, " ").replace(/\s+/g," ").trim();
  ensure(!/[<>]/.test(wording), "Unknown markup in translation table");
  const english = ["-", ". . .", "vvv", "( vvv", "(vvv"].includes(wording) ? "" : wording;
  return {order:Number(sort), tuple:[
    0, fields[5], fields[7], fields[8], code ? (greek ? "G" : "H")+code : "",
    code ? Number(code) : null, english, "", language, fields[9],
  ]};
}

export function buildTerms(chapters) {
  const terms = Object.create(null);
  for (const [ch,verses] of Object.entries(chapters)) {
    for (const [v,text] of Object.entries(verses)) {
      for (const word of indexTerms(text)) (terms[word] ||= []).push([ch,v]);
    }
  }
  return terms;
}

export function readTables(source, refs, onBook, onVerse) {
  const ids = refs.keys();
  const languages = {hebrew:0,aramaic:0,greek:0};
  let current, chapterData = {}, entries = [], number = 0, total = 0, numbered = 0;
  const noTokens = [];
  function finishVerse() {
    if (!current) return;
    const {chapter,verse} = current;
    if (!entries.length) noTokens.push(current.ref);
    const englishOrder = entries.slice();
    entries.sort((a,b) => a.order-b.order);
    const words = entries.map(({tuple,order},i) => {
      ensure(!i || order !== entries[i-1].order, "Duplicate order at " + current.ref);
      tuple[0] = i+1;
      languages[tuple[8]]++;
      if (tuple[4]) numbered++;
      total++;
      return tuple;
    });
    onVerse?.(current,englishOrder);
    (chapterData[chapter] ||= {})[verse] = words;
    entries = [];
  }
  for (const line of source.split(/\r?\n/)) {
    if (!line) continue;
    const f = line.split("\t");
    ensure(f.length === 23, "Invalid field count at table row " + (number+1));
    if (!number++) {
      ensure(f[12] === "VerseId" && f[18].trim() === "BSB version" && f[10] === "Str Heb" && f[11] === "Str Grk", "Unexpected table header");
      continue;
    }
    const ref = f[12].trim();
    if (ref) {
      const point = refs.get(ref);
      ensure(point && ref === ids.next().value, "Table and verse order differ at " + ref);
      finishVerse();
      if (current && current.id !== point.id) {
        onBook(current.id,chapterData);
        chapterData = {};
      }
      current = {...point,ref};
    }
    ensure(current, "Orphan table row");
    const token = sourceRow(f);
    if (token) entries.push(token);
  }
  ensure(current && ids.next().done, "Table missing one or more verses");
  finishVerse();
  onBook(current.id,chapterData);
  return {total, numbered, languages, noTokens, rows:number-1};
}

function loadSource(folder, file) {
  const bytes = readFileSync(join(folder,file));
  ensure(digest(bytes) === sources[file], file + " does not match the reviewed revision. Review the new release before changing the pinned digest.");
  return decode(bytes);
}

export function buildBerean(base, {check=false, destination="Berean"} = {}) {
  const home = realpathSync(base);
  const target = join(home, destination);
  const fromRepo = relative(realpathSync(repo), home);
  ensure(fromRepo === ".." || fromRepo.startsWith(".."+sep), "Use an external edition directory.");
  ensure(/^[a-zA-Z0-9_-]+$/.test(destination), "Choose one directory name.");
  ensure(check || !existsSync(target), "Edition already exists. Use --check or build to a fresh directory with --name.");
  const input = join(home,"sources");
  const {records,refs,blanks,notices} = parseText(loadSource(input,"bsb.txt"));
  const books = [...records.values()].map(record => record.book);
  ensure(books.length === 66 && books.every((b,i) => b.chapters === expectedChapters[i] && b.testament === (i<39 ? "old":"new")), "Unexpected book/chapter inventory");
  ensure(refs.size === 31102 && JSON.stringify(blanks) === JSON.stringify(blankReferences), "Unexpected blank or absent references");
  const tables = loadSource(input,"bsb_tables.tsv");
  const root = check ? target : mkdtempSync(join(home,".berean-build-"));
  const files = [];
  function output(name, bytes) {
    const path = join(root,name);
    if (check) ensure(readFileSync(path).equals(bytes), "Edition differs at " + name);
    else {
      mkdirSync(dirname(path),{recursive:true});
      writeFileSync(path,bytes,{flag:"wx"});
    }
  }
  function emit(path, value) {
    const bytes = Buffer.from(JSON.stringify(value));
    ensure(bytes.length <= 16*1024*1024, "Desktop resource too large: " + path);
    const item = {path:"data/"+path,placement:"resource",bytes:bytes.length,sha256:digest(bytes)};
    output(item.path,bytes);
    files.push(item);
    return item;
  }
  const dictionary=dictionaries(input);
  const stats = readTables(tables,refs,(id,chapters) => {
    for (const [ch,verses] of Object.entries(chapters)) {
      ensure(Object.keys(verses).length === Object.keys(records.get(id).chapters[ch]).length, "Interlinear count mismatch: " + id);
    }
    emit("interlinear/books/"+id+".json",{book:records.get(id).book,format:"berean-v1",chapters});
  }, ({id,chapter,verse,ref},rows)=>addVerseStudy(records.get(id),chapter,verse,rows,ref,dictionary.entries));
  ensure(stats.total === 443625 && stats.numbered === 437587 && JSON.stringify(stats.noTokens) === JSON.stringify(["Nehemiah 7:68",...blanks]), "Unexpected word coverage");
  const kjv=loadKjv(input,books,records,dictionary.entries,emit);
  const lexicon=outputDictionaries(dictionary.entries,emit);
  const search = [];
  const postings={bsb:0,kjv:0};
  for (const book of [...records.values(),...kjv.data]) {
    const id=book.book.id, tid=book.translation.id;
    const inputFile = emit("verses/"+tid+"/"+id+".json", book);
    const terms = buildTerms(book.chapters);
    const path = "search/verses/"+tid+"/"+id+".json";
    const identity = {book_id:id,translation_id:tid};
    const out = emit(path, {...identity,terms});
    const count = Object.values(terms).reduce((n,items) => n+items.length,0);
    postings[tid] += count;
    search.push({...identity,path,sha256:out.sha256,bytes:out.bytes,input_sha256:inputFile.sha256,posting_count:count,term_count:Object.keys(terms).length});
  }
  const counts = {books:books.length,chapters:books.reduce((n,b)=>n+b.chapters,0),verse_slots:refs.size,
    verses_by_translation:{bsb:refs.size-blanks.length,kjv:kjv.counts.verses},kjv:kjv.counts,blank_slots:blanks.length,interlinear_verses:refs.size-stats.noTokens.length,
    source_words:stats.total,with_strongs:stats.numbered,by_language:stats.languages,search_postings:postings.bsb+postings.kjv,postings_by_translation:postings,lexicon};
  const license = "Berean Standard Bible text and translation tables. Public domain. https://berean.bible/terms.htm";
  emit("manifest.json",{edition_id:textId,books,translations:[translation,kjvTranslation],comparison:["bsb","kjv"],original_language_sources:[],counts,
    optional_datasets:{strongs:false,footnotes:false,presentation:false,outlines:false,crossrefs:false,interlinear:true,
      lexicon:true,language_metadata:false,word_map:false,commentaries:false,character_profiles:false,study_sets:false},
    interlinear_format:"berean-v1",dictionary_format:"strongs-berean-v1",blank_references:blanks});
  emit("source-manifest.json",{
    edition_id:textId,publisher:"https://berean.bible/downloads.htm",terms:"https://berean.bible/terms.htm",notices,license_note:license,
    sources:Object.entries(sources).map(([file,sha256])=>({url:"https://bereanbible.com/"+file,sha256})),
    kjv:kjvSource,kjv_concordance:"kjv_uses rows contain book number, chapter, verse and number of KJV tags.",
    dictionaries:dictionary.notices,dictionary_license:dictionaryLicense,
    concordance:"Each uses row contains the 1-based book number, chapter, verse, and every tagged source form there. Word links store half-open UTF-16 offsets, Strong’s code and source token index.",
    counts,table_rows:stats.rows,blank_references:blanks,without_source_tokens:stats.noTokens,
    treatment:"English verse fields are verbatim. Empty fields stay empty. Cards use the base word column and the explicit language in each publisher row, sorted by numeric Hebrew or Greek sort key within VerseId. Each source form is retained even if unnumbered. Translation punctuation placeholders and paragraph tags are removed from card wording only. Brackets follow the table. English links use the complete BSB word sequence in translation order. Bracketed additions, missing or unnumbered forms, placeholders and two plain text insertions are unlinked. A phrase may represent multiple source words.",
    tuple:["token_index","original","transliteration","parsing","strong_code","strong_number","english","gloss","language","parsing_description"],
    original_language_sources:[],
  });
  emit("text-editions.json",{editions:[{...translation,edition_id:textId,license_note:license,coverage:{books:counts.books,chapters:counts.chapters,verses:counts.verses_by_translation.bsb}},
    {...kjvTranslation,edition_id:"eng-kjv2006",license_note:kjvSource.credit,coverage:{books:counts.books,chapters:counts.chapters,verses:counts.verses_by_translation.kjv}}]});
  emit("search/manifest.json",{schema_version:1,contract:"berean-verse-terms-v1",generated:{verses:search},counts:{verses_shards:search.length,verses_records:counts.verses_by_translation.bsb+counts.verses_by_translation.kjv,verses_postings:counts.search_postings}});
  function pack(id, label, paths, credit=license) {
    const items = files.filter(f => paths.some(p=>f.path === p || f.path.startsWith(p+"/")));
    ensure(items.length, "Missing pack " + id);
    return {id,label,paths,files:items.length,sha256:idHash(items),bytes:items.reduce((n,f)=>n+f.bytes,0),dependencies:[],license_note:credit};
  }
  const cardPaths = group => books.filter(b=>b.testament===group).map(b=>"data/interlinear/books/"+b.id+".json");
  const packs = [
    pack("translation-kjv","King James Version",["data/verses/kjv","data/kjv"],kjvSource.credit+" "+dictionaryLicense),
    pack("translation-bsb","Berean Standard Bible",["data/verses/bsb"]),
    pack("hebrew-interlinear","Hebrew and Aramaic word cards",cardPaths("old")),
    pack("greek-interlinear","Greek word cards",cardPaths("new")),
    pack("hebrew-lexicon","Strong’s Hebrew and Aramaic",["data/lexicon/hebrew"],dictionaryLicense),
    pack("greek-lexicon","Strong’s Greek",["data/lexicon/greek"],dictionaryLicense),
    pack("search-verses","Bible verse search",["data/search"],license+" "+kjvSource.credit),
  ];
  const content = idHash(files);
  emit("package-manifest.json",{schema_version:1,packages:[{id:textId,label:"Berean Standard Bible and King James Version",sha256:content,feature_pack_ids:packs.map(p=>p.id)}],feature_packs:packs});
  const dist = {
    kind:"bibleapp:distribution-manifest",schema_version:1,distribution_id:textId,physical_data_mode:"bundled_static_data",
    bundled_package_ids:[textId],immutable_base_feature_pack_ids:packs.map(p=>p.id),managed_optional_pack_ids:[],
    complete_offline:true,bundled_fallback:false,package_manifest:{path:"data/package-manifest.json",schema_version:1,package_id:textId,content_sha256:content}
  };
  validateDistributionManifest(dist);
  emit("distribution-manifest.json",dist);
  const resourceBytes = files.reduce((n,f)=>n+f.bytes,0);
  for (const path of ["LICENSE","NOTICE.md"]) {
    const bytes = readFileSync(join(repo,path));
    files.push({path,placement:"frontend",bytes:bytes.length,sha256:digest(bytes)});
  }
  const inventory = {kind:"bibleapp:desktop-runtime-inventory",schemaVersion:1,fileCount:files.length,resourceBytes,files};
  output("desktop-inventory.json",Buffer.from(JSON.stringify(inventory,null,2)+"\n"));
  const allowed = new Set(files.filter(f=>f.placement==="resource").map(f=>f.path));
  allowed.add("desktop-inventory.json");
  for (const item of readdirSync(root,{recursive:true,withFileTypes:true})) {
    if (item.isDirectory()) continue;
    const path = relative(root,join(item.parentPath,item.name)).split(sep).join("/");
    ensure(item.isFile() && allowed.delete(path), "Unexpected edition member: "+path);
  }
  ensure(!allowed.size, "Missing edition files");
  if (!check) renameSync(root,target);
  return {check,counts,resourceBytes,content};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const check = args[0] === "--check";
  if (check) args.shift();
  ensure(args.length === 0 || (args.length === 2 && args[0] === "--name"), "Usage: node scripts/build-berean.mjs [--check] [--name FOLDER]");
  console.log(JSON.stringify(buildBerean(resolve(repo,".."),{check,destination:args[1]}),null,2));
}
