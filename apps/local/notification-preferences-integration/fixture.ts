import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {openNotificationInbox,type Authority,type MemberScope,type Notice} from '../notification-inbox/service.ts';
import {startFixture} from './server.ts';
import {parseSettings,type Settings} from './shape.ts';
export const owner:MemberScope=Object.freeze({workspaceId:'fixture-workspace',memberId:'fixture-member-private',authorizationRevision:'fixture-r1'});
export const foreign:MemberScope=Object.freeze({workspaceId:'fixture-workspace',memberId:'foreign-member-private',authorizationRevision:'fixture-r1'});
const same=(a:MemberScope,b:MemberScope)=>a.workspaceId===b.workspaceId&&a.memberId===b.memberId&&a.authorizationRevision===b.authorizationRevision;
export const defaults:Settings=parseSettings({categories:[],preview:'generic',sound:false,quietHours:null,attentionLimit:3});
export const selected:Settings=parseSettings({categories:['deadline','reply','next-step','idea'],preview:'category',sound:false,quietHours:null,attentionLimit:3});
export const instant='2026-01-01T12:00:00.000Z';
export function createFixture(){
  const directory=mkdtempSync(join(tmpdir(),'nimmee-preferences-')),path=join(directory,'notices.sqlite');
  let read=true,write=true;
  const authority:Authority={member(s,action){return (same(s,owner)||same(s,foreign))&&(action==='read'?read:action==='preferences'?write:true);},source(s,event){return (same(s,owner)||same(s,foreign))&&['private-host-a','private-host-b'].includes(event.source.hostId);}};
  const now=()=>instant, initial=openNotificationInbox(path,'create-new',authority,now);
  try{
    const event=(category:Notice['category'],eventId:string,occurredAt:string,pinned=false,urgent=false,hostId='private-host-a'):Notice=>({category,source:{hostId,agentId:'private-agent-canary',eventId},occurredAt,pinned,urgent});
    initial.ingest(owner,event('deadline','private-deadline-canary','2026-01-01T08:00:00.000Z',true));
    initial.ingest(owner,event('reply','private-reply-canary','2026-01-01T10:00:00.000Z',false,true,'private-host-b'));
    initial.ingest(owner,event('next-step','private-step-canary','2026-01-01T11:00:00.000Z'));
    initial.ingest(owner,event('idea','private-idea-canary','2026-01-01T07:00:00.000Z'));
    initial.ingest(foreign,event('idea','foreign-event-canary','2026-01-01T11:55:00.000Z',true,true));
    initial.setPreferences(foreign,0,'foreign-setting',parseSettings({...selected,categories:['idea'],attentionLimit:1}));
  }finally{initial.close();}
  return {path,directory,authority,now,setRead(value:boolean){read=value;},setWrite(value:boolean){write=value;},open(){return openNotificationInbox(path,'open-existing',authority,now);},start(port=0,session?:string){return startFixture({path,mode:'open-existing',scope:owner,authority,now,port,session});},evidence(){const db=new DatabaseSync(path,{readOnly:true});try{return {events:db.prepare('SELECT * FROM notification_events ORDER BY workspace_id,member_id,host_id,event_id').all(), ownerPreferences:db.prepare('SELECT revision,settings FROM notification_preferences WHERE workspace_id=? AND member_id=?').get(owner.workspaceId,owner.memberId), foreignPreferences:db.prepare('SELECT revision,settings FROM notification_preferences WHERE workspace_id=? AND member_id=?').get(foreign.workspaceId,foreign.memberId), receipts:db.prepare('SELECT count(*) AS count FROM notification_preference_receipts WHERE workspace_id=? AND member_id=?').get(owner.workspaceId,owner.memberId)?.count};}finally{db.close();}}};
}
