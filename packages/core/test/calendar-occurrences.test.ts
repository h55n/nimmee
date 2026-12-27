import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { previewCalendar } from '../src/calendar-occurrences.ts';

const utc = (s: string) => s + ':00.000Z';
const dates = (rule: unknown, zone: string, cursor: string) => previewCalendar(rule, zone, cursor).occurrences.map(o => o.utc);
const once = (date: string, time: string) => ({ kind: 'once', date, time });
const sunday = (time: string) => ({ kind: 'weekly', isoWeekday: 7, time });

test('one-off returns its absolute and local instant; cursor is exclusive', () => {
  const rule = once('2028-02-29', '12:00');
  const p = previewCalendar(rule, 'Asia/Kathmandu', utc('2028-02-28T00:00'));
  assert.deepEqual(p.occurrences, [
    { utc: utc('2028-02-29T06:15'), local: '2028-02-29T12:00:00.000', offsetSeconds: 20_700 },
  ]);
  assert.equal(p.gaps, 'skip'); assert.equal(p.folds, 'earlier');
  assert.deepEqual(dates(rule, 'Asia/Kathmandu', p.occurrences[0].utc), []);
});
test('weekly spring gap is skipped instead of shifted', () => {
  assert.deepEqual(dates(sunday('02:30'), 'America/New_York', utc('2024-03-03T07:29')),
    ['2024-03-03T07:30', '2024-03-17T06:30', '2024-03-24T06:30'].map(utc));
  assert.deepEqual(dates(once('2024-03-10','02:30'), 'America/New_York', utc('2024-01-01T00:00')), []);
});
test('weekly fall fold selects only its earlier occurrence, including mid-fold cursor', () => {
  const rule = sunday('01:30'), z = 'America/New_York';
  assert.equal(dates(rule, z, utc('2024-11-03T05:29'))[0], utc('2024-11-03T05:30'));
  for (const after of ['2024-11-03T05:30', '2024-11-03T06:01']) {
    assert.equal(dates(rule, z, utc(after))[0], utc('2024-11-10T06:30'));
  }
});
test('real half-hour DST gap and fold on Lord Howe', () => {
  const z = 'Australia/Lord_Howe';
  assert.deepEqual(dates(once('2024-10-06','02:15'),z,utc('2024-01-01T00:00')), []);
  assert.deepEqual(dates(once('2024-04-07','01:45'),z,utc('2024-01-01T00:00')), [utc('2024-04-06T14:45')]);
  assert.deepEqual(dates(once('2024-04-07','01:45'),z,utc('2024-04-06T14:46')), []);
});
test('a skipped local day does not invent a UTC occurrence', () => {
  const z = 'Pacific/Apia';
  assert.deepEqual(dates(once('2011-12-30','12:00'),z,utc('2011-01-01T00:00')), []);
  assert.deepEqual(dates({kind:'weekly',isoWeekday:5,time:'12:00'},z,utc('2011-12-22T00:00')),
    ['2011-12-23T22:00','2012-01-05T22:00','2012-01-12T22:00'].map(utc));
});
test('explicit month days skip short months; last-day follows their real length', () => {
  const start = utc('2024-01-01T00:00');
  assert.deepEqual(dates({kind:'monthly',day:31,time:'00:00'},'UTC',start),
    ['2024-01-31T00:00','2024-03-31T00:00','2024-05-31T00:00'].map(utc));
  assert.deepEqual(dates({kind:'last-day',time:'00:00'},'Asia/Kolkata',start),
    ['2024-01-30T18:30','2024-02-28T18:30','2024-03-30T18:30'].map(utc));
});
test('a leap-day annual rule skips the non-leap century and never shifts to March', () => {
  assert.deepEqual(dates({kind:'annual',month:2,day:29,time:'12:00'},'UTC',utc('2096-02-29T12:00')),
    ['2104-02-29T12:00','2108-02-29T12:00','2112-02-29T12:00'].map(utc));
});
test('interval uses elapsed UTC and retains anchor milliseconds through a repeated wall hour', () => {
  const rule = {kind:'interval',everySeconds:3600,anchorUtc:'2024-11-03T05:30:00.125Z'};
  const p = previewCalendar(rule,'America/New_York',utc('2024-10-31T00:00'));
  assert.deepEqual(p.occurrences.map(o => [o.utc, o.local, o.offsetSeconds]), [
    ['2024-11-03T05:30:00.125Z','2024-11-03T01:30:00.125',-14400],
    ['2024-11-03T06:30:00.125Z','2024-11-03T01:30:00.125',-18000],
    ['2024-11-03T07:30:00.125Z','2024-11-03T02:30:00.125',-18000],
  ]);
  assert.equal(dates(rule,'America/New_York',p.occurrences[0].utc)[0],p.occurrences[1].utc);
});
test('one-second intervals jump from a decades-old anchor in a bounded operation', () => {
  const rule = {kind:'interval',everySeconds:1,anchorUtc:'1970-01-01T00:00:00.321Z'};
  assert.deepEqual(dates(rule,'UTC','2099-12-31T23:59:59.322Z'), [
    '2100-01-01T00:00:00.321Z','2100-01-01T00:00:01.321Z','2100-01-01T00:00:02.321Z',
  ]);
});
test('UTC range ends without returning unsupported future instants', () => {
  assert.deepEqual(dates({kind:'monthly',day:1,time:'00:00'},'UTC',utc('9999-12-01T00:00')),[]);
  assert.deepEqual(dates({kind:'interval',everySeconds:1,anchorUtc:utc('1970-01-01T00:00')},'UTC','9999-12-31T23:59:58.999Z'),
    ['9999-12-31T23:59:59.000Z']);
});
test('reject malformed shapes, invalid days and unsupported cron; never guess a timezone', () => {
  const after = utc('2024-01-01T00:00');
  const bad: unknown[] = [null,{},'daily',[],{kind:'cron',expression:'* * * * *'},once('2025-02-29','01:00'),
    once('2024-02-30','01:00'),once('2024-02-29','24:00'),once('2024-02-29','02:13\n'),
    {...sunday('00:00'),zone:'UTC'}, {kind:'weekly',isoWeekday:0,time:'00:00'}, {kind:'weekly',isoWeekday:8,time:'00:00'},
    {kind:'interval',anchorUtc:after,everySeconds:0}, {kind:'interval',anchorUtc:after,everySeconds:Infinity},
    {kind:'interval',anchorUtc:after,everySeconds:.5}, {kind:'monthly',day:32,time:'00:00'},
    {kind:'annual',month:4,day:31,time:'00:00'}, {kind:'annual',month:13,day:1,time:'00:00'}];
  for (const rule of bad) assert.throws(()=>previewCalendar(rule,'UTC',after), RangeError);
  for (const zone of ['', '+05:30', 'not/a/zone']) assert.throws(()=>previewCalendar(sunday('05:30'),zone,after), RangeError);
  for (const cursor of ['2025-02-29T00:00:00.000Z','2024-01-01T00:00:00+00:00','2024-01-01']) {
    assert.throws(()=>previewCalendar(sunday('01:00'),'UTC',cursor),RangeError);
  }
});
test('changing the device TZ cannot change a saved schedule preview', () => {
  const entry = new URL('../src/calendar-occurrences.ts',import.meta.url).href;
  const src = `import {previewCalendar as p} from ${JSON.stringify(entry)}; console.log(JSON.stringify(p({kind:'weekly',isoWeekday:7,time:'01:30'},'America/New_York','2024-11-03T04:00:00.000Z')))`;
  const run = (timezone: string) => {
    const result = spawnSync(process.execPath,['--input-type=module','-e',src],{env:{TZ:timezone},encoding:'utf8',timeout:10_000});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(run('Pacific/Honolulu'),run('Asia/Kolkata'));
});
test('historical sub-minute IANA offsets do not round a location to whole minutes', () => {
  assert.deepEqual(previewCalendar(once('1971-06-01','09:00'),'Africa/Monrovia',utc('1971-01-01T00:00')).occurrences, [
    {utc:'1971-06-01T09:44:30.000Z',local:'1971-06-01T09:00:00.000',offsetSeconds:-2670},
  ]);
});
test('selected UTC instants agree with an independent minute enumeration at civil transitions', () => {
  const cases = [
    ['America/New_York','2024-11-03','01:15'], ['America/New_York','2024-03-10','02:43'],
    ['Australia/Lord_Howe','2024-04-07','01:59'], ['Australia/Lord_Howe','2024-10-06','02:32'],
    ['Pacific/Apia','2011-12-30','03:47'], ['Asia/Kathmandu','2026-01-23','17:08'],
  ];
  for (const [timeZone, day, hour] of cases) {
    const f = new Intl.DateTimeFormat('sv-SE',{timeZone, calendar:'iso8601', numberingSystem:'latn', hourCycle:'h23',
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
    const mid = Date.parse(day+'T12:00:00.000Z');
    // Enumerate actual UTC instants, not candidate offsets like the implementation.
    const first = mid - 36*3600_000, last = mid + 36*3600_000;
    let earliest: string | undefined;
    for (let ms=first; ms<=last; ms+=60_000) {
      const p = Object.fromEntries(f.formatToParts(ms).map(({type,value})=>[type,value]));
      if (p.year+'-'+p.month+'-'+p.day === day && p.hour+':'+p.minute === hour) {
        earliest = new Date(ms).toISOString(); break;
      }
    }
    assert.deepEqual(dates(once(day,hour),timeZone,new Date(first).toISOString()),earliest ? [earliest] : []);
  }
});
