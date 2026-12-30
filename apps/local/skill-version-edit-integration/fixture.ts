import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {SkillRegistry,type SkillScope,type SkillIntent,type SkillReviewBroker} from '../skill-registry/registry.ts';
import {startFixture,type Proof} from './server.ts';
import type {Text} from './shape.ts';
export const owner:SkillScope=Object.freeze({workspace:'fixture-skill-workspace',member:'fixture-skill-owner',authorityRevision:1});
export const skill='fixture-inert-guide',agent='fixture-agent';
export const original:Text=Object.freeze({title:'Fictional review notes',markdown:'Read a fictional document.\nKeep the summary short.'});
export const candidate:Text=Object.freeze({title:'Updated fictional notes',markdown:'Literal <script>window.syntheticSkillRan=true</script>\nनमस्ते 😀\nKeep exact bytes.'});
const sameScope=(s:SkillScope)=>s.workspace===owner.workspace&&s.member===owner.member&&s.authorityRevision===owner.authorityRevision;
export function createFixture(){
  const path=join(mkdtempSync(join(tmpdir(),'nimmee-skill-edit-')),'skills.sqlite'),reviews=new Map<string,string>();
  let visible=true,allowRead=true,allowEdit=true,allowNativeReview=true,seeding=true;
  const broker:SkillReviewBroker={current:(s,t)=>visible&&sameScope(s)&&t.skill===skill&&(t.kind==='readHead'||t.kind==='readVersion'||t.kind==='readPin'&&t.agent===agent?allowRead:t.kind==='editVersion'?allowEdit:t.kind==='editPin'&&t.agent===agent&&seeding),approved:(s,id,d)=>visible&&allowNativeReview&&sameScope(s)&&reviews.get(id)===d};
  const open=()=>{const db=new DatabaseSync(path,{timeout:3000,enableDoubleQuotedStringLiterals:false,enableForeignKeyConstraints:true});try{return {db,registry:new SkillRegistry(db,broker)};}catch(error){db.close();throw error;}};
  let holder:ReturnType<typeof open>|null=open();function live(){if(!holder)throw new Error('Fixture closed');return holder.registry;}function close(){const previous=holder;holder=null;previous?.db.close();}
  function edit(registry:SkillRegistry,intent:SkillIntent){const p=registry.preview(owner,intent),id=randomUUID(),key=randomUUID();reviews.set(id,p.digest);return registry.apply(owner,intent,id,p.digest,key);}
  const seeded=edit(live(),{kind:'version',skill,expected:null,document:{...original,declaredTools:[]}});
  edit(live(),{kind:'pin',skill,agent,expected:null,digest:seeded.digest,enabled:true});seeding=false;
  function evidence(){const db=new DatabaseSync(path,{readOnly:true});try{const rows=['version','head','pin','receipt'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY 1,2,3').all());return {counts:rows.map(list=>list.length),digest:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};}finally{db.close();}}
  function reviewed(proof:Proof){return visible&&sameScope(proof.scope)&&proof.intent.skill===skill&&reviews.get(proof.reviewId)===proof.reviewDigest;}
  return {get store(){return live();},seeded,evidence,close,reopen(){close();holder=open();},
    start(port?:number,session?:string){return startFixture({store:live(),scope:owner,skill,currentScope:()=>visible?owner:null,reviewAccepted:reviewed,port,session});},
    approve(host:Awaited<ReturnType<typeof startFixture>>){const proof=host.currentReview();assert.ok(proof&&sameScope(proof.scope)&&proof.intent.skill===skill&&proof.intent.document.declaredTools.length===0);const exact=live().preview(owner,proof.intent);assert.equal(exact.digest,proof.reviewDigest);assert.equal(exact.contentDigest,proof.contentDigest);reviews.set(proof.reviewId,proof.reviewDigest);},
    setVisible(value:boolean){visible=value;},setRead(value:boolean){allowRead=value;},setEdit(value:boolean){allowEdit=value;},setNativeReview(value:boolean){allowNativeReview=value;},
    competing(document:Text){const other=open();try{const expected=other.registry.readHead(owner,skill);assert.ok(expected);return edit(other.registry,{kind:'version',skill,expected,document:{...document,declaredTools:[]}});}finally{other.db.close();}}
  };
}
export type Host=Awaited<ReturnType<typeof startFixture>>;
export function request(host:Host,path:string,body?:unknown,selected?:string,extra:Record<string,string>={}){
  const headers:Record<string,string>={'x-nimmee-fixture-session':host.session,origin:host.url,...extra};if(selected)headers['x-nimmee-preview-ticket']=selected;if(body!==undefined)headers['content-type']='application/json';
  return fetch(host.url+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
}
