export type Json = null | boolean | string | number | Json[] | JsonObject;
export interface JsonObject { [name:string]: Json }
export type JsonFailure = 'invalid-json' | 'unsupported-json' | 'too-large';
export type Decoded = {kind:'ok';value:Json} | {kind:JsonFailure};
export const LIMITS = Object.freeze({
  schemaBytes:16384, requestBytes:32768, responseBytes:65536,
  depth:12,nodes:1024,properties:64,items:128,keyBytes:96,stringBytes:8192,
});
const KEY = /^[A-Za-z_$][A-Za-z0-9_$.-]{0,95}(?![\s\S])/;
const PROTOTYPE_NAMES = new Set(['__proto__','prototype','constructor']);
function fail(kind:JsonFailure):never {throw new Error(kind);}
function delimiter(ch:string|undefined):boolean {
  return ch===undefined||ch===' '||ch==='\t'||ch==='\r'||ch==='\n'||ch===','||ch===']'||ch==='}';
}
export function isObject(value:Json|undefined):value is JsonObject {
  return value!==null && typeof value==='object' && !Array.isArray(value);
}
export function copyBytes(bytes:unknown,maxBytes:number):{kind:'ok';bytes:Uint8Array}|{kind:'invalid-json'|'too-large'} {
  try{
    if(!(bytes instanceof Uint8Array)||!ArrayBuffer.isView(bytes))return {kind:'invalid-json'};
    const getter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'byteLength')?.get;
    if(!getter)return {kind:'invalid-json'};
    const length=Reflect.apply(getter,bytes,[]);
    if(!Number.isSafeInteger(length)||length>maxBytes)return {kind:'too-large'};
    const copied=new Uint8Array(length);
    copied.set(bytes);
    return {kind:'ok',bytes:copied};
  }catch{return {kind:'invalid-json'};}
}
export function decodeBounded(bytes:unknown,maxBytes:number):Decoded {
  const snapshot=copyBytes(bytes,maxBytes);
  if(snapshot.kind!=='ok')return {kind:snapshot.kind};
  let source:string;
  try{
    const copied=snapshot.bytes;
    if(copied[0]===0xef&&copied[1]===0xbb&&copied[2]===0xbf)return {kind:'invalid-json'};
    source=new TextDecoder('utf-8',{fatal:true}).decode(copied);
  }catch{return {kind:'invalid-json'};}
  let pos=0,nodes=0;
  function ws():void{
    while(source[pos]===' '||source[pos]==='\t'||source[pos]==='\n'||source[pos]==='\r')pos++;
  }
  function string():string{
    const start=pos++;
    while(pos<source.length){
      const ch=source[pos++];
      if(ch==='"'){
        let text:unknown;
        try{text=JSON.parse(source.slice(start,pos));}catch{return fail('invalid-json');}
        if(typeof text!=='string')return fail('invalid-json');
        if(Buffer.byteLength(text,'utf8')>LIMITS.stringBytes)return fail('too-large');
        if(Buffer.from(text,'utf8').toString('utf8')!==text || text.includes('\u0000'))return fail('unsupported-json');
        return text;
      }
      if(ch==='\\'){
        if(pos>=source.length)return fail('invalid-json');
        pos++;
      } else if(ch.charCodeAt(0)<0x20)return fail('invalid-json');
    }
    return fail('invalid-json');
  }
  function number():number{
    const start=pos;
    while(pos<source.length && /[0-9eE+.-]/.test(source[pos]))pos++;
    const lexeme=source.slice(start,pos);
    if(!delimiter(source[pos]))return fail('invalid-json');
    if(!/^-?(?:0|[1-9][0-9]*)(?![\s\S])/.test(lexeme)){
      if(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?(?![\s\S])/.test(lexeme))return fail('unsupported-json');
      return fail('invalid-json');
    }
    const value=Number(lexeme);
    if(!Number.isSafeInteger(value)||Object.is(value,-0))return fail('unsupported-json');
    return value;
  }
  function value(depth:number):Json{
    if(depth>LIMITS.depth || ++nodes>LIMITS.nodes)return fail('too-large');
    ws();
    const ch=source[pos];
    if(ch==='"')return string();
    if(ch==='-'||(ch!==undefined&&ch>='0'&&ch<='9'))return number();
    if(ch==='t'&&source.startsWith('true',pos)){pos+=4;return true;}
    if(ch==='f'&&source.startsWith('false',pos)){pos+=5;return false;}
    if(ch==='n'&&source.startsWith('null',pos)){pos+=4;return null;}
    if(ch==='['){
      pos++;ws();
      const arr:Json[]=[];
      if(source[pos]===']'){pos++;return arr;}
      while(true){
        if(arr.length>=LIMITS.items)return fail('too-large');
        arr.push(value(depth+1));ws();
        if(source[pos]===']'){pos++;return arr;}
        if(source[pos++]!==',')return fail('invalid-json');
        ws();
      }
    }
    if(ch==='{'){
      pos++;ws();
      const object:JsonObject=Object.create(null);
      let members=0;
      if(source[pos]==='}'){pos++;return object;}
      while(true){
        if(++members>LIMITS.properties)return fail('too-large');
        if(source[pos]!=='"')return fail('invalid-json');
        const name=string();
        if(Buffer.byteLength(name,'utf8')>LIMITS.keyBytes)return fail('too-large');
        if(!KEY.test(name)||PROTOTYPE_NAMES.has(name))return fail('unsupported-json');
        if(Object.hasOwn(object,name))return fail('invalid-json');
        ws();if(source[pos++]!==':')return fail('invalid-json');
        object[name]=value(depth+1);ws();
        if(source[pos]==='}'){pos++;return object;}
        if(source[pos++]!==',')return fail('invalid-json');
        ws();
      }
    }
    return fail('invalid-json');
  }
  try{
    const parsed=value(0);ws();
    if(pos!==source.length)return {kind:'invalid-json'};
    return {kind:'ok',value:parsed};
  }catch(error){
    const kind=error instanceof Error?error.message:'invalid-json';
    return {kind:kind==='too-large'||kind==='unsupported-json'?kind:'invalid-json'};
  }
}
export function freezeJson<T extends Json>(value:T):T {
  if(value!==null&&typeof value==='object'){
    for(const child of Object.values(value))freezeJson(child);
    Object.freeze(value);
  }
  return value;
}
