export type Review = Readonly<{
  workspace:string; principal:string; run:string; review:string; revision:string;
  generation:string; authorityEpoch:string; warning:'duplicate-effects-v1';
  outcome:'failed'; effects:'resolved'; disposition:'eligible';
  expiresAt:number;
}>;
export type Confirm = Readonly<{review:Review; acknowledgment:'duplicate-effects-v1'}>;
const keys=['workspace','principal','run','review','revision','generation','authorityEpoch','warning','outcome','effects','disposition','expiresAt'] as const;
export function decodeReview(raw:unknown,now:number):Review|null{
  if(!Number.isSafeInteger(now)||now<0||!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  try{
    const descriptors=Object.getOwnPropertyDescriptors(raw);
    if(Object.keys(descriptors).length!==keys.length||Reflect.ownKeys(descriptors).length!==keys.length)return null;
    const record=Object.create(null) as Record<string,unknown>;
    for(const key of keys){const d=descriptors[key];if(!d||!('value' in d)||!d.enumerable)return null;record[key]=d.value;}
    for(const key of ['workspace','principal','run','review','revision','generation','authorityEpoch']){
      const value=record[key];if(typeof value!=='string'||!/^[-_A-Za-z0-9:.]{1,128}$/.test(value))return null;
    }
    if(record.warning!=='duplicate-effects-v1'||record.outcome!=='failed'||record.effects!=='resolved'||record.disposition!=='eligible'||
      typeof record.expiresAt!=='number'||!Number.isSafeInteger(record.expiresAt)||record.expiresAt<=now)return null;
    return Object.freeze(record) as Review;
  }catch{return null;}
}
export function createRetryGate(send:(command:Confirm)=>Promise<unknown>,now:()=>number=Date.now){
  let selection:Review|null=null,online=true,generation=0,ack=false,busy=false;
  const attempted=new Set<string>();
  const key=(r:Review)=>JSON.stringify([r.workspace,r.principal,r.run]);
  const clear=()=>{generation++;selection=null;ack=false;busy=false;};
  const snapshot=()=>selection;
  function eligible(){return online&&attempted.size<128&&selection!==null&&decodeReview(selection,now())!==null&&!attempted.has(key(selection));}
  return {
    select(raw:unknown){clear();if(online){const next=decodeReview(raw,now());if(next&&!attempted.has(key(next)))selection=next;}},
    connection(value:boolean){if(value!==online){clear();online=value;}},
    cancel:clear,snapshot,
    acknowledge(value:boolean){ack=value===true&&eligible()&&!busy;},
    enabled(){return eligible()&&ack&&!busy;},
    async confirm():Promise<'inert'|'retired'|'submitted'|'uncertain'>{
      if(!eligible()||!ack||busy||!selection)return 'inert';
      const selected=selection,held=generation;
      busy=true;ack=false;attempted.add(key(selected));
      try{
        const result=await send(Object.freeze({review:selected,acknowledgment:selected.warning}));
        if(held!==generation)return 'retired';
        clear();return result==='submitted'?'submitted':'uncertain';
      }catch{if(held!==generation)return 'retired';clear();return 'uncertain';}
    }
  };
}
