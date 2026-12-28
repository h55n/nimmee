import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { NotificationError, openNotificationInbox, type Authority, type Category, type MemberScope, type Preferences } from "../service.ts";

const scope:MemberScope={workspaceId:"fixture-workspace",memberId:"fixture-member",authorizationRevision:"revision-1"};
const now="2026-12-28T12:00:00.000Z";
const settings:Preferences={categories:Object.freeze(["reply","deadline"] as Category[]),preview:"generic",sound:false,quietHours:null,attentionLimit:3};
function stored(path:string){
  const db=new DatabaseSync(path,{readOnly:true});try{
    const rows=["notification_preferences","notification_preference_receipts","notification_events"].map(table=>db.prepare("SELECT * FROM "+table+" ORDER BY 1,2,3").all());
    return {counts:rows.map(list=>list.length),digest:createHash("sha256").update(JSON.stringify(rows)).digest("hex")};
  }finally{db.close();}
}
const cases:readonly (readonly [string,(touch:()=>void)=>unknown])[]=[
  ["missing category index",()=>new Array<Category>(1)],
  ["partly present category list",()=>{const a=new Array<Category>(2);a[1]="reply";return a;}],
  ["category accessor",touch=>{const a:Category[]=[];Object.defineProperty(a,"0",{enumerable:true,get(){touch();return "reply";}});return a;}],
  ["extra list property",()=>{const a:Category[]=["reply"];Object.defineProperty(a,"extra",{value:true});return a;}],
  ["proxy list",()=>new Proxy<Category[]>(["reply"],{})],
];
for(const [name,malformed] of cases)test("malformed native preference save retains current Today and durable state: "+name,()=>{
  const path=join(mkdtempSync(join(tmpdir(),"nimmee-pref-shape-")),"notices.sqlite");let memberChecks=0,touches=0;
  const authority:Authority={member:()=>{memberChecks++;return true;},source:()=>true};
  let store=openNotificationInbox(path,"create-new",authority,()=>now);
  try{
    for(const category of ["reply","deadline"] as const)store.ingest(scope,{source:{hostId:"host-fixture",agentId:"agent-fixture",eventId:"fixture-"+category},category,occurredAt:"2026-12-28T11:00:00.000Z",pinned:false,urgent:false});
    const saved=store.setPreferences(scope,0,"initial",settings),initial=stored(path);assert.equal(saved.revision,1);assert.deepEqual(saved.settings.categories,["deadline","reply"]);assert.deepEqual(store.setPreferences(scope,0,"initial",{...settings,categories:Object.freeze(["deadline","reply"] as Category[])}),saved);assert.equal(store.today(scope).items.length,2);assert.deepEqual(initial.counts,[1,1,2]);
    const proposed={...settings,categories:malformed(()=>{touches++;}) as Preferences["categories"]};memberChecks=0;let outcome="saved";
    try{store.setPreferences(scope,1,"explicit-change",proposed);}catch(error){outcome=error instanceof NotificationError?error.code:"unexpected-error";}
    const checksAfterAttempt=memberChecks,observed=store.preferences(scope),visible=store.today(scope).items.length;
    assert.equal(outcome,"invalid",`Malformed replacement must be rejected; observed revision ${observed.revision}, Today item count ${visible}`);
    assert.equal(touches,0);assert.equal(checksAfterAttempt,0);assert.deepEqual(observed,saved);assert.equal(visible,2);assert.deepEqual(stored(path),initial);
    store.close();store=openNotificationInbox(path,"open-existing",authority,()=>now);assert.deepEqual(store.preferences(scope),saved);assert.equal(store.today(scope).items.length,2);assert.deepEqual(stored(path),initial);
    const explicit={...settings,categories:Object.freeze([] as Category[])},next=store.setPreferences(scope,1,"explicit-change",explicit);assert.equal(next.revision,2);assert.deepEqual(next.settings.categories,[]);assert.equal(store.today(scope).items.length,0);assert.equal(store.inbox(scope).length,2);assert.deepEqual(store.setPreferences(scope,1,"explicit-change",explicit),next);assert.deepEqual(stored(path).counts,[1,2,2]);
    store.close();store=openNotificationInbox(path,"open-existing",authority,()=>now);assert.deepEqual(store.preferences(scope),next);assert.deepEqual(store.setPreferences(scope,1,"explicit-change",explicit),next);assert.equal(store.today(scope).items.length,0);assert.equal(store.inbox(scope).length,2);
  }finally{store.close();}
});
