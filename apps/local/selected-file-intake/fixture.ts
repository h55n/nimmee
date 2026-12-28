import {createHash} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {ArtifactAuthority} from '../artifact-intake/service.ts';
import {bindSelectedFileIntake,type UploadReview} from './index.ts';
export const scope=Object.freeze({workspaceId:'fixture-workspace',subjectId:'fixture-owner',revision:'fixture-revision'});
export const textSource='Synthetic selected text नमस्ते 😄\r\nSecond line.';
export const jsonSource='{"title":"Synthetic JSON","n":7}';
export const bytesOf=(s:string)=>new TextEncoder().encode(s);
export function reviewed(key:string,bytes:Uint8Array,contentType:UploadReview['contentType']='text/plain'):UploadReview{
 return Object.freeze({requestKey:key,length:bytes.byteLength,digest:createHash('sha256').update(bytes).digest('hex'),contentType});
}
export function createFileIntakeFixture(){
 const path=join(mkdtempSync(join(tmpdir(),'nimmee-selected-file-')),'artifact.sqlite'),session=Object.freeze({kind:'synthetic-selected-session'});
 let database=new DatabaseSync(path),authority:ArtifactAuthority|null=Object.freeze({...scope,expiresAt:Date.now()+3_600_000,read:true,write:true}),calls=0,commits=0,closed=false,hook:((call:number)=>void)|undefined;
 const resolve=(value:unknown)=>{if(value!==session)return null;calls++;hook?.(calls);return authority;};
 let port=bindSelectedFileIntake(database,session,scope,resolve);
 function rows(){return database.prepare("SELECT name FROM main.sqlite_schema WHERE name='artifact_intake_v1'").get()?database.prepare('SELECT * FROM main.artifact_intake_v1 ORDER BY request_key').all():[];}
 return {get bound(){return port;},rows,tableExists:()=>database.prepare("SELECT name FROM main.sqlite_schema WHERE name='artifact_intake_v1'").get()!==undefined,
  commit(r:unknown,bytes:unknown){commits++;return port.commit(r,bytes);},counts:()=>({commits,calls,rows:rows().length,ready:rows().filter(r=>r.state==='ready').length}),
  setAuthority(a:ArtifactAuthority|null){authority=a;},get authority(){return authority;},setHook(f:typeof hook){hook=f;},
  wrongSession(){return bindSelectedFileIntake(database,Object.freeze({kind:'foreign-session'}),scope,resolve);},
  reopen(){if(closed)throw new Error('Fixture closed');port.disconnect();database.close();database=new DatabaseSync(path);port=bindSelectedFileIntake(database,session,scope,resolve);},
  close(){if(!closed){port.disconnect();database.close();closed=true;}},
 };
}
