import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDesk, serve } from './server.mjs';

const time = hour => `2026-03-02T${hour}:00:00.000Z`;
const fact = (id, kind) => ({
  id, kind, at: time('08'), source: 'Builder', topic: 'Tests',
  title: 'Build status', detail: 'Tests passed.', step: 'Check coverage.'
});

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'triage-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const input = join(dir, 'reports.json');
  const stateFile = join(dir, 'state', 'review.json');
  let now = time('08');
  const clock = () => now;
  const put = facts => writeFileSync(input, '\uFEFF' + JSON.stringify(facts));
  return {
    input, stateFile, put, advance: hour => { now = time(hour); },
    start: () => openDesk({ input, stateFile, clock }),
    demo: () => openDesk({ stateFile, clock })
  };
}

test('sample times stay anchored on restart and approvals survive', t => {
  const f = setup(t);
  const desk = f.demo();
  const { items, warning, sample } = desk.view();
  assert.equal(warning, null);
  assert.equal(sample, true);
  assert.deepEqual(items.map(i => i.lane), ['now', 'now', 'today', 'today', 'held', 'held']);
  const saved = desk.review(items[0].id, 'approve');
  assert.equal(saved.items[0].lane, 'approved');
  f.advance('09');
  assert.deepEqual(f.demo().view(), saved);
});

test('polls read changes from disk, wake early for urgent work and deduplicate', t => {
  const f = setup(t);
  f.put([]);
  const desk = f.start();
  const delayed = fact('a', 'update');
  f.put([delayed]);
  f.advance('09');
  assert.deepEqual(desk.check().items, []);
  f.put([delayed, fact('b', 'urgent')]);
  const before = readFileSync(f.input);
  const result = desk.check();
  assert.deepEqual(result.items.map(i => i.lane), ['today', 'now']);
  assert.deepEqual(desk.check(), result);
  assert.deepEqual(readFileSync(f.input), before);
});

test('scheduled check uses saved feedback after restart without modifying intake', t => {
  const f = setup(t);
  f.put([fact('first', 'update')]);
  const original = readFileSync(f.input);
  const desk = f.start();
  desk.review('first', 'useful');
  desk.review('first', 'approve');
  assert.deepEqual(readFileSync(f.input), original);
  f.put([fact('next', 'routine')]);
  const resumed = f.start();
  assert.deepEqual(resumed.view(), desk.view());
  f.advance('12');
  const result = resumed.check();
  assert.deepEqual(result.items.map(i => [i.id, i.rating, i.lane]),
    [['first', 1, 'approved'], ['next', 0, 'today']]);
  assert.deepEqual(f.start().view(), result);
});

test('a broken input preserves the last review until the next valid poll', t => {
  const f = setup(t);
  f.put([fact('ok', 'urgent')]);
  const desk = f.start();
  const saved = readFileSync(f.stateFile);
  for (const bad of ['[', '[{}]']) {
    writeFileSync(f.input, bad);
    const view = desk.check();
    assert.ok(view.warning);
    assert.deepEqual(view.items.map(i => i.id), ['ok']);
    assert.deepEqual(readFileSync(f.stateFile), saved);
  }
  f.put([fact('new', 'urgent')]);
  const recovered = desk.check();
  assert.equal(recovered.warning, null);
  assert.deepEqual(recovered.items.map(i => i.id), ['ok', 'new']);
});

test('input, temporary writes and other reviews must use separate paths', t => {
  const f = setup(t);
  f.put([]);
  assert.throws(() => openDesk({ input: f.input, stateFile: f.input }), /separate/);
  const alternate = f.input + '.local.json';
  const separate = alternate + '.tmp';
  writeFileSync(separate, '[]');
  const desk = openDesk({ input: separate, stateFile: alternate });
  assert.equal(desk.view().warning, null);
  assert.equal(readFileSync(separate, 'utf8'), '[]');
  f.start();
  assert.throws(() => f.demo(), /separate/);
});

async function listen(t, desk) {
  const server = serve(desk);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  function call(path, method = 'GET', headers = {}, body) {
    return new Promise((resolve, reject) => {
      const req = request(origin, { path, method, headers, agent: false }, res => {
        let text = '';
        res.setEncoding('utf8').on('data', data => { text += data; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  const post = (body, headers = {}) => call('/review', 'POST',
    { origin, 'content-type': 'application/json', ...headers }, body);
  return { call, post };
}

test('HTTP serves the dashboard and view but never arbitrary files or foreign hosts', async t => {
  const desk = setup(t).demo();
  const { call } = await listen(t, desk);
  const page = await call('/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  const view = await call('/desk');
  assert.equal(view.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(view.text), desk.view());
  for (const path of ['/server.mjs', '/sample.json', '/.state/demo.json', '/../package.json', '/review']) {
    assert.equal((await call(path)).status, 404);
  }
  assert.equal((await call('/desk', 'GET', { host: 'other.invalid' })).status, 403);
  assert.equal((await call('/desk', 'GET', { origin: 'https://other.invalid' })).status, 403);
});

test('HTTP rejects invalid requests without recording a decision', async t => {
  const desk = setup(t).demo();
  const { call, post } = await listen(t, desk);
  const before = structuredClone(desk.view());
  const body = JSON.stringify({ id: before.items[0].id, action: 'approve' });
  assert.equal((await call('/review', 'POST', { 'content-type': 'application/json' }, body)).status, 403);
  assert.equal((await post(body, { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await post(body, { 'content-type': 'text/plain' })).status, 403);
  assert.equal((await post('x'.repeat(4097))).status, 413);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post('{"id":"missing","action":"approve"}')).status, 400);
  assert.deepEqual(desk.view(), before);
});

test('same-origin check, raise, vote and approval persist through HTTP', async t => {
  const f = setup(t);
  f.put([]);
  const { post } = await listen(t, f.start());
  f.put([fact('a', 'routine')]);
  for (const [action, lane] of [['check', 'held'], ['raise', 'now'], ['unhelpful', 'now'], ['approve', 'approved']]) {
    const result = await post(JSON.stringify({ id: 'a', action }));
    assert.equal(result.status, 200);
    assert.equal(JSON.parse(result.text).items[0].lane, lane);
  }
  const saved = f.start().view().items[0];
  assert.equal(saved.rating, -1);
  assert.equal(saved.lane, 'approved');
});
