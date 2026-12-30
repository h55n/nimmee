import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';

const mode=process.argv[2],nonce=process.argv[3];
assert.ok(['normal','cancel-ack','cancel-end-turn','ignore-cancel','idle-linger','exit','startup-fail'].includes(mode));
assert.ok(/^[a-f0-9]{32}(?![\s\S])/.test(nonce));
const session='synthetic-'+nonce;
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
const lingering=mode==='ignore-cancel'||mode==='idle-linger';
if(lingering){
  setInterval(()=>{},1000);
  if(process.platform!=='win32')process.on('SIGTERM',()=>{});
}
process.stdout.on('error',()=>{if(!lingering)process.exit(0);});
const write=(value:unknown)=>process.stdout.write(JSON.stringify(value)+'\n');
const response=(id:unknown,result:unknown)=>write({jsonrpc:'2.0',id,result});
const update=(text:string,kind='agent_message_chunk')=>write({jsonrpc:'2.0',method:'session/update',params:{sessionId:session,update:{sessionUpdate:kind,content:{type:'text',text}}}});
let promptId:number|null=null,initialized=false,opened=false,finished=false;
lines.on('line',line=>{
  const m=JSON.parse(line);
  assert.equal(m.jsonrpc,'2.0');
  if(m.method==='initialize'){
    assert.equal(initialized,false);initialized=true;assert.equal(m.params.protocolVersion,1);
    assert.deepEqual(m.params.clientCapabilities,{fs:{readTextFile:false,writeTextFile:false},terminal:false});
    response(m.id,{protocolVersion:mode==='startup-fail'?2:1,agentCapabilities:{},authMethods:[]});return;
  }
  if(m.method==='session/new'){
    assert.ok(initialized&&!opened);opened=true;assert.equal(m.params.cwd,process.cwd());assert.deepEqual(m.params.mcpServers,[]);response(m.id,{sessionId:session});return;
  }
  if(m.method==='session/prompt'){
    assert.ok(opened&&promptId===null);assert.equal(m.params.sessionId,session);assert.equal(m.params.prompt.length,1);assert.equal(m.params.prompt[0].type,'text');promptId=m.id;
    update('synthetic hidden only','agent_thought_chunk');
    if(mode==='normal'){update('normal synthetic 🧱');setTimeout(()=>{if(!finished){finished=true;response(promptId,{stopReason:'end_turn'});}},80);return;}
    if(mode==='exit'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:session,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'before exit'}}}})+'\n',()=>process.exit(37));return;}
    assert.ok(['cancel-ack','cancel-end-turn','ignore-cancel','idle-linger'].includes(mode));update('before cancel');return;
  }
  if(m.method==='session/cancel'){
    assert.ok(promptId!==null&&!finished);assert.equal(m.params.sessionId,session);
    if(mode==='ignore-cancel'||mode==='idle-linger')return;
    if(mode==='normal'){finished=true;response(promptId,{stopReason:'cancelled'});return;}
    assert.ok(mode==='cancel-ack'||mode==='cancel-end-turn');update('late synthetic cancelled text');finished=true;response(promptId,{stopReason:mode==='cancel-ack'?'cancelled':'end_turn'});return;
  }
  throw Error('Unexpected fixture method');
});
