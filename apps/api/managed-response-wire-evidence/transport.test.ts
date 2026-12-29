import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer,request,type ClientRequest,type IncomingMessage,type ServerResponse} from 'node:http';
import type {Socket} from 'node:net';
import {performance} from 'node:perf_hooks';
import {test} from 'node:test';
import {describeIntent,prepareRequest} from '../managed-response-request/request.ts';
import {createResponseStream,type StreamResult} from '../managed-response-stream/decoder.ts';

const loopback='127.0.0.1',path='/fixture/responses',media='text/event-stream; charset=utf-8';
const maxRequest=65536,maxResponse=65536,maxChunks=4096;
const scope={workspace:'fixture-workspace',epoch:'1',run:'fixture-run',step:'fixture-step',attempt:'fixture-attempt',
  request:'fixture-request',route:'fixture-route',provider:'openai',account:'fixture-account',model:'fixture-model',
  bindingRevision:'binding-v1',registryRevision:'registry-v1',priceRevision:'price-v1',authorityRevision:'2'};
const route={scope,maxOutputTokens:16,observedAtMs:1000,expiresAtMs:7000};
const clock={previousMs:900,nowMs:1500};
const developer='Synthetic instruction 作業',user='Synthetic user 🙂\n  literal text';
const output='Fixture 🙂\n作業',responseId='fixture-response-independent',messageId='fixture-message';
const sha=(v:Buffer)=>createHash('sha256').update(v).digest('hex');
const expectedBody=Buffer.from(JSON.stringify({model:'fixture-model',input:[{role:'developer',content:developer},{role:'user',content:user}],
  stream:true,store:false,max_output_tokens:16}),'utf8');
const expectedHash=sha(expectedBody);
function authority(){
  const described=describeIntent(route,user,developer);
  assert.equal(described.kind,'described');
  assert.equal(described.bodyDigest,expectedHash);
  return {operation:'managed.responses.prepare',scope,bodyDigest:expectedHash,intentDigest:described.intentDigest,
    routeObservedAtMs:route.observedAtMs,routeExpiresAtMs:route.expiresAtMs,observedAtMs:1200,expiresAtMs:6500};
}
const part=(text:string)=>({type:'output_text',text,annotations:[],logprobs:[]});
const item=(status:string,content:unknown[])=>({type:'message',role:'assistant',id:messageId,status,content});
type Event=Record<string,unknown>;
function streamEvents(model=scope.model,id=responseId,outputTokens=3):Event[]{
  const response=(status:string,items:unknown[],usage:unknown=null)=>({object:'response',id,model,status,output:items,
    usage,error:null,incomplete_details:null,tools:[],reasoning:{effort:null,summary:null},text:{format:{type:'text'}}});
  const location={item_id:messageId,output_index:0,content_index:0};
  const usage={input_tokens:4,output_tokens:outputTokens,total_tokens:4+outputTokens,
    input_tokens_details:{cached_tokens:2},output_tokens_details:{reasoning_tokens:0}};
  return [
    {type:'response.created',response:response('in_progress',[])},
    {type:'response.output_item.added',output_index:0,item:item('in_progress',[])},
    {type:'response.content_part.added',...location,part:part('')},
    {type:'response.output_text.delta',...location,delta:'Fixture 🙂',logprobs:[]},
    {type:'response.output_text.delta',...location,delta:'\n作業',logprobs:[]},
    {type:'response.output_text.done',...location,text:output,logprobs:[]},
    {type:'response.content_part.done',...location,part:part(output)},
    {type:'response.output_item.done',output_index:0,item:item('completed',[part(output)])},
    {type:'response.completed',response:response('completed',[item('completed',[part(output)])],usage)}
  ].map((event,sequence_number)=>({...event,sequence_number}));
}
function sse(events=streamEvents()):Buffer{
  return Buffer.from(events.map(event=>'event: '+event.type+'\r\ndata: '+JSON.stringify(event)+'\r\n\r\n').join(''),'utf8');
}
function slices(bytes:Buffer):Buffer[]{
  const cr=bytes.indexOf(Buffer.from('\r\n')),scalar=bytes.indexOf(Buffer.from('🙂'));
  const offsets=[...new Set([0,cr>=0?cr+1:0,scalar>=0?scalar+1:0,scalar>=0?scalar+3:0,bytes.length])]
    .filter(n=>n>=0&&n<=bytes.length).sort((a,b)=>a-b);
  return offsets.slice(1).map((end,i)=>bytes.subarray(offsets[i],end));
}
type Plan={bytes:Buffer,status?:number,contentType?:string,encoding?:string,mode?:'complete'|'incomplete'|'hold'};
type Capture={requests:number,completeBodies:number,exactBodies:number,requestBytes:number,serverWrites:number};
type Fixture={port:number,capture:Capture,disconnect:()=>void};
const codeOf=(error:unknown)=>error instanceof Error&&'code' in error&&(error.code==='EPERM'||error.code==='EACCES')?error.code:'other';
async function withFixture<T>(plan:Plan,action:(fixture:Fixture)=>Promise<T>):Promise<T>{
  const capture:Capture={requests:0,completeBodies:0,exactBodies:0,requestBytes:0,serverWrites:0};
  const sockets=new Set<Socket>();let active:Socket|undefined;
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
      if(capture.requests!==1||req.method!=='POST'||req.url!==path||req.headers.host!==loopback+':'+port||
        req.headers['content-type']!=='application/json'||req.headers['content-length']!==String(expectedBody.length)||
        req.headers.connection!=='close'||req.headers.authorization!==undefined||req.headers.cookie!==undefined||
        req.headers['proxy-authorization']!==undefined||!actual.equals(expectedBody)||sha(actual)!==expectedHash){
        res.writeHead(400,{'connection':'close'});res.end();return;
      }
      capture.exactBodies++;
      const headers:Record<string,string>={'content-type':plan.contentType??media,'connection':'close'};
      if(plan.encoding!==undefined)headers['content-encoding']=plan.encoding;
      if(plan.status===302)headers.location=path;
      if(plan.mode==='incomplete'||plan.mode==='hold')headers['content-length']=String(plan.bytes.length+1);
      res.writeHead(plan.status??200,headers);
      for(const piece of slices(plan.bytes)){capture.serverWrites++;res.write(piece);}
      if(plan.mode!=='incomplete'&&plan.mode!=='hold')res.end();
    });
  });
  server.maxRequestsPerSocket=1;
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
    return await action({port,capture,disconnect:()=>active?.destroy()});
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
type WireFailure={kind:'prepare_denied'|'http_rejected'|'protocol_rejected'|'transport_interrupted'|'deadline'|'cancelled'|'wire_bound'|'usage_over_cap'};
type WireEvidence={observation:StreamResult|WireFailure,receivedBytes:number,receivedChunks:number,completeHttp:boolean};
type Options={route?:unknown,authority?:unknown,clock?:unknown,deadlineMs?:number,
  faultAfterBytes?:{kind:'disconnect'|'cancel',count:number}};
function wire(fixture:Fixture,options:Options={}):Promise<WireEvidence>{
  const prepared=prepareRequest(options.route??route,user,developer,options.authority??authority(),options.clock??clock);
  if(prepared.kind!=='prepared')return Promise.resolve({observation:{kind:'prepare_denied'},receivedBytes:0,receivedChunks:0,completeHttp:false});
  const body=Buffer.from(prepared.bodyJson,'utf8');
  if(body.length>maxRequest||sha(body)!==prepared.bodyDigest)return Promise.resolve({
    observation:{kind:'wire_bound'},receivedBytes:0,receivedChunks:0,completeHttp:false});
  const decoder=createResponseStream(prepared.scope.model,responseId);
  return new Promise<WireEvidence>(resolve=>{
    let client:ClientRequest|undefined,response:IncomingMessage|undefined,done=false,faultTriggered=false;
    let receivedBytes=0,receivedChunks=0;
    const deadlineMs=options.deadlineMs??5000,started=performance.now();
    function finish(observation:StreamResult|WireFailure,completeHttp:boolean){
      if(done)return;
      done=true;clearTimeout(timer);
      resolve({observation,receivedBytes,receivedChunks,completeHttp});
    }
    function stop(kind:WireFailure['kind']){
      if(done)return;
      decoder.cancel();finish({kind},false);response?.destroy();client?.destroy();
    }
    function expired(){if(performance.now()-started>=deadlineMs){stop('deadline');return true;}return false;}
    const timer=setTimeout(()=>stop('deadline'),deadlineMs);
    try{
      client=request({hostname:loopback,port:fixture.port,path,method:'POST',agent:false,
        headers:{'content-type':'application/json','content-length':String(body.length),connection:'close'}},res=>{
        response=res;
        res.on('error',()=>stop('transport_interrupted'));
        res.on('aborted',()=>stop('transport_interrupted'));
        res.on('close',()=>{if(!done)stop('transport_interrupted');});
        if(done){res.destroy();return;}
        if(expired())return;
        const types=res.headersDistinct['content-type'],encodings=res.headersDistinct['content-encoding'];
        if(res.statusCode!==200||types?.length!==1||types[0]!==media||
          (encodings!==undefined&&(encodings.length!==1||encodings[0]!=='identity'))){stop('http_rejected');return;}
        res.on('data',(chunk:Buffer)=>{
          if(done||expired())return;
          receivedChunks++;
          if(!Buffer.isBuffer(chunk)||receivedChunks>maxChunks||receivedBytes+chunk.length>maxResponse){stop('wire_bound');return;}
          receivedBytes+=chunk.length;
          if(!decoder.push(chunk)){stop('protocol_rejected');return;}
          const fault=options.faultAfterBytes;
          if(!faultTriggered&&fault&&receivedBytes>=fault.count){
            faultTriggered=true;
            if(fault.kind==='cancel')stop('cancelled');else fixture.disconnect();
          }
        });
        res.on('end',()=>{
          if(done||expired())return;
          if(!res.complete||!res.readableEnded||!client?.writableFinished){stop('transport_interrupted');return;}
          const result=decoder.finish();
          if(result.kind==='completed'&&result.usage.outputTokens>route.maxOutputTokens){
            finish({kind:'usage_over_cap'},true);return;
          }
          finish(result,true);
        });
      });
      client.on('error',()=>stop('transport_interrupted'));
      client.on('close',()=>{if(!done&&response===undefined)stop('transport_interrupted');});
      client.on('socket',socket=>{
        const send=()=>{
          if(done||expired())return;
          if(socket.remoteAddress!==loopback||socket.remotePort!==fixture.port){stop('transport_interrupted');return;}
          client?.end(body);
        };
        if(socket.connecting)socket.once('connect',send);else send();
      });
    }catch{stop('transport_interrupted');}
  });
}
function exactCapture(capture:Capture){
  assert.equal(capture.requests,1);assert.equal(capture.completeBodies,1);assert.equal(capture.exactBodies,1);
  assert.equal(capture.requestBytes,expectedBody.length);
}
function opaque(result:WireEvidence,kind:string){
  assert.equal(result.observation.kind,kind);
  assert.equal(Object.hasOwn(result.observation,'text'),false);
  assert.equal(Object.hasOwn(result.observation,'usage'),false);
}
test('actual loopback prepared bytes, reviewed roles and complete HTTP SSE terminal observation',async()=>{
  await withFixture({bytes:sse()},async f=>{
    const result=await wire(f);
    exactCapture(f.capture);
    assert.ok(f.capture.serverWrites>1);
    assert.ok(result.receivedChunks>0);
    assert.equal(result.receivedBytes,sse().length);
    assert.equal(result.completeHttp,true);
    assert.deepEqual(result.observation,{kind:'completed',text:output,usage:{inputTokens:4,outputTokens:3,totalTokens:7,
      cachedInputTokens:2,cacheWriteTokens:null}});
  });
});
test('denied changed route, intent and stale current observation yield zero actual POSTs',async()=>{
  await withFixture({bytes:sse()},async f=>{
    for(const options of [{route:{...route,scope:{...scope,account:'changed-fixture'}}},
      {authority:{...authority(),intentDigest:'a'.repeat(64)}},{clock:{previousMs:900,nowMs:6000}}]){
      const result=await wire(f,options);
      opaque(result,'prepare_denied');
      assert.equal(result.receivedBytes,0);
    }
    assert.equal(f.capture.requests,0);assert.equal(f.capture.completeBodies,0);
  });
});
test('ordinary unsupported HTTP status, media and encoding refuse without retry or partial output',async()=>{
  for(const plan of [{bytes:sse(),status:503},{bytes:sse(),status:302},
    {bytes:sse(),contentType:'application/json'},{bytes:sse(),contentType:'text/event-stream; charset=iso-8859-1'},
    {bytes:sse(),encoding:'gzip'}]){
    await withFixture(plan,async f=>{
      opaque(await wire(f),'http_rejected');exactCapture(f.capture);
    });
  }
});
test('clean HTTP EOF without terminal, malformed or late event and wrong exact model/response identity',async()=>{
  for(const bytes of [sse(streamEvents().slice(0,-1)),sse().subarray(0,-1)]){
    await withFixture({bytes},async f=>{
      const result=await wire(f);opaque(result,'interrupted');assert.equal(result.completeHttp,true);exactCapture(f.capture);
    });
  }
  const malformed=Buffer.from('event: response.created\r\ndata: {\r\n\r\n');
  const late=[...streamEvents(),{...streamEvents()[0],sequence_number:9}];
  for(const bytes of [malformed,sse(late),sse(streamEvents('other-fixture-model')),sse(streamEvents(scope.model,'other-fixture-response'))]){
    await withFixture({bytes},async f=>{
      opaque(await wire(f),'protocol_rejected');exactCapture(f.capture);
    });
  }
});
test('full terminal bytes before actual incomplete HTTP close cannot publish completion',async()=>{
  const bytes=sse();
  await withFixture({bytes,mode:'incomplete'},async f=>{
    const result=await wire(f,{faultAfterBytes:{kind:'disconnect',count:bytes.length}});
    opaque(result,'transport_interrupted');assert.equal(result.receivedBytes,bytes.length);assert.equal(result.completeHttp,false);
    exactCapture(f.capture);
  });
});
test('local cancellation after terminal bytes and absolute stalled response deadline do not retry',async()=>{
  const bytes=sse();
  await withFixture({bytes,mode:'hold'},async f=>{
    const result=await wire(f,{faultAfterBytes:{kind:'cancel',count:bytes.length}});
    opaque(result,'cancelled');assert.equal(result.receivedBytes,bytes.length);assert.equal(result.completeHttp,false);exactCapture(f.capture);
  });
  await withFixture({bytes,mode:'hold'},async f=>{
    const result=await wire(f,{deadlineMs:1000});
    opaque(result,'deadline');assert.equal(result.completeHttp,false);exactCapture(f.capture);
  });
});
test('fixture response byte bound and reviewed output-cap mismatch remain non-success',async()=>{
  await withFixture({bytes:Buffer.alloc(maxResponse+1,58)},async f=>{
    opaque(await wire(f),'wire_bound');exactCapture(f.capture);
  });
  await withFixture({bytes:sse(streamEvents(scope.model,responseId,17))},async f=>{
    const result=await wire(f);opaque(result,'usage_over_cap');assert.equal(result.completeHttp,true);exactCapture(f.capture);
  });
});
