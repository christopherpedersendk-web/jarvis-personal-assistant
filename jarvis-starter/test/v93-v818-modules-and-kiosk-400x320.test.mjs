import test from 'node:test';
import assert from 'node:assert/strict';
import { computeKioskDisplayGeometry, renderEspHomeYaml, KIOSK_BOARD_PROFILES } from '../kiosk-controller.mjs';
import { parseBankCsv, analyzeFinanceRadar, buildCancellationDraft } from '../finance-radar.mjs';
import { extractDanishDates, extractNoticePeriod, scanDanishDocumentDeadlines } from '../danish-deadlines.mjs';
import { runDisasterRecoveryDrill, buildEmergencyRecoveryKit } from '../emergency-recovery.mjs';
import { isSafeLocalServiceUrl, LocalServiceHeartbeat } from '../service-heartbeat.mjs';

test('4" 400x320 kiosk recalculation produces pixel-safe non-overlapping LVGL geometry', () => {
  assert.ok(KIOSK_BOARD_PROFILES.some(b => b.id === 'generic-400x320'));
  const g400 = computeKioskDisplayGeometry(400, 320);
  assert.equal(g400.width, 400);
  assert.equal(g400.height, 320);
  assert.equal(g400.headerHeight, 36);
  assert.equal(g400.gridY, 40);
  assert.equal(g400.gridHeight, 242);
  assert.equal(g400.footerY, 284);
  assert.equal(g400.footerHeight, 36);
  assert.ok(g400.gridY + g400.gridHeight <= g400.footerY);
  assert.equal(g400.footerY + g400.footerHeight, 320);

  const yaml400 = renderEspHomeYaml({ board: 'generic-400x320', origin: 'http://192.168.1.10:8788' });
  assert.match(yaml400, /400x320/);
  assert.match(yaml400, /width: 400/);
  assert.match(yaml400, /y: 284/);
  assert.match(yaml400, /height: 242/);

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
