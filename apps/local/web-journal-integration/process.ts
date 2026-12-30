import {createFixtureHost,fixtureTokens,type FixtureHost,type Tenant} from './host.ts';
import {startFixtureServer} from './server.ts';

if(typeof process.send!=='function')throw new Error('Private fixture parent required');
let host:FixtureHost|undefined,server:Awaited<ReturnType<typeof startFixtureServer>>|undefined,started=false,closing=false,busy=false;
const send=(message:unknown)=>new Promise<void>((resolve,reject)=>process.send!(message as object,error=>error?reject(error):resolve()));
const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const tenant=(value:unknown):value is Tenant=>value==='a'||value==='b';
async function close(){if(closing)return;closing=true;try{await server?.close();}finally{host?.close();}}
process.on('disconnect',()=>{void close().then(()=>process.exit(0),()=>process.exit(1));});
process.on('message',message=>{void (async()=>{
  if(!record(message)||typeof message.id!=='number'||!Number.isSafeInteger(message.id)||busy||closing){await close();process.exit(1);}
  const id=message.id;busy=true;
  try{
    if(message.kind==='start'&&!started&&typeof message.directory==='string'&&fixtureTokens(message.tokens)&&typeof message.port==='number'&&Number.isInteger(message.port)&&message.port>=0&&message.port<=65535){
      started=true;
      const rooms=message.roomSwitching===true?{a:[
        {thread:'fixture-switch-room',agent:'fixture-agent-a',label:'Studio',writable:true},
        {thread:'fixture-read-only',agent:'fixture-agent-a',label:'Archive'}
      ]}:undefined;
      host=createFixtureHost(message.directory,message.tokens,rooms?{rooms}:{});server=await startFixtureServer(host,message.port);await send({id,ok:true,value:{port:server.port}});return;
    }
    if(!host||!server)throw new Error('Fixture not started');
    if(message.kind==='advance'&&tenant(message.tenant)&&typeof message.runId==='string'&&typeof message.crash==='boolean'){
      await send({id,ok:true,value:host.advance(message.tenant,message.runId,message.crash)});return;
    }
    if(message.kind==='evidence'&&tenant(message.tenant)&&typeof message.runId==='string'){
      await send({id,ok:true,value:host.evidence(message.tenant,message.runId)});return;
    }
    if(message.kind==='close'){await close();await send({id,ok:true,value:null});process.disconnect?.();process.exit(0);}
    throw new Error('Fixture command unavailable');
  }catch(error){
    const code=error instanceof Error&&'code' in error&&typeof error.code==='string'&&/^[A-Z_]+$/.test(error.code)?error.code:'fixture_unavailable';
    await send({id,ok:false,code});if(!server){await close();process.disconnect?.();process.exit(1);}
  }finally{busy=false;}
})().catch(()=>{void close().finally(()=>process.exit(1));});});
