import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLedger } from '../ledger.mjs';
import { createRuntime } from '../runtime.mjs';

const scope = (epoch = 1) => ({ worldId: 'qa19', lineageId: 'qa19', instanceId: 'qa19',
  branchId: 'branch', messageId: 'message', candidateId: 'candidate', commitId: 'commit',
  parentCommitId: null, attemptId: 'attempt', permissionRevision: 'p1', epoch });
const storage = new Map();
globalThis.localStorage = { getItem: k => storage.get(String(k)) ?? null,
  setItem: (k, v) => storage.set(String(k), String(v)), removeItem: k => storage.delete(String(k)),
  clear: () => storage.clear(), key: i => [...storage.keys()][i] ?? null,
  get length() { return storage.size; } };

function setup(reply = Promise.resolve({ status: 'error' })) {
  const ledger = createLedger();
  const sent = [];
  const runtime = createRuntime({
    ledger, get: () => ({ chatId: 'qa19', characters: [{ avatar: 'qa19' }], characterId: 0, chatMetadata: {} }),
    dispatch: { setEnabled() {}, api: { revokeGrant() {}, submit(job, input) {
      sent.push(input);
      return { result: reply };
    } } }, guidance: { clear() {}, approve() {} },
  });
  const s = scope();
  const learn = (summary, learnedAt, guidanceSummary, viewerId = 'keeper') =>
    ({ viewerId, channel: 'private', learnedAt, summary, guidanceSummary });
  const entries = ['one', 'two', 'hidden', 'ambiguous'].map(eventId => ({
    eventId, revisionId: 'r1', source: { commitId: s.commitId, messageId: s.messageId,
      candidateId: s.candidateId, locator: 'qa://' + eventId },
    happenedAt: 10, placeIds: [], actorIds: ['keeper'], publicSummary: '禁止公开回退', factIds: ['f-' + eventId],
    knowledge: [learn('私密' + eventId, 10, '灯塔' + eventId)],
    keyFact: { condition: '禁止条件', effect: '禁止后果', knownBy: ['keeper'] },
  }));
  entries[0].knowledge.push(learn('私密最新', 20, '灯塔最新'), learn('未来', 200, '未来'), learn('乙视角', 10, '乙摘要', 'other'));
  entries[2].knowledge = [];
  entries[3].knowledge.push(learn('并列', 10, '不同摘要'));
  function sync(current, rows = entries, tombstones = []) {
    assert.equal(ledger.bind(current).status, 'bound');
    assert.equal(ledger.sync(current, { mode: 'snapshot', path: [current.commitId], entries: rows,
      profiles: [], preferences: {}, tombstones }).status, 'applied');
  }
  sync(s);
  const audience = [{ actorId: 'keeper', eventIds: entries.map(e => e.eventId) }];
  const q = { viewerId: 'keeper', purpose: 'review', memoryView: 'personal', asOf: 100, audience };
  const recall = (changes = {}, current = s) => ledger.recall(current, { ...q, ...changes });
  const options = { owner: 'card', target: 'guidance', listenerIds: [], focus: ['keeper'],
    asOf: 100, budget: 400, topic: '灯塔', query: '灯塔', keyFacts: true, audience, memoryView: 'personal' };
  const favorite = eventId => ({ viewerId: 'keeper', branchId: s.branchId, eventId, revisionId: 'r1',
    commitId: s.commitId, messageId: s.messageId, candidateId: s.candidateId });
  return { ledger, s, sync, entries, recall, options, favorite, api: runtime.api, sent };
}
const material = result => result.text ?? result.items?.map(x => x.text).join(' ') ?? '';

test('knowledge is viewer-specific, explicit, time-bounded and unambiguous', () => {
  const { recall } = setup();
  assert.match(material(recall()), /私密最新/);
  assert.doesNotMatch(material(recall()), /未来|乙视角|并列|ambiguous|禁止|私密one/);
  assert.match(material(recall({ asOf: 15 })), /私密one/);
  assert.equal(material(recall({ audience: [] })), '');
  assert.equal(material(recall({ audience: undefined })), '');
  assert.match(material(recall({ viewerId: 'other', audience: [{ actorId: 'other', eventIds: ['one'] }] })), /乙视角/);
  assert.equal(material(recall({ budget: 0 })), '');
  assert.doesNotMatch(material(recall({ providedFactIds: ['f-one'] })), /私密最新/);
});

test('personal guidance never falls back to local or public summary', async () => {
  const { recall, api, options, s, sent, sync, entries } = setup();
  delete entries[1].knowledge[0].guidanceSummary;
  sync({ ...s, epoch: 2 });
  const current = { ...s, epoch: 2 };
  const result = await api.previewGuidance(current, options);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.refs.map(r => r.eventId), ['one']);
  assert.deepEqual(result.keyFactRefs, []);
  await api.prepare(current, { ...options, generationId: 'blocked', publicContext: '禁止传输', grantId: 'fixture', guidanceOnly: true });
  assert.equal(sent.length, 0);
  await api.prepare(current, { ...options, generationId: 'g', grantId: 'fixture', guidanceOnly: true });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /灯塔最新/);
  assert.doesNotMatch(sent[0], /禁止|私密|乙摘要|未来|不同摘要/);
  for (const changes of [{ autoFocus: true }, { focus: ['keeper', 'other'] }]) {
    assert.equal((await api.previewGuidance(current, { ...options, ...changes })).status, 'invalid');
  }
  for (const changes of [{ publicOnly: true }, { purpose: 'guidance' }]) {
    const text = material(recall(changes, current));
    assert.match(text, /灯塔最新/);
    assert.doesNotMatch(text, /禁止|私密|乙摘要|未来|不同摘要/);
  }
});

test('favorites require visible matching provenance and expire a changed preview', async () => {
  const { api, options, s, favorite, sync } = setup();
  const preview = (favorites, current = s) => api.previewGuidance(current, { ...options, favorites });
  const ids = result => result.refs.map(ref => ref.eventId);
  const baseline = ids(await preview([]));
  assert.equal(baseline.length, 2);
  assert.deepEqual(ids(await api.previewGuidance(s, { ...options, eventIds: [] })), []);
  const selected = favorite(baseline[1]);
  const boosted = await preview([selected, selected, favorite('hidden')]);
  assert.equal(boosted.refs[0].favorite, true);
  assert.deepEqual(ids(boosted), [...baseline].reverse());
  assert.equal((await api.prepare(s, { ...options, favorites: [], previewId: boosted.previewId, generationId: 'changed' })).status, 'stale');
  for (const field of ['viewerId', 'branchId', 'revisionId', 'commitId', 'messageId', 'candidateId']) {
    assert.deepEqual(ids(await preview([{ ...selected, [field]: 'wrong' }])), baseline);
  }
  const fork = { ...s, epoch: 2, branchId: 'fork' };
  sync(fork);
  assert.deepEqual(ids(await preview([selected], fork)), baseline);
  const restored = { ...s, epoch: 3 };
  sync(restored);
  assert.deepEqual(ids(await preview([selected], restored)), [...baseline].reverse());
  assert.deepEqual(ids(await preview([], restored)), baseline);
});



test('latest channel without clearance suppresses historical clearance and future events', () => {
  const { s, entries, sync, recall } = setup();
  const latest = entries[0].knowledge[1];
  latest.channel = 'witness';
  delete latest.guidanceSummary;
  entries[1].happenedAt = 150;
  const current = { ...s, epoch: 2 };
  sync(current);
  assert.match(material(recall({}, current)), /私密最新/);
  assert.doesNotMatch(material(recall({}, current)), /私密two/);
  assert.equal(material(recall({ purpose: 'guidance' }, current)), '');
  assert.match(material(recall({ purpose: 'guidance', asOf: 15 }, current)), /灯塔one/);
  const skipped = recall({ providedFactIds: ['f-one'] }, current).skipped;
  assert.ok(skipped.length);
  assert.doesNotMatch(JSON.stringify(skipped), /locator|qa:|私密/);
});

test('legacy guidance never uses private knowledge', () => {
  const { recall } = setup();
  const text = material(recall({ purpose: 'guidance', memoryView: undefined }));
  assert.doesNotMatch(text, /私密|乙视角/);
});

test('favorites respect relevance, budget, provided facts and withdrawals', () => {
  const { recall, entries, s, sync, favorite } = setup();
  const q = { topic: '灯塔 最新', purpose: 'guidance', favorites: [favorite('two')] };
  assert.equal(recall(q).refs[0].eventId, 'one');
  assert.ok(recall({ ...q, topic: '无关' }).refs.every(ref => !ref.favorite));
  assert.deepEqual(recall({ ...q, topic: '无关', relevantOnly: true }).refs, []);
  assert.deepEqual(recall({ ...q, budget: 1 }).refs, []);
  assert.ok(recall({ ...q, providedFactIds: ['f-two'] }).refs.every(ref => ref.eventId !== 'two'));
  const fork = { ...s, epoch: 2, branchId: 'fork' };
  sync(fork, entries, ['two']);
  assert.ok(recall({ ...q, favorites: [{ ...favorite('two'), branchId: 'fork' }] }, fork).refs.every(ref => ref.eventId !== 'two'));
  const restored = { ...s, epoch: 3 };
  sync(restored);
  assert.ok(recall(q, restored).refs.some(ref => ref.favorite && ref.eventId === 'two'));
});

test('mismatched viewer and changed selection cannot deliver guidance', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const { api, s, options, favorite, sent } = setup(promise);
  await api.prepare(s, { ...options, viewerId: 'other', generationId: 'wrong', grantId: 'fixture', guidanceOnly: true });
  assert.equal(sent.length, 0);
  const request = { ...options, favorites: [favorite('one')], generationId: 'async', grantId: 'fixture', guidanceOnly: true };
  const result = api.prepare(s, request);
  await new Promise(done => setImmediate(done));
  assert.equal(sent.length, 1);
  request.favorites.length = 0;
  resolve({ status: 'success', text: '过期输出' });
  const answer = await result;
  assert.equal(answer.status, 'stale');
  assert.doesNotMatch(JSON.stringify(answer), /过期输出/);
});
test('framing pushes favorite over budget and leaves room for a shorter memory', async () => {
  const { s, sync, entries, favorite, options, api } = setup();
  entries[0].knowledge[1].guidanceSummary = '灯塔' + '远'.repeat(27);
  entries[1].knowledge[0].guidanceSummary = '灯塔';
  const current = { ...s, epoch: 2 };
  sync(current);
  const result = await api.previewGuidance(current, { ...options, budget: 30, favorites: [favorite('one')] });
  assert.deepEqual(result.refs.map(ref => ref.eventId), ['two']);
  assert.ok(result.budget.material <= 30);
});
