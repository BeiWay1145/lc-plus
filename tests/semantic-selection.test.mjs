import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDispatch } from '../dispatch.mjs';
import { createLedger } from '../ledger.mjs';
import { endpoint } from '../model-settings.mjs';

const quick = { url: 'https://quick.invalid', model: 'quick', key: 'fixture-quick', remember: true };
const primary = { id: 'primary', name: 'Primary', url: 'https://primary.invalid', model: 'primary', key: 'fixture-primary', remember: true };
const backup = { id: 'backup', name: 'Backup', url: 'https://backup.invalid', model: 'backup', key: 'fixture-backup', remember: true };
const selected = '{"keys":["s2","s1"]}';
const response = (content, usage) => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }], usage });
const http = status => new Response(null, { status });
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(t, reply, { quiet = () => false, prompt, config } = {}) {
  const data = new Map();
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
  const scope = {
    worldId: 'world', lineageId: 'line', instanceId: 'instance', branchId: 'main',
    messageId: 'msg2', candidateId: 'first', commitId: 'a', parentCommitId: 'root',
    attemptId: 'attempt1', permissionRevision: 'p1', epoch: 1,
  };
  const ledger = createLedger(() => dispatch.onInvalidate());
  const context = { characterId: 0, characters: [{ avatar: 'fixture.png' }], chatId: 'fixture', chatMetadata: { integrity: 'fixture' } };
  const claimed = new Map([['guard', 'gen'], ['guard2', 'gen2']]);
  const checkPrompt = prompt ?? (id => claimed.has(id) ? { status: 'claimed', generationId: claimed.get(id) } : null);
  const dispatch = createDispatch(ledger, () => context, { storage, quiet, checkPrompt });
  assert.equal(ledger.bind(scope).status, 'bound');
  dispatch.onBind(scope);
  assert.equal(ledger.sync(scope, { mode: 'snapshot', path: ['root', 'a'], profiles: [], entries: [], tombstones: [] }).status, 'applied');
  dispatch.onSync(scope);
  t.after(() => dispatch.reset());

  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({
      url, signal: options.signal, authorization: new Headers(options.headers).get('authorization'),
      body: JSON.parse(options.body),
    });
    return reply(requests.length, options.signal);
  });
  dispatch.configure({ ...quick, selection: true, selectionRetries: 2, ...config });
  const { api } = dispatch;
  function submit(overrides) {
    return api.submitSelection(scope, {
      generationId: 'gen', generationType: 'normal', guardId: 'guard',
      grantId: dispatch.capabilities().selectionGrantId, idempotencyKey: 'key',
      catalogRevision: 'r1', query: 'fixture query', context: 'fixture context',
      candidates: [{ key: 's1', text: 'first fixture' }, { key: 's2', text: 'second fixture' }],
      deadlineMs: Date.now() + 8000, ...overrides,
    });
  }
  return { api, dispatch, requests, submit };
}

function assertRoutes(requests, expected) {
  assert.deepEqual(requests.map(({ url, authorization, body }) => [url, authorization, body.model]),
    expected.map(({ url, key, model }) => [endpoint(url), 'Bearer ' + key, model]));
  for (const { body } of requests) assert.doesNotMatch(JSON.stringify(body), /fixture-(?:quick|primary|backup)/);
}

function assertFallback(result) {
  assert.notEqual(result.status, 'success');
  assert.equal(result.fallbackUsed, true);
  assert.equal(Object.hasOwn(result, 'keys'), false);
}

function namedChain(automatic, firstRetries = 0) {
  return {
    library: [primary, backup], consent: true,
    plan: {
      enabled: true, automatic,
      chains: {
        default: [{ id: 'backup', enabled: true, retries: 0 }],
        selection: [
          { id: 'primary', enabled: true, retries: firstRetries },
          { id: 'backup', enabled: true, retries: 0 },
        ],
      },
    },
  };
}

test('selection advertises support and returns ordered allowlisted keys on a synchronous ticket', async t => {
  const { dispatch, requests, submit } = setup(t, () => response(selected));
  const caps = dispatch.capabilities();
  assert.equal(caps.semanticSelection, 1);
  assert.ok(caps.selectionGrantId);
  const ticket = submit();
  assert.equal(typeof ticket.cancel, 'function');
  assert.equal(typeof ticket.result.then, 'function');
  const result = await ticket.result;
  assert.equal(result.status, 'success');
  assert.deepEqual(result.keys, ['s2', 's1']);
  assert.doesNotMatch(JSON.stringify({ caps, result }), /fixture-(?:quick|primary|backup)/);
  assertRoutes(requests, [quick]);
});

test('a valid empty decision is success with no retry', async t => {
  const { requests, submit } = setup(t, () => response('{"keys":[]}'));
  const result = await submit().result;
  assert.equal(result.status, 'success');
  assert.deepEqual(result.keys, []);
  assertRoutes(requests, [quick]);
});

test('selection sends only the public directory projection and drops blocked rows', async t => {
  const { api, requests, submit } = setup(t, () => response('{"keys":["s1"]}'));
  const result = await submit({
    privateNotes: 'fixture private notes',
    candidates: [
      { key: 's1', text: 'first fixture', secret: 'fixture secret column' },
      { key: 's2', text: 'fixture blocked text', blocked: true },
    ],
  }).result;
  assert.equal(result.status, 'success');
  assert.deepEqual(result.keys, ['s1']);
  assertRoutes(requests, [quick]);
  const user = requests[0].body.messages.find(message => message.role === 'user');
  assert.deepEqual(JSON.parse(user.content), {
    query: 'fixture query', context: 'fixture context', candidates: [{ key: 's1', text: 'first fixture' }],
  });
  assert.doesNotMatch(JSON.stringify(api.callReceipts()), /fixture (?:query|context|private notes)|first fixture|fixture-quick/);
});

for (const [label, options, input, status] of [
  ['disabled selection', { config: { selection: false } }, {}, 'disabled'],
  ['wrong grant', {}, { grantId: 'wrong' }, 'disabled'],
  ['preview', {}, { generationType: 'preview' }, 'skipped'],
  ['empty directory', {}, { candidates: [] }, 'skipped'],
]) {
  test(label + ' never sends a request', async t => {
    const { requests, submit } = setup(t, () => response(selected), options);
    assert.equal((await submit(input).result).status, status);
    assert.equal(requests.length, 0);
  });
}

for (const [label, options] of [
  ['Quiet', { quiet: () => true }],
  ['unknown guard', { prompt: () => null }],
  ['unclaimed guard', { prompt: () => ({ status: 'active', generationId: 'gen' }) }],
  ['another generation’s guard', { prompt: () => ({ status: 'claimed', generationId: 'older' }) }],
]) {
  test(label + ' never sends a request', async t => {
    const { requests, submit } = setup(t, () => response(selected), options);
    const result = await submit().result;
    assert.notEqual(result.status, 'success');
    assert.equal(Object.hasOwn(result, 'keys'), false);
    assert.equal(requests.length, 0);
  });
}

for (const invalid of [
  '{"keys":["unknown"]}', '{"keys":["s1","s1"]}', '{"keys":[1]}',
  '{"keys":[],"keys":["s1"]}',
  '{"keys":["s1"],"notes":"extra"}', 'before {"keys":["s1"]}', '```json\n{"keys":["s1"]}\n```',
]) {
  test('selection retries rejected model output ' + JSON.stringify(invalid), async t => {
    const { requests, submit } = setup(t, count => response(count === 1 ? invalid : selected));
    const result = await submit().result;
    assert.equal(result.status, 'success');
    assert.deepEqual(result.keys, ['s2', 's1']);
    assertRoutes(requests, [quick, quick]);
  });
}

for (const [retries, attempts] of [[0, 1], [2, 3]]) {
  test('quick connection respects selectionRetries=' + retries, async t => {
    const { requests, submit } = setup(t, count => http(count === 1 ? 502 : 503), {
      config: { selectionRetries: retries },
    });
    const result = await submit().result;
    assertFallback(result);
    assert.equal(result.attempt, attempts);
    assert.equal(result.maxAttempts, attempts);
    assert.equal(result.requestsSent, attempts);
    assertRoutes(requests, Array(attempts).fill(quick));
  });
}

test('a retried selection aggregates reported usage and records missing usage', async t => {
  const { dispatch, requests, submit } = setup(t, count => [
    response('{"keys":["unknown"]}', { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }),
    response('{"keys":["s1","s1"]}', { prompt_tokens: 20 }),
    response(selected, { prompt_tokens: 30, completion_tokens: 8, total_tokens: 38 }),
  ][count - 1]);
  const result = await submit().result;
  assert.equal(result.status, 'success');
  assert.equal(result.requestsSent, 3);
  assert.equal(result.attempt, 3);
  assert.equal(result.maxAttempts, 3);
  assert.equal(result.partialUsage, true);
  assert.deepEqual(result.reportedUsage, { prompt_tokens: 60, completion_tokens: 13, total_tokens: 53 });
  assert.ok(Number.isFinite(result.waitMs) && result.waitMs >= 0 && result.waitMs <= result.elapsedMs);
  const counts = dispatch.capabilities().callStats.selection;
  assert.deepEqual([counts.requested, counts.reserved, counts.sent, counts.started, counts.settled], [1, 3, 3, 3, 1]);
  assertRoutes(requests, [quick, quick, quick]);
});

for (const automatic of [false, true]) {
  test('named model switching uses automatic=' + automatic, async t => {
    const { requests, submit } = setup(t, count => count === 1 ? http(503) : response(selected), {
      config: namedChain(automatic),
    });
    const result = await submit().result;
    if (automatic) {
      assert.equal(result.status, 'success');
      assert.deepEqual(result.keys, ['s2', 's1']);
    } else {
      assertFallback(result);
    }
    assertRoutes(requests, automatic ? [primary, backup] : [primary]);
  });
}

test('named model retries share the global selection attempt budget', async t => {
  const { requests, submit } = setup(t, () => http(503), { config: namedChain(true, 3) });
  assertFallback(await submit().result);
  assertRoutes(requests, [primary, primary, primary]);
});

test('an already-expired selection never leaves the browser', async t => {
  const { requests, submit } = setup(t, () => response(selected));
  const result = await submit({ deadlineMs: Date.now() - 1 }).result;
  assert.notEqual(result.status, 'success');
  assert.equal(Object.hasOwn(result, 'keys'), false);
  assert.equal(requests.length, 0);
});

const limited = () => new Response(null, { status: 429, headers: { 'Retry-After': '60' } });

for (const [label, config, expected] of [
  ['a single route', {}, [quick]],
  ['an alternate path on the same origin', {
    ...namedChain(true, 2), library: [primary, { ...backup, url: 'https://primary.invalid/alternate/v1' }],
  }, [primary]],
  ['an authorized independent origin', namedChain(true, 2), [primary, backup]],
  ['an independent origin with N=0', { ...namedChain(true, 2), selectionRetries: 0 }, [primary]],
]) {
  test('429 respects route scope and the global budget with ' + label, async t => {
    const { requests, submit } = setup(t, count => count === 1 ? limited() : response(selected), { config });
    const result = await submit().result;
    if (expected.length === 2) {
      assert.equal(result.status, 'success');
      assert.deepEqual(result.keys, ['s2', 's1']);
    } else {
      assertFallback(result);
    }
    assertRoutes(requests, expected);
  });
}

test('uncertain delivery stops instead of resending', async t => {
  const { requests, submit } = setup(t, () => { throw new TypeError('fixture transport failure'); }, { config: namedChain(true, 2) });
  assertFallback(await submit().result);
  assertRoutes(requests, [primary]);
});

test('an identical selection reuses the existing logical ticket', async t => {
  const { requests, submit } = setup(t, () => response(selected));
  const deadlineMs = Date.now() + 8000;
  const original = submit({ deadlineMs });
  const duplicate = submit({ deadlineMs });
  assert.ok(original.id);
  assert.equal(duplicate.id, original.id);
  assert.deepEqual(await duplicate.result, await original.result);
  assertRoutes(requests, [quick]);
});

test('a changed catalog revision invalidates an in-flight selection', { timeout: 2500 }, async t => {
  let complete;
  const { requests, submit } = setup(t, () => new Promise(resolve => { complete = resolve; }));
  const original = submit();
  await tick();
  assert.equal(requests.length, 1);
  const changed = submit({ catalogRevision: 'r2' });
  assert.equal((await changed.result).status, 'stale');
  complete(response(selected));
  const oldResult = await original.result;
  assert.ok(['cancelled', 'stale'].includes(oldResult.status));
  assert.equal(Object.hasOwn(oldResult, 'keys'), false);
  assertRoutes(requests, [quick]);
});

test('a second idempotency key cannot open another ticket for the same guard', async t => {
  const { requests, submit } = setup(t, () => response(selected));
  assert.equal((await submit().result).status, 'success');
  const duplicate = await submit({ idempotencyKey: 'another-key' }).result;
  assert.notEqual(duplicate.status, 'success');
  assert.equal(Object.hasOwn(duplicate, 'keys'), false);
  assert.equal((await submit({ generationId: 'gen2', guardId: 'guard2', idempotencyKey: 'another-generation' }).result).status, 'success');
  assertRoutes(requests, [quick, quick]);
});

test('caller abort cancels a started request and prevents delivery', { timeout: 2500 }, async t => {
  const controller = new AbortController();
  const { requests, submit } = setup(t, (_, signal) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const ticket = submit({ signal: controller.signal });
  await tick();
  assert.equal(requests.length, 1);
  controller.abort();
  const result = await ticket.result;
  assert.equal(result.status, 'cancelled');
  assert.equal(Object.hasOwn(result, 'keys'), false);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests.length, 1);
});

test('revocation invalidates the grant, including otherwise valid new generations', async t => {
  const { api, dispatch, requests, submit } = setup(t, () => response(selected));
  const grantId = dispatch.capabilities().selectionGrantId;
  assert.ok(grantId);
  api.revokeSelection();
  assert.equal((await submit({ grantId }).result).status, 'disabled');
  assert.equal(requests.length, 0);
});

for (const [label, candidates] of [
  ['invalid directory key', [{ key: 'a b', text: 'fixture' }]],
  ['duplicate directory key', [{ key: 'same', text: 'first' }, { key: 'same', text: 'second' }]],
  ['directory over 96 entries', Array.from({ length: 97 }, (_, i) => ({ key: 'item-' + i, text: 'fixture ' + i }))],
]) {
  test(label + ' prevents sending', async t => {
    const { requests, submit } = setup(t, () => response(selected));
    const result = await submit({ candidates }).result;
    assert.notEqual(result.status, 'success');
    assert.equal(requests.length, 0);
  });
}

test('selection permits ASCII punctuation in directory keys and rejects more than 16 returned keys', async t => {
  const candidates = Array.from({ length: 17 }, (_, i) => ({ key: 'Item_' + i + '.v1:part-a', text: 'fixture ' + i }));
  const allowed = candidates.slice(0, 16).map(({ key }) => key);
  const tooMany = candidates.map(({ key }) => key);
  const { requests, submit } = setup(t, count => response(JSON.stringify({ keys: count === 1 ? tooMany : allowed })));
  const result = await submit({ candidates }).result;
  assert.equal(result.status, 'success');
  assert.deepEqual(result.keys, allowed);
  assertRoutes(requests, [quick, quick]);
});
