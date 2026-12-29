import { NeedsYouModel, requestTitle, sameScope, type InboxView, type ReviewSelection, type Unavailable } from './model.ts';

export type NeedsYouActions = Readonly<{
  onReview: (selection: ReviewSelection) => void;
  onRefresh?: () => void;
}>;
function utcText(value: string): string { return value.replace('T', ' ').replace('Z', ' UTC'); }
const availability = {
  loading: 'Loading pending requests.',
  offline: 'Disconnected. Pending count unavailable.',
  error: 'Could not check pending requests. Count unavailable.',
  unknown: 'Pending count unavailable. A fresh check is needed.'
} as const;

export function mountNeedsYou(container: HTMLElement, actions: NeedsYouActions) {
  const doc = container.ownerDocument;
  const windowRef = doc.defaultView;
  if (!windowRef) throw Error('Needs You requires a document window.');
  const win = windowRef;
  const model = new NeedsYouModel(() => win.performance.now());
  const idPrefix = 'needs-you-' + win.crypto.randomUUID();
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const element = doc.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  }
  function isolated(text: string): HTMLElement { return el('bdi', text); }
  function time(value: string): HTMLTimeElement {
    const element = el('time', utcText(value));
    element.dateTime = value;
    return element;
  }
  const panel = el('aside');
  panel.className = 'needs-you';
  panel.setAttribute('aria-label', 'Needs you');
  const header = el('header');
  header.className = 'needs-you-header';
  const heading = el('h2', 'Needs you');
  heading.tabIndex = -1;
  const status = el('p');
  status.className = 'needs-you-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('aria-atomic', 'true');
  const scopeText = el('p');
  scopeText.className = 'needs-you-scope';
  scopeText.hidden = true;
  const observed = el('p');
  observed.className = 'needs-you-observed';
  observed.hidden = true;
  const body = el('div');
  body.className = 'needs-you-body';
  header.append(heading, status, scopeText, observed);
  panel.append(header, body);
  container.append(panel);

  let active = true;
  let shown: InboxView | undefined;
  let timer: number | undefined;
  let buttons = new Map<string, HTMLButtonElement>();
  let activeRefresh: HTMLButtonElement | undefined;
  function attached(node: HTMLElement): boolean {
    return active && container.isConnected && panel.parentElement === container &&
      panel.isConnected && node.isConnected && panel.contains(node);
  }
  function currentText(text: string) {
    if (status.textContent !== text) status.textContent = text;
  }
  function arm() {
    if (timer !== undefined) win.clearTimeout(timer);
    timer = undefined;
    const remaining = model.remainingMs();
    if (remaining !== null) timer = win.setTimeout(render, Math.max(1, remaining));
  }
  function render() {
    if (!active) return;
    let state = model.view();
    arm();
    state = model.view();
    if (state === shown) return;
    const old = shown;
    const oldRefresh = activeRefresh;
    const focused = doc.activeElement;
    const hadFocus = focused !== null && panel.contains(focused);
    const focusedKey = [...buttons.entries()].find(([, button]) => button === focused)?.[0];
    const retainFocus = hadFocus && sameScope(old?.scope ?? null, state.scope);
    shown = state;
    buttons = new Map();
    activeRefresh = undefined;
    body.replaceChildren();
    scopeText.replaceChildren();
    observed.replaceChildren();
    scopeText.hidden = observed.hidden = true;

    if (state.status !== 'current') {
      currentText(availability[state.status]);
      panel.setAttribute('data-state', state.status);
      const note = el('p',
        state.status === 'loading' ? 'Checking the current workspace.' :
        'Reconnect or refresh to see current requests. No previous requests are displayed.');
      note.className = 'needs-you-note';
      body.append(note);
      if (state.status !== 'loading' && actions.onRefresh) {
        const refresh = el('button', 'Refresh inbox');
        refresh.type = 'button';
        refresh.className = 'button needs-you-refresh';
        activeRefresh = refresh;
        refresh.addEventListener('click', () => {
          if (!attached(refresh) || refresh !== activeRefresh || model.view() !== state) { render(); return; }
          if (doc.visibilityState === 'hidden') { retire(); return; }
          try { actions.onRefresh?.(); }
          catch { if (state.scope) model.unavailable(state.scope, 'error'); render(); }
        });
        body.append(refresh);
      }
    } else {
      panel.setAttribute('data-state', 'current');
      currentText(state.count === 1 ? '1 pending request' : state.count + ' pending requests');
      scopeText.append(isolated(state.workspaceLabel), ' · ', isolated(state.viewerLabel));
      scopeText.hidden = false;
      observed.append('Host checked ', time(state.observedAt));
      observed.hidden = false;
      if (!state.count) {
        const note = el('p', 'No requests need your attention in this workspace.');
        note.className = 'needs-you-note';
        body.append(note);
      }
      let index = 0;
      for (const group of state.groups) {
        const section = el('section');
        section.className = 'needs-you-group';
        const h = el('h3');
        h.id = idPrefix + '-group-' + index;
        h.append(isolated(group.label), el('span', String(group.rows.length)));
        section.append(h);
        const list = el('ul');
        for (const row of group.rows) {
          const id = idPrefix + '-row-' + ++index;
          const item = el('li');
          const button = el('button');
          button.type = 'button';
          button.className = 'needs-you-row';
          const main = el('span');
          main.className = 'needs-you-main';
          const title = el('strong', requestTitle[row.kind]);
          title.id = id + '-title';
          const agent = el('span');
          agent.className = 'needs-you-agent';
          agent.id = id + '-agent';
          agent.append(isolated(row.agentLabel), ' · ', row.location === 'cloud' ? 'Cloud' : row.location === 'device' ? 'Device' : 'Location unknown');
          const dates = el('span');
          dates.className = 'needs-you-dates';
          dates.id = id + '-dates';
          const requested = el('span');
          requested.append('Requested ', time(row.requestedAt));
          const expiry = el('span');
          expiry.append(row.expiresAt === null ? 'No expiry reported' : 'Expires ');
          if (row.expiresAt !== null) expiry.append(time(row.expiresAt));
          dates.append(requested, expiry);
          main.append(title, agent, dates);
          const review = el('span', 'Open review ' + index + ' of ' + state.count);
          review.id = id + '-review';
          button.setAttribute('aria-labelledby', [title.id, h.id, agent.id, dates.id, review.id].join(' '));
          review.className = 'needs-you-review';
          button.append(main, review);
          buttons.set(row.key, button);
          button.addEventListener('click', () => {
            const mountedRow = attached(button) && buttons.get(row.key) === button &&
              button.parentElement === item && item.parentElement === list && list.parentElement === section &&
              section.parentElement === body && body.parentElement === panel;
            if (!mountedRow) { render(); return; }
            if (doc.visibilityState === 'hidden') { retire(); return; }
            const selected = model.select(row.selection);
            if (!selected) { render(); return; }
            try { actions.onReview(selected); }
            catch { if (model.select(selected)) model.unavailable(selectedScope(selected), 'error'); render(); }
          });
          item.append(button);
          list.append(item);
        }
        section.append(list);
        body.append(section);
      }
    }
    if (hadFocus) {
      if (retainFocus && focusedKey && buttons.has(focusedKey)) buttons.get(focusedKey)?.focus({ preventScroll: true });
      else if (retainFocus && focused === oldRefresh && activeRefresh) activeRefresh.focus({ preventScroll: true });
      else heading.focus({ preventScroll: true });
    }
  }
  function selectedScope(selection: ReviewSelection) {
    return {
      viewerId: selection.viewerId, workspaceId: selection.workspaceId,
      authorizationRevision: selection.authorizationRevision, challenge: selection.challenge
    };
  }
  function retire() {
    const state = model.view();
    if (state.scope) model.unavailable(state.scope, 'unknown');
    render();
  }
  function visibility() { if (doc.visibilityState === 'hidden') retire(); }
  function pageShow(event: PageTransitionEvent) { if (event.persisted) retire(); }
  doc.addEventListener('visibilitychange', visibility);
  win.addEventListener('pageshow', pageShow);
  render();
  return {
    begin(identity: unknown) {
      if (!active) return null;
      const scope = model.begin(identity);
      if (scope && doc.visibilityState === 'hidden') model.unavailable(scope, 'unknown');
      render();
      return scope;
    },
    receive(snapshot: unknown) {
      if (!active) return false;
      if (doc.visibilityState === 'hidden') { retire(); return false; }
      const accepted = model.receive(snapshot);
      render();
      return accepted;
    },
    unavailable(scope: unknown, reason: Unavailable) {
      if (active) { model.unavailable(scope, reason); render(); }
    },
    dispose() {
      if (!active) return;
      active = false;
      const current = model.view();
      if (current.scope) model.unavailable(current.scope, 'unknown');
      if (timer !== undefined) win.clearTimeout(timer);
      doc.removeEventListener('visibilitychange', visibility);
      win.removeEventListener('pageshow', pageShow);
      panel.remove();
      buttons.clear();
      activeRefresh = undefined;
      shown = undefined;
    }
  };
}
