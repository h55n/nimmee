import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {prepareMessagesRequest} from './request.ts';
import {createMessagesStream} from './decoder.ts';
const body='{"model":"claude-synthetic","max_tokens":32,"messages":[{"role":"user","content":"Synthetic user"}],"stream":true,"system":"Synthetic system"}';
const officialShape=[
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_loopback","type":"message","role":"assistant","content":[],"model":"claude-synthetic","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":4,"cache_read_input_tokens":0,"cache_creation_input_tokens":2,"output_tokens":1}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  'event: ping\ndata: {"type":"ping"}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Synthetic 😃"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":3}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];
test('actual one-request isolated HTTP transport: exact text wire, fragmented bytes, clean EOF and failed socket',async()=>{
  for(const mode of ['complete','missing-stop','socket-loss'] as const){
    const stream=Buffer.from((mode==='missing-stop'?officialShape.slice(0,-1):officialShape).join(''));
    let confirmTerminal=()=>{};const terminalReceived=new Promise<void>(resolve=>{confirmTerminal=resolve;});
    let calls=0,verified=false;
    const server=createServer((req,res)=>{
      void (async()=>{calls++;assert.equal(req.method,'POST');assert.equal(req.url,'/v1/messages');assert.equal(req.headers['content-type'],'application/json; charset=utf-8');assert.equal(Object.hasOwn(req.headers,'authorization'),false);assert.equal(Object.hasOwn(req.headers,'x-api-key'),false);
        const parts:Buffer[]=[];for await(const part of req)parts.push(part as Buffer);assert.equal(Buffer.concat(parts).toString('utf8'),body);verified=true;
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store',...(mode==='socket-loss'?{'Content-Length':String(stream.length+16)}:{})});
        for(let i=0;i<stream.length;i+=13){res.write(stream.subarray(i,i+13));await delay(1);}
        if(mode==='socket-loss'){
          let timer:ReturnType<typeof setTimeout>|undefined;
          try{await Promise.race([terminalReceived,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('Terminal read deadline')),3000);})]);}
          finally{if(timer)clearTimeout(timer);res.destroy();}
        }else res.end();
      })().catch(()=>res.destroy());
    });
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const address=server.address();assert.ok(address&&typeof address!=='string');
    try{
      const result=prepareMessagesRequest({model:'claude-synthetic',userText:'Synthetic user',systemText:'Synthetic system',maxOutputTokens:32});assert.equal(result.kind,'prepared');
      const response=await fetch(`http://127.0.0.1:${address.port}/v1/messages`,{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:result.bodyJson,redirect:'error',signal:AbortSignal.timeout(6000)});
      assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'text/event-stream');assert.ok(response.body);
      const d=createMessagesStream(result.model,'msg_loopback',result.maxOutputTokens),reader=response.body.getReader();let chunks=0,received=0;const observed:Buffer[]=[];
      const read=async()=>{for(;;){const next=await reader.read();if(next.done)break;chunks++;assert.ok(d.push(next.value));observed.push(Buffer.from(next.value));received+=next.value.length;if(received===stream.length)confirmTerminal();}};
      if(mode==='socket-loss'){
        await assert.rejects(read(),error=>error instanceof TypeError);assert.equal(response.headers.get('content-length'),String(stream.length+16));
        assert.deepEqual(Buffer.concat(observed),Buffer.from(officialShape.join('')));assert.deepEqual(d.cancel(),{kind:'cancelled'});assert.deepEqual(d.finish(),{kind:'cancelled'});
      }else{
        await read();assert.deepEqual(d.finish(),mode==='missing-stop'?{kind:'interrupted'}:{kind:'completed',text:'Synthetic 😃',usage:{uncachedInputTokens:4,cacheReadInputTokens:0,cacheCreationInputTokens:2,totalInputTokens:6,outputTokens:3,totalTokens:9}});
      }
      assert.ok(chunks>1);assert.equal(calls,1);assert.ok(verified);
    }finally{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}
  }
});
