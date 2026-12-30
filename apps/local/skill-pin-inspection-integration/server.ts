import {randomBytes,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {types} from 'node:util';
import ts from 'typescript';
import {inspectPinnedSkill,type SkillPinInspectionBinding,type SkillPinInspectionRequest} from '../skill-pin-inspection/index.ts';
import type {SkillRegistry} from '../skill-registry/registry.ts';
import {INSPECTION_PATH,RESPONSE_LIMIT,SESSION_HEADER,parseInspectionView} from './shape.ts';

export type FixtureParent=Readonly<{
  registry:SkillRegistry;
  selection:SkillPinInspectionBinding;
  currentProof:(request:SkillPinInspectionRequest)=>unknown;
}>;

const SHELL='/';
const sessionTag='<meta name="nimmee-fixture-session" content="">';
const assets=new Map<string,{type:string;body:string}>();
for(const [route,file,type] of [
  [SHELL,'preview.html','text/html; charset=utf-8'],
  ['/preview.css','preview.css','text/css; charset=utf-8'],
  ['/panel.ts','panel.ts','text/javascript; charset=utf-8'],
  ['/shape.ts','shape.ts','text/javascript; charset=utf-8'],
] as const){
  const source=readFileSync(new URL(file,import.meta.url),'utf8');
  const body=file.endsWith('.ts')?ts.transpileModule(source,{
    compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023},
  }).outputText:source;
  assets.set(route,{type,body});
}

const headers={
  'Cache-Control':'no-store',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Cross-Origin-Resource-Policy':'same-origin',
  'X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY',
  'Referrer-Policy':'no-referrer',
  'Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
function response(res:ServerResponse,status:number,type:string,body:string){
  res.writeHead(status,{...headers,'Content-Type':type,'Content-Length':Buffer.byteLength(body)}).end(body);
}
const json=(res:ServerResponse,status:number,body:string)=>response(res,status,'application/json; charset=utf-8',body);
const unavailable=(res:ServerResponse,status:number)=>json(res,status,'{"code":"unavailable"}');
function uniqueHeader(req:IncomingMessage,key:string):string|undefined{
  const values=req.headersDistinct[key];
  if(values!==undefined&&values.length!==1)throw new Error('Fixture unavailable');
  return values?.[0];
}

export async function startInspectionFixture(parent:FixtureParent){
  const {registry,selection,currentProof}=parent;
  if(!selection||typeof selection!=='object'||types.isProxy(selection)||!Object.isFrozen(selection)||
    typeof currentProof!=='function'||types.isProxy(currentProof))throw new Error('Fixture unavailable');
  const generated=randomBytes(32),session=generated.toString('hex');
  let hostname='',origin='',closed=false;
  function admitted(req:IncomingMessage){
    const supplied=uniqueHeader(req,SESSION_HEADER);
    return typeof supplied==='string'&&supplied.length===64&&!/[^0-9a-f]/u.test(supplied)&&timingSafeEqual(generated,Buffer.from(supplied,'hex'));
  }
  const server=createServer({maxHeaderSize:4096},(req,res)=>{
    try{
      const incomingOrigin=uniqueHeader(req,'origin'),site=uniqueHeader(req,'sec-fetch-site');
      if(closed||uniqueHeader(req,'host')!==hostname||req.socket.remoteAddress!=='127.0.0.1'||
        (incomingOrigin!==undefined&&incomingOrigin!==origin)||
        (site!==undefined&&site!=='same-origin'&&site!=='none'))return unavailable(res,403);
      if(req.method!=='GET'||req.headersDistinct['content-length']!==undefined||req.headersDistinct['transfer-encoding']!==undefined)return unavailable(res,404);
      const path=req.url??'',asset=assets.get(path);
      if(path===SHELL||path===INSPECTION_PATH){
        if(!admitted(req))return unavailable(res,403);
      }
      if(asset){
        const body=path===SHELL?asset.body.replace(sessionTag,`<meta name="nimmee-fixture-session" content="${session}">`):asset.body;
        return response(res,200,asset.type,body);
      }
      if(path!==INSPECTION_PATH)return unavailable(res,404);
      const inspected=inspectPinnedSkill(registry,selection,currentProof);
      const display=parseInspectionView({
        pinRevision:inspected.pin.revision,enabled:inspected.pin.enabled,title:inspected.document.title,
        markdown:inspected.document.markdown,declaredTools:inspected.document.declaredTools,
      });
      const body=JSON.stringify(display);
      if(Buffer.byteLength(body)>RESPONSE_LIMIT)return unavailable(res,403);
      return json(res,200,body);
    }catch{
      if(!res.headersSent&&!res.destroyed)unavailable(res,403);
    }
  });
  server.requestTimeout=5000;
  server.headersTimeout=5000;
  server.keepAliveTimeout=500;
  await new Promise<void>((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});
  });
  const address=server.address();
  if(!address||typeof address==='string'){server.close();throw new Error('Fixture unavailable');}
  hostname=`127.0.0.1:${address.port}`;
  origin=`http://${hostname}`;
  let closing:Promise<void>|undefined;
  return Object.freeze({
    url:origin,port:address.port,session,
    close(){
      if(!closing){
        closed=true;
        generated.fill(0);
        closing=new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});
      }
      return closing;
    },
  });
}
