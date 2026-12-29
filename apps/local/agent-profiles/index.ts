import { randomUUID } from 'node:crypto';
import { digest, id, integer, profile, receipt, request, type Profile, type Request } from './spec.ts';
import { ProfileDatabase } from './store.ts';

export type Authority = Readonly<{
  workspaceId: string;
  subjectId: string;
  authorizationRevision: number;
  policyRevision: number;
}>;
export type Permission = 'read' | 'create' | 'edit' | 'duplicate-source';
export type Confirmation = Readonly<{
  reviewId: string;
  reviewDigest: string;
  destination: Authority;
  source: Authority | null;
}>;
type Host = {
  authorize: (scope: Authority, operation: Permission) => boolean;
  confirmReview: (proof: Confirmation) => boolean;
  clock?: () => number;
};
export type Preview = Readonly<{
  kind: Request['kind'];
  digest: string;
  profile: Profile;
  expected: number | null;
  destinationWorkspace: string;
  sourceWorkspace: string | null;
}>;
export type Snapshot = Readonly<{ id: string; revision: number; profile: Profile; savedAt: string }>;
export type Commit = Readonly<{ id: string; revision: number; replay: boolean }>;

function savedText(raw: unknown): string {
  if (typeof raw !== 'string') throw new Error('invalid_record');
  return raw;
}

export class AgentProfiles {
  readonly #db: ProfileDatabase;
  readonly #authorize: Host['authorize'];
  readonly #confirm: Host['confirmReview'];
  readonly #clock: () => number;

  constructor(path: string, host: Host) {
    if (!host || typeof host.authorize !== 'function' || typeof host.confirmReview !== 'function' ||
      (host.clock !== undefined && typeof host.clock !== 'function')) throw new TypeError('invalid_host');
    this.#authorize = host.authorize;
    this.#confirm = host.confirmReview;
    this.#clock = host.clock ?? Date.now;
    this.#db = new ProfileDatabase(path);
  }

  close(): void { this.#db.close(); }

  #principal(raw: Authority, forOperation: Permission): Authority {
    if (!raw || typeof raw !== 'object') throw new Error('not_authorized');
    const principal = Object.freeze({
      workspaceId: id(raw.workspaceId), subjectId: id(raw.subjectId),
      authorizationRevision: integer(raw.authorizationRevision,0), policyRevision: integer(raw.policyRevision,0),
    });
    if (this.#authorize(principal,forOperation) !== true) throw new Error('not_authorized');
    return principal;
  }

  #scopes(target: Authority, command: Request, source: Authority | undefined) {
    const to = this.#principal(target, command.kind === 'edit' ? 'edit' : 'create');
    if (command.kind !== 'duplicate') {
      if (source !== undefined) throw new TypeError('unexpected_source');
      return { to, from: null };
    }
    if (!source) throw new Error('not_authorized');
    const from = this.#principal(source, 'duplicate-source');
    if (from.workspaceId === to.workspaceId || from.subjectId !== to.subjectId) throw new Error('not_authorized');
    return { to, from };
  }

  #current(owner: Authority, agent: string): Snapshot {
    const row = this.#db.get(`SELECT a.id,a.current AS revision,v.profile,v.at FROM agent a
      JOIN version v ON v.workspace=a.workspace AND v.id=a.id AND v.revision=a.current
      WHERE a.workspace=? AND a.owner=? AND a.id=?`, owner.workspaceId,owner.subjectId,agent);
    if (!row) throw new Error('agent_not_found');
    return Object.freeze({
      id: id(row.id), revision: integer(row.revision,1), profile: profile(JSON.parse(savedText(row.profile))),
      savedAt: savedText(row.at),
    });
  }

  #draft(to: Authority, req: Request, from: Authority | null): Preview {
    let proposed: Profile;
    let expected: number | null = null;
    if (req.kind === 'create') proposed = req.profile;
    else if (req.kind === 'edit') {
      if (this.#current(to,req.id).revision !== req.expected) throw new Error('stale_revision');
      proposed = req.profile; expected = req.expected;
    } else {
      if (!from) throw new Error('not_authorized');
      const current = this.#current(from,req.sourceId);
      if (current.revision !== req.expected) throw new Error('stale_revision');
      proposed = Object.freeze({
        name: req.name, job: current.profile.job, instructions: req.copyInstructions ? current.profile.instructions : '',
        avatar: current.profile.avatar, color: current.profile.color, backdrop: current.profile.backdrop, notifications: 'off',
      });
      expected = req.expected;
    }
    return Object.freeze({
      kind: req.kind, digest: digest(['profile-review-v1',to,from,req,proposed]), profile: proposed, expected,
      destinationWorkspace: to.workspaceId, sourceWorkspace: from?.workspaceId ?? null,
    });
  }

  preview(scope: Authority, input: unknown, source?: Authority): Preview {
    const wanted = request(input);
    return this.#db.read(() => {
      const { to, from } = this.#scopes(scope,wanted,source);
      return this.#draft(to,wanted,from);
    });
  }

  apply(scope: Authority, input: unknown, proof: unknown, source?: Authority): Commit {
    const wanted = request(input), review = receipt(proof);
    return this.#db.write(() => {
      const { to, from } = this.#scopes(scope,wanted,source);
      const route = wanted.kind === 'edit' ? JSON.stringify(['edit',wanted.id]) : wanted.kind;
      const requestDigest = digest(['profile-request-v1',wanted,from?.workspaceId ?? null]);
      const old = this.#db.get('SELECT request,result_id,result_revision FROM receipt WHERE workspace=? AND owner=? AND route=? AND key=?',
        to.workspaceId,to.subjectId,route,review.key);
      if (old) {
        if (old.request !== requestDigest) throw new Error('key_reused');
        return Object.freeze({ id: id(old.result_id), revision: integer(old.result_revision,1), replay: true });
      }
      if (this.#db.get('SELECT 1 FROM receipt WHERE workspace=? AND owner=? AND review_id=?',
        to.workspaceId,to.subjectId,review.reviewId)) throw new Error('review_used');
      const exact = this.#draft(to,wanted,from);
      if (review.digest !== exact.digest) throw new Error('preview_changed');
      if (this.#confirm(Object.freeze({ reviewId: review.reviewId, reviewDigest: exact.digest,
        destination: to, source: from })) !== true) throw new Error('review_required');
      const agent = wanted.kind === 'edit' ? wanted.id : randomUUID();
      const revision = wanted.kind === 'edit' ? integer(wanted.expected + 1,2) : 1;
      const now = new Date(integer(this.#clock(),0,Date.UTC(10000,0,1)-1)).toISOString();
      this.#db.run('INSERT INTO version VALUES (?,?,?,?,?,?)',to.workspaceId,agent,revision,JSON.stringify(exact.profile),now,to.policyRevision);
      if (wanted.kind === 'edit') {
        const changed = this.#db.run('UPDATE agent SET current=? WHERE workspace=? AND owner=? AND id=? AND current=?',
          revision,to.workspaceId,to.subjectId,agent,wanted.expected);
        if (changed !== 1 && changed !== 1n) throw new Error('stale_revision');
      } else this.#db.run('INSERT INTO agent VALUES (?,?,?,?)',to.workspaceId,agent,to.subjectId,revision);
      this.#db.run('INSERT INTO receipt VALUES (?,?,?,?,?,?,?,?)',to.workspaceId,to.subjectId,route,review.key,requestDigest,agent,revision,review.reviewId);
      return Object.freeze({ id: agent, revision, replay: false });
    });
  }

  get(scope: Authority, agent: string): Snapshot {
    id(agent);
    return this.#db.read(() => this.#current(this.#principal(scope,'read'),agent));
  }

  history(scope: Authority, agent: string, after = 0, limit = 32): Snapshot[] {
    id(agent); integer(after,0); integer(limit,1,64);
    return this.#db.read(() => {
      const owner = this.#principal(scope,'read');
      this.#current(owner,agent);
      return this.#db.all('SELECT revision,profile,at FROM version WHERE workspace=? AND id=? AND revision>? ORDER BY revision LIMIT ?',
        owner.workspaceId,agent,after,limit).map(row => Object.freeze({
          id: agent, revision: integer(row.revision,1), profile: profile(JSON.parse(savedText(row.profile))), savedAt: savedText(row.at),
        }));
    });
  }
}
