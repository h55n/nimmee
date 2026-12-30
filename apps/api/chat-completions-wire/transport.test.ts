import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer,request,type ClientRequest,type IncomingMessage} from 'node:http';
import type {Socket} from 'node:net';
import {performance} from 'node:perf_hooks';
import {test} from 'node:test';
import {encodePreparedChatRequest} from './request.ts';
import {createChatCompletionStream,type ChatStreamResult} from './decoder.ts';

const loopback='127.0.0.1',path='/fixture/chat/completions',media='text/event-stream; charset=utf-8';
const maxRequest=65536,maxResponse=65536,maxChunks=4096;
const model='fixture-chat-model',responseId='chatcmpl-independent-fixture',cap=16;
const user='Synthetic user 🙂\n  literal text',developer='Synthetic instruction 作業';
const input={model,userText:user,developerText:developer,maxOutputTokens:cap};
const output='Fixture 🙂\n作業';
const sha=(v:Buffer)=>createHash('sha256').update(v).digest('hex');
const expectedBody=Buffer.from(JSON.stringify({model:'fixture-chat-model',messages:[{role:'developer',content:developer},{role:'user',content:user}],
  n:1,stream:true,store:false,max_completion_tokens:16,stream_options:{include_usage:true}}),'utf8');
const expectedHash=sha(expectedBody);
type Event=Record<string,unknown>;
function streamEvents(returnModel=model,id=responseId,outputTokens=3):Event[]{
  const base={id,object:'chat.completion.chunk',created:1790000001,model:returnModel};
  return [
    {...base,choices:[{index:0,delta:{role:'assistant',content:''},logprobs:null,finish_reason:null}],usage:null},
    {...base,choices:[{index:0,delta:{content:'Fixture 🙂'},logprobs:null,finish_reason:null}],usage:null,obfuscation:'synthetic'},
    {...base,choices:[{index:0,delta:{content:'\n作業'},logprobs:null,finish_reason:null}],usage:null},
    {...base,choices:[{index:0,delta:{},logprobs:null,finish_reason:'stop'}],usage:null},
    {...base,choices:[],usage:{prompt_tokens:4,completion_tokens:outputTokens,total_tokens:4+outputTokens,
      prompt_tokens_details:{cached_tokens:2},completion_tokens_details:{reasoning_tokens:0}}},
  ];
}
function sse(events=streamEvents(),done=true):Buffer{
  return Buffer.from(events.map(event=>'data: '+JSON.stringify(event)+'\r\n\r\n').join('')+(done?'data: [DONE]\r\n\r\n':''),'utf8');
}
function slices(bytes:Buffer):Buffer[]{
  const cr=bytes.indexOf(Buffer.from('\r\n')),scalar=bytes.indexOf(Buffer.from('🙂'));
  const offsets=[...new Set([0,cr>=0?cr+1:0,scalar>=0?scalar+1:0,scalar>=0?scalar+3:0,bytes.length])]
    .filter(n=>n>=0&&n<=bytes.length).sort((a,b)=>a-b);
  return offsets.slice(1).map((end,i)=>bytes.subarray(offsets[i],end));
}
type Plan={bytes:Buffer,status?:number,contentType?:string,encoding?:string,mode?:'complete'|'incomplete'|'hold'};
type Capture={requests:number,completeBodies:number,exactBodies:number,requestBytes:number,serverWrites:number};
type Fixture={port:number,capture:Capture,disconnect:()=>void,advance:(receivedBytes:number)=>void};
const codeOf=(error:unknown)=>error instanceof Error&&'code' in error&&(error.code==='EPERM'||error.code==='EACCES')?error.code:'other';
async function withFixture<T>(plan:Plan,action:(fixture:Fixture)=>Promise<T>):Promise<T>{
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
      const pieces=slices(plan.bytes);let next=0,sent=0;
      advance=(receivedBytes:number)=>{
        if(receivedBytes<sent||res.destroyed)return;
        if(next>=pieces.length){advance=undefined;if(plan.mode!=='incomplete'&&plan.mode!=='hold')res.end();return;}
        const piece=pieces[next++];sent+=piece.length;capture.serverWrites++;res.write(piece);
      };
      advance(0);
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
    return await action({port,capture,disconnect:()=>active?.destroy(),advance:receivedBytes=>advance?.(receivedBytes)});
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
type WireFailure={kind:'prepare_denied'|'http_rejected'|'protocol_rejected'|'transport_interrupted'|'deadline'|'cancelled'|'wire_bound'};
type WireEvidence={observation:ChatStreamResult|WireFailure,receivedBytes:number,receivedChunks:number,completeHttp:boolean};
type Options={prepared?:unknown,deadlineMs?:number,
  faultAfterBytes?:{kind:'disconnect'|'cancel',count:number}};
function wire(fixture:Fixture,options:Options={}):Promise<WireEvidence>{
  const prepared=encodePreparedChatRequest(options.prepared??input);
  if(prepared.kind!=='encoded')return Promise.resolve({observation:{kind:'prepare_denied'},receivedBytes:0,receivedChunks:0,completeHttp:false});
  const body=Buffer.from(prepared.bodyJson,'utf8');
  if(body.length>maxRequest||sha(body)!==prepared.bodyDigest)return Promise.resolve({
    observation:{kind:'wire_bound'},receivedBytes:0,receivedChunks:0,completeHttp:false});
  const decoder=createChatCompletionStream(model,responseId,cap);
  return new Promise<WireEvidence>(resolve=>{
    let client:ClientRequest|undefined,response:IncomingMessage|undefined,done=false,faultTriggered=false;
    let receivedBytes=0,receivedChunks=0;
    const deadlineMs=options.deadlineMs??5000,started=performance.now();
    function finish(observation:ChatStreamResult|WireFailure,completeHttp:boolean){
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
          }else fixture.advance(receivedBytes);
        });
        res.on('end',()=>{
          if(done||expired())return;
          if(!res.complete||!res.readableEnded||!client?.writableFinished){stop('transport_interrupted');return;}
          const result=decoder.finish();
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
test('actual one POST exact deterministic Chat request, byte-fragmented UTF8, private response and clean EOF',async()=>{
  await withFixture({bytes:sse()},async f=>{
    const result=await wire(f);
    exactCapture(f.capture);assert.ok(f.capture.serverWrites>1);assert.ok(result.receivedChunks>1);
    assert.equal(result.receivedBytes,sse().length);assert.equal(result.completeHttp,true);
    assert.deepEqual(result.observation,{kind:'completed',text:output,usage:{inputTokens:4,outputTokens:3,totalTokens:7,cachedInputTokens:2,cacheWriteTokens:null}});
  });
});
test('invalid prepared text/extra execution fields cause zero HTTP requests',async()=>{
  await withFixture({bytes:sse()},async f=>{
    for(const prepared of [{...input,tools:[]},{...input,userText:'',developerText:null},{...input,maxOutputTokens:0}]){
      opaque(await wire(f,{prepared}),'prepare_denied');
    }
    assert.equal(f.capture.requests,0);assert.equal(f.capture.completeBodies,0);
  });
});
test('status, redirects, media and compression are not accepted or retried',async()=>{
  for(const plan of [{bytes:sse(),status:503},{bytes:sse(),status:302},{bytes:sse(),contentType:'application/json'},
    {bytes:sse(),contentType:'text/event-stream; charset=iso-8859-1'},{bytes:sse(),encoding:'gzip'}]){
    await withFixture(plan,async f=>{opaque(await wire(f),'http_rejected');exactCapture(f.capture);});
  }
});
test('HTTP clean EOF without valid terminal, malformed/alien/late events and cap overrun remain non-success',async()=>{
  for(const bytes of [sse(streamEvents().slice(0,-1),false),sse(streamEvents(),false),sse().subarray(0,-1)]){
    await withFixture({bytes},async f=>{
      const result=await wire(f);opaque(result,'interrupted');assert.equal(result.completeHttp,true);exactCapture(f.capture);
    });
  }
  const malformed=Buffer.from('data: {\r\n\r\n');
  for(const bytes of [malformed,sse(streamEvents('other-model')),sse(streamEvents(model,'chatcmpl-alien')),
    sse(streamEvents(model,responseId,17)),sse(streamEvents(model,responseId,0)),Buffer.concat([sse(),Buffer.from('data: [DONE]\r\n\r\n')])]){
    await withFixture({bytes},async f=>{opaque(await wire(f),'protocol_rejected');exactCapture(f.capture);});
  }
});
test('complete protocol marker cannot survive an incomplete HTTP body or cancellation before EOF',async()=>{
  const bytes=sse();
  await withFixture({bytes,mode:'incomplete'},async f=>{
    const result=await wire(f,{faultAfterBytes:{kind:'disconnect',count:bytes.length}});
    opaque(result,'transport_interrupted');assert.equal(result.receivedBytes,bytes.length);assert.equal(result.completeHttp,false);exactCapture(f.capture);
  });
  await withFixture({bytes,mode:'hold'},async f=>{
    const result=await wire(f,{faultAfterBytes:{kind:'cancel',count:bytes.length}});
    opaque(result,'cancelled');assert.equal(result.receivedBytes,bytes.length);assert.equal(result.completeHttp,false);exactCapture(f.capture);
  });
  await withFixture({bytes,mode:'hold'},async f=>{
    const result=await wire(f,{deadlineMs:1000});
    opaque(result,'deadline');assert.equal(result.completeHttp,false);exactCapture(f.capture);
  });
});
test('transport response bound fails closed without retry',async()=>{
  await withFixture({bytes:Buffer.alloc(maxResponse+1,58)},async f=>{opaque(await wire(f),'wire_bound');exactCapture(f.capture);});
});
