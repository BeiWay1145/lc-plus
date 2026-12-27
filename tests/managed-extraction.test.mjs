import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLedger } from '../ledger.mjs';
import { createDispatch } from '../dispatch.mjs';

function setup(storage, chatId = 'fixture', branchId = 'main') {
  const ledger = createLedger(() => dispatch.onInvalidate());
  const context = { characterId: 0, characters: [{ avatar: 'fixture.png' }], chatId, chatMetadata: { integrity: 'fixture' } };
  const dispatch = createDispatch(ledger, () => context, { storage });
  let epoch = 0, scope;
  function bind(path, changes = {}) {
    scope = {
      worldId: 'world', lineageId: 'line', instanceId: 'instance', branchId,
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
  function grant(purpose, extractContext = false, remember = false) {
    const caps = dispatch.capabilities();
    dispatch.configure({
      url: 'https://fixture.invalid/v1/chat/completions', model: 'fixture-model', key: 'fixture-key',
      guidance: purpose === 'guidance' || Boolean(caps.grantId),
      extract: purpose !== 'guidance' || Boolean(caps.extractGrantId),
      batch: purpose === 'batch' || Boolean(caps.batchGrantId),
      context: false, extractContext, remember,
    });
  }
  function job() {
    return {
      scope, poolId: 'default', grantId: dispatch.capabilities().extractGrantId,
      task: 'turn-extract-v1', idempotencyKey: 'fixture' + epoch, deadlineMs: Date.now() + 2000,
      priority: 0, estimatedInputTokens: 10, expectedOutputTokens: 50,
    };
  }
  const submit = (options = {}) => dispatch.api.submitExtraction({ ...job(), ...options }, {
    secret: '禁止传送', instruction: '提炼', input: '私有输入', reply: '私有回复', context: '私有背景',
  });
  return { dispatch, bind, grant, submit, job };
}

function response(content = '{}', finish_reason = 'stop') {
  return Response.json({ choices: [{ message: { content }, finish_reason }], usage: { total_tokens: 9 } });
}

test('two independent permissions and individual revocation', () => {
  const { dispatch, grant } = setup();
  assert.equal(dispatch.capabilities().managedExtraction, 1);
  grant('guidance');
  const guidance = dispatch.capabilities().grantId;
  assert.ok(guidance);
  grant('extract');
  const extraction = dispatch.capabilities().extractGrantId;
  assert.ok(extraction);
  assert.equal(dispatch.capabilities().grantId, guidance);
  dispatch.api.revokeGrant();
  assert.equal(dispatch.capabilities().extractGrantId, extraction);
  grant('guidance');
  dispatch.api.revokeExtraction();
  assert.ok(dispatch.capabilities().grantId);
  assert.equal(dispatch.capabilities().extractGrantId, null);
  dispatch.reset();
});

for (const [name, reply, status] of [
  ['empty', () => response(), 'success'],
  ['array', () => response('[]'), 'failed'],
  ['missing stop', () => response('{}', null), 'failed'],
  ['malformed', () => response('private diagnostic'), 'failed'],
  ['truncated', () => response('{}', 'length'), 'failed'],
  ['limited', () => new Response('', { status: 429, headers: { 'Retry-After': '1' } }), 'rate_limited'],
]) {
  test(name + ' managed extraction', async t => {
    const env = setup();
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      calls++;
      assert.match(options.body, /私有回复/);
      assert.doesNotMatch(options.body, /私有背景|禁止传送/);
      return reply();
    });
    assert.equal((await env.submit().result).status, 'disabled');
    env.grant('extract');
    const result = await env.submit().result;
    assert.equal(result.status, status);
    if (status === 'success') assert.deepEqual(result.data, {});
    if (status === 'rate_limited') assert.ok(env.dispatch.capabilities().pool.cooldown > Date.now());
    assert.equal(calls, 1);
    assert.doesNotMatch(JSON.stringify(result), /私有|private diagnostic|fixture-key/);
    env.dispatch.reset();
  });
}

for (const valid of [true, false]) {
  test('managed completion during sync gap with valid path ' + valid, async t => {
    const env = setup();
    let release;
    t.mock.method(globalThis, 'fetch', () => new Promise(resolve => {
      release = () => resolve(response('{"count":1}'));
    }));
    env.grant('extract');
    const ticket = env.submit();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(env.dispatch.api.reserve({ ...env.job(), purpose: 'extract', kind: 'extract', followPath: true }).status, 'conflict');
    const sync = env.bind([valid ? 'root' : 'edited', 'a', 'b']);
    release();
    await new Promise(resolve => setImmediate(resolve));
    sync();
    const result = await ticket.result;
    assert.equal(result.status, valid ? 'success' : 'stale');
    if (valid) assert.deepEqual(result.data, { count: 1 });
    else assert.equal(result.data, undefined);
    env.dispatch.reset();
  });
}

for (const pending of [true, false]) {
  test('revocation discards output with pending receipt ' + pending, async t => {
    const env = setup();
    let release;
    t.mock.method(globalThis, 'fetch', (url, options) => new Promise(resolve => {
      assert.match(options.body, /私有背景/);
      release = () => resolve(pending ? response('{"secret":1}') :
        new Response('', { status: 429, headers: { 'Retry-After': '1' } }));
    }));
    env.grant('extract', true);
    const ticket = env.submit();
    await new Promise(resolve => setImmediate(resolve));
    if (pending) {
      env.bind(['root', 'a', 'b']);
      release();
      await new Promise(resolve => setImmediate(resolve));
    }
    env.dispatch.api.revokeExtraction();
    if (!pending) release();
    const result = await ticket.result;
    assert.notEqual(result.status, 'success');
    assert.equal(result.data, undefined);
    await new Promise(resolve => setImmediate(resolve));
    if (!pending) assert.ok(env.dispatch.capabilities().pool.cooldown > Date.now());
    env.dispatch.reset();
  });
}
for (const purpose of ['guidance', 'extract']) {
  test(purpose + ' survives independent revocation in flight', async t => {
    const env = setup();
    let release;
    t.mock.method(globalThis, 'fetch', () => new Promise(resolve => {
      release = () => resolve(response('{"count":1}'));
    }));
    env.grant('guidance');
    env.grant('extract');
    const ticket = purpose === 'extract' ? env.submit() : env.dispatch.api.submit({
      ...env.job(), purpose, kind: 'guidance', task: 'guidance', grantId: env.dispatch.capabilities().grantId,
    }, '现场指导');
    await new Promise(resolve => setImmediate(resolve));
    if (purpose === 'extract') env.dispatch.api.revokeGrant();
    else env.dispatch.api.revokeExtraction();
    assert.equal(typeof release, 'function', ticket.status);
    release();
    assert.equal((await ticket.result).status, 'success');
    env.dispatch.reset();
  });
}

test('cross-purpose grants, rotated permission, quiet and global disable block transport', async t => {
  const env = setup();
  const network = t.mock.method(globalThis, 'fetch', async () => response());
  env.grant('guidance');
  env.grant('extract');
  const { grantId, extractGrantId } = env.dispatch.capabilities();
  assert.equal((await env.submit({ grantId }).result).status, 'disabled');
  const guidance = env.dispatch.api.submit({
    ...env.job(), purpose: 'guidance', kind: 'guidance', task: 'guidance', grantId: extractGrantId,
  }, '指导');
  assert.equal((await guidance.result).status, 'disabled');
  env.grant('extract', true);
  assert.notEqual(env.dispatch.capabilities().extractGrantId, extractGrantId);
  assert.equal((await env.submit({ grantId: extractGrantId }).result).status, 'disabled');
  assert.equal((await env.submit({ generationType: 'quiet' }).result).status, 'disabled');
  env.dispatch.setEnabled(false);
  assert.equal((await env.submit().result).status, 'disabled');
  assert.equal(network.mock.callCount(), 0);
  env.dispatch.reset();
});

test('external reservation blocks duplicate managed transport', async t => {
  const env = setup();
  const network = t.mock.method(globalThis, 'fetch', async () => response());
  env.grant('extract');
  const ticket = env.dispatch.api.reserve({ ...env.job(), purpose: 'extract', kind: 'extract', followPath: true });
  assert.equal((await ticket.result).status, 'reserved');
  assert.equal((await env.submit().result).status, 'conflict');
  assert.equal(network.mock.callCount(), 0);
  ticket.cancel();
  env.dispatch.reset();
});

for (const branch of [true, false]) {
  test('old permission rejected after ' + (branch ? 'branch switch' : 'reroll'), async t => {
    const env = setup();
    const network = t.mock.method(globalThis, 'fetch', async () => response());
    env.grant('extract');
    const grantId = env.dispatch.capabilities().extractGrantId;
    env.bind(branch ? ['root', 'a'] : ['root', 'other'],
      branch ? { branchId: 'fork' } : { candidateId: 'next' })();
    assert.equal(Boolean(env.dispatch.capabilities().extractGrantId), !branch);
    assert.notEqual(env.dispatch.capabilities().extractGrantId, grantId);
    assert.equal((await env.submit({ grantId }).result).status, 'disabled');
    assert.equal(network.mock.callCount(), 0);
    env.dispatch.reset();
  });
}

function localStore() {
  const data = new Map();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
    values: () => [...data.values()],
  };
}

test('remembered extraction survives refresh with a fresh ticket only in its chat', async t => {
  const storage = localStore();
  const network = t.mock.method(globalThis, 'fetch', async () => response());
  const first = setup(storage);
  first.grant('extract', false, true);
  const grantId = first.dispatch.capabilities().extractGrantId;
  assert.ok(grantId);
  const other = setup(storage, 'other');
  assert.equal(other.dispatch.capabilities().extractGrantId, null);
  const refreshed = setup(storage);
  assert.ok(refreshed.dispatch.capabilities().extractGrantId);
  assert.notEqual(refreshed.dispatch.capabilities().extractGrantId, grantId);
  assert.equal((await refreshed.submit({ grantId }).result).status, 'disabled');
  assert.equal((await refreshed.submit().result).status, 'success');
  assert.equal(network.mock.callCount(), 1);
  refreshed.dispatch.api.revokeExtraction();
  const reopened = setup(storage);
  assert.equal(reopened.dispatch.capabilities().extractGrantId, null);
  assert.equal((await reopened.submit({ grantId }).result).status, 'disabled');
  assert.equal(network.mock.callCount(), 1);
});

test('session-only key cannot authorize transport after reload', async t => {
  const storage = localStore();
  const network = t.mock.method(globalThis, 'fetch', async () => response());
  const first = setup(storage);
  first.grant('extract', false, true);
  first.grant('extract', false, false);
  const grantId = first.dispatch.capabilities().extractGrantId;
  assert.ok(grantId);
  assert.ok(!storage.values().join('').includes('fixture-key'));
  const refreshed = setup(storage);
  assert.equal(refreshed.dispatch.capabilities().modelStatus.state, 'missing_key');
  assert.equal(refreshed.dispatch.capabilities().extractGrantId, null);
  assert.equal((await refreshed.submit({ grantId }).result).status, 'disabled');
  assert.equal(network.mock.callCount(), 0);
});

const allOn = { guidance: true, extract: true, batch: true, context: true, extractContext: true };
const allOff = { guidance: false, extract: false, batch: false, context: false, extractContext: false };
const savedModel = { url: 'https://fixture.invalid', model: 'fixture-model', key: 'fixture-key', remember: true };
function tickets(dispatch) {
  const { grantId, extractGrantId, batchGrantId } = dispatch.capabilities();
  return [grantId, extractGrantId, batchGrantId];
}

test('only branchId changes, returning restores independent permissions with fresh IDs', async t => {
  const storage = localStore();
  const network = t.mock.method(globalThis, 'fetch', async () => response());
  const env = setup(storage);
  env.dispatch.configure({ ...savedModel, ...allOn });
  const original = tickets(env.dispatch);
  assert.ok(original.every(Boolean));
  env.bind(['root', 'a'], { branchId: 'fork' })();
  assert.deepEqual(tickets(env.dispatch), [null, null, null]);
  assert.deepEqual(env.dispatch.capabilities().modelStatus.preferences, allOff);
  assert.equal((await env.submit({ grantId: original[1] }).result).status, 'disabled');
  const fork = setup(storage, 'fixture', 'fork');
  assert.deepEqual(tickets(fork.dispatch), [null, null, null]);
  env.grant('extract', false, true);
  const forkId = env.dispatch.capabilities().extractGrantId;
  assert.ok(forkId);
  env.bind(['root', 'a'])();
  const restored = tickets(env.dispatch);
  assert.ok(restored.every(id => id && !original.includes(id) && id !== forkId));
  assert.deepEqual(env.dispatch.capabilities().modelStatus.preferences, allOn);
  assert.equal((await env.submit({ grantId: forkId }).result).status, 'disabled');
  env.dispatch.api.revokeExtraction();
  assert.deepEqual(tickets(setup(storage).dispatch).slice(1), [null, null]);
  assert.ok(setup(storage, 'fixture', 'fork').dispatch.capabilities().extractGrantId);
  assert.equal(network.mock.callCount(), 0);
});

test('normal advance keeps extraction ticket and pending sync preserves settings read-only', () => {
  const env = setup(localStore());
  env.dispatch.configure({ ...savedModel, ...allOn });
  const before = env.dispatch.capabilities();
  assert.deepEqual(before.modelStatus, { state: 'ready', preferences: allOn, editable: true, label: '已启用' });
  const sync = env.bind(['root', 'a', 'b']);
  assert.deepEqual(env.dispatch.capabilities().modelStatus, { state: 'waiting', preferences: allOn, editable: false, label: '等待同步' });
  sync();
  assert.equal(env.dispatch.capabilities().extractGrantId, before.extractGrantId);
  assert.deepEqual(env.dispatch.capabilities().modelStatus, before.modelStatus);
  env.dispatch.setEnabled(false);
  assert.equal(env.dispatch.capabilities().modelStatus.state, 'disabled');
});

test('reload leaves outstanding ticket unknown and does not replay its payload', async t => {
  const storage = localStore();
  let finish;
  const network = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => {
    finish = () => resolve(response());
  }));
  const env = setup(storage);
  env.grant('extract', false, true);
  const ticket = env.submit();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(ticket.id);
  const fresh = setup(storage);
  assert.deepEqual(fresh.dispatch.api.ticketState(ticket.id), { status: 'unknown' });
  fresh.dispatch.reload();
  fresh.bind(['root', 'a', 'b'])();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(network.mock.callCount(), 1);
  env.dispatch.reset();
  finish();
  await ticket.result;
});

test('changing endpoint on fork invalidates original branch even after switching back', () => {
  const storage = localStore();
  const env = setup(storage);
  env.dispatch.configure({ ...savedModel, ...allOn });
  env.bind(['root', 'a'], { branchId: 'fork' })();
  env.dispatch.configure({ ...savedModel, url: 'https://other.invalid', extract: true });
  env.dispatch.configure({ ...savedModel, extract: true });
  assert.deepEqual(tickets(setup(storage).dispatch), [null, null, null]);
});

test('v0.25.0 branchless preferences never silently authorize a branch', async t => {
  const storage = localStore();
  const network = t.mock.method(globalThis, 'fetch', async () => response());
  const target = JSON.stringify(['fixture.png', 'fixture', 'fixture']);
  const room = JSON.stringify([target, 'world', 'line', 'instance', 'p1']);
  storage.setItem('lcplus.connection.v2', JSON.stringify({
    ...savedModel, url: savedModel.url + '/v1/chat/completions', needsKey: true,
    rooms: [{ room, ...allOn, purpose: 'guidance' }],
  }));
  const env = setup(storage);
  assert.equal(env.dispatch.capabilities().modelStatus.state, 'legacy');
  assert.deepEqual(tickets(env.dispatch), [null, null, null]);
  assert.equal((await env.submit().result).status, 'disabled');
  env.dispatch.configure({ ...savedModel, extract: true });
  assert.ok(setup(storage).dispatch.capabilities().extractGrantId);
  assert.deepEqual(tickets(setup(storage, 'fixture', 'fork').dispatch), [null, null, null]);
  assert.equal(network.mock.callCount(), 0);
});

test('interrupt immediately invalidates guidance and next same-branch sync renews every ticket', () => {
  const env = setup(localStore());
  env.dispatch.configure({ ...savedModel, ...allOn });
  const original = tickets(env.dispatch);
  assert.ok(original.every(Boolean));
  env.dispatch.interrupt();
  assert.deepEqual(tickets(env.dispatch), [null, null, null]);
  env.bind(['root', 'a'])();
  const restored = tickets(env.dispatch);
  assert.ok(restored.every(id => id && !original.includes(id)));
  assert.deepEqual(env.dispatch.capabilities().modelStatus.preferences, allOn);
});
