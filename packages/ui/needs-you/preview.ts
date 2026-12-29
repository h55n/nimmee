import { mountNeedsYou } from './view.ts';
import type { ReviewSelection, Unavailable } from './model.ts';

const mount = document.getElementById('mount');
if (!mount) throw Error('Synthetic inbox mount missing.');
const picks: ReviewSelection[] = [];
let refreshes = 0;
const inbox = mountNeedsYou(mount, {
  onReview: selection => { picks.push(selection); },
  onRefresh: () => { refreshes++; }
});
const viewer = {
  viewerId: 'fake-viewer-id', workspaceId: 'fake-workspace-id', authorizationRevision: 4,
  viewerLabel: 'Sample owner', workspaceLabel: 'Studio workspace'
};
const item = {
  threadId: 'fake-studio-conversation', threadLabel: 'Website launch', itemId: 'fake-item-a', itemVersion: 3,
  kind: 'approval', agentLabel: 'Studio helper', location: 'cloud',
  requestedAt: '2026-05-01T08:50:00.000Z', expiresAt: '2026-05-01T10:00:00.000Z'
};
function detached(value: unknown): unknown { return JSON.parse(JSON.stringify(value)); }
const scope = inbox.begin(detached(viewer));
inbox.receive(detached({
  scope, revision: 1, observedAt: '2026-05-01T09:00:00.000Z', complete: true,
  items: [
    item,
    { ...item, itemId: 'fake-item-b', kind: 'question', agentLabel: 'Planning agent', expiresAt: null },
    { ...item, threadId: 'fake-study-room', threadLabel: 'بحث · Research room', itemId: 'fake-item-c', kind: 'secret', agentLabel: 'Research helper', location: 'unknown' }
  ]
}));
const fixture = {
  begin(identity: unknown) { return inbox.begin(detached(identity)); },
  receive(snapshot: unknown) { return inbox.receive(detached(snapshot)); },
  unavailable(scope: unknown, reason: Unavailable) { inbox.unavailable(detached(scope), reason); },
  dispose() { inbox.dispose(); },
  picks, viewer, item, scope,
  get refreshes() { return refreshes; }
};
declare global {
  interface Window { needsFixture: typeof fixture; }
}
window.needsFixture = fixture;
