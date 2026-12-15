import test from 'node:test';
import assert from 'node:assert/strict';
import { computeKioskDisplayGeometry, renderEspHomeYaml, KIOSK_BOARD_PROFILES } from '../kiosk-controller.mjs';
import { parseBankCsv, analyzeFinanceRadar, buildCancellationDraft } from '../finance-radar.mjs';
import { extractDanishDates, extractNoticePeriod, scanDanishDocumentDeadlines } from '../danish-deadlines.mjs';
import { runDisasterRecoveryDrill, buildEmergencyRecoveryKit } from '../emergency-recovery.mjs';
import { isSafeLocalServiceUrl, LocalServiceHeartbeat } from '../service-heartbeat.mjs';

test('4" 480x320 kiosk recalculation produces pixel-safe non-overlapping LVGL geometry', () => {
  assert.ok(KIOSK_BOARD_PROFILES.some(b => b.id === 'generic-480x320'));
  const g480x320 = computeKioskDisplayGeometry(480, 320);
  assert.equal(g480x320.width, 480);
  assert.equal(g480x320.height, 320);
  assert.equal(g480x320.headerHeight, 36);
  assert.equal(g480x320.gridY, 40);
  assert.equal(g480x320.gridHeight, 242);
  assert.equal(g480x320.footerY, 284);
  assert.equal(g480x320.footerHeight, 36);
  assert.ok(g480x320.gridY + g480x320.gridHeight <= g480x320.footerY);
  assert.equal(g480x320.footerY + g480x320.footerHeight, 320);

  const yaml480x320 = renderEspHomeYaml({ board: 'generic-480x320', origin: 'http://192.168.1.10:8788' });
  assert.match(yaml480x320, /480x320/);
  assert.match(yaml480x320, /width: 480/);
  assert.match(yaml480x320, /y: 284/);
  assert.match(yaml480x320, /height: 242/);
  assert.match(yaml480x320, /model: ST7796/);
  assert.match(yaml480x320, /platform: xpt2046/);
  assert.match(yaml480x320, /cs_pin: GPIO10/);
  assert.match(yaml480x320, /cs_pin: GPIO17/);
  assert.doesNotMatch(yaml480x320, /id\(screen_backlight\)/);

  // Backwards compatibility for 480x480
  const g480 = computeKioskDisplayGeometry(480, 480);
  assert.equal(g480.headerHeight, 54);
  assert.equal(g480.footerY, 430);
});

test('Module 2 (Finance Radar): parses Danish bank CSV, detects silent price hikes & grocery budget', () => {
  const csv = [
    'Dato;Tekst;Beløb',
    '01.11.2026;Netflix.com;-119,00',
    '01.12.2026;Netflix.com;-149,00',
    '05.12.2026;Nemlig.com;-1.250,50',
    '10.12.2026;Rema 1000;-420,00',
    '12.12.2026;Løn;35.000,00',
  ].join('\n');
  const txns = parseBankCsv(csv);
  assert.equal(txns.length, 5);
  const report = analyzeFinanceRadar({ transactions: txns, monthlyGroceryBudgetDkk: 2000 });
  assert.equal(report.byCategory.Dagligvarer, 1670.5);
  assert.equal(report.groceryBudget.overBudget, false);
  assert.equal(report.priceHikes.length, 1);
  assert.equal(report.priceHikes[0].increaseDkk, 30);

  const draft = buildCancellationDraft({ merchant: 'Netflix', to: 'cancel@example.dk', customerRef: 'K-99' });
  assert.match(draft.subject, /Opsigelse.*Netflix/);
  assert.match(draft.body, /K-99/);
});

test('Module 3 (Danish Deadlines): extracts Danish dates, notice periods, and classifies bilsyn/kontrakt', () => {
  const dates = extractDanishDates('Frist: 15.01.2027 eller senest 20. marts 2027 (2027-04-01)');
  assert.deepEqual(dates, ['2027-01-15', '2027-03-20', '2027-04-01']);

  const notice = extractNoticePeriod('Aftalen kan opsiges med 30 dages varsel.');
  assert.equal(notice?.label, '30 dage');

  const scan = scanDanishDocumentDeadlines({
    title: 'Indkaldelse til periodisk bilsyn (e-Boks)',
    text: 'Dit køretøj skal synes senest 20.12.2026.',
    now: new Date('2026-12-14T12:00:00Z'),
  });
  assert.equal(scan.category, 'bilsyn');
  assert.equal(scan.deadlines.length, 1);
  assert.equal(scan.deadlines[0].dueDate, '2026-12-20');
  assert.equal(scan.deadlines[0].urgency, 'critical');
});

test('Module 5 (Emergency Recovery): runs restore drill and builds zero-secret Family Recovery Kit', async () => {
  const mockBackup = {
    listBackups: async () => [{ filename: 'astinus-2026-12-14.astbak' }],
    verifyBackup: async () => ({
      ok: true,
      files: [{ name: 'state.json' }, { name: 'encrypted-config.json' }, { name: 'password-vault.enc.json' }],
    }),
  };
  const drill = await runDisasterRecoveryDrill({ encryptedBackup: mockBackup });
  assert.equal(drill.ok, true);
  assert.equal(drill.includesPasswordVault, true);
  assert.equal(drill.fileCount, 3);

  const kit = buildEmergencyRecoveryKit({ lastDrill: drill, vaultEntryCount: 42 });
  assert.match(kit.markdown, /BESTÅET/);
  assert.match(kit.markdown, /42/);
  assert.match(kit.markdown, /INGEN adgangskoder/);
});

test('Module 6b (Service Heartbeat): enforces SSRF local-only guard and tracks uptime & failures', async () => {
  assert.equal(isSafeLocalServiceUrl('http://127.0.0.1:11434/api/tags'), true);
  assert.equal(isSafeLocalServiceUrl('http://192.168.1.50:8123/api/'), true);
  assert.equal(isSafeLocalServiceUrl('https://astinus.tail1234.ts.net'), true);
  assert.equal(isSafeLocalServiceUrl('https://example.com'), false);
  assert.equal(isSafeLocalServiceUrl('http://8.8.8.8'), false);

  const hb = new LocalServiceHeartbeat({
    fetchImpl: async url => {
      if (url.includes('11434')) return { status: 200 };
      throw new Error('ECONNREFUSED');
    },
  });
  const res = await hb.checkAll([
    { id: 'ollama', name: 'Ollama', url: 'http://127.0.0.1:11434/api/tags' },
    { id: 'ha', name: 'Home Assistant', url: 'http://192.168.1.50:8123/api/' },
    { id: 'evil', name: 'Public', url: 'https://example.com' },
  ]);
  assert.equal(res.total, 2); // public URL filtered out
  assert.equal(res.upCount, 1);
  assert.equal(res.downCount, 1);
  assert.equal(res.services.find(s => s.id === 'ha').consecutiveFailures, 1);
});

test('v8.18.0 HTTP routes: finance CSV, Danish deadlines scan/complete, recovery kit, and heartbeat', async () => {
  const { createV818ModuleRoutes } = await import('../routes/v818-modules.mjs');
  const state = { danishDeadlines: [], subscriptions: [] };
  let savedCount = 0;
  const handler = createV818ModuleRoutes({
    json: (res, status, data) => { res.status = status; res.data = data; },
    bodyJson: async req => req.body || {},
    state,
    save: async () => { savedCount += 1; },
    env: { HOSTNAME: 'astinus-test', OLLAMA_BASE_URL: 'http://127.0.0.1:11434' },
    fetchImpl: async () => ({ status: 200 }),
  });

  const call = async (method, path, body = null) => {
    const res = {};
    const handled = await handler({ method, body }, res, path);
    assert.equal(handled, true);
    return res;
  };

  // Module 2: CSV analyze + cancel draft
  const csvRes = await call('POST', '/api/finance/csv-analyze', {
    csv: 'Dato;Tekst;Beløb\n01.11.2026;Viaplay;-129,00\n01.12.2026;Viaplay;-159,00',
    monthlyGroceryBudgetDkk: 5000,
  });
  assert.equal(csvRes.status, 200);
  assert.equal(csvRes.data.report.priceHikes.length, 1);

  const cancelRes = await call('POST', '/api/finance/cancel-draft', { provider: 'Viaplay' });
  assert.equal(cancelRes.status, 200);
  assert.match(cancelRes.data.draft.subject, /Opsigelse.*Viaplay/i);

  // Module 3: Scan deadline + list + complete
  const scanRes = await call('POST', '/api/deadlines/scan', {
    title: 'Bilsyn',
    text: 'Indkaldelse til periodisk syn senest 15. juni 2027.',
  });
  assert.equal(scanRes.status, 200);
  assert.equal(scanRes.data.deadlines.length, 1);
  assert.equal(savedCount, 1);

  const id = scanRes.data.deadlines[0].id;
  const completeRes = await call('POST', `/api/deadlines/${encodeURIComponent(id)}/complete`);
  assert.equal(completeRes.status, 200);
  assert.equal(completeRes.data.deadline.status, 'completed');

  // Module 5: Recovery kit
  const kitRes = await call('GET', '/api/security/recovery/kit');
  assert.equal(kitRes.status, 200);
  assert.match(kitRes.data.kit.markdown, /astinus-test/);

  // Module 6b: Heartbeat
  const hbRes = await call('GET', '/api/ops/heartbeat');
  assert.equal(hbRes.status, 200);
  assert.equal(hbRes.data.heartbeat.upCount, 1);
});

