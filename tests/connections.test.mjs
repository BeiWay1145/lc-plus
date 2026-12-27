import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLedger } from '../ledger.mjs';
import { createDispatch } from '../dispatch.mjs';
import { endpoint } from '../model-settings.mjs';

const quick = { url: 'https://quick.invalid', model: 'quick-model', key: 'synthetic-quick-key', remember: true };
const alpha = { id: 'alpha', name: 'Alpha', url: 'https://alpha.invalid', model: 'alpha-model', key: 'synthetic-alpha-key', remember: true };
const beta = { id: 'beta', name: 'Beta', url: 'https://beta.invalid', model: 'beta-model', key: 'synthetic-beta-key', remember: true };
const row = (id, enabled = true, retries = 0) => ({ id, enabled, retries });
const connection = ({ url, model, key }) => ({ endpoint: endpoint(url), model, key });
const payload = (content = '{}') => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
const tick = () => new Promise(resolve => setImmediate(resolve));

function localStore() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
    snapshot: () => [...values],
  };
}

function setup(t, storage = localStore(), branchId = 'main') {
  const ledger = createLedger(() => dispatch.onInvalidate());
  const context = {
    characterId: 0, characters: [{ avatar: 'fixture.png' }], chatId: 'fixture',
    chatMetadata: { integrity: 'fixture' },
  };
  const dispatch = createDispatch(ledger, () => context, { storage });
  const { api } = dispatch;
  let scope, epoch = 0;
  function bind(branch) {
    const path = ['root', 'a'];
    scope = {
      worldId: 'world', lineageId: 'line', instanceId: 'instance', branchId: branch,
      messageId: 'msg2', candidateId: 'first', commitId: 'a', parentCommitId: 'root',
      attemptId: 'attempt' + ++epoch, permissionRevision: 'p1', epoch,
    };
    assert.equal(ledger.bind(scope).status, 'bound');
    dispatch.onBind(scope);
    assert.equal(ledger.sync(scope, {
      mode: 'snapshot', path, profiles: [], entries: [], tombstones: [],
    }).status, 'applied');
    dispatch.onSync(scope);
  }
  bind(branchId);
  t.after(() => dispatch.reset());
  function configure(chains, options = {}) {
    return dispatch.configure({
      ...quick, guidance: true, extract: true, batch: true,
      library: [alpha, beta], plan: { enabled: true, chains }, consent: true, ...options,
    });
  }
  function submit(grantId = dispatch.capabilities().extractGrantId) {
    return api.submitExtraction({
      scope, poolId: 'default', grantId, task: 'turn-extract-v1', idempotencyKey: 'extract' + epoch,
      deadlineMs: Date.now() + 2000, priority: 0, estimatedInputTokens: 10, expectedOutputTokens: 50,
    }, { instruction: 'fixture instruction', input: 'fixture input', reply: 'fixture reply' });
  }
  return { api, bind, configure, dispatch, storage, submit };
}

test('route order, disabled entries, purpose overrides and quick mode', t => {
  const { configure, dispatch } = setup(t);
  const chains = { default: [row('beta', false), row('alpha', true, 2), row('quick')], growth: [row('beta')] };
  configure(chains);
  assert.deepEqual(dispatch.manualModel('polish'), connection(alpha));
  assert.deepEqual(dispatch.manualModel('growth'), connection(beta));
  configure({ ...chains, default: [row('quick'), row('alpha')] });
  assert.deepEqual(dispatch.manualModel('polish'), connection(quick));
  assert.deepEqual(dispatch.manualModel('growth'), connection(beta));
  configure(chains, { plan: { enabled: false, chains } });
  assert.deepEqual(dispatch.manualModel('growth'), connection(quick));
  dispatch.reload();
  assert.deepEqual(dispatch.manualModel('polish'), connection(quick));
  assert.deepEqual(dispatch.manualModel('growth'), connection(quick));
});

test('each manual purpose resolves its own override and can inherit the default', t => {
  const { configure, dispatch } = setup(t);
  for (const purpose of ['guidance', 'extract', 'summary', 'action', 'scene', 'polish', 'cast', 'growth']) {
    configure({ default: [row('alpha')], [purpose]: [row('beta')] });
    assert.deepEqual(dispatch.manualModel(purpose), connection(beta));
    assert.deepEqual(dispatch.manualModel(), connection(alpha));
    configure({ default: [row('alpha')] });
    assert.deepEqual(dispatch.manualModel(purpose), connection(alpha));
  }
});

test('an invalid chain leaves the last valid selection and saved configuration intact', t => {
  const { configure, dispatch, storage } = setup(t);
  configure({ default: [row('alpha', true, 3)] });
  const saved = storage.snapshot();
  for (const list of [[row('beta', false)], [row('beta'), row('beta', false)],
    [row('beta', true, -1)], [row('beta', true, 4)], [row('beta', true, 1.5)], [row('unknown')]]) {
    assert.throws(() => configure({ default: [row('quick')], polish: list }));
    assert.deepEqual(storage.snapshot(), saved);
    assert.deepEqual(dispatch.manualModel('polish'), connection(alpha));
  }
});

test('v2 single-connection preferences restore through the quick route', t => {
  const storage = localStore();
  const chat = JSON.stringify(['fixture.png', 'fixture', 'fixture']);
  const room = JSON.stringify([chat, 'world', 'line', 'instance', 'p1', 'main']);
  storage.setItem('lcplus.connection.v2', JSON.stringify({
    ...quick, needsKey: true, rooms: [{ room, guidance: true, extract: true, batch: true, purpose: 'guidance' }],
  }));
  const { dispatch } = setup(t, storage);
  assert.deepEqual(dispatch.manualModel('growth'), connection(quick));
  const capabilities = dispatch.capabilities();
  assert.ok(capabilities.grantId);
  assert.ok(capabilities.extractGrantId);
  assert.ok(capabilities.batchGrantId);
});

test('enabling, changing and exiting advanced routing requires consent', t => {
  const { configure, dispatch, storage } = setup(t);
  const initial = storage.snapshot();
  assert.throws(() => configure({ default: [row('alpha')] }, { consent: false }));
  assert.deepEqual(storage.snapshot(), initial);
  configure({ default: [row('alpha')] });
  const saved = storage.snapshot();
  const { extractGrantId } = dispatch.capabilities();
  assert.throws(() => configure({ default: [row('beta')] }, { consent: false }));
  assert.throws(() => configure({ default: [row('alpha')] }, {
    plan: { enabled: false, chains: { default: [row('alpha')] } }, consent: false,
  }));
  assert.deepEqual(storage.snapshot(), saved);
  assert.equal(dispatch.capabilities().extractGrantId, extractGrantId);
  assert.deepEqual(dispatch.manualModel('growth'), connection(alpha));
});

test('changing a library connection endpoint or model under the same ID is refused', t => {
  const { configure, dispatch, storage } = setup(t);
  const chains = { default: [row('alpha')] };
  configure(chains);
  const saved = storage.snapshot();
  for (const modified of [{ ...alpha, url: beta.url }, { ...alpha, model: beta.model }]) {
    assert.throws(() => configure(chains, { library: [modified, beta] }));
    assert.deepEqual(storage.snapshot(), saved);
    assert.deepEqual(dispatch.manualModel('growth'), connection(alpha));
  }
});

test('branch routes survive reload and protect connections referenced by other branches', t => {
  const env = setup(t);
  env.configure({ default: [row('alpha')], growth: [row('beta')] });
  const mainGrant = env.dispatch.capabilities().extractGrantId;
  assert.ok(mainGrant);
  env.bind('fork');
  assert.equal(env.dispatch.capabilities().extractGrantId, null);
  env.configure({ default: [row('quick')] });
  const saved = env.storage.snapshot();
  assert.throws(() => env.configure({ default: [row('quick')] }, { library: [beta] }));
  assert.deepEqual(env.storage.snapshot(), saved);
  const reloaded = setup(t, env.storage, 'fork');
  assert.deepEqual(reloaded.dispatch.manualModel('growth'), connection(quick));
  reloaded.bind('main');
  assert.deepEqual(reloaded.dispatch.manualModel('polish'), connection(alpha));
  assert.deepEqual(reloaded.dispatch.manualModel('growth'), connection(beta));
  const restored = reloaded.dispatch.capabilities().extractGrantId;
  assert.ok(restored);
  assert.notEqual(restored, mainGrant);
});

test('a temporary key never persists and its absence only blocks uses of that connection', async t => {
  const env = setup(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => payload());
  env.configure({ default: [row('beta')], extract: [row('alpha'), row('quick')] }, {
    library: [{ ...alpha, remember: false }, beta],
  });
  assert.deepEqual(env.dispatch.manualModel('extract'), connection(alpha));
  assert.ok(!JSON.stringify(env.storage.snapshot()).includes(alpha.key));
  env.dispatch.reload();
  assert.throws(() => env.dispatch.manualModel('extract'));
  assert.equal(env.dispatch.capabilities().extractGrantId, null);
  assert.equal(env.dispatch.capabilities().batchGrantId, null);
  assert.ok(env.dispatch.capabilities().grantId);
  assert.deepEqual(env.dispatch.manualModel('growth'), connection(beta));
  assert.notEqual((await env.submit().result).status, 'success');
  assert.equal(fetch.mock.callCount(), 0);
});

test('managed extraction sends the selected model and its own bearer token only', async t => {
  const { configure, submit, dispatch } = setup(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => payload());
  configure({ default: [row('beta')], extract: [row('alpha'), row('quick')] });
  assert.equal((await submit().result).status, 'success');
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, endpoint(alpha.url));
  assert.equal(new Headers(options.headers).get('authorization'), 'Bearer ' + alpha.key);
  assert.equal(JSON.parse(options.body).model, alpha.model);
  for (const { key } of [alpha, beta, quick]) {
    assert.ok(!options.body.includes(key));
    assert.ok(!JSON.stringify(dispatch.capabilities()).includes(key));
  }
});

for (const change of ['route change', 'purpose revocation']) {
  test(`${change} invalidates a sent ticket and discards the late response`, async t => {
    const { api, configure, dispatch, submit } = setup(t);
    const chains = { default: [row('beta')], extract: [row('alpha')] };
    configure(chains);
    let release;
    const fetch = t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { release = resolve; }));
    const { grantId: guidance, extractGrantId: extraction } = dispatch.capabilities();
    const ticket = submit(extraction);
    await tick();
    assert.equal(api.callStatus(ticket.id)?.sent, true);
    if (change === 'route change') {
      configure({ ...chains, extract: [row('quick')] });
      assert.ok(dispatch.capabilities().extractGrantId);
    } else {
      api.revokeExtraction();
      assert.equal(dispatch.capabilities().extractGrantId, null);
    }
    assert.equal(dispatch.capabilities().grantId, guidance);
    assert.notEqual(dispatch.capabilities().extractGrantId, extraction);
    const result = await ticket.result;
    assert.notEqual(result.status, 'success');
    assert.notEqual(result.status, 'timeout');
    const settled = api.callStatus(ticket.id);
    assert.equal(settled.stage, 'settled');
    release(payload('{"synthetic-late-output":true}'));
    await tick();
    assert.deepEqual(api.callStatus(ticket.id), settled);
    assert.ok(!JSON.stringify({ result, receipts: api.callReceipts() }).includes('synthetic-late-output'));
    assert.equal(fetch.mock.callCount(), 1);
  });
}
