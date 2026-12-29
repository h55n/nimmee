import assert from "node:assert/strict";
import test from "node:test";
import {loadIndexedCatalog,parseIndexedCatalog} from "../index.ts";
import {collectIndexedRows,renderPublicCatalogPage} from "../../../../apps/web/catalog-page.mjs";

test("public page contains every actual indexed row in readable stable linked order",()=>{
  const catalog=loadIndexedCatalog(),expected=[];let after;
  for(let page=0;page<10;page++){
    const result=catalog.search("",100,after);expected.push(...result.matches);
    if(result.nextCursor===null)break;after=result.nextCursor;
  }
  assert.ok(expected.length>=269&&expected.length<=999);
  assert.deepEqual(collectIndexedRows(catalog),expected);
  const html=renderPublicCatalogPage(catalog);
  assert.equal((html.match(/class="catalog-row"/gu)??[]).length,expected.length);
  assert.equal((html.match(/<li hidden>/gu)??[]).length,0);
  assert.equal((html.match(/<a class="catalog-row" href="#I-002-\d{3}">/gu)??[]).length,expected.length);
  for(const row of expected)assert.ok(html.includes('<li id="'+row.testId+'" tabindex="-1"><a class="catalog-row" href="#'+row.testId+'">'));
  assert.equal(new Set([...html.matchAll(/<li id="(I-002-\d{3})" tabindex="-1">/gu)].map(match=>match[1])).size,expected.length);
  assert.ok(html.includes('href="#main"'));
  assert.equal((html.match(/<button[^>]+class="catalog-row"/gu)??[]).length,0);
  assert.match(html,/id="catalog-search-controls"[^>]*hidden/);
  assert.match(html,/id="catalog-pages"[^>]*hidden/);
  assert.match(html,new RegExp(expected.length+" indexed connectors. Use your browser"));
  assert.match(html,/Public index only/);assert.match(html,/Installation, permissions, terms and compatibility are not available here/);
  assert.match(html,/aria-label="Catalog pages"/);assert.equal(html.includes("http://"),false);
});
test("catalog display treats a valid literal public name as text",()=>{
  const value='<literal & "quoted" >';
  const rows=Array.from({length:269},(_,index)=>`| I-002-${String(index+1).padStart(3,"0")} | \`synthetic-${index+1}\` | ${index===0?value:"Synthetic name "+(index+1)} |`);
  const catalog=parseIndexedCatalog(["| Test ID | Manifest ID | Display name |","| --- | --- | --- |",...rows,""].join("\n"));
  const html=renderPublicCatalogPage(catalog);
  assert.ok(html.includes("&lt;literal &amp; &quot;quoted&quot; &gt;"));assert.ok(!html.includes(value));
});
test("missing inconsistent or nonadvancing catalog result cannot render partial rows",()=>{
  assert.throws(()=>renderPublicCatalogPage({search(){throw Error("Unavailable");}}));
  assert.throws(()=>renderPublicCatalogPage({search(){return {source:"indexed-only",matches:[],nextCursor:null};}}),/Public connector index unavailable/);
  const entries=Array.from({length:100},(_,index)=>({testId:"I-002-"+String(index+1).padStart(3,"0"),manifestId:"synthetic-"+index,displayName:"Synthetic"}));
  assert.throws(()=>renderPublicCatalogPage({search(){return {source:"indexed-only",matches:entries,nextCursor:"I-002-100"};}}),/Public connector index unavailable/);
});
