import {performance} from 'node:perf_hooks';

const PROCESS_PHASES = ['spawn', 'start-request', 'start-send', 'start-send-callback', 'start-send-error',
  'start-response', 'start-ready', 'close-request', 'exit', 'close', 'error'] as const;
const COMMAND_PHASES = ['begin', 'send', 'send-callback', 'send-error', 'response', 'deadline'] as const;
type ProcessPhase = typeof PROCESS_PHASES[number];
type CommandPhase = typeof COMMAND_PHASES[number];
type Kind = 'start' | 'advance' | 'evidence' | 'close' | 'unknown';
type Sample = {count: number; firstMs: number | null; lastMs: number | null};
const MAX_MS = 60_000;
const MAX_COUNT = 255;

function kind(value: unknown): Kind {
  return value === 'start' || value === 'advance' || value === 'evidence' || value === 'close' ? value : 'unknown';
}
function safeNow(clock: () => number): number | null {
  try {
    const n = clock();
    return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
  } catch { return null; }
}
function tracker<P extends string>(phases: readonly P[], clock: () => number) {
  const start = safeNow(clock);
  let last = start;
  const records = new Map<P, Sample>();
  function mark(phase: P) {
    if (!phases.includes(phase)) return;
    const now = safeNow(clock);
    let elapsed: number | null = null;
    if (start !== null && last !== null && now !== null && now >= last) {
      last = now;
      elapsed = Math.min(MAX_MS, Math.floor(now - start));
    }
    const record = records.get(phase);
    if (record) {
      record.count = Math.min(MAX_COUNT, record.count + 1);
      record.lastMs = elapsed;
    } else records.set(phase, {count: 1, firstMs: elapsed, lastMs: elapsed});
  }
  function snapshot() {
    return Object.freeze(phases.map(phase => {
      const sample = records.get(phase);
      return Object.freeze({phase, count: sample?.count ?? 0, firstMs: sample?.firstMs ?? null, lastMs: sample?.lastMs ?? null});
    }));
  }
  return {mark, snapshot};
}

export function createFixtureDiagnostics(clock: () => number = () => performance.now()) {
  const process = tracker(PROCESS_PHASES, clock);
  function begin(rawKind: unknown) {
    const commandKind = kind(rawKind);
    const command = tracker(COMMAND_PHASES, clock);
    command.mark('begin');
    if (commandKind === 'start') process.mark('start-request');
    if (commandKind === 'close') process.mark('close-request');
    function mark(phase: CommandPhase) {
      command.mark(phase);
      if (commandKind === 'start') {
        if (phase === 'send') process.mark('start-send');
        else if (phase === 'send-callback') process.mark('start-send-callback');
        else if (phase === 'send-error') process.mark('start-send-error');
        else if (phase === 'response') process.mark('start-response');
      }
    }
    function deadlineDetails(): string {
      try {
        const details = JSON.stringify({command: commandKind, process: process.snapshot(), phases: command.snapshot()});
        return typeof details === 'string' && details.length <= 4096 ? details : '';
      } catch { return ''; }
    }
    return Object.freeze({mark, deadlineDetails});
  }
  return Object.freeze({markProcess: process.mark, begin});
}
