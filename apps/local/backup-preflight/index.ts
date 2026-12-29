import { createHash } from 'node:crypto';
import { hash, id, limits, object, ordinal, readManifest, sha, validatedObjects, type Metadata } from './manifest.ts';

export type Scope = Readonly<{
  workspaceId: string;
  subjectId: string;
  authorizationRevision: string;
  policyRevision: string;
}>;
export type StageIdentity = Readonly<{
  stageId: string;
  generation: string;
  sourceWorkspaceId: string;
  destinationWorkspaceId: string;
  subjectId: string;
  manifestDigest: string;
  protection: 'authenticated-decryption';
}>;
export type Stage = StageIdentity & {
  readonly manifest: Uint8Array;
  openObject(objectId: string, signal?: AbortSignal): AsyncIterable<Uint8Array>;
};
export type Lookup = Pick<Metadata,'id'|'kind'|'name'>;
export type Target = Readonly<{ workspaceId: string; revision: string; objects: readonly Metadata[] }>;
type Permission = 'read-stage' | 'inspect-target';
export type Ports = Readonly<{
  authorize(scope: Scope, permission: Permission, stageId: string): boolean;
  openVerifiedStage(scope: Scope, stageId: string, signal?: AbortSignal): Promise<Stage>;
  currentStage(scope: Scope, stageId: string, signal?: AbortSignal): Promise<StageIdentity>;
  targetInventory(scope: Scope, keys: readonly Lookup[], signal?: AbortSignal): Promise<Target>;
}>;
export type Diff = Metadata & Readonly<{ status: 'add' | 'identical' | 'conflict' }>;
export type Preview = Readonly<{
  version: 1;
  stageId: string;
  generation: string;
  sourceWorkspaceId: string;
  workspaceId: string;
  targetRevision: string;
  objects: readonly Diff[];
  counts: Readonly<{ add: number; identical: number; conflict: number }>;
  reviewDigest: string;
}>;

function scope(raw: unknown): Scope {
  const s = object(raw,['workspaceId','subjectId','authorizationRevision','policyRevision']);
  return Object.freeze({
    workspaceId: id(s.workspaceId), subjectId: id(s.subjectId),
    authorizationRevision: ordinal(s.authorizationRevision), policyRevision: ordinal(s.policyRevision),
  });
}

function identity(raw: StageIdentity, owner: Scope, stageId: string): StageIdentity {
  if (!raw || raw.protection !== 'authenticated-decryption') throw new Error('unverified_stage');
  if (raw.destinationWorkspaceId !== owner.workspaceId || raw.subjectId !== owner.subjectId || raw.stageId !== stageId)
    throw new Error('stage_scope_changed');
  return Object.freeze({
    stageId, generation: ordinal(raw.generation), sourceWorkspaceId: id(raw.sourceWorkspaceId),
    destinationWorkspaceId: owner.workspaceId, subjectId: owner.subjectId, manifestDigest: hash(raw.manifestDigest),
    protection: 'authenticated-decryption',
  });
}

function compare(a: Metadata,b: Metadata): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function target(raw: unknown, owner: Scope, desired: readonly Metadata[]): Target {
  const t = object(raw,['workspaceId','revision','objects']);
  if (t.workspaceId !== owner.workspaceId) throw new Error('inventory_scope_changed');
  const allowedIds=new Set(desired.map(x=>x.id)), names=desired.map(x=>x.name.toLowerCase());
  const objects = [...validatedObjects(t.objects,limits.entries * 2,Number.MAX_SAFE_INTEGER)].sort(compare);
  for(const row of objects) {
    const candidate=row.name.toLowerCase();
    if(!allowedIds.has(row.id) && !names.some(name=>name===candidate ||
      name.startsWith(candidate+'/') || candidate.startsWith(name+'/'))) throw new Error('inventory_scope_changed');
  }
  return Object.freeze({workspaceId:owner.workspaceId,revision:ordinal(t.revision),objects:Object.freeze(objects)});
}

function same(a: Metadata,b: Metadata): boolean {
  return a.id===b.id && a.kind===b.kind && a.name===b.name && a.version===b.version && a.bytes===b.bytes && a.sha256===b.sha256;
}

function diff(rows: readonly Metadata[], snapshot: Target): readonly Diff[] {
  const byId = new Map(snapshot.objects.map(x=>[x.id,x]));
  const byName = new Map(snapshot.objects.map(x=>[x.name.toLowerCase(),x]));
  const desiredNamePrefixes = new Set<string>();
  for (const row of snapshot.objects) {
    for (let i = row.name.indexOf('/'); i !== -1; i = row.name.indexOf('/',i+1))
      desiredNamePrefixes.add(row.name.slice(0,i).toLowerCase());
  }
  return Object.freeze([...rows].sort(compare).map(item=>{
    const candidate = byId.get(item.id), folded = item.name.toLowerCase();
    const sameName = byName.get(folded);
    let conflict = desiredNamePrefixes.has(folded);
    for (let i=folded.indexOf('/'); !conflict && i!==-1; i=folded.indexOf('/',i+1))
      conflict = byName.has(folded.slice(0,i));
    return Object.freeze({...item,status: (conflict || candidate || sameName)
      ? !conflict && candidate && sameName===candidate && same(candidate,item) ? 'identical' : 'conflict' : 'add'});
  }));
}

export class BackupPreflight {
  readonly #ports: Ports;

  constructor(ports: Ports) {
    if (!ports || ![ports.authorize,ports.openVerifiedStage,ports.currentStage,ports.targetInventory].every(v=>typeof v==='function'))
      throw new TypeError('invalid_trusted_host');
    this.#ports=ports;
  }

  #access(owner: Scope, stageId: string, signal?: AbortSignal): void {
    signal?.throwIfAborted();
    if (this.#ports.authorize(owner,'read-stage',stageId)!==true || this.#ports.authorize(owner,'inspect-target',stageId)!==true)
      throw new Error('not_authorized');
  }

  async inspect(ownerScope: Scope, staged: string, signal?: AbortSignal): Promise<Preview> {
    const owner=scope(ownerScope), stageId=id(staged);
    this.#access(owner,stageId,signal);
    const opened=await this.#ports.openVerifiedStage(owner,stageId,signal);
    this.#access(owner,stageId,signal);
    const stagedIdentity=identity(opened,owner,stageId);
    const manifest=readManifest(opened.manifest,stagedIdentity.manifestDigest);
    if (manifest.sourceWorkspaceId!==stagedIdentity.sourceWorkspaceId) throw new Error('manifest_scope_changed');
    if (typeof opened.openObject!=='function') throw new Error('invalid_stage_adapter');
    const want=Object.freeze(manifest.objects.map(e=>Object.freeze({id:e.id,kind:e.kind,name:e.name})));
    const before=target(await this.#ports.targetInventory(owner,want,signal),owner,manifest.objects);
    this.#access(owner,stageId,signal);
    let allChunks=0;
    for (const entry of manifest.objects) {
      const hasher=createHash('sha256');
      let entryChunks=0, total=0;
      for await(const chunk of opened.openObject(entry.id,signal)) {
        this.#access(owner,stageId,signal);
        if (!(chunk instanceof Uint8Array) || !chunk.byteLength || chunk.byteLength>limits.chunkBytes ||
          ++entryChunks>limits.chunksPerObject || ++allChunks>limits.totalChunks) throw new Error('stream_capacity');
        total+=chunk.byteLength;
        if (total>entry.bytes) throw new Error('object_length_changed');
        hasher.update(chunk);
      }
      if (total!==entry.bytes) throw new Error('object_length_changed');
      if (hasher.digest('hex')!==entry.sha256) throw new Error('object_digest_changed');
      this.#access(owner,stageId,signal);
    }
    const finalInventory=target(await this.#ports.targetInventory(owner,want,signal),owner,manifest.objects);
    this.#access(owner,stageId,signal);
    const finalStage=identity(await this.#ports.currentStage(owner,stageId,signal),owner,stageId);
    this.#access(owner,stageId,signal);
    if (JSON.stringify(finalStage)!==JSON.stringify(stagedIdentity)) throw new Error('stage_changed');
    if (JSON.stringify(finalInventory)!==JSON.stringify(before)) throw new Error('inventory_changed');
    const objects=diff(manifest.objects,before);
    const counts={add:0,identical:0,conflict:0};
    for (const o of objects) counts[o.status]++;
    return Object.freeze({ version:1,stageId,generation:stagedIdentity.generation,
      sourceWorkspaceId:manifest.sourceWorkspaceId,workspaceId:owner.workspaceId,targetRevision:before.revision,
      objects,counts:Object.freeze(counts),
      reviewDigest:sha(JSON.stringify(['backup-review-v1',owner,stagedIdentity,before,objects])),
    });
  }

  async recheck(owner: Scope, staged: string, reviewedDigest: string, signal?: AbortSignal): Promise<Preview> {
    const previous=hash(reviewedDigest), current=await this.inspect(owner,staged,signal);
    signal?.throwIfAborted();
    if (previous!==current.reviewDigest) throw new Error('preview_changed');
    return current;
  }
}
