// Offline integration test with a disposable loopback origin and a fresh Edge profile.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPairedReader } from "../scripts/serve-berean.mjs";

const root = fileURLToPath(new URL("../../Berean/",import.meta.url));
const read = file=>JSON.parse(readFileSync(join(root,"data",file),"utf8"));
const manifest = read("manifest.json");
const {server,url} = await startPairedReader();
const browser = await chromium.launch({channel:"msedge"});
const issues = [];
try {
  const page = await browser.newPage({viewport:{width:1366,height:850},serviceWorkers:"block"});
  page.on("pageerror",e=>issues.push(e.message));
  page.on("response",r=>{if(!r.ok())issues.push(r.status()+" "+r.url())});
  page.on("request",r=>{if(!r.url().startsWith(url+"/") && !r.url().startsWith("data:"))issues.push("Unexpected external request")});
  page.setDefaultTimeout(8000);
  const find = selector=>page.locator(selector);
  const verse = v=>find('.verse-row[data-verse="'+v+'"] .verse-number');
  const cards = v=>find('.interlinear-verse-section[data-verse="'+v+'"] .interlinear-token');
  async function open(book,chapter) {
    await page.goto(url+"/#/read/bsb/"+book.id+"/"+chapter);
    await page.waitForFunction(label=>document.getElementById("chapterTitle")?.textContent===label,book.name+" "+chapter);
  }
  async function inspect(v, tuples) {
    await verse(v).click();
    await cards(v).first().waitFor();
    const actual = await cards(v).evaluateAll(nodes=>nodes.map(node=>[
      node.querySelector(".token-original").textContent,node.dataset.strongCode,node.dataset.language,
    ]));
    assert.deepEqual(actual,tuples.map(t=>[t[1],t[4],t[8]]));
  }
  await page.goto(url,{waitUntil:"networkidle"});
  assert.equal(await find("#bookSelect option").count(),66);
  assert.equal(await find("#chapterTitle").innerText(),"Psalms 23");
  await find("#bookPickerButton").click();
  await find("#bookPickerPanel").getByRole("button",{name:"John",exact:true}).click();
  await find("#chapterPickerPanel").getByRole("button",{name:"3",exact:true}).click();
  await verse(16).waitFor();
  await find("#nextChapter").click();
  await page.waitForFunction(()=>document.querySelector("#chapterTitle").textContent==="John 4");
  await find("#prevChapter").click();
  await page.waitForFunction(()=>document.querySelector("#chapterTitle").textContent==="John 3");
  const all = process.argv.includes("--all-chapters");
  let chapterCount=0, verseCount=0, blanks=0, checkedCards=0;
  for(const book of manifest.books) {
    const data = read("verses/bsb/"+book.id+".json");
    const kjv = read("verses/kjv/"+book.id+".json");
    const table = read("interlinear/books/"+book.id+".json");
    const selected = all ? Object.keys(data.chapters) : [...new Set(["1",String(book.chapters)])];
    for (const ch of selected) {
      await open(book,ch);
      const expected = Object.values(data.chapters[ch]);
      const displayed = await find(".verse-row").evaluateAll(rows=>rows.map(row=>
        row.querySelector(".berean-omission") ? "" : row.querySelector(".verse-line")?.textContent));
      assert.deepEqual(displayed,expected,book.id+" "+ch);
      const parallel=await find(".paired-verse").evaluateAll(rows=>rows.map(row=>[
        row.querySelector('.comparison-body[data-translation="kjv"] .comparison-line')?.textContent,
        row.querySelectorAll('.comparison-body .sc-word').length,
      ]));
      assert.deepEqual(parallel,Object.entries(kjv.chapters[ch]).map(([v,text])=>[text,kjv.word_links[ch][v].length]),"KJV "+book.id+" "+ch);
      blanks += await find(".berean-omission").count();
      chapterCount++; verseCount+=displayed.length;
      if (ch === "1") {
        const words=table.chapters[ch][1];
        await inspect(1,words);
        checkedCards+=words.length;
      }
    }
    if (book.number%10===0) console.log(book.number+" books, "+chapterCount+" chapters rendered.");
  }
  if (all) assert.deepEqual([chapterCount,verseCount,blanks],[1189,31102,16]);
  const book = id=>manifest.books.find(b=>b.id===id);
  await open(book("daniel"),2);
  await inspect(4,read("interlinear/books/daniel.json").chapters[2][4]);
  assert.equal(await find('.interlinear-token[data-language="aramaic"] [lang="arc"]').first().getAttribute("dir"),"rtl");
  for(const [id,ch,v] of [["john",5,4],["nehemiah",7,68]]) {
    await open(book(id),ch);
    assert.equal(await find(".berean-omission").count(),id==="john"?1:0);
    await verse(v).click();
    await find("#detailContent").getByText(/supplies no source words/).waitFor();
  }
  await find("#showSearch").click();
  const input = find('input[name="query"]');
  assert.equal(await find('[name="scope"]').inputValue(),"translation");
  await input.fill("beginning word");
  await input.press("Enter");
  await find(".search-result-top").getByRole("button",{name:"John 1:1",exact:true}).click();
  await page.waitForFunction(()=>document.getElementById("chapterTitle").textContent==="John 1");
  const john=read("interlinear/books/john.json").chapters[1][1];
  async function editWord(){
    await inspect(1,john);
    await cards(1).first().locator(".word-meaning-trigger").click();
    await find(".word-meaning-other").first().click();
    return find(".word-meaning-custom-input").first();
  }
  await (await editWord()).fill("temporary edit");
  await find(".word-meaning-save").first().click();
  await page.reload({waitUntil:"networkidle"});
  assert.equal(await (await editWord()).inputValue(),"temporary edit");
  await page.setViewportSize({width:390,height:844});
  await page.goto(url+"/index.html#/read/bsb/revelation/22",{waitUntil:"networkidle"});
  await inspect(21,read("interlinear/books/revelation.json").chapters[22][21]);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(issues,[]);
  console.log({chapterCount,verseCount,blanks,firstVerseCards:checkedCards,issues});
} finally {
  await browser.close();
  server.close();
}
