// Each declaration drives the runtime parser, inferred TS type and printable JSON Schema.
export type Schema = Readonly<Record<string, unknown>>;
export interface Codec<T> { readonly schema: Schema; read(value: unknown): T }
export type Value<C> = C extends Codec<infer T> ? T : never;
type Fields = Readonly<Record<string, Codec<unknown>>>;
type Shape<F extends Fields> = { [K in keyof F]: Value<F[K]> };

export class WireError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 422) { super(code); this.code = code; this.status = status; }
}
export function fail(code = "invalid_input", status = 422): never { throw new WireError(code, status); }

function isRecord(x: unknown): x is Record<string, unknown> {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const proto = Object.getPrototypeOf(x);
  return proto === Object.prototype || proto === null;
}
export function literal<const V extends string | number>(value: V): Codec<V> {
  return {schema: {const: value}, read(x) { return x === value ? value : fail(); }};
}
export function string(min: number, max: number, pattern?: RegExp): Codec<string> {
  return {
    schema: {type: "string", minLength: min, maxLength: max, ...(pattern && {pattern: pattern.source})},
    read(x) {
      // A Unicode scalar can use two UTF-16 code units. Reject obvious excess before allocating.
      if (typeof x !== "string" || x.length > 2 * max) return fail();
      const n = Array.from(x).length;
      return n >= min && n <= max && (!pattern || pattern.test(x)) ? x : fail();
    },
  };
}
export function list<T>(item: Codec<T>, min: number, max: number, unique = false): Codec<T[]> {
  return {
    schema: {type: "array", items: item.schema, minItems: min, maxItems: max, ...(unique && {uniqueItems:true})},
    read(x) {
      if (!Array.isArray(x) || x.length < min || x.length > max) return fail();
      const values = Array.from(x, value => item.read(value));
      // unique is only used for primitive identifier arrays.
      if (unique && new Set(values).size !== values.length) return fail();
      return values;
    },
  };
}
export function object<const F extends Fields>(fields: F, response = false): Codec<Shape<F>> {
  const keys = Object.keys(fields);
  return {
    schema: {type:"object", properties:Object.fromEntries(keys.map(k => [k,fields[k].schema])),
      required:keys, additionalProperties:response},
    read(x) {
      if (!isRecord(x) || (!response && Object.keys(x).some(k => !Object.hasOwn(fields,k)))) return fail();
      const out = Object.fromEntries(keys.map(k => {
        if (!Object.hasOwn(x,k)) return fail();
        return [k,fields[k].read(x[k])];
      }));
      // Only declared fields are projected, including when additive response fields are allowed.
      return out as Shape<F>;
    },
  };
}
export function choices<const T extends readonly string[]>(...values: T): Codec<T[number]> {
  return {schema:{enum:values},read(x) {return typeof x === "string" && values.includes(x) ? x : fail();}};
}

const opaquePattern = /^[^\u0000-\u001f\u007f\uD800-\uDFFF]+(?![\s\S])/u;
export const id = string(1,256,opaquePattern);
export const cursor = string(1,512,opaquePattern);
export const ordinal = string(1,18,/^(?:0|[1-9][0-9]*)(?![\s\S])/);
export const hash = string(64,64,/^[a-f0-9]{64}$/);
export const instant: Codec<string> = {
  schema:{type:"string",format:"date-time",pattern:"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$"},
  read(x) {
    if (typeof x !== "string" || x.length !== 24) return fail();
    const time = Date.parse(x);
    return Number.isFinite(time) && new Date(time).toISOString() === x ? x : fail();
  },
};
