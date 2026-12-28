import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTelegramHistoryCache,RETENTION_MS,type HistoryScope} from '../telegram-history/index.ts';
import {NOW,scope,message,deletion,harness} from '../telegram-history/test/fixture.ts';
import {bindCachedHistorySearch} from './index.ts';
export {NOW,RETENTION_MS,scope};
export const otherScope:HistoryScope=Object.freeze({...scope,topicId:'foreign-topic'});
export const HTML_BODY='match 13 <img src="https://example.invalid/pixel">';
export const UNICODE_BODY='match 00 नमस्ते 😄';
const messageId=(n:number)=>'r'+String(n).padStart(2,'0');
const sent=(n:number)=>NOW-(n>=12?1000:(14-n)*1000);
function body(n:number){return n===13?HTML_BODY:n===1?'match 01 literal %_':n===0?UNICODE_BODY:'match '+String(n).padStart(2,'0');}
export function createHistorySearchFixture(){
  const path=join(realpathSync(mkdtempSync(join(tmpdir(),'nimmee-cached-history-search-'))),'history.sqlite');
  const host=harness();let cache=openTelegramHistoryCache(path,'create-new',host.deps),port=bindCachedHistorySearch(cache,scope),closed=false,searches=0,nexts=0;
  for(let n=0;n<14;n++)assert.deepEqual(cache.ingest(scope,message(messageId(n),{sentAtMs:sent(n),body:body(n)})),{status:'stored'});
  assert.deepEqual(cache.ingest(scope,message('upper',{sentAtMs:NOW-500,body:'Match uppercase only'})),{status:'stored'});
  host.current=otherScope;assert.deepEqual(cache.ingest(otherScope,message('foreign',{capturedScope:otherScope,body:'FOREIGN_SYNTHETIC_CANARY'})),{status:'stored'});host.current=scope;
  return {host,search(q:unknown){searches++;return port.search(q);},next(rev:unknown){nexts++;return port.next(rev);},get bound(){return port;},borrow(s:HistoryScope){return bindCachedHistorySearch(cache,s);},
    counts:()=>({searches,nexts}),deleteFirstAnchor(){return cache.ingest(scope,deletion('r04',{sentAtMs:sent(4)}));},
    editBetweenReads(){const h=harness(),second=openTelegramHistoryCache(path,'open-existing',h.deps);let checks=0;host.onResolve(()=>{
      if(++checks===5)assert.deepEqual(second.ingest(scope,message('r13',{sentAtMs:sent(13),sourceRevision:2,body:'match 13 edited'})),{status:'stored'});
      return {scope,allowed:true,visible:true};
    });return {checks:()=>checks,close(){host.onResolve(()=>({scope,allowed:true,visible:true}));second.close();}};},
    reopen(){if(closed)throw new Error('Fixture closed');port.disconnect();cache.close();cache=openTelegramHistoryCache(path,'open-existing',host.deps);port=bindCachedHistorySearch(cache,scope);},
    close(){if(!closed){port.disconnect();cache.close();closed=true;}},
  };
}
