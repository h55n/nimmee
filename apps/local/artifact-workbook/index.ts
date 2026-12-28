import {types} from "node:util";
import type {ArtifactIntake} from "../artifact-intake/service.ts";
import {ARTIFACT_TEXT_PREVIEW_BYTES,previewSelectedArtifactText} from "../artifact-text-preview/index.ts";
import type {ArtifactTextBinding,ArtifactTextResolver} from "../artifact-text-preview/index.ts";
import {validateDisplayWorkbook} from "../../../packages/ui/table/presentation.ts";
import type {DisplayWorkbook} from "../../../packages/ui/table/presentation.ts";

export type SelectedArtifactWorkbook=Readonly<{kind:"display-workbook";source:string;workbook:DisplayWorkbook}>;
export class ArtifactWorkbookUnavailable extends Error{
  readonly code="unavailable" as const;
  constructor(){super("Selected artifact workbook unavailable");this.name="ArtifactWorkbookUnavailable";}
}
function need(ok:unknown):asserts ok{if(!ok)throw new ArtifactWorkbookUnavailable();}
const keys=["workspaceId","subjectId","authorizationRevision","storeRef","sessionRef","artifactId","selectionRevision"] as const;
function snapshot(raw:unknown):ArtifactTextBinding{
  need(raw!==null&&typeof raw==="object"&&!types.isProxy(raw)&&!Array.isArray(raw));
  const proto=Object.getPrototypeOf(raw);need(proto===Object.prototype||proto===null);
  const actual=Reflect.ownKeys(raw);need(actual.length===keys.length&&keys.every(k=>actual.includes(k)));
  const values=Object.fromEntries(keys.map(key=>{
    const d=Object.getOwnPropertyDescriptor(raw,key);need(d&&d.enumerable===true&&Object.hasOwn(d,"value")&&typeof d.value==="string");
    return [key,d.value];
  })) as Record<typeof keys[number],string>;
  return Object.freeze({workspaceId:values.workspaceId,subjectId:values.subjectId,authorizationRevision:values.authorizationRevision,
    storeRef:values.storeRef,sessionRef:values.sessionRef,artifactId:values.artifactId,selectionRevision:values.selectionRevision});
}
export function readSelectedArtifactWorkbook(store:ArtifactIntake,session:object,rawBinding:ArtifactTextBinding,authorize:ArtifactTextResolver):SelectedArtifactWorkbook{
  try{
    const binding=snapshot(rawBinding),first=previewSelectedArtifactText(store,session,binding,authorize);
    need(first.contentType==="application/json"&&!first.truncated&&first.sourceByteLength===first.previewByteLength&&
      first.sourceByteLength>0&&first.sourceByteLength<=ARTIFACT_TEXT_PREVIEW_BYTES&&new TextEncoder().encode(first.text).byteLength===first.sourceByteLength);
    const workbook=validateDisplayWorkbook(JSON.parse(first.text));
    const fresh=previewSelectedArtifactText(store,session,binding,authorize);
    need(fresh.contentType===first.contentType&&fresh.truncated===first.truncated&&fresh.sourceByteLength===first.sourceByteLength&&
      fresh.previewByteLength===first.previewByteLength&&fresh.text===first.text);
    return Object.freeze({kind:"display-workbook",source:first.text,workbook});
  }catch{throw new ArtifactWorkbookUnavailable();}
}
