import test from 'node:test';
import assert from 'node:assert/strict';
import { DurableState } from '../durable-state.mjs';
import { EmailAssistantService, classifyFolderSuggestion } from '../email-client.mjs';
import {
  lookupMacVendor,
  analyzeLanSecurity,
  analyzePiholeAnomalies,
} from '../../jarvis-lan-agent/security-monitor.mjs';
import { classifyLanDevices } from '../../jarvis-lan-agent/server.mjs';

test('Offline MAC OUI lookup identifies vendors and randomized private MACs', () => {
  assert.equal(lookupMacVendor('b8:27:eb:11:22:33'), 'Raspberry Pi');
  assert.equal(lookupMacVendor('00:11:32:aa:bb:cc'), 'Synology NAS');
  assert.equal(lookupMacVendor('34:7E:5C:44:55:66'), 'Sonos');
  assert.equal(lookupMacVendor('02:aa:bb:cc:dd:ee'), 'Privat / Randomiseret MAC');
});

test('LAN security monitor alerts when a watched/infrastructure device goes offline >10 min', () => {
  const nowMs = Date.parse('2026-12-14T12:00:00.000Z');
  const knownDevices = {
    '00:11:32:aa:bb:cc': {
      label: 'Synology NAS',
      group: 'infrastructure',
      watchOffline: true,
      lastSeenAt: '2026-12-14T11:40:00.000Z', // 20 min ago
    },
    'b8:27:eb:11:22:33': {
      label: 'Home Assistant Pi',
      group: 'infrastructure',
      watchOffline: true,
      lastSeenAt: '2026-12-14T11:55:00.000Z', // 5 min ago (below 10 min threshold)
    },
  };
  const alerts = analyzeLanSecurity({ observedDevices: [], knownDevices, nowMs });
  const offline = alerts.filter(a => a.code === 'CRITICAL_DEVICE_OFFLINE');
  assert.equal(offline.length, 1);
  assert.match(offline[0].title, /Synology NAS/);
  assert.equal(offline[0].offlineMinutes, 20);
});

test('classifyLanDevices attaches vendor, group, and watchOffline metadata', () => {
  const res = classifyLanDevices(
    [{ ip: '192.168.1.50', mac: '00:11:32:aa:bb:cc', state: 'REACHABLE' }],
    { '00:11:32:aa:bb:cc': { label: 'NAS', trust: 'trusted', group: 'infrastructure', watchOffline: true } },
  );
  assert.equal(res.devices[0].vendor, 'Synology NAS');
  assert.equal(res.devices[0].group, 'infrastructure');
  assert.equal(res.devices[0].watchOffline, true);
});

test('Pi-hole anomaly analyzer flags per-client DNS spikes and high blocked counts', () => {
  const alerts = analyzePiholeAnomalies({
    summary: { queries: 1200, blocked: 320, percentBlocked: 26.6 },
    clientStats: [
      { client: 'smart-tv.lan', ip: '192.168.1.88', queries: 400, blocked: 310, baselineQueries: 100 },
      { client: 'laptop.lan', ip: '192.168.1.20', queries: 90, blocked: 10, baselineQueries: 80 },
    ],
  });
  const clientAlerts = alerts.filter(a => a.code === 'DNS_CLIENT_SPIKE');
  assert.equal(clientAlerts.length, 1);
  assert.equal(clientAlerts[0].client, 'smart-tv.lan');
});

test('Email Sorter v8.16: 100-mail sweep with beforeUid cursor + local override learning', async () => {
  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  let fetchedLimit = 0;
  const s = new EmailAssistantService({
    state: store.state,
    save: () => store.save(),
    transact: (...a) => store.transact(...a),
    env: { JARVIS_IMAP_HOST: 'h', JARVIS_IMAP_USER: 'u', JARVIS_IMAP_PASSWORD: 'p', JARVIS_IMAP_ALLOW_SORT: 'no' },
    fetchMessages: async ({ limit }) => {
      fetchedLimit = limit;
      return [
        { uid: '100', from: 'Store <hello@myshop.dk>', subject: 'Ugens tilbud', body: 'afmeld' },
        { uid: '90', from: 'PostNord <info@postnord.dk>', subject: 'Din pakke er klar', body: 'Pakkenummer 12345' },
      ];
    },
  });

  // beforeUid=95 filters out UID 100 and passes limit=100
  const prop1 = await s.proposeBatchSort({ limit: 100, beforeUid: '95' });
  assert.equal(fetchedLimit, 100);
  assert.equal(prop1.batch.moves.length, 1);
  assert.equal(prop1.batch.moves[0].uid, '90');

  // Override postnord.dk -> Kvitteringer: learns domain locally
  await s.approveSortBatch(prop1.batch.id, { overrides: { 90: 'Kvitteringer' } });
  const learned = s.status().learnedDomainFolders;
  assert.equal(learned['postnord.dk'].folder, 'Kvitteringer');

  // Subsequent classification uses learned preference locally
  const next = classifyFolderSuggestion(
    { from: 'PostNord <updates@postnord.dk>', subject: 'Generel besked', body: 'Hej' },
    [],
    learned,
  );
  assert.equal(next?.folder, 'Kvitteringer');
});

test('Email Sorter v8.16: proposeAgedCleanup creates approval batch moving >30d emails to ASTINUS/Behandlet', async () => {
  const store = new DurableState({ initial: {}, write: async () => {} });
  await store.initialize();
  const applyCalls = [];
  const s = new EmailAssistantService({
    state: store.state,
    save: () => store.save(),
    transact: (...a) => store.transact(...a),
    env: { JARVIS_IMAP_HOST: 'h', JARVIS_IMAP_USER: 'u', JARVIS_IMAP_PASSWORD: 'p', JARVIS_IMAP_ALLOW_SORT: 'yes' },
    searchOldUids: async ({ folder, olderThanDays }) => {
      assert.equal(folder, 'Nyhedsbreve');
      assert.equal(olderThanDays, 30);
      return { folder: 'Nyhedsbreve', path: 'INBOX.Nyhedsbreve', uids: ['12', '13'] };
    },
    applySort: async args => {
      applyCalls.push(args);
      return { moved: args.moves.length, failed: 0, results: args.moves.map(m => ({ uid: m.uid, folder: m.folder, ok: true })) };
    },
  });

  const prop = await s.proposeAgedCleanup({ folder: 'Nyhedsbreve', olderThanDays: 30 });
  assert.equal(prop.status, 'pending_approval');
  assert.equal(prop.batch.sourceMailbox, 'INBOX.Nyhedsbreve');
  assert.equal(prop.batch.moves.length, 2);
  assert.equal(prop.batch.moves[0].folder, 'ASTINUS/Behandlet');

  await s.approveSortBatch(prop.batch.id);
  assert.equal(applyCalls.length, 1);
  assert.equal(applyCalls[0].mailbox, 'INBOX.Nyhedsbreve');
});
