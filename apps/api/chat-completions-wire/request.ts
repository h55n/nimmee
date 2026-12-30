import {createHash} from 'node:crypto';
import {types} from 'node:util';

export const MAX_OUTPUT_TOKENS=131072;
const MAX_USER=32768,MAX_DEVELOPER=8192,MAX_BODY=65536;
export type EncodedChatRequest=Readonly<{kind:'encoded';bodyJson:string;bodyDigest:string}>;
type Invalid=Readonly<{kind:'invalid'}>;
const invalid:Invalid=Object.freeze({kind:'invalid'});
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=MAX_OUTPUT_TOKENS;
export const modelId=(v:unknown):v is string=>typeof v==='string'&&v.length<=96&&/^[A-Za-z0-9]/u.test(v)&&!/[^A-Za-z0-9_.-]/u.test(v);
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&
  !/[\uD800-\uDFFF]/u.test(v)&&Buffer.byteLength(v,'utf8')<=max;

export function encodePreparedChatRequest(value:unknown):EncodedChatRequest|Invalid{
  try{
    if(value===null||typeof value!=='object'||types.isProxy(value)||Array.isArray(value))return invalid;
    const proto=Object.getPrototypeOf(value);
    if(proto!==Object.prototype&&proto!==null)return invalid;
    const names=['model','userText','developerText','maxOutputTokens'] as const;
    if(Reflect.ownKeys(value).length!==names.length)return invalid;
    const fields=Object.getOwnPropertyDescriptors(value);
    if(!names.every(k=>Object.hasOwn(fields,k)&&fields[k].enumerable&&Object.hasOwn(fields[k],'value')))return invalid;
    const model:unknown=fields.model.value,user:unknown=fields.userText.value,developer:unknown=fields.developerText.value,cap:unknown=fields.maxOutputTokens.value;
    if(!modelId(model)||!text(user,MAX_USER)||(developer!==null&&!text(developer,MAX_DEVELOPER))||!count(cap))return invalid;
    const messages=developer===null?[{role:'user',content:user}]:[{role:'developer',content:developer},{role:'user',content:user}];
    const bodyJson=JSON.stringify({model,messages,n:1,stream:true,store:false,max_completion_tokens:cap,stream_options:{include_usage:true}});
    if(Buffer.byteLength(bodyJson,'utf8')>MAX_BODY)return invalid;
    return Object.freeze({kind:'encoded',bodyJson,bodyDigest:createHash('sha256').update(bodyJson,'utf8').digest('hex')});
  }catch{return invalid;}
}
