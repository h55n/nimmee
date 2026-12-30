import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer,request,type ClientRequest,type IncomingMessage} from 'node:http';
import type {Socket} from 'node:net';
import {performance} from 'node:perf_hooks';
import {test} from 'node:test';
import {describeIntent,prepareRequest} from '../telegram-send-request/request.ts';
import {observeSendAcknowledgement,type Acknowledgement} from './response.ts';

const loopback='127.0.0.1',path='/fixture/sendMessage',media='application/json; charset=utf-8';
const maxRequest=32768,maxResponse=65536,maxChunks=4096;
const baseScope={workspace:'workspace-fixture',agent:'agent-fixture',run:'run-fixture',actionSlot:'slot-fixture',
  request:'request-fixture',effect:'effect-fixture',installation:'install-fixture',account:'account-fixture',route:'route-fixture',
  requester:'requester-fixture',epoch:'1',routeRevision:'2',grantRevision:'3',policyRevision:'4',authorityRevision:'5',
  provider:'telegram',chatType:'private',chatId:'4503599627370495',topicMode:'none',topicId:null as string|null};
const sha=(value:Buffer)=>createHash('sha256').update(value).digest('hex');
const user='Synthetic λ message 🙂\nSecond line';
function scenario(target:Partial<typeof baseScope>={},silent=true){
  const route={scope:{...baseScope,...target},observedAtMs:1000,expiresAtMs:7000};
  const described=describeIntent(route,user,silent);
  if(described.kind!=='described')throw Error('Synthetic intent unavailable');
  const approval={decision:'approve_once',approvalId:'approval-fixture',approvalRevision:'6',approver:route.scope.requester,
    scope:route.scope,bodyDigest:described.bodyDigest,intentDigest:described.intentDigest,approvedAtMs:800,expiresAtMs:6500};
  const authority={operation:'telegram.sendMessage.prepare',approvalState:'approved_unconsumed',grantState:'active',approvalId:approval.approvalId,
    approvalRevision:approval.approvalRevision,approver:approval.approver,scope:route.scope,bodyDigest:approval.bodyDigest,
    intentDigest:approval.intentDigest,approvalApprovedAtMs:approval.approvedAtMs,approvalExpiresAtMs:approval.expiresAtMs,
    routeObservedAtMs:route.observedAtMs,routeExpiresAtMs:route.expiresAtMs,grantExpiresAtMs:6600,observedAtMs:1200,expiresAtMs:6800};
  return {route,user,silent,approval,authority,clock:{previousMs:900,nowMs:1500}};
}
type Scenario=ReturnType<typeof scenario>;
const bytes=(value:unknown)=>Buffer.from(JSON.stringify(value),'utf8');
function message(s:Scenario){
  const scope=s.route.scope;
  return {message_id:147,date:1790000000,chat:{id:Number(scope.chatId),type:scope.chatType,...(scope.topicId===null?{}:{is_forum:true})},
    ...(scope.topicId===null?{}:{is_topic_message:true,message_thread_id:Number(scope.topicId)}),
    from:{id:4000000000001,is_bot:true,first_name:'Synthetic bot'},text:s.user,link_preview_options:{is_disabled:true}};
}
const response=(s:Scenario)=>bytes({ok:true,result:message(s)});
function slices(bytes:Buffer):Buffer[]{
  const cr=bytes.indexOf(Buffer.from('\r\n')),scalar=bytes.indexOf(Buffer.from('🙂'));
  const offsets=[...new Set([0,cr>=0?cr+1:0,scalar>=0?scalar+1:0,scalar>=0?scalar+3:0,bytes.length])]
    .filter(n=>n>=0&&n<=bytes.length).sort((a,b)=>a-b);
  return offsets.slice(1).map((end,i)=>bytes.subarray(offsets[i],end));
}
type Plan={bytes:Buffer,status?:number,contentType?:string,encoding?:string,mode?:'complete'|'incomplete'|'hold'|'drop';duplicateType?:boolean;overflowHeaders?:boolean;transferEncoding?:string|string[];contentLength?:string|string[];
  trailerDeclaration?:string;trailer?:Record<string,string>;closeDelimited?:boolean};
type Capture={requests:number,completeBodies:number,exactBodies:number,requestBytes:number,serverWrites:number};
type Fixture={scenario:Scenario;port:number,capture:Capture,disconnect:()=>void,advance:(receivedBytes:number)=>void};
const codeOf=(error:unknown)=>error instanceof Error&&'code' in error&&(error.code==='EPERM'||error.code==='EACCES')?error.code:'other';
async function withFixture<T>(plan:Plan,scenario:Scenario,action:(fixture:Fixture)=>Promise<T>):Promise<T>{
  const scope=scenario.route.scope,expectedBody=Buffer.from(JSON.stringify({chat_id:Number(scope.chatId),
    ...(scope.topicId===null?{}:{message_thread_id:Number(scope.topicId)}),text:scenario.user,
    link_preview_options:{is_disabled:true},disable_notification:scenario.silent}),'utf8');
  const expectedHash=sha(expectedBody);
  const capture:Capture={requests:0,completeBodies:0,exactBodies:0,requestBytes:0,serverWrites:0};
  const sockets=new Set<Socket>();let active:Socket|undefined;let advance:((receivedBytes:number)=>void)|undefined;
  let port=0;
  const server=createServer({maxHeaderSize:8192,requestTimeout:6000,headersTimeout:6000},(req,res)=>{
    capture.requests++;active=req.socket;
    req.on('error',()=>{res.destroy();});
    res.on('error',()=>{res.destroy();});
    const chunks:Buffer[]=[];let size=0;
    req.on('data',(chunk:Buffer)=>{
      if(!Buffer.isBuffer(chunk)||size+chunk.length>maxRequest){req.destroy();return;}
      size+=chunk.length;chunks.push(chunk);
    });
    req.on('end',()=>{
      if(!req.complete){res.destroy();return;}
      capture.completeBodies++;capture.requestBytes+=size;
      const actual=Buffer.concat(chunks,size);
      if(req.rawHeaders.length>48||capture.requests!==1||req.method!=='POST'||req.url!==path||req.headers.host!==loopback+':'+port||
        req.headers['content-type']!=='application/json'||req.headers['content-length']!==String(expectedBody.length)||
        req.headers.connection!=='close'||req.headers.authorization!==undefined||req.headers.cookie!==undefined||
        req.headers['proxy-authorization']!==undefined||!actual.equals(expectedBody)||sha(actual)!==expectedHash){
        res.writeHead(400,{'connection':'close'});res.end();return;
      }
      capture.exactBodies++;
      if(plan.mode==='drop'){req.socket.destroy();return;}
      const headers:Record<string,string|string[]>={'content-type':plan.contentType??media,'connection':'close'};
      if(plan.encoding!==undefined)headers['content-encoding']=plan.encoding;
      if(plan.duplicateType)headers['content-type']=[media,media];
      if(plan.overflowHeaders)for(let i=0;i<30;i++)headers['x-fixture-'+i]='synthetic';
      if(plan.status===302)headers.location=path;
      if(plan.transferEncoding!==undefined)headers['transfer-encoding']=plan.transferEncoding;
      if(plan.contentLength!==undefined)headers['content-length']=plan.contentLength;
      if(plan.trailerDeclaration!==undefined)headers.trailer=plan.trailerDeclaration;
      if(plan.closeDelimited)res.useChunkedEncodingByDefault=false;
      if(plan.mode==='incomplete'||plan.mode==='hold')headers['content-length']=String(plan.bytes.length+1);
      res.writeHead(plan.status??200,headers);
      const pieces=slices(plan.bytes);let next=0,sent=0;
      advance=(receivedBytes:number)=>{
        if(receivedBytes<sent||res.destroyed)return;
        if(next>=pieces.length){
          advance=undefined;
          if(plan.mode!=='incomplete'&&plan.mode!=='hold'){
            if(plan.trailer!==undefined)res.addTrailers(plan.trailer);
            res.end();
          }
          return;
        }
        const piece=pieces[next++];sent+=piece.length;capture.serverWrites++;res.write(piece);
      };
      advance(0);
    });
  });
  server.maxRequestsPerSocket=1;server.maxHeadersCount=0;
  server.on('connection',socket=>{
    sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));
  });
  server.on('clientError',(_error,socket)=>socket.destroy());
  try{
    await new Promise<void>((resolve,reject)=>{
      const failed=(error:Error)=>reject(new Error('Loopback fixture unavailable: '+codeOf(error)));
      server.once('error',failed);
      server.listen(0,loopback,()=>{
        server.off('error',failed);
        resolve();
      });
    });
    const address=server.address();
    assert.ok(address&&typeof address==='object'&&address.address===loopback&&address.port>0);
    port=address.port;
    return await action({scenario,port,capture,disconnect:()=>active?.destroy(),advance:receivedBytes=>advance?.(receivedBytes)});
  }finally{
    if(server.listening){
      await new Promise<void>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('Fixture close deadline')),3000);
        server.close(error=>{clearTimeout(timer);if(error)reject(new Error('Fixture close failed'));else resolve();});
        for(const socket of sockets)socket.destroy();
      });
    }else for(const socket of sockets)socket.destroy();
  }
}
type WireEvidence={observation:Acknowledgement|Readonly<{kind:'prepare_denied'}>;receivedBytes:number;receivedChunks:number;completeHttp:boolean};
type Options={route?:unknown;user?:unknown;silent?:unknown;approval?:unknown;authority?:unknown;clock?:unknown;deadlineMs?:number;
  faultAfterBytes?:{kind:'disconnect'|'cancel';count:number}};
function wire(fixture:Fixture,options:Options={}):Promise<WireEvidence>{
  const input={...fixture.scenario,...options};
  const prepared=prepareRequest(input.route,input.user,input.silent,input.approval,input.authority,input.clock);
  if(prepared.kind!=='prepared')return Promise.resolve({observation:{kind:'prepare_denied'},receivedBytes:0,receivedChunks:0,completeHttp:false});
  const body=Buffer.from(prepared.bodyJson,'utf8');
  const unknown=Object.freeze({kind:'unknown'} as const);
  if(body.length>maxRequest||sha(body)!==prepared.bodyDigest)return Promise.resolve({observation:unknown,receivedBytes:0,receivedChunks:0,completeHttp:false});
  const scope=prepared.scope,expected=Object.freeze({chatType:scope.chatType,chatId:scope.chatId,topicMode:scope.topicMode,
    topicId:scope.topicId,text:JSON.parse(prepared.bodyJson).text});
  return new Promise<WireEvidence>(resolve=>{
    let client:ClientRequest|undefined,response:IncomingMessage|undefined,done=false,faultTriggered=false;
    let receivedBytes=0,receivedChunks=0;
    const chunks:Buffer[]=[];
    const deadlineMs=options.deadlineMs??5000,started=performance.now();
    function finish(observation:WireEvidence['observation'],completeHttp:boolean){
      if(done)return;
      done=true;clearTimeout(timer);chunks.length=0;
      resolve({observation,receivedBytes,receivedChunks,completeHttp});
    }
    function stop(){
      if(done)return;
      finish(unknown,false);response?.destroy();client?.destroy();
    }
    function expired(){if(performance.now()-started>=deadlineMs){stop();return true;}return false;}
    const timer=setTimeout(stop,deadlineMs);
    try{
      client=request({hostname:loopback,port:fixture.port,path,method:'POST',agent:false,maxHeaderSize:8192,
        headers:{'content-type':'application/json','content-length':String(body.length),connection:'close'}},res=>{
        response=res;
        res.on('error',stop);res.on('aborted',stop);res.on('close',()=>{if(!done)stop();});
        if(done){res.destroy();return;}
        if(expired())return;
        const status=res.statusCode,types=res.headersDistinct['content-type'],encodings=res.headersDistinct['content-encoding'];
        if(res.rawHeaders.length>48||status===undefined||status!==200&&(status<400||status>599)||types?.length!==1||
          !['application/json',media].includes(types[0])||(encodings!==undefined&&(encodings.length!==1||encodings[0]!=='identity'))){stop();return;}
        const transfer=res.headersDistinct['transfer-encoding'],lengths=res.headersDistinct['content-length'];
        if(res.headersDistinct.trailer!==undefined){stop();return;}
        let declaredLength:number|null=null;
        if(transfer!==undefined){
          if(lengths!==undefined||transfer.length!==1||transfer[0]!=='chunked'){stop();return;}
        }else{
          if(lengths?.length!==1||!/^(?:0|[1-9][0-9]{0,5})(?![\s\S])/.test(lengths[0])||Number(lengths[0])>maxResponse){stop();return;}
          declaredLength=Number(lengths[0]);
        }
        res.on('data',(chunk:Buffer)=>{
          if(done||expired())return;
          receivedChunks++;
          if(!Buffer.isBuffer(chunk)||receivedChunks>maxChunks||receivedBytes+chunk.length>maxResponse){stop();return;}
          receivedBytes+=chunk.length;chunks.push(chunk);
          const fault=options.faultAfterBytes;
          if(!faultTriggered&&fault&&receivedBytes>=fault.count){
            faultTriggered=true;if(fault.kind==='cancel')stop();else fixture.disconnect();
          }else fixture.advance(receivedBytes);
        });
        res.on('end',()=>{
          if(done||expired())return;
          if(!res.complete||!res.readableEnded||!client?.writableFinished||res.rawTrailers.length!==0||
            (declaredLength!==null&&receivedBytes!==declaredLength)){stop();return;}
          const observed=observeSendAcknowledgement(expected,Buffer.concat(chunks,receivedBytes));
          finish(status===200||observed.kind==='provider_rejected'?observed:unknown,true);
        });
      });
      client.maxHeadersCount=0;
      client.on('error',stop);client.on('close',()=>{if(!done&&response===undefined)stop();});
      client.on('socket',socket=>{
        const send=()=>{
          if(done||expired())return;
          if(socket.remoteAddress!==loopback||socket.remotePort!==fixture.port){stop();return;}
          client?.end(body);
        };
        if(socket.connecting)socket.once('connect',send);else send();
      });
    }catch{stop();}
  });
}
function exactCapture(f:Fixture){
  const scope=f.scenario.route.scope,expectedLength=Buffer.byteLength(JSON.stringify({chat_id:Number(scope.chatId),
    ...(scope.topicId===null?{}:{message_thread_id:Number(scope.topicId)}),text:f.scenario.user,
    link_preview_options:{is_disabled:true},disable_notification:f.scenario.silent}),'utf8');
  assert.equal(f.capture.requests,1);assert.equal(f.capture.completeBodies,1);assert.equal(f.capture.exactBodies,1);
  assert.equal(f.capture.requestBytes,expectedLength);
}
const opaque=(r:WireEvidence,kind='unknown')=>assert.deepEqual(r.observation,{kind});
test('one real POST per prepared private/group/forum exact body, actual multi-fragment reply and clean HTTP completion',async()=>{
  for(const s of [scenario(),scenario({chatType:'group',chatId:'-4503599627370495'},false),
    scenario({chatType:'supergroup',chatId:'-1234567890123',topicMode:'forum_topic',topicId:'2147483647'},false)]){
    const payload=response(s);
    await withFixture({bytes:payload},s,async f=>{
      const r=await wire(f);exactCapture(f);
      assert.equal(r.completeHttp,true);assert.equal(r.receivedBytes,payload.length);
      assert.ok(f.capture.serverWrites>1);assert.ok(r.receivedChunks>1);
      assert.deepEqual(r.observation,{kind:'observed',messageId:'147'});
    });
  }
});
test('changed text/body/recipient/topic/route/authority, consumed or stale approval and clock deny before any real POST',async()=>{
  const s=scenario();
  await withFixture({bytes:response(s)},s,async f=>{
    for(const overrides of [
      {user:s.user+' modified'},{silent:false},{route:{...s.route,scope:{...s.route.scope,chatId:'123456'}}},
      {route:{...s.route,scope:{...s.route.scope,chatType:'supergroup',chatId:'-123456',topicMode:'forum_topic',topicId:'2'}}},
      {route:{...s.route,scope:{...s.route.scope,routeRevision:'9'}}},{route:{...s.route,scope:{...s.route.scope,account:'changed'}}},
      {authority:{...s.authority,approvalState:'consumed'}},{authority:{...s.authority,grantState:'revoked'}},
      {authority:{...s.authority,scope:{...s.route.scope,authorityRevision:'6'}}},
      {approval:{...s.approval,decision:'deny'}},{approval:{...s.approval,bodyDigest:'a'.repeat(64)}},
      {clock:{previousMs:900,nowMs:6000}},{clock:{previousMs:1100,nowMs:1500}},{route:null},{user:''},{approval:null},
    ]){
      const r=await wire(f,overrides);opaque(r,'prepare_denied');assert.equal(r.receivedBytes,0);assert.equal(r.completeHttp,false);
    }
    assert.equal(f.capture.requests,0);assert.equal(f.capture.completeBodies,0);assert.equal(f.capture.exactBodies,0);
  });
});
test('actual syntactically complete wrong chat/topic/text/id, zero ID, duplicate JSON and invalid UTF8 remain unknown',async()=>{
  const s=scenario({chatType:'supergroup',chatId:'-1234567890123',topicMode:'forum_topic',topicId:'37'}),m=message(s);
  for(const payload of [
    bytes({ok:true,result:{...m,chat:{...m.chat,id:-1234567890124}}}),
    bytes({ok:true,result:{...m,chat:{...m.chat,type:'group'}}}),
    bytes({ok:true,result:{...m,message_thread_id:38}}),
    bytes({ok:true,result:{...m,message_thread_id:undefined,is_topic_message:undefined}}),
    bytes({ok:true,result:{...m,message_id:0}}),
    bytes({ok:true,result:{...m,message_id:2147483648}}),
    bytes({ok:true,result:{...m,text:s.user+' different'}}),
    Buffer.from(response(s).toString('utf8').replace('"message_id":147','"message_id":147,"message_id":148')),
    Buffer.from([123,0xff,125]),Buffer.from('{"ok":'),
  ])await withFixture({bytes:payload},s,async f=>{
    const r=await wire(f);opaque(r);assert.equal(r.completeHttp,true);exactCapture(f);
  });
});
test('documented HTTP Bot API error envelope never exposes retry, migration, provider description or a receipt',async()=>{
  const s=scenario();
  for(const plan of [
    {status:400,bytes:bytes({ok:false,error_code:400,description:'SYNTHETIC_MIGRATION',parameters:{migrate_to_chat_id:-123456}})},
    {status:429,bytes:bytes({ok:false,error_code:429,description:'SYNTHETIC_LIMIT',parameters:{retry_after:10}})},
    {status:200,bytes:bytes({ok:false,error_code:400,description:'SYNTHETIC_ERROR'})},
  ])await withFixture(plan,s,async f=>{
    const r=await wire(f);opaque(r,'provider_rejected');assert.equal(r.completeHttp,true);exactCapture(f);
  });
});
test('actual HTTP unexpected status, redirect, type/duplicate type, header overflow, encoding and bound are never acknowledgements or retries',async()=>{
  const s=scenario(),payload=response(s);
  for(const plan of [{bytes:payload,status:302},{bytes:payload,status:503},{bytes:payload,contentType:'text/html'},
    {bytes:payload,duplicateType:true},{bytes:payload,overflowHeaders:true},{bytes:payload,contentType:'application/json; charset=iso-8859-1'},
    {bytes:payload,encoding:'gzip'},{bytes:Buffer.alloc(maxResponse+1,32)}]){
    await withFixture(plan,s,async f=>{opaque(await wire(f));exactCapture(f);});
  }
});
test('framing rejects an actual unsupported transfer coding even when its bytes decode as valid JSON',async()=>{
  const s=scenario(),payload=response(s);
  await withFixture({bytes:payload,transferEncoding:'gzip, chunked'},s,async f=>{opaque(await wire(f));exactCapture(f);});
});
test('framing rejects an actual declared trailer even if otherwise successful JSON is sent',async()=>{
  const s=scenario(),payload=response(s);
  await withFixture({bytes:payload,trailerDeclaration:'x-fixture'},s,async f=>{opaque(await wire(f));exactCapture(f);});
  await withFixture({bytes:payload,trailerDeclaration:'x-fixture',trailer:{'x-fixture':'synthetic'}},s,async f=>{opaque(await wire(f));exactCapture(f);});
});
test('framing rejects an actual undeclared conflicting trailer after otherwise valid JSON',async()=>{
  const s=scenario(),payload=response(s);
  await withFixture({bytes:payload,trailer:{'content-type':'text/html'}},s,async f=>{opaque(await wire(f));exactCapture(f);});
});
test('framing admits one exact chunked or content-length response, rejects ambiguity, invalid length and close delimiting',async()=>{
  const s=scenario(),payload=response(s),length=String(payload.length);
  for(const plan of [{bytes:payload,transferEncoding:'chunked'},{bytes:payload,contentLength:length}]){
    await withFixture(plan,s,async f=>{
      const r=await wire(f);assert.deepEqual(r.observation,{kind:'observed',messageId:'147'});
      assert.equal(r.completeHttp,true);assert.equal(r.receivedBytes,payload.length);exactCapture(f);
    });
  }
  for(const plan of [{bytes:payload,closeDelimited:true},{bytes:payload,contentLength:'0'+length},
    {bytes:payload,transferEncoding:['chunked','chunked']},{bytes:payload,contentLength:[length,length]},
    {bytes:payload,transferEncoding:'chunked',contentLength:length}]){
    await withFixture(plan,s,async f=>{opaque(await wire(f));exactCapture(f);});
  }
});
test('lost reply after exact POST, full valid body before broken HTTP EOF, cancellation and deadline stay unknown without reposting',async()=>{
  const s=scenario(),payload=response(s);
  await withFixture({bytes:payload,mode:'drop'},s,async f=>{
    const r=await wire(f);opaque(r);assert.equal(r.receivedBytes,0);assert.equal(r.completeHttp,false);exactCapture(f);
  });
  await withFixture({bytes:payload,mode:'incomplete'},s,async f=>{
    const r=await wire(f,{faultAfterBytes:{kind:'disconnect',count:payload.length}});
    opaque(r);assert.equal(r.receivedBytes,payload.length);assert.equal(r.completeHttp,false);exactCapture(f);
  });
  await withFixture({bytes:payload,mode:'hold'},s,async f=>{
    const r=await wire(f,{faultAfterBytes:{kind:'cancel',count:payload.length}});
    opaque(r);assert.equal(r.receivedBytes,payload.length);assert.equal(r.completeHttp,false);exactCapture(f);
  });
  await withFixture({bytes:payload,mode:'hold'},s,async f=>{
    const r=await wire(f,{deadlineMs:1000});opaque(r);assert.equal(r.completeHttp,false);exactCapture(f);
  });
});
