import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {openNotificationInbox,type Authority,type MemberScope,type MemberAction,type SourceAction,type Notice,type Category} from '../notification-inbox/service.ts';
import {startFixture} from './server.ts';
export const owner:MemberScope=Object.freeze({workspaceId:'fixture-workspace-private',memberId:'fixture-member-private',authorizationRevision:'fixture-r1'});
export const foreign:MemberScope=Object.freeze({...owner,memberId:'foreign-member-private'});
export const initialTime='2026-01-01T12:00:00.000Z';
export function notice(category:Category,eventId:string,occurredAt:string,pinned=false,urgent=false,hostId='private-host-a'):Notice{return Object.freeze({category,source:Object.freeze({hostId,agentId:'private-agent-canary',eventId}),occurredAt,pinned,urgent});}
export const events=Object.freeze({deadline:notice('deadline','private-deadline-canary','2026-01-01T08:00:00.000Z',true),reply:notice('reply','private-reply-canary','2026-01-01T10:00:00.000Z',false,true,'private-host-b'),step:notice('next-step','private-step-canary','2026-01-01T11:00:00.000Z'),idea:notice('idea','private-idea-canary','2026-01-01T07:00:00.000Z')});
const same=(a:MemberScope,b:MemberScope)=>a.workspaceId===b.workspaceId&&a.memberId===b.memberId&&a.authorizationRevision===b.authorizationRevision;
export function createFixture(){
  const directory=mkdtempSync(join(tmpdir(),'nimmee-private-inbox-')),path=join(directory,'notices.sqlite');let read=true,at=initialTime;const hidden=new Set<string>(),deniedMember=new Set<MemberAction>(),deniedSource=new Set<string>();
  const authority:Authority={member(s,action){return same(s,foreign)||(same(s,owner)&&read&&!deniedMember.has(action));},source(s,event,action){return (same(s,foreign)||same(s,owner)&&!hidden.has(event.source.eventId)&&!deniedSource.has(event.source.eventId+'|'+action))&&['private-host-a','private-host-b'].includes(event.source.hostId);}};
  const now=()=>at,seed=openNotificationInbox(path,'create-new',authority,now);try{for(const item of Object.values(events))seed.ingest(owner,item);seed.ingest(foreign,notice('idea',events.deadline.source.eventId,'2026-01-01T11:55:00.000Z',true,true));seed.setPreferences(owner,0,'owner-settings',{categories:['deadline','reply','next-step','idea'],preview:'category',sound:false,quietHours:null,attentionLimit:3});}finally{seed.close();}
  const open=()=>openNotificationInbox(path,'open-existing',authority,now);
  return {path,directory,authority,now,open,setNow(value:string){at=value;},setRead(value:boolean){read=value;},hideSource(eventId:string,value=true){if(value)hidden.add(eventId);else hidden.delete(eventId);},denyMember(action:MemberAction,value=true){if(value)deniedMember.add(action);else deniedMember.delete(action);},denySource(eventId:string,action:SourceAction,value=true){const key=eventId+'|'+action;if(value)deniedSource.add(key);else deniedSource.delete(key);},start(port=0,session?:string,scope=owner){return startFixture({path,scope,authority,now,port,session});},evidence(){const db=new DatabaseSync(path,{readOnly:true});try{return {events:db.prepare('SELECT * FROM notification_events ORDER BY workspace_id,member_id,host_id,event_id').all(),preferences:db.prepare('SELECT * FROM notification_preferences ORDER BY workspace_id,member_id').all(),receipts:db.prepare('SELECT * FROM notification_preference_receipts ORDER BY workspace_id,member_id,request_id').all()};}finally{db.close();}}};
}
