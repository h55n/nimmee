import {createHash} from "node:crypto";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {ArtifactIntake,type ArtifactAuthority,type ArtifactReservation} from "../artifact-intake/service.ts";
import type {ArtifactTextBinding,ArtifactTextAuthorityRequest,ArtifactTextResolver} from "../artifact-text-preview/index.ts";
import {readSelectedArtifactWorkbook} from "./index.ts";

export const sampleSource='{"sheets":[{"id":"overview","title":"Overview","columns":["Name","Value"],"rows":[["Alpha",-0],["Line\\nBreak",7],["<literal>","=blocked"]]},{"id":"empty","title":"Empty sheet","columns":["Note"],"rows":[]}]}';
export function createWorkbookFixture(){
  const path=join(mkdtempSync(join(tmpdir(),"nimmee-workbook-")),"private.sqlite");
  let db=new DatabaseSync(path),revision=0;
  const initial:ArtifactAuthority=Object.freeze({workspaceId:"workspace-a",subjectId:"subject-a",revision:"rev-a",expiresAt:10000,read:true,write:true});
  let current:ArtifactAuthority|null=initial;
  const session=Object.freeze({synthetic:"workbook-session"});
  const open=()=>new ArtifactIntake(db,token=>token===session?current:null,()=>1);
  let store=open(),binding:ArtifactTextBinding|null=null,enabled=true;
  let hook:((r:ArtifactTextAuthorityRequest)=>void)|undefined;
  const authority:ArtifactTextResolver=r=>{hook?.(r);return binding?{binding,store,session,selected:enabled,read:enabled,preview:enabled}:null;};
  function select(id:string):ArtifactTextBinding{
    binding=Object.freeze({workspaceId:initial.workspaceId,subjectId:initial.subjectId,authorizationRevision:initial.revision,
      storeRef:"store-a",sessionRef:"session-a",artifactId:id,selectionRevision:"selection-"+(++revision)});
    return binding;
  }
  async function add(source:string,key:string,contentType:ArtifactReservation["contentType"]="application/json",state:"reserved"|"quarantined"|"ready"="ready"){
    const bytes=Buffer.from(source),digest=createHash("sha256").update(bytes).digest("hex");
    const r=store.reserve(session,{requestKey:key,length:bytes.length,digest,contentType});
    if(state==="reserved")return r;
    const staged=await store.stage(session,r.id,new ReadableStream<Uint8Array>({pull(c){c.enqueue(bytes);c.close();}},{highWaterMark:0}));
    return state==="quarantined"?staged:store.complete(session,r.id);
  }
  return {path,session,authority,select,add,get db(){return db;},get store(){return store;},get binding(){return binding;},
    setEnabled(value:boolean){enabled=value;},setUnderlying(value:ArtifactAuthority|null){current=value;},setHook(value:typeof hook){hook=value;},
    invoke(raw:ArtifactTextBinding,token=session){return readSelectedArtifactWorkbook(store,token,raw,authority);},
    read(){if(!binding)return null;const selected=binding,value=readSelectedArtifactWorkbook(store,session,selected,authority);
      return {selectionKey:createHash("sha256").update(JSON.stringify(selected)).digest("hex"),source:value.source};},
    reopen(){db.close();db=new DatabaseSync(path);store=open();},close(){if(db.isOpen)db.close();},
  };
}
