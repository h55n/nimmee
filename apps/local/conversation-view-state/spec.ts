export type Scope = Readonly<{ workspaceId: string; viewerId: string; authorizationRevision: string; policyRevision: string }>;
export type View = Readonly<{
  workspaceId: string;
  viewerId: string;
  conversationId: string;
  epoch: string;
  visibilityRevision: string;
  highestVisible: string;
}>;
export type Preferences = Readonly<{ pinned: boolean; muted: boolean; hidden: boolean; archived: boolean }>;
export type Operation = 'inspect' | 'preferences' | 'read' | 'manual-unread';
type Envelope = Readonly<{ conversationId: string; epoch: string; visibilityRevision: string; key: string }>;
export type Command = Envelope & (
  | Readonly<{ kind: 'preferences'; expected: string; patch: Partial<Preferences> }>
  | Readonly<{ kind: 'read'; through: string }>
  | Readonly<{ kind: 'manual-unread'; expected: string; unread: boolean }>
);
export type Outcome =
  | Readonly<{ kind: 'preferences'; revision: string }>
  | Readonly<{ kind: 'read'; through: string }>
  | Readonly<{ kind: 'manual-unread'; revision: string; unread: boolean }>;

const idPattern = /^[^\u0000-\u001f\u007f\uD800-\uDFFF]+(?![\s\S])/u;
const ordinalPattern = /^(?:0|[1-9][0-9]{0,17})(?![\s\S])/;
export const prefKeys = ['pinned','muted','hidden','archived'] as const;

function record(raw: unknown): Record<string,unknown> {
  if (typeof raw!=='object' || !raw || (Object.getPrototypeOf(raw)!==Object.prototype && Object.getPrototypeOf(raw)!==null))
    throw new TypeError('invalid_fields');
  return raw as Record<string,unknown>;
}

function exact(raw: Record<string,unknown>, keys: readonly string[]): void {
  if(Reflect.ownKeys(raw).length!==keys.length || !keys.every(k=>Object.hasOwn(raw,k))) throw new TypeError('invalid_fields');
}

export function id(raw: unknown): string {
  if(typeof raw!=='string' || raw.length>512 || !idPattern.test(raw) || Array.from(raw).length>256)
    throw new TypeError('invalid_id');
  return raw;
}

export function ordinal(raw: unknown): string {
  if(typeof raw!=='string' || !ordinalPattern.test(raw)) throw new TypeError('invalid_ordinal');
  return raw;
}

export function boolean(raw: unknown): boolean {
  if(typeof raw!=='boolean')throw new TypeError('invalid_boolean');
  return raw;
}

export function scoped(raw: unknown): Scope {
  const s=record(raw);
  exact(s,['workspaceId','viewerId','authorizationRevision','policyRevision']);
  return Object.freeze({workspaceId:id(s.workspaceId),viewerId:id(s.viewerId),
    authorizationRevision:ordinal(s.authorizationRevision),policyRevision:ordinal(s.policyRevision)});
}

export function visible(raw: View|null, s: Scope, conv: string): View {
  if(!raw || raw.workspaceId!==s.workspaceId || raw.viewerId!==s.viewerId || raw.conversationId!==conv)
    throw new Error('conversation_not_found');
  return Object.freeze({workspaceId:s.workspaceId,viewerId:s.viewerId,conversationId:conv,epoch:ordinal(raw.epoch),
    visibilityRevision:ordinal(raw.visibilityRevision),highestVisible:ordinal(raw.highestVisible)});
}

export function command(raw: unknown): Command {
  const c=record(raw), common=['kind','conversationId','epoch','visibilityRevision','key'];
  const a={conversationId:id(c.conversationId),epoch:ordinal(c.epoch),visibilityRevision:ordinal(c.visibilityRevision),key:id(c.key)};
  if(c.kind==='preferences'){
    exact(c,[...common,'expected','patch']);
    const f=record(c.patch), names=Reflect.ownKeys(f);
    if(!names.length || names.some(k=>!prefKeys.some(p=>p===k)))throw new TypeError('invalid_patch');
    const patch=Object.fromEntries(prefKeys.filter(k=>Object.hasOwn(f,k)).map(k=>[k,boolean(f[k])]));
    return Object.freeze({...a,kind:'preferences',expected:ordinal(c.expected),patch:Object.freeze(patch)});
  }
  if(c.kind==='read'){
    exact(c,[...common,'through']);
    return Object.freeze({...a,kind:'read',through:ordinal(c.through)});
  }
  if(c.kind==='manual-unread'){
    exact(c,[...common,'expected','unread']);
    return Object.freeze({...a,kind:'manual-unread',expected:ordinal(c.expected),unread:boolean(c.unread)});
  }
  throw new TypeError('invalid_action');
}

export function outcome(raw: unknown): Outcome {
  const r=record(raw);
  if(r.kind==='preferences'){exact(r,['kind','revision']);return Object.freeze({kind:'preferences',revision:ordinal(r.revision)});}
  if(r.kind==='read'){exact(r,['kind','through']);return Object.freeze({kind:'read',through:ordinal(r.through)});}
  if(r.kind==='manual-unread'){
    exact(r,['kind','revision','unread']);
    return Object.freeze({kind:'manual-unread',revision:ordinal(r.revision),unread:boolean(r.unread)});
  }
  throw new Error('invalid_receipt_record');
}
