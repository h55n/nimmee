import {mkdtempSync,existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ArtifactIntake,type ArtifactAuthority,type ArtifactReservation,type ArtifactMetadata} from '../artifact-intake/service.ts';
import type {ArtifactTextBinding,ArtifactTextAuthorityRequest,ArtifactTextResolver} from '../artifact-text-preview/index.ts';
import {startFixture} from './server.ts';
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const banner='\uFEFF<section>\r\n<script>window.syntheticSourceRan=true</script>\nhttps://example.invalid\r\t\u202Eabc\u202C\u200B\u2028';
export const prefix=banner+'a'.repeat(8190-Buffer.byteLength(banner));
export const textSource=prefix+'😄'+'z'.repeat(2048);
export const jsonSource=' { "literal": "<script>synthetic()</script>", "url": "https://example.invalid", "escaped": "\\u0000" }\r\n';
export const canary='UNSELECTED_SYNTHETIC_CANARY';
export const initial:ArtifactAuthority=Object.freeze({workspaceId:'fixture-workspace-private',subjectId:'fixture-subject-private',revision:'fixture-r1',expiresAt:10000,read:true,write:true});
const stream=(bytes:Uint8Array)=>new ReadableStream<Uint8Array>({pull(controller){controller.enqueue(bytes);controller.close();}},{highWaterMark:0});
export async function createFixture(){
  const directory=mkdtempSync(join(tmpdir(),'nimmee-source-viewer-')),path=join(directory,'artifacts.sqlite'),artifactSession=Object.freeze({synthetic:'private-artifact-session'});let currentAuthority:ArtifactAuthority|null=initial;
  let underlyingChecks=0,selectionRevision=0,selected=true,read=true,preview=true,drift=false,liveBinding:ArtifactTextBinding|null=null;const phases:string[]=[];
  function open(){const db=new DatabaseSync(path);try{const store=new ArtifactIntake(db,session=>{underlyingChecks++;return session===artifactSession?currentAuthority:null;},()=>1);return {db,store};}catch(error){db.close();throw error;}}
  const seed=open();const ids:Record<'text'|'json'|'empty'|'unselected'|'reserved'|'quarantine',ArtifactMetadata>={} as Record<'text'|'json'|'empty'|'unselected'|'reserved'|'quarantine',ArtifactMetadata>;
  async function add(content:string,type:ArtifactReservation['contentType'],key:string,state:'reserved'|'quarantined'|'ready'='ready'){const bytes=Buffer.from(content),reserved=seed.store.reserve(artifactSession,{requestKey:key,length:bytes.length,digest:digest(bytes),contentType:type});if(state==='reserved')return reserved;const staged=await seed.store.stage(artifactSession,reserved.id,stream(bytes));return state==='quarantined'?staged:seed.store.complete(artifactSession,reserved.id);}
  try{ids.text=await add(textSource,'text/plain','fixture-text');ids.json=await add(jsonSource,'application/json','fixture-json');ids.empty=await add('','text/plain','fixture-empty');ids.unselected=await add(canary,'text/plain','fixture-other');ids.reserved=await add('reserved','text/plain','fixture-reserved','reserved');ids.quarantine=await add('quarantine','text/plain','fixture-quarantine','quarantined');}finally{seed.db.close();}
  currentAuthority=Object.freeze({...initial,write:false});
  function select(artifactId:string){liveBinding=Object.freeze({workspaceId:initial.workspaceId,subjectId:initial.subjectId,authorizationRevision:initial.revision,storeRef:'fixture-store',sessionRef:'fixture-session',artifactId,selectionRevision:'selection-'+ ++selectionRevision});}
  select(ids.text.id);
  return {path,directory,ids,artifactSession,select,setSelected(value:boolean){selected=value;},setRead(value:boolean){read=value;},setPreview(value:boolean){preview=value;},setAuthority(value:ArtifactAuthority|null){currentAuthority=value;},setBinding(value:ArtifactTextBinding|null){liveBinding=value;},binding(){return liveBinding;},driftOnDisclosure(){drift=true;},checks(){return underlyingChecks;},phases,
    async start(port=0,session?:string){const {db,store}=open();const authorize:ArtifactTextResolver=(r:ArtifactTextAuthorityRequest)=>{phases.push(r.phase);if(drift&&r.phase==='before-disclosure'){drift=false;if(liveBinding)select(liveBinding.artifactId);}return liveBinding?{binding:liveBinding,store,session:artifactSession,selected,read,preview}:null;};return startFixture({store,artifactSession,selection:()=>liveBinding,authorize,closeOwned:()=>db.close(),port,session});},
    evidence(){const db=new DatabaseSync(path,{readOnly:true});let rows;try{rows=db.prepare('SELECT * FROM artifact_intake_v1 ORDER BY id').all();}finally{db.close();}return {rows,files:[path,path+'-wal'].map(p=>existsSync(p)?digest(readFileSync(p)):null)};}
  };
}
