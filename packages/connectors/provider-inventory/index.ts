import { absoluteSegments, descriptorHostAvailable, MAX_ROOTS, openApprovedRoot, validBasename, type ApprovedDirectory, type FileState } from './directory.ts';

export const PROVIDERS = ['codex', 'claude', 'gemini', 'opencode', 'ollama'] as const;
export type Provider = typeof PROVIDERS[number];
export type RootContext = { host: string; consent: boolean; roots: readonly string[] };
export type InventorySelection = { providers: readonly Provider[]; custom?: Partial<Record<Provider, string>> };
type AttemptState = FileState | 'root-unavailable';
type Attempt = { root: number; source: 'documented' | 'custom'; state: AttemptState };
type ProviderEvidence = { provider: Provider; state: 'candidate-found' | 'no-candidate' | 'indeterminate'; attempts: Attempt[] };
export type InventoryResult =
  | { kind: 'denied' }
  | { kind: 'invalid-request' }
  | { kind: 'unsupported-host' }
  | { kind: 'inventory-unavailable' }
  | { kind: 'inventory'; host: string; version: 'unverified'; connection: 'untested'; providers: ProviderEvidence[] };

type Plan = { provider: Provider; attempts: { root: number; name: string; source: Attempt['source'] }[] };
type Validated = { host: string; roots: string[]; plan: Plan[] };

function record(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function exact(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(record).every(key => keys.includes(key));
}
function providerId(value: unknown): value is Provider {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

function validate(context: Record<string, unknown>, input: unknown): Validated | undefined {
  if (!exact(context, ['host','consent','roots']) || !Object.hasOwn(context,'host') || !Object.hasOwn(context,'roots') ||
      typeof context.host !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(context.host) ||
      !Array.isArray(context.roots) || context.roots.length === 0 || context.roots.length > MAX_ROOTS) return;
  const roots: string[] = [];
  for (const item of context.roots) {
    if (typeof item !== 'string' || !absoluteSegments(item) || roots.includes(item)) return;
    roots.push(item);
  }
  if (!record(input) || !exact(input,['providers','custom']) || !Object.hasOwn(input,'providers') || !Array.isArray(input.providers) ||
      input.providers.length === 0 || input.providers.length > PROVIDERS.length) return;
  const selected: Provider[] = [];
  for (const item of input.providers) {
    if (!providerId(item) || selected.includes(item)) return;
    selected.push(item);
  }
  const custom = new Map<Provider,{root:number;name:string}>();
  if (Object.hasOwn(input,'custom')) {
    if (!record(input.custom) || !exact(input.custom,selected)) return;
    for (const [provider, value] of Object.entries(input.custom)) {
      if (!providerId(provider) || typeof value !== 'string' || !absoluteSegments(value)) return;
      const ix = value.lastIndexOf('/');
      const root = roots.indexOf(value.slice(0,ix));
      const name = value.slice(ix+1);
      if (root < 0 || !validBasename(name)) return;
      custom.set(provider,{root,name});
    }
  }
  const plan: Plan[] = selected.map(provider => {
    const item = custom.get(provider);
    return { provider, attempts: item ? [{...item,source:'custom'}] : roots.map((_,root)=>({root,name:provider,source:'documented'})) };
  });
  return {host:context.host,roots,plan};
}

export function inspectProviders(context: unknown, selection: unknown): InventoryResult {
  if (!record(context) || !Object.hasOwn(context,'consent') || context.consent !== true) return {kind:'denied'};
  const validated = validate(context,selection);
  if (!validated) return {kind:'invalid-request'};
  if (process.platform !== 'linux') return {kind:'unsupported-host'};
  if (!descriptorHostAvailable()) return {kind:'inventory-unavailable'};
  const directories = new Map<number, ApprovedDirectory | undefined>();
  const providers: ProviderEvidence[] = [];
  try {
    for (const entry of validated.plan) {
      const attempts: Attempt[] = entry.attempts.map(attempt => {
        if (!directories.has(attempt.root)) directories.set(attempt.root,openApprovedRoot(validated.roots[attempt.root]));
        const root = directories.get(attempt.root);
        return {root:attempt.root,source:attempt.source,state:root ? root.inspect(attempt.name) : 'root-unavailable'};
      });
      const state = attempts.some(a=>a.state==='candidate') ? 'candidate-found' :
        attempts.every(a=>a.state==='missing' || a.state==='not-executable') ? 'no-candidate' : 'indeterminate';
      providers.push({provider:entry.provider,state,attempts});
    }
    return {kind:'inventory',host:validated.host,version:'unverified',connection:'untested',providers};
  } finally {
    for (const root of directories.values()) root?.close();
  }
}
