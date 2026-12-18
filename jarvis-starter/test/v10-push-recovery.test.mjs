import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVapidKeys, WebPushService } from '../web-push.mjs';
import { deliverBriefing } from '../briefing-delivery.mjs';

const limited = seconds => new Response(null, { status: 429, headers: { 'Retry-After': String(seconds) } });
const ok = () => new Response(null, { status: 201 });

function fixture(responses, count = 1) {
  const keys = generateVapidKeys();
  const state = { webPushSubscriptions: Array.from({ length: count }, (_, index) => ({
    id: String(index), endpoint: 'https://push.example.org/' + index,
    keys: { p256dh: generateVapidKeys().publicKey, auth: Buffer.alloc(16, 1).toString('base64url') },
  })) };
  const calls = [];
  const waits = [];
  let stopped = false;
  const service = new WebPushService({
    state, env: {}, getVapidKeys: () => keys, fetchImpl: async (url, options) => {
      calls.push(url);
      assert.equal(options.redirect, 'error');
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    },
  });
  const options = { canSend: () => !stopped, wait: async ms => waits.push(ms), allowRetry: true };
  return { calls, waits, state, options, service, stop: () => { stopped = true; },
    send: () => service.sendBriefing({ title: 'test' }, options) };
}

test('one bounded push retry honours the longest requested delay and excludes other channels', async () => {
  const f = fixture([limited(1), limited(4), ok(), ok()], 2);
  let discord = 0;
  let inbox = 0;
  const delivery = await deliverBriefing({ title: 'test', text: 'synthetic', sections: [] }, {
    push: f.send, discord: () => { discord++; return true; }, inbox: () => { inbox++; },
  });
  assert.deepEqual(delivery, { webPush: 'accepted', pushRetried: true, discord: 'accepted', inbox: 'saved' });
  assert.deepEqual(f.waits, [4000]);
  assert.equal(f.calls.length, 4);
  assert.equal(discord, 1);
  assert.equal(inbox, 1);
  const twice = fixture([limited(0), limited(1)]);
  assert.equal((await twice.send()).retried, true);
  assert.equal(twice.calls.length, 2);
  assert.deepEqual(twice.waits, [1000]);
});

test('partial, expired, ambiguous, long or malformed responses never trigger a replay', async () => {
  for (const response of [ok(), new Error('timeout'), limited(6), limited('bad'), new Response(null, { status: 429 }),
    new Response(null, { status: 503 }), new Response(null, { status: 410 })]) {
    const f = fixture([limited(1), response], 2);
    const result = await f.send();
    assert.equal(f.calls.length, 2);
    assert.deepEqual(f.waits, []);
    if (response instanceof Error || response.status === 503) assert.ok(result.uncertain);
    if (response.status === 410) assert.equal(f.state.webPushSubscriptions.length, 1);
  }
  const f = fixture([limited(1)]);
  delete f.options.allowRetry;
  await f.send();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.waits, []);
});

test('a stop or changed subscription cancels pending recovery', async () => {
  for (const change of [f => f.stop(), f => f.state.webPushSubscriptions.pop(),
    f => { f.state.webPushSubscriptions[0].keys.auth = 'changed'; }]) {
    const f = fixture([limited(2), ok()]);
    f.options.wait = () => change(f);
    assert.ok((await f.send()).cancelled);
    assert.equal(f.calls.length, 1);
  }
  const f = fixture([ok()]);
  f.stop();
  assert.ok((await f.send()).cancelled);
  assert.equal(f.calls.length, 0);
});

test('briefing history distinguishes unknown delivery, pruning and rate limiting without secrets', async () => {
  for (const [response, expected] of [[new Error('private-detail'), 'unknown'], [limited(2), 'limited'],
    [new Response(null, { status: 410 }), 'expired']]) {
    const f = fixture([response]);
    f.options.allowRetry = false;
    const outcome = await deliverBriefing({ title: 'test', text: 'private-detail', sections: [] }, {
      push: f.send, discord: () => { throw new Error('private-detail'); },
    });
    assert.deepEqual(outcome, { webPush: expected, discord: 'unknown', inbox: 'disabled' });
  }
});

test('an expired response cannot prune a renewed subscription with the same id', async () => {
  const f = fixture([]);
  f.service.fetchImpl = async () => {
    f.state.webPushSubscriptions = f.state.webPushSubscriptions.map(row => ({
      ...row, keys: { ...row.keys, auth: 'renewed' },
    }));
    return new Response(null, { status: 410 });
  };
  assert.equal((await f.send()).pruned, 0);
  assert.equal(f.state.webPushSubscriptions[0].keys.auth, 'renewed');
});
