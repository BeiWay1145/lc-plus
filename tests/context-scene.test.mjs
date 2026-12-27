import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRuntime } from '../runtime.mjs';
import { createSceneActing } from '../scene-acting.mjs';

const scope = {
  worldId: 'world', lineageId: 'lineage', instanceId: 'instance', branchId: 'main',
  messageId: 'message', candidateId: 'candidate', commitId: 'head', parentCommitId: null,
  attemptId: 'attempt', permissionRevision: 'permission', epoch: 1,
};
const material = '接班人在站里登记。';
const summary = '会面前灯已亮。';
const advice = { status: 'success', text: '请先问值守员是否需要协助。' };
const query = {
  generationId: 'generation', focus: ['player'], owner: 'card', asOf: 10,
  guardId: 'guard', grantId: 'guidance-grant', publicContext: summary, contextPolicy: 'optional',
};

function setupRuntime({ contextGranted = true, materialAvailable = true, started = true,
  result = Promise.resolve(advice), callStatus = true } = {}) {
  globalThis.localStorage = { getItem: () => null };
  const calls = [];
  let current = scope;
  const ledger = {
    matches: binding => binding === current,
    recall: () => ({
      status: 'ok', items: materialAvailable ? [{ eventId: 'shift', text: material }] : [],
      refs: materialAvailable ? [{ eventId: 'shift', factIds: [] }] : [],
    }),
  };
  const dispatch = {
    capabilities: () => ({ contextGranted, grantId: 'guidance-grant' }),
    api: {
      submit(job, input) {
        calls.push({ job, input });
        return { id: 'ticket', result };
      },
      ...(callStatus && { callStatus: id => id === 'ticket' ? { started } : null }),
    },
  };
  const runtime = createRuntime({
    ledger, dispatch, guidance: { clear() {} },
    checkPrompt: id => id === 'guard' ? { status: 'claimed', generationId: 'generation' } : null,
    get: () => ({ chatId: 'chat', characters: [{ avatar: 'test.png' }], characterId: 0, chatMetadata: {} }),
  });
  return {
    calls,
    run: request => runtime.api.prepare(scope, request),
    prepare: (overrides = {}) => runtime.api.prepare(scope, { ...query, ...overrides }),
    changeScope: () => { current = { ...scope, epoch: 2 }; },
  };
}

function assertContext(result, reason, included = false, sent = false, chars = Array.from(summary).length) {
  const receipt = result.contextReceipt;
  assert.equal(receipt.provided, true);
  assert.equal(receipt.included, included);
  assert.equal(receipt.sent, sent);
  assert.equal(receipt.reason, reason);
  assert.equal(receipt.chars, chars);
}

test('optional context exports an authorized summary at the 300-code-point boundary', async () => {
  const { calls, prepare } = setupRuntime();
  const publicContext = '𠮷'.repeat(300);
  const result = await prepare({ publicContext, contextBudget: 300 });
  assert.equal(result.status, 'success');
  assert.equal(result.mode, 'remote');
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].input), { publicContext, material });
  assertContext(result, 'included', true, true, 300);
});

test('optional context drops ungranted or over-budget summaries while sending guidance material', async t => {
  for (const [reason, fixture, overrides] of [
    ['not_authorized', { contextGranted: false }, {}],
    ['budget', {}, { contextBudget: 0 }],
    ['budget', {}, { contextBudget: Array.from(summary).length - 1 }],
  ]) await t.test(`${reason} with budget ${overrides.contextBudget ?? 'default'}`, async () => {
    const { calls, prepare } = setupRuntime(fixture);
    const result = await prepare(overrides);
    assert.equal(result.status, 'success');
    assert.equal(result.mode, 'remote');
    assert.equal(result.text, advice.text);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].input.includes(material));
    assert.ok(!calls[0].input.includes(summary));
    assertContext(result, reason);
  });
});

test('strict context keeps the legacy refusal of missing permission, stale guard and oversized input', async () => {
  const { calls, prepare } = setupRuntime({ contextGranted: false });
  const strict = { contextPolicy: undefined };
  assert.equal((await prepare(strict)).reason, 'context_permit_required');
  assert.equal((await prepare({ contextPolicy: 'strict' })).reason, 'context_permit_required');
  assert.equal((await prepare({ ...strict, guardId: 'different-guard' })).reason, 'prompt_stale');
  assert.equal((await prepare({ ...strict, publicContext: '界'.repeat(301) })).reason, 'invalid_context');
  assert.equal(calls.length, 0);
});

test('optional context validates its limits and never dispatches by itself', async () => {
  const { calls, prepare } = setupRuntime({ materialAvailable: false });
  assert.equal((await prepare({ publicContext: '𠮷'.repeat(301) })).status, 'invalid');
  for (const contextBudget of [-1, 301, 1.5, '300']) {
    assert.equal((await prepare({ contextBudget })).status, 'invalid');
  }
  const result = await prepare();
  assert.equal(result.status, 'empty');
  assertContext(result, 'no_material');
  assert.equal(calls.length, 0);
});

test('context transmission uses actual dispatch start evidence', async t => {
  await t.test('accepted ticket never starts', async () => {
    const { calls, prepare } = setupRuntime({ started: false, result: Promise.resolve({ status: 'disabled' }) });
    const result = await prepare();
    assert.equal(calls.length, 1);
    assertContext(result, 'included', true, false);
  });
  await t.test('terminal result supplies start evidence', async () => {
    const { prepare } = setupRuntime({ callStatus: false, result: Promise.resolve({ ...advice, started: true }) });
    assertContext(await prepare(), 'included', true, true);
  });
});

test('quiet, stale and cancelled guidance cannot return late advice', async t => {
  await t.test('quiet and already stale binding', async () => {
    const { calls, prepare, changeScope } = setupRuntime();
    const quiet = await prepare({ generationType: 'quiet' });
    assert.equal(quiet.status, 'quiet');
    assertContext(quiet, 'quiet');
    changeScope();
    const stale = await prepare();
    assert.equal(stale.status, 'stale');
    assertContext(stale, 'stale');
    assert.equal(calls.length, 0);
  });
  for (const status of ['cancelled', 'stale']) await t.test(status, async () => {
    let resolve;
    const { calls, prepare, changeScope } = setupRuntime({ result: new Promise(done => { resolve = done; }) });
    const controller = new AbortController();
    const pending = prepare({ signal: controller.signal });
    assert.equal(calls.length, 1);
    if (status === 'cancelled') controller.abort();
    else changeScope();
    resolve(advice);
    const result = await pending;
    assert.equal(result.status, status);
    assert.equal(result.text, '');
    assertContext(result, status, true, true);
  });
});

test('mutating guard or context in a pending request discards its guidance', async t => {
  for (const [name, mutate] of [
    ['removed guard', request => { delete request.guardId; }],
    ['replaced public context', request => { request.publicContext = '改用另一段摘要。'; }],
  ]) await t.test(name, async () => {
    let resolve;
    const { calls, run } = setupRuntime({ result: new Promise(done => { resolve = done; }) });
    const request = { ...query };
    const pending = run(request);
    assert.equal(calls.length, 1);
    assert.deepEqual(JSON.parse(calls[0].input), { publicContext: summary, material });
    mutate(request);
    resolve(advice);
    const result = await pending;
    assert.equal(result.status, 'stale');
    assert.equal(result.text, '');
    assertContext(result, 'stale', true, true);
  });
});

const scene = (nodeId, source = 'retrieved') => ({ nodeId, source, text: `现有场景：${nodeId}。` });
const sceneContext = (extra = {}) => ({
  requestId: 'A', chatId: 'chat', generationType: 'normal', canOmitScenes: true,
  scenes: [scene('first')], ...extra,
});
const authorized = { status: 'diverged', replacement: '本轮交接需要双方签字。', authorized: true };

function setupScenes({ resolveCanon, advise = async () => advice, read = () => ({ chatId: 'chat' }) } = {}) {
  const calls = [];
  const acting = createSceneActing({
    read, resolveCanon,
    advise: (...args) => { calls.push(args[0]); return advise(...args); },
  });
  return {
    acting, calls,
    process: (overrides, signal = new AbortController().signal) => acting.process(sceneContext(overrides), signal),
  };
}

function item(acting, requestId, nodeId) {
  const record = acting.receipt(requestId);
  assert.ok(record, `missing receipt for ${requestId}`);
  const found = record.items.find(row => row.nodeId === nodeId);
  assert.ok(found, `missing ${nodeId} in receipt for ${requestId}`);
  return found;
}

test('scene review records no permission, carry, ungranted divergence, budget and unknown entries', async t => {
  for (const [reason, overrides, verdict] of [
    ['no_permission', { canOmitScenes: false }, authorized],
    ['carry', { scenes: [scene('first'), scene('first', 'carry')] }, authorized],
    ['not_authorized', {}, { ...authorized, authorized: false }],
    ['budget', { budget: { maxChars: 1 } }, authorized],
    ['unknown', {}, { status: 'unknown' }],
  ]) await t.test(reason, async () => {
    const { acting, calls, process } = setupScenes({ resolveCanon: () => verdict });
    const events = [];
    acting.subscribe(({ stage, requestId }) => events.push({ stage, requestId }));
    await process(overrides);
    assert.deepEqual(events, [{ stage: 'reviewed', requestId: 'A' }]);
    assert.equal(item(acting, 'A', 'first').reason, reason);
    assert.ok(Array.isArray(acting.receipt('A').unresolved));
    if (reason !== 'unknown') assert.deepEqual(calls, []);
  });
});

test('carry preserves its scene while later authorized scenes can be replaced and partially committed', async () => {
  const { acting, calls, process } = setupScenes({
    resolveCanon: (_, hit) => hit.nodeId === 'third'
      ? { ...authorized, replacement: '离开前把副本留在站里。' }
      : authorized,
  });
  const events = [];
  const unsubscribe = acting.subscribe(event => events.push(event.stage));
  const pending = process({ scenes: [scene('first'), scene('first', 'carry'), scene('second'), scene('third')] });
  assert.deepEqual(events, ['reviewed']);
  const result = await pending;
  assert.deepEqual(result.omitSceneIds, ['second', 'third']);
  assert.ok(result.append.includes(authorized.replacement));
  assert.ok(!result.append.includes(scene('first').text));
  assert.deepEqual(calls, []);
  assert.equal(item(acting, 'A', 'first').reason, 'carry');

  acting.onCommit({ requestId: 'A', committed: true, appendAccepted: true,
    omittedSceneIds: ['second'], keptSceneIds: ['first', 'third'] });
  assert.deepEqual(events, ['reviewed', 'committed']);
  assert.equal(item(acting, 'A', 'second').status, 'diverged');
  assert.equal(item(acting, 'A', 'second').reason, 'omitted');
  assert.equal(item(acting, 'A', 'third').status, 'diverged');
  assert.equal(item(acting, 'A', 'third').reason, 'kept');
  const unresolved = acting.receipt('A').unresolved.map(row => row.nodeId);
  assert.deepEqual([...unresolved].sort(), ['first', 'third']);
  unsubscribe();
  await process({ requestId: 'B' });
  assert.deepEqual(events, ['reviewed', 'committed']);
});

test('a late resolution and commit for A cannot alter the current B receipt', async () => {
  let resolve;
  const { acting, process } = setupScenes({
    advise: () => new Promise(done => { resolve = done; }),
    resolveCanon: ctx => ctx.requestId === 'B' ? authorized : undefined,
  });
  const events = [];
  acting.subscribe(event => events.push(event.stage));
  const a = process();
  await Promise.resolve();
  assert.equal(typeof resolve, 'function');
  assert.deepEqual((await process({ requestId: 'B' })).omitSceneIds, ['first']);
  const before = acting.receipt('B');
  const stagesBeforeLate = [...events];
  resolve(advice);
  assert.equal(await a, undefined);
  acting.onCommit({ requestId: 'A', committed: true, appendAccepted: true,
    omittedSceneIds: ['first'], keptSceneIds: [] });
  assert.deepEqual(acting.receipt('B'), before);
  assert.deepEqual(events, stagesBeforeLate);
});

test('a zero LC maxChars budget allows an authorized local replacement', async () => {
  const { acting, calls, process } = setupScenes({ resolveCanon: () => authorized });
  const result = await process({ budget: { maxChars: 0 } });
  assert.deepEqual(result.omitSceneIds, ['first']);
  assert.ok(result.append.includes(authorized.replacement));
  assert.equal(item(acting, 'A', 'first').reason, 'proposed');
  assert.deepEqual(calls, []);
});

test('a changed binding sequence suppresses the previous commit event in the same epoch', async () => {
  let bindingSeq = 1;
  const { acting, process } = setupScenes({
    read: () => ({ chatId: 'chat', epoch: 1, bindingSeq }),
    resolveCanon: () => authorized,
  });
  const events = [];
  acting.subscribe(({ stage, requestId }) => events.push({ stage, requestId }));
  assert.deepEqual((await process()).omitSceneIds, ['first']);
  bindingSeq++;
  acting.onCommit({ requestId: 'A', committed: true, appendAccepted: true,
    omittedSceneIds: ['first'], keptSceneIds: [] });
  assert.deepEqual(events, [{ stage: 'reviewed', requestId: 'A' }]);
});

test('quiet and cancelled scene requests never apply advice', async () => {
  let resolve;
  const { calls, process } = setupScenes({ advise: () => new Promise(done => { resolve = done; }) });
  assert.equal(await process({ generationType: 'quiet' }), undefined);
  assert.deepEqual(calls, []);
  const controller = new AbortController();
  const pending = process({ requestId: 'B' }, controller.signal);
  await Promise.resolve();
  controller.abort();
  resolve(advice);
  assert.equal(await pending, undefined);
});
