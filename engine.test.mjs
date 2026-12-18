import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createState, gather, nextCheck } from './engine.mjs';

const at = hhmm => `2026-03-02T${hhmm}:00.000Z`; // Monday
const fact = (kind, id = kind, overrides = {}) => ({
  id, kind, at: at('08:00'), source: 'Build bot', topic: 'Release',
  title: 'Build report', detail: 'The candidate is ready.', step: 'Review the build.',
  ...overrides,
});
const lanes = state => state.items.map(item => item.lane);
const start = (...facts) => gather(createState(), facts, at('08:00'));

test('clock follows UTC across slot, day and year boundaries', () => {
  assert.equal(nextCheck(at('07:59')), at('08:00'));
  assert.equal(nextCheck(at('08:00')), at('12:00'));
  assert.equal(nextCheck('2026-12-31T23:59:59Z'), '2027-01-01T00:00:00.000Z');
  assert.equal(start().log[0].detail, 'Morning brief');
  const weekend = gather(createState(), [], '2026-03-07T07:50:00Z');
  const check = gather(weekend, [], '2026-03-07T08:00:00Z');
  assert.match(check.log.at(-1).detail, /Scheduled/);
});

test('first check takes all current facts, ignores future facts and preserves inputs', () => {
  const reports = ['urgent', 'approval', 'update', 'task', 'routine'].map(kind => fact(kind));
  reports.push(fact('urgent', 'later', { at: at('08:01') }));
  const untouched = structuredClone(reports);
  const empty = createState();
  const state = gather(empty, reports, at('08:00'));
  assert.deepEqual(empty, { lastSlot: null, items: [], log: [] });
  assert.deepEqual(reports, untouched);
  assert.deepEqual(lanes(state), ['now', 'today', 'today', 'held', 'held']);
  assert.equal(state.log.length, 6);
  assert.equal(state.log[0].id, null);
  assert.equal(new Set(state.items.map(item => item.draft)).size, 5);
  for (const [index, item] of state.items.entries()) {
    assert.equal(item.rating, 0);
    assert.ok(item.draft.includes(item.topic));
    assert.ok(item.draft.endsWith(item.step));
    assert.ok(state.log[index + 1].detail.includes(item.reason));
  }
});

test('routine and update wait for the next slot or a manual check', () => {
  const state = start();
  const inbox = [fact('routine'), fact('update')];
  assert.deepEqual(gather(state, inbox, at('11:59')), state);
  assert.deepEqual(lanes(gather(state, inbox, at('12:00'))), ['held', 'today']);
  const early = gather(state, inbox, at('09:00'), true);
  assert.deepEqual(lanes(early), ['held', 'today']);
  assert.equal(early.lastSlot, at('08:00'));
  assert.equal(gather(early, inbox, at('12:00')).log.length, early.log.length + 1);
});

test('urgent wake collects pending updates once and keeps the schedule', () => {
  const inbox = [fact('update'), fact('urgent', 'u', { at: at('08:30') })];
  const before = gather(start(), inbox, at('08:29'));
  assert.deepEqual(before.items, []);
  const after = gather(before, inbox, at('08:30'));
  assert.deepEqual(lanes(after), ['today', 'now']);
  assert.match(after.log[1].detail, /urgent/);
  assert.deepEqual(gather(after, inbox, at('08:31')), after);
  assert.equal(gather(after, inbox, at('12:00')).lastSlot, at('12:00'));
});

test('a previously unseen stalled task can wake the engine', () => {
  const state = start();
  const reports = [fact('task')];
  assert.deepEqual(gather(state, reports, at('08:59')), state);
  assert.deepEqual(lanes(gather(state, reports, at('09:00'))), ['now']);
});

test('an open task escalates once at exactly one hour even when omitted later', () => {
  const before = start(fact('task'));
  assert.deepEqual(gather(before, [], at('08:59')), before);
  const after = gather(before, [], at('09:00'));
  assert.deepEqual(lanes(before), ['held']);
  assert.deepEqual(lanes(after), ['now']);
  assert.deepEqual(after.log.map(row => row.event), ['wake', 'finding', 'wake', 'stalled']);
  assert.ok(after.log[1].detail.includes(before.items[0].reason));
  assert.deepEqual(gather(after, [fact('task')], at('09:10')), after);
  const closed = act(after, 'task', 'approve', at('09:11'));
  assert.deepEqual(lanes(gather(closed, [fact('task')], at('16:00'))), ['approved']);
});

test('manual raise and approval are local, audited and final for scheduling', () => {
  const held = start(fact('task'));
  assert.throws(() => act(held, 'task', 'approve', at('08:01')));
  const raised = act(held, 'task', 'raise', at('08:01'));
  assert.throws(() => act(raised, 'task', 'raise', at('08:01')));
  assert.deepEqual(gather(raised, [], at('09:00')), raised);
  const done = act(raised, 'task', 'approve', at('09:00'));
  assert.throws(() => act(done, 'task', 'approve', at('09:01')));
  assert.deepEqual(lanes(done), ['approved']);
  assert.deepEqual(lanes(held), ['held']);
  assert.deepEqual(done.log.map(row => row.event), ['wake', 'finding', 'raise', 'approve']);
  assert.match(done.log.at(-1).detail, /Nothing was sent/);
  assert.equal(done.items[0].draft, held.items[0].draft);
});

test('feedback follows exact source and topic, affects future reports and can be replaced', () => {
  const first = start(fact('update', 'old'));
  const liked = act(first, 'old', 'useful', at('08:10'));
  const later = [
    fact('routine', 'same'), fact('routine', 'other-source', { source: 'Deploy bot' }),
    fact('routine', 'other-topic', { topic: 'Payroll' }),
  ];
  assert.deepEqual(lanes(gather(liked, later, at('12:00'))), ['today', 'today', 'held', 'held']);
  const changed = act(liked, 'old', 'unhelpful', at('08:15'));
  assert.equal(first.items[0].rating, 0);
  assert.equal(liked.items[0].rating, 1);
  assert.equal(changed.items[0].rating, -1);
  const newFacts = ['update', 'urgent', 'approval', 'task'].map(kind => fact(kind));
  assert.deepEqual(lanes(gather(changed, newFacts, at('12:00'))),
                   ['today', 'held', 'now', 'today', 'now']);
});

test('votes are summed, ties restore defaults, and the same vote never counts twice', () => {
  const source = start(fact('update', 'a'), fact('update', 'b'));
  const up = act(source, 'a', 'useful', at('08:01'));
  const twice = act(up, 'a', 'useful', at('08:02'));
  const tied = act(twice, 'b', 'unhelpful', at('08:03'));
  const next = gather(tied, [fact('routine'), fact('update')], at('12:00'));
  assert.deepEqual(lanes(next), ['today', 'today', 'held', 'today']);
  assert.deepEqual(lanes(act(next, 'update', 'approve', at('12:01'))),
                   ['today', 'today', 'held', 'approved']);
});

test('rejects invalid dates, malformed reports, duplicate or mutated IDs and invalid operations', () => {
  for (const bad of ['2026-02-30T08:00:00Z', '2026-03-02', 'bad', null]) {
    assert.throws(() => nextCheck(bad));
    assert.throws(() => start(fact('task', 't', { at: bad })));
  }
  for (const bad of [null, {}, fact('fake'), fact('task', ' '), fact('task', 't', { step: 2 }),
                     fact('task', 't', { detail: 'x'.repeat(2001) })]) {
    assert.throws(() => start(bad));
  }
  assert.throws(() => start(fact('task'), fact('task')), /Duplicate/);
  for (const key of ['id', 'source', 'topic']) {
    assert.throws(() => start(fact('task', 'id', { [key]: ' padded ' })));
  }
  const state = start(fact('task'));
  assert.throws(() => gather(state, [fact('urgent', 'task')], at('09:00')), /changed/);
  assert.throws(() => gather(state, [], at('07:59')), /backwards/);
  assert.throws(() => gather(state, {}, at('09:00')));
  assert.throws(() => gather(state, [], at('09:00'), 'false'));
  assert.throws(() => act(state, 'fake', 'useful', at('09:00')));
  assert.throws(() => act(state, 'task', 'send', at('09:00')));
});
