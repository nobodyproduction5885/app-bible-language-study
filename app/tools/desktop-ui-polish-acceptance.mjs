import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  activateDesktopElement as activate,
  hoverDesktopElement as hover,
  navigateDesktopReader as route,
} from "./desktop-webdriver-input.mjs";

// All activation still goes through WebDriver. The helper settles actual scroll
// and checks the target's painted center; it never hides an obstructing element.
export async function checkDesktopUiPolish(client, runRoot) {
  try { return await runDesktopUiPolish(client, runRoot); }
  catch (error) {
    // Capture while the failing session is still alive, before the runner closes it.
    // These are isolated fixtures, and the JSON excludes Scripture/user-data text.
    try {
      await writeFile(path.join(runRoot, "ui-polish-failure.json"), JSON.stringify({
        status: "FAIL", message: String(error.message).slice(0, 1200),
        input: error.desktopInput || null,
      }, null, 2) + "\n", { flag: "wx" });
      await client.screenshot(path.join(runRoot, "ui-polish-failure.png"));
    } catch (captureError) {
      console.error("Native failure evidence capture incomplete:", captureError.code || captureError.name);
    }
    throw error;
  }
}

async function runDesktopUiPolish(client, runRoot) {
  const screenshots=[];
  const shot=async name=>{const file=`ui-${name}.png`;await client.screenshot(path.join(runRoot,file));screenshots.push(file);};
  await route(client,"#/read/bsb/psalms/23/1",'.verse-row[data-verse="1"] .fn-marker');
  const mode=()=>client.execute("return document.documentElement.dataset.studyWorkspaceWidth;");
  for(let i=0;i<3 && await mode()!=="compact";i++) await activate(client,"#studyWorkspaceWidthCycle");
  const headers=[];
  for(const [expected,key,next] of [["compact",null,"standard"],["standard","\uE007","expanded"],["expanded"," ","compact"]]) {
    assert.equal(await mode(),expected);
    const geometry=await client.execute(`
      const pane=document.querySelector('.detail-pane');
      const header=document.querySelector('.detail-header');
      const paneRect=pane.getBoundingClientRect();
      const headerRect=header.getBoundingClientRect();
      const nodes=['.detail-header h2','#detailModeStatus','#studyWorkspaceWidthCycle','#detailBack','#detailForward','#clearDetail','#hideStudyWorkspace'].map(s=>document.querySelector(s).getBoundingClientRect());
      const noOverlap=nodes.every((a,i)=>nodes.slice(i+1).every(b=>a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top));
      return {
        width:paneRect.width,
        contentWidth:pane.clientWidth,
        viewport:innerWidth,
        headerHeight:headerRect.height,
        sameRow:Math.max(...nodes.map(r=>r.top))<Math.min(...nodes.map(r=>r.bottom)),
        contained:nodes.every(r=>r.left>=headerRect.left && r.right<=headerRect.right),
        historyInHeader:Boolean(header.querySelector('.detail-header-actions .detail-floating-nav')),
        noOverlap,
      };
    `);
    assert.ok(geometry.width>=320 && geometry.contained,JSON.stringify(geometry));
    assert.ok(geometry.historyInHeader && geometry.noOverlap,JSON.stringify(geometry));
    assert.equal(geometry.sameRow,false,JSON.stringify(geometry));
    assert.ok(geometry.headerHeight<=98,JSON.stringify(geometry));
    headers.push({mode:expected,...geometry}); await shot(`header-${expected}`);
    await activate(client,"#studyWorkspaceWidthCycle",key);
    await client.waitFor("return document.documentElement.dataset.studyWorkspaceWidth===arguments[0];",[next]);
  }
  // Native WebView2 zoom hotkeys are enabled by the existing app configuration.
  const beforeZoom=await client.execute("return {width:innerWidth,dpr:devicePixelRatio};");
  await client.request("POST",`/session/${client.sessionId}/actions`,{actions:[{type:"key",id:"polish-zoom",actions:[{type:"keyDown",value:"\uE009"},{type:"keyDown",value:"+"},{type:"keyUp",value:"+"},{type:"keyUp",value:"\uE009"}]}]});
  const afterZoom=await client.execute("return {width:innerWidth,dpr:devicePixelRatio};");
  const actualZoom=beforeZoom.width!==afterZoom.width || beforeZoom.dpr!==afterZoom.dpr;
  if(actualZoom) {
    assert.ok(await client.execute("return document.documentElement.scrollWidth<=innerWidth+1;"),"Native zoom must not introduce horizontal page overflow");
    await shot("zoom");
    await client.request("POST",`/session/${client.sessionId}/actions`,{actions:[{type:"key",id:"polish-zoom",actions:[{type:"keyDown",value:"\uE009"},{type:"keyDown",value:"0"},{type:"keyUp",value:"0"},{type:"keyUp",value:"\uE009"}]}]});
  }
  await route(client,"#/read/bsb/john/4/18",'.verse-row[data-verse="18"] .strong-token[data-strong-code="G227"]');
  await activate(client,'.verse-row[data-verse="18"] .strong-token[data-strong-code="G227"]');
  const originReady="const links=[...document.querySelectorAll('.word-origin-value .strong-origin-link')]; return document.querySelector('#detailContent .strong-code')?.textContent==='G227' && links.length===2 && links.every(n=>n.dataset.previewReady==='true');";
  await client.waitFor(originReady);
  assert.equal(await client.execute("return document.querySelector('.word-origin-value').querySelectorAll('button').length;"),2);
  assert.equal(await client.execute("return document.querySelector('.word-origin-value').textContent;"),"From alpha (G1) (as a negative particle) and lanthanō (G2990)");
  const originEntry=JSON.parse(await readFile(new URL('../data/lexicon/greek/0000.json',import.meta.url),'utf8')).entries.G227;
  const sourceOrigin=await client.execute(`
    const copy=document.querySelector('.word-origin-value').cloneNode(true);
    for(const button of copy.querySelectorAll('button')) {
      const ref=arguments[0].find(ref=>ref.strong_code===button.dataset.strongCode);
      if(!ref) throw new Error('Unexpected origin destination');
      button.replaceWith(document.createTextNode(ref.label));
    }
    return copy.textContent;
  `,[originEntry.word_origin_refs]);
  assert.equal(sourceOrigin,originEntry.word_origin,"Improved visible origin labels must preserve all source prose and reference positions");
  await shot("g227-prefix");
  await activate(client,'.word-origin-value .strong-inline-link[aria-label="Open Strong\'s alpha, G1"]',"\uE007");
  await client.waitFor("return document.querySelector('#detailContent .strong-code')?.textContent==='G1';");
  assert.equal(await client.execute("return location.hash;"),"#/read/bsb/john/4/18");
  await activate(client,'.verse-row[data-verse="18"] .strong-token[data-strong-code="G227"]');
  await client.waitFor(originReady);
  await activate(client,'.word-origin-value .strong-inline-link[aria-label="Open Strong\'s lanthanō, G2990"]');
  await client.waitFor("return document.querySelector('#detailContent .strong-code')?.textContent==='G2990';");
  assert.equal(await client.execute("return location.hash;"),"#/read/bsb/john/4/18");
  // John 4:24 opens G4151; Compare psuche. is lexicon metadata, not verse text.
  await route(client,"#/read/bsb/john/4/24",'.verse-row[data-verse="24"] .strong-token[data-strong-code="G4151"]');
  await activate(client,'.verse-row[data-verse="24"] .strong-token[data-strong-code="G4151"]');
  await client.waitFor("return Boolean(document.querySelector('#detailContent .concordance-text .strong-inline-link[aria-label$=\"G5590\"]'));");
  await hover(client,'#detailContent .concordance-text .strong-inline-link[aria-label$="G5590"]');
  await client.waitFor("const n=document.querySelector('#detailContent .concordance-text .strong-inline-link[aria-label$=\"G5590\"]'); const t=document.querySelector('.language-tooltip-layer:not([hidden])'); return n?.dataset.previewReady==='true' && t?.textContent===n.dataset.tooltip;");
  await shot("g4151-compare-preview");
  await activate(client,'#detailContent .concordance-text .strong-inline-link[aria-label$="G5590"]');
  await client.waitFor("return document.querySelector('#detailContent .strong-code')?.textContent==='G5590';");
  assert.equal(await client.execute("return location.hash;"),"#/read/bsb/john/4/24");
  await route(client,"#/read/bsb/mark/9/3",'.verse-row[data-verse="3"] .strong-token[data-strong-code="G3021"]');
  const wrapping=await client.execute(`
    const source=document.querySelector('.verse-row[data-verse="3"] .strong-token[data-strong-code="G3021"]');
    const style=getComputedStyle(source), canvas=document.createElement('canvas'), ctx=canvas.getContext('2d'); ctx.font=style.font;
    const text=source.textContent, full=ctx.measureText(text).width, longest=Math.max(...text.split(/\\s+/).map(w=>ctx.measureText(w).width));
    const fixture=document.createElement('div');fixture.id='native-wrap-fixture';fixture.className='verse-body';
    Object.assign(fixture.style,{position:'fixed',top:'180px',left:'30px',width:Math.floor((full+longest)/2)+'px',font:style.font,transitionProperty:'none',zIndex:'100',background:'var(--panel)'});
    const token=source.cloneNode(true);fixture.append(token);document.body.append(fixture);
    const range=document.createRange();range.selectNodeContents(token); const textRects=[...range.getClientRects()];const rects=[...token.getClientRects()];
    return {text,width:fixture.getBoundingClientRect().width,fragments:rects.length,padding:getComputedStyle(token).paddingInline,
      emptyFragments:rects.filter(r=>!textRects.some(t=>Math.min(r.bottom,t.bottom)>Math.max(r.top,t.top) && t.width>0)).length};
  `);
  assert.equal(wrapping.text,"bleach them.");assert.ok(wrapping.fragments>1);assert.equal(wrapping.emptyFragments,0);assert.equal(wrapping.padding,"0px");
  await shot("strong-wrap");await client.execute("document.querySelector('#native-wrap-fixture').remove(); return true;");
  await route(client,"#/read/bsb/psalms/23/1",'.verse-row[data-verse="1"] .fn-marker');
  await activate(client,'.verse-row[data-verse="1"] .fn-marker');
  const stateScript="return {route:location.hash,scroll:scrollY,chapter:document.querySelector('#chapterContent').textContent,mode:document.querySelector('#detailModeStatus').textContent,back:document.querySelector('#detailBack').disabled,forward:document.querySelector('#detailForward').disabled};";
  const opened=await client.execute(stateScript);
  await client.waitFor("return document.querySelector('.footnote-scripture-entry')?.dataset.status==='available';");
  const expected=JSON.parse(await readFile(new URL("../data/verses/bsb/revelation.json",import.meta.url),"utf8"));
  assert.equal(await client.execute("return document.querySelector('.footnote-scripture-passage bdi').textContent;"),expected.chapters[7][17]);
  assert.deepEqual(await client.execute(stateScript),opened);
  await shot("footnote-single");
  await activate(client,".footnote-scripture-refresh"," ");
  await client.waitFor("return document.querySelector('.footnote-scripture-entry')?.dataset.status==='available';");
  assert.deepEqual(await client.execute(stateScript),opened);
  await client.executeAsync(`
    const done=arguments[arguments.length-1];
    Promise.all([import('/src/views/reference-view.js'),import('/src/data-service.js')]).then(async([v,d])=>{
      const ctx={state:{translationId:'bsb',manifest:await d.loadManifest()},goToLocation(){throw Error('Unexpected navigation');}};
      v.createReferenceViews(ctx).showFootnote({marker:'a',text:'See Revelation 7:1–17.'},'Range fixture');done(true);
    }).catch(error=>done({error:error.message}));
  `);
  await client.waitFor("return Boolean(document.querySelector('.footnote-scripture-expanded > summary'));");
  await activate(client,".footnote-scripture-expanded > summary","\uE007");
  await client.waitFor("return document.querySelector('.footnote-scripture-expanded')?.open;");
  assert.equal(await client.execute("return document.querySelectorAll('.footnote-scripture-passage bdi').length;"),17);
  await shot("footnote-expanded");
  await activate(client,"#themeToggle"); await shot("footnote-theme-toggle");
  assert.deepEqual(await client.execute("return window.__desktopE2eErrors || [];"),[]);
  return {headers,wrapping,lexicalReferences:true,footnoteSingleAndExpanded:true,trustedPointerAndKeyboard:true,zoom:{before:beforeZoom,after:afterZoom,actualZoom},screenshots};
}
