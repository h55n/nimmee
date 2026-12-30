import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import {openNotificationInbox,NotificationError,type Authority,type MemberScope} from '../notification-inbox/service.ts';
import {BODY_LIMIT,parseSave,parseState,parseSaved,titles} from './shape.ts';

const assets = new Map<string,{type:string;body:string}>();
for (const [route,name,type] of [
  ['/','preview.html','text/html; charset=utf-8'], ['/preview.css','preview.css','text/css; charset=utf-8'],
  ['/panel.ts','panel.ts','text/javascript; charset=utf-8'], ['/shape.ts','shape.ts','text/javascript; charset=utf-8'],
] as const) {
  const source = readFileSync(new URL(name,import.meta.url),'utf8');
  assets.set(route,{type,body:name.endsWith('.ts') ? ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText : source});
}
const security = {'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
class Refused extends Error { readonly status:number; readonly code:string; constructor(status:number,code:string){super(code);this.status=status;this.code=code;} }
const forbidden = ():never => {throw new Refused(403,'unavailable');};
const invalid = ():never => {throw new Refused(422,'invalid');};
function header(req:IncomingMessage,key:string):string|undefined {
  const values = req.headersDistinct[key]; if (values === undefined) return undefined;
  return values.length === 1 ? values[0] : invalid();
}
function json(res:ServerResponse,status:number,value:unknown){
  const body=JSON.stringify(value);res.writeHead(status,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);
}
async function body(req:IncomingMessage):Promise<unknown>{
  if (!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(header(req,'content-type')??'')) throw new Refused(415,'invalid');
  const length=header(req,'content-length');
  if (length!==undefined&&(!/^\d+$/u.test(length)||Number(length)>BODY_LIMIT)) throw new Refused(413,'invalid');
  const chunks:Buffer[]=[];let total=0,large=false;
  try {for await(const chunk of req as AsyncIterable<Buffer>){total+=chunk.length;if(total>BODY_LIMIT){large=true;chunks.length=0;}else if(!large)chunks.push(chunk);}}catch{return invalid();}
  if(large)throw new Refused(413,'invalid');
  try {return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{return invalid();}
}
function errorResult(error:unknown){
  if(error instanceof Refused)return {status:error.status,code:error.code};
  if(error instanceof NotificationError){
    if(error.code==='forbidden'||error.code==='missing-or-hidden')return {status:403,code:'unavailable'};
    if(error.code==='stale'||error.code==='key-reused')return {status:409,code:'conflict'};
    if(error.code==='invalid')return {status:422,code:'invalid'};
  }
  return {status:503,code:'unavailable'};
}
export async function startFixture(options:Readonly<{path:string;mode:'create-new'|'open-existing';scope:MemberScope;authority:Authority;now:()=>string;port?:number;session?:string}>){
  const scope=Object.freeze({...options.scope}), authority=options.authority;
  const same=(s:MemberScope)=>s.workspaceId===scope.workspaceId&&s.memberId===scope.memberId&&s.authorizationRevision===scope.authorizationRevision;
  const narrowed:Authority={
    member(s,action){return same(s)&&authority.member(s,'read')===true&&(action==='read'||authority.member(s,action)===true);},
    source(s,event,action){return same(s)&&authority.source(s,event,action)===true;},
  };
  const store=openNotificationInbox(options.path,options.mode,narrowed,options.now);
  const session=options.session??randomUUID();let hostname='',origin='',omitBody=false,closed=false;
  function current(){if(narrowed.member(scope,'read')!==true)return forbidden();}
  function authorized(req:IncomingMessage){if(header(req,'x-nimmee-fixture-session')!==session)return forbidden();current();}
  function state(){
    current();const prefs=store.preferences(scope), today=store.today(scope);
    if(prefs.revision!==today.preferenceRevision)throw new Refused(503,'unavailable');
    const labels=today.items.map(item=>item.preview.kind==='generic'?'Notification':titles[item.preview.category]);
    current();return parseState({revision:prefs.revision,settings:prefs.settings,today:{quiet:today.quiet,labels}});
  }
  const server=createServer({maxHeaderSize:4096},(req,res)=>{void(async()=>{
    try{
      if(req.rawHeaders.length>48||header(req,'host')!==hostname)return forbidden();
      const supplied=header(req,'origin');if((supplied!==undefined&&supplied!==origin)||(req.method==='POST'&&supplied!==origin))return forbidden();
      const path=req.url??'',asset=assets.get(path);
      if(req.method==='GET'&&asset){res.writeHead(200,{...security,'Content-Type':asset.type,'Content-Length':Buffer.byteLength(asset.body)}).end(asset.body);return;}
      if(path==='/fixture/preferences'&&req.method==='GET'){authorized(req);json(res,200,state());return;}
      if(path==='/fixture/preferences'&&req.method==='POST'){
        authorized(req);const data=await body(req);let save;
        try{save=parseSave(data);}catch{return invalid();}
        authorized(req);const result=store.setPreferences(scope,save.expectedRevision,save.key,save.settings);
        if(omitBody){omitBody=false;res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':0}).end();return;}
        json(res,200,parseSaved({savedRevision:result.revision,state:state()}));return;
      }
      throw new Refused(404,'unavailable');
    }catch(error){const result=errorResult(error);if(!res.headersSent&&!res.destroyed)json(res,result.status,{code:result.code});}
  })();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
  try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});}
  catch(error){store.close();throw error;}
  const address=server.address();if(!address||typeof address==='string'){server.close();store.close();throw new Error('Fixture unavailable');}
  hostname=`127.0.0.1:${address.port}`;origin=`http://${hostname}`;
  return {url:origin,port:address.port,session,omitNextSaveBody(){omitBody=true;},async close(){if(closed)return;closed=true;try{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}finally{store.close();}}};
}
