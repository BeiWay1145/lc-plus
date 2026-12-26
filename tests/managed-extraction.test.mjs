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
  const controls = {
    'remote-duration': { value: 'session' }, 'duration-help': {},
    'remote-url': { value: 'https://fixture.invalid/v1/chat/completions' },
    'remote-purpose': { value: 'guidance' }, 'remote-model': { value: 'fixture-model' },
    'remote-key': { value: 'fixture-key' }, 'remote-on': { checked: true },
    'extract-context': { checked: false }, 'remote-context': { checked: false }, 'remote-state': {},
  };
  const handlers = new Map();
  dispatch.plugin.render({
    content: { isConnected: true }, $: id => controls[id],
    click: (id, handler) => handlers.set(id, handler), feedback: () => {},
  });
  function grant(purpose, includeContext = false) {
    controls['remote-on'].checked = true;
    controls['extract-context'].checked = includeContext;
    controls['remote-purpose'].value = purpose;
    controls['remote-key'].value = 'fixture-key';
    handlers.get('remote-grant')();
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
  return { dispatch, bind, grant, handlers, submit, job };
}

function response(content = '{}', finish_reason = 'stop') {
  return Response.json({ choices: [{ message: { content }, finish_reason }], usage: { total_tokens: 9 } });
}

test('two independent permissions and individual revocation', () => {
  const { dispatch, grant, handlers } = setup();
  assert.equal(dispatch.capabilities().managedExtraction, 1);
  grant('guidance');
  const guidance = dispatch.capabilities().grantId;
  assert.ok(guidance);
  grant('extract');
  const extraction = dispatch.capabilities().extractGrantId;
  assert.ok(extraction);
  assert.equal(dispatch.capabilities().grantId, guidance);
  handlers.get('remote-revoke')();
  assert.equal(dispatch.capabilities().extractGrantId, extraction);
  grant('guidance');
  handlers.get('extract-revoke')();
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
  env.grant('extract');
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
    env.bind(branch ? ['root', 'a', 'b'] : ['root', 'other'],
      branch ? { branchId: 'fork' } : { candidateId: 'next' })();
    assert.equal(env.dispatch.capabilities().extractGrantId, null);
    assert.equal((await env.submit({ grantId }).result).status, 'disabled');
    assert.equal(network.mock.callCount(), 0);
    env.dispatch.reset();
  });
}
