import {randomBytes, randomUUID} from 'node:crypto';
import {lstatSync, mkdirSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {AgentProfiles, type Authority, type Snapshot} from '../agent-profiles/index.ts';
import {profile, type Profile, type Request} from '../agent-profiles/spec.ts';

type Terminal = Readonly<{ask:(prompt:string)=>Promise<string>; print:(text:string)=>void}>;
const owner = Object.freeze({workspaceId:'console-local',subjectId:'local-owner',authorizationRevision:1,policyRevision:1});
const matches = (s:Authority) => s.workspaceId===owner.workspaceId && s.subjectId===owner.subjectId &&
  s.authorizationRevision===1 && s.policyRevision===1;
const fields = ['name','job','instructions','avatar','color','backdrop','notifications'] as const;
const prompts = ['Name','Role','Instructions','Avatar (initials/spark/leaf/sun/moon/stone)',
  'Color (#RRGGBB)','Backdrop (plain/dawn/graphite/linen)','Notifications (off/mentions/all)'];

function privatePath(home:string,initialize=false) {
  if (!isAbsolute(home) || home.startsWith('\\\\') || home.startsWith('//')) throw Error('unsafe_home');
  const folder = join(home,'.nimmee-local-profiles');
  if (initialize) try { mkdirSync(folder,{mode:0o700}); }
  catch (error) { if ((error as NodeJS.ErrnoException).code!=='EEXIST') throw error; }
  const path = join(folder,'profiles.sqlite');
  for (const entry of [folder,path,path+'-wal',path+'-shm',path+'-journal']) {
    const stat = lstatSync(entry,{throwIfNoEntry:false});
    if (!stat && entry!==folder) continue;
    if (!stat || stat.isSymbolicLink() || (entry===folder ? !stat.isDirectory() : !stat.isFile() || stat.nlink!==1))
      throw Error('unsafe_file');
    if (process.getuid && (stat.uid!==process.getuid() || (entry===folder && (stat.mode & 0o077)!==0)))
      throw Error('unsafe_owner');
  }
  return path;
}

function literal(value:string) {
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu,
    c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}

function show(io:Terminal, value:Profile) {
  fields.forEach((field,i)=>io.print(String(i+1)+'. '+field+' '+literal(value[field])));
}

function ids(path:string, after:string) {
  const db = new DatabaseSync(path,{readOnly:true});
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    return db.prepare('SELECT id FROM agent WHERE workspace=? AND owner=? AND id>? ORDER BY id LIMIT 13')
      .all(owner.workspaceId,owner.subjectId,after).map(row=>{
        if (typeof row.id!=='string') throw Error('invalid_record');
        return row.id;
      });
  } finally { db.close(); }
}

async function choose(io:Terminal,service:AgentProfiles,path:string):Promise<Snapshot|null> {
  let cursor='';
  for (;;) {
    const page=ids(path,cursor);
    if (!page.length) {io.print('No saved profiles yet.');return null;}
    const rows=page.slice(0,12).map(id=>service.get(owner,id));
    rows.forEach((row,i)=>io.print(String(i+1)+'. '+literal(row.profile.name)+' · revision '+row.revision));
    const answer=await io.ask(page.length>12?'Profile number, next or cancel > ':'Profile number or cancel > ');
    if (answer==='next' && page.length>12) {cursor=rows[11].id;continue;}
    const selected=rows.find((_,i)=>String(i+1)===answer);
    return selected??null;
  }
}

export async function runConsole(home:string,io:Terminal) {
  const path=privatePath(home,true);
  let approved:{id:string;digest:string}|null=null;
  const service=new AgentProfiles(path,{
    authorize:(scope,operation)=>matches(scope) && operation!=='duplicate-source' && privatePath(home)===path,
    confirmReview:proof=>{
      const review=approved;
      approved=null;
      return !!review && review.id===proof.reviewId && review.digest===proof.reviewDigest &&
        matches(proof.destination) && proof.source===null;
    }
  });
  try {
    io.print('Nimmee · local profiles. Saved unencrypted on this device. Never enter secrets.');
    io.print('Profiles do not run agents or grant access.');
    for (;;) {
      const action=await io.ask('new / view / edit / history / quit > ');
      if (action==='quit') return;
      if (!['new','view','edit','history'].includes(action)) continue;
      const existing=action==='new'?null:await choose(io,service,path);
      if (action!=='new' && !existing) continue;
      if (existing && action==='view') {show(io,existing.profile);continue;}
      if (existing && action==='history') {
        let after=0;
        for (;;) {
          const rows=service.history(owner,existing.id,after,6);
          for (const row of rows.slice(0,5)) {
            io.print('Revision '+row.revision+' · '+literal(row.savedAt));
            show(io,row.profile);
            after=row.revision;
          }
          if (rows.length<6 || await io.ask('More revisions? next / done > ')!=='next') break;
        }
        continue;
      }
      let draft=existing?.profile;
      if (!draft) {
        const name=await io.ask('Agent name > ');
        const job=await io.ask('Describe the role > ');
        try {draft=profile({name,job,instructions:job,avatar:'initials',color:'#006b60',backdrop:'plain',notifications:'off'});}
        catch {io.print('Use a name of 1–80 characters and a role of 1–160 characters.');continue;}
      }
      for (;;) {
        const input:Request=existing?{kind:'edit',id:existing.id,expected:existing.revision,profile:draft}:
          {kind:'create',profile:draft};
        let review;
        try {
          review=service.preview(owner,input);
        } catch (error) {
          if (!(error instanceof Error) || error.message!=='stale_revision') throw error;
          io.print('Profile changed elsewhere. Reopen it before editing.');
          break;
        }
        io.print(existing?'Review changes to revision '+existing.revision:'Review new agent');
        show(io,review.profile);
        const choice=await io.ask('Change field 1–7 / save / cancel > ');
        const index=fields.findIndex((_,i)=>String(i+1)===choice);
        if (index>=0) {
          const value=await io.ask(prompts[index]+' > ');
          try {draft=profile({...draft,[fields[index]]:value});}
          catch {io.print('Invalid value. Previous setting retained.');}
          continue;
        }
        if (choice!=='save') {io.print('Cancelled.');break;}
        if (existing && JSON.stringify(review.profile)===JSON.stringify(existing.profile)) {
          io.print('No changes.');break;
        }
        const challenge=randomBytes(4).toString('hex');
        if (await io.ask('Type '+challenge+' to save this exact profile > ')!==challenge) {
          io.print('Cancelled.');break;
        }
        const reviewId=randomUUID();
        approved={id:reviewId,digest:review.digest};
        try {
          const saved=service.apply(owner,input,{reviewId,digest:review.digest,key:randomUUID()});
          io.print('Saved revision '+saved.revision+'.');
        } catch (error) {
          if (!(error instanceof Error) || error.message!=='stale_revision') throw error;
          io.print('Profile changed elsewhere. Reopen it before editing.');
        } finally {approved=null;}
        break;
      }
    }
  } finally {service.close();}
}
