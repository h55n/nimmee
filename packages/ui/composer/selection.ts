import { createComposer, type Context, type Draft } from "./model.ts";
import { createMentionPicker, type Projection } from "../mentions/model.ts";
import { createSlashCompletion, validateSnapshot, type Command } from "../slash-completion/model.ts";

type Member = Readonly<{id:string; name:string; detail:string; mentionable:boolean}>;
export type Selection = Readonly<{
  context: Context;
  commands: readonly Command[];
  rosterRevision: string;
  members: readonly Member[];
}>;
type Host = {
  current(): Selection | null;
  append(expected: Selection, text: string, recipients: Projection, signal: AbortSignal): Promise<"accepted"|"refused">;
};

export function bindComposer(host: Host) {
  const selected = host.current();
  if (!selected?.context.available) throw Error("Choose an available conversation.");
  const {context, commands, rosterRevision, members} = selected;
  const {viewer, workspace, thread, revision} = context.scope;
  const roster = {scope:{viewer, workspace, thread, authorizationRevision:revision}, rosterRevision, members};
  let submitting = false, invalidDraft = false, retired = false, choosing = false, composing = false;
  function current() {
    if (retired) return false;
    try { if (host.current() === selected && !retired) return true; } catch {}
    close();
    return false;
  }
  const mentions = createMentionPicker({current:()=>current() ? roster : null});
  const composer = createComposer({
    current:()=>current() ? context : null,
    async submit(request, signal) {
      const recipients = mentions.project(mentions.view().version);
      if (!recipients || !current() || choosing || composing || signal.aborted) return "refused";
      return host.append(selected, request.text, recipients, signal);
    }
  });
  const editable = () => {
    const state = composer.view().state;
    return current() && !submitting && (state === "idle" || state === "refused");
  };
  const slash = createSlashCompletion({
    current:()=> editable() && !choosing ? {scope:context.scope, enabled:true, draft:composer.view().draft, commands} : null,
    replaceDraft({before, after}) {
      const draft = composer.view().draft;
      if (choosing || composing || draft.text !== before.text ||
          draft.selection.start !== before.selection.start || draft.selection.end !== before.selection.end ||
          !editable() || composer.view().draft !== draft) return false;
      return composer.setDraft(after);
    }
  });
  function close() {
    retired = true;
    composer.dispose();
    mentions.dispose();
    slash.dispose();
  }
  function menu(open:boolean) {
    if (!editable() || composing) return false;
    choosing = open;
    if (open) slash.disconnect();
    else slash.refresh();
    return true;
  }
  function view() {
    if (!current()) { close(); return null; }
    const result = {submitting, invalidDraft, composer:composer.view(), mentions:mentions.view(), slash:slash.view(), choosing, composing};
    return current() ? result : null;
  }
  if (!composer.refresh() || !mentions.view().connected) {
    close();
    throw Error("Conversation unavailable.");
  }
  slash.refresh();
  return Object.freeze({
    view, close, menu,
    edit(draft:Draft) {
      if (!editable() || choosing) return false;
      const valid = validateSnapshot({scope:context.scope, enabled:true, draft, commands});
      invalidDraft = !valid;
      if (!valid) { slash.disconnect(); return false; }
      if (!composer.setDraft(valid.draft)) { invalidDraft = true; return false; }
      slash.refresh();
      return current();
    },
    composition(value:boolean) { composing = value; slash.setComposing(value); },
    choose(version:number,index:number) {
      if (!choosing || composing || !editable() || !mentions.choose(version,index)) return false;
      return menu(false);
    },
    search(version:number,text:string) { return choosing && !composing && editable() && mentions.setQuery(version,text); },
    remove(version:number,index:number) { return editable() && !composing && mentions.remove(version,index); },
    complete(generation:number,key:string) {
      return !choosing && !composing && editable() && slash.accept({generation,key});
    },
    dismiss() { slash.dismiss(); },
    async submit() {
      if (invalidDraft || !editable() || choosing || composing || slash.view().active || !mentions.view().canProject) return false;
      submitting = true;
      try {
        const accepted = await composer.submit();
        if (!current()) { close(); return false; }
        if (accepted) {
          let state = mentions.view();
          while (state.selected.length && mentions.remove(state.version,0)) state = mentions.view();
        }
        return accepted;
      } finally {
        submitting = false;
        if (!retired) slash.refresh();
      }
    }
  });
}
