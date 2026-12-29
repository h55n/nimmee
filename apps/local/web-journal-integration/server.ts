import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {MAX_COMMAND_BYTES,WireError} from '../../../packages/contracts/v1/wire.ts';
import {FixtureError,errorResult,type FixtureHost} from './host.ts';

const headerLimit=24;
const assets=new Map<string,{body:string;type:string}>();
const moduleType='text/javascript; charset=utf-8';
for(const [route,file,type] of [
  ['/','./index.html','text/html; charset=utf-8'],['/fixture.css','./fixture.css','text/css; charset=utf-8'],['/client.ts','./client.ts',moduleType],
  ['/selection.ts','./selection.ts',moduleType],
  ['/packages/ui/composer/model.ts','../../../packages/ui/composer/model.ts',moduleType],
  ['/packages/ui/composer/view.ts','../../../packages/ui/composer/view.ts',moduleType],
  ['/packages/ui/composer/preview.css','../../../packages/ui/composer/preview.css','text/css; charset=utf-8'],
  ['/packages/ui/needs-you/model.ts','../../../packages/ui/needs-you/model.ts',moduleType],
  ['/packages/ui/needs-you/view.ts','../../../packages/ui/needs-you/view.ts',moduleType],
  ['/packages/ui/needs-you/inbox.css','../../../packages/ui/needs-you/inbox.css','text/css; charset=utf-8'],
  ['/packages/contracts/v1/wire.ts','../../../packages/contracts/v1/wire.ts',moduleType],
  ['/packages/contracts/v1/codec.ts','../../../packages/contracts/v1/codec.ts',moduleType],
] as const){
  const source=readFileSync(new URL(file,import.meta.url),'utf8');
  assets.set(route,{type,body:file.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});
}
const historyAssets=new Map<string,{file:string;type:string}>([
  ['/workspace.ts',{file:'./workspace.ts',type:moduleType}],
  ['/packages/ui/host-workspace/directory.ts',{file:'../../../packages/ui/host-workspace/directory.ts',type:moduleType}],
  ['/packages/ui/host-workspace/model.ts',{file:'../../../packages/ui/host-workspace/model.ts',type:moduleType}],
  ['/packages/ui/host-workspace/view.ts',{file:'../../../packages/ui/host-workspace/view.ts',type:moduleType}],
  ['/packages/ui/host-workspace/workspace.css',{file:'../../../packages/ui/host-workspace/workspace.css',type:'text/css; charset=utf-8'}]
]);
function fixtureAsset(path:string){
  const existing=assets.get(path);if(existing)return existing;
  const descriptor=historyAssets.get(path);if(!descriptor)return undefined;
  const source=readFileSync(new URL(descriptor.file,import.meta.url),'utf8');
  const asset={type:descriptor.type,body:descriptor.file.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source};
  assets.set(path,asset);return asset;
}
const security={
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
function header(req:IncomingMessage,key:string):string|undefined{
  const values=req.headersDistinct[key];if(values===undefined)return undefined;if(values.length!==1)throw new FixtureError('invalid_input',422);return values[0];
}
function json(res:ServerResponse,status:number,value:unknown,version?:string){
  const data=JSON.stringify(value);res.writeHead(status,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(data),...(version===undefined?{}:{ETag:`"${version}"`})}).end(data);
}
function bytes(req:IncomingMessage):Promise<Uint8Array>{
  const type=header(req,'content-type');if(!type||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(type))throw new FixtureError('unsupported_media_type',415);
  const declared=header(req,'content-length');if(declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)>MAX_COMMAND_BYTES))throw new FixtureError('body_too_large',413);
  return new Promise((resolve,reject)=>{
    let count=0,oversize=false;const chunks:Buffer[]=[];
    req.on('data',(chunk:Buffer)=>{count+=chunk.length;if(count>MAX_COMMAND_BYTES){oversize=true;chunks.length=0;}else if(!oversize)chunks.push(chunk);});
    req.on('end',()=>oversize?reject(new FixtureError('body_too_large',413)):resolve(Buffer.concat(chunks)));
    req.on('aborted',()=>reject(new FixtureError('invalid_input',422)));req.on('error',()=>reject(new FixtureError('invalid_input',422)));
  });
}
const keyOf=(req:IncomingMessage)=>{const key=header(req,'idempotency-key');if(!key)throw new FixtureError('invalid_input',422);return key;};
const versionOf=(req:IncomingMessage)=>{const match=/^"(0|[1-9][0-9]{0,15})"$/.exec(header(req,'if-match')??'');if(!match)throw new FixtureError('invalid_input',422);return match[1];};
const segment='([-A-Za-z0-9_:.]{1,128})';const runPath=new RegExp(`^/fixture/run/${segment}$`),decisionPath=new RegExp(`^/fixture/run/${segment}/approval/${segment}$`);
const pendingPath=new RegExp(`^/fixture/pending/${segment}$`),
  pendingReviewPath=new RegExp(`^/fixture/pending/${segment}/review/([0-9]{1,16})/${segment}/([0-9]{1,16})$`);
const historyPath=new RegExp(`^/fixture/history/${segment}$`),
  historyPagePath=new RegExp(`^/fixture/history/${segment}/page/${segment}$`),
  historyDetailPath=new RegExp(`^/fixture/history/${segment}/page/${segment}/run/${segment}/([0-9]{1,16})$`);
const directoryMessagePath=/^\/fixture\/directory\/([0-9a-f]{64})\/messages(?:\/([0-9a-f]{64}))?$/;
export async function startFixtureServer(fixture:FixtureHost,port=0){
  let hostname='',origin='';
  const server=createServer((req,res)=>{void (async()=>{
    try{
      if(req.rawHeaders.length>2*headerLimit){res.writeHead(431,{...security,Connection:'close'}).end();return;}
      if(header(req,'host')!==hostname)throw new FixtureError('forbidden',403);
      const suppliedOrigin=header(req,'origin');if((suppliedOrigin!==undefined&&suppliedOrigin!==origin)||(req.method==='POST'&&suppliedOrigin!==origin))throw new FixtureError('forbidden',403);
      const path=req.url??'',asset=req.method==='GET'?fixtureAsset(path):undefined;
      if(req.method==='GET'&&asset){res.writeHead(200,{...security,'Content-Type':asset.type,'Content-Length':Buffer.byteLength(asset.body)}).end(asset.body);return;}
      const session=header(req,'x-nimmee-fixture-session');
      const binding=header(req,'x-nimmee-room-binding');
      const guard=()=>fixture.checkBinding(session,binding,true);
      if(path.startsWith('/fixture/')&&path!=='/fixture/context')fixture.checkBinding(session,binding,path!=='/fixture/directory');
      const activation=/^\/fixture\/directory\/([0-9a-f]{64})\/activate$/.exec(path);
      if(activation&&req.method==='POST'){
        const body=await bytes(req);guard();
        if(body.length!==2||body[0]!==123||body[1]!==125)throw new FixtureError('invalid_input',422);
        json(res,200,fixture.activate(session,binding,activation[1]));return;
      }
      if(path==='/fixture/directory'&&req.method==='GET'){json(res,200,fixture.directory(session));return;}
      const directoryMessage=directoryMessagePath.exec(path);
      if(directoryMessage&&req.method==='GET'){json(res,200,fixture.directoryMessages(session,directoryMessage[1],directoryMessage[2]??null));return;}
      if(path==='/fixture/context'&&req.method==='GET'){json(res,200,fixture.context(session));return;}
      if(path==='/fixture/append'&&req.method==='POST'){
        fixture.authorized(session);const key=keyOf(req),body=await bytes(req);guard();const accepted=fixture.append(session,key,body);json(res,202,accepted,accepted.version);return;
      }
      const pending=pendingPath.exec(path);if(pending&&req.method==='GET'){json(res,200,fixture.pending(session,pending[1]));return;}
      const review=pendingReviewPath.exec(path);if(review&&req.method==='GET'){
        const snapshot=await fixture.review(session,review[1],review[2],review[3],review[4]);
        guard();json(res,200,snapshot,snapshot.version);return;
      }
      const history=historyPath.exec(path);if(history&&req.method==='GET'){json(res,200,fixture.history(session,history[1]));return;}
      const historyPage=historyPagePath.exec(path);if(historyPage&&req.method==='GET'){
        json(res,200,fixture.historyPage(session,historyPage[1],historyPage[2]));return;
      }
      const historyDetail=historyDetailPath.exec(path);if(historyDetail&&req.method==='GET'){
        const snapshot=await fixture.historyDetail(session,historyDetail[1],historyDetail[2],historyDetail[3],historyDetail[4]);
        guard();json(res,200,snapshot,snapshot.version);return;
      }
      const run=runPath.exec(path);if(run&&req.method==='GET'){const snapshot=await fixture.read(session,run[1]);guard();json(res,200,snapshot,snapshot.version);return;}
      const decision=decisionPath.exec(path);if(decision&&req.method==='POST'){
        fixture.authorized(session);const key=keyOf(req),version=versionOf(req),body=await bytes(req);guard();const result=fixture.decide(session,decision[1],decision[2],key,version,body);json(res,200,result,result.version);return;
      }
      throw new FixtureError('not_found',404);
    }catch(error){const result=error instanceof WireError?{status:error.status,code:error.code}:errorResult(error);if(!res.headersSent&&!res.destroyed)json(res,result.status,{code:result.code});}
  })();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=headerLimit+1;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  const address=server.address();if(!address||typeof address==='string'){server.close();throw new FixtureError('unavailable',503);}
  hostname=`127.0.0.1:${address.port}`;origin=`http://${hostname}`;
  return {port:address.port,close:()=>new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();})};
}
