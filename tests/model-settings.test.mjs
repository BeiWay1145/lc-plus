import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endpoint, modelSettings, probe } from '../model-settings.mjs';
import { createDispatch } from '../dispatch.mjs';

const config = { url: 'https://fixture.invalid', model: 'demo', key: 'private-test-key' };

test('endpoint normalizes API roots and permits local HTTP only', () => {
  assert.equal(endpoint(config.url), config.url + '/v1/chat/completions');
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const base = 'http://' + host + ':8080/custom';
    assert.equal(endpoint(base + '/'), base + '/chat/completions');
    assert.equal(endpoint(base + '/chat/completions'), base + '/chat/completions');
  }
  for (const url of ['http://fixture.invalid', 'file:///tmp/x', 'https://user:pass@fixture.invalid',
    config.url + '?key=private-test-key', config.url + '#fragment', 'bad']) {
    assert.throws(() => endpoint(url), error => !error.message.includes(config.key));
  }
});

test('model discovery sends credentials only in authorization and filters invalid rows', async t => {
  const controller = new AbortController();
  const network = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, config.url + '/v1/models');
    assert.equal(options.headers.Authorization, 'Bearer ' + config.key);
    assert.equal(options.body, undefined);
    assert.equal(options.signal, controller.signal);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.referrerPolicy, 'no-referrer');
    return Response.json({ data: ['z', { id: 'a' }, null, {}, 'z', ''] });
  });
  assert.deepEqual(await probe(config, true, controller.signal), ['a', 'z']);
  assert.equal(network.mock.callCount(), 1);
});

test('connection test uses a fixed prompt without chat or credentials in payload', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, endpoint(config.url));
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), {
      model: 'demo', stream: false, max_tokens: 32,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
    });
    return Response.json({ choices: [{ message: { content: 'OK' } }] });
  });
  await probe({ ...config, chat: 'secret history', context: 'private' }, false);
});

test('probe rejects unsafe URLs, malformed results and HTTP errors without echoing errors', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(config.key, { status: 403 }));
  await assert.rejects(probe({ ...config, url: 'http://fixture.invalid' }, true));
  assert.equal(network.mock.callCount(), 0);
  await assert.rejects(probe(config, false), error => error.message === 'HTTP 403');
  network.mock.mockImplementation(async () => Response.json([]));
  await assert.rejects(probe(config, true));
  network.mock.mockImplementation(async () => Response.json({ choices: [{ message: { content: ' ' } }] }));
  await assert.rejects(probe(config, false));
  await assert.rejects(probe(config, true));
});

test('switching endpoints clears previous rooms even after switching back', () => {
  const settings = modelSettings(null);
  settings.save({ ...config, guidance: true }, 'first');
  settings.save({ ...config, url: 'https://other.invalid', extract: true }, 'second');
  assert.equal(settings.options('first'), undefined);
  assert.ok(settings.options('second').extract);
  settings.save(config, 'third');
  assert.equal(settings.options('first'), undefined);
  assert.equal(settings.options('second'), undefined);
});

test('manual model uses saved connection without enabling automatic jobs', () => {
  const dispatch = createDispatch({ state: () => ({}) }, () => ({}), { storage: null });
  assert.throws(() => dispatch.manualModel());
  dispatch.configure(config);
  assert.deepEqual(dispatch.manualModel(), { endpoint: endpoint(config.url), model: config.model, key: config.key });
  assert.equal(dispatch.capabilities().grantId, null);
  assert.equal(dispatch.capabilities().extractGrantId, null);
  assert.ok(!JSON.stringify(dispatch.capabilities()).includes(config.key));
  dispatch.setEnabled(false);
  assert.throws(() => dispatch.manualModel());
});
