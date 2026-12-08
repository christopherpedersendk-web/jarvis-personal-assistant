import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncryptedConfigVault, encryptEnvelope, decryptEnvelope, validateCustomSortRule } from '../secret-vault.mjs';
import { EmailAssistantService, classifyFolderSuggestion } from '../email-client.mjs';

test('encryptEnvelope & decryptEnvelope enforce AES-256-GCM integrity, key validation, and seamless key rotation', () => {
  const keyA = 'master-encryption-key-alpha-0123456789';
  const keyB = 'master-encryption-key-beta-9876543210';
  const payload = { secret: 'sk-ant-super-secret-value', nested: { pass: 'imap-pass-99' } };

  const env = encryptEnvelope(payload, keyA);
  assert.equal(env.encrypted, true);
  assert.equal(env.alg, 'aes-256-gcm');
  assert.equal(env.kdf, 'scrypt');
  assert.equal(JSON.stringify(env).includes('sk-ant-super-secret-value'), false);
  assert.equal(JSON.stringify(env).includes('imap-pass-99'), false);

  // Decrypt with primary key
  const ok = decryptEnvelope(env, [keyA]);
  assert.deepEqual(ok.data, payload);
  assert.equal(ok.matchedKeyIndex, 0);

  // Wrong key fails closed
  assert.throws(() => decryptEnvelope(env, [keyB]), /Kunne ikke dekryptere/);

  // Tampered ciphertext fails GCM authentication
  const tampered = { ...env, ciphertext: env.ciphertext.slice(0, -2) + (env.ciphertext.endsWith('AA') ? 'BB' : 'AA') };
  assert.throws(() => decryptEnvelope(tampered, [keyA]), /Kunne ikke dekryptere/);

  // Rotation: new primary keyB + previous fallback keyA succeeds with matchedKeyIndex 1
  const rotated = decryptEnvelope(env, [keyB, keyA]);
  assert.deepEqual(rotated.data, payload);
  assert.equal(rotated.matchedKeyIndex, 1);
});

test('EncryptedConfigVault writes 0600 AES-256-GCM ciphertext only, preserves secrets on blank save, and never leaks secrets in publicSnapshot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'astinus-v77-vault-'));
  try {
    const filePath = join(dir, 'encrypted-config.json');
    const masterKey = 'vault-test-master-key-0123456789abcdef';
    const vault = new EncryptedConfigVault({ filePath, primaryKey: masterKey, keySource: 'ASTINUS_SECRETS_KEY' });
    await vault.load();

    await vault.update({
      llm: {
        anthropicApiKey: 'sk-ant-secret-token-xyz',
        geminiApiKey: 'AIza-secret-gemini-123',
        fastModel: 'gemini:gemini-2.5-flash',
        escalationModel: 'anthropic:claude-sonnet-4-6',
        usdToDkk: 7.2,
      },
      email: {
        personal: {
          imapHost: 'imap.eksempel.dk',
          imapUser: 'ejer@eksempel.dk',
          imapPassword: 'personal-imap-password-123',
          allowSort: true,
          dailySortHour: 19,
        },
        assistant: {
          imapHost: 'imap.astinus.dk',
          imapUser: 'astinus@eksempel.dk',
          imapPassword: 'assistant-imap-password-456',
          trustedSenders: 'ejer@eksempel.dk',
          autoRecipients: 'ejer@eksempel.dk',
          morningDigestTo: 'ejer@eksempel.dk',
        },
      },
      voice: {
        sttProvider: 'groq',
        groqApiKey: 'gsk_secret_groq_key_789',
      },
      calendar: {
        clientId: '123.apps.googleusercontent.com',
        clientSecret: 'gcal-secret-999',
        allowWrite: true,
      },
    });

    // Disk file must be 0600 and contain ZERO plaintext secrets
    const st = await stat(filePath);
    assert.equal(st.mode & 0o777, 0o600);
    const rawDisk = await readFile(filePath, 'utf8');
    for (const secret of [
      'sk-ant-secret-token-xyz',
      'AIza-secret-gemini-123',
      'personal-imap-password-123',
      'assistant-imap-password-456',
      'gsk_secret_groq_key_789',
      'gcal-secret-999',
    ]) {
      assert.equal(rawDisk.includes(secret), false, `secret ${secret} must NEVER appear plaintext on disk`);
    }

    // Blank secret string on update preserves previously stored secret
    await vault.update({ llm: { anthropicApiKey: '', fastModel: 'gemini:gemini-2.5-flash-lite' } });
    assert.equal(vault.toEnvOverrides().ANTHROPIC_API_KEY, 'sk-ant-secret-token-xyz');
    assert.equal(vault.toEnvOverrides().OPENAI_FAST_MODEL, 'gemini:gemini-2.5-flash-lite');

    // Public snapshot exposes only booleans, zero raw secrets
    const pub = vault.publicSnapshot({});
    assert.equal(pub.encryption.algorithm, 'aes-256-gcm');
    assert.equal(pub.encryption.persistedEncrypted, true);
    assert.equal(pub.llm.hasAnthropicKey, true);
    assert.equal(pub.llm.hasGeminiKey, true);
    assert.equal(pub.email.personal.hasImapPassword, true);
    assert.equal(pub.email.personal.allowSort, true);
    assert.equal(pub.voice.hasGroqKey, true);
    assert.equal(pub.calendar.allowWrite, true);
    assert.equal(JSON.stringify(pub).includes('sk-ant-secret-token-xyz'), false);
    assert.equal(JSON.stringify(pub).includes('personal-imap-password-123'), false);

    // Reloading into a fresh EncryptedConfigVault with rotated primary key re-encrypts seamlessly
    const newMasterKey = 'vault-rotated-master-key-fedcba9876543210';
    const reloaded = new EncryptedConfigVault({ filePath, primaryKey: newMasterKey, fallbackKeys: [masterKey] });
    await reloaded.load();
    assert.equal(reloaded.toEnvOverrides().ANTHROPIC_API_KEY, 'sk-ant-secret-token-xyz');

    // Now decrypting with only the new key works (auto-migrated on load)
    const afterRotate = new EncryptedConfigVault({ filePath, primaryKey: newMasterKey });
    await afterRotate.load();
    assert.equal(afterRotate.toEnvOverrides().GROQ_API_KEY, 'gsk_secret_groq_key_789');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Custom email batch-sort rules reject Trash/Spam folders and route matching emails cleanly in EmailAssistantService', async () => {
  for (const forbidden of ['Trash', 'Papirkurv', 'Deleted Items', 'Spam', 'Junk', '../Trash']) {
    assert.throws(() => validateCustomSortRule({ match: '@test.dk', folder: forbidden }), /Trash|Papirkurv|ugyldige/i);
  }
  const rule = validateCustomSortRule({ match: '@aula.dk', folder: 'Skole', label: 'Aula & Skole' });
  assert.equal(rule.folder, 'Skole');

  const hit = classifyFolderSuggestion({ from: 'no-reply@aula.dk', subject: 'Ugebrev 4B', body: 'Hej forældre' }, [rule]);
  assert.equal(hit.folder, 'Skole');

  const state = {};
  let appliedArgs = null;
  const emailSvc = new EmailAssistantService({
    state,
    env: {
      JARVIS_IMAP_HOST: 'imap.hjem.dk',
      JARVIS_IMAP_USER: 'ejer@hjem.dk',
      JARVIS_IMAP_PASSWORD: 'pw',
      JARVIS_IMAP_ALLOW_SORT: 'yes',
    },
    getCustomSortRules: () => [rule],
    fetchMessages: async () => [
      { uid: '77', from: 'no-reply@aula.dk', subject: 'Forældremøde torsdag', body: 'Velkommen' },
    ],
    applySort: async args => {
      appliedArgs = args;
      return { moved: args.moves.length, results: [] };
    },
  });

  const proposal = await emailSvc.proposeBatchSort({ account: 'personal' });
  assert.equal(proposal.status, 'pending_approval');
  assert.equal(proposal.batch.moves.length, 1);
  assert.equal(proposal.batch.moves[0].folder, 'Skole');

  const approved = await emailSvc.approveSortBatch(proposal.batch.id);
  assert.equal(approved.ok, true);
  assert.deepEqual(appliedArgs.extraAllowedFolders, ['Skole']);
});

test('Unified Web Config Center card is present in index.html and wired in view-agents.js', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const agentsJs = await readFile(new URL('../public/view-agents.js', import.meta.url), 'utf8');
  for (const id of [
    'config-center-card',
    'config-vault-pill',
    'cfg-llm-form',
    'cfg-email-form',
    'cfg-email-rule-form',
    'cfg-voice-cal-form',
    'cfg-siri-rotate-btn',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id} in index.html`);
  }
  assert.match(agentsJs, /\/api\/config\/center/);
  assert.match(agentsJs, /\/api\/config\/center\/siri-token/);
  assert.match(agentsJs, /\/api\/config\/center\/email-rules/);
});
