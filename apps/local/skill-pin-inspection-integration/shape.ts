export const INSPECTION_PATH='/fixture/selected-skill-pin';
export const SESSION_HEADER='x-nimmee-fixture-session';
export const RESPONSE_LIMIT=140*1024;

export type InspectionView=Readonly<{
  pinRevision:number;
  enabled:boolean;
  title:string;
  markdown:string;
  declaredTools:readonly string[];
}>;

const unusable=():never=>{throw new TypeError('Invalid pinned skill display data');};
const fields=['pinRevision','enabled','title','markdown','declaredTools'] as const;
const encoder=new TextEncoder();

function text(value:unknown,max:number,multiline:boolean):value is string{
  return typeof value==='string'&&value.length>0&&value.length<=max&&encoder.encode(value).byteLength<=max&&
    !(multiline?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u:/[\u0000-\u001f\u007f\uD800-\uDFFF]/u).test(value);
}

export function parseInspectionView(value:unknown):InspectionView{
  if(!value||typeof value!=='object')return unusable();
  const proto=Object.getPrototypeOf(value);
  if(proto!==Object.prototype&&proto!==null)return unusable();
  const keys=Reflect.ownKeys(value);
  if(keys.length!==fields.length||fields.some(key=>!keys.includes(key)))return unusable();
  const descriptors=Object.getOwnPropertyDescriptors(value);
  if(fields.some(key=>!descriptors[key].enumerable||!Object.hasOwn(descriptors[key],'value')))return unusable();
  const {pinRevision,enabled,title,markdown,declaredTools}=Object.fromEntries(fields.map(key=>[key,descriptors[key].value]));
  if(typeof pinRevision!=='number'||!Number.isSafeInteger(pinRevision)||pinRevision<1||pinRevision>=Number.MAX_SAFE_INTEGER||
    typeof enabled!=='boolean'||!text(title,512,false)||!text(markdown,65536,true)||!Array.isArray(declaredTools)||
    Object.getPrototypeOf(declaredTools)!==Array.prototype||declaredTools.length>32||
    Reflect.ownKeys(declaredTools).length!==declaredTools.length+1)return unusable();
  const tools:string[]=[];
  for(let i=0;i<declaredTools.length;i++){
    const d=Object.getOwnPropertyDescriptor(declaredTools,String(i));
    if(!d?.enumerable||!Object.hasOwn(d,'value')||typeof d.value!=='string'||d.value.length<1||d.value.length>96||
      /[^a-zA-Z0-9_.:-]/u.test(d.value)||tools.includes(d.value))return unusable();
    tools.push(d.value);
  }
  return Object.freeze({pinRevision,enabled,title,markdown,declaredTools:Object.freeze(tools)});
}
