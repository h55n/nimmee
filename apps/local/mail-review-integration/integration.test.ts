import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {ArtifactIntake} from '../artifact-intake/service.ts';
import {createFixture,owner,selectedId,baseline,canary,attachmentCanary} from './fixture.ts';
import {parseReview,displayLiteral,RESPONSE_LIMIT} from './shape.ts';
type Fixture=Awaited<ReturnType<typeof createFixture>>;
type Host=Awaited<ReturnType<Fixture['start']>>;
const linux={skip:process.platform!=='linux'};
async function fixture(t:TestContext){const f=await createFixture();t.after(()=>f.close());return f;}
async function host<T>(f:Fixture,id:string,run:(h:Host)=>Promise<T>):Promise<T>{const h=await f.start(id);try{return await run(h);}finally{await h.close();}}
async function request(h:Host,init:RequestInit={}){const headers=new Headers(init.headers);headers.set('x-nimmee-fixture-session',h.session);return fetch(h.url+'/fixture/review',{...init,headers});}
async function unavailable(response:Response,status=403){assert.equal(response.status,status);assert.ok(await response.text()==='{"code":"unavailable"}');}
test('actual selected saved mail and verified manifest reopen, with no unselected reads or attachment data',linux,async t=>{
  const f=await fixture(t);f.reopen();const before=f.evidence(),draftReads:string[]=[],artifactReads:string[]=[];
  const oldDraft=f.mail.drafts.read,oldArtifact=ArtifactIntake.prototype.read;
  f.mail.drafts.read=function(scope,id){draftReads.push(String(id));return oldDraft.call(this,scope,id);};
  ArtifactIntake.prototype.read=function(session,id){artifactReads.push(String(id));return oldArtifact.call(this,session,id);};
  try{await host(f,selectedId,async h=>{const response=await request(h);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');const raw=await response.text(),parsed=parseReview(JSON.parse(raw));
    assert.ok(raw.length<RESPONSE_LIMIT&&!raw.includes(canary)&&!raw.includes(attachmentCanary)&&!raw.includes(f.first.ref.artifactId)&&!raw.includes(f.first.ref.digest)&&!raw.includes(owner.accountId));
    assert.ok(Object.keys(JSON.parse(raw)).sort().join(',')==='attachments,bcc,body,cc,noRecipients,revision,subject,to');
    assert.ok(JSON.stringify([parsed.to,parsed.cc,parsed.bcc,parsed.subject,parsed.body])===JSON.stringify([baseline.to,baseline.cc,baseline.bcc,baseline.subject,baseline.body]));
    assert.equal(parsed.revision,1);assert.equal(parsed.noRecipients,false);assert.deepEqual(parsed.attachments,[{contentType:f.first.contentType,length:f.first.length,state:'ready'},{contentType:f.second.contentType,length:f.second.length,state:'ready'}]);
    assert.ok(JSON.stringify(draftReads)===JSON.stringify([selectedId,selectedId]));assert.ok(JSON.stringify(artifactReads)===JSON.stringify([f.first.ref.artifactId,f.second.ref.artifactId]));
    assert.deepEqual(f.calls.map(call=>call.phase),['before-draft-read','before-attachment-read','before-attachment-read','before-final-draft-read','before-disclosure']);
    assert.deepEqual(f.evidence(),before);
  });}finally{f.mail.drafts.read=oldDraft;ArtifactIntake.prototype.read=oldArtifact;}
});
test('empty and Bcc-only selected drafts remain review only',linux,async t=>{
  const f=await fixture(t),before=f.evidence();await host(f,'draft-empty',async h=>{const r=await request(h);assert.equal(r.status,200);const v=parseReview(await r.json());assert.equal(v.noRecipients,true);assert.equal(v.body,'');assert.equal(v.subject,'');assert.equal(v.attachments.length,0);});
  await host(f,'draft-bcc-only',async h=>{const r=await request(h);assert.equal(r.status,200);const v=parseReview(await r.json());assert.ok(v.bcc.length===1&&v.noRecipients===false&&v.to.length===0&&v.cc.length===0);assert.ok(!Object.hasOwn(v,'sendReady')&&!Object.hasOwn(v,'approved'));});assert.deepEqual(f.evidence(),before);
});
test('wrong ready digest, quarantine and actual foreign artifact deny the entire review',linux,async t=>{
  const f=await fixture(t),before=f.evidence();for(const id of ['draft-wrong','draft-quarantine','draft-foreign-artifact'])await host(f,id,async h=>unavailable(await request(h)));assert.deepEqual(f.evidence(),before);
});
test('current owner review and each artifact permission are required; no partial review',linux,async t=>{
  const f=await fixture(t),before=f.evidence(),original=f.mail.drafts.read;let reads=0;
  f.mail.drafts.read=function(scope,id){reads++;return original.call(this,scope,id);};
  try{await host(f,selectedId,async h=>{
    const headers=Object.fromEntries(Array.from({length:25},(_,i)=>['x-fixture-'+i,'1']));
    await unavailable(await request(h,{headers}));
    assert.equal(reads,0);
    f.setSelected(false);await unavailable(await request(h));f.setSelected(true);
    f.setReadDraft(false);await unavailable(await request(h));f.setReadDraft(true);
    f.setReview(false);await unavailable(await request(h));f.setReview(true);assert.equal(reads,0);
    f.revokeAttachment(f.second.ref);await unavailable(await request(h));f.allow(f.second.ref);
    f.setAuthority(null);await unavailable(await request(h));f.restoreAuthority();
    f.changeSelection();await unavailable(await request(h));
  });}finally{f.mail.drafts.read=original;}
  assert.deepEqual(f.evidence(),before);
});
test('final disclosure recheck and actual independent draft revision drift deny',linux,async t=>{
  const f=await fixture(t),before=f.evidence();await host(f,selectedId,async h=>{
    f.setPhaseHook(r=>{if(r.phase==='before-disclosure')f.setReview(false);});await unavailable(await request(h));f.setPhaseHook(undefined);f.setReview(true);assert.deepEqual(f.evidence(),before);
    let edited=false;f.setPhaseHook(r=>{if(!edited&&r.phase==='before-final-draft-read'){edited=true;f.independentlyEdit();}});await unavailable(await request(h));f.setPhaseHook(undefined);assert.equal(edited,true);
    const actual=f.mail.drafts.read(owner,selectedId);assert.equal(actual.status,'found');assert.equal(actual.revision,2);assert.ok(actual.content.subject==='Changed independently');const after=f.evidence();await unavailable(await request(h));assert.deepEqual(f.evidence(),after);
  });
});
test('HTTP fixed selected route, admitted initial navigation, no action or body route',linux,async t=>{
  const f=await fixture(t),before=f.evidence();await host(f,selectedId,async h=>{
    await unavailable(await fetch(h.url+'/fixture/review'));await unavailable(await fetch(h.url));
    const page=await fetch(h.url,{headers:{'x-nimmee-fixture-session':h.session}});assert.equal(page.status,200);assert.ok(page.headers.get('content-security-policy')?.includes("default-src 'none'"));assert.ok((await page.text()).includes('<meta name="nimmee-fixture-session" content="'+h.session+'">'));
    await unavailable(await request(h,{headers:{Origin:'http://example.invalid'}}));
    const headers={'x-nimmee-fixture-session':h.session};for(const path of ['/fixture/review?draft=other','/fixture/send','/fixture/attachment','/fixture/draft'])await unavailable(await fetch(h.url+path,{headers}),404);
    await unavailable(await request(h,{method:'POST'}),404);await unavailable(await request(h,{method:'POST',body:'{}'}));assert.equal(f.calls.length,0);
    f.revokeMail();const after=f.evidence();await unavailable(await request(h));assert.deepEqual(f.evidence(),after);assert.notEqual(after.rows,before.rows);
  });
});
test('portable exact projection, bounded literal output, invalid extras and recipients denied',()=>{
  const value={revision:1,to:baseline.to,cc:baseline.cc,bcc:baseline.bcc,subject:baseline.subject,body:baseline.body,noRecipients:false,attachments:[{contentType:'text/plain',length:9,state:'ready'}]};
  const good=parseReview(value);assert.ok(good.body===baseline.body&&Object.isFrozen(good)&&Object.isFrozen(good.attachments)&&Object.isFrozen(good.attachments[0]));
  assert.ok(displayLiteral('a\r\n\u202Ebc\u202C\\u{202E}')==='a\r\n\\u{202E}bc\\u{202C}\\\\u{202E}');
  for(const bad of [{...value,noRecipients:true},{...value,to:['private@example.test']},{...value,revision:0},{...value,body:'x'.repeat(65537)},{...value,body:'\ud800'},{...value,subject:'bad\nsubject'},{...value,attachments:[{...value.attachments[0],digest:'private'}]},{...value,attachments:[{...value.attachments[0],length:1048577}]},{...value,attachments:[{...value.attachments[0],state:'quarantined'}]},{...value,draftId:'other'}])assert.throws(()=>parseReview(bad),/Review unavailable/u);
  const hole=new Array(1);assert.throws(()=>parseReview({...value,attachments:hole}),/Review unavailable/u);
  const maximum=parseReview({...value,body:'\\'.repeat(65536)});assert.ok(new TextEncoder().encode(JSON.stringify(maximum)).length<RESPONSE_LIMIT);
});
