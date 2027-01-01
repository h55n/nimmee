import { createHash } from "node:crypto";
import { types } from "node:util";

export interface Scope {
  workspace: string;
  host: string;
  installation: string;
  actor: string;
  provider: string;
  account: string;
  accountRevision: string;
  authorityRevision: string;
  visibilityRevision: string;
  snapshotRevision: string;
}
export interface Route {
  folder: string;
  thread: string;
  message: string;
  revision: string;
  sentUtc: string;
  fingerprint: string;
}
export interface Person {
  address: string;
  name: string;
}
export interface VisibleMail {
  subject: string;
  preview: string;
  previewTruncated: boolean;
  from: Person;
  to: Person[];
  cc: Person[];
}
export interface Query {
  account: string;
  limit: number;
  folder?: string;
  person?: { kind: "address" | "name"; value: string };
  fromUtc?: string;
  untilUtc?: string;
  text?: string;
}
export interface Broker {
  current(): Scope | null;
  authorize(
    scope: Readonly<Scope>,
    routes: ReadonlyArray<Readonly<Route>>,
  ): { scope: Scope | null; granted: ReadonlyArray<Readonly<Route>> };
  page(
    scope: Readonly<Scope>,
    token: string | null,
    limit: number,
    signal: AbortSignal,
  ): Promise<{
    scope: Scope;
    token: string | null;
    next: string | null;
    routes: Route[];
  }>;
  read(
    scope: Readonly<Scope>,
    route: Readonly<Route>,
    signal: AbortSignal,
  ): Promise<VisibleMail>;
}
export function fail(): never {
  throw new Error("unavailable");
}
export function record(
  v: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (
    v === null ||
    typeof v !== "object" ||
    types.isProxy(v) ||
    !([null, Object.prototype] as unknown[]).includes(Object.getPrototypeOf(v))
  )
    fail();
  const keys = Reflect.ownKeys(v);
  if (
    keys.length < required.length ||
    keys.length > required.length + optional.length
  )
    fail();
  const result: Record<string, unknown> = Object.create(null);
  for (const k of keys) {
    if (
      typeof k !== "string" ||
      (!required.includes(k) && !optional.includes(k))
    )
      fail();
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!d || !("value" in d) || !d.enumerable) fail();
    result[k] = d.value;
  }
  if (required.some((k) => !Object.hasOwn(result, k))) fail();
  return result;
}
export function list<T>(
  v: unknown,
  max: number,
  convert: (x: unknown) => T,
): T[] {
  if (types.isProxy(v) || !Array.isArray(v) || Object.getPrototypeOf(v) !== Array.prototype)
    fail();
  const length = v.length;
  if (length > max || Reflect.ownKeys(v).length !== length + 1) fail();
  const result: T[] = [];
  for (let i = 0; i < length; i++) {
    const d = Object.getOwnPropertyDescriptor(v, String(i));
    if (!d || !("value" in d) || !d.enumerable) fail();
    result.push(convert(d.value));
  }
  return result;
}
function text(v: unknown, max: number): string {
  if (
    typeof v !== "string" ||
    v.length > max ||
    /[\uD800-\uDFFF]/u.test(v) ||
    v.includes("\u0000")
  )
    fail();
  return v;
}
export function id(v: unknown): string {
  if (typeof v !== "string" || v.length > 128 || !/^[-A-Za-z0-9_:.@]+$/.test(v))
    fail();
  return v;
}
function utc(v: unknown): string {
  if (
    typeof v !== "string" ||
    v.length !== 24 ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)
  )
    fail();
  const t = Date.parse(v);
  if (!Number.isFinite(t) || new Date(t).toISOString() !== v) fail();
  return v;
}
const scopeKeys = [
  "workspace",
  "host",
  "installation",
  "actor",
  "provider",
  "account",
  "accountRevision",
  "authorityRevision",
  "visibilityRevision",
  "snapshotRevision",
] as const;
export function scope(v: unknown): Readonly<Scope> {
  const p = record(v, scopeKeys);
  return Object.freeze({
    workspace: id(p.workspace),
    host: id(p.host),
    installation: id(p.installation),
    actor: id(p.actor),
    provider: id(p.provider),
    account: id(p.account),
    accountRevision: id(p.accountRevision),
    authorityRevision: id(p.authorityRevision),
    visibilityRevision: id(p.visibilityRevision),
    snapshotRevision: id(p.snapshotRevision),
  });
}
export function route(v: unknown): Readonly<Route> {
  const p = record(v, [
    "folder",
    "thread",
    "message",
    "revision",
    "sentUtc",
    "fingerprint",
  ]);
  if (
    typeof p.fingerprint !== "string" ||
    !/^[0-9a-f]{64}$/.test(p.fingerprint)
  )
    fail();
  return Object.freeze({
    folder: id(p.folder),
    thread: id(p.thread),
    message: id(p.message),
    revision: id(p.revision),
    sentUtc: utc(p.sentUtc),
    fingerprint: p.fingerprint,
  });
}
function address(v: unknown): string {
  const s = text(v, 254);
  const parts = s.split("@");
  if (parts.length !== 2) fail();
  const [local, domain] = parts;
  const atom = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+$/;
  if (local.length > 64 || !local.split(".").every((a) => atom.test(a))) fail();
  if (
    !domain
      .split(".")
      .every(
        (d) =>
          d.length <= 63 &&
          /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(d),
      )
  )
    fail();
  return s;
}
function person(v: unknown): Person {
  const p = record(v, ["name", "address"]);
  return { address: address(p.address), name: text(p.name, 256) };
}
export function visible(v: unknown): VisibleMail {
  const p = record(v, [
    "subject",
    "preview",
    "previewTruncated",
    "from",
    "to",
    "cc",
  ]);
  if (typeof p.previewTruncated !== "boolean") fail();
  return {
    subject: text(p.subject, 1024),
    preview: text(p.preview, 4096),
    previewTruncated: p.previewTruncated,
    from: person(p.from),
    to: list(p.to, 64, person),
    cc: list(p.cc, 64, person),
  };
}
export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function fingerprint(mail: VisibleMail): string {
  return digest(visible(mail));
}
export function query(v: unknown): Query {
  const p = record(
    v,
    ["account", "limit"],
    ["folder", "person", "fromUtc", "untilUtc", "text"],
  );
  if (
    typeof p.limit !== "number" ||
    !Number.isInteger(p.limit) ||
    p.limit < 1 ||
    p.limit > 50
  )
    fail();
  const q: Query = { account: id(p.account), limit: p.limit };
  if (Object.hasOwn(p, "folder")) q.folder = id(p.folder);
  if (Object.hasOwn(p, "person")) {
    const f = record(p.person, ["kind", "value"]);
    if (f.kind !== "name" && f.kind !== "address") fail();
    const value =
      f.kind === "address"
        ? address(f.value).toLowerCase()
        : text(f.value, 256);
    if (!value) fail();
    q.person = { kind: f.kind, value };
  }
  if (Object.hasOwn(p, "fromUtc")) q.fromUtc = utc(p.fromUtc);
  if (Object.hasOwn(p, "untilUtc")) q.untilUtc = utc(p.untilUtc);
  if (
    q.fromUtc !== undefined &&
    q.untilUtc !== undefined &&
    q.fromUtc >= q.untilUtc
  )
    fail();
  if (Object.hasOwn(p, "text")) q.text = text(p.text, 1024);
  return q;
}
export function routeMatch(q: Query, r: Readonly<Route>): boolean {
  return (
    (q.folder === undefined || q.folder === r.folder) &&
    (q.fromUtc === undefined || r.sentUtc >= q.fromUtc) &&
    (q.untilUtc === undefined || r.sentUtc < q.untilUtc)
  );
}
export function bodyMatch(q: Query, m: VisibleMail): boolean {
  if (
    q.text !== undefined &&
    !m.subject.includes(q.text) &&
    !m.preview.includes(q.text)
  )
    return false;
  const f = q.person;
  if (!f) return true;
  return [m.from, ...m.to, ...m.cc].some((p) =>
    f.kind === "name"
      ? p.name === f.value
      : p.address.toLowerCase() === f.value,
  );
}
