import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDispatch } from '../dispatch.mjs';
import { createLedger } from '../ledger.mjs';
import { endpoint } from '../model-settings.mjs';

const primary = { id: 'primary', name: 'Primary', url: 'https://primary.invalid/first/v1', model: 'primary', key: 'fixture-p', remember: true };
const sibling = { id: 'sibling', name: 'Sibling', url: 'https://primary.invalid/second/v1', model: 'sibling', key: 'fixture-s', remember: true };
const backup = { id: 'backup', name: 'Backup', url: 'https://backup.invalid', model: 'backup', key: 'fixture-b', remember: true };
const quick = { url: 'https://quick.invalid', model: 'quick', key: 'fixture-q', remember: true };
const row = (id, retries = 0, enabled = true) => ({ id, retries, enabled });
const chain = [row('primary', 1), row('backup')];
const tick = () => new Promise(resolve => setImmediate(resolve));
const response = (content = '{}', finish_reason = 'stop', extras = {}) =>
  Response.json({ choices: [{ message: { content, ...extras }, finish_reason }] });
const http = (status, code) => Response.json(code ? { error: { code } } : {}, { status });
const limited = seconds => new Response(null, { status: 429, headers: { 'Retry-After': String(seconds) } });

function setup(t, reply) {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
  const ledger = createLedger(() => dispatch.onInvalidate());
  const context = { characterId: 0, characters: [{ avatar: 'fixture.png' }], chatId: 'fixture', chatMetadata: { integrity: 'fixture' } };
  const dispatch = createDispatch(ledger, () => context, { storage });
  const scope = {
    worldId: 'world', lineageId: 'line', instanceId: 'instance', branchId: 'main',
    messageId: 'msg2', candidateId: 'first', commitId: 'a', parentCommitId: 'root',
    attemptId: 'attempt1', permissionRevision: 'p1', epoch: 1,
  };
  assert.equal(ledger.bind(scope).status, 'bound');
  dispatch.onBind(scope);
  assert.equal(ledger.sync(scope, { mode: 'snapshot', path: ['root', 'a'], profiles: [], entries: [], tombstones: [] }).status, 'applied');
  dispatch.onSync(scope);
  t.after(() => dispatch.reset());
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = {
      at: Date.now(), url, method: options.method, signal: options.signal,
      authorization: new Headers(options.headers).get('authorization'), body: JSON.parse(options.body),
    };
    requests.push(request);
    return reply(request, requests.length);
  });
  const { api } = dispatch;
  function nextHead() {
    const next = { ...scope, messageId: 'msg3', commitId: 'b', parentCommitId: 'a', attemptId: 'attempt2', epoch: 2 };
    assert.equal(ledger.bind(next).status, 'bound');
    dispatch.onBind(next);
    return () => {
      assert.equal(ledger.sync(next, { mode: 'snapshot', path: ['root', 'a', 'b'], profiles: [], entries: [], tombstones: [] }).status, 'applied');
      dispatch.onSync(next);
    };
  }
  function configure(plan, consent = true) {
    dispatch.configure({ ...quick, guidance: true, extract: true, library: [primary, sibling, backup], plan, consent });
  }
  const enable = (rows = chain, overrides) => configure({ enabled: true, automatic: true, chains: { default: rows, ...overrides } });
  function job(id, overrides) {
    return {
      scope, poolId: 'default', task: 'fixture-call', idempotencyKey: id,
      deadlineMs: Date.now() + 12000, priority: 0, estimatedInputTokens: 10, expectedOutputTokens: 50, ...overrides,
    };
  }
  const extract = (id = 'extract', overrides) => api.submitExtraction(
    job(id, { grantId: dispatch.capabilities().extractGrantId, ...overrides }),
    { instruction: 'fixture instruction', input: 'fixture input', reply: 'fixture reply' },
  );
  const guide = (id = 'guide', overrides) => api.submit(
    job(id, { grantId: dispatch.capabilities().grantId, purpose: 'guidance', ...overrides }), 'fixture guidance',
  );
  return { api, dispatch, configure, enable, extract, guide, nextHead, requests };
}

function routes(requests, expected) {
  assert.deepEqual(requests.map(({ url, authorization, body, method }) => [url, authorization, body.model, method]),
    expected.map(({ url, key, model }) => [endpoint(url), 'Bearer ' + key, model, 'POST']));
}

test('old, disabled and unconfirmed plans do not turn on automatic resend', async t => {
  const env = setup(t, () => http(503));
  const chains = { default: chain };
  env.configure({ enabled: true, chains });
  assert.throws(() => env.configure({ enabled: true, automatic: true, chains }, false));
  env.dispatch.reload();
  assert.equal((await env.extract('old').result).status, 'failed');
  env.configure({ enabled: false, automatic: true, chains });
  assert.equal((await env.extract('off').result).status, 'failed');
  routes(env.requests, [primary, quick]);
});

test('a logical extraction retries 502 and 503, skips disabled items, and settles once on backup', async t => {
  const env = setup(t, (_, n) => n < 3 ? http(n === 1 ? 502 : 503) : response('{"ok":true}'));
  env.enable([row('primary', 1), row('sibling', 3, false), row('backup')]);
  const events = [];
  t.after(env.api.subscribeCalls(event => events.push(event)));
  const ticket = env.extract();
  const duplicate = env.extract();
  const result = await ticket.result;
  assert.ok(duplicate.id === ticket.id || duplicate.id === null);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.data, { ok: true });
  assert.equal((await duplicate.result).status, duplicate.id === ticket.id ? 'success' : 'conflict');
  assert.equal((await env.extract().result).status, 'conflict');
  routes(env.requests, [primary, primary, backup]);
  assert.ok(env.requests[1].at > env.requests[0].at);
  const [first, ...others] = env.requests;
  for (const { body } of others) assert.deepEqual(body.messages, first.body.messages);
  const status = env.api.callStatus(ticket.id);
  assert.deepEqual([status.stage, status.attempt, status.maxAttempts, status.backupUsed], ['settled', 3, 3, true]);
  assert.equal(events.filter(event => event.stage === 'settled').length, 1);
  const counts = env.dispatch.capabilities().callStats.extract;
  assert.equal(counts.requested, 1);
  assert.equal(counts.reserved, 3);
  assert.equal(counts.sent, 3);
  assert.equal(counts.started, 3);
  assert.equal(counts.settled, 1);
  assert.equal(counts.terminal.success, 1);
});

test('the chain sends no more than eight HTTP requests across three eligible items', async t => {
  const env = setup(t, () => http(503));
  env.enable([row('primary', 3), row('sibling', 3), row('backup', 3)]);
  const ticket = env.guide();
  assert.equal((await ticket.result).status, 'failed');
  routes(env.requests, [...Array(4).fill(primary), ...Array(4).fill(sibling)]);
  const status = env.api.callStatus(ticket.id);
  assert.deepEqual([status.attempt, status.maxAttempts, status.backupUsed], [8, 8, true]);
});

test('every transmission uses the RPM allowance and an exhausted allowance prevents resend', async t => {
  const env = setup(t, (_, n) => n >= 20 ? http(503) : response());
  env.enable();
  for (let index = 1; index < 20; index++) {
    assert.equal((await env.guide('warmup-' + index).result).status, 'success');
  }
  const ticket = env.extract();
  assert.equal((await ticket.result).status, 'rate_limited');
  assert.equal(env.requests.length, 20);
  assert.equal(env.api.callStatus(ticket.id).attempt, 1);
  assert.equal(env.dispatch.capabilities().callStats.extract.sent, 1);
});

test('429 shares cooldown by origin and can switch to an independent origin without waiting', async t => {
  const env = setup(t, ({ body }) => body.model === primary.model ? limited(60) : response());
  env.enable([row('primary', 1), row('sibling', 1), row('backup')], { guidance: [row('sibling'), row('backup')] });
  const ticket = env.extract();
  assert.equal((await ticket.result).status, 'success');
  assert.equal(env.api.callStatus(ticket.id).backupUsed, true);
  assert.equal((await env.guide().result).status, 'success');
  routes(env.requests, [primary, backup, backup]);
});

test('429 can wait on the selected item when it has a retry and the deadline permits it', async t => {
  const env = setup(t, (_, n) => n === 1 ? limited(1) : response());
  env.enable();
  const ticket = env.extract();
  assert.equal((await ticket.result).status, 'success');
  routes(env.requests, [primary, primary]);
  assert.ok(env.requests[1].at - env.requests[0].at >= 1000);
  const status = env.api.callStatus(ticket.id);
  assert.deepEqual([status.attempt, status.maxAttempts, status.backupUsed], [2, 3, false]);
});

test('429 without a retry skips to a different origin even when there is time to wait', async t => {
  const env = setup(t, (_, n) => n === 1 ? limited(1) : response());
  env.enable([row('primary'), row('sibling'), row('backup')]);
  assert.equal((await env.extract().result).status, 'success');
  routes(env.requests, [primary, backup]);
});

test('a new zero-retry ticket prefers an independent backup during an existing cooldown', async t => {
  const env = setup(t, ({ body }) => body.model === primary.model ? limited(5) : response());
  env.enable([row('primary'), row('sibling'), row('backup')], { guidance: [row('sibling'), row('backup')] });
  assert.equal((await env.extract().result).status, 'success');
  const guidance = env.guide();
  assert.equal((await guidance.result).status, 'success');
  assert.equal(env.api.callStatus(guidance.id).backupUsed, true);
  assert.ok(env.requests.at(-1).at - env.requests[0].at < 5000);
  routes(env.requests, [primary, backup, backup]);
});

test('an origin-only chain returns the 429 without sending to a different path on that origin', async t => {
  const env = setup(t, () => limited(60));
  env.enable([row('primary', 1), row('sibling', 1)]);
  const ticket = env.extract();
  const result = await ticket.result;
  assert.equal(result.status, 'rate_limited');
  assert.equal(result.retryAfterSource, 'header');
  assert.ok(result.retryAt > Date.now() + 50_000);
  assert.equal(env.api.callStatus(ticket.id).backupUsed, false);
  routes(env.requests, [primary]);
});

for (const stop of ['cancel', 'revoke']) {
  test(stop + ' while queued for backoff prevents the next request', async t => {
    const env = setup(t, () => http(503));
    env.enable();
    const events = [];
    const controller = new AbortController();
    t.after(env.api.subscribeCalls(event => {
      events.push(event.stage);
      if (event.stage !== 'retrying') return;
      if (stop === 'cancel') controller.abort();
      else env.api.revokeExtraction();
    }));
    const ticket = env.extract('backoff', { signal: controller.signal });
    const result = await ticket.result;
    assert.equal(result.status, stop === 'cancel' ? 'cancelled' : 'stale');
    assert.ok(events.includes('retrying'));
    assert.equal(env.api.callStatus(ticket.id).attempt, 1);
    routes(env.requests, [primary]);
  });
}

for (const [name, reply, error] of [
  ['invalid JSON output', () => response('not JSON'), 'invalid_output'],
  ['invalid HTTP response body', () => new Response('not JSON'), 'invalid_output'],
  ['provider rejection', () => http(503, 'ACCESS_REJECTED'), 'provider_rejected'],
  ['safety HTTP error', () => http(502, 'CONTENT_FILTER'), 'safety_refusal'],
  ['safety HTTP service unavailable', () => http(503, 'CONTENT_FILTER'), 'safety_refusal'],
  ['safety HTTP limit', () => http(429, 'CONTENT_FILTER'), 'safety_refusal'],
  ['invalid request in a rate-limit response', () => http(429, 'INVALID_REQUEST'), 'invalid_request'],
  ['safety finish reason', () => response('', 'content_filter'), 'safety_refusal'],
  ['refusal in successful response', () => response('', 'stop', { refusal: 'refused' }), 'safety_refusal'],
  ['delivery unknown', () => { throw new TypeError('fixture connection dropped'); }, 'unknown_delivery'],
  ['gateway timeout', () => http(504), 'timeout'],
  ['other service error', () => http(500), 'service_error'],
]) {
  test(name + ' never resends the extraction', async t => {
    const env = setup(t, reply);
    env.enable();
    const ticket = env.extract();
    const result = await ticket.result;
    assert.equal(result.status, 'failed');
    assert.equal(result.errorClass, error);
    assert.equal(env.api.callStatus(ticket.id).attempt, 1);
    routes(env.requests, [primary]);
  });
}

test('same-origin dispatch instances hold one logical lock through backoff', async t => {
  const held = new Set();
  const names = [];
  const locks = {
    async request(name, options, callback) {
      assert.deepEqual(options, { ifAvailable: true });
      names.push(name);
      if (held.has(name)) return callback(null);
      held.add(name);
      try { return await callback({ name }); }
      finally { held.delete(name); }
    },
  };
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { navigator } });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
    if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
    else delete navigator.locks;
  });
  const first = setup(t, () => { throw Error('fetch should be captured in the shared mock'); });
  const second = setup(t, (_, n) => n === 1 ? http(503) : response());
  first.enable();
  second.enable();
  let competing;
  const retried = new Promise(resolve => {
    t.after(first.api.subscribeCalls(event => {
      if (event.stage !== 'retrying') return;
      competing = second.extract();
      resolve();
    }));
  });
  const ticket = first.extract();
  await Promise.race([retried, ticket.result]);
  assert.ok(competing, 'the first ticket should pass through retrying');
  assert.equal((await competing.result).status, 'conflict');
  assert.equal(second.api.callStatus(competing.id).sent, false);
  assert.equal((await ticket.result).status, 'success');
  routes(second.requests, [primary, primary]);
  assert.equal(names.length, 2);
  assert.equal(names[0], names[1]);
  assert.match(names[0], /^lcplus:call:[a-f0-9]{64}$/);
});

test('a retry preserves the bound extraction ticket while a new head awaits sync', async t => {
  let release;
  const env = setup(t, (_, n) => n === 1 ? new Promise(resolve => { release = resolve; }) : response());
  env.enable();
  const ticket = env.extract();
  await tick();
  const sync = env.nextHead();
  release(http(503));
  await new Promise(resolve => setTimeout(resolve, 350));
  routes(env.requests, [primary]);
  assert.notEqual(env.api.callStatus(ticket.id).stage, 'settled');
  sync();
  assert.equal((await ticket.result).status, 'success');
  routes(env.requests, [primary, primary]);
});

for (const stop of ['cancel', 'revoke', 'change automatic plan']) {
  test(stop + ' prevents resend and late success from an in-flight attempt', async t => {
    let release;
    const env = setup(t, () => new Promise(resolve => { release = resolve; }));
    env.enable();
    const ticket = env.extract();
    await tick();
    assert.equal(env.api.callStatus(ticket.id).sent, true);
    if (stop === 'cancel') ticket.cancel();
    else if (stop === 'revoke') env.api.revokeExtraction();
    else env.enable([row('primary', 1), row('sibling')]);
    const settled = await ticket.result;
    assert.equal(settled.status, stop === 'cancel' ? 'cancelled' : 'stale');
    assert.equal(env.requests[0].signal.aborted, true);
    release(http(503));
    await tick();
    assert.equal(env.api.callStatus(ticket.id).outcome, settled.status);
    routes(env.requests, [primary]);
  });
}
