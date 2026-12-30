import {createHash} from 'node:crypto';
import {types} from 'node:util';

export const outputCap=131_072;
export const validModel=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}(?![\s\S])/.test(value);
export const validCap=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=outputCap;
const validText=(value:unknown,max:number):value is string=>typeof value==='string'&&value.length>0&&value.length<=max&&!/[\uD800-\uDFFF]/u.test(value)&&Buffer.byteLength(value,'utf8')<=max;
const invalid=()=>Object.freeze({kind:'invalid' as const});
function exact(input:unknown,keys:readonly string[]) {
  if(!input||typeof input!=='object'||types.isProxy(input)||Array.isArray(input))return null;
  const proto=Object.getPrototypeOf(input);
  if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(input).length!==keys.length)return null;
  const row:Record<string,unknown>=Object.create(null);
  for(const key of keys){const d=Object.getOwnPropertyDescriptor(input,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))return null;row[key]=d.value;}
  return row;
}
export function prepareMessagesRequest(input:unknown) {
  try{
    const row=exact(input,['model','userText','systemText','maxOutputTokens']);
    if(!row||!validModel(row.model)||!validText(row.userText,32768)||(row.systemText!==null&&!validText(row.systemText,8192))||!validCap(row.maxOutputTokens))return invalid();
    const bodyJson=JSON.stringify({model:row.model,max_tokens:row.maxOutputTokens,messages:[{role:'user',content:row.userText}],stream:true,...(row.systemText===null?{}:{system:row.systemText})});
    if(Buffer.byteLength(bodyJson,'utf8')>65536)return invalid();
    return Object.freeze({kind:'prepared' as const,model:row.model,maxOutputTokens:row.maxOutputTokens,bodyJson,bodyDigest:createHash('sha256').update(bodyJson,'utf8').digest('hex')});
  }catch{return invalid();}
}
