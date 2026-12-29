import {loadIndexedCatalog} from "../../packages/connectors/catalog/index.ts";

export const CATALOG_PAGE_SIZE=20;
const maxRows=999,sourcePageSize=100;
const escapes=Object.freeze({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"});
function escapeText(value){
  if(typeof value!=="string")throw Error("Public connector index unavailable");
  return value.replace(/[&<>"']/gu,character=>escapes[character]);
}
export function collectIndexedRows(catalog){
  const rows=[],ids=new Set();let after;
  for(let iteration=0;iteration<10;iteration++){
    const page=catalog.search("",sourcePageSize,after);
    if(page.source!=="indexed-only"||!Array.isArray(page.matches)||page.matches.length>sourcePageSize)throw Error("Public connector index unavailable");
    for(const entry of page.matches){
      const expected="I-002-"+String(rows.length+1).padStart(3,"0");
      if(rows.length>=maxRows||entry.testId!==expected||typeof entry.manifestId!=="string"||ids.has(entry.manifestId)||typeof entry.displayName!=="string")throw Error("Public connector index unavailable");
      ids.add(entry.manifestId);rows.push(Object.freeze({testId:entry.testId,manifestId:entry.manifestId,displayName:entry.displayName}));
    }
    if(page.nextCursor===null){if(rows.length<269)throw Error("Public connector index unavailable");return Object.freeze(rows);}
    if(page.matches.length!==sourcePageSize||page.nextCursor!==rows.at(-1)?.testId||page.nextCursor===after)throw Error("Public connector index unavailable");
    after=page.nextCursor;
  }
  throw Error("Public connector index unavailable");
}
function row(entry,index){
  return `<li${index>=CATALOG_PAGE_SIZE?" hidden":""}><button type="button" class="catalog-row" aria-expanded="false" aria-controls="catalog-detail"><strong class="catalog-name">${escapeText(entry.displayName)}</strong><span class="catalog-manifest">${escapeText(entry.manifestId)}</span><span class="catalog-test-id">${escapeText(entry.testId)}</span></button></li>`;
}
export function renderPublicCatalogPage(catalog=loadIndexedCatalog()){
  const rows=collectIndexedRows(catalog),pageCount=Math.ceil(rows.length/CATALOG_PAGE_SIZE);
  const html=`<!doctype html>
<html lang="en" dir="ltr" data-theme="system"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>Nimmee · Public connector index</title><script src="/theme.js"></script><link rel="stylesheet" href="/ui/theme.css"><link rel="stylesheet" href="/connector-catalog.css"></head>
<body><a class="skip-link" href="#main">Skip to catalog</a><header class="catalog-header"><a href="/" class="brand">nimmee</a><a href="/">Return to setup</a></header>
<main id="main" tabindex="-1" class="catalog-main"><div class="catalog-intro"><p class="badge">Public index only</p><h1>Connector catalog</h1><p id="catalog-scope" class="lead">Browse the public connector names and IDs. A listing does not mean an account is connected, an adapter is verified, or access is granted. Installation, permissions, terms and compatibility are not available here.</p></div>
<div class="catalog-search"><label for="catalog-search">Search connectors</label><input id="catalog-search" type="search" maxlength="120" autocomplete="off" placeholder="Name, manifest ID or test ID" aria-describedby="catalog-scope"><output id="catalog-status" role="status" aria-live="polite" aria-atomic="true">${rows.length} of ${rows.length} indexed connectors. Page 1 of ${pageCount}.</output></div>
<div class="catalog-layout"><section class="catalog-panel" aria-labelledby="catalog-list-heading"><h2 id="catalog-list-heading" tabindex="-1">Indexed connectors</h2><p id="catalog-empty" hidden>No indexed connectors match this search.</p><ul id="catalog-entries" data-page-size="${CATALOG_PAGE_SIZE}">${rows.map(row).join("\n")}</ul><nav class="catalog-pagination" aria-label="Catalog pages"><button id="catalog-previous" class="button outline" type="button" disabled>Previous page</button><button id="catalog-next" class="button outline" type="button"${pageCount<=1?" disabled":""}>Next page</button></nav><noscript>Search and pagination require JavaScript. The first page is visible.</noscript></section>
<section id="catalog-detail" class="catalog-panel" aria-labelledby="catalog-detail-heading" hidden><h2 id="catalog-detail-heading" tabindex="-1">Connector details</h2><dl><dt>Display name</dt><dd id="catalog-detail-name"></dd><dt>Manifest ID</dt><dd id="catalog-detail-manifest"></dd><dt>Test ID</dt><dd id="catalog-detail-test"></dd></dl><p class="muted">This is a public index entry, not proof of access or supported tools.</p><button id="catalog-close-detail" type="button" class="button outline">Close details</button></section></div></main><script type="module" src="/connector-catalog.mjs"></script></body></html>`;
  if(Buffer.byteLength(html,"utf8")>2*1024*1024)throw Error("Public connector index unavailable");
  return html;
}
