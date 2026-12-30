import {types} from 'node:util';
import {MAX_OUTPUT_TOKENS,modelId} from './request.ts';

export type ChatUsage=Readonly<{inputTokens:number;cachedInputTokens:number;cacheWriteTokens:number|null;outputTokens:number;totalTokens:number}>;
export type ChatStreamResult=Readonly<{kind:'completed';text:string;usage:ChatUsage}>|
  Readonly<{kind:'incomplete'|'failed'|'interrupted'|'cancelled'|'invalid'|'overflow'|'unsupported'}>;
type Failure=Exclude<ChatStreamResult['kind'],'completed'|'interrupted'|'cancelled'|'incomplete'>;
type Row=Record<string,unknown>;
const MAX_BYTES=1024*1024,MAX_FRAME=128*1024,MAX_TEXT=64*1024,MAX_EVENTS=4096,MAX_TOKENS=100_000_000;
class Rejected extends Error{
  readonly kind:Failure;
  constructor(kind:Failure){super(kind);this.kind=kind;}
}
const fail=(kind:Failure='invalid'):never=>{throw new Rejected(kind);};
const simple=<K extends Exclude<ChatStreamResult['kind'],'completed'>>(kind:K)=>Object.freeze({kind});
type Path=readonly (string|number)[];
function integerField(path:Path):boolean{
  return path.length===1&&path[0]==='created'||path.length===3&&path[0]==='choices'&&path[2]==='index'||
    path[0]==='usage'&&path.length>=2;
}

function strictJson(source:string):unknown{
  let pos=0;
  const space=()=>{while(pos<source.length&&' \t\r\n'.includes(source[pos]))pos++;};
  function quoted():string{
    const start=pos++;
    while(pos<source.length){
      const ch=source[pos++];
      if(ch==='\\'){pos++;continue;}
      if(ch==='"')return JSON.parse(source.slice(start,pos)) as string;
    }
    return fail();
  }
  function value(depth:number,path:Path):void{
    if(depth>64)fail('overflow');
    space();const start=source[pos];
    if(start==='"'){quoted();return;}
    if(start==='{'||start==='['){
      const obj=start==='{',end=obj?'}':']',keys=new Set<string>();
      pos++;space();if(source[pos]===end){pos++;return;}
      let index=0;
      for(;;){
        let member:string|number=index++;
        if(obj){
          if(source[pos]!=='"')fail();
          const key=quoted();member=key;if(keys.has(key))fail();
          keys.add(key);space();if(source[pos++]!==':')fail();
        }
        value(depth+1,[...path,member]);space();
        if(source[pos]===end){pos++;return;}
        if(source[pos++]!==',')fail();space();
      }
    }
    const from=pos;
    while(pos<source.length&&!' \t\r\n,]}'.includes(source[pos]))pos++;
    if(pos===from)fail();
    const lexeme=source.slice(from,pos);
    if(integerField(path)&&/^[-0-9]/u.test(lexeme)&&!/^(0|[1-9][0-9]*)$/u.test(lexeme))fail();
    JSON.parse(lexeme);
  }
  value(0,[]);space();if(pos!==source.length)fail();
  return JSON.parse(source);
}

function object(raw:unknown):Row{
  if(raw===null||typeof raw!=='object'||Array.isArray(raw))return fail();
  return raw as Row;
}
function allowed(row:Row,keys:readonly string[]){
  if(Object.keys(row).some(k=>!keys.includes(k)))fail('unsupported');
}
function required(row:Row,keys:readonly string[]){
  if(keys.some(k=>!Object.hasOwn(row,k)))fail();
}
function text(raw:unknown,limit=MAX_TEXT):string{
  if(typeof raw!=='string'||/[\uD800-\uDFFF]/u.test(raw))return fail();
  if(Buffer.byteLength(raw,'utf8')>limit)return fail('overflow');
  return raw;
}
function count(raw:unknown,max=MAX_TOKENS):number{
  if(typeof raw!=='number'||!Number.isSafeInteger(raw)||raw<0||raw>max||Object.is(raw,-0))return fail();
  return raw;
}
function array(raw:unknown):unknown[]{if(!Array.isArray(raw))return fail();return raw;}
function zeroIfPresent(row:Row,keys:readonly string[]){
  for(const key of keys)if(Object.hasOwn(row,key)&&count(row[key])!==0)fail('unsupported');
}
function usageOf(raw:unknown,cap:number):ChatUsage{
  const r=object(raw);allowed(r,['prompt_tokens','completion_tokens','total_tokens','prompt_tokens_details','completion_tokens_details']);
  required(r,['prompt_tokens','completion_tokens','total_tokens','prompt_tokens_details','completion_tokens_details']);
  const inputTokens=count(r.prompt_tokens),outputTokens=count(r.completion_tokens),totalTokens=count(r.total_tokens);
  const input=object(r.prompt_tokens_details),output=object(r.completion_tokens_details);
  allowed(input,['cached_tokens','cache_write_tokens','audio_tokens','image_tokens','text_tokens']);
  allowed(output,['reasoning_tokens','audio_tokens','accepted_prediction_tokens','rejected_prediction_tokens','text_tokens']);
  const cachedInputTokens=count(input.cached_tokens),cacheWriteTokens=Object.hasOwn(input,'cache_write_tokens')?count(input.cache_write_tokens):null;
  if(count(output.reasoning_tokens)!==0)fail('unsupported');
  zeroIfPresent(input,['audio_tokens','image_tokens']);
  zeroIfPresent(output,['audio_tokens','accepted_prediction_tokens','rejected_prediction_tokens']);
  if(Object.hasOwn(input,'text_tokens')&&count(input.text_tokens)!==inputTokens||Object.hasOwn(output,'text_tokens')&&count(output.text_tokens)!==outputTokens||
    cachedInputTokens>inputTokens||cacheWriteTokens!==null&&cacheWriteTokens>inputTokens||outputTokens>cap||inputTokens+outputTokens!==totalTokens)fail();
  return Object.freeze({inputTokens,cachedInputTokens,cacheWriteTokens,outputTokens,totalTokens});
}
const identity=(value:unknown):value is string=>typeof value==='string'&&value.length>=1&&value.length<=96&&/^[A-Za-z0-9]/u.test(value)&&!/[^A-Za-z0-9_.:-]/u.test(value);

export function createChatCompletionStream(expectedModel:string,expectedCompletionId:string,maxOutputTokens:number){
  if(!modelId(expectedModel)||!identity(expectedCompletionId)||!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<=0||maxOutputTokens>MAX_OUTPUT_TOKENS)throw new TypeError('Invalid chat stream identity');
  const typedArrayPrototype=Object.getPrototypeOf(Uint8Array.prototype) as object;
  const bufferOf=Object.getOwnPropertyDescriptor(typedArrayPrototype,'buffer')!.get!;
  const lengthOf=Object.getOwnPropertyDescriptor(typedArrayPrototype,'byteLength')!.get!;
  const offsetOf=Object.getOwnPropertyDescriptor(typedArrayPrototype,'byteOffset')!.get!;
  const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let line='',lineBytes=0,data:string[]=[],frameSize=0,seenDecoded=false,bytes=0,events=0;
  let created:number|undefined,state:'initial'|'delta'|'finished'|'usage'|'done'='initial';
  let finishKind:'completed'|'incomplete'|undefined,usage:ChatUsage|undefined,provisional='',textBytes=0;
  let pending:ChatStreamResult|null=null,result:ChatStreamResult|null=null;
  function chunk(raw:unknown){
    const row=object(raw);
    if(Object.hasOwn(row,'error')){
      if(Object.keys(row).length!==1)fail();
      const error=object(row.error);
      allowed(error,['message','type','param','code']);required(error,['message','type']);
      text(error.message,4096);text(error.type,256);
      for(const key of ['param','code'])if(Object.hasOwn(error,key)&&error[key]!==null)text(error[key],256);
      fail('failed');
    }
    allowed(row,['id','object','created','model','choices','usage','obfuscation','system_fingerprint','service_tier','moderation']);
    required(row,['id','object','created','model','choices','usage']);
    if(row.id!==expectedCompletionId||row.model!==expectedModel||row.object!=='chat.completion.chunk')fail();
    const currentCreated=count(row.created,253402300799);
    if(created===undefined)created=currentCreated;else if(created!==currentCreated)fail();
    if(Object.hasOwn(row,'obfuscation'))text(row.obfuscation,8192);
    if(Object.hasOwn(row,'system_fingerprint')&&row.system_fingerprint!==null)text(row.system_fingerprint,256);
    if(row.service_tier!==undefined&&row.service_tier!==null&&row.service_tier!=='default'||row.moderation!==undefined&&row.moderation!==null)fail('unsupported');
    const choices=array(row.choices);
    if(choices.length===0){
      if(state!=='finished'||row.usage===null)fail();
      const observed=usageOf(row.usage,maxOutputTokens);
      if(provisional.length!==0&&observed.outputTokens===0)fail();
      usage=observed;state='usage';return;
    }
    if(choices.length!==1)fail('unsupported');
    if(state==='finished'||state==='usage'||state==='done'||row.usage!==null)fail();
    const choice=object(choices[0]);allowed(choice,['index','delta','finish_reason','logprobs']);required(choice,['index','delta','finish_reason']);
    if(choice.index!==0)fail('unsupported');
    if(choice.logprobs!==undefined&&choice.logprobs!==null)fail('unsupported');
    const delta=object(choice.delta);allowed(delta,['role','content','refusal']);
    if(delta.refusal!==undefined&&delta.refusal!==null)fail('unsupported');
    if(state==='initial'){
      if(delta.role!=='assistant')fail();
      state='delta';
    }else if(Object.hasOwn(delta,'role'))fail();
    if(delta.content!==undefined&&delta.content!==null){
      const s=text(delta.content);textBytes+=Buffer.byteLength(s,'utf8');
      if(textBytes>MAX_TEXT)fail('overflow');
      provisional+=s;
    }
    if(choice.finish_reason===null)return;
    switch(choice.finish_reason){
      case 'stop':finishKind='completed';break;
      case 'length':case 'content_filter':finishKind='incomplete';break;
      case 'tool_calls':case 'function_call':return fail('unsupported');
      default:return fail();
    }
    state='finished';
  }
  function processFrame(){
    if(++events>MAX_EVENTS)fail('overflow');
    if(state==='done')fail();
    const joined=data.join('\n');
    if(joined==='[DONE]'){
      const observedUsage=usage,terminal=finishKind;
      if(state!=='usage'||observedUsage===undefined||terminal===undefined)return fail();
      state='done';
      pending=terminal==='completed'?Object.freeze({kind:'completed',text:provisional,usage:observedUsage}):simple('incomplete');
    }else chunk(strictJson(joined));
  }
  function consumeLine(value:string){
    frameSize+=lineBytes+1;if(frameSize>MAX_FRAME)fail('overflow');
    const clean=value.endsWith('\r')?value.slice(0,-1):value;
    if(clean.includes('\r'))fail();
    if(clean===''){
      if(data.length)processFrame();
      data=[];frameSize=0;return;
    }
    if(state==='done')fail();
    if(clean.startsWith(':'))return;
    const colon=clean.indexOf(':'),field=colon<0?clean:clean.slice(0,colon);
    let content=colon<0?'':clean.slice(colon+1);if(content.startsWith(' '))content=content.slice(1);
    if(field!=='data')fail('unsupported');
    data.push(content);
  }
  function feed(decoded:string){
    if(!seenDecoded&&decoded.length){
      seenDecoded=true;if(decoded.startsWith('\uFEFF'))fail('unsupported');
    }
    const lines=decoded.split('\n');
    for(let i=0;i<lines.length;i++){
      lineBytes+=Buffer.byteLength(lines[i],'utf8');
      if(lineBytes>MAX_FRAME||frameSize+lineBytes+(i<lines.length-1?1:0)>MAX_FRAME)fail('overflow');
      line+=lines[i];
      if(i<lines.length-1){consumeLine(line);line='';lineBytes=0;}
    }
  }
  function seal(value:ChatStreamResult):ChatStreamResult{
    result=value;pending=null;usage=undefined;provisional='';line='';data=[];return value;
  }
  function rejected(error:unknown){return seal(simple(error instanceof Rejected?error.kind:'invalid'));}
  return Object.freeze({
    push(part:Uint8Array):boolean{
      if(result!==null)return false;
      try{
        if(!types.isUint8Array(part))fail();
        const buffer:ArrayBuffer=bufferOf.call(part);
        if(types.isSharedArrayBuffer(buffer))fail();
        const length:number=lengthOf.call(part);
        if(length>MAX_BYTES-bytes)fail('overflow');
        bytes+=length;
        feed(utf8.decode(new Uint8Array(buffer,offsetOf.call(part),length),{stream:true}));
        return true;
      }catch(error){rejected(error);return false;}
    },
    finish():ChatStreamResult{
      if(result!==null)return result;
      try{
        feed(utf8.decode());
        if(line!==''||data.length||pending===null||state!=='done')return seal(simple('interrupted'));
        return seal(pending);
      }catch(error){return rejected(error);}
    },
    cancel():ChatStreamResult{return result??seal(simple('cancelled'));},
  });
}
