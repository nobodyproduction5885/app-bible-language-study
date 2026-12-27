import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createPassageWriteup } from "../src/passage-writeups.js";
import { initStores, setTagAssertion } from "../src/stores.js";
import { createVerseTarget } from "../src/semantic-targets.js";
import { createMemoryUserStorageAdapter } from "../src/platform/browser-user-storage.js";
import { storageIdentitiesForProfile } from "../src/platform/storage-identities.js";
import { startStaticAppServer } from "../tools/serve-app.mjs";

const checkout=fileURLToPath(new URL("../../",import.meta.url));
const parent=await realpath(process.env.BIBLE_CHARACTER_EVIDENCE_DIR || tmpdir());
const relative=path.relative(await realpath(checkout),parent);
assert(relative.startsWith(".."+path.sep)||relative===".."||path.isAbsolute(relative),"Use external evidence storage");
const folder=await mkdtemp(path.join(parent,"character-ui-"));
const exe=["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe","C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
const {server,url}=await startStaticAppServer({port:0});
let browser;
const results=[];
const target=createVerseTarget("john:10:23","bsb"), fixtureState={translationId:"bsb"};
await initStores(fixtureState,createMemoryUserStorageAdapter());
setTagAssertion(fixtureState,target,"favorite",true);
const note=createPassageWriteup({id:"writeup:character-regression",title:"Synthetic study note",body:"Keep this fixture.",
  references:[{target}],created_at:"2026-12-01T00:00:00.000Z"});
try {
  browser=await chromium.launch(exe?{executablePath:exe,headless:true}:{headless:true});
  for(const touch of [false,true]) {
    const name=touch?"touch":"desktop",viewport=touch?{width:390,height:844}:{width:1440,height:960};
    const context=await browser.newContext({viewport,hasTouch:touch,isMobile:touch,colorScheme:touch?"dark":"light"});
    const keys=storageIdentitiesForProfile(touch?"lab":"stable").localStorageKeys;
    await context.addInitScript(({keys,tagStore,note,origin})=>{
      if(location.origin!==origin || sessionStorage.getItem("character-fixture-seeded"))return;
      sessionStorage.setItem("character-fixture-seeded","1");
      localStorage.setItem(keys.workspace,JSON.stringify({version:3,passage_writeups:{[note.id]:note}}));
      localStorage.setItem(keys.tags,JSON.stringify(tagStore));
    },{keys,tagStore:fixtureState.tagStore,note,origin:new URL(url).origin});
    const page=await context.newPage(),errors=[],requests=[],remoteAttempts=[];
    page.setDefaultTimeout(10000);
    page.on("pageerror",err=>errors.push(err.message));
    page.on("console",m=>{if(m.type()==="error")errors.push(m.text());});
    await page.route("**/*",async route=>{
      const request=route.request().url();requests.push(request);
      if(new URL(request).origin!==new URL(url).origin) {remoteAttempts.push(new URL(request).hostname);await route.abort();}
      else await route.continue();
    });
    const activate=async el=>{if(touch)await el.tap();else{await el.focus();await el.press("Enter");}};
    const initial="#/read/bsb/john/10/23";
    await page.goto(url+"/?profile="+(touch?"lab":"stable")+initial);
    await page.waitForFunction(()=>document.querySelector("#statusText")?.textContent==="BSB data loaded");
    assert(await page.title());assert.equal(new URL(page.url()).hash,initial);
    const initialProfiles=requests.filter(x=>x.includes("character-profiles")).length;assert.equal(initialProfiles,0);
    const timing=await page.evaluate(()=>performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd);
    const storage=()=>page.evaluate(async () => {
      const database = await new Promise((resolve,reject) => {
        const request=indexedDB.open(document.documentElement.dataset.userStorageDatabase,2);
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
      });
      try {
        const store=database.transaction("user_stores").objectStore("user_stores");
        return await Promise.all(["workspace","tags"].map(key=>new Promise((resolve,reject)=>{
          const request=store.get(key);
          request.onsuccess=()=>resolve(request.result?.value);
          request.onerror=()=>reject(request.error);
        })));
      } finally { database.close(); }
    });
    const beforeStorage=await storage();
    assert.equal(beforeStorage[0]?.passage_writeups?.[note.id]?.title,note.title);
    assert(Object.values(beforeStorage[1]?.tag_assertions||{}).some(row=>row.target_id===target.target_id && row.tag_id==="tag:favorite" && row.active));
    if(!touch) {
      const token=page.locator('.verse-row[data-verse="23"] .strong-token[data-strong-code]').first();
      const code=await token.getAttribute("data-strong-code");await token.click();
      await page.waitForFunction(code=>document.querySelector(".strong-overview")?.textContent.includes(code),code);
      await page.getByRole("button",{name:/^Character Profiles for John 10:23/}).click();
      await page.getByRole("searchbox",{name:"Find a person"}).waitFor();
      await page.locator("#detailBack").click();
      await page.waitForFunction(code=>document.querySelector(".strong-overview")?.textContent.includes(code),code);
      assert.equal(new URL(page.url()).hash,initial);
    }
    if(await page.locator("#openStudyPanel").getAttribute("aria-expanded")!=="true") await activate(page.locator("#openStudyPanel"));
    await activate(page.locator('#studyDestinationButtons [data-study-destination="character-profiles"]'));
    const wrap=page.getByRole("region",{name:"Character Profiles",exact:true});
    const find=wrap.getByRole("searchbox",{name:"Find a person"});
    await find.waitFor();assert.equal(new URL(page.url()).hash,initial);
    await wrap.locator(".profile-context").getByRole("button",{name:"Jesus",exact:true}).waitFor();
    if(!touch)assert(await find.evaluate(el=>document.activeElement===el));
    if(!touch) {
      await activate(wrap.locator("summary").filter({hasText:"Filter profiles"}));
      await wrap.getByLabel("Tribe",{exact:true}).selectOption("Benjamin");
      await wrap.locator('[data-person="entity:person:paul"]').waitFor();
      await wrap.getByLabel("Tribe",{exact:true}).selectOption("");
      await activate(wrap.locator("summary").filter({hasText:"Filter profiles"}));
      await page.screenshot({path:path.join(folder,"desktop-directory.png")});
    }
    const about=wrap.locator("summary").filter({hasText:"About coverage and sources"});
    await activate(about);
    await wrap.getByText(/records have no profile crosswalk.*remain unresolved.*attributed divine-source convention/u).waitFor();
    await activate(about);
    await find.fill("Cassia");
    await wrap.locator('[data-person="entity:person:bd-keziah-1"]').waitFor();
    await find.fill("");
    const searchStart = performance.now();
    await activate(wrap.getByRole("button",{name:"Next profiles",exact:true}));
    assert.equal(await wrap.locator(".profile-results button").count(),24);
    if (!touch) assert(await wrap.locator(".profile-results button").first().evaluate(el=>el===document.activeElement));
    await find.fill("Dorcas");
    const tabitha = wrap.locator('[data-person="entity:person:bd-tabitha-1"]');
    await tabitha.waitFor();
    const directoryInteractionMs = Math.round(performance.now()-searchStart);
    const profileStart = performance.now();
    await activate(tabitha);
    await wrap.getByText(/Widows in Joppa showed Peter/).waitFor();
    const profileLoadMs = Math.round(performance.now()-profileStart);
    const aliases = wrap.locator("details").filter({has:page.locator("summary",{hasText:"Scripture mentions"})}).first();
    await activate(aliases.locator("summary").first());
    for (const word of ["Tabitha","Dorcas"]) {
      await activate(aliases.getByRole("button",{name:"Acts 9:36 · "+word,exact:true}));
      await aliases.locator(".profile-preview mark").getByText(word,{exact:true}).waitFor();
    }
    await aliases.locator(".profile-preview").scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(folder,name+"-tabitha-wording.png")});
    await activate(wrap.getByRole("button",{name:"Directory",exact:true}));
    await find.fill("Cephas");await activate(wrap.locator('[data-person="entity:person:peter"]'));
    await wrap.getByText("Matthew identifies Simon Peter and Andrew as fishermen.").waitFor();
    await activate(wrap.getByRole("button",{name:"Directory",exact:true}));
    await find.fill("Joseph");await activate(wrap.locator('[data-person="entity:person:joseph-mary"]'));
    await wrap.getByText("Family and related people",{exact:true}).waitFor();
    const line=wrap.locator("details").filter({has:page.locator("summary",{hasText:"Explore ancestors"})});
    await activate(line.locator("summary"));
    await line.getByLabel("Account",{exact:true}).selectOption("Luke 3");
    await line.getByRole("button",{name:"Heli",exact:true}).waitFor();
    assert.equal(await line.getByRole("button",{name:"Jacob",exact:true}).count(),0);
    await line.getByLabel("Lineage display").selectOption("diagram");
    await line.locator(".profile-generation").first().waitFor();
    await line.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(folder,name+"-lineage.png")});
    await activate(line.getByRole("button",{name:"Heli",exact:true}));
    await wrap.getByText(/Further biographical details are unknown/).waitFor();
    await activate(wrap.getByRole("button",{name:"Previous person"}));
    await wrap.getByText("Life and character",{exact:true}).waitFor();
    await activate(wrap.locator(".profile-assertion").getByRole("button",{name:"Matthew 1:19"}));
    await wrap.locator(".profile-preview").getByText(/unwilling to disgrace/).waitFor();
    await activate(wrap.getByRole("button",{name:"Open in Reader",exact:true}));
    await page.waitForFunction(()=>location.hash==="#/read/bsb/matthew/1/19" && document.querySelector("#statusText")?.textContent==="BSB data loaded");
    if(touch && await page.locator("#openStudyPanel").getAttribute("aria-expanded")!=="true") await activate(page.locator("#openStudyPanel"));
    await activate(wrap.getByRole("button",{name:"Return to starting passage"}));
    await page.waitForFunction(()=>location.hash==="#/read/bsb/john/10/23");
    if(touch && await page.locator("#openStudyPanel").getAttribute("aria-expanded")!=="true") await activate(page.locator("#openStudyPanel"));
    await activate(wrap.getByRole("button",{name:"Directory",exact:true}));await find.fill("Miriam");
    await activate(wrap.locator('[data-person="entity:person:miriam"]'));await wrap.getByText("Life and character",{exact:true}).waitFor();
    await wrap.locator("h3").scrollIntoViewIfNeeded();
    const bounds=await wrap.evaluate(e=>({visible:e.clientWidth,content:e.scrollWidth}));
    assert(bounds.visible>0 && bounds.content<=bounds.visible+2,JSON.stringify(bounds));
    const badNames=await wrap.locator("button,select,input").evaluateAll(els=>els.filter(e=>!e.textContent.trim()&&!e.getAttribute("aria-label")&&!e.labels?.length).length);
    assert.equal(badNames,0);assert.deepEqual(await storage(),beforeStorage);
    await page.screenshot({path:path.join(folder,name+"-profile.png")});
    if(!touch) {
      await activate(wrap.getByRole("button",{name:"Directory",exact:true}));
      await activate(wrap.locator(".profile-context").getByRole("button",{name:"Jesus",exact:true}));
      const passages=wrap.locator("details").filter({has:page.locator("summary",{hasText:"Scripture mentions"})}).first();
      await activate(passages.locator("summary").first());
      const other=passages.locator("details").filter({has:page.locator("summary",{hasText:"other editions"})});
      await activate(other.locator("summary"));
      await activate(other.getByRole("button",{name:"Acts 8:37",exact:true}));
      await other.getByText("This passage is unavailable in BSB.").waitFor();
      assert.equal(await other.getByRole("button",{name:"Open in Reader"}).count(),0);
      assert.equal(new URL(page.url()).hash,initial);
      await page.goto(url+"/?profile=stable#/read/kjv/acts/8/37");
      await page.waitForFunction(()=>document.querySelector("#statusText")?.textContent==="KJV data loaded");
      if(await page.locator("#openStudyPanel").getAttribute("aria-expanded")!=="true") await activate(page.locator("#openStudyPanel"));
      await activate(page.locator('#studyDestinationButtons [data-study-destination="character-profiles"]'));
      await find.fill("Nymphas");
      await activate(wrap.locator('[data-person="entity:person:bd-nympha-1"]'));
      const spellings=wrap.locator("details").filter({has:page.locator("summary",{hasText:"Scripture mentions"})}).first();
      await activate(spellings.locator("summary").first());
      await activate(spellings.getByRole("button",{name:"Colossians 4:15",exact:true}));
      await spellings.locator("mark").getByText("Nymphas",{exact:true}).waitFor();
      await spellings.locator(".profile-preview").getByText(/his house/u).waitFor();
      await spellings.scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(folder,"desktop-kjv-nymphas.png")});
      await activate(wrap.getByRole("button",{name:"Directory",exact:true}));
      await activate(wrap.locator(".profile-context").getByRole("button",{name:"Jesus",exact:true}));
      const kjv=wrap.locator("details").filter({has:page.locator("summary",{hasText:"Scripture mentions"})}).first();
      await activate(kjv.locator("summary").first());
      await activate(kjv.getByRole("button",{name:"Acts 8:37",exact:true}));
      await kjv.locator("mark").getByText("Jesus Christ",{exact:true}).waitFor();
      assert.equal(new URL(page.url()).hash,"#/read/kjv/acts/8/37");
      let staleCatalogLoads=0;
      await page.route(/\/character-profiles\/catalog\.json(?:\?.*)?$/u,async route=>{
        staleCatalogLoads++;
        const response=await route.fetch(), catalog=await response.json();
        catalog.revisions.bsb="sha256:"+"0".repeat(64);
        await route.fulfill({response,json:catalog});
      });
      await page.goto(url+"/?profile=stable&review-source=stale"+initial);
      await page.waitForFunction(()=>document.querySelector("#statusText")?.textContent==="BSB data loaded");
      if(await page.locator("#openStudyPanel").getAttribute("aria-expanded")!=="true") await activate(page.locator("#openStudyPanel"));
      await activate(page.locator('#studyDestinationButtons [data-study-destination="character-profiles"]'));
      await find.fill("Miriam");await activate(wrap.locator('[data-person="entity:person:miriam"]'));
      const item=wrap.locator(".profile-assertion").filter({hasText:"Exodus calls Miriam"});
      await activate(item.getByRole("button",{name:"Exodus 15:20"}));
      assert(staleCatalogLoads>0,"The isolated page must load the injected stale catalog");
      await item.getByText("The reviewed edition source could not be verified.").waitFor();
      assert.equal(await item.getByRole("button",{name:"Open in Reader"}).count(),0);
      assert.equal(new URL(page.url()).hash,initial);
    }
    assert.deepEqual(errors,[]);assert.deepEqual(remoteAttempts,[]);
    results.push({name,viewport,initialProfileRequests:initialProfiles,directoryInteractionMs,profileLoadMs,domContentLoadedMs:Math.round(timing),browserErrors:errors,
      nonLocalRequests:remoteAttempts,width:bounds,checks:[...(touch?[]:["pointer Strong’s to People and back","tribe filter","KJV Nymphas wording and preview","BSB missing and KJV present at Acts 8:37","stale source rejects evidence navigation"]),"contextual discovery","edition spelling search and source counts","paged results and focus","both exact alias previews","alias search","competing genealogies and diagram","related person",
        "strict BSB preview","Reader navigation and return","personal storage preservation","focus and accessible controls","bounded layout"]});
    await context.close();
  }
  console.log(JSON.stringify({status:"PASS",browser:browser.version(),results,evidence:folder}));
} finally {await writeFile(path.join(folder,"browser.json"),JSON.stringify({results},null,2));await browser?.close();await new Promise(done=>server.close(done));}
