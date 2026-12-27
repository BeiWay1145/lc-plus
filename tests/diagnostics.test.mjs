import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLedger } from '../ledger.mjs';
import { createDispatch } from '../dispatch.mjs';

const marker = /private-(?:key|model|endpoint|instruction|input|reply|output|error|scope)/;
const tick = () => new Promise(resolve => setImmediate(resolve));
const success = (content = '{}', finish_reason = 'stop') =>
  Response.json({ choices: [{ message: { content }, finish_reason }], usage: { total_tokens: 9 } });

function setup(t) {
  const ledger = createLedger(() => dispatch.onInvalidate());
  const context = {
    characterId: 0, characters: [{ avatar: 'fixture.png' }],
    chatId: 'fixture', chatMetadata: { integrity: 'fixture' },
  };
  const dispatch = createDispatch(ledger, () => context);
  const { api } = dispatch;
  let scope;
  let epoch = 0;
  function bind(path, candidateId = 'first') {
    scope = {
      worldId: 'world', lineageId: 'line', instanceId: 'instance', branchId: 'main',
      messageId: 'msg' + path.length, candidateId, commitId: path.at(-1),
      parentCommitId: path.at(-2) ?? null, attemptId: 'private-scope-' + ++epoch,
      permissionRevision: 'p1', epoch,
    };
    assert.equal(ledger.bind(scope).status, 'bound');
    dispatch.onBind(scope);
    return () => {
      assert.equal(ledger.sync(scope, {
        mode: 'snapshot', path, profiles: [], entries: [], tombstones: [],
      }).status, 'applied');
      dispatch.onSync(scope);
    };
  }
  bind(['root', 'a'])();
  dispatch.configure({
    url: 'https://private-endpoint.invalid/v1/chat/completions',
    model: 'private-model', key: 'private-key', extract: true, guidance: true,
  });
  const events = [];
  const unsubscribe = api.subscribeCalls(event => events.push(event));
  t.after(() => {
    unsubscribe();
    dispatch.reset();
  });
  function job(options = {}) {
    return {
      scope, poolId: 'default', grantId: dispatch.capabilities().extractGrantId,
      task: 'turn-extract-v1', idempotencyKey: 'diagnostics-' + epoch,
      deadlineMs: Date.now() + 2000, priority: 0,
      estimatedInputTokens: 10, expectedOutputTokens: 50, ...options,
    };
  }
  function submit(options) {
    return api.submitExtraction(job(options),
      { instruction: 'private-instruction', input: 'private-input', reply: 'private-reply' });
  }
  return { api, bind, dispatch, job, submit, events, unsubscribe };
}

function settled(api, ticket, errorClass) {
  const summary = api.callStatus(ticket.id);
  assert.equal(summary.ticketId, ticket.id);
  assert.equal(summary.stage, 'settled');
  assert.equal(summary.purpose, 'extract');
  assert.ok(Number.isFinite(summary.elapsedMs) && summary.elapsedMs >= 0);
  assert.equal(summary.errorClass, errorClass);
  assert.equal(summary.handled, false);
  assert.equal(typeof summary.retryable, 'boolean');
  assert.doesNotMatch(JSON.stringify(summary), marker);
  return summary;
}

const rejected = code => Response.json({
  error: true,
  status: 422,
  message: `403 {"error":{"code":${JSON.stringify(code)},"message":"private-error"}}`,
}, { status: 422 });

for (const [name, respond, status, errorClass, httpStatus] of [
  ['nested 403 with 4011', () => rejected(4011), 'failed', 'provider_rejected', 422],
  ['nested 403 with U002', () => rejected('U002'), 'failed', 'provider_rejected', 422],
  ['ordinary bad request', () => Response.json({ message: 'private-error' }, { status: 400 }),
    'failed', 'invalid_request', 400],
  ['rate limited', () => new Response('private-error', { status: 429, headers: { 'Retry-After': '1' } }),
    'rate_limited', 'rate_limited', 429],
  ['temporary service error', () => new Response('private-error', { status: 503 }),
    'failed', 'service_error', 503],
  ['safety refusal', () => Response.json({
    choices: [{ message: { refusal: 'private-error' }, finish_reason: 'stop' }],
  }), 'failed', 'safety_refusal', 200],
  ['connection dropped after send', async () => { throw new TypeError('private-error'); },
    'failed', 'unknown_delivery'],
  ['truncated', () => success('{"private-output":true}', 'length'), 'failed', 'invalid_output'],
  ['malformed model JSON', () => success('private-output'), 'failed', 'invalid_output'],
  ['malformed response envelope', () => new Response('private-output'), 'failed', 'invalid_output'],
]) {
  test('managed extraction diagnostics identify ' + name, async t => {
    const { api, submit, events } = setup(t);
    const fetch = t.mock.method(globalThis, 'fetch', async () => respond());
    const ticket = submit();
    const result = await ticket.result;
    assert.equal(result.status, status);
    assert.equal(result.errorClass, errorClass);
    assert.equal(result.data, undefined);
    const summary = settled(api, ticket, errorClass);
    assert.equal(summary.sent, true);
    assert.equal(summary.outcome, status);
    assert.equal(summary.retryable, [429, 503].includes(httpStatus));
    if (httpStatus) assert.equal(summary.httpStatus, httpStatus);
    if (name.includes('nested')) {
      assert.equal(summary.upstreamStatus, 403);
      assert.equal(String(summary.upstreamCode), name.split(' ').at(-1));
    }
    const receipt = api.callReceipts().find(receipt => receipt.id === ticket.id);
    assert.equal(receipt.errorClass, summary.errorClass);
    assert.equal(receipt.httpStatus, summary.httpStatus);
    assert.equal(fetch.mock.callCount(), 1);
    assert.doesNotMatch(JSON.stringify({ result, events, receipt }), marker);
  });
}

test('disabled extraction reports refusal before any network call', async t => {
  const { api, dispatch, submit, events } = setup(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => success());
  dispatch.setEnabled(false);
  const ticket = submit();
  const result = await ticket.result;
  assert.equal(result.status, 'disabled');
  assert.equal(result.errorClass, 'disabled');
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(api.callStatus(ticket.id), null);
  assert.deepEqual(events, []);
});

test('a synchronous fetch exception records a retriable transport error before start', async t => {
  const { api, submit, events } = setup(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new TypeError('private-error'); });
  const ticket = submit();
  const result = await ticket.result;
  assert.equal(result.status, 'failed');
  assert.equal(result.errorClass, 'transport');
  const summary = settled(api, ticket, 'transport');
  assert.equal(summary.started, false);
  assert.equal(summary.retryable, true);
  assert.equal(fetch.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify({ result, events }), marker);
});

test('a sent deadline expires once and suppresses late output', async t => {
  const { api, submit, events } = setup(t);
  let release;
  const fetch = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
  const ticket = submit({ deadlineMs: Date.now() + 100 });
  await tick();
  assert.equal(api.callStatus(ticket.id).sent, true);
  const result = await ticket.result;
  assert.equal(result.status, 'timeout');
  assert.equal(result.errorClass, 'timeout');
  const summary = settled(api, ticket, 'timeout');
  assert.equal(summary.sent, true);
  release(success('{"private-output":true}'));
  await tick();
  assert.deepEqual(api.callStatus(ticket.id), summary);
  assert.equal(fetch.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify({ result, events }), marker);
});

test('success exposes lifecycle events, acknowledgement and unsubscribe', async t => {
  const { api, submit, bind, events, unsubscribe } = setup(t);
  let release;
  t.mock.method(globalThis, 'fetch', () => release
    ? Promise.resolve(success())
    : new Promise(resolve => { release = resolve; }));
  const ticket = submit();
  await tick();
  assert.equal(api.acknowledgeCall(ticket.id), false);
  const sync = bind(['root', 'a', 'b']);
  release(success('{"private-output":true}'));
  await tick();
  assert.equal(api.callStatus(ticket.id).stage, 'pending');
  sync();
  const result = await ticket.result;
  assert.equal(result.status, 'success');
  assert.deepEqual(result.data, { 'private-output': true });
  const summary = api.callStatus(ticket.id);
  assert.equal(summary.outcome, 'success');
  assert.equal(summary.stage, 'settled');
  assert.equal(summary.handled, false);
  assert.deepEqual([...new Set(events.filter(event => event.ticketId === ticket.id).map(event => event.stage))],
    ['queued', 'sent', 'pending', 'settled']);
  assert.doesNotMatch(JSON.stringify({ summary, events }), marker);
  assert.equal(api.acknowledgeCall(ticket.id), true);
  await tick();
  assert.equal(api.callStatus(ticket.id).handled, true);
  assert.equal(events.at(-1).handled, true);
  const eventCount = events.length;
  assert.equal(api.acknowledgeCall(ticket.id), true);
  await tick();
  assert.equal(events.length, eventCount);
  unsubscribe();
  assert.equal((await submit().result).status, 'success');
  assert.equal(events.length, eventCount);
});

test('throwing and rejecting subscribers do not stop other listeners or extraction', async t => {
  const { api, submit } = setup(t);
  t.mock.method(globalThis, 'fetch', async () => success());
  const throwing = api.subscribeCalls(() => { throw Error('private-error'); });
  const rejecting = api.subscribeCalls(async () => { throw Error('private-error'); });
  const observed = [];
  const unsubscribe = api.subscribeCalls(event => observed.push(event.stage));
  t.after(() => { throwing(); rejecting(); unsubscribe(); });
  const result = await submit().result;
  await tick();
  assert.equal(result.status, 'success');
  assert.ok(observed.includes('settled'));
});

test('guidance marks an invalid successful transport result and fallback in its summary', async t => {
  const { api, dispatch, job, events } = setup(t);
  t.mock.method(globalThis, 'fetch', async () => success('private-output'));
  const ticket = api.submit(job({
    purpose: 'guidance', kind: 'guidance', task: 'guidance', grantId: dispatch.capabilities().grantId,
  }), 'private-input');
  assert.equal((await ticket.result).status, 'success');
  dispatch.guidanceOutcome(ticket.id, true, true);
  await tick();
  const summary = api.callStatus(ticket.id);
  assert.equal(summary.purpose, 'guidance');
  assert.equal(summary.outcome, 'success');
  assert.equal(summary.errorClass, 'invalid_output');
  assert.equal(summary.fallbackUsed, true);
  assert.deepEqual(events.at(-1), summary);
  assert.doesNotMatch(JSON.stringify({ summary, events }), marker);
});

for (const action of ['cancel', 'reroll']) {
  test(action + ' keeps late extraction output out of the active result', async t => {
    const { api, submit, bind, events } = setup(t);
    let release;
    const fetch = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
    const ticket = submit();
    await tick();
    if (action === 'cancel') ticket.cancel();
    else bind(['root', 'replacement'], 'second')();
    const result = await ticket.result;
    const expected = action === 'cancel' ? 'cancelled' : 'stale';
    assert.equal(result.status, expected);
    assert.equal(result.errorClass, expected);
    const summary = settled(api, ticket, expected);
    release(success('{"private-output":true}'));
    await tick();
    assert.equal(result.data, undefined);
    assert.deepEqual(api.callStatus(ticket.id), summary);
    assert.equal(fetch.mock.callCount(), 1);
    assert.doesNotMatch(JSON.stringify({ result, events }), marker);
  });
}
