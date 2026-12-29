import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {SkillRegistry,type SkillScope,type SkillDocument,type SkillReviewBroker,type SkillIntent,type Target,type Pin} from '../skill-registry/registry.ts';
import {inspectPinnedSkill,SkillPinInspectionUnavailable,type SkillPinInspectionBinding,type SkillPinInspectionRequest,type CurrentSkillPinInspectionAuthority} from './index.ts';

const subject:SkillScope=Object.freeze({workspace:'fixture-workspace',member:'fixture-member',authorityRevision:1});
const agent='agent-a',skill='shared-skill';
const doc1:SkillDocument={title:'Fictional नमस्ते',markdown:'Literal <script>not executed</script>\r\n[Reference](https://example.test) 😃',declaredTools:['notes.read','draft.preview']};
const doc2:SkillDocument={title:'Second fictional revision',markdown:'UNSELECTED_SYNTHETIC_SKILL_CANARY',declaredTools:['synthetic.other']};
const baseBinding:SkillPinInspectionBinding=Object.freeze({...subject,agent,skill,registryRef:'registry-a',selectionRevision:'selection-a'});
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const unavailable=(e:unknown)=>e instanceof SkillPinInspectionUnavailable&&e.code==='unavailable'&&e.message==='Skill pin inspection unavailable'&&!Object.hasOwn(e,'cause');
function fixture(t:TestContext){
  const path=join(mkdtempSync(join(tmpdir(),'nimmee-skill-pin-inspection-')),'registry.sqlite');
  const approved=new Map<string,string>(),reads:Target[]=[];let sequence=0,allowPin=true,allowVersion=true,visible=true,revision=1;
  let brokerHook:((target:Target)=>boolean|undefined)|undefined;
  const broker:SkillReviewBroker={current(s,target){
    if(target.kind.startsWith('read'))reads.push(target);
    if(s.workspace!==subject.workspace||s.member!==subject.member||s.authorityRevision!==revision||!visible)return false;
    const override=brokerHook?.(target);if(override!==undefined)return override;
    if(target.kind==='readPin')return allowPin;
    if(target.kind==='readVersion')return allowVersion;
    if(target.kind==='readHead')return false;
    return true;
  },approved(s,id,hash){return s.workspace===subject.workspace&&s.member===subject.member&&s.authorityRevision===revision&&approved.get(id)===hash;}};
  function open(){const db=new DatabaseSync(path,{timeout:3000,enableForeignKeyConstraints:true,enableDoubleQuotedStringLiterals:false});return {db,registry:new SkillRegistry(db,broker)};}
  let own=open();const handles:DatabaseSync[]=[];t.after(()=>{if(own.db.isOpen)own.db.close();for(const db of handles)if(db.isOpen)db.close();});
  function edit(intent:SkillIntent,registry=own.registry){
    const review=registry.preview(subject,intent),id='review-'+(++sequence);approved.set(id,review.digest);
    return registry.apply(subject,intent,id,review.digest,'receipt-'+sequence);
  }
  const v1=edit({kind:'version',skill,expected:null,document:doc1});
  const a1=edit({kind:'pin',skill,agent,expected:null,digest:v1.digest,enabled:true});
  const v2=edit({kind:'version',skill,expected:{revision:v1.revision,digest:v1.digest},document:doc2});
  const b1=edit({kind:'pin',skill,agent:'agent-b',expected:null,digest:v2.digest,enabled:true});
  let binding=baseBinding,selected=true,inspect=true,readPin=true,readVersion=true,grantRegistry:SkillRegistry|undefined;
  let hook:((r:SkillPinInspectionRequest)=>void)|undefined,override:((r:SkillPinInspectionRequest,a:CurrentSkillPinInspectionAuthority)=>unknown)|undefined;
  const requests:SkillPinInspectionRequest[]=[];
  function authorize(r:SkillPinInspectionRequest):unknown{
    requests.push(r);hook?.(r);
    const proof:CurrentSkillPinInspectionAuthority={binding,phase:r.phase,pin:r.pin,registry:grantRegistry??own.registry,selected,inspect,readPin,readVersion:r.pin===null?null:readVersion};
    return override?override(r,proof):proof;
  }
  function rows(){return digest(['version','head','pin','receipt'].map(table=>own.db.prepare('SELECT * FROM main.'+table+' ORDER BY 1,2,3').all()));}
  function other(){const handle=open();handles.push(handle.db);return handle.registry;}
  return {path,subject,get registry(){return own.registry;},get db(){return own.db;},v1,a1,v2,b1,reads,requests,rows,other,edit,authorize,
    invoke(b:unknown=binding,r:SkillRegistry=own.registry){return inspectPinnedSkill(r,b,authorize);},
    reopen(){own.db.close();own=open();},
    setBinding(v:SkillPinInspectionBinding){binding=v;},setSelected(v:boolean){selected=v;},setInspect(v:boolean){inspect=v;},setGrantRegistry(v:SkillRegistry|undefined){grantRegistry=v;},setHostPin(v:boolean){readPin=v;},setHostVersion(v:boolean){readVersion=v;},
    setPin(v:boolean){allowPin=v;},setVersion(v:boolean){allowVersion=v;},setVisible(v:boolean){visible=v;},setRevision(v:number){revision=v;},
    setHook(v:typeof hook){hook=v;},setOverride(v:typeof override){override=v;},setBrokerHook(v:typeof brokerHook){brokerHook=v;},
  };
}
const pinFrom=(r:{revision:number;digest:string;enabled?:boolean}):Pin=>({revision:r.revision,digest:r.digest,enabled:r.enabled===true});

test('actual selected agent retains exact older pinned literal version after reopen with no head or other-agent access',t=>{
  const f=fixture(t);f.reopen();const before=f.rows();
  const result=f.invoke();assert.deepEqual(Object.keys(result).sort(),['agent','document','kind','pin','skill']);
  assert.equal(result.kind,'private-skill-pin-inspection');assert.equal(result.agent,agent);assert.equal(result.skill,skill);
  assert.deepEqual(result.pin,pinFrom(f.a1));assert.deepEqual(Object.keys(result.pin).sort(),['digest','enabled','revision']);
  assert.deepEqual(Object.keys(result.document).sort(),['declaredTools','markdown','title']);
  assert.ok(digest(result.document.markdown)===digest(doc1.markdown));assert.ok(digest(result.document.title)===digest(doc1.title));
  assert.deepEqual(result.document.declaredTools,['draft.preview','notes.read']);
  assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.pin)&&Object.isFrozen(result.document)&&Object.isFrozen(result.document.declaredTools));
  assert.ok(!JSON.stringify(result).includes('UNSELECTED_SYNTHETIC_SKILL_CANARY'));
  assert.deepEqual(f.reads,[{kind:'readPin',skill,agent},{kind:'readPin',skill,agent},{kind:'readVersion',skill,digest:f.v1.digest},{kind:'readVersion',skill,digest:f.v1.digest},
    {kind:'readPin',skill,agent},{kind:'readPin',skill,agent},{kind:'readVersion',skill,digest:f.v1.digest},{kind:'readVersion',skill,digest:f.v1.digest},{kind:'readPin',skill,agent},{kind:'readPin',skill,agent}]);
  assert.equal(f.rows(),before);assert.ok(f.requests.every(r=>Object.isFrozen(r)&&Object.isFrozen(r.binding)&&(!r.pin||Object.isFrozen(r.pin))));
});

test('disabled pin stays inert and absence reveals no other pin or head',t=>{
  const f=fixture(t);const disabled=f.edit({kind:'pin',skill,agent,expected:pinFrom(f.a1),digest:f.v1.digest,enabled:false});
  const before=f.rows(),result=f.invoke();assert.deepEqual(result.pin,pinFrom(disabled));assert.equal(result.pin.enabled,false);assert.equal(f.rows(),before);
  const absent={...baseBinding,agent:'unassigned-agent'};f.setBinding(absent);f.reads.length=0;
  assert.throws(()=>f.invoke(absent),unavailable);
  assert.deepEqual(f.reads,[{kind:'readPin',skill,agent:'unassigned-agent'},{kind:'readPin',skill,agent:'unassigned-agent'}]);assert.equal(f.rows(),before);
});

test('current exact selected host binding, actual borrowed registry and inspect grant required before any registry read',t=>{
  const f=fixture(t),before=f.rows();
  for(const change of [{workspace:'foreign'},{member:'other-member'},{authorityRevision:2},{agent:'agent-b'},{skill:'other-skill'},{selectionRevision:'older-selection'},{registryRef:'other-store'}]){
    assert.throws(()=>f.invoke({...baseBinding,...change}),unavailable);assert.equal(f.reads.length,0);
  }
  f.setSelected(false);assert.throws(()=>f.invoke(),unavailable);f.setSelected(true);f.setInspect(false);assert.throws(()=>f.invoke(),unavailable);f.setInspect(true);
  f.setGrantRegistry(f.other());assert.throws(()=>f.invoke(),unavailable);f.setGrantRegistry(undefined);
  f.setHostPin(false);assert.throws(()=>f.invoke(),unavailable);f.setHostPin(true);
  assert.equal(f.reads.length,0);assert.equal(f.rows(),before);
  f.setHostVersion(false);assert.throws(()=>f.invoke(),unavailable);assert.equal(f.reads.every(r=>r.kind==='readPin'),true);f.setHostVersion(true);
  f.setBinding({...baseBinding,authorityRevision:2});assert.throws(()=>f.invoke(),unavailable);assert.ok(f.reads.every(r=>r.kind==='readPin'));
});

test('malformed and proxy inputs or current proof cannot invoke traps or accept caller digest, head or privilege',t=>{
  const f=fixture(t);let traps=0;const badProxy=new Proxy(baseBinding,{get(){traps++;throw Error('private synthetic trap');},getOwnPropertyDescriptor(){traps++;throw Error('private synthetic trap');}});
  const badGetter={...baseBinding,get skill(){traps++;return skill;}};
  for(const invalid of [null,badProxy,badGetter,{...baseBinding,digest:f.v2.digest},{...baseBinding,agent:''},{...baseBinding,authorityRevision:0},{...baseBinding,skill:'bad\u0000'}])
    assert.throws(()=>f.invoke(invalid),unavailable);
  assert.equal(f.requests.length,0);assert.equal(f.reads.length,0);
  const registryProxy=new Proxy(f.registry,{get(){traps++;throw Error('private synthetic trap');}});assert.throws(()=>f.invoke(baseBinding,registryProxy),unavailable);
  f.setOverride((_,proof)=>new Proxy(proof,{getOwnPropertyDescriptor(){traps++;throw Error('private synthetic trap');}}));assert.throws(()=>f.invoke(),unavailable);
  f.setOverride((_,proof)=>({...proof,extraGrant:true}));assert.throws(()=>f.invoke(),unavailable);
  f.setOverride((_,proof)=>({...proof,phase:'before-disclosure'}));assert.throws(()=>f.invoke(),unavailable);
  f.setOverride((_,proof)=>({...proof,pin:pinFrom(f.a1)}));assert.throws(()=>f.invoke(),unavailable);
  assert.equal(f.reads.length,0);assert.equal(traps,0);
});

test('altered actual borrowed registry methods are refused without bypass or accessor invocation',t=>{
  const f=fixture(t),wrapped=f.other(),before=f.rows();let traps=0;
  Object.defineProperty(wrapped,'readPin',{get(){traps++;throw new Error('private synthetic port');}});
  f.setGrantRegistry(wrapped);assert.throws(()=>f.invoke(baseBinding,wrapped),unavailable);assert.equal(f.requests.length,0);f.setGrantRegistry(undefined);
  f.setHook(r=>{if(r.phase==='before-version-read')Object.defineProperty(f.registry,'readVersion',{get(){traps++;throw new Error('private synthetic port');}});});
  assert.throws(()=>f.invoke(),unavailable);assert.equal(traps,0);assert.equal(f.reads.every(r=>r.kind==='readPin'),true);assert.equal(f.rows(),before);
});

test('changed pin port during repeated version read cannot cause a final original pin read',t=>{
  const f=fixture(t),before=f.rows();let versionChecks=0,traps=0;
  f.setBrokerHook(target=>{
    if(target.kind==='readVersion'&&++versionChecks===4)Object.defineProperty(f.registry,'readPin',{get(){traps++;throw new Error('private synthetic port');}});
    return undefined;
  });
  assert.throws(()=>f.invoke(),unavailable);assert.equal(versionChecks,4);assert.equal(traps,0);
  assert.equal(f.reads.filter(r=>r.kind==='readPin').length,4);assert.equal(f.rows(),before);
});

test('existing independent current pin and version broker authority denied before and during reads with no partial output',t=>{
  const f=fixture(t),before=f.rows();
  f.setPin(false);assert.throws(()=>f.invoke(),unavailable);assert.equal(f.reads.every(r=>r.kind==='readPin'),true);f.setPin(true);f.reads.length=0;
  f.setVersion(false);assert.throws(()=>f.invoke(),unavailable);assert.ok(f.reads.some(r=>r.kind==='readVersion'));f.setVersion(true);f.reads.length=0;
  for(const target of ['readPin','readVersion']){
    let checks=0;f.setBrokerHook(r=>r.kind===target?++checks!==2:undefined);
    assert.throws(()=>f.invoke(),unavailable);assert.equal(checks,2);f.setBrokerHook(undefined);
  }
  f.setHook(r=>{if(r.phase==='before-version-recheck')f.setVersion(false);});assert.throws(()=>f.invoke(),unavailable);f.setVersion(true);
  f.setHook(r=>{if(r.phase==='before-disclosure')f.setInspect(false);});assert.throws(()=>f.invoke(),unavailable);f.setInspect(true);
  f.setHook(r=>{if(r.phase==='before-disclosure')f.setHostVersion(false);});assert.throws(()=>f.invoke(),unavailable);f.setHostVersion(true);f.setHook(undefined);
  f.setOverride((r,proof)=>r.phase==='before-disclosure'?{...proof,pin:{...pinFrom(f.a1),revision:2}}:proof);assert.throws(()=>f.invoke(),unavailable);f.setOverride(undefined);
  f.setHook(undefined);assert.equal(f.rows(),before);assert.equal(f.invoke().pin.digest,f.v1.digest);
});

test('actual concurrent separately reviewed pin change before repeat or between repeat pin and version prevents disclosure',t=>{
  const f=fixture(t),other=f.other();let current=pinFrom(f.a1),calls=0;
  f.setHook(r=>{if(r.phase==='before-recheck'){
    const changed=f.edit({kind:'pin',skill,agent,expected:current,digest:f.v2.digest,enabled:true},other);current=pinFrom(changed);calls++;
  }});
  assert.throws(()=>f.invoke(),unavailable);assert.equal(calls,1);assert.equal(current.digest,f.v2.digest);
  assert.equal(f.reads.filter(r=>r.kind==='readVersion').length,2);
  f.setHook(undefined);assert.equal(f.invoke().pin.digest,f.v2.digest);
  f.setHook(r=>{if(r.phase==='before-version-recheck'){
    const changed=f.edit({kind:'pin',skill,agent,expected:current,digest:f.v2.digest,enabled:false},other);current=pinFrom(changed);calls++;
  }});
  assert.throws(()=>f.invoke(),unavailable);assert.equal(calls,2);assert.equal(current.enabled,false);f.setHook(undefined);
  f.reopen();assert.deepEqual(f.invoke().pin,current);const b=f.registry.readPin(subject,skill,'agent-b');assert.deepEqual(b,pinFrom(f.b1));
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM main.version').get()?.n,2);assert.equal(f.db.prepare('SELECT count(*) AS n FROM main.receipt').get()?.n,6);
});

test('malformed actual stored pin and thrown current proof fail opaque without mutation or version lookup',t=>{
  const f=fixture(t);f.db.prepare('UPDATE main.pin SET revision=0 WHERE workspace=? AND agent=? AND skill=?').run(subject.workspace,agent,skill);
  const before=f.rows();assert.throws(()=>f.invoke(),unavailable);assert.equal(f.reads.every(r=>r.kind==='readPin'),true);assert.equal(f.rows(),before);
  f.setHook(()=>{throw new Error('private synthetic failure');});assert.throws(()=>f.invoke(),unavailable);assert.equal(f.rows(),before);
});
