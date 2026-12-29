import {mkdtempSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {openMailDraftStore,type Subject,type DraftContent} from '../mail-drafts/index.ts';
import {startFixture} from './server.ts';
import {parseEditable} from './shape.ts';
export const owner:Subject=Object.freeze({workspaceId:'fixture-workspace',hostId:'fixture-host',actorId:'private-owner',provider:'fixture-mail',accountId:'fixture-account',authorityRevision:1,accountRevision:1});
export const foreign:Subject=Object.freeze({...owner,actorId:'foreign-owner',accountId:'foreign-account'});
export const selectedId='selected-private-draft',attachedId='attached-private-draft';
export const original=parseEditable({to:['primary@example.test'],cc:['copy@example.test'],bcc:['hidden@example.test'],subject:'Fictional draft',body:'First line <literal> नमस्ते\r\nSecond line\r\n😀'});
const linked:DraftContent={to:[],cc:[],bcc:[],subject:'Attachment fixture canary',body:'Inert fixture reference, not a verified artifact',attachments:[{artifactId:'inert-fixture-reference',digest:'a'.repeat(64)}]};
export function full(content:ReturnType<typeof parseEditable>):DraftContent{return {to:[...content.to],cc:[...content.cc],bcc:[...content.bcc],subject:content.subject,body:content.body,attachments:[]};}
export function createFixture(){
  const directory=mkdtempSync(join(realpathSync(tmpdir()),'nimmee-mail-editor-')),path=join(directory,'drafts.sqlite');
  const seed=openMailDraftStore(path,'create-new');try{
    for(const scope of [owner,foreign])if(seed.control.syncFence({...scope,state:'active'}).status!=='updated')throw new Error('Fixture seed failed');
    if(seed.drafts.create(owner,{id:selectedId,key:'create-owner',content:full(original)}).status!=='saved'||seed.drafts.create(owner,{id:attachedId,key:'create-linked',content:linked}).status!=='saved'||seed.drafts.create(foreign,{id:selectedId,key:'create-foreign',content:full(parseEditable({...original,bcc:['foreign-hidden@example.test'],subject:'Foreign fixture canary'}))}).status!=='saved')throw new Error('Fixture seed failed');
  }finally{seed.close();}
  const open=()=>openMailDraftStore(path,'open-existing');
  return {path,directory,open,start(port=0,session?:string,draftId=selectedId,scope=owner){return startFixture({path,scope,draftId,port,session});},revoke(){const store=open();try{if(store.control.syncFence({...owner,authorityRevision:2,state:'revoked'}).status!=='updated')throw new Error('Fixture revocation failed');}finally{store.close();}},evidence(){const db=new DatabaseSync(path,{readOnly:true});try{return {selected:db.prepare('SELECT revision,content FROM mail_draft WHERE actor_id=? AND draft_id=?').get(owner.actorId,selectedId),attached:db.prepare('SELECT revision,content FROM mail_draft WHERE actor_id=? AND draft_id=?').get(owner.actorId,attachedId),foreign:db.prepare('SELECT revision,content FROM mail_draft WHERE actor_id=? AND draft_id=?').get(foreign.actorId,selectedId),receipts:db.prepare('SELECT operation,request_key,revision,digest FROM mail_draft_receipt WHERE actor_id=? AND draft_id=? ORDER BY operation,request_key').all(owner.actorId,selectedId),otherReceipts:db.prepare('SELECT actor_id,draft_id,operation,request_key,revision,digest FROM mail_draft_receipt WHERE actor_id<>? OR draft_id<>? ORDER BY actor_id,draft_id,operation,request_key').all(owner.actorId,selectedId),fences:db.prepare('SELECT * FROM mail_fence ORDER BY actor_id,account_id').all()};}finally{db.close();}}};
}
