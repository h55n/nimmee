import {questionReview} from './model.ts';

const byId = (id: string) => {
  const element = document.getElementById(id);
  if (!element) throw Error('Missing fixture element');
  return element;
};
const panel = byId('panel'), title = byId('panel-title'), status = byId('status');
let scope = {workspace: 'fixture-workspace-a', task: 'fixture-task-1'};
let currentRevision = 1n, kind: 'choice' | 'text' = 'choice';
let attempts = 0, hold = false, mismatch = false;
const releases: Array<() => void> = [];
const vm = questionReview(async (q) => {
  byId('count').textContent = `${++attempts} synthetic answers attempted`;
  const wrong = mismatch;
  mismatch = false;
  if (hold) await new Promise<void>(resolve => releases.push(resolve));
  return {kind: 'fixture-recorded', workspace: q.workspace, task: wrong ? 'wrong-task' : q.task, id: q.id, revision: q.revision};
});

function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, value?: string) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  parent.append(node);
  return node;
}

function button(parent: HTMLElement, label: string, action: () => void, primary = false) {
  const b = add(parent, 'button', label);
  b.type = 'button';
  if (primary) b.className = 'primary';
  b.addEventListener('click', () => { if (panel.contains(b)) action(); });
}

function load() {
  const selection = vm.select(scope);
  if (selection) vm.install(selection, {...scope, id:'fixture-question-1', revision: String(currentRevision), kind,
    prompt: kind === 'choice' ? 'Which fictional folder should the routine use for its summary?' : 'What short label should the fictional summary use?',
    choices: [{id:'weekly',label:'Weekly notes'},{id:'archive',label:'Archive notes'}],
  });
  render();
}

function render() {
  const restoreFocus = panel.contains(document.activeElement);
  panel.replaceChildren();
  const {question: q, mode, draft, answer, online} = vm.read();
  status.textContent = !online ? 'Offline. Reconnect and read the current question. Nothing was queued.' :
    mode === 'empty' ? 'Read the current question to continue. An attempted revision cannot be sent again in this fixture.' :
    mode === 'sending' ? 'Waiting for the synthetic answer result.' :
    mode === 'recorded' ? 'Synthetic answer recorded. Task execution was not resumed.' :
    mode === 'unconfirmed' ? 'Answer result unconfirmed. No retry or resume was queued.' : '';
  if (q) {
    const details = add(panel, 'dl');
    details.setAttribute('aria-label','Selected question context');
    for (const [label,value] of [['Workspace',q.workspace],['Task',q.task],['Question',q.id],['Revision',q.revision]]) {
      add(details,'dt',label); add(details,'dd',value);
    }
    add(panel, 'h3', q.prompt);
    if (mode === 'edit') {
      if (q.kind === 'choice') {
        const fields = add(panel,'fieldset');
        add(fields,'legend','Choose one answer');
        for (const choice of q.choices) {
          const label = add(fields,'label');
          label.className = 'option';
          const radio = add(label,'input');
          radio.type = 'radio'; radio.name = 'answer'; radio.value = choice.id; radio.checked = draft === choice.id;
          radio.addEventListener('change', () => { if (panel.contains(radio) && radio.checked) vm.edit(choice.id); });
          add(label,'span',choice.label);
        }
      } else {
        const label = add(panel,'label','Answer (up to 500 characters)'); label.htmlFor = 'answer';
        const field = add(panel,'textarea'); field.id = 'answer'; field.maxLength = 500; field.value = draft;
        field.addEventListener('input', () => { if (panel.contains(field)) vm.edit(field.value); });
      }
      button(panel,'Review answer',() => {
        if (vm.review()) render();
        else status.textContent = 'Choose one option or enter a valid answer before reviewing.';
      },true);
    } else if (mode === 'review' && answer) {
      const normalized = answer.kind === 'text' ? answer.text :
        q.kind === 'choice' ? q.choices.find(c => c.id === answer.choiceId)?.label ?? '' : '';
      add(panel,'p','Review the exact answer before confirming.').className = 'note';
      add(panel,'p',normalized).className = 'answer';
      const actions = add(panel,'div'); actions.className = 'buttons';
      button(actions,'Back to answer',() => { if (vm.cancel()) render(); });
      button(actions,'Confirm synthetic answer',() => { const pending = vm.confirm(); render(); void pending.then(updated => { if (updated) render(); }); },true);
    }
  }
  if (restoreFocus) title.focus();
}

byId('review-card').addEventListener('keydown', event => {
  if (event.key === 'Escape' && vm.cancel()) {
    event.preventDefault();
    render();
  }
});
byId('load').addEventListener('click',load);
byId('workspace').addEventListener('click',()=>{scope = {...scope,workspace: scope.workspace.endsWith('a') ? 'fixture-workspace-b' : 'fixture-workspace-a'}; load();});
byId('task').addEventListener('click',()=>{scope = {...scope,task: scope.task.endsWith('1') ? 'fixture-task-2' : 'fixture-task-1'}; load();});
byId('revision').addEventListener('click',()=>{currentRevision++; load();});
byId('kind').addEventListener('click',()=>{kind = kind === 'choice' ? 'text' : 'choice'; currentRevision++; load();});
byId('disconnect').addEventListener('click',()=>{vm.setOnline(false); render();});
byId('reconnect').addEventListener('click',()=>{vm.setOnline(true); render();});
byId('hold').addEventListener('click',()=>{hold = true;});
byId('release').addEventListener('click',()=>{hold = false; for (const release of releases.splice(0)) release();});
byId('mismatch').addEventListener('click',()=>{mismatch = true;});
load();
