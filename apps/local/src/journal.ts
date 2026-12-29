import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { types } from 'node:util';
import { JournalError, journalSchema, openDatabase, transaction } from './database.ts';
import { digest, FakeNoteProvider, intentDigest } from './fake-provider.ts';
import type { NoteIntent } from './fake-provider.ts';
type Row = Record<string, unknown>;
type EffectResolution =
    | { runId: string; effectId: string; outcome: 'absent' }
    | { runId: string; effectId: string; outcome: 'applied'; receipt: string };
const lapsedDecision = Symbol('lapsedDecision');

function effectResolution(value: unknown): EffectResolution | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
        return null;
    const data = value as Record<string, unknown>;
    if (typeof data.runId !== 'string' || typeof data.effectId !== 'string' || !/^[0-9a-f]{64}$/.test(data.effectId))
        return null;
    if (data.outcome === 'absent' && Object.keys(data).length === 3)
        return { runId: data.runId, effectId: data.effectId, outcome: 'absent' };
    if (data.outcome === 'applied' && Object.keys(data).length === 4 &&
        typeof data.receipt === 'string' && /^[-A-Za-z0-9_:.]{1,128}$/.test(data.receipt))
        return { runId: data.runId, effectId: data.effectId, outcome: 'applied', receipt: data.receipt };
    return null;
}
export interface AppendBody {
    id: string;
    parts: {
        kind: 'text';
        text: string;
    }[];
    mentions: string[];
}
export interface RunView {
    id: string;
    state: 'queued' | 'running' | 'waiting' | 'cancelled' | 'succeeded' | 'failed';
    version: string;
    approval?: {
        id: string;
        digest: string;
        expiresAt: string;
        status: string;
        intent: NoteIntent;
    };
    effect: string;
    receipt?: string;
}
export interface EventV1 {
    v: 1;
    id: string;
    workspaceId: string;
    epoch: string;
    seq: string;
    at: string;
    type: string;
    aggregate: {
        kind: 'run' | 'effect';
        id: string;
        version: string;
    };
    causeId: string;
    traceId: string;
    data: Record<string, unknown>;
}
export interface Delta {
    runId: string;
    generation: string;
    offset: string;
    text: string;
}
export type FaultPoint = 'before_accept_commit' | 'after_prepare' | 'before_decision_commit' | 'after_decision_commit' | 'after_dispatch_intent' | 'after_provider_commit' | 'after_receipt';
interface Hooks {
    now?: () => number;
    fault?: (p: FaultPoint) => void;
}
function ident(x: unknown): asserts x is string {
    if (typeof x !== 'string' || !/^[-A-Za-z0-9_:.]{1,128}$/.test(x))
        throw new JournalError('invalid_id');
}
function recordWith(v: unknown, keys: string[]): asserts v is Record<string, unknown> {
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== keys.length || keys.some(k => !Object.hasOwn(v, k)))
        throw new JournalError('invalid_fields');
}
function appendBody(v: unknown): asserts v is AppendBody {
    recordWith(v, ['id', 'parts', 'mentions']);
    ident(v.id);
    if (!Array.isArray(v.parts) || v.parts.length !== 1 || !Array.isArray(v.mentions) || v.mentions.length !== 1)
        throw new JournalError('unsupported_fixture_shape');
    recordWith(v.parts[0], ['kind', 'text']);
    const p = v.parts[0];
    if (p.kind !== 'text' || typeof p.text !== 'string' || !p.text.trim() || Buffer.byteLength(p.text) > 8192)
        throw new JournalError('invalid_text');
    ident(v.mentions[0]);
}
function natural(x: unknown): asserts x is string {
    if (typeof x !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(x) || !Number.isSafeInteger(Number(x)))
        throw new JournalError('invalid_integer');
}
export type PendingApprovalScope = Readonly<{ workspace: string; owner: string; thread: string; agent: string }>;
export type PendingApprovalRow = Readonly<{
    runId: string; approvalId: string; digest: string; thread: string; agent: string;
    version: string; requestedAt: string; expiresAt: string;
}>;
export type PendingApprovalProjection = Readonly<{
    scope: PendingApprovalScope; revision: string; observedAt: string; rows: readonly PendingApprovalRow[];
}>;
export type HistoryState = RunView['state'];
export type HistoryCursor = Readonly<{ anchorSeq: string; revision: string; beforeSeq: string | null }>;
export type HistoryRow = Readonly<{ runId: string; createdSeq: string; createdAt: string; state: HistoryState;
    stateChangedAt: string; version: string }>;
export type HistoryAgent = Readonly<{ agentId: string; location: 'device'; total: number;
    statusCounts: Readonly<Record<HistoryState,number>> }>;
export type JournalHistoryPage = Readonly<{ scope: PendingApprovalScope; anchorSeq: string; revision: string;
    observedAt: string; agent: HistoryAgent; rows: readonly HistoryRow[]; nextCursor: HistoryCursor | null }>;
export type DirectoryMessage = Readonly<{messageId:string;author:'member';text:string;createdAt:string;status:Readonly<{state:HistoryState;changedAt:string}>}>;
export type DirectoryMessageCursor = Readonly<{anchorSeq:string;revision:string;beforeSeq:string}>;
export type JournalDirectoryMessagePage = Readonly<{messages:readonly DirectoryMessage[];nextCursor:DirectoryMessageCursor|null}>;
function directoryCursor(value:unknown):DirectoryMessageCursor|null {
    if(value===null)return null;
    if(!value||typeof value!=='object'||types.isProxy(value)||Array.isArray(value))throw new JournalError('invalid_fields');
    const proto=Object.getPrototypeOf(value), keys=['anchorSeq','revision','beforeSeq'];
    if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(value).length!==keys.length)throw new JournalError('invalid_fields');
    const get=(key:string):unknown=>{const field=Object.getOwnPropertyDescriptor(value,key);if(!field||!field.enumerable||!Object.hasOwn(field,'value'))throw new JournalError('invalid_fields');return field.value;};
    const anchorSeq=get('anchorSeq'),revision=get('revision'),beforeSeq=get('beforeSeq');
    if(!projectionVersion(anchorSeq,true)||typeof revision!=='string'||!/^[0-9a-f]{64}$/.test(revision)||!projectionVersion(beforeSeq,true)||Number(beforeSeq)>Number(anchorSeq))throw new JournalError('invalid_fields');
    return Object.freeze({anchorSeq,revision,beforeSeq});
}
const historyCap = 4096;
const historyStates = new Set<HistoryState>(['queued','running','waiting','cancelled','succeeded','failed']);
function historyState(value: unknown): value is HistoryState {
    return typeof value === 'string' && historyStates.has(value as HistoryState);
}
function historyCursor(value: unknown): HistoryCursor | null {
    if (value === null)
        return null;
    if (!value || typeof value !== 'object' || Array.isArray(value) || types.isProxy(value))
        throw new JournalError('invalid_fields');
    const keys = ['anchorSeq','revision','beforeSeq'] as const, proto = Object.getPrototypeOf(value);
    if ((proto !== Object.prototype && proto !== null) || Reflect.ownKeys(value).length !== keys.length)
        throw new JournalError('invalid_fields');
    const out = Object.create(null) as Record<typeof keys[number],unknown>;
    for (const key of keys) {
        const field = Object.getOwnPropertyDescriptor(value,key);
        if (!field || !field.enumerable || !Object.hasOwn(field,'value'))
            throw new JournalError('invalid_fields');
        out[key]=field.value;
    }
    if (!projectionVersion(out.anchorSeq) || !projectionVersion(out.revision) ||
        !(out.beforeSeq === null || projectionVersion(out.beforeSeq,true)) ||
        (out.anchorSeq === '0') !== (out.revision === '0') ||
        Number(out.revision) < Number(out.anchorSeq) ||
        (out.beforeSeq !== null && Number(out.beforeSeq)>Number(out.anchorSeq)))
        throw new JournalError('invalid_fields');
    return Object.freeze({anchorSeq:out.anchorSeq,revision:out.revision,beforeSeq:out.beforeSeq});
}
const historyCohort=`
    WITH scoped AS MATERIALIZED (
        SELECT workspace,id,state,version FROM run
        WHERE workspace=? AND conversation=? AND agent=?
    ), stats AS MATERIALIZED (
        SELECT r.id,
            COUNT(CASE WHEN e.kind='run.queued' AND e.version=1 THEN 1 END) AS created_count,
            MIN(CASE WHEN e.kind='run.queued' AND e.version=1 THEN e.seq END) AS creation_seq,
            MIN(CASE WHEN e.kind='run.queued' AND e.version=1 THEN e.at END) AS created_at,
            COUNT(CASE WHEN e.kind='run.'||r.state AND e.version=r.version THEN 1 END) AS current_count,
            MIN(CASE WHEN e.kind='run.'||r.state AND e.version=r.version THEN e.seq END) AS current_seq,
            MIN(CASE WHEN e.kind='run.'||r.state AND e.version=r.version THEN e.at END) AS state_at,
            MAX(e.seq) AS high_water
        FROM events e CROSS JOIN run r ON r.workspace=e.workspace AND r.id=e.run_id
        WHERE e.workspace=? AND r.conversation=? AND r.agent=? GROUP BY r.id
    ), created AS (
        SELECT r.*,COALESCE(s.created_count,0) AS created_count,s.creation_seq,s.created_at,
            COALESCE(s.current_count,0) AS current_count,s.current_seq,s.state_at,s.high_water
        FROM scoped r LEFT JOIN stats s ON s.id=r.id
    ), cohort AS (
        SELECT * FROM created WHERE created_count<>1 OR creation_seq IS NULL
            OR ? IS NULL OR creation_seq<=CAST(? AS INTEGER)
    )
`;
const pendingProjectionCap = 100;
function projectionId(v: unknown): v is string {
    return typeof v === 'string' && v.length >= 1 && v.length <= 128 && !/[^-A-Za-z0-9_:.]/.test(v);
}
function projectionScope(v: unknown): PendingApprovalScope {
    if (!v || typeof v !== 'object' || Array.isArray(v) || types.isProxy(v))
        throw new JournalError('invalid_fields');
    const proto = Object.getPrototypeOf(v), keys = ['workspace', 'owner', 'thread', 'agent'] as const;
    if ((proto !== Object.prototype && proto !== null) || Reflect.ownKeys(v).length !== keys.length)
        throw new JournalError('invalid_fields');
    const out = Object.create(null) as Record<typeof keys[number], string>;
    for (const key of keys) {
        const field = Object.getOwnPropertyDescriptor(v, key);
        if (!field || !field.enumerable || !Object.hasOwn(field, 'value') || !projectionId(field.value))
            throw new JournalError('invalid_fields');
        out[key] = field.value;
    }
    return Object.freeze(out);
}
function projectionVersion(v: unknown, positive = false): v is string {
    return typeof v === 'string' && /^[0-9]{1,16}$/.test(v) && Number.isSafeInteger(Number(v)) &&
        String(Number(v)) === v && (!positive || Number(v) > 0);
}
function projectionInstant(v: unknown): v is string {
    if (typeof v !== 'string' || v.length !== 24 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v))
        return false;
    const ms = Date.parse(v);
    return Number.isFinite(ms) && ms >= 0 && new Date(ms).toISOString() === v;
}
function waitingDetail(v: unknown, approvalId: string): boolean {
    return typeof v === 'string' && v === JSON.stringify({reason:'approval', approvalId});
}
export class LocalJournal {
    readonly #db: DatabaseSync;
    readonly #workspace: string;
    readonly #owner: string;
    readonly #now: () => number;
    readonly #fault: (p: FaultPoint) => void;
    constructor(file: string, workspace: string, owner: string, hooks: Hooks = {}) {
        ident(workspace);
        ident(owner);
        this.#workspace = workspace;
        this.#owner = owner;
        this.#now = hooks.now ?? Date.now;
        this.#fault = hooks.fault ?? (() => { });
        this.#db = openDatabase(file, 0x4e4d4a31, journalSchema);
        try {
            transaction(this.#db, () => {
                this.#db.prepare('INSERT OR IGNORE INTO binding VALUES(1,?,?)').run(workspace, owner);
                const b = this.#db.prepare('SELECT workspace,owner FROM binding WHERE singleton=1').get();
                if (b?.workspace !== workspace || b.owner !== owner)
                    throw new JournalError('not_found');
            });
        }
        catch (e) {
            this.#db.close();
            throw e;
        }
    }
    close(): void { this.#db.close(); }
    #projectionScope(value: unknown): PendingApprovalScope {
        const scope = projectionScope(value);
        if (scope.workspace !== this.#workspace || scope.owner !== this.#owner)
            throw new JournalError('not_found');
        return scope;
    }
    assertRunScope(value: unknown, runId: unknown): void {
        const scope = this.#projectionScope(value);
        if (!projectionId(runId))
            throw new JournalError('invalid_id');
        const row = this.#db.prepare(`
            SELECT 1 FROM binding b JOIN run r ON r.workspace=b.workspace
            WHERE b.singleton=1 AND b.workspace=? AND b.owner=?
              AND r.conversation=? AND r.agent=? AND r.id=?`
        ).get(scope.workspace, scope.owner, scope.thread, scope.agent, runId);
        if (!row)
            throw new JournalError('not_found');
    }
    pendingApprovalProjection(value: unknown): PendingApprovalProjection {
        const scope = this.#projectionScope(value);
        const now = this.#now();
        if (!Number.isSafeInteger(now) || Object.is(now, -0) || now < 0 || now > 253402300799999)
            throw new JournalError('projection_unavailable');
        const observedAt = new Date(now).toISOString();
        const selected = this.#db.prepare(`
            WITH pending AS (
                SELECT rowid AS position, workspace, id, conversation, agent, version, state, approval, effect,
                    approval_id, approval_digest, approval_expiry
                FROM run WHERE workspace=? AND conversation=? AND agent=?
                    AND (state='waiting' OR approval='pending')
                ORDER BY rowid LIMIT ?
            ), high_water AS (
                SELECT CAST(COALESCE(MAX(e.seq),0) AS TEXT) AS revision
                FROM events e JOIN run r ON r.workspace=e.workspace AND r.id=e.run_id
                WHERE r.workspace=? AND r.conversation=? AND r.agent=?
            )
            SELECT h.revision, p.id AS run_id, p.conversation, p.agent, CAST(p.version AS TEXT) AS version,
                p.state, p.approval, p.effect, p.approval_id, p.approval_digest, p.approval_expiry,
                (SELECT COUNT(*) FROM (SELECT 1 FROM events e WHERE e.workspace=p.workspace AND e.run_id=p.id
                    AND e.kind='run.waiting' AND e.version=p.version LIMIT 2)) AS waiting_count,
                (SELECT e.at FROM events e WHERE e.workspace=p.workspace AND e.run_id=p.id
                    AND e.kind='run.waiting' AND e.version=p.version LIMIT 1) AS requested_at,
                (SELECT CASE WHEN length(e.detail)<=1024 THEN e.detail ELSE NULL END FROM events e
                    WHERE e.workspace=p.workspace AND e.run_id=p.id AND e.kind='run.waiting' AND e.version=p.version LIMIT 1) AS waiting_detail
            FROM binding b CROSS JOIN high_water h LEFT JOIN pending p ON p.workspace=b.workspace
            WHERE b.singleton=1 AND b.workspace=? AND b.owner=? ORDER BY p.position
        `).all(scope.workspace, scope.thread, scope.agent, pendingProjectionCap + 1,
            scope.workspace, scope.thread, scope.agent, scope.workspace, scope.owner);
        if (selected.length === 0)
            throw new JournalError('not_found');
        if (selected.length > pendingProjectionCap || !projectionVersion(selected[0].revision))
            throw new JournalError('projection_unavailable');
        const revision = selected[0].revision;
        const rows: PendingApprovalRow[] = [];
        const seenRuns = new Set<string>(), seenApprovals = new Set<string>();
        for (const row of selected) {
            if (row.revision !== revision)
                throw new JournalError('projection_unavailable');
            if (row.run_id === null && selected.length === 1)
                continue;
            if (!projectionId(row.run_id) || !projectionId(row.approval_id) ||
                row.conversation !== scope.thread || row.agent !== scope.agent || row.state !== 'waiting' ||
                row.approval !== 'pending' || row.effect !== 'none' ||
                !projectionVersion(row.version, true) || typeof row.approval_digest !== 'string' ||
                row.approval_digest.length !== 64 || /[^0-9a-f]/.test(row.approval_digest) ||
                row.waiting_count !== 1 || !projectionInstant(row.requested_at) || !projectionInstant(row.approval_expiry) ||
                row.requested_at > observedAt || row.approval_expiry <= row.requested_at ||
                !waitingDetail(row.waiting_detail, row.approval_id) ||
                seenRuns.has(row.run_id) || seenApprovals.has(row.approval_id))
                throw new JournalError('projection_unavailable');
            seenRuns.add(row.run_id); seenApprovals.add(row.approval_id);
            if (row.approval_expiry > observedAt)
                rows.push(Object.freeze({ runId: row.run_id, approvalId: row.approval_id, digest: row.approval_digest,
                    version: row.version, thread: scope.thread, agent: scope.agent,
                    requestedAt: row.requested_at, expiresAt: row.approval_expiry }));
        }
        return Object.freeze({ scope, revision, observedAt, rows: Object.freeze(rows) });
    }
    directoryMessagePage(value:unknown,rawCursor:unknown=null):JournalDirectoryMessagePage {
        const scope=this.#projectionScope(value),cursor=directoryCursor(rawCursor),anchorInput=cursor?.anchorSeq??null;
        const now=this.#now();
        if(!Number.isSafeInteger(now)||Object.is(now,-0)||now<0||now>253402300799999)throw new JournalError('projection_unavailable');
        const observedAt=new Date(now).toISOString();
        const unavailable=():never=>{throw new JournalError('projection_unavailable');};
        this.#db.exec('BEGIN');
        try {
            if(!this.#db.prepare('SELECT 1 FROM binding WHERE singleton=1 AND workspace=? AND owner=?').get(scope.workspace,scope.owner))throw new JournalError('not_found');
            const cohort=this.#db.prepare(historyCohort+`
                SELECT c.id,c.state,CAST(c.version AS TEXT) AS version,
                    CAST(c.created_count AS TEXT) AS created_count,CAST(c.creation_seq AS TEXT) AS created_seq,c.created_at,
                    CAST(c.current_count AS TEXT) AS current_count,CAST(c.current_seq AS TEXT) AS current_seq,c.state_at,
                    CAST(c.high_water AS TEXT) AS high_water,r.message,r.body_hash,
                    length(CAST(r.payload AS BLOB)) AS payload_bytes
                FROM cohort c JOIN run r ON r.workspace=c.workspace AND r.id=c.id
                ORDER BY c.creation_seq DESC,c.id LIMIT ?
            `).all(scope.workspace,scope.thread,scope.agent,scope.workspace,scope.thread,scope.agent,anchorInput,anchorInput,historyCap+1);
            if(cohort.length>historyCap)unavailable();
            let previous=Infinity;
            const rows=cohort.map(row=>{
                const {id,message,body_hash,created_seq,created_at,state,state_at,version,current_seq,high_water,payload_bytes}=row;
                if(!projectionId(id)||!projectionId(message)||typeof body_hash!=='string'||!/^[0-9a-f]{64}$/.test(body_hash)||
                    !historyState(state)||!projectionVersion(version,true)||row.created_count!=='1'||row.current_count!=='1'||
                    !projectionVersion(created_seq,true)||!projectionVersion(current_seq,true)||!projectionVersion(high_water,true)||
                    !projectionInstant(created_at)||!projectionInstant(state_at)||created_at>state_at||state_at>observedAt||
                    Number(created_seq)>=previous||Number(created_seq)>Number(current_seq)||Number(current_seq)>Number(high_water)||
                    (version==='1'?(state!=='queued'||current_seq!==created_seq):current_seq===created_seq)||
                    typeof payload_bytes!=='number'||!Number.isInteger(payload_bytes)||payload_bytes<1||payload_bytes>8192)
                    return unavailable();
                previous=Number(created_seq);
                return {id,message,body_hash,created_seq,created_at,state,state_at,version,current_seq,high_water,payload_bytes};
            });
            const anchorSeq=rows[0]?.created_seq??'0',revision=digest([JSON.stringify(rows)]);
            if(cursor&&(cursor.anchorSeq!==anchorSeq||cursor.revision!==revision||!rows.some(r=>r.created_seq===cursor.beforeSeq)))throw new JournalError('version_conflict');
            const candidates=rows.filter(r=>!cursor||Number(r.created_seq)<Number(cursor.beforeSeq)).slice(0,21);
            const initial=this.#db.prepare(`SELECT CAST(seq AS TEXT) AS seq,at,kind,cause,
                CASE WHEN length(CAST(detail AS BLOB))<=2048 THEN CAST(detail AS BLOB) END AS detail
                FROM events WHERE workspace=? AND run_id=? AND version=1 LIMIT 2`);
            const payload=this.#db.prepare(`SELECT CASE WHEN length(CAST(payload AS BLOB))<=8192 THEN CAST(payload AS BLOB) END AS text
                FROM run WHERE workspace=? AND conversation=? AND agent=? AND id=? AND typeof(payload)='text'`);
            const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}),messages:DirectoryMessage[]=[];
            let bytes=2,last:string|undefined;
            for(const row of candidates.slice(0,20)){
                const events=initial.all(scope.workspace,row.id),event=events[0],raw=payload.get(scope.workspace,scope.thread,scope.agent,row.id)?.text;
                if(events.length!==1||!event||event.seq!==row.created_seq||event.at!==row.created_at||event.kind!=='run.queued'||
                    event.cause!==row.message||!(event.detail instanceof Uint8Array)||!(raw instanceof Uint8Array)||raw.byteLength!==row.payload_bytes)return unavailable();
                let detail:string,text:string;
                try{detail=decoder.decode(event.detail);text=decoder.decode(raw);}catch{return unavailable();}
                if(detail!==JSON.stringify({taskId:row.id,agentId:scope.agent,conversationId:scope.thread})||
                    !text.trim()||digest([scope.thread,row.message,text,[scope.agent]])!==row.body_hash)return unavailable();
                const message:DirectoryMessage=Object.freeze({messageId:row.message,author:'member',text,createdAt:row.created_at,
                    status:Object.freeze({state:row.state,changedAt:row.state_at})});
                const cost=Buffer.byteLength(JSON.stringify(message))+(messages.length?1:0);
                if(bytes+cost>112*1024)break;
                messages.push(message);bytes+=cost;last=row.created_seq;
            }
            if(candidates.length&&!last)unavailable();
            const nextCursor=last&&messages.length<candidates.length?Object.freeze({anchorSeq,revision,beforeSeq:last}):null;
            const page=Object.freeze({messages:Object.freeze(messages),nextCursor});
            this.#db.exec('COMMIT');return page;
        }catch(error){this.#db.exec('ROLLBACK');throw error;}
    }
    runHistoryProjection(value: unknown, rawCursor: unknown = null, limit = 20): JournalHistoryPage {
        const scope=this.#projectionScope(value),cursor=historyCursor(rawCursor);
        if (!Number.isSafeInteger(limit)||limit<1||limit>50)
            throw new JournalError('invalid_page');
        const now=this.#now();
        if (!Number.isSafeInteger(now)||Object.is(now,-0)||now<0||now>253402300799999)
            throw new JournalError('projection_unavailable');
        const observedAt=new Date(now).toISOString(), anchorInput=cursor?.anchorSeq??null;
        this.#db.exec('BEGIN');
        try {
            if (!this.#db.prepare('SELECT 1 FROM binding WHERE singleton=1 AND workspace=? AND owner=?')
                .get(scope.workspace,scope.owner))
                throw new JournalError('not_found');
            const cohort=this.#db.prepare(historyCohort+`
                SELECT c.id AS run_id,c.state,CAST(c.version AS TEXT) AS version,
                    CAST(c.created_count AS TEXT) AS created_count,CAST(c.creation_seq AS TEXT) AS created_seq,c.created_at,
                    CAST(c.current_count AS TEXT) AS current_count,CAST(c.current_seq AS TEXT) AS current_seq,c.state_at,
                    CAST(c.high_water AS TEXT) AS high_water
                FROM cohort c ORDER BY c.creation_seq DESC,c.id LIMIT ?
            `).all(scope.workspace,scope.thread,scope.agent,scope.workspace,scope.thread,scope.agent,anchorInput,anchorInput,historyCap+1);
            if (cohort.length>historyCap)
                throw new JournalError('projection_unavailable');
            const rows=new Map<string,HistoryRow>(),keys=new Set<string>();
            const counts:Record<HistoryState,number>={queued:0,running:0,waiting:0,cancelled:0,succeeded:0,failed:0};
            let anchorSeq='0',revision='0';
            for (const row of cohort) {
                if (!projectionId(row.run_id)||!historyState(row.state)||!projectionVersion(row.version,true)||
                    row.created_count!=='1'||row.current_count!=='1'||!projectionVersion(row.created_seq,true)||
                    !projectionVersion(row.current_seq,true)||!projectionVersion(row.high_water,true)||
                    !projectionInstant(row.created_at)||!projectionInstant(row.state_at)||
                    row.created_at>row.state_at||row.state_at>observedAt||Number(row.created_seq)>Number(row.current_seq)||
                    Number(row.current_seq)>Number(row.high_water)||
                    (row.version==='1'?(row.state!=='queued'||row.current_seq!==row.created_seq):row.current_seq===row.created_seq)||
                    keys.has(row.created_seq)||rows.has(row.run_id))
                    throw new JournalError('projection_unavailable');
                if (Number(row.created_seq)>Number(anchorSeq)) anchorSeq=row.created_seq;
                if (Number(row.high_water)>Number(revision)) revision=row.high_water;
                counts[row.state]++;
                keys.add(row.created_seq);
                rows.set(row.run_id,Object.freeze({runId:row.run_id,createdSeq:row.created_seq,createdAt:row.created_at,
                    state:row.state,stateChangedAt:row.state_at,version:row.version}));
            }
            if (cursor&&(anchorSeq!==cursor.anchorSeq||revision!==cursor.revision||
                (cursor.beforeSeq!==null&&!keys.has(cursor.beforeSeq))))
                throw new JournalError('version_conflict');
            const beforeSeq=cursor?.beforeSeq??null;
            const page=this.#db.prepare(historyCohort+`
                SELECT id AS run_id,CAST(creation_seq AS TEXT) AS created_seq
                FROM cohort WHERE created_count=1 AND creation_seq<=CAST(? AS INTEGER)
                    AND (? IS NULL OR creation_seq<CAST(? AS INTEGER))
                ORDER BY creation_seq DESC LIMIT ?
            `).all(scope.workspace,scope.thread,scope.agent,scope.workspace,scope.thread,scope.agent,anchorSeq,anchorSeq,anchorSeq,beforeSeq,beforeSeq,limit+1);
            const result:HistoryRow[]=[];
            let prior=beforeSeq===null?Infinity:Number(beforeSeq);
            for (const row of page) {
                if (!projectionId(row.run_id)||!projectionVersion(row.created_seq,true)||Number(row.created_seq)>=prior)
                    throw new JournalError('projection_unavailable');
                const validated=rows.get(row.run_id);
                if (!validated||validated.createdSeq!==row.created_seq)
                    throw new JournalError('projection_unavailable');
                prior=Number(row.created_seq);
                result.push(validated);
            }
            const hasNext=result.length>limit;
            if (page.length!==Math.min(limit+1,[...rows.values()].filter(row=>beforeSeq===null||
                Number(row.createdSeq)<Number(beforeSeq)).length))
                throw new JournalError('projection_unavailable');
            if(hasNext)result.pop();
            const nextCursor=hasNext?Object.freeze({anchorSeq,revision,beforeSeq:result[result.length-1].createdSeq}):null;
            const response=Object.freeze({scope,anchorSeq,revision,observedAt,
                agent:Object.freeze({agentId:scope.agent,location:'device' as const,total:rows.size,statusCounts:Object.freeze(counts)}),
                rows:Object.freeze(result),nextCursor});
            this.#db.exec('COMMIT');
            return response;
        } catch (error) {
            this.#db.exec('ROLLBACK');
            throw error;
        }
    }
    #row(id: string): Row {
        ident(id);
        const row = this.#db.prepare('SELECT * FROM run WHERE workspace=? AND id=?').get(this.#workspace, id);
        if (!row)
            throw new JournalError('not_found');
        return row;
    }
    #intent(r: Row): NoteIntent {
        return { accountId: 'demo-account', operation: 'demo.deliver', destination: String(r.target), payload: { text: String(r.payload) },
            attachmentDigests: [], maxChargeMicroUsd: '0', preconditions: { resourceId: String(r.message), resourceVersion: '1' } };
    }
    #effectId(id: string, hash: string): string { return digest([this.#workspace, id, 'demo.deliver', hash]); }
    effectPreview(id: string) {
        const r = this.#row(id);
        if (!r.approval_digest)
            throw new JournalError('preview_unavailable');
        const hash = String(r.approval_digest);
        return { v: 1 as const, id: this.#effectId(id, hash), workspaceId: this.#workspace, runId: id,
            grantRevision: '1', policyRevision: '1', intent: this.#intent(r), intentDigest: hash };
    }
    #reconciled(r: Row): EffectResolution | null {
        if (r.state !== 'cancelled' || r.effect !== 'dispatching')
            return null;
        const event = this.#db.prepare(
            "SELECT detail FROM events WHERE workspace=? AND run_id=? AND kind='effect.reconciled' ORDER BY seq DESC LIMIT 1"
        ).get(this.#workspace, String(r.id));
        if (!event)
            return null;
        const outcome = effectResolution(JSON.parse(String(event.detail)));
        if (!outcome || outcome.runId !== r.id || typeof r.approval_digest !== 'string' ||
            outcome.effectId !== this.#effectId(String(r.id), r.approval_digest))
            throw new JournalError('invalid_effect_event');
        return outcome;
    }
    get(id: string): RunView {
        const r = this.#row(id), resolved = this.#reconciled(r);
        const effect = !resolved ? String(r.effect) : resolved.outcome === 'applied' ? 'applied' : 'none';
        const receipt = resolved ? (resolved.outcome === 'applied' ? resolved.receipt : undefined) :
            r.provider_receipt ? String(r.provider_receipt) : undefined;
        return { id: String(r.id), state: r.state as RunView['state'], version: String(r.version), effect,
            ...(r.approval_id ? { approval: { id: String(r.approval_id), digest: String(r.approval_digest), expiresAt: String(r.approval_expiry), status: String(r.approval), intent: this.#intent(r) } } : {}),
            ...(receipt ? { receipt } : {}) };
    }
    #event(r: Row, kind: string, cause: string, data: Record<string, unknown> = {}, version = Number(r.version)): void {
        this.#db.prepare('INSERT INTO events(workspace,run_id,id,at,kind,version,cause,detail) VALUES(?,?,?,?,?,?,?,?)')
            .run(this.#workspace, String(r.id), randomUUID(), new Date(this.#now()).toISOString(), kind, version, cause, JSON.stringify(data));
    }
    #reconcileCancelled(r: Row, effectId: string, receipt: string | undefined): void {
        const common = { runId: String(r.id), effectId };
        const result: EffectResolution = receipt === undefined ?
            { ...common, outcome: 'absent' } : { ...common, outcome: 'applied', receipt };
        this.#event(r, 'effect.reconciled', 'fixture-worker', result, 1);
    }
    #change(id: string, state: string, cause: string, detail: Record<string, unknown> = {}): Row {
        this.#db.prepare('UPDATE run SET state=?,version=version+1 WHERE workspace=? AND id=?').run(state, this.#workspace, id);
        const row = this.#row(id);
        const data = state === 'queued' ? { taskId: id, agentId: String(row.agent), conversationId: String(row.conversation), ...detail } : detail;
        this.#event(row, 'run.' + state, cause, data);
        return row;
    }
    #expireApproval(r: Row, now: number): boolean {
        if (r.state !== 'waiting' || r.approval !== 'pending' ||
            !(Date.parse(String(r.approval_expiry)) <= now))
            return false;
        const id = String(r.id);
        this.#db.prepare("UPDATE run SET approval='revoked' WHERE workspace=? AND id=?")
            .run(this.#workspace, id);
        this.#change(id, 'failed', 'approval-expiry', { reason: 'approval_expired' });
        return true;
    }
    #command(route: string, key: string, hash: string, action: () => RunView | typeof lapsedDecision): RunView {
        ident(key);
        const outcome = transaction(this.#db, () => {
            const prior = this.#db.prepare('SELECT digest,result FROM command_receipt WHERE workspace=? AND subject=? AND route=? AND key=?').get(this.#workspace, this.#owner, route, key);
            if (prior) {
                if (prior.digest !== hash)
                    throw new JournalError('key_reused');
                return JSON.parse(String(prior.result)) as RunView;
            }
            const result = action();
            if (result !== lapsedDecision)
                this.#db.prepare('INSERT INTO command_receipt VALUES(?,?,?,?,?,?)').run(this.#workspace, this.#owner, route, key, hash, JSON.stringify(result));
            return result;
        });
        if (outcome === lapsedDecision)
            throw new JournalError('approval_expired');
        return outcome;
    }
    create(conversation: string, key: string, body: unknown): RunView {
        ident(conversation);
        appendBody(body);
        const hash = digest([conversation, body.id, body.parts[0].text, body.mentions]);
        return this.#command('POST:conversation:' + conversation, key, hash, () => {
            const prior = this.#db.prepare('SELECT id,body_hash FROM run WHERE workspace=? AND message=?').get(this.#workspace, body.id);
            if (prior) {
                if (prior.body_hash !== hash)
                    throw new JournalError('message_reused');
                return this.get(String(prior.id));
            }
            const id = randomUUID();
            this.#db.prepare("INSERT INTO run(workspace,id,message,body_hash,conversation,agent,state,version,target,payload) VALUES(?,?,?,?,?,?,'queued',1,?,?)")
                .run(this.#workspace, id, body.id, hash, conversation, body.mentions[0], conversation, body.parts[0].text);
            this.#event(this.#row(id), 'run.queued', body.id, { taskId: id, agentId: body.mentions[0], conversationId: conversation });
            this.#fault('before_accept_commit');
            return this.get(id);
        });
    }
    #version(row: Row, v: unknown): void { natural(v); if (String(row.version) !== v)
        throw new JournalError('version_conflict'); }
    decideCommand(id: string, key: string, version: string, approvalId: string, body: unknown): RunView {
        recordWith(body, ['decision', 'intentDigest']);
        if ((body.decision !== 'approve_once' && body.decision !== 'deny') || typeof body.intentDigest !== 'string')
            throw new JournalError('invalid_decision');
        return this.decide(id, key, version, approvalId, body.intentDigest, body.decision === 'approve_once');
    }
    decide(id: string, key: string, version: string, approvalId: string, expectedDigest: string, allow: boolean): RunView {
        ident(id);
        ident(approvalId);
        natural(version);
        if (typeof allow !== 'boolean' || typeof expectedDigest !== 'string' || !/^[0-9a-f]{64}$/.test(expectedDigest))
            throw new JournalError('invalid_decision');
        const result = this.#command('POST:approval:' + approvalId, key, digest([id, version, approvalId, expectedDigest, allow]), () => {
            const r = this.#row(id);
            this.#version(r, version);
            if (r.state !== 'waiting' || r.approval !== 'pending' || r.approval_id !== approvalId || r.approval_digest !== expectedDigest || intentDigest(this.#intent(r)) !== expectedDigest)
                throw new JournalError('intent_mismatch');
            if (this.#expireApproval(r, this.#now()))
                return lapsedDecision;
            this.#db.prepare('UPDATE run SET approval=? WHERE workspace=? AND id=?').run(allow ? 'approved' : 'denied', this.#workspace, id);
            this.#change(id, allow ? 'queued' : 'cancelled', key, { decision: allow ? 'approved' : 'denied' });
            this.#fault('before_decision_commit');
            return this.get(id);
        });
        this.#fault('after_decision_commit');
        return result;
    }
    cancel(id: string, key: string, version: string): RunView {
        ident(id);
        natural(version);
        return this.#command('POST:cancel:' + id, key, digest([id, version]), () => {
            const r = this.#row(id);
            this.#version(r, version);
            if (['cancelled', 'succeeded', 'failed'].includes(String(r.state)))
                throw new JournalError('terminal_run');
            this.#db.prepare("UPDATE run SET approval=CASE WHEN approval IN ('pending','approved') THEN 'revoked' ELSE approval END WHERE workspace=? AND id=?").run(this.#workspace, id);
            if (r.state === 'running')
                this.#change(id, 'cancelling', key);
            this.#change(id, 'cancelled', key);
            return this.get(id);
        });
    }
    events(after = '0', limit = 128): EventV1[] {
        natural(after);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256)
            throw new JournalError('invalid_page');
        return this.#db.prepare('SELECT * FROM events WHERE workspace=? AND seq>? ORDER BY seq LIMIT ?').all(this.#workspace, Number(after), limit).map(e => {
            const data = JSON.parse(String(e.detail)) as Record<string, unknown>;
            const resolution = e.kind === 'effect.reconciled' ? effectResolution(data) : null;
            return {
                v: 1, id: String(e.id), workspaceId: this.#workspace, epoch: '1', seq: String(e.seq), at: String(e.at), type: String(e.kind),
                aggregate: { kind: resolution ? 'effect' : 'run', id: resolution?.effectId ?? String(e.run_id), version: String(e.version) },
                causeId: String(e.cause), traceId: String(e.run_id), data
            };
        });
    }
    resumePending(provider: FakeNoteProvider, limit = 32): RunView[] {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 128)
            throw new JournalError('invalid_page');
        const expired = transaction(this.#db, () => {
            const now = this.#now();
            const rows = this.#db.prepare(`
                SELECT * FROM run WHERE workspace=? AND state='waiting' AND approval='pending'
                AND approval_expiry<=? ORDER BY rowid LIMIT ?
            `).all(this.#workspace, new Date(now).toISOString(), limit);
            return rows.filter(r => this.#expireApproval(r, now)).map(r => this.get(String(r.id)));
        });
        const ids = this.#db.prepare(`
      SELECT r.id FROM run r WHERE r.workspace=? AND (
        (r.effect='dispatching' AND NOT EXISTS (
          SELECT 1 FROM events e WHERE e.workspace=r.workspace AND e.run_id=r.id AND e.kind='effect.reconciled'))
        OR (r.state='queued' AND NOT EXISTS (
          SELECT 1 FROM run ahead WHERE ahead.workspace=r.workspace
          AND ahead.conversation=r.conversation AND ahead.agent=r.agent
          AND ahead.state NOT IN ('succeeded','failed','cancelled') AND ahead.rowid<r.rowid)))
      ORDER BY r.rowid LIMIT ?`).all(this.#workspace, limit - expired.length);
        return [...expired, ...ids.map(r => this.advance(String(r.id), provider))];
    }
    advance(id: string, provider: FakeNoteProvider, onDelta?: (d: Delta) => void): RunView {
        const plan = transaction(this.#db, () => {
            const r = this.#row(id);
            const now = this.#now();
            if (this.#expireApproval(r, now))
                return 'none';
            if (r.state === 'queued' && r.approval === 'none') {
                const findHead = this.#db.prepare("SELECT * FROM run WHERE workspace=? AND conversation=? AND agent=? AND state NOT IN ('succeeded','cancelled','failed') ORDER BY rowid LIMIT 1");
                let head = findHead.get(this.#workspace, String(r.conversation), String(r.agent));
                if (head && head.id !== id && this.#expireApproval(head, now))
                    head = findHead.get(this.#workspace, String(r.conversation), String(r.agent));
                if (head?.id !== id)
                    return 'none';
                this.#db.prepare('UPDATE run SET generation=generation+1 WHERE workspace=? AND id=?').run(this.#workspace, id);
                this.#change(id, 'running', 'fixture-worker');
                const approvalId = randomUUID(), hash = intentDigest(this.#intent(r));
                this.#db.prepare("UPDATE run SET approval='pending',approval_id=?,approval_digest=?,approval_expiry=? WHERE workspace=? AND id=?")
                    .run(approvalId, hash, new Date(this.#now() + 300000).toISOString(), this.#workspace, id);
                this.#change(id, 'waiting', 'fixture-worker', { reason: 'approval', approvalId });
                return 'preview';
            }
            if (r.state === 'queued' && r.approval === 'approved') {
                if (Date.parse(String(r.approval_expiry)) <= this.#now() || r.approval_digest !== intentDigest(this.#intent(r))) {
                    this.#db.prepare("UPDATE run SET approval='revoked' WHERE workspace=? AND id=?").run(this.#workspace, id);
                    this.#change(id, 'failed', 'fixture-worker', { reason: 'approval_invalid' });
                    return 'none';
                }
                this.#db.prepare("UPDATE run SET approval='consumed',effect='dispatching',provider_id=? WHERE workspace=? AND id=?").run(provider.id, this.#workspace, id);
                this.#change(id, 'running', 'fixture-worker', { effect: 'dispatching' });
                return 'submit';
            }
            return r.effect === 'dispatching' && !this.#reconciled(r) ? 'reconcile' : 'none';
        });
        if (plan === 'preview') {
            this.#fault('after_prepare');
            for (const [n, text] of ['Preparing ', 'a local note.'].entries())
                onDelta?.({ runId: id, generation: '1', offset: String(n), text });
        }
        if (plan === 'submit' || plan === 'reconcile') {
            if (plan === 'submit')
                this.#fault('after_dispatch_intent');
            transaction(this.#db, () => {
                const r = this.#row(id);
                if (r.effect !== 'dispatching' || this.#reconciled(r))
                    return;
                if (r.provider_id !== provider.id)
                    throw new JournalError('wrong_provider');
                const intent = this.#intent(r), hash = intentDigest(intent), effectKey = this.#effectId(id, hash);
                if (r.approval !== 'consumed' || r.approval_digest !== hash)
                    throw new JournalError('intent_mismatch');
                let receipt = provider.lookup(effectKey, hash);
                if (r.state === 'cancelled') {
                    this.#reconcileCancelled(r, effectKey, receipt);
                    return;
                }
                if (!receipt) {
                    if (Date.parse(String(r.approval_expiry)) <= this.#now()) {
                        this.#db.prepare("UPDATE run SET effect='none' WHERE workspace=? AND id=?").run(this.#workspace, id);
                        this.#change(id, 'failed', 'fixture-worker', { reason: 'approval_expired' });
                        return;
                    }
                    receipt = provider.applyOnce(effectKey, intent);
                    this.#fault('after_provider_commit');
                }
                this.#db.prepare("UPDATE run SET effect='applied',provider_receipt=? WHERE workspace=? AND id=?").run(receipt, this.#workspace, id);
                this.#change(id, 'succeeded', 'fixture-worker', { receipt });
            });
            this.#fault('after_receipt');
        }
        return this.get(id);
    }
}
