export const SOURCE_LIMIT=1048576,PREVIEW_LIMIT=8192,RESPONSE_LIMIT=32768;
export type Source=Readonly<{kind:'inert-text-source';contentType:'text/plain'|'application/json';sourceByteLength:number;previewByteLength:number;truncated:boolean;text:string}>;
export type Segment=Readonly<{kind:'text'|'marker';text:string}>;
const bad=():never=>{throw new TypeError('Invalid source viewer data');};
function exact(value:unknown,keys:readonly string[]):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))return bad();const fields=Object.getOwnPropertyDescriptors(value);if(Object.getOwnPropertySymbols(value).length||Object.keys(fields).length!==keys.length||keys.some(k=>!Object.hasOwn(fields,k)||!Object.hasOwn(fields[k],'value')||!fields[k].enumerable))return bad();return Object.fromEntries(keys.map(k=>[k,fields[k].value]));}
function integer(value:unknown,max:number):number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=max?value:bad();}
export function token(value:unknown):string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value)?value:bad();}
export function parseSource(value:unknown):Source{const r=exact(value,['kind','contentType','sourceByteLength','previewByteLength','truncated','text']);if(r.kind!=='inert-text-source'||r.contentType!=='text/plain'&&r.contentType!=='application/json'||typeof r.text!=='string'||typeof r.truncated!=='boolean')return bad();const sourceByteLength=integer(r.sourceByteLength,SOURCE_LIMIT),previewByteLength=integer(r.previewByteLength,PREVIEW_LIMIT);if(previewByteLength>sourceByteLength||r.truncated!==(previewByteLength<sourceByteLength)||r.truncated&&(sourceByteLength<=PREVIEW_LIMIT||previewByteLength<PREVIEW_LIMIT-3)||r.text.length>PREVIEW_LIMIT||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(r.text)||new TextEncoder().encode(r.text).byteLength!==previewByteLength)return bad();return Object.freeze({kind:r.kind,contentType:r.contentType,sourceByteLength,previewByteLength,truncated:r.truncated,text:r.text});}
export function literalSegments(source:Source):readonly Segment[]{
  const {text}=parseSource(source),segments:Segment[]=[];let kind:Segment['kind']|null=null,parts:string[]=[];
  function flush(){if(kind!==null&&parts.length)segments.push(Object.freeze({kind,text:parts.join('')}));parts=[];}
  function add(next:Segment['kind'],value:string){if(kind!==next){flush();kind=next;}parts.push(value);}
  const code=(value:number)=>'U+'+value.toString(16).toUpperCase().padStart(4,'0');
  for(let i=0;i<text.length;){const cp=text.codePointAt(i)!;const value=String.fromCodePoint(cp);i+=value.length;
    if(value==='\r'&&text[i]==='\n'){i++;add('marker','⟦CRLF⟧\n');continue;}
    if(value==='\r'){add('marker','⟦CR⟧\n');continue;}
    if(value==='\n'){add('marker','⟦LF⟧\n');continue;}
    if(value==='\t'){add('marker','⟦TAB⟧');continue;}
    if(cp===0xfeff){add('marker','⟦U+FEFF BOM⟧');continue;}
    if(cp===0x2028||cp===0x2029){add('marker',`⟦${code(cp)} ${cp===0x2028?'LINE':'PARAGRAPH'} SEPARATOR⟧\n`);continue;}
    if(/\p{Bidi_Control}/u.test(value)){add('marker',`⟦${code(cp)} BIDI CONTROL⟧`);continue;}
    if(/\p{Cf}/u.test(value)){add('marker',`⟦${code(cp)} FORMAT CONTROL⟧`);continue;}
    add('text',value);
  }flush();return Object.freeze(segments);
}
