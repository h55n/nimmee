import {types} from 'node:util';
import {validModel,validCap} from './request.ts';

export type UsageObservation=Readonly<{uncachedInputTokens:number;cacheReadInputTokens:number|null;cacheCreationInputTokens:number|null;totalInputTokens:number|null;outputTokens:number;totalTokens:number|null}>;
export type StreamResult=Readonly<{kind:'completed';text:string;usage:UsageObservation}>|Readonly<{kind:'incomplete'|'refused'|'failed'|'interrupted'|'cancelled'|'invalid'|'overflow'|'unsupported'}>;
type Rejection='invalid'|'overflow'|'unsupported';
const MAX_BYTES=1024*1024,MAX_FRAME=128*1024,MAX_TEXT=64*1024,MAX_EVENTS=4096,MAX_TOKENS=100_000_000;
class InvalidStream extends Error { readonly kind:Rejection;constructor(kind:Rejection){super(kind);this.kind=kind;} }
const fail=(kind:Rejection='invalid'):never=>{throw new InvalidStream(kind);};
function strictJson(source: string): unknown {
  let pos = 0;
  const space = () => { while (pos < source.length && ' \t\r\n'.includes(source[pos])) pos++; };
  function quoted(): string {
    const start = pos++;
    while (pos < source.length) {
      const ch = source[pos++];
      if (ch === '\\') { pos++; continue; }
      if (ch === '"') return JSON.parse(source.slice(start, pos)) as string;
    }
    return fail();
  }
  function value(depth: number): void {
    if (depth > 64) fail('overflow');
    space();
    const start = source[pos];
    if (start === '"') { quoted(); return; }
    if (start === '{' || start === '[') {
      const isObject = start === '{';
      const end = isObject ? '}' : ']';
      const keys = new Set<string>();
      pos++; space();
      if (source[pos] === end) { pos++; return; }

      for (;;) {

        if (isObject) {
          if (source[pos] !== '"') fail();
          const key = quoted();

          if (keys.has(key)) fail();
          keys.add(key); space();
          if (source[pos++] !== ':') fail();
        }
        value(depth + 1); space();
        if (source[pos] === end) { pos++; return; }
        if (source[pos++] !== ',') fail();
        space();
      }
    }
    const from = pos;
    while (pos < source.length && !' \t\r\n,]}'.includes(source[pos])) pos++;
    if (from === pos) fail();
    const lexeme = source.slice(from, pos);
    if (/^[-0-9]/.test(lexeme) && !/^(0|[1-9][0-9]*)$/.test(lexeme)) fail();
    JSON.parse(lexeme);
  }
  value(0); space();
  if (pos !== source.length) fail();
  return JSON.parse(source);
}
type Row=Record<string,unknown>;
function object(raw:unknown):Row{if(raw===null||typeof raw!=='object'||Array.isArray(raw))return fail();return raw as Row;}
function fields(value:Row,required:readonly string[],optional:readonly string[]=[]){if(required.some(k=>!Object.hasOwn(value,k)))fail();if(Object.keys(value).some(k=>!required.includes(k)&&!optional.includes(k)))fail('unsupported');}
function string(value:unknown,max=MAX_TEXT):string{if(typeof value!=='string'||/[\uD800-\uDFFF]/u.test(value))return fail();if(Buffer.byteLength(value,'utf8')>max)return fail('overflow');return value;}
function count(value:unknown):number{if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>MAX_TOKENS||Object.is(value,-0))return fail();return value;}
function empty(value:unknown){if(!Array.isArray(value))fail();if((value as unknown[]).length)fail('unsupported');}
function neutral(value:unknown){if(value!==undefined&&value!==null)fail('unsupported');}
const simple=<K extends Exclude<StreamResult['kind'],'completed'>>(kind:K)=>Object.freeze({kind});
const messageId=(value:unknown):value is string=>typeof value==='string'&&/^msg_[A-Za-z0-9_-]{1,128}(?![\s\S])/.test(value);

export function createMessagesStream(expectedModel:string,expectedMessageId:string,maxOutputTokens:number) {
  if(!validModel(expectedModel)||!messageId(expectedMessageId)||!validCap(maxOutputTokens))throw new TypeError('Invalid expected Messages identity or cap');
  const typedArrayPrototype=Object.getPrototypeOf(Uint8Array.prototype) as object;
  const bufferOf=Object.getOwnPropertyDescriptor(typedArrayPrototype,'buffer')!.get!;
  const lengthOf=Object.getOwnPropertyDescriptor(typedArrayPrototype,'byteLength')!.get!;
  const offsetOf=Object.getOwnPropertyDescriptor(typedArrayPrototype,'byteOffset')!.get!;
  const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let line='',lineBytes=0,eventName:string|null=null,data:string[]=[],frameSize=0,seenDecoded=false,bytes=0,events=0;
  let phase:'initial'|'message'|'block'|'delta'='initial',nextBlock=0,provisional='',textBytes=0;
  let uncached:number|null=null,cacheRead:number|null=null,cacheCreation:number|null=null,output:number|null=null;
  let creation1h:number|null=null,creation5m:number|null=null;
  let stopReason:string|null=null,pending:StreamResult|null=null,result:StreamResult|null=null;
  function append(value:unknown){const chunk=string(value);textBytes+=Buffer.byteLength(chunk,'utf8');if(textBytes>MAX_TEXT)fail('overflow');provisional+=chunk;}
  function mergeKnown(old:number|null,value:unknown):number|null{
    if(value===null){if(old!==null)fail();return null;}
    const n=count(value);if(old!==null&&n!==old)fail();return n;
  }
  function usage(raw:unknown,start:boolean){
    const u=object(raw);fields(u,start?['input_tokens','output_tokens']:['output_tokens'],['input_tokens','cache_read_input_tokens','cache_creation_input_tokens','cache_creation','server_tool_use','output_tokens_details','service_tier','inference_geo','speed']);
    if(Object.hasOwn(u,'input_tokens')){if(u.input_tokens===null)fail();uncached=mergeKnown(uncached,u.input_tokens);}
    if(Object.hasOwn(u,'cache_read_input_tokens'))cacheRead=mergeKnown(cacheRead,u.cache_read_input_tokens);
    if(Object.hasOwn(u,'cache_creation_input_tokens'))cacheCreation=mergeKnown(cacheCreation,u.cache_creation_input_tokens);
    if(Object.hasOwn(u,'cache_creation')){
      if(u.cache_creation===null){if(creation1h!==null||creation5m!==null)fail();}
      else{const detail=object(u.cache_creation);fields(detail,['ephemeral_1h_input_tokens','ephemeral_5m_input_tokens']);
        const oneHour=count(detail.ephemeral_1h_input_tokens),fiveMinutes=count(detail.ephemeral_5m_input_tokens);
        if(cacheCreation===null||oneHour+fiveMinutes!==cacheCreation)fail();
        creation1h=mergeKnown(creation1h,oneHour);creation5m=mergeKnown(creation5m,fiveMinutes);}
    }
    if(u.server_tool_use!==undefined&&u.server_tool_use!==null){const tools=object(u.server_tool_use);fields(tools,[],['web_search_requests','web_fetch_requests']);if(Object.values(tools).some(v=>count(v)!==0))fail('unsupported');}
    if(u.output_tokens_details!==undefined&&u.output_tokens_details!==null){const detail=object(u.output_tokens_details);fields(detail,['thinking_tokens']);if(count(detail.thinking_tokens)!==0)fail('unsupported');}
    for(const k of ['service_tier','speed'])if(u[k]!==undefined&&u[k]!==null&&u[k]!=='standard')fail('unsupported');
    if(u.inference_geo!==undefined&&u.inference_geo!==null&&u.inference_geo!=='global')fail('unsupported');
    const n=count(u.output_tokens);if(n>maxOutputTokens||output!==null&&n<output)fail();output=n;
  }
  function processEvent(raw:unknown){
    if(pending)fail();if(++events>MAX_EVENTS)fail('overflow');
    const e=object(raw);if(typeof e.type!=='string'||eventName!==e.type)fail();
    switch(e.type){
      case 'ping':fields(e,['type']);return;
      case 'message_start':{
        fields(e,['type','message']);if(phase!=='initial')fail();const m=object(e.message);
        fields(m,['id','type','role','model','content','stop_reason','stop_sequence','usage'],['container','diagnostics','stop_details']);
        if(m.id!==expectedMessageId||m.model!==expectedModel||m.type!=='message'||m.role!=='assistant'||m.stop_reason!==null||m.stop_sequence!==null)fail();
        empty(m.content);neutral(m.container);neutral(m.diagnostics);neutral(m.stop_details);usage(m.usage,true);phase='message';return;
      }
      case 'content_block_start':{
        fields(e,['type','index','content_block']);if(phase!=='message'||count(e.index)!==nextBlock)fail();
        const b=object(e.content_block);if(b.type!=='text')fail('unsupported');fields(b,['type','text'],['citations']);
        if(b.citations!==undefined&&b.citations!==null)empty(b.citations);append(b.text);phase='block';return;
      }
      case 'content_block_delta':{
        fields(e,['type','index','delta']);if(phase!=='block'||count(e.index)!==nextBlock)fail();const d=object(e.delta);if(d.type!=='text_delta')fail('unsupported');fields(d,['type','text']);append(d.text);return;
      }
      case 'content_block_stop':fields(e,['type','index']);if(phase!=='block'||count(e.index)!==nextBlock)fail();nextBlock++;phase='message';return;
      case 'message_delta':{
        fields(e,['type','delta','usage']);if(phase!=='message'&&phase!=='delta'||stopReason!==null)fail();
        const d=object(e.delta);fields(d,['stop_reason','stop_sequence'],['stop_details']);if(d.stop_sequence!==null)fail('unsupported');
        if(d.stop_reason!==null&&typeof d.stop_reason!=='string')fail();
        if(d.stop_reason==='refusal'&&d.stop_details!==undefined&&d.stop_details!==null){const detail=object(d.stop_details);fields(detail,['type','category','explanation']);if(detail.type!=='refusal')fail('unsupported');if(detail.category!==null)string(detail.category,128);if(detail.explanation!==null)string(detail.explanation,4096);}
        else neutral(d.stop_details);
        if(d.stop_reason!==null&&!['end_turn','max_tokens','model_context_window_exceeded','refusal'].includes(d.stop_reason as string))fail('unsupported');
        stopReason=d.stop_reason as string|null;usage(e.usage,false);phase='delta';return;
      }
      case 'message_stop':{
        fields(e,['type']);if(phase!=='delta'||stopReason===null||uncached===null||output===null)fail();
        if(stopReason==='refusal'){pending=simple('refused');return;}
        if(stopReason!=='end_turn'){pending=simple('incomplete');return;}
        if(!nextBlock)fail('unsupported');
        const uncachedInputTokens=count(uncached),outputTokens=count(output);
        const totalInputTokens=cacheRead===null||cacheCreation===null?null:uncachedInputTokens+cacheRead+cacheCreation;
        pending=Object.freeze({kind:'completed',text:provisional,usage:Object.freeze({uncachedInputTokens,cacheReadInputTokens:cacheRead,cacheCreationInputTokens:cacheCreation,totalInputTokens,outputTokens,totalTokens:totalInputTokens===null?null:totalInputTokens+outputTokens})});return;
      }
      case 'error':{
        fields(e,['type','error']);const error=object(e.error);fields(error,['type','message']);string(error.type,128);string(error.message,4096);pending=simple('failed');return;
      }
      default:fail('unsupported');
    }
  }
  function consumeLine(value:string){
    frameSize+=lineBytes+1;if(frameSize>MAX_FRAME)fail('overflow');
    const clean=value.endsWith('\r')?value.slice(0,-1):value;if(clean.includes('\r'))fail();
    if(clean===''){if(data.length){if(eventName===null)fail();processEvent(strictJson(data.join('\n')));}else if(eventName!==null)fail();eventName=null;data=[];frameSize=0;return;}
    if(clean.startsWith(':'))return;const colon=clean.indexOf(':');const field=colon<0?clean:clean.slice(0,colon);let valuePart=colon<0?'':clean.slice(colon+1);if(valuePart.startsWith(' '))valuePart=valuePart.slice(1);
    if(field==='data')data.push(valuePart);else if(field==='event'&&eventName===null&&valuePart!=='')eventName=valuePart;else fail('unsupported');
  }
  function feed(decoded:string){
    if(!seenDecoded&&decoded.length){seenDecoded=true;if(decoded.startsWith('\uFEFF'))fail('unsupported');}
    const lines=decoded.split('\n');for(let i=0;i<lines.length;i++){lineBytes+=Buffer.byteLength(lines[i],'utf8');if(lineBytes>MAX_FRAME||frameSize+lineBytes+(i<lines.length-1?1:0)>MAX_FRAME)fail('overflow');line+=lines[i];if(i<lines.length-1){consumeLine(line);line='';lineBytes=0;}}
  }
  function seal(value:StreamResult){result=value;pending=null;line='';data=[];provisional='';eventName=null;return value;}
  function reject(error:unknown){return seal(simple(error instanceof InvalidStream?error.kind:'invalid'));}
  return Object.freeze({
    push(chunk:Uint8Array):boolean{
      if(result!==null)return false;
      try{if(!types.isUint8Array(chunk))fail();const buffer:ArrayBuffer=bufferOf.call(chunk);if(types.isSharedArrayBuffer(buffer))fail();const length:number=lengthOf.call(chunk);if(length>MAX_BYTES-bytes)fail('overflow');bytes+=length;feed(utf8.decode(new Uint8Array(buffer,offsetOf.call(chunk),length),{stream:true}));return true;}catch(error){reject(error);return false;}
    },
    finish():StreamResult{if(result!==null)return result;try{feed(utf8.decode());if(line!==''||data.length||eventName!==null||pending===null)return seal(simple('interrupted'));return seal(pending);}catch(error){return reject(error);}},
    cancel():StreamResult{return result??seal(simple('cancelled'));},
  });
}
