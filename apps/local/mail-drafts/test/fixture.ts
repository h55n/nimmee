import type { DraftContent, Subject } from '../validation.ts';
export const owner:Subject={workspaceId:'w1',hostId:'h1',actorId:'a1',provider:'mail-service',accountId:'acct1',authorityRevision:1,accountRevision:1};
export const content:DraftContent={to:['primary@example.test'],cc:['copy@example.test'],bcc:['hidden@example.test'],subject:'Private draft',body:'Line one\nLine two',attachments:[{artifactId:'artifact1',digest:'a'.repeat(64)}]};
export const create={id:'draft1',key:'create1',content};
