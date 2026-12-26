import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLedger } from '../ledger.mjs';
import { createDispatch } from '../dispatch.mjs';

function setup(t) {
  const context = {
    characterId: 0, characters: [{ avatar: 'fixture.png' }],
    chatId: 'fixture', chatMetadata: { integrity: 'fixture' },
  };
  const ledger = createLedger(() => dispatch.onInvalidate());
  const dispatch = createDispatch(ledger, () => context);
  t.after(() => dispatch.reset());
  const calls = [];
  t.mock.method(globalThis, 'fetch', (url, options) => new Promise(resolve => {
    calls.push({ url, options, resolve, body: JSON.parse(options.body) });
  }));

  let epoch = 0, scope;
  function bind(path, changes = {}, snapshot = {}) {
    scope = {
      worldId: 'world', lineageId: 'line', instanceId: 'instance', branchId: 'main',
      messageId: 'msg' + path.length, candidateId: 'first', commitId: path.at(-1),
      parentCommitId: path.at(-2) ?? null, attemptId: 'attempt' + ++epoch,
      permissionRevision: 'p1', epoch, ...changes,
    };
    const bound = scope;
    assert.equal(ledger.bind(bound).status, 'bound');
    dispatch.onBind(bound);
    return () => {
      assert.equal(ledger.sync(bound, {
        mode: 'snapshot', path, profiles: [], entries: [], tombstones: [], ...snapshot,
      }).status, 'applied');
      dispatch.onSync(bound);
    };
  }

  const controls = new Map();
  const handlers = new Map();
  function control(id) {
    if (!controls.has(id)) controls.set(id, {});
    return controls.get(id);
  }
  for (const id of ['remote-purpose', 'remote-duration', 'duration-help', 'remote-url', 'remote-model',
    'remote-key', 'remote-on', 'remote-context', 'remote-state', 'extract-batch', 'extract-context']) control(id);
  const content = { isConnected: true };
  dispatch.plugin.render({
    content, $: id => controls.get(id), click: (id, handler) => handlers.set(id, handler),
    feedback: () => {},
  });
  function grant(purpose, fields = {}) {
    for (const [id, value] of Object.entries({
      'remote-purpose': { value: purpose }, 'remote-duration': { value: 'session' },
      'remote-url': { value: 'https://fixture.invalid/v1/chat/completions' },
      'remote-model': { value: 'fixture-model' }, 'remote-key': { value: 'fixture-key' },
      'remote-on': { checked: true }, 'extract-context': { checked: false },
      ...fields,
    })) Object.assign(control(id), value);
    click('remote-grant');
  }
  function click(id) {
    const handler = handlers.get(id);
    assert.equal(typeof handler, 'function', id);
    return handler();
  }
  function job(options = {}) {
    return {
      scope, poolId: 'default', task: 'turn-extract-v1', idempotencyKey: 'fixture-batch',
      deadlineMs: Date.now() + 2000, priority: 0,
      estimatedInputTokens: 40, expectedOutputTokens: 50, ...options,
    };
  }
  return { dispatch, bind, grant, calls, job };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

function respond(call, data, finishReason = 'stop', totalTokens = 9) {
  assert.ok(call, 'expected a captured request');
  call.resolve(Response.json({
    choices: [{ message: { content: JSON.stringify(data) }, finish_reason: finishReason }],
    usage: { total_tokens: totalTokens },
  }));
}

async function prepare(t, { count = 3, panel = false, includeContext = false, authorize = true } = {}) {
  const env = setup(t);
  const turns = Array.from({ length: count }, (_, i) => ({ input: '输入' + i, reply: '回复' + i }));
  const path = ['root'];
  const sources = [];
  for (const [i, turn] of turns.entries()) {
    if (panel && i === 1) path.push('panel');
    const commitId = 'turn-' + i;
    sources.push({
      commitId, parentCommitId: path.at(-1), messageId: 'message-' + i,
      candidateId: 'first', inputRevision: 'input-revision-' + i,
      replyRevision: 'reply-revision-' + i, digest: await env.dispatch.api.turnDigest(turn),
    });
    path.push(commitId);
  }
  const grantBatch = () => env.grant('extract', {
    'extract-batch': { checked: true }, 'extract-context': { checked: includeContext },
  });
  function bind(nextPath = path, pendingTurns = sources, changes = {}) {
    const last = pendingTurns.find(source => source.commitId === nextPath.at(-1));
    return env.bind(nextPath, {
      ...(last ? { messageId: last.messageId, candidateId: last.candidateId } : {}),
      ...changes,
    }, { pendingTurns });
  }
  bind()();
  if (authorize) grantBatch();
  function submit(size = turns.length, job = {}, body = {}) {
    return env.dispatch.api.submitExtractionBatch(env.job({
      grantId: env.dispatch.capabilities().batchGrantId,
      sources: sources.slice(0, size), ...job,
    }), {
      instruction: '提炼已发生事实', turns: turns.slice(0, size),
      ...(includeContext ? { context: '匿名额外前情' } : {}),
      private: '禁止外发字段', ...body,
    });
  }
  return { ...env, bind, path, sources, turns, grantBatch, submit };
}

const change = { at: 2, evidence: [1, 2], value: { event: '批准' } };

test('batch extraction requires explicit authorization and isolates grant revocations', async t => {
  const env = await prepare(t, { authorize: false });
  const caps = () => env.dispatch.capabilities();
  assert.equal(caps().batchExtraction, 1);
  assert.equal(caps().batchGrantId, null);
  env.grant('guidance');
  const guidance = caps().grantId;
  env.grant('extract');
  assert.ok(caps().extractGrantId);
  assert.equal(caps().batchGrantId, null);
  assert.equal((await (await env.submit()).result).status, 'disabled');
  assert.equal(env.calls.length, 0);

  env.grantBatch();
  assert.ok(caps().batchGrantId);
  assert.notEqual(caps().batchGrantId, caps().extractGrantId);
  assert.equal((await (await env.submit(3, { grantId: caps().extractGrantId })).result).status, 'disabled');
  const original = await env.submit();
  await tick();
  assert.equal(env.calls.length, 1);
  env.dispatch.api.revokeBatch();
  assert.equal(caps().batchGrantId, null);
  assert.ok(caps().extractGrantId);
  assert.equal(caps().grantId, guidance);
  respond(env.calls[0], { changes: [change] });
  assert.equal((await original.result).data, undefined);
  env.grantBatch();
  env.dispatch.api.revokeExtraction();
  assert.equal(caps().batchGrantId, null);
  assert.equal(caps().grantId, guidance);
});

for (const includeContext of [false, true]) {
  test('batch serializes only numbered turns with context permission ' + includeContext, async t => {
    const env = await prepare(t, { panel: true, includeContext });
    const ticket = await env.submit();
    await tick();
    assert.equal(env.calls.length, 1);
    const [{ body, options }] = env.calls;
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(body.max_tokens, 50);
    assert.match(body.messages[0].content, /提炼已发生事实/);
    const material = JSON.parse(body.messages[1].content);
    assert.deepEqual(material, {
      turns: env.turns.map((turn, index) => ({ n: index + 1, ...turn })),
      ...(includeContext ? { context: '匿名额外前情' } : {}),
    });
    assert.doesNotMatch(JSON.stringify(body), /input-revision|reply-revision|message-0|turn-0|fixture-key|禁止外发字段/);
    respond(env.calls[0], { changes: [change] });
    const result = await ticket.result;
    assert.equal(result.status, 'success');
    assert.deepEqual(result.data.changes, [change]);
    assert.deepEqual(result.sources, env.sources);
  });
}

for (const [name, value, finish, status] of [
  ['empty object', {}, 'stop', 'success'],
  ['explicit empty changes', { changes: [] }, 'stop', 'success'],
  ['same at for separate changes', { changes: [change, { ...change, value: { note: '另一变化' } }] }, 'stop', 'success'],
  ['nonarray changes', { changes: {} }, 'stop', 'failed'],
  ['missing evidence', { changes: [{ at: 2, value: {} }] }, 'stop', 'failed'],
  ['empty evidence', { changes: [{ at: 2, evidence: [], value: {} }] }, 'stop', 'failed'],
  ['duplicate evidence', { changes: [{ ...change, evidence: [1, 2, 2] }] }, 'stop', 'failed'],
  ['unordered evidence', { changes: [{ ...change, evidence: [2, 1] }] }, 'stop', 'failed'],
  ['evidence exceeding at', { changes: [{ ...change, evidence: [1, 2, 3] }] }, 'stop', 'failed'],
  ['out of batch', { changes: [change, { ...change, at: 4, evidence: [3, 4] }] }, 'stop', 'failed'],
  ['nonobject value', { changes: [{ ...change, value: [] }] }, 'stop', 'failed'],
  ['truncated response', { changes: [] }, 'length', 'failed'],
]) {
  test('batch response validates ' + name, async t => {
    const env = await prepare(t);
    const ticket = await env.submit();
    await tick();
    respond(env.calls[0], value, finish);
    const result = await ticket.result;
    assert.equal(result.status, status);
    if (status === 'success') assert.deepEqual(result.data.changes, value.changes ?? []);
    else {
      assert.equal(result.data, undefined);
      assert.equal(result.sources, undefined);
    }
  });
}

test('batch rejects nonprefix, forged sources and changed material before fetch', async t => {
  const env = await prepare(t);
  const [a, b, c] = env.sources;
  const [, turnB, turnC] = env.turns;
  for (const [sources, turns] of [
    [[b, c], [turnB, turnC]],
    [[a, a], [env.turns[0], env.turns[0]]],
    [[a, { ...b, replyRevision: 'forged' }], env.turns.slice(0, 2)],
    [[a, { ...b, parentCommitId: 'forged' }], env.turns.slice(0, 2)],
    [[a, { ...b, candidateId: 'discarded' }], env.turns.slice(0, 2)],
    [[a, b], [env.turns[0], { ...turnB, reply: '事后编辑' }]],
    [[a, b], [env.turns[0]]],
    [[], []],
  ]) {
    const result = await (await env.submit(2, { sources }, { turns })).result;
    assert.match(result.status, /^(invalid|stale)$/);
  }
  assert.equal(env.calls.length, 0);
});

test('batch bounds reject five turns and invalid output budgets before fetch', async t => {
  const env = await prepare(t, { count: 5 });
  for (const request of [env.submit(), env.submit(4, { expectedOutputTokens: 4097 }),
    env.submit(4, { expectedOutputTokens: 0 }), env.submit(4, {}, { instruction: '字'.repeat(4001) })]) {
    assert.equal((await (await request).result).status, 'invalid');
  }
  assert.equal(env.calls.length, 0);
});

test('batch rejects overlap while in flight and after successful completion under a new key', async t => {
  const env = await prepare(t);
  const first = await env.submit(2);
  const duplicate = await env.submit(2);
  const overlap = await env.submit(3, { idempotencyKey: 'some-other-key' });
  assert.equal((await duplicate.result).status, 'conflict');
  assert.equal((await overlap.result).status, 'conflict');
  await tick();
  assert.equal(env.calls.length, 1);
  respond(env.calls[0], {});
  assert.equal((await first.result).status, 'success');
  assert.equal((await (await env.submit(3, { idempotencyKey: 'after-success' })).result).status, 'conflict');
  assert.equal(env.calls.length, 1);
});

async function append(env, label, after = env.path.at(-1)) {
  const turn = { input: '新增输入 ' + label, reply: '新增回复 ' + label };
  const source = {
    ...env.sources.at(-1), commitId: label, parentCommitId: after, messageId: 'message-' + label,
    replyRevision: 'reply-revision-' + label, digest: await env.dispatch.api.turnDigest(turn),
  };
  return { turn, source };
}

test('batch completion in bind gap waits for verified cross-floor projection', async t => {
  const env = await prepare(t);
  const ticket = await env.submit();
  const { source: d, turn } = await append(env, 'turn-d');
  const sync = env.bind([...env.path, d.commitId], [...env.sources, d]);
  respond(env.calls[0], { changes: [change] });
  await tick();
  assert.equal(env.dispatch.api.ticketState(ticket.id).status, 'pending');
  sync();
  assert.deepEqual((await ticket.result).sources, env.sources);
  env.bind([...env.path, d.commitId], [d])();
  const next = await env.submit(1, { idempotencyKey: 'next', sources: [d] }, { turns: [turn] });
  await tick();
  assert.equal(env.calls.length, 2);
  respond(env.calls[1], {});
  assert.deepEqual((await next.result).sources, [d]);
});

test('rerolled batch is discarded and cannot resurrect after selecting the original candidate', async t => {
  const env = await prepare(t);
  const old = await env.submit();
  const tail = env.sources.at(-1);
  const replacement = await append(env, 'rerolled', tail.parentCommitId);
  const rerolled = { ...replacement.source, messageId: tail.messageId, candidateId: 'second' };
  const newSources = [...env.sources.slice(0, -1), rerolled];
  env.bind([...env.path.slice(0, -1), rerolled.commitId], newSources)();
  const rejected = await old.result;
  assert.equal(rejected.status, 'stale');
  assert.equal(rejected.data, undefined);
  assert.equal(env.dispatch.capabilities().batchGrantId, null);
  respond(env.calls[0], { changes: [change] });
  await tick();
  env.grantBatch();
  const next = await env.submit(3, { sources: newSources, idempotencyKey: 'rerolled-batch' },
    { turns: [...env.turns.slice(0, -1), replacement.turn] });
  await tick();
  assert.equal(env.calls.length, 2);
  env.bind()();
  respond(env.calls[1], { changes: [change] });
  assert.equal((await next.result).status, 'stale');
  assert.equal((await old.result).data, undefined);
  assert.equal(env.dispatch.capabilities().batchGrantId, null);
});

test('revoked batch late 429 updates cooldown without restoring its output', async t => {
  const env = await prepare(t);
  const ticket = await env.submit();
  await tick();
  env.dispatch.api.revokeBatch();
  const stale = await ticket.result;
  assert.notEqual(stale.status, 'success');
  env.calls[0].resolve(new Response('', { status: 429, headers: { 'Retry-After': '2' } }));
  await tick();
  await tick();
  const { pool, callStats } = env.dispatch.capabilities();
  assert.ok(pool.cooldown > Date.now());
  assert.equal(callStats.extract.sent, 1);
  assert.equal(callStats.extract.settled, 1);
  assert.equal((await ticket.result).data, undefined);
});

test('authorized batch enforces aggregate UTF-16 material and context limits without truncation', async t => {
  const env = await prepare(t, { includeContext: true });
  const turnsAtLimit = [
    { input: '😀'.repeat(3000), reply: '字'.repeat(24000) },
    { input: '文'.repeat(6000), reply: '回'.repeat(24000) },
  ];
  function submit(turns, sources, body = {}) {
    return env.submit(2, { sources, expectedOutputTokens: 4096 }, {
      turns, instruction: '字'.repeat(4000), context: '文'.repeat(3000), ...body,
    });
  }
  async function project(turns) {
    const sources = await Promise.all(turns.map(async (turn, i) => ({
      ...env.sources[i], digest: await env.dispatch.api.turnDigest(turn),
    })));
    return [...sources, env.sources[2]];
  }
  const sourcesAtLimit = await project(turnsAtLimit);
  env.bind(env.path, sourcesAtLimit)();
  env.grantBatch();
  for (const field of ['input', 'reply']) {
    const turnsTooLong = [turnsAtLimit[0],
      { ...turnsAtLimit[1], [field]: turnsAtLimit[1][field] + '文' }];
    const extendedSources = await project(turnsTooLong);
    env.bind(env.path, extendedSources)();
    env.grantBatch();
    assert.equal((await (await submit(turnsTooLong, extendedSources.slice(0, 2))).result).status, 'invalid');
  }
  env.bind(env.path, sourcesAtLimit)();
  env.grantBatch();
  assert.equal((await (await submit(turnsAtLimit, sourcesAtLimit.slice(0, 2), {
    context: '文'.repeat(3001),
  })).result).status, 'invalid');
  assert.equal(env.calls.length, 0);
  const ticket = await submit(turnsAtLimit, sourcesAtLimit.slice(0, 2));
  await tick();
  const material = JSON.parse(env.calls[0].body.messages[1].content);
  assert.deepEqual(material.turns, turnsAtLimit.map((turn, i) => ({ n: i + 1, ...turn })));
  assert.equal(material.context.length, 3000);
  respond(env.calls[0], {});
  assert.equal((await ticket.result).status, 'success');
});

test('batch with an ungranted extra context never discloses it', async t => {
  const env = await prepare(t);
  const ticket = await env.submit(3, {}, { context: '未授权额外前情' });
  await tick();
  assert.equal(env.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(env.calls[0].body), /未授权额外前情/);
  respond(env.calls[0], {});
  assert.equal((await ticket.result).status, 'success');
});

test('batch blocks quiet generation and global disable before network dispatch', async t => {
  const env = await prepare(t);
  assert.equal((await (await env.submit(3, { generationType: 'quiet' })).result).status, 'disabled');
  env.dispatch.setEnabled(false);
  assert.equal(env.dispatch.capabilities().batchGrantId, null);
  assert.equal((await (await env.submit()).result).status, 'disabled');
  assert.equal(env.calls.length, 0);
});

test('batch cannot settle against edited ancestors during bind gap', async t => {
  const env = await prepare(t);
  const ticket = await env.submit();
  const { source: d } = await append(env, 'turn-d');
  const editedSources = [{ ...env.sources[0], parentCommitId: 'edited-root' }, ...env.sources.slice(1), d];
  const sync = env.bind(['edited-root', ...env.path.slice(1), d.commitId], editedSources);
  respond(env.calls[0], { changes: [change] }, 'stop', 17);
  await tick();
  assert.equal(env.dispatch.api.ticketState(ticket.id).status, 'pending');
  sync();
  const result = await ticket.result;
  assert.equal(result.status, 'stale');
  assert.equal(result.data, undefined);
  assert.equal(result.sources, undefined);
  assert.equal(env.dispatch.capabilities().callStats.extract.tokenTotals.total_tokens, 17);
  assert.equal(env.dispatch.capabilities().batchGrantId, null);
});

test('queued batch becomes stale without sending when a new floor binds', async t => {
  const env = await prepare(t);
  const api = env.dispatch.api;
  const held = api.reserve(env.job({
    purpose: 'extract', kind: 'extract', followPath: true, idempotencyKey: 'held-fixture',
  }));
  assert.equal((await held.result).status, 'reserved');
  assert.equal(api.report(held.id, 'sent').status, 'sent');
  const queued = await env.submit();
  assert.equal(api.ticketState(queued.id).status, 'queued');
  const { source: d, turn } = await append(env, 'turn-d');
  const sources = [...env.sources, d];
  env.bind([...env.path, d.commitId], sources)();
  const stale = await queued.result;
  assert.equal(stale.status, 'stale');
  assert.equal(stale.sent, false);
  assert.equal(env.calls.length, 0);
  assert.equal(api.report(held.id, 'finished', { started: true }).status, 'finished');
  const replacement = await env.submit(4, { sources, idempotencyKey: 'recomputed-batch' },
    { turns: [...env.turns, turn] });
  await tick();
  assert.equal(env.calls.length, 1);
  respond(env.calls[0], {});
  assert.equal((await replacement.result).status, 'success');
});

test('continuous path with changed historical revision cannot accept old batch receipt', async t => {
  const env = await prepare(t);
  const ticket = await env.submit();
  const { source: d } = await append(env, 'turn-d');
  const edited = [{ ...env.sources[0], replyRevision: 'reply-revision-edit' }, ...env.sources.slice(1), d];
  const sync = env.bind([...env.path, d.commitId], edited);
  respond(env.calls[0], { changes: [change] }, 'stop', 23);
  await tick();
  assert.equal(env.dispatch.api.ticketState(ticket.id).status, 'pending');
  sync();
  const result = await ticket.result;
  assert.equal(result.status, 'stale');
  assert.equal(result.data, undefined);
  assert.equal(env.dispatch.capabilities().callStats.extract.tokenTotals.total_tokens, 23);
});

test('batch authorization is rechecked after asynchronous digest verification', async t => {
  const env = await prepare(t);
  const submission = env.submit();
  env.dispatch.api.revokeBatch();
  const result = await (await submission).result;
  assert.equal(result.status, 'disabled');
  assert.equal(env.calls.length, 0);
});

test('ordinary reservation ignores caller-supplied batch source metadata', async t => {
  const env = await prepare(t, { authorize: false });
  const api = env.dispatch.api;
  const ticket = api.reserve(env.job({
    purpose: 'extract', kind: 'extract', followPath: true, batchSources: env.sources,
  }));
  assert.equal((await ticket.result).status, 'reserved');
  assert.equal(api.report(ticket.id, 'sent').status, 'sent');
  assert.equal(api.report(ticket.id, 'finished', {
    started: true, total_tokens: 13, batchSources: env.sources,
  }).status, 'finished');
  const settled = await ticket.settled;
  const receipt = api.callReceipts().find(row => row.id === ticket.id);
  assert.ok(receipt);
  assert.equal(receipt.usage.total_tokens, 13);
  for (const record of [settled, receipt, api.ticketState(ticket.id)]) {
    for (const field of ['batchSize', 'batchSources', 'sources']) {
      assert.equal(Object.hasOwn(record, field), false, field);
    }
  }
  assert.equal(env.calls.length, 0);
});
