import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLedger } from '../ledger.mjs';
import { createDispatch } from '../dispatch.mjs';

function setup() {
  const ledger = createLedger(() => dispatch.onInvalidate());
  const context = { characterId: 0, characters: [{ avatar: 'fixture.png' }], chatId: 'fixture', chatMetadata: { integrity: 'fixture' } };
  const dispatch = createDispatch(ledger, () => context);
  let epoch = 0, scope;
  function bind(path, changes = {}) {
    scope = {
      worldId: 'world', lineageId: 'line', instanceId: 'instance', branchId: 'main',
      messageId: 'msg' + path.length, candidateId: 'first', commitId: path.at(-1),
      parentCommitId: path.at(-2) ?? null, attemptId: 'attempt' + ++epoch,
      permissionRevision: 'p1', epoch, ...changes,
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
  function reserve(options = {}) {
    return dispatch.api.reserve({
      scope, poolId: 'default', purpose: 'extract', task: 'summary', kind: 'extract',
      idempotencyKey: 'key' + epoch, deadlineMs: Date.now() + 2000, priority: 0,
      estimatedInputTokens: 1, expectedOutputTokens: 2, followPath: true, ...options,
    });
  }
  return { dispatch, context, bind, reserve, report: dispatch.api.report };
}

async function sent(env, options) {
  const ticket = env.reserve(options);
  assert.equal((await ticket.result).status, 'reserved');
  assert.equal(env.report(ticket.id, 'sent').status, 'sent');
  return ticket;
}

const receipt = { started: true, total_tokens: 12 };
test('sent extraction follows a continuous path across floors', async () => {
  const env = setup();
  const ticket = await sent(env);
  env.bind(['root', 'a', 'b'])();
  env.bind(['root', 'a', 'b', 'c'])();
  assert.equal(env.report(ticket.id, 'finished', receipt).status, 'finished');
  assert.equal((await ticket.settled).status, 'finished');
});

for (const [name, path, changes] of [
  ['reroll', ['root', 'a2'], { candidateId: 'second' }],
  ['branch', ['root', 'a', 'b'], { branchId: 'alternate' }],
  ['edited ancestor', ['edited', 'a', 'b'], {}],
]) {
  test(name + ' rejects output but accounts for late 429 once', async () => {
    const env = setup();
    const ticket = await sent(env);
    env.bind(path, changes)();
    assert.equal((await ticket.settled).status, 'stale');
    assert.equal(env.dispatch.capabilities().pool.active, 1);
    const late = env.report(ticket.id, 'rate_limited', { started: true, usage: { total_tokens: 12 }, httpStatus: 429, retryAfterMs: 200 });
    assert.equal(late.status, 'stale');
    assert.equal(late.accounted, true);
    env.report(ticket.id, 'finished', receipt);
    const { pool, callStats } = env.dispatch.capabilities();
    assert.equal(pool.active, 0);
    assert.ok(pool.cooldown > Date.now());
    assert.equal(callStats.extract.tokenTotals.total_tokens, 12);
    assert.equal(callStats.extract.settled, 1);
  });
}

for (const status of ['finished', 'stale']) {
  test('receipt in bind gap resolves as ' + status, async () => {
    const env = setup();
    const ticket = await sent(env);
    const sync = env.bind([status === 'finished' ? 'root' : 'edited', 'a', 'b']);
    assert.equal(env.report(ticket.id, 'finished', receipt).status, 'pending');
    sync();
    assert.equal((await ticket.settled).status, status);
  });
}

test('unsent reservation requires a fresh ticket after rebinding', async () => {
  const env = setup();
  const ticket = env.reserve();
  await ticket.result;
  env.bind(['root', 'a', 'b'])();
  assert.equal((await ticket.settled).status, 'stale');
  assert.equal(env.report(ticket.id, 'sent').status, 'stale');
  const replacement = await sent(env);
  env.report(replacement.id, 'finished', receipt);
});

test('expired network work accepts one late receipt', async () => {
  const env = setup();
  const ticket = await sent(env, { deadlineMs: Date.now() + 100 });
  await new Promise(resolve => setTimeout(resolve, 150));
  await ticket.settled;
  assert.equal(env.report(ticket.id, 'finished', receipt).accounted, true);
  env.report(ticket.id, 'finished', receipt);
  assert.equal(env.dispatch.capabilities().callStats.extract.tokenTotals.total_tokens, 12);
});

test('sent extraction cannot be dispatched twice across floors', async () => {
  const env = setup();
  const ticket = await sent(env);
  assert.notEqual(env.report(ticket.id, 'sent').status, 'sent');
  env.bind(['root', 'a', 'b'])();
  assert.equal(env.reserve({ idempotencyKey: 'key1' }).status, 'conflict');
  assert.equal(env.report(ticket.id, 'finished', receipt).status, 'finished');
  assert.equal(env.dispatch.capabilities().callStats.extract.sent, 1);
});

test('permission revision invalidates the old selection', async () => {
  const env = setup();
  const ticket = await sent(env);
  env.bind(['root', 'a', 'b'], { permissionRevision: 'p2' })();
  env.report(ticket.id, 'finished', receipt);
  assert.equal((await ticket.settled).status, 'stale');
});

test('reset during a pending sync prevents acceptance', async () => {
  const env = setup();
  const ticket = await sent(env);
  env.bind(['root', 'a', 'b']);
  assert.equal(env.report(ticket.id, 'finished', receipt).status, 'pending');
  env.dispatch.reset();
  assert.equal((await ticket.settled).status, 'stale');
});

for (const scenario of ['chat switch', 'legacy', 'same head']) {
  test(scenario + ' checks scope continuity', async () => {
    const env = setup();
    const ticket = await sent(env, { followPath: scenario !== 'legacy' });
    if (scenario === 'chat switch') env.context.chatId = 'other';
    else env.bind(scenario === 'legacy' ? ['root', 'a', 'b'] : ['root', 'a'])();
    env.report(ticket.id, 'finished', receipt);
    assert.equal((await ticket.settled).status, scenario === 'same head' ? 'finished' : 'stale');
  });
}

test('queued work expires on rebind before reservation', async () => {
  const env = setup();
  const active = [];
  for (let i = 0; i < env.dispatch.capabilities().pool.concurrency; i++) {
    active.push(await sent(env, { idempotencyKey: 'active' + i }));
  }
  const queued = env.reserve();
  assert.equal(env.dispatch.capabilities().pool.queued, 1);
  env.bind(['root', 'a', 'b'])();
  assert.equal((await queued.result).status, 'stale');
  for (const ticket of active) env.report(ticket.id, 'finished', receipt);
});

test('missing sync times out a pending receipt', async () => {
  const env = setup();
  const ticket = await sent(env, { deadlineMs: Date.now() + 100 });
  env.bind(['root', 'a', 'b']);
  assert.equal(env.report(ticket.id, 'finished', receipt).status, 'pending');
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal((await ticket.settled).status, 'timeout');
});

test('cancelled ticket still enforces late 429 cooldown', async () => {
  const env = setup();
  const ticket = await sent(env);
  ticket.cancel();
  assert.equal((await ticket.settled).status, 'cancelled');
  const late = env.report(ticket.id, 'rate_limited', { started: true, httpStatus: 429, retryAfterMs: 200 });
  assert.equal(late.accounted, true);
  assert.ok(env.dispatch.capabilities().pool.cooldown > Date.now());
});
