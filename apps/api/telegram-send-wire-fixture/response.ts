import {types} from 'node:util';

const MAX_BODY=65_536,MAX_ID=(1n<<52n)-1n,MAX_INTEGER=2147483647n;
const invalid=():never=>{throw Error('invalid');};
class NumberLexeme {
  readonly raw:string;
  constructor(raw:string){this.raw=raw;}
}
type Json=null|boolean|string|NumberLexeme|Json[]|JsonRecord;
interface JsonRecord{[key:string]:Json}
type Expected=Readonly<{chatType:'private'|'group'|'supergroup';chatId:string;topicMode:'none'|'forum_topic';topicId:string|null;text:string}>;
export type Acknowledgement=Readonly<{kind:'observed';messageId:string}>|Readonly<{kind:'provider_rejected'|'unknown'}>;
const unknown:Acknowledgement=Object.freeze({kind:'unknown'});
const rejected:Acknowledgement=Object.freeze({kind:'provider_rejected'});

function expectedOf(raw:unknown):Expected{
  if(raw===null||typeof raw!=='object'||types.isProxy(raw)||Array.isArray(raw))return invalid();
  const proto=Object.getPrototypeOf(raw),keys=['chatType','chatId','topicMode','topicId','text'] as const;
  if(proto!==Object.prototype&&proto!==null||Reflect.ownKeys(raw).length!==keys.length)return invalid();
  const ds=Object.getOwnPropertyDescriptors(raw);
  if(keys.some(k=>!Object.hasOwn(ds,k)||!ds[k].enumerable||!Object.hasOwn(ds[k],'value')))return invalid();
  const {chatType,chatId,topicMode,topicId,text}=Object.fromEntries(keys.map(k=>[k,ds[k].value]));
  if(chatType!=='private'&&chatType!=='group'&&chatType!=='supergroup'||typeof chatId!=='string'||chatId.length>17||
    !(chatType==='private'?/^[1-9][0-9]*(?![\s\S])/:/^-[1-9][0-9]*(?![\s\S])/).test(chatId)||
    BigInt(chatType==='private'?chatId:chatId.slice(1))>MAX_ID||typeof text!=='string'||text.length<1||text.length>4096||
    Buffer.byteLength(text,'utf8')>4096||/[\uD800-\uDFFF]/u.test(text))return invalid();
  if(topicMode==='none'){if(topicId!==null)return invalid();}
  else if(topicMode!=='forum_topic'||chatType!=='supergroup'||typeof topicId!=='string'||topicId.length>10||
    !/^[1-9][0-9]*(?![\s\S])/.test(topicId)||BigInt(topicId)<2n||BigInt(topicId)>MAX_INTEGER)return invalid();
  return Object.freeze({chatType,chatId,topicMode,topicId,text});
}
function parseJson(source: string): Json {
  let offset = 0, nodes = 0;
  const whitespace = () => { while (offset < source.length && ' \n\r\t'.includes(source[offset])) offset++; };
  function string(): string {
    const start = offset++;
    while (offset < source.length) {
      const ch = source[offset++];
      if (ch === '\\') { offset++; continue; }
      if (ch === '"') {
        const decoded: unknown = JSON.parse(source.slice(start, offset));
        if (typeof decoded !== 'string' || /[\uD800-\uDFFF]/u.test(decoded)) return invalid();
        return decoded;
      }
    }
    return invalid();
  }
  function value(depth: number): Json {
    if (depth > 32 || ++nodes > 2048) return invalid();
    whitespace();
    const ch = source[offset];
    if (ch === '"') return string();
    if (ch === '{' || ch === '[') {
      offset++; whitespace();
      const isObject = ch === '{', end = isObject ? '}' : ']';
      const obj: JsonRecord = Object.create(null), list: Json[] = [];
      if (source[offset] === end) { offset++; return isObject ? obj : list; }
      for (;;) {
        if (isObject) {
          if (source[offset] !== '"') return invalid();
          const key = string();
          if (Object.hasOwn(obj, key)) return invalid();
          whitespace(); if (source[offset++] !== ':') return invalid();
          obj[key] = value(depth + 1);
        } else list.push(value(depth + 1));
        whitespace();
        if (source[offset] === end) { offset++; return isObject ? obj : list; }
        if (source[offset++] !== ',') return invalid();
        whitespace();
      }
    }
    const start = offset;
    while (offset < source.length && !' \t\r\n,]}'.includes(source[offset])) offset++;
    const token = source.slice(start, offset);
    if (token === 'null') return null;
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (!/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?(?![\s\S])/.test(token)) return invalid();
    return new NumberLexeme(token);
  }
  const parsed = value(0);
  whitespace(); if (offset !== source.length) return invalid();
  return parsed;
}
function record(value: Json | undefined, required: readonly string[], optional: readonly string[] = []): JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || value instanceof NumberLexeme) return invalid();
  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) return invalid();
  for (const key of required) if (!Object.hasOwn(value, key)) return invalid();
  return value;
}
function whole(value: Json | undefined, negative = false, cap = MAX_ID): string {
  if (!(value instanceof NumberLexeme) || value.raw.length > 18 ||
      !(negative ? /^-[1-9][0-9]*(?![\s\S])/ : /^[1-9][0-9]*(?![\s\S])/).test(value.raw)) return invalid();
  const n = BigInt(value.raw);
  if ((negative ? -n : n) > cap) return invalid();
  return value.raw;
}
function metadata(v: JsonRecord, keys: readonly string[]) {
  for (const key of keys) if (Object.hasOwn(v, key) &&
      (typeof v[key] !== 'string' || (v[key] as string).length > 512 || Buffer.byteLength(v[key] as string,'utf8')>2048 || /[\u0000-\u001F\u007F]/u.test(v[key] as string))) invalid();
}
const bufferPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
const bufferOf = Object.getOwnPropertyDescriptor(bufferPrototype, 'buffer')!.get!;
const offsetOf = Object.getOwnPropertyDescriptor(bufferPrototype, 'byteOffset')!.get!;
const lengthOf = Object.getOwnPropertyDescriptor(bufferPrototype, 'byteLength')!.get!;
function bodyText(raw: unknown): string {
  if (!types.isUint8Array(raw)) return invalid();
  const buffer: ArrayBuffer = bufferOf.call(raw);
  const length: number = lengthOf.call(raw);
  if (types.isSharedArrayBuffer(buffer) || length < 1 || length > MAX_BODY) return invalid();
  const source = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(new Uint8Array(new Uint8Array(buffer, offsetOf.call(raw), length)));
  if (source.startsWith('\uFEFF')) return invalid();
  return source;
}

function boundedString(value:Json|undefined,max:number,nonempty=false):void{
  if(typeof value!=='string'||(nonempty&&value.length===0)||value.length>max||Buffer.byteLength(value,'utf8')>max)return invalid();
}
function optionalDescription(envelope:JsonRecord){
  if(Object.hasOwn(envelope,'description'))boundedString(envelope.description,4096);
}
function errorEnvelope(value:Json):Acknowledgement{
  const envelope=record(value,['ok','error_code'],['description','parameters']);
  if(envelope.ok!==false)return invalid();
  whole(envelope.error_code,false,MAX_INTEGER);optionalDescription(envelope);
  if(Object.hasOwn(envelope,'parameters')){
    const p=record(envelope.parameters,[],['retry_after','migrate_to_chat_id']);
    if(Object.hasOwn(p,'retry_after'))whole(p.retry_after,false,MAX_INTEGER);
    if(Object.hasOwn(p,'migrate_to_chat_id'))whole(p.migrate_to_chat_id,true);
  }
  return rejected;
}
export function observeSendAcknowledgement(expected:unknown,rawBody:unknown):Acknowledgement{
  try{
    const want=expectedOf(expected),value=parseJson(bodyText(rawBody));
    if(value===null||typeof value!=='object'||Array.isArray(value)||value instanceof NumberLexeme)return unknown;
    if(value.ok===false)return errorEnvelope(value);
    const envelope=record(value,['ok','result'],['description']);
    if(envelope.ok!==true)return unknown;
    optionalDescription(envelope);
    const message=record(envelope.result,['message_id','date','chat','text'],['from','message_thread_id','is_topic_message','entities','link_preview_options']);
    const messageId=whole(message.message_id,false,MAX_INTEGER);
    whole(message.date,false,MAX_INTEGER);
    const chat=record(message.chat,['id','type'],['title','username','first_name','last_name','is_forum']);
    if(chat.type!==want.chatType||whole(chat.id,want.chatType!=='private')!==want.chatId||message.text!==want.text)return unknown;
    metadata(chat,['title','username','first_name','last_name']);
    if(want.topicMode==='forum_topic'){
      if(chat.is_forum!==true||message.is_topic_message!==true||whole(message.message_thread_id,false,MAX_INTEGER)!==want.topicId)return unknown;
    }else if(Object.hasOwn(chat,'is_forum')||Object.hasOwn(message,'is_topic_message')||Object.hasOwn(message,'message_thread_id'))return unknown;
    if(Object.hasOwn(message,'from')){
      const sender=record(message.from,['id','is_bot','first_name'],['last_name','username','language_code','is_premium','added_to_attachment_menu']);
      whole(sender.id);
      if(sender.is_bot!==true||typeof sender.first_name!=='string'||!sender.first_name.length)return unknown;
      metadata(sender,['first_name','last_name','username','language_code']);
      for(const flag of ['is_premium','added_to_attachment_menu'])if(Object.hasOwn(sender,flag)&&sender[flag]!==true)return unknown;
    }
    if(Object.hasOwn(message,'entities')&&(!Array.isArray(message.entities)||message.entities.length!==0))return unknown;
    if(Object.hasOwn(message,'link_preview_options')){
      const options=record(message.link_preview_options,['is_disabled']);
      if(options.is_disabled!==true)return unknown;
    }
    return Object.freeze({kind:'observed',messageId});
  }catch{return unknown;}
}
