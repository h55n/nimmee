export type Scope = Readonly<{ workspace: string; task: string }>;
export type Question = Readonly<Scope & { id: string; revision: string; prompt: string } & (
  { kind: 'choice'; choices: readonly Readonly<{ id: string; label: string }>[] } |
  { kind: 'text' }
)>;
export type Selection = Readonly<{ scope: Scope; generation: number }>;
export type Answer = Readonly<{ kind: 'choice'; choiceId: string } | { kind: 'text'; text: string }>;
export type Submission = Readonly<Scope & { id: string; revision: string; answer: Answer }>;
type Mode = 'empty' | 'edit' | 'review' | 'sending' | 'recorded' | 'unconfirmed';

const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(v);
const revision = (v: unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max &&
  v.trim().length > 0 && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u.test(v);
const row = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const labelKey = (label: string) => label.normalize('NFKC')
  .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
  .replace(/\s+/gu, ' ').trim().toLowerCase();
const keyOf = (q: Question) => JSON.stringify([q.workspace, q.task, q.id]);

export function readQuestion(raw: unknown, scope: Scope): Question | undefined {
  if (!row(raw) || !id(scope.workspace) || !id(scope.task) || raw.workspace !== scope.workspace ||
      raw.task !== scope.task || !id(raw.id) || !revision(raw.revision) || !text(raw.prompt, 500)) return;
  const base = {workspace: scope.workspace, task: scope.task, id: raw.id, revision: raw.revision, prompt: raw.prompt};
  if (raw.kind === 'text') return Object.freeze({...base, kind: 'text'});
  if (raw.kind !== 'choice' || !Array.isArray(raw.choices) || raw.choices.length < 2 || raw.choices.length > 8) return;
  const choices: {id: string; label: string}[] = [];
  const labels = new Set<string>();
  for (const value of raw.choices) {
    if (!row(value) || !id(value.id) || !text(value.label, 120) || choices.some(c => c.id === value.id)) return;
    const label = labelKey(value.label);
    if (!label || labels.has(label)) return;
    labels.add(label);
    choices.push(Object.freeze({id: value.id, label: value.label}));
  }
  return Object.freeze({...base, kind: 'choice', choices: Object.freeze(choices)});
}

export function questionReview(send: (submission: Submission) => Promise<unknown>) {
  let generation = 0;
  let selected: Selection | undefined;
  let online = true;
  let question: Question | undefined;
  let draft = '';
  let answer: Answer | undefined;
  let mode: Mode = 'empty';
  const seen = new Map<string, { question: Question; submitted: boolean }>();

  function clear() { question = undefined; draft = ''; answer = undefined; mode = 'empty'; }
  function select(scope?: Scope) {
    generation++;
    clear();
    selected = online && scope && id(scope.workspace) && id(scope.task) ?
      Object.freeze({scope: Object.freeze({workspace: scope.workspace, task: scope.task}), generation}) : undefined;
    return selected;
  }

  function install(selection: Selection, raw: unknown) {
    if (selection !== selected || !online) return false;
    const fresh = readQuestion(raw, selection.scope);
    if (!fresh) { clear(); return false; }
    const key = keyOf(fresh);
    const old = seen.get(key);
    if (old && BigInt(fresh.revision) < BigInt(old.question.revision)) return false;
    if (old && fresh.revision === old.question.revision) {
      if (JSON.stringify(fresh) !== JSON.stringify(old.question)) { clear(); return false; }
      if (question?.id === fresh.id && question.revision === fresh.revision) return true;
      if (old.submitted) { clear(); return false; }
    }
    if (!old && seen.size >= 64) { clear(); return false; }
    seen.set(key, {question: fresh, submitted: false});
    clear();
    question = fresh;
    mode = 'edit';
    return true;
  }

  function edit(value: string) {
    if (mode !== 'edit') return;
    draft = value.slice(0, 500);
  }

  function review() {
    if (!online || mode !== 'edit' || !question) return false;
    if (question.kind === 'choice') {
      if (!question.choices.some(c => c.id === draft)) return false;
      answer = Object.freeze({ kind: 'choice', choiceId: draft });
    } else {
      const value = draft.trim();
      if (!text(value, 500)) return false;
      answer = Object.freeze({ kind: 'text', text: value });
    }
    mode = 'review';
    return true;
  }

  function cancel() {
    if (mode !== 'review') return false;
    answer = undefined;
    mode = 'edit';
    return true;
  }

  async function confirm() {
    if (!online || mode !== 'review' || !question || !answer || !selected) return false;
    const q = question, origin = selected;
    const entry = seen.get(keyOf(q));
    if (!entry || entry.submitted) return false;
    entry.submitted = true;
    const submission = Object.freeze({workspace: q.workspace, task: q.task, id: q.id, revision: q.revision, answer});
    draft = ''; answer = undefined; mode = 'sending';
    try {
      const result = await send(submission);
      if (selected !== origin || question !== q || mode !== 'sending') return false;
      mode = row(result) && result.kind === 'fixture-recorded' &&
        result.workspace === q.workspace && result.task === q.task &&
        result.id === q.id && result.revision === q.revision ? 'recorded' : 'unconfirmed';
      return true;
    } catch {
      if (selected !== origin || question !== q || mode !== 'sending') return false;
      mode = 'unconfirmed';
      return true;
    }
  }

  return { select, install, edit, review, cancel, confirm,
    setOnline(value: boolean) { if (online !== value) { online = value; select(); } },
    read() { return {scope: selected?.scope, question, draft, answer, mode, online}; },
  };
}
