import assert from 'node:assert/strict';
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { BackupPreflight, type Lookup, type Ports, type Scope, type StageIdentity } from './index.ts';
import { limits, sha, type Metadata } from './manifest.ts';

const scope: Scope={workspaceId:'fixture-destination',subjectId:'fixture-owner',authorizationRevision:'3',policyRevision:'9'};
const source='fixture-source', stageId='fixture-stage';
const original=Buffer.from('fixture data for export');
const other=Buffer.from('modified fixture data');
const record=(id:string,name:string,bytes:Uint8Array=original,kind:Metadata['kind']='note'):Metadata=>({
  id,kind,name,version:1,bytes:bytes.length,sha256:sha(bytes),
});
const manifest=(objects:readonly Metadata[])=>Buffer.from(JSON.stringify({version:1,sourceWorkspaceId:source,objects}));

function fixture(contents: readonly [Metadata,Uint8Array][] = [[record('one','notes/one.txt'),original]]) {
  const dir=mkdtempSync(join(tmpdir(),'nimmee-backup-preflight-'));
  const files=new Map(contents.map(([e,b],i)=>{
    const path=join(dir,'fixture-object-'+i);writeFileSync(path,b);return [e.id,path] as const;
  }));
  const state={
    manifest:manifest(contents.map(([e])=>e)),generation:'1',targetRevision:'4',inventory:[] as Metadata[],
    visible:true,authorizedTarget:true,targetWorkspace:scope.workspaceId,
    protection:'authenticated-decryption' as StageIdentity['protection'],sourceWorkspace:source,
    opened:[] as string[],stageOpens:0,snapshots:0,
    onOpen:(_id:string)=>{},onSnapshot:(_keys:readonly Lookup[])=>{},
    stream:undefined as ((id:string,signal?:AbortSignal)=>AsyncIterable<Uint8Array>)|undefined,
  };
  const identity=():StageIdentity=>({
    stageId,generation:state.generation,sourceWorkspaceId:state.sourceWorkspace,
    destinationWorkspaceId:scope.workspaceId,subjectId:scope.subjectId,
    protection:state.protection,manifestDigest:sha(state.manifest),
  });
  const ports:Ports={
    authorize(s,op,key){return key===stageId && Object.keys(scope).every(k=>s[k as keyof Scope]===scope[k as keyof Scope]) &&
      state.visible && (op!=='inspect-target' || state.authorizedTarget);},
    async openVerifiedStage(){
      state.stageOpens++;
      return {...identity(),manifest:state.manifest,openObject(id,signal){
        state.opened.push(id);state.onOpen(id);
        if(state.stream)return state.stream(id,signal);
        const path=files.get(id);if(!path)throw new Error('missing_fixture_file');
        return createReadStream(path,{highWaterMark:7,signal});
      }};
    },
    async currentStage(){return identity();},
    async targetInventory(_scope,keys){
      state.snapshots++;state.onSnapshot(keys);
      return {workspaceId:state.targetWorkspace,revision:state.targetRevision,objects:state.inventory};
    },
  };
  return {state,files,ports,service:new BackupPreflight(ports),cleanup(){rmSync(dir,{recursive:true,force:true});}};
}

test('actual disk stream preview shows deterministic add, identical and conflict and writes no backup data',async()=>{
  const a=record('one','notes/first.txt'),b=record('two','notes/second.txt'),c=record('three','notes/third.txt');
  const f=fixture([[c,original],[b,original],[a,original]]);
  try{
    f.state.inventory=[record('two','notes/second.txt',other),a];
    const first=await f.service.inspect(scope,stageId);
    assert.deepEqual(first.objects.map(x=>[x.id,x.status]),[['one','identical'],['two','conflict'],['three','add']]);
    assert.deepEqual(first.counts,{add:1,identical:1,conflict:1});
    assert.deepEqual(f.state.opened,['three','two','one']);
    assert.ok(!JSON.stringify(first).includes('fixture data for export'));
    const mtime=[...f.files.values()].map(file=>statSync(file).mtimeMs);
    f.state.inventory.reverse();
    assert.deepEqual(await f.service.recheck(scope,stageId,first.reviewDigest),first);
    assert.deepEqual([...f.files.values()].map(file=>statSync(file).mtimeMs),mtime);
    for(const file of f.files.values())assert.deepEqual(readFileSync(file),original);
  }finally{f.cleanup();}
});

test('current credential and target inspection scopes are checked before broker file operations',async()=>{
  const f=fixture();
  try{
    await assert.rejects(f.service.inspect({...scope,workspaceId:'other-fixture'},stageId),/not_authorized/);
    await assert.rejects(f.service.inspect({...scope,authorizationRevision:'2'},stageId),/not_authorized/);
    f.state.authorizedTarget=false;
    await assert.rejects(f.service.inspect(scope,stageId),/not_authorized/);
    assert.equal(f.state.stageOpens,0);assert.equal(f.state.snapshots,0);
    assert.deepEqual(f.state.opened,[]);
  }finally{f.cleanup();}
});

test('requires authenticated decryption stage, exact manifest digest and matching source workspace before streaming',async()=>{
  const f=fixture();
  try{
    const unverified=new BackupPreflight({...f.ports,openVerifiedStage:async (...args)=>{
      const x=await f.ports.openVerifiedStage(...args);
      return Object.assign(x,{protection:'unchecked'});
    }});
    await assert.rejects(unverified.inspect(scope,stageId),/unverified_stage/);
    const altered=new BackupPreflight({...f.ports,openVerifiedStage:async (...args)=>{
      const x=await f.ports.openVerifiedStage(...args);
      return {...x,manifestDigest:'0'.repeat(64)};
    }});
    await assert.rejects(altered.inspect(scope,stageId),/manifest_changed/);
    f.state.sourceWorkspace='different-fixture';
    await assert.rejects(f.service.inspect(scope,stageId),/manifest_scope_changed/);
    assert.deepEqual(f.state.opened,[]);
  }finally{f.cleanup();}
});

test('rejects malformed, unsupported, ambiguous and out-of-bounds manifest metadata before object reads',async()=>{
  const f=fixture();
  try{
    f.state.manifest=Buffer.from([0xff,0x00]);
    await assert.rejects(f.service.inspect(scope,stageId),/invalid_manifest/);
    f.state.manifest=Buffer.from(JSON.stringify({version:2,sourceWorkspaceId:source,objects:[]}));
    await assert.rejects(f.service.inspect(scope,stageId),/unsupported_manifest_version/);
    f.state.manifest=Buffer.from('{"version":1,"version":1,"sourceWorkspaceId":"fixture-source","objects":[]}');
    await assert.rejects(f.service.inspect(scope,stageId),/noncanonical_manifest/);
    f.state.manifest=Buffer.alloc(limits.manifestBytes+1);
    await assert.rejects(f.service.inspect(scope,stageId),/manifest_capacity/);
    f.state.manifest=manifest(Array.from({length:limits.entries+1},(_,i)=>record(String(i),'notes/object-'+i)));
    await assert.rejects(f.service.inspect(scope,stageId),/entry_count/);
    f.state.manifest=manifest([{...record('x','notes/object'),bytes:limits.objectBytes+1}]);
    await assert.rejects(f.service.inspect(scope,stageId),/object_capacity/);
    f.state.manifest=manifest(Array.from({length:5},(_,i)=>({...record(String(i),'notes/a'+i),bytes:limits.objectBytes})));
    await assert.rejects(f.service.inspect(scope,stageId),/backup_capacity/);
    assert.deepEqual(f.state.opened,[]);
  }finally{f.cleanup();}
});

test('control categories and incompatible object formats fail closed without payload processing',async()=>{
  const f=fixture();
  try{
    for(const kind of ['credentials','grants','live-lease','browser-session','device-key','schedule-armed']){
      f.state.manifest=Buffer.from(JSON.stringify({version:1,sourceWorkspaceId:source,
        objects:[{...record('x','notes/object'),kind}]}));
      await assert.rejects(f.service.inspect(scope,stageId),/unsupported_category/);
    }
    f.state.manifest=Buffer.from(JSON.stringify({version:1,sourceWorkspaceId:source,
      objects:[{...record('x','notes/object'),version:2}]}));
    await assert.rejects(f.service.inspect(scope,stageId),/unsupported_object_version/);
    assert.deepEqual(f.state.opened,[]);
  }finally{f.cleanup();}
});

test('rejects nonportable relative metadata, duplicate identities, case aliases and file/directory aliases',async()=>{
  const f=fixture();
  try{
    for(const name of ['notes/../object','/notes/object','notes\\object','notes/CON.txt','notes/part.','notes//file',
      'notes/./file','notes/.hidden','artifacts/other','notes/part%20space']){
      f.state.manifest=manifest([record('bad',name)]);
      await assert.rejects(f.service.inspect(scope,stageId),/invalid_relative_name/);
    }
    f.state.manifest=manifest([record('one','notes/a'),record('one','notes/b')]);
    await assert.rejects(f.service.inspect(scope,stageId),/duplicate_entry/);
    f.state.manifest=manifest([record('one','notes/CaSe'),record('two','notes/case')]);
    await assert.rejects(f.service.inspect(scope,stageId),/duplicate_entry/);
    f.state.manifest=manifest([record('one','notes/folder'),record('two','notes/FOLDER/file')]);
    await assert.rejects(f.service.inspect(scope,stageId),/overlapping_entry/);
    assert.deepEqual(f.state.opened,[]);
  }finally{f.cleanup();}
});

test('target namespace conflicts classify without returning unrelated target records',async()=>{
  const f=fixture([[record('wanted','notes/tree'),original]]);
  try{
    f.state.inventory=[record('existing-hidden-id','notes/TREE/branch',other)];
    const p=await f.service.inspect(scope,stageId);
    assert.equal(p.objects[0].status,'conflict');
    assert.ok(!JSON.stringify(p).includes('existing-hidden-id'));
    f.state.inventory=[record('wrong','notes/unrelated',other)];
    await assert.rejects(f.service.inspect(scope,stageId),/inventory_scope_changed/);
    assert.equal(f.state.opened.length,1);
  }finally{f.cleanup();}
});

test('actual disk short, long and same-length-corrupted reads do not give a preview',async()=>{
  const f=fixture();
  try{
    const file=f.files.get('one')!;
    for(const bad of [original.subarray(0,original.length-1),Buffer.concat([original,Buffer.from('x')])]){
      writeFileSync(file,bad);
      await assert.rejects(f.service.inspect(scope,stageId),/object_length_changed/);
    }
    writeFileSync(file,Buffer.alloc(original.length,0x61));
    await assert.rejects(f.service.inspect(scope,stageId),/object_digest_changed/);
    writeFileSync(file,original);
    assert.equal((await f.service.inspect(scope,stageId)).counts.add,1);
  }finally{f.cleanup();}
});

test('changing verified generation or authorized target during the same read invalidates the result',async()=>{
  const f=fixture();
  try{
    f.state.onOpen=()=>{f.state.generation='2';};
    await assert.rejects(f.service.inspect(scope,stageId),/stage_changed/);
    f.state.onOpen=()=>{f.state.targetRevision='5';};
    await assert.rejects(f.service.inspect(scope,stageId),/inventory_changed/);
    f.state.onOpen=()=>{f.state.inventory=[record('one','notes/one.txt')];};
    await assert.rejects(f.service.inspect(scope,stageId),/inventory_changed/);
    f.state.onOpen=()=>{f.state.visible=false;};
    await assert.rejects(f.service.inspect(scope,stageId),/not_authorized/);
  }finally{f.cleanup();}
});

test('a changed target revision or staged backup generation requires a fresh review',async()=>{
  const f=fixture();
  try{
    const first=await f.service.inspect(scope,stageId);
    f.state.targetRevision='21';
    await assert.rejects(f.service.recheck(scope,stageId,first.reviewDigest),/preview_changed/);
    const second=await f.service.inspect(scope,stageId);
    f.state.generation='2';
    await assert.rejects(f.service.recheck(scope,stageId,second.reviewDigest),/preview_changed/);
    const third=await f.service.inspect(scope,stageId);
    assert.notEqual(first.reviewDigest,third.reviewDigest);
    assert.deepEqual(third.objects,first.objects);
  }finally{f.cleanup();}
});

test('enforces chunk size and fragmentation limits and closes an iterator on rejection',async()=>{
  const f=fixture();
  try{
    let closed=false;
    f.state.stream=async function*(){
      try{yield new Uint8Array(limits.chunkBytes+1);}finally{closed=true;}
    };
    await assert.rejects(f.service.inspect(scope,stageId),/stream_capacity/);
    assert.equal(closed,true);
    const fragmented=new Uint8Array(limits.chunksPerObject+1);
    f.state.manifest=manifest([record('one','notes/one.txt',fragmented)]);
    f.state.stream=async function*(){for(let i=0;i<fragmented.length;i++)yield fragmented.subarray(i,i+1);};
    await assert.rejects(f.service.inspect(scope,stageId),/stream_capacity/);
  }finally{f.cleanup();}
});

test('abort before staged access or during a real stream exits without a result',async()=>{
  const f=fixture();
  try{
    const initial=new AbortController();initial.abort();
    await assert.rejects(f.service.inspect(scope,stageId,initial.signal),{name:'AbortError'});
    assert.equal(f.state.stageOpens,0);
    const live=new AbortController();
    f.state.stream=async function*(id,signal){
      for await(const bytes of createReadStream(f.files.get(id)!,{signal,highWaterMark:7})){
        live.abort();
        yield bytes;
      }
    };
    await assert.rejects(f.service.inspect(scope,stageId,live.signal),{name:'AbortError'});
    assert.deepEqual(f.state.opened,['one']);
  }finally{f.cleanup();}
});

test('a zero-byte verified object is permitted and metadata reveals no usable handles',async()=>{
  const bytes=Buffer.alloc(0), item=record('zero','notes/zero.txt',bytes);
  const f=fixture([[item,bytes]]);
  try{
    const out=await f.service.inspect(scope,stageId);
    assert.equal(out.objects[0].bytes,0);
    assert.deepEqual(out.objects[0],{...item,status:'add'});
    assert.ok(!('path' in out.objects[0]));
    assert.ok(!('stream' in out.objects[0]));
  }finally{f.cleanup();}
});
