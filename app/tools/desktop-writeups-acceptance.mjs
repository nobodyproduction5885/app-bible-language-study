import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { formatPassageWriteup } from "../src/passage-writeups.js";
import { createVerseTarget, createVerseRangeTarget } from "../src/semantic-targets.js";
import { activateDesktopElement, prepareDesktopPointerTarget, navigateDesktopReader } from "./desktop-webdriver-input.mjs";
const exec = promisify(execFile);
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const bodySelector = '.passage-writeup-form textarea[name="body"]';
const saveSelector = '.passage-writeup-form button[type="submit"]';

async function enter(client, selector, text) {
  const element = await client.request("POST", "/session/" + client.sessionId + "/element", { using: "css selector", value: selector });
  const route = "/session/" + client.sessionId + "/element/" + element[ELEMENT];
  // WebDriver clear() does not dispatch input when the replacement is empty.
  // Use real editing keys so the saved-list input handler observes the change.
  const erase = "\uE009a\uE000\uE003";
  await client.request("POST", route + "/value", { text: erase, value: [...erase] });
  await client.request("POST", route + "/value", { text, value: [...text] });
  assert.equal(await client.execute("return document.querySelector(arguments[0]).value;", [selector]), text);
}
async function openDisclosure(client, selector) {
  if (!(await client.execute("return Boolean(document.querySelector(arguments[0])?.open);", [selector]))) {
    await activateDesktopElement(client, selector + " > summary");
  }
}
async function chooseOption(client, selector, value) {
  assert.match(value, /^[a-z0-9_:-]*$/, "The selected fixture identity must be safe in a CSS attribute");
  const available = await client.execute("const select = document.querySelector(arguments[0]); return Boolean(select && !select.disabled && [...select.options].some(option => !option.disabled && option.value === arguments[1]));", [selector, value]);
  assert(available, "Available clickable option required: " + selector + " / " + value);
  await prepareDesktopPointerTarget(client, selector);
  // WebDriver's option click selects an existing option without typed numbers,
  // injected values or loading each intermediate book in a keyboard sequence.
  const option = await client.request("POST", "/session/" + client.sessionId + "/element", {
    using: "css selector", value: selector + ' option[value="' + value + '"]',
  });
  assert(option[ELEMENT], "The requested native select option must exist");
  await client.request("POST", "/session/" + client.sessionId + "/element/" + option[ELEMENT] + "/click", {});
  assert.equal(await client.execute("return document.querySelector(arguments[0]).value;", [selector]), value);
}

async function button(client, text) {
  const selector = await client.execute(`
    const matches=[...document.querySelectorAll('.passage-writeups-view button')].filter(n=>n.textContent===arguments[0]);
    if(matches.length!==1) return null;
    matches[0].setAttribute('data-native-writeup-control','current');
    return '[data-native-writeup-control="current"]';
  `, [text]);
  assert(selector, "Expected one Write-ups button: " + text);
  try { await activateDesktopElement(client, selector); }
  finally { await client.execute("document.querySelector(arguments[0])?.removeAttribute('data-native-writeup-control'); return true;", [selector]); }
}
async function nativeWorkspace(client) {
  const result = await client.executeAsync(`
    const done=arguments[arguments.length-1];
    window['__TA'+'URI__'].core.invoke('read_user_store',{storeId:'workspace'})
      .then(value=>done({ok:true,value}),error=>done({ok:false,code:error?.code}));
  `);
  assert.equal(result.ok, true);
  assert.equal(result.value.status, "ok");
  return result.value.value;
}
export async function nativeWriteupsAcceptance(client, { root, binaries }) {
  const checks = [], profiles = {};
  const verify = (condition, label) => { assert(condition, label); checks.push(label); };
  const storePath = profile => path.join(root, "user-data", profile, "workspace.json");
  async function disk(profile) { return JSON.parse(await fs.readFile(storePath(profile), "utf8")).value; }
  async function persisted(profile, predicate) {
    for (let i=0;i<100;i++) {
      const value=await disk(profile).catch(()=>null);
      if(value && predicate(value)) {
        assert.deepEqual(await nativeWorkspace(client), value, "Native command and independent disk read disagree");
        return value;
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.fail("Expected native write-up persistence did not settle");
  }
  async function open(profile) {
    await client.createSession(binaries[profile]);
    await client.waitFor("return document.readyState==='complete' && Boolean(document.querySelector('#showWriteups')) && document.querySelector('#statusText')?.textContent.includes('data loaded');", [], 45000);
    verify(await client.execute("return document.documentElement.dataset.userStorageDatabase;") === "native-json:" + profile,
      profile + ": native storage identity is latched by the build");
    const verseControl = '.verse-row[data-ref-key="john:1:1"] .verse-number';
    await navigateDesktopReader(client, "#/read/bsb/john/1/1", verseControl);
    // Route loading does not promise a painted selection. Commit the exact
    // rendered verse through its real control before measuring that state.
    await activateDesktopElement(client, verseControl);
    assert.equal(await client.execute("return document.querySelector(arguments[0])?.closest('.verse-row')?.classList.contains('reader-context-verse');", [verseControl]), true,
      profile + ": native verse activation commits the exact rendered selection");
    await client.waitFor("return document.querySelector('.parallel-panel > h3')?.textContent==='John 1:1' && Boolean(document.querySelector('.parallel-panel .parallel-verse.active .parallel-verse-text')?.textContent);");
    await activateDesktopElement(client, "#showWriteups");
    await client.waitFor("return Boolean(document.querySelector('.passage-writeups-view[data-writeup-mode=\"list\"]'));");
  }
  async function choicesReady() {
    await client.waitFor("return document.querySelector('.passage-writeup-chooser')?.dataset.loadState==='ready';");
  }
  async function addPassage(book, chapter, first, last = "") {
    const count=await client.execute("return document.querySelectorAll('.passage-writeup-supporting-reference, .passage-writeup-scripture').length;");
    await openDisclosure(client, ".passage-writeup-chooser");
    await choicesReady();
    await chooseOption(client,'select[aria-label="Passage book"]',book);
    await choicesReady();
    await chooseOption(client,'select[aria-label="Passage chapter"]',String(chapter));
    await chooseOption(client,'select[aria-label="First verse"]',String(first));
    await chooseOption(client,'select[aria-label="Last verse (optional)"]',String(last));
    await button(client,"Add passage");
    await client.waitFor("return document.querySelectorAll('.passage-writeup-supporting-reference, .passage-writeup-scripture').length===arguments[0];",[count+1]);
  }
  async function create(profile, title, body, disjoint = false, tags = ["tag:favorite", "tag:inquiry"], restartDraft = false) {
    await button(client,"New write-up");
    verify(await client.execute("return document.activeElement===document.querySelector(arguments[0]);",[bodySelector]),
      profile+": new editor focuses the personal body");
    await openDisclosure(client, ".passage-writeup-options");
    await enter(client,'.passage-writeup-form input[name="title"]',title);
    await enter(client,bodySelector,body);
    for (const id of tags) {
      const selector = '.passage-writeup-tag[data-tag-id="' + id + '"]';
      await activateDesktopElement(client,selector);
      verify(await client.execute("return document.querySelector(arguments[0]).getAttribute('aria-pressed');",[selector]) === "true",
        profile+": catalog tag selected without typing an ID");
    }
    // UI-18 auto-attaches only the explicitly committed and verified verse.
    // Its retired duplicate action must remain absent.
    await client.waitFor("return document.querySelectorAll('.passage-writeup-supporting-reference, .passage-writeup-scripture').length===1 && !document.querySelector('.passage-writeup-current');");
    verify(await client.execute("return document.querySelector('.passage-writeup-queue-label')?.textContent;") === "John 1:1 [BSB]",
      profile + ": exact committed verse is attached once without manual duplication");
    if (restartDraft) {
      // Use editing keys to move the caret, then wait for confirmed persistence.
      await activateDesktopElement(client, bodySelector, "\uE012");
      await activateDesktopElement(client, bodySelector, "\uE012");
      const caret = await client.execute("const body=document.querySelector(arguments[0]); return [body.selectionStart,body.selectionEnd,body.selectionDirection];", [bodySelector]);
      await client.waitFor("return document.querySelector('.passage-writeups-view')?.dataset.draftStatus==='persisted';");
      const beforeRestart = await persisted(profile, value =>
        Object.values(value.passage_writeup_drafts || {}).some(draft => draft.title === title && draft.body === body));
      const draft = Object.values(beforeRestart.passage_writeup_drafts).find(row => row.title === title && row.body === body);
      verify(!Object.values(beforeRestart.passage_writeups || {}).some(row => row.body),
        profile + ": confirmed draft has no implicitly Saved note");
      await client.screenshot(path.join(root, "writeups-" + profile + "-draft-before-restart.png"));
      await client.closeSession();
      await open(profile);
      verify(await client.execute("return document.querySelectorAll('.passage-writeup-results .passage-writeup-card').length;") === 0,
        profile + ": restarting with a draft leaves Saved notes empty");
      await activateDesktopElement(client, '.passage-writeup-draft-open[data-writeup-id="' + draft.id + '"]');
      await client.waitFor("return document.querySelector('.passage-writeups-view')?.dataset.writeupState==='draft';");
      verify(await client.execute("return document.querySelector(arguments[0]).value;", [bodySelector]) === body,
        profile + ": unfinished body survives source-built application process restart");
      assert.deepEqual(await client.execute("const body=document.querySelector(arguments[0]); return [body.selectionStart,body.selectionEnd,body.selectionDirection];", [bodySelector]), caret,
        profile + ": resumed native draft retains the writer's caret");
      verify(!(await nativeWorkspace(client)).passage_writeups?.[draft.id],
        profile + ": Resume draft never silently creates a Saved note");
      await client.screenshot(path.join(root, "writeups-" + profile + "-draft-resumed.png"));
    }
    if(disjoint) {
      await addPassage("romans",8,28,30);
      await activateDesktopElement(client, 'button[aria-label="Quote John 1:1 [BSB] above writing"]');
      await activateDesktopElement(client, 'button[aria-label="Quote Romans 8:28–30 [BSB] below writing"]');
      await client.waitFor("return document.querySelectorAll('.passage-writeup-scripture[data-scripture-status=available]').length===2;");
      verify(await client.execute("return document.querySelector('.passage-writeups-view')?.dataset.writeupState;") === "draft",
        profile + ": Scripture placement edits remain Draft until explicit Save");
    }
    await activateDesktopElement(client,saveSelector);
    await client.waitFor("return document.querySelector('.passage-writeup-form button[type=\"submit\"]')?.textContent==='Save changes';");
    const workspace=await persisted(profile,value=>Object.values(value.passage_writeups || {}).some(note=>note.title===title && note.body===body && note.revision===1));
    return Object.values(workspace.passage_writeups).find(note=>note.title===title);
  }
  async function copy(profile, note, format) {
    await button(client,format === "plain" ? "Copy plain text" : "Copy Markdown");
    const status=await client.waitFor(`
      const text=document.querySelector('.passage-writeup-copy [role="status"]')?.textContent;
      return ['Saved write-up copied.','Copy the highlighted saved write-up manually.'].includes(text) ? text : false;
    `);
    const inline = note.schema === "bibleapp:passage-writeup:v2";
    const expected = inline ? null : formatPassageWriteup(note, { format });
    let mode, copiedText;
    if(status==="Saved write-up copied.") {
      // Read only after this synthetic note was copied. Never retain unexpected contents.
      const actual=(await exec("pwsh.exe",["-NoProfile","-NonInteractive","-Command",
        "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); [Console]::Write((Get-Clipboard -Raw))"],{windowsHide:true,encoding:"utf8"})).stdout;
      copiedText = actual.replace(/\r\n/g,"\n");
      if (!inline) verify(copiedText===expected,profile+": exact legacy synthetic "+format+" clipboard readback with Windows newline normalization (unexpected contents withheld)");
      mode="system-clipboard";
    } else {
      const actual=await client.execute("return document.querySelector('.passage-writeup-copy textarea').value;");
      copiedText = actual;
      if (!inline) verify(copiedText===expected,profile+": exact selected legacy "+format+" manual-copy fallback");
      mode="manual-fallback";
    }
    if (inline) {
      // Independent packaged JSON is quotation authority, not the formatter or
      // previously rendered DOM. This fixture chose first above, second below.
      const passages = [];
      for (const row of note.references) {
        const ref = row.target.reference;
        const source = JSON.parse(await fs.readFile(new URL("../data/verses/" + row.target.translation_id + "/" + ref.book_id + ".json", import.meta.url), "utf8"));
        const words = [];
        for (let verse = ref.verse_start; verse <= ref.verse_end; verse++) {
          const text = source.chapters[String(ref.chapter)][String(verse)];
          assert.equal(typeof text, "string", "The test fixture must resolve exact packaged text");
          verify(copiedText.includes(text), profile + ": " + format + " copy retains exact packaged verse " + ref.book_id + ":" + ref.chapter + ":" + verse);
          words.push(text);
        }
        passages.push(words);
      }
      const proseAt = copiedText.indexOf(note.body);
      verify(proseAt >= 0 && copiedText.indexOf(passages[0][0]) < proseAt &&
        copiedText.indexOf(passages[1][0]) > proseAt,
        profile + ": " + format + " copy preserves Scripture above/prose/Scripture below ordering");
      verify(copiedText.includes("BSB") && copiedText.includes("Personal interpretation") &&
        copiedText.includes("Scripture") && !copiedText.includes("only sentinel"),
        profile + ": copied Scripture is edition-labeled and distinct from selected authored prose");
    } else {
      verify(!copiedText.includes("In the beginning was the Word"),
        profile + ": legacy reference-only copy does not invent a Scripture block");
    }
    return mode;
  }
  for(const profile of ["stable","lab"]) {
    await open(profile);
    verify(await client.execute("return document.querySelector('.passage-writeup-count').textContent;")==="0 matching write-ups.",
      profile+": empty write-up collection before this profile's fixture");
    const sentinel=await create(profile,profile+" only sentinel","Synthetic retained "+profile+" data.",false,[],true);
    verify(sentinel.schema === "bibleapp:passage-writeup:v1",
      profile + ": explicit save without quote blocks preserves saved v1 compatibility");
    await copy(profile, sentinel, "plain");
    await copy(profile, sentinel, "markdown");
    await button(client,"Back to saved write-ups");
    const title="Synthetic native "+profile;
    const body="Synthetic private interpretation "+profile+" with λόγος and שלום.";
    const original=await create(profile,title,body,true);
    verify(original.schema === "bibleapp:passage-writeup:v2",
      profile + ": explicit inline placement saves the versioned presentation contract");
    assert.deepEqual(original.references.map(reference => reference.target), [
      createVerseTarget({ translation_id: "bsb", book_id: "john", chapter: 1, verse_start: 1 }),
      createVerseRangeTarget({ translation_id: "bsb", book_id: "romans", chapter: 8, verse_start: 28 }, 30),
    ], profile + ": exact current verse and alternate range persist without substitution");
    verify(original.references.length===2 && original.references[0].target.translation_id==="bsb" &&
      original.references[1].target.reference.book_id==="romans" && original.references[1].target.reference.verse_start===28,
      profile+": exact disjoint packaged references persisted on one note");
    verify(await client.execute("return location.hash;")==="#/read/bsb/john/1/1",profile+": Reader location preserved");
    await client.execute("document.querySelector('.passage-writeups-view').scrollIntoView({block:'start'}); return true;");
    await client.screenshot(path.join(root,"writeups-"+profile+"-saved.png"));
    const originalWorkspace=await nativeWorkspace(client);
    await client.closeSession();
    await open(profile);
    await openDisclosure(client, ".passage-writeup-filters");
    await chooseOption(client,'select[aria-label="Filter write-ups by tag"]',"tag:favorite");
    verify(await client.execute("return document.querySelectorAll('.passage-writeup-results .passage-writeup-card').length;")===1,profile+": tag search survives process restart");
    await enter(client,'input[aria-label="Search saved write-ups"]',"λόγος");
    await button(client,title);
    verify(await client.execute("return document.querySelector(arguments[0]).value;",[bodySelector])===body,profile+": exact body restored after process restart");
    await enter(client,bodySelector,"Synthetic edited native "+profile+".");
    await activateDesktopElement(client,saveSelector);
    let workspace=await persisted(profile,value=>value.passage_writeups?.[original.id]?.revision===2);
    const edited=workspace.passage_writeups[original.id];
    verify(edited.id===original.id && edited.created_at===original.created_at,profile+": edit preserves identity and creation time");
    assert.deepEqual(edited.references,original.references);
    // A second native writer commits revision 3 behind the revision-2 editor.
    // The actual UI must refuse its stale save and preserve the winning bytes.
    await enter(client,bodySelector,"Synthetic refused stale editor draft.");
    await client.waitFor("return document.querySelector('.passage-writeups-view')?.dataset.draftStatus==='persisted';");
    workspace = await persisted(profile, value => value.passage_writeup_drafts?.[original.id]?.body === "Synthetic refused stale editor draft.");
    verify(workspace.passage_writeups[original.id].body === edited.body && workspace.passage_writeups[original.id].revision === 2,
      profile + ": editing a saved note persists only its draft, leaving Saved revision unchanged");
    const race=await client.executeAsync(`
      const before=arguments[0], id=arguments[1], profile=arguments[2], done=arguments[arguments.length-1];
      (async()=>{
        const {revisePassageWriteup}=await import(new URL('src/passage-writeups.js',document.baseURI).href);
        const value=structuredClone(before), previous=value.passage_writeups[id];
        value.passage_writeups[id]=revisePassageWriteup(previous,{body:'Synthetic concurrent winner '+profile+'.'},
          {expected_revision:previous.revision,updated_at:new Date(Math.max(Date.now(),Date.parse(previous.updated_at)+1)).toISOString()});
        await window['__TA'+'URI__'].core.invoke('write_user_store',{storeId:'workspace',value,expected:{status:'ok',value:before},recoverCorrupt:false});
        return value;
      })().then(value=>done({ok:true,value}),error=>done({ok:false,code:error?.code,message:String(error?.message||error)}));
    `,[workspace,original.id,profile]);
    assert.equal(race.ok,true,race.message);
    const winningBytes=await fs.readFile(storePath(profile));
    await activateDesktopElement(client,saveSelector);
    await client.waitFor("return document.querySelector('.passage-writeups-view')?.textContent.includes('Save not confirmed');");
    verify((await fs.readFile(storePath(profile))).equals(winningBytes),profile+": stale UI revision cannot change native winner bytes");
    verify(await client.execute("return document.querySelector(arguments[0]).value;",[bodySelector])==="Synthetic refused stale editor draft.",
      profile+": refused editor retains its unsaved text");
    const refused=await client.executeAsync(`
      const old=arguments[0], done=arguments[arguments.length-1];
      window['__TA'+'URI__'].core.invoke('write_user_store',{storeId:'workspace',value:old,expected:{status:'ok',value:old},recoverCorrupt:false})
        .then(()=>done({accepted:true}),error=>done({accepted:false,code:error?.code}));
    `,[originalWorkspace]);
    verify(refused.accepted===false && refused.code==="store_conflict",profile+": native compare/write rejects stale authority");
    verify((await fs.readFile(storePath(profile))).equals(winningBytes),profile+": native refusal preserves exact file bytes");
    await client.execute("document.querySelector('.passage-writeups-view').scrollIntoView({block:'start'}); return true;");
    await client.screenshot(path.join(root,"writeups-"+profile+"-revision-refused.png"));
    await client.closeSession();
    await open(profile);
    await button(client,title);
    workspace=await nativeWorkspace(client);
    const winner=workspace.passage_writeups[original.id];
    verify(winner.revision===3 && winner.body==="Synthetic concurrent winner "+profile+".",profile+": winning revision survives restart");
    verify(workspace.passage_writeup_drafts?.[original.id]?.body === "Synthetic refused stale editor draft.",
      profile + ": refused edit remains a distinct durable draft after restart");
    verify(await client.execute("return document.querySelector(arguments[0]).value;", [bodySelector]) === "Synthetic refused stale editor draft.",
      profile + ": same-ID Saved open resumes its retained draft without replacing the winner");
    const discard = await client.execute(`
      const matches=[...document.querySelectorAll('.passage-writeups-view button')].filter(node=>node.textContent==='Discard draft');
      if(matches.length!==1) return null;
      matches[0].setAttribute('data-native-discard-draft','true');
      return '[data-native-discard-draft="true"]';
    `);
    assert(discard, "Conflict recovery must expose deliberate Discard draft");
    await activateDesktopElement(client, discard);
    assert.equal(await client.request("GET", "/session/" + client.sessionId + "/alert/text"),
      "Discard this draft? Your Saved note will not change.");
    await client.request("POST", "/session/" + client.sessionId + "/alert/accept", {});
    await client.waitFor("return document.querySelector('.passage-writeups-view')?.dataset.writeupState==='saved' || document.querySelector('.passage-writeups-view')?.dataset.writeupMode==='list';");
    if (await client.execute("return document.querySelector('.passage-writeups-view')?.dataset.writeupMode==='list';")) await button(client, title);
    assert.deepEqual((await nativeWorkspace(client)).passage_writeups[original.id], winner,
      profile + ": explicit draft discard preserves the complete concurrent Saved winner");
    const copyModes={plain:await copy(profile,winner,"plain"),markdown:await copy(profile,winner,"markdown")};
    await client.screenshot(path.join(root,"writeups-"+profile+"-copy.png"));
    await activateDesktopElement(client,".passage-writeup-delete summary");
    verify(await client.execute("return document.querySelector('.passage-writeup-delete-confirm').disabled;"),profile+": deletion requires explicit consent");
    await activateDesktopElement(client,'.passage-writeup-delete input[type="checkbox"]');
    await activateDesktopElement(client,".passage-writeup-delete-confirm");
    workspace=await persisted(profile,value=>value.passage_writeups?.[original.id]?.schema==="bibleapp:passage-writeup-tombstone:v1");
    const tombstone=workspace.passage_writeups[original.id];
    verify(tombstone.revision===4 && !Object.hasOwn(tombstone,"body"),profile+": deliberate deletion retains a body-free revision-4 tombstone");
    await client.closeSession();
    await open(profile);
    await openDisclosure(client, ".passage-writeup-filters");
    await enter(client,'input[aria-label="Search saved write-ups"]',title);
    verify(await client.execute("return document.querySelectorAll('.passage-writeup-results .passage-writeup-card').length;")===0,profile+": deleted body stays absent after restart");
    await enter(client,'input[aria-label="Search saved write-ups"]',"");
    verify(await client.execute("return document.querySelectorAll('.passage-writeup-results .passage-writeup-card').length;")===1,
      profile+": clearing native text search restores the retained note");
    await button(client,profile+" only sentinel");
    assert.deepEqual((await nativeWorkspace(client)).passage_writeups[sentinel.id],sentinel);
    profiles[profile]={note_id:original.id,tombstone,sentinel,copy:copyModes};
    await client.screenshot(path.join(root,"writeups-"+profile+"-retained.png"));
    await client.closeSession();
  }
  for(const profile of ["stable","lab"]) {
    await open(profile);
    await button(client,profile+" only sentinel");
    const workspace=await nativeWorkspace(client);
    assert.deepEqual(workspace.passage_writeups[profiles[profile].sentinel.id],profiles[profile].sentinel);
    const opposite=profile==="stable"?"lab":"stable";
    verify(!workspace.passage_writeups[profiles[opposite].sentinel.id],profile+": other profile sentinel is absent in shared native data root");
    verify(!workspace.passage_writeups[profiles[opposite].note_id],profile+": other profile history/tombstone is absent");
    await client.screenshot(path.join(root,"writeups-"+profile+"-separation.png"));
    await client.closeSession();
  }
  const result={status:"PASS",checks,profiles,scope:"source-built debug native WebDriver; synthetic stores in one shared E2E root"};
  await fs.writeFile(path.join(root,"writeups-result.json"),JSON.stringify(result,null,2));
  return result;
}
