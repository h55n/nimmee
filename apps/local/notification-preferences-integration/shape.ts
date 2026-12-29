export const categories = ['deadline', 'reply', 'next-step', 'idea'] as const;
export type Category = typeof categories[number];
export const titles = Object.freeze({ deadline: 'Deadline', reply: 'Reply', 'next-step': 'Next step', idea: 'Idea' });
export type Settings = Readonly<{
  categories: readonly Category[]; preview: 'generic' | 'category'; sound: boolean;
  quietHours: null | Readonly<{timeZone: string; startMinute: number; endMinute: number}>;
  attentionLimit: number;
}>;
export type State = Readonly<{revision: number; settings: Settings; today: Readonly<{quiet: boolean; labels: readonly string[]}>}>;
export type Save = Readonly<{expectedRevision: number; key: string; settings: Settings}>;
export type Saved = Readonly<{savedRevision: number; state: State}>;
export const BODY_LIMIT = 4096;
const bad = (): never => {throw new Error('Invalid fixture data');};
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return bad();
  const entries = Object.getOwnPropertyDescriptors(value);
  if (Object.getOwnPropertySymbols(value).length || Object.keys(entries).length !== keys.length ||
      keys.some(key => !Object.hasOwn(entries,key) || !Object.hasOwn(entries[key], 'value'))) return bad();
  return Object.fromEntries(keys.map(key => [key, entries[key].value]));
}
function integer(value: unknown, min: number, max: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : bad();
}
function bool(value: unknown): boolean {return typeof value === 'boolean' ? value : bad();}
export function parseSettings(value: unknown): Settings {
  const r = exact(value, ['categories','preview','sound','quietHours','attentionLimit']);
  if (!Array.isArray(r.categories) || r.categories.length > categories.length ||
      (r.preview !== 'generic' && r.preview !== 'category')) return bad();
  const selected = Array.from(r.categories);
  if (selected.some(c => !categories.some(v => v === c)) || new Set(selected).size !== selected.length) return bad();
  let quietHours: Settings['quietHours'] = null;
  if (r.quietHours !== null) {
    const q = exact(r.quietHours,['timeZone','startMinute','endMinute']);
    if (typeof q.timeZone !== 'string' || q.timeZone.length > 96 ||
        (q.timeZone !== 'UTC' && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/u.test(q.timeZone))) return bad();
    new Intl.DateTimeFormat('en-US',{timeZone:q.timeZone});
    const startMinute = integer(q.startMinute,0,1439), endMinute = integer(q.endMinute,0,1439);
    if (startMinute === endMinute) return bad();
    quietHours = Object.freeze({timeZone:q.timeZone,startMinute,endMinute});
  }
  return Object.freeze({categories:Object.freeze(categories.filter(c => selected.includes(c))), preview:r.preview,
    sound:bool(r.sound), quietHours, attentionLimit:integer(r.attentionLimit,0,3)});
}
export function parseSave(value: unknown): Save {
  const r = exact(value,['expectedRevision','key','settings']);
  if (typeof r.key !== 'string' || !/^[A-Za-z0-9-]{1,128}$/u.test(r.key)) return bad();
  return Object.freeze({expectedRevision:integer(r.expectedRevision,0,Number.MAX_SAFE_INTEGER-1), key:r.key,settings:parseSettings(r.settings)});
}
export function parseState(value: unknown): State {
  const r = exact(value,['revision','settings','today']), settings = parseSettings(r.settings);
  const t = exact(r.today,['quiet','labels']), quiet = bool(t.quiet);
  if (!Array.isArray(t.labels) || t.labels.length > settings.attentionLimit ||
      ((quiet || !settings.categories.length) && t.labels.length)) return bad();
  const labels = Array.from(t.labels);
  const allowed = settings.preview === 'generic' ? ['Notification'] : settings.categories.map(c => titles[c]);
  if (labels.some(label => typeof label !== 'string' || !allowed.includes(label))) return bad();
  return Object.freeze({revision:integer(r.revision,0,Number.MAX_SAFE_INTEGER),settings,today:Object.freeze({quiet,labels:Object.freeze(labels as string[])})});
}
export function parseSaved(value: unknown): Saved {
  const r = exact(value,['savedRevision','state']), state = parseState(r.state);
  return Object.freeze({savedRevision:integer(r.savedRevision,1,state.revision),state});
}
