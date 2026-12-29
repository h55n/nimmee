import {randomBytes} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import type {DirectoryMessage,DirectoryMessageCursor,JournalDirectoryMessagePage,PendingApprovalScope} from '../src/journal.ts';
export type FixtureDirectory = Readonly<{rooms:readonly Readonly<{handle:string;label:string;canActivate?:true}>[];currentRoomHandle:string}>;
export type FixtureDirectoryPage = Readonly<{roomHandle:string;messages:readonly DirectoryMessage[];continuation:string|null}>;
export type FixtureDirectoryRoom = Readonly<{thread:string;agent:string;label:string;writable?:boolean}>;
export type FixtureDirectoryOptions = Readonly<{rooms?:Readonly<Partial<Record<'a'|'b',readonly FixtureDirectoryRoom[]>>>;monotonicNow?:()=>number}>;
export const fixtureDirectoryWireBytes=128*1024;
const ttl=30_000,maxRooms=16,maxContinuations=128;
const tokenPattern=/^[0-9a-f]{64}$/;
const scopePart=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=128&&!/[^-A-Za-z0-9_:.]/.test(s);
const opaque=(s:unknown):s is string=>typeof s==='string'&&s.length===64&&tokenPattern.test(s);
export class DirectoryUnavailable extends Error {}
const missing=():never=>{throw new DirectoryUnavailable();};
function checkedWire<T>(value:T):T{
  if(Buffer.byteLength(JSON.stringify(value))>fixtureDirectoryWireBytes)throw new Error('Directory response too large');
  return value;
}
type Continuation=Readonly<{roomHandle:string;cursor:DirectoryMessageCursor}>;
type DirectoryWindow=Readonly<{issuedAt:number;revision:string;rooms:ReadonlyMap<string,FixtureDirectoryRoom>;display:FixtureDirectory;continuations:Map<string,Continuation>}>;
export function createFixtureDirectory(current:FixtureDirectoryRoom,additional:readonly FixtureDirectoryRoom[]=[],clock=()=>performance.now()){
  if(!Array.isArray(additional)||additional.length>=maxRooms)throw new Error('Invalid fixture room configuration');
  const pairs=new Set<string>(),labels=new Set<string>();
  const configured=[current,...additional].map(room=>{
    if(!room||!scopePart(room.thread)||!scopePart(room.agent)||typeof room.label!=='string'||room.label.length<1||room.label.length>48||!room.label.trim()||/[^-A-Za-z0-9 ._]/.test(room.label))throw new Error('Invalid fixture room');
    const key=JSON.stringify([room.thread,room.agent]);
    if(labels.has(room.label.trim().toLowerCase()))throw new Error("Duplicate room label");labels.add(room.label.trim().toLowerCase());
    if(pairs.has(key))throw new Error('Duplicate fixture room');pairs.add(key);
    return Object.freeze({thread:room.thread,agent:room.agent,label:room.label,writable:room===current||room.writable===true});
  });
  let bound=configured[0];
  let window:DirectoryWindow|undefined,revoked=false,lastNow=-Infinity;
  const now=()=>{
    const value=clock();
    if(!Number.isFinite(value)||value<0||value<lastNow){window=undefined;return missing();}
    lastNow=value;return value;
  };
  function active(revision:string|undefined):DirectoryWindow{
    const grant=window;
    if(revoked||revision===undefined||!grant)return missing();
    const observed=now();if(revoked||window!==grant)return missing();
    if(grant.revision!==revision||observed-grant.issuedAt>=ttl){window=undefined;return missing();}
    return grant;
  }
  function issueToken<T>(map:ReadonlyMap<string,T>):string{
    const token=randomBytes(32).toString('hex');
    if(map.has(token))throw new Error('Fixture directory token collision');return token;
  }
  return {
    switching:configured.slice(1).some(room=>room.writable),
    activate(revision:string,handle:string){
      const grant=active(revision),room=grant.rooms.get(handle);
      if(!room||room===bound||!room.writable)return missing();
      bound=room as typeof bound;window=undefined;return room;
    },
    validate(revision:string){active(revision);},
    revoke(){revoked=true;window=undefined;},
    list(revision:()=>string|undefined):FixtureDirectory{
      const liveRevision=revision();if(revoked||liveRevision===undefined)return missing();
      const issuedAt=now();
      const rooms=new Map<string,FixtureDirectoryRoom>();
      const display=[bound,...configured.filter(r=>r!==bound)].map(room=>{
        const handle=issueToken(rooms);rooms.set(handle,room);return Object.freeze({handle,label:room.label,...(room!==bound&&room.writable?{canActivate:true as const}:{})});
      });
      window={issuedAt,revision:liveRevision,rooms,display:Object.freeze({rooms:Object.freeze(display),currentRoomHandle:display[0].handle}),continuations:new Map()};
      const value=checkedWire(window.display);
      if(active(revision()).display!==value)return missing();return value;
    },
    page(revision:()=>string|undefined,principal:Pick<PendingApprovalScope,'owner'|'workspace'>,rawHandle:unknown,rawContinuation:unknown,
      read:(scope:PendingApprovalScope,cursor:DirectoryMessageCursor|null)=>JournalDirectoryMessagePage):FixtureDirectoryPage{
      const grant=active(revision());
      if(!opaque(rawHandle))return missing();
      const room=grant.rooms.get(rawHandle);if(!room)return missing();
      let cursor:DirectoryMessageCursor|null=null;
      if(rawContinuation!==null){
        if(!opaque(rawContinuation))return missing();
        const prior=grant.continuations.get(rawContinuation);if(!prior||prior.roomHandle!==rawHandle)return missing();
        cursor=prior.cursor;
      }
      let page:JournalDirectoryMessagePage;
      try{page=read({owner:principal.owner,workspace:principal.workspace,thread:room.thread,agent:room.agent},cursor);}
      catch(error){if(window===grant)window=undefined;throw error;}
      const next=page.nextCursor?issueToken(grant.continuations):null;
      const value=checkedWire(Object.freeze({roomHandle:rawHandle,messages:page.messages,continuation:next}));
      if(active(revision())!==grant)return missing();
      if(next&&page.nextCursor){
        if(grant.continuations.size>=maxContinuations){const oldest=grant.continuations.keys().next().value;if(oldest!==undefined)grant.continuations.delete(oldest);}
        grant.continuations.set(next,Object.freeze({roomHandle:rawHandle,cursor:page.nextCursor}));
      }
      return value;
    },
  };
}
