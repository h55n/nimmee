import type {ExportScope,ExportRequest,ExportMessage,TranscriptBroker,ExportQuery,ExportPage} from "./export.ts";
export const scope:ExportScope={workspace:"synthetic-workspace",member:"viewer",device:"device",thread:"thread",epoch:"1",authorityRevision:"2",snapshotId:"snapshot",snapshotRevision:"7"};
export const request:ExportRequest={scope,selection:{kind:"all"},format:"json",attachments:"metadata"};
export function record(n:number,changes:Partial<ExportMessage>={}):ExportMessage{return {id:"m"+n,ordinal:String(n*3),revision:"1",at:"2026-12-27T10:15:00.000Z",role:n%2?"member":"assistant",
  author:n%2?"Reader":"Assistant",text:"Synthetic line "+n,visibility:"visible",state:"final",attachments:[],...changes};}
export function page(q:ExportQuery,cursor:string|null,next:string|null,total:number,records:readonly ExportMessage[]):ExportPage{
  return {scope:q.request.scope,queryDigest:q.digest,cursor,next,total,records};
}
export function brokerFixture(records:readonly ExportMessage[],pageSize=64){
  let calls=0,allowed=true;const seen:ExportQuery[]=[];
  const broker:TranscriptBroker={
    current:q=>allowed&&JSON.stringify(q.request.scope)===JSON.stringify(scope),
    page:async(q,c,limit,signal)=>{
      calls++;seen.push(q);
      if(signal.aborted||limit!==64)throw Error("fixture failure");
      const ids=q.request.selection.kind==="ids"?q.request.selection.ids:null;
      const filtered=records.filter(m=>ids===null||ids.includes(m.id));
      const start=c===null?0:Number(c.slice("fixture-".length)),end=Math.min(start+pageSize,filtered.length);
      const part=filtered.slice(start,end).map(m=>({...m,attachments:q.request.attachments==="omit"?[]:m.attachments}));
      return page(q,c,end===filtered.length?null:"fixture-"+end,filtered.length,part);
    }
  };
  return {broker,calls:()=>calls,seen,setAllowed:(v:boolean)=>allowed=v};
}
