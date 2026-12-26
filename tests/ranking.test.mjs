import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLedger } from '../ledger.mjs';
import { createRanking } from '../ranking.mjs';

globalThis.localStorage = { getItem: () => null };
const profile = {
  id: 'A', name: '甲', version: '1',
  sections: [
    { id: 'a1', type: 'bio', text: '内部正文甲，协助办理手续。', factIds: ['identity.temp'] },
    { id: 'a2', type: 'relation', text: '内部正文乙，曾被挽留。' },
    { id: 'a3', type: 'daily', text: '内部正文丙，收藏车票。' },
  ],
};
const permission = { enabled: true, providerAllowed: true };
function ok(request, ranked = request.candidates.map(({ id }) => ({ id }))) {
  return { requestId: request.requestId, status: 'ok', ranked, requestsSent: 1 };
}

function setup(provider = async request => ok(request), remote = true) {
  const scope = {
    worldId: 'qa22', lineageId: 'qa22', instanceId: 'qa22', branchId: 'branch',
    messageId: 'message', candidateId: 'candidate', commitId: 'commit',
    parentCommitId: null, attemptId: 'attempt', permissionRevision: 'p1', epoch: 1,
  };
  const ledger = createLedger();
  assert.equal(ledger.bind(scope).status, 'bound');
  ledger.sync(scope, {
    mode: 'snapshot', path: [scope.commitId], profiles: [profile], entries: [], tombstones: [],
  });
  const ranking = createRanking({
    ledger, settings: () => ({ recall: true, guidance: true, remote }),
    target: () => 'chat', provider: provider || undefined,
  });
  const policy = { actorId: 'A', version: '1', allowed: ['a1', 'a2'] };
  const preview = (options = {}) => ranking.preview(scope, {
    generationType: 'normal', target: 'guidance', listenerIds: [], sectionPolicy: [policy],
    providedFactIds: [], query: '留任', context: '', approved: true,
    candidates: [
      { sectionId: 'a1', summary: '留任申请' },
      { sectionId: 'a2', summary: '同行的缘由' },
      { sectionId: 'a3', summary: '禁止外发' },
    ],
    mode: 'decision', deadlineMs: Date.now() + 2000, ...options,
  });
  return { ranking, ledger, scope, preview, policy };
}

test('permissions and generation gates precede dispatch', async () => {
  const { ranking, preview } = setup();
  assert.equal((await preview()).status, 'disabled');
  ranking.configure({ enabled: true });
  assert.equal((await preview()).status, 'denied');
  ranking.configure(permission);
  assert.equal((await preview({ generationType: 'quiet' })).status, 'quiet');
  assert.equal((await preview({ deadlineMs: Date.now() - 10 })).status, 'timeout');
  assert.equal((await preview({ signal: AbortSignal.abort() })).status, 'cancelled');
  assert.equal(ranking.stats().calls, 0);
});

test('only eligible summaries and opaque candidate IDs reach provider', async () => {
  let sent;
  const { ranking, preview } = setup(async request => {
    sent = structuredClone(request);
    return ok(request);
  });
  ranking.configure(permission);
  const result = await preview({ providedFactIds: ['identity.temp'] });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.sectionIds, ['a2']);
  assert.equal(result.requestsSent, 1);
  assert.deepEqual(sent.candidates, [{ id: sent.candidates[0].id, text: '同行的缘由' }]);
  assert.ok(sent.candidates[0].id);
  assert.ok(!['a1', 'a2', 'a3'].includes(sent.candidates[0].id));
  assert.doesNotMatch(JSON.stringify(sent), /内部正文|禁止外发|留任申请|identity\.temp|qa22/);
});

test('provider can reject every candidate', async () => {
  const { ranking, preview } = setup(async request => ok(request, []));
  ranking.configure(permission);
  const result = await preview();
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.sectionIds, []);
});

for (const [label, corrupt] of Object.entries({
  duplicate: reply => reply.ranked.push(reply.ranked[0]),
  unknown: reply => reply.ranked.push({ id: 'foreign' }),
  mismatch: reply => { reply.requestId = 'other'; },
})) {
  test(label, async () => {
    const { ranking, preview } = setup(async request => {
      const reply = ok(request);
      corrupt(reply);
      return reply;
    });
    ranking.configure(permission);
    const result = await preview();
    assert.equal(result.status, 'invalid');
    assert.deepEqual(result.sectionIds, []);
  });
}

test('selection honors body and section limits in provider order', async () => {
  const { ranking, preview, policy } = setup(async request => ok(request, ok(request).ranked.reverse()));
  ranking.configure(permission);
  for (const limits of [{ maxSections: 1 }, { bodyBudget: Array.from(profile.sections[1].text).length }]) {
    const result = await preview({ sectionPolicy: [{ ...policy, ...limits }] });
    assert.deepEqual(result.sectionIds, ['a2']);
  }
});

test('same line can carry different histories without lexical overlap', async () => {
  const { ranking, preview } = setup(async request => {
    const index = request.context.includes('手续') ? 0 : 1;
    return ok(request, [{ id: request.candidates[index].id }]);
  });
  ranking.configure(permission);
  assert.deepEqual((await preview({ query: '还记得吗？', context: '手续已经办完。' })).sectionIds, ['a1']);
  assert.deepEqual((await preview({ query: '还记得吗？', context: '曾有人挽留她。' })).sectionIds, ['a2']);
});

test('built-in local provider ranks by context without network', async () => {
  const { ranking, preview } = setup(null);
  ranking.configure(permission);
  assert.equal((await preview()).status, 'unavailable');
  for (const [context, id] of [['留任申请', 'a1'], ['同行的缘由', 'a2']]) {
    const result = await preview({ mode: 'local', query: '还记得吗？', context });
    assert.equal(result.requestsSent, 0);
    assert.equal(result.sectionIds[0], id);
  }
});

test('budget and type caps apply to original text', async () => {
  const { ranking, preview, policy } = setup();
  ranking.configure(permission);
  assert.deepEqual((await preview({ budget: 1 })).sectionIds, []);
  const result = await preview({ sectionPolicy: [{ ...policy, typeCaps: { bio: 0, relation: 1 } }] });
  assert.deepEqual(result.sectionIds, ['a2']);
});

for (const status of ['timeout', 'cancelled', 'stale']) {
  test(status + ' discards late output', async () => {
    let release;
    const controller = new AbortController();
    const { ranking, preview, ledger, scope } = setup(request => new Promise(resolve => {
      release = () => resolve(ok(request));
    }));
    ranking.configure(permission);
    const pending = preview({ signal: controller.signal, deadlineMs: Date.now() + 100 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof release, 'function');
    if (status === 'cancelled') controller.abort();
    if (status === 'stale') {
      ledger.bind({ ...scope, candidateId: 'alternate', epoch: 2 });
      release();
    }
    const result = await pending;
    assert.equal(result.status, status);
    assert.deepEqual(result.sectionIds, []);
    if (status !== 'stale') {
      assert.equal(ranking.stats().unknown, 1);
      release();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(ranking.stats().calls, 1);
    assert.equal(ranking.stats().requestsSent, 1);
    assert.equal(ranking.stats().unknown, 0);
  });
}

test('provider failure keeps network count unknown and discards diagnostics', async () => {
  const { ranking, preview } = setup(async () => { throw new Error('private diagnostic'); });
  ranking.configure(permission);
  const result = await preview();
  assert.equal(result.status, 'failed');
  assert.equal(result.requestsSent, null);
  assert.deepEqual(result.sectionIds, []);
  assert.doesNotMatch(JSON.stringify([result, ranking.stats()]), /private diagnostic/);
});

test('approval, empty pool and global network policy block dispatch', async () => {
  const { ranking, preview } = setup();
  ranking.configure(permission);
  assert.equal((await preview({ approved: false })).status, 'denied');
  assert.deepEqual((await preview({ candidates: [] })).sectionIds, []);
  assert.equal(ranking.stats().calls, 0);
  const offline = setup(undefined, false);
  offline.ranking.configure(permission);
  assert.equal((await offline.preview()).status, 'denied');
  assert.equal(offline.ranking.stats().calls, 0);
});

for (const change of ['candidate round trip', 'permission round trip', 'abort']) {
  test(change + ' rejects selection but accounts for every request', async () => {
    let release, signal;
    const controller = new AbortController();
    const { ranking, preview, ledger, scope } = setup((request, received) => new Promise(resolve => {
      signal = received;
      release = () => resolve({ ...ok(request), requestsSent: 3 });
    }));
    ranking.configure(permission);
    const pending = preview({ signal: controller.signal });
    await new Promise(resolve => setImmediate(resolve));
    if (change === 'candidate round trip') {
      assert.equal(ledger.bind({ ...scope, candidateId: 'alternate', epoch: 2 }).status, 'bound');
      assert.equal(ledger.bind({ ...scope, epoch: 3 }).status, 'bound');
    } else if (change === 'permission round trip') {
      ranking.reset();
      ranking.configure(permission);
      assert.equal(signal.aborted, true);
    } else {
      controller.abort();
      assert.equal(signal.aborted, true);
    }
    release();
    const result = await pending;
    assert.equal(result.status, change === 'abort' ? 'cancelled' : 'stale');
    assert.deepEqual(result.sectionIds, []);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ranking.stats().requestsSent, 3);
    assert.equal(ranking.stats().unknown, 0);
  });
}
