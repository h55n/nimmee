import { isObject, type Json, type JsonObject } from './json.ts';
const DIALECT='https://json-schema.org/draft/2020-12/schema';
type Range={min:number;max:number};
export type RestrictedSchema=
  | {type:'object';properties:Map<string,RestrictedSchema>;required:Set<string>}
  | ({type:'array';items:RestrictedSchema}&Range)
  | ({type:'string'|'integer'}&Range)
  | {type:'boolean'|'null'};

function allowedKeys(obj:JsonObject,specific:string[],root:boolean):boolean{
  const allowed=new Set(['type','title','description',...specific,...(root?['$schema']:[])]);
  if(Object.keys(obj).some(key=>!allowed.has(key)))return false;
  if(Object.hasOwn(obj,'title')&&typeof obj.title!=='string')return false;
  if(Object.hasOwn(obj,'description')&&typeof obj.description!=='string')return false;
  return !Object.hasOwn(obj,'$schema')||(root&&obj.$schema===DIALECT);
}
function range(obj:JsonObject,low:string,high:string,minimum:number,maximum:number):Range|undefined {
  const min=Object.hasOwn(obj,low)?obj[low]:minimum,max=Object.hasOwn(obj,high)?obj[high]:maximum;
  if(typeof min!=='number'||typeof max!=='number'||!Number.isSafeInteger(min)||!Number.isSafeInteger(max)||
    min<minimum||max>maximum||min>max)return;
  return {min,max};
}
export function compile(value:Json,root=true):RestrictedSchema|undefined{
  if(!isObject(value)||typeof value.type!=='string')return;
  switch(value.type){
    case 'object':{
      if(!allowedKeys(value,['properties','required','additionalProperties'],root)||value.additionalProperties!==false)return;
      const properties=new Map<string,RestrictedSchema>();
      if(Object.hasOwn(value,'properties')){
        if(!isObject(value.properties))return;
        for(const [name,schema] of Object.entries(value.properties)){
          const property=compile(schema,false);
          if(!property)return;
          properties.set(name,property);
        }
      }
      const required=new Set<string>();
      if(Object.hasOwn(value,'required')){
        if(!Array.isArray(value.required))return;
        for(const name of value.required){
          if(typeof name!=='string'||required.has(name)||!properties.has(name))return;
          required.add(name);
        }
      }
      return {type:'object',properties,required};
    }
    case 'array':{
      if(!allowedKeys(value,['items','minItems','maxItems'],root)||!Object.hasOwn(value,'items'))return;
      const bounds=range(value,'minItems','maxItems',0,Number.MAX_SAFE_INTEGER),items=compile(value.items,false);
      if(!bounds||!items)return;
      return {type:'array',items,...bounds};
    }
    case 'string':{
      if(!allowedKeys(value,['minLength','maxLength'],root))return;
      const bounds=range(value,'minLength','maxLength',0,Number.MAX_SAFE_INTEGER);
      if(bounds)return {type:'string',...bounds};
      return;
    }
    case 'integer':{
      if(!allowedKeys(value,['minimum','maximum'],root))return;
      const bounds=range(value,'minimum','maximum',Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER);
      if(bounds)return {type:'integer',...bounds};
      return;
    }
    case 'boolean':
    case 'null':
      if(allowedKeys(value,[],root))return {type:value.type};
      return;
    default:return;
  }
}
export function conforms(schema:RestrictedSchema,value:Json):boolean{
  switch(schema.type){
    case 'object':
      if(!isObject(value))return false;
      for(const name of schema.required)if(!Object.hasOwn(value,name))return false;
      for(const [key,item] of Object.entries(value)){
        const property=schema.properties.get(key);
        if(!property||!conforms(property,item))return false;
      }
      return true;
    case 'array':return Array.isArray(value)&&value.length>=schema.min&&value.length<=schema.max&&value.every(item=>conforms(schema.items,item));
    case 'string':{
      if(typeof value!=='string')return false;
      let length=0;
      for(const _ of value)length++;
      return length>=schema.min&&length<=schema.max;
    }
    case 'integer':return typeof value==='number'&&Number.isSafeInteger(value)&&value>=schema.min&&value<=schema.max;
    case 'boolean':return typeof value==='boolean';
    case 'null':return value===null;
  }
}
