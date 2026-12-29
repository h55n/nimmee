export const directoryTtl=30_000;
const token=(x:unknown):x is string=>typeof x==='string'&&x.length===64&&/^[0-9a-f]{64}$/u.test(x);
const obj=(x:unknown):x is Record<string,unknown>=>typeof x==='object'&&x!==null&&!Array.isArray(x);
const instant=(x:unknown):x is string=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
export type MemberMessage={messageId:string;author:'member';text:string;createdAt:string;status:{state:string;changedAt:string}};
const member=(x:unknown):x is MemberMessage=>obj(x)&&typeof x.messageId==='string'&&x.messageId.length>=1&&x.messageId.length<=128&&!/[^-A-Za-z0-9_:.]/u.test(x.messageId)&&x.author==='member'&&typeof x.text==='string'&&new TextEncoder().encode(x.text).length<=8192&&instant(x.createdAt)&&obj(x.status)&&typeof x.status.state==='string'&&['queued','running','waiting','cancelled','succeeded','failed'].includes(x.status.state)&&instant(x.status.changedAt)&&x.status.changedAt>=x.createdAt;
export class RoomDirectory{
 rooms:readonly {handle:string;label:string;canActivate?:true}[]=[];bound='';selected='';deadline=0;rows:readonly MemberMessage[]=[];next:string|null=null;ready=false;private serial=0;private request:Readonly<{serial:number;handle:string;cursor:string|null}>|null=null;private seen=new Set<string>();
 retire(){this.serial++;this.rooms=[];this.bound=this.selected='';this.ready=false;this.rows=[];this.next=null;this.request=null;this.deadline=0;this.seen.clear();}
 install(x:unknown,start:number,now:number){this.retire();if(!Number.isFinite(start)||!Number.isFinite(now)||now<start||now>=start+directoryTtl||!obj(x)||!Array.isArray(x.rooms)||x.rooms.length>16||!token(x.currentRoomHandle))return false;const rooms:{handle:string;label:string;canActivate?:true}[]=[];for(const r of x.rooms){if(!obj(r)||(r.canActivate!==undefined&&(r.canActivate!==true||r.handle===x.currentRoomHandle))||!token(r.handle)||typeof r.label!=='string'||!r.label.trim()||r.label.length>48||/[^-A-Za-z0-9 ._]/u.test(r.label)||rooms.some(y=>y.handle===r.handle))return false;rooms.push({handle:r.handle,label:r.label,...(r.canActivate===true?{canActivate:true as const}:{})});}if(!rooms.some(y=>y.handle===x.currentRoomHandle))return false;this.rooms=rooms;this.deadline=start+directoryTtl;this.bound=x.currentRoomHandle;return true;}
 live(now:number){return !!this.bound&&Number.isFinite(now)&&now<this.deadline;}
 select(handle:string,now:number){if(!this.live(now)||!this.rooms.some(r=>r.handle===handle))return null;this.selected=handle;this.rows=[];this.ready=false;this.next=null;this.seen.clear();return this.request={serial:++this.serial,handle,cursor:null};}
 latest(now:number){
   if(!this.writable(now))return null;
   this.rows=[];this.next=null;this.seen.clear();
   return this.request={serial:++this.serial,handle:this.bound,cursor:null};
 }
 older(now:number){if(!this.live(now)||this.request||!this.ready||!this.next)return null;return this.request={serial:++this.serial,handle:this.selected,cursor:this.next};}
 active(r:unknown,now:number){return r!==null&&this.request===r&&this.live(now);}
 receive(r:unknown,x:unknown,now:number){if(!this.active(r,now)||!obj(x)||x.roomHandle!==this.selected||!Array.isArray(x.messages)||x.messages.length>20||!x.messages.every(member)||(x.continuation!==null&&(!token(x.continuation)||this.seen.has(x.continuation)||!x.messages.length)))return false;const rows=[...this.rows,...x.messages];if(new Set(rows.map(y=>y.messageId)).size!==rows.length||rows.length>4096)return false;this.rows=rows;this.next=x.continuation;if(this.next)this.seen.add(this.next);this.request=null;this.ready=true;return true;}
 writable(now:number){return this.live(now)&&this.ready&&this.bound===this.selected;}
}
