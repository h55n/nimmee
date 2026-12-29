export const MAIL_VIEW_LIMITS=Object.freeze({transferBytes:131072,decodedBytes:65536,lines:4096,identityLineBytes:998,encodedLineBytes:76,quoteRanges:128});
export type Encoding='7bit'|'8bit'|'base64'|'quoted-printable';
export type Charset='utf-8'|'us-ascii';
export type TransferFailure='invalid-transfer'|'invalid-text'|'too-large';
type RawCopy={status:'ok';bytes:Uint8Array}|{status:'invalid-transfer'|'too-large'};
export interface QuoteRange {readonly start:number;readonly end:number}
export interface LiteralBody {readonly renderAs:'textContent';readonly text:string;readonly quoteRanges:readonly QuoteRange[];readonly quoteRangesLimited:boolean}
export type TransferResult={status:'ok';body:LiteralBody}|{status:TransferFailure};
type Line={start:number;end:number;terminated:boolean};

export function copyTransfer(value:unknown):RawCopy{
  try{
    if(!(value instanceof Uint8Array)||!ArrayBuffer.isView(value))return {status:'invalid-transfer'};
    const getter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'byteLength')?.get;
    if(!getter)return {status:'invalid-transfer'};
    const length=Reflect.apply(getter,value,[]);
    if(!Number.isSafeInteger(length)||length>MAIL_VIEW_LIMITS.transferBytes)return {status:'too-large'};
    const bytes=new Uint8Array(length);bytes.set(value);
    return {status:'ok',bytes};
  }catch{return {status:'invalid-transfer'};}
}
function lines(bytes:Uint8Array,maximum:number):{status:'ok';lines:Line[]}|{status:'invalid-transfer'|'too-large'}{
  const output:Line[]=[];
  let start=0;
  for(let i=0;i<bytes.length;i++){
    if(bytes[i]===13){
      if(bytes[i+1]!==10)return {status:'invalid-transfer'};
      if(i-start>maximum||output.length>=MAIL_VIEW_LIMITS.lines)return {status:'too-large'};
      output.push({start,end:i,terminated:true});i++;start=i+1;
    }else if(bytes[i]===10)return {status:'invalid-transfer'};
    else if(i-start>=maximum)return {status:'too-large'};
  }
  if(start<bytes.length||bytes.length===0){
    if(output.length>=MAIL_VIEW_LIMITS.lines||bytes.length-start>maximum)return {status:'too-large'};
    output.push({start,end:bytes.length,terminated:false});
  }
  return {status:'ok',lines:output};
}
function allAscii(bytes:Uint8Array):boolean{
  for(const byte of bytes)if(byte>127)return false;
  return true;
}
function identity(bytes:Uint8Array,encoding:'7bit'|'8bit'):RawCopy{
  if(bytes.length>MAIL_VIEW_LIMITS.decodedBytes)return {status:'too-large'};
  if(encoding==='7bit'&&!allAscii(bytes))return {status:'invalid-transfer'};
  const framed=lines(bytes,MAIL_VIEW_LIMITS.identityLineBytes);
  return framed.status==='ok'?{status:'ok',bytes}:framed;
}
function base64(bytes:Uint8Array):RawCopy{
  if(!allAscii(bytes))return {status:'invalid-transfer'};
  const framed=lines(bytes,MAIL_VIEW_LIMITS.encodedLineBytes);
  if(framed.status!=='ok')return framed;
  if(bytes.length===0)return {status:'ok',bytes};
  const parts:string[]=[];
  for(const line of framed.lines){
    if(line.start===line.end)return {status:'invalid-transfer'};
    parts.push(Buffer.from(bytes.subarray(line.start,line.end)).toString('ascii'));
  }
  const joined=parts.join('');
  if(joined.length%4!==0)return {status:'invalid-transfer'};
  const padding=joined.endsWith('==')?2:joined.endsWith('=')?1:0;
  const prefix=joined.slice(0,joined.length-padding);
  if(!/^[A-Za-z0-9+/]*(?![\s\S])/.test(prefix)||prefix.length===0)return {status:'invalid-transfer'};
  const expected=joined.length/4*3-padding;
  if(expected>MAIL_VIEW_LIMITS.decodedBytes)return {status:'too-large'};
  const result=Buffer.from(joined,'base64');
  if(result.length!==expected||result.toString('base64')!==joined)return {status:'invalid-transfer'};
  return {status:'ok',bytes:result};
}
function hex(byte:number):number{
  if(byte>=48&&byte<=57)return byte-48;
  if(byte>=65&&byte<=70)return byte-55;
  return -1;
}
function quotedPrintable(bytes:Uint8Array):RawCopy{
  if(!allAscii(bytes))return {status:'invalid-transfer'};
  const framed=lines(bytes,MAIL_VIEW_LIMITS.encodedLineBytes);
  if(framed.status!=='ok')return framed;
  const decoded=new Uint8Array(Math.min(bytes.length,MAIL_VIEW_LIMITS.decodedBytes));
  let count=0;
  function append(value:number):boolean{
    if(count>=decoded.length)return false;
    decoded[count++]=value;return true;
  }
  for(const [index,line] of framed.lines.entries()){
    const soft=line.end>line.start&&bytes[line.end-1]===61;
    if(soft&&(!line.terminated||index===framed.lines.length-1))return {status:'invalid-transfer'};
    const end=soft?line.end-1:line.end;
    if(!soft&&end>line.start&&(bytes[end-1]===9||bytes[end-1]===32))return {status:'invalid-transfer'};
    for(let i=line.start;i<end;i++){
      const byte=bytes[i];
      if(byte===61){
        if(i+2>=end)return {status:'invalid-transfer'};
        const high=hex(bytes[i+1]),low=hex(bytes[i+2]);
        if(high<0||low<0)return {status:'invalid-transfer'};
        const escaped=high*16+low;
        if(escaped===13||escaped===10)return {status:'invalid-transfer'};
        if(!append(escaped))return {status:'too-large'};
        i+=2;
      }else{
        if(!(byte===9||byte===32||(byte>=33&&byte<=60)||(byte>=62&&byte<=126)))return {status:'invalid-transfer'};
        if(!append(byte))return {status:'too-large'};
      }
    }
    if(!soft&&line.terminated&&(!append(13)||!append(10)))return {status:'too-large'};
  }
  return {status:'ok',bytes:decoded.slice(0,count)};
}
function literal(text:string):LiteralBody{
  const ranges:{start:number;end:number}[]=[];
  let start=0,limited=false;
  while(start<text.length){
    let end=start;
    while(end<text.length){
      const code=text.charCodeAt(end++);
      if(code===0x000a||code===0x2028||code===0x2029)break;
    }
    if(text[start]==='>'){
      const last=ranges.at(-1);
      if(last&&last.end===start)last.end=end;
      else if(ranges.length<MAIL_VIEW_LIMITS.quoteRanges)ranges.push({start,end});
      else limited=true;
    }
    start=end;
  }
  return Object.freeze({renderAs:'textContent',text,quoteRanges:Object.freeze(ranges.map(range=>Object.freeze(range))),quoteRangesLimited:limited});
}
export function decodePlainTransfer(bytes:Uint8Array,encoding:Encoding,charset:Charset):TransferResult{
  const copied=copyTransfer(bytes);
  if(copied.status!=='ok')return {status:copied.status};
  const decoded=encoding==='7bit'||encoding==='8bit'?identity(copied.bytes,encoding):
    encoding==='base64'?base64(copied.bytes):encoding==='quoted-printable'?quotedPrintable(copied.bytes):{status:'invalid-transfer' as const};
  if(decoded.status!=='ok')return {status:decoded.status};
  if(decoded.bytes.length>MAIL_VIEW_LIMITS.decodedBytes)return {status:'too-large'};
  if(charset==='us-ascii'&&!allAscii(decoded.bytes))return {status:'invalid-text'};
  if(charset!=='us-ascii'&&charset!=='utf-8')return {status:'invalid-text'};
  const framed=lines(decoded.bytes,MAIL_VIEW_LIMITS.decodedBytes);
  if(framed.status!=='ok')return {status:framed.status==='too-large'?'too-large':'invalid-text'};
  try{
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(decoded.bytes).replace(/\r\n/g,'\n');
    if(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/u.test(text))return {status:'invalid-text'};
    return {status:'ok',body:literal(text)};
  }catch{return {status:'invalid-text'};}
}
