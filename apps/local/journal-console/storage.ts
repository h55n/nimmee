import {DatabaseSync} from "node:sqlite";
import {verifyWindowsStorage} from './windows-storage.ts';
import {lstatSync,opendirSync,readFileSync,writeFileSync,type Stats} from "node:fs";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {ConsoleError} from "./input.ts";

export const SCOPE=Object.freeze({workspace:"console-fixture-workspace",owner:"console-fixture-owner",conversation:"console-fixture-thread",agent:"console-fixture-writer"});
export const uuid=(value:unknown):value is string=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const MARKER=".nimmee-offline-console-v1";
const allowed=new Set([MARKER,"journal.sqlite","fixture.sqlite",...["journal.sqlite","fixture.sqlite"].flatMap(name=>["-wal","-shm","-journal"].map(s=>name+s))]);
type Marker=Readonly<{kind:"nimmee-offline-console-v1";messageId:string;appendRequestId:string;providerId:string}>;

function privateMode(stat:Stats){
  return ((stat.mode&0o077)===0&&(!process.getuid||stat.uid===process.getuid()));
}
export function paths(mode:"new"|"resume"){
  const directory=process.cwd(),stat=lstatSync(directory);
  if(!stat.isDirectory()||(process.platform!=="win32"&&!privateMode(stat)))throw new ConsoleError("private_fixture_directory_required");
  const entries=opendirSync(directory),seen=new Set<string>();
  try{
    for(let entry=entries.readSync();entry;entry=entries.readSync()){
      if(mode==="new"||!allowed.has(entry.name))throw new ConsoleError("unexpected_fixture_entry");
      const file=lstatSync(join(directory,entry.name));
      if(!file.isFile()||file.nlink!==1||(process.platform!=="win32"&&!privateMode(file)))throw new ConsoleError("private_fixture_file_required");
      if((entry.name===MARKER||entry.name==="journal.sqlite"||entry.name==="fixture.sqlite")&&file.size===0)throw new ConsoleError("incomplete_fixture");
      seen.add(entry.name);
    }
  }finally{entries.closeSync();}
  if(mode==="resume"&&![MARKER,"journal.sqlite","fixture.sqlite"].every(name=>seen.has(name)))throw new ConsoleError("incomplete_fixture");
  if(process.platform==="win32"&&!verifyWindowsStorage([...seen]))throw new ConsoleError("private_fixture_directory_required");
  return Object.freeze({journal:join(directory,"journal.sqlite"),provider:join(directory,"fixture.sqlite"),marker:join(directory,MARKER)});
}
export function createMarker(file:string,providerId:string):Marker{
  if(!uuid(providerId))throw new ConsoleError("invalid_provider");
  const marker={kind:"nimmee-offline-console-v1" as const,messageId:randomUUID(),appendRequestId:randomUUID(),providerId};
  writeFileSync(file,JSON.stringify(marker),{flag:"wx",mode:0o600});
  return Object.freeze(marker);
}
export function readMarker(file:string):Marker{
  if(lstatSync(file).size>512)throw new ConsoleError("invalid_fixture_marker");
  let value:unknown;
  try{value=JSON.parse(readFileSync(file,"utf8"));}catch{throw new ConsoleError("invalid_fixture_marker");}
  if(!value||typeof value!=="object"||Array.isArray(value))throw new ConsoleError("invalid_fixture_marker");
  const m=value as Record<string,unknown>;
  if(Object.keys(m).length!==4||m.kind!=="nimmee-offline-console-v1"||!uuid(m.messageId)||!uuid(m.appendRequestId)||!uuid(m.providerId))
    throw new ConsoleError("invalid_fixture_marker");
  return Object.freeze({kind:m.kind,messageId:m.messageId,appendRequestId:m.appendRequestId,providerId:m.providerId});
}

export function verifyResume(files:ReturnType<typeof paths>,marker:Marker){
  for(const [file,application] of [[files.provider,0x4e4d5046],[files.journal,0x4e4d4a31]] as const){
    const db=new DatabaseSync(file,{readOnly:true});
    try{
      if(db.prepare("PRAGMA application_id").get()?.application_id!==application||
         db.prepare("PRAGMA user_version").get()?.user_version!==1)throw new ConsoleError("incompatible_fixture");
      if(file===files.provider){
        if(db.prepare("SELECT id FROM identity WHERE singleton=1").get()?.id!==marker.providerId)
          throw new ConsoleError("wrong_fixture_provider");
      }else if(!db.prepare("SELECT id FROM run WHERE workspace=? AND message=?").get(SCOPE.workspace,marker.messageId)){
        throw new ConsoleError("incompatible_fixture");
      }
    }finally{db.close();}
  }
}
