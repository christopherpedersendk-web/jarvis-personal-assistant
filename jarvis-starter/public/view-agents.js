// View 4: Agents & Settings (Agenter & Indstillinger)
// Exports window.JarvisHealth (updater & health pure helpers),
// window.JarvisSettings (per-field compare-and-set drafts & secret safety),
// and window.JarvisAgentsView (12-card Feature & Agent Overview + OpenClaw + Kill-Switch).
(() => {
  const JarvisHealth = Object.freeze({
    presentation(health = {}) {
      const discord = ({
        disabled: 'Slået fra', connecting: 'Forbinder', reconnecting: 'Genopretter forbindelse',
        connected: 'Forbundet', error: 'Forbindelsesfejl',
      })[health.discord?.status] || 'Ikke verificeret';
      const backupResult = health.backup?.result;
      const knownBackupFailure = ['exit-code', 'timeout', 'signal', 'core-dump', 'failed'].includes(backupResult);
      const backup = backupResult === 'success' && health.backup?.lastFinished
        ? 'Seneste kørsel afsluttet uden fejl'
        : knownBackupFailure ? 'Seneste observerede kørsel fejlede' : 'Ikke verificeret';
      const warnings = [];
      if (health.storage?.ready === false) warnings.push(health.storage.reason || 'Lageret er ikke klar til at gemme.');
      if (knownBackupFailure) warnings.push('Den seneste observerede backupkørsel fejlede.');
      if (health.discord?.status === 'error' || health.discord?.dedupeStatus === 'error') warnings.push('Discord kræver kontrol.');
      if (health.discord?.unknownMessageCount > 0 || health.discord?.ingressGap?.status === 'requires_review') {
        warnings.push('Discord har uafklarede beskeder eller et hul i modtagelsen.');
      }
      return {
        discord,
        backup,
        storage: health.storage?.ready === true ? 'Klar' : health.storage?.ready === false ? 'Ikke klar' : 'Ikke verificeret',
        warnings,
      };
    },
    updatePresentation(updates) {
      if (!updates) {
        return {
          text: 'Opdateringsstatus er endnu ikke verificeret.',
          canCheck: false, canStage: false, canApprove: false,
          tested: false, alreadyApproved: false, target: null,
        };
      }
      const staged = updates.staged;
      const available = updates.available;
      const dated = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
      const validRelease = value => /^v\d+\.\d+\.\d+$/.test(value?.version || '') && /^[0-9a-f]{40}$/.test(value?.sha || '');
      const busy = updates.checkOperation?.status === 'running' || updates.stageOperation?.status === 'running';
      const interrupted = updates.busy && (
        (updates.checkOperation?.status === 'running' && !updates.busy.check)
        || (updates.stageOperation?.status === 'running' && !updates.busy.stage)
      );
      const uncertain = updates.publicationUnknown === true;
      const storageReady = updates.storage?.ready === true && !uncertain;
      const stageUnknown = updates.stageOperation?.status === 'unknown';
      const tested = validRelease(staged) && staged.testedSha === staged.sha && staged.packageVersion === staged.version.slice(1)
        && Number.isSafeInteger(staged.schemaVersion) && staged.schemaVersion >= 0
        && Number.isSafeInteger(staged.readableFrom) && staged.readableFrom >= 0 && staged.readableFrom <= staged.schemaVersion
        && staged.version === available?.version && staged.sha === available?.sha && dated(staged.testedAt) && !stageUnknown;
      const approved = storageReady && tested && updates.approved?.version === staged.version && updates.approved?.sha === staged.sha
        && updates.approved?.testedSha === staged.sha && updates.approved?.packageVersion === staged.packageVersion
        && updates.approved?.testedAt === staged.testedAt && dated(updates.approved?.approvedAt);
      const notes = [
        `Installeret: ${updates.currentVersion || 'ukendt'}`,
        `Tilgængelig: ${validRelease(available) ? `${available.version} (${available.sha.slice(0, 7)})` : 'ingen'}`,
        `Testet: ${tested ? `${staged.version} (${staged.testedSha.slice(0, 7)})` : 'intet verificeret grundlag'}`,
      ];
      if (tested) {
        notes.push(`Testtidspunkt: ${new Intl.DateTimeFormat('da-DK', {
          timeZone: 'Europe/Copenhagen', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
        }).format(new Date(staged.testedAt))} (dansk tid)`);
      }
      if (uncertain) notes.push('Gemningens udfald er ukendt. Nye handlinger er låst.');
      else if (!storageReady) notes.push('Opdateringslageret er ikke verificeret klar.');
      else if (stageUnknown) notes.push('Afbrudt tests udfald er ukendt. Ingen automatisk gentagelse.');
      else notes.push(`Godkendt: ${approved ? `${staged.version}` : 'ingen'}`);
      if (interrupted) notes.push('Seneste journalføring er ikke afsluttet.');
      else if (busy) notes.push(updates.stageOperation?.status === 'running' ? 'Hentning og test kører.' : 'Versionskontrol kører.');
      if (!updates.configured) notes.push('GitHub deploy key ikke konfigureret.');
      if (updates.error) notes.push(String(updates.error).slice(0, 300));
      const ready = updates.configured === true && storageReady && !busy;
      return {
        text: notes.join(' · '),
        canCheck: ready,
        canStage: ready && validRelease(available) && !stageUnknown,
        canApprove: ready && tested && !approved,
        configured: updates.configured === true,
        tested,
        alreadyApproved: approved,
        message: notes.join(' · '),
        currentVersion: updates.currentVersion || 'Ukendt',
        availableVersion: validRelease(available) ? available.version : null,
        testedVersion: tested ? staged.version : null,
        testedAt: tested ? staged.testedAt : null,
        approvedVersion: approved ? staged.version : null,
        target: tested ? { version: staged.version, sha: staged.sha, testedAt: staged.testedAt } : null,
      };
    },
    updates(snapshot) {
      return JarvisHealth.updatePresentation(snapshot);
    },
  });

  const JarvisSettings = (() => {
    const definitions = Object.freeze({
      system: {
        path: '/api/settings', form: 'settings-form', status: 'settings-draft-status', submit: 'settings-submit', reload: 'settings-reload',
        fields: {
          maxRunsPerDay: ['max-runs', 'number', 'Daglig kørselsgrænse'],
          remindersEnabled: ['reminders-enabled', 'checkbox', 'Lokale påmindelser'],
          discordAlertsEnabled: ['discord-alerts-enabled', 'checkbox', 'Discord-advarsler'],
          httpsUrl: ['https-url', 'text', 'HTTPS-adresse'],
          pushUser: ['push-user', 'secret', 'Pushover User Key'],
          pushToken: ['push-token', 'secret', 'Pushover App Token'],
        },
      },
      discord: {
        path: '/api/discord/settings', form: 'discord-form', status: 'discord-draft-status', submit: 'discord-submit', reload: 'discord-reload',
        fields: {
          enabled: ['discord-enabled', 'checkbox', 'Discord aktiv'],
          userId: ['discord-user-id', 'text', 'Dit Discord User ID'],
          guildId: ['discord-guild-id', 'text', 'Discord Server ID'],
          reportChannelId: ['discord-report-channel-id', 'text', 'Rapportkanal ID'],
          token: ['discord-token', 'secret', 'Discord Bot Token'],
        },
      },
      proactive: {
        path: '/api/proactive/settings', readPath: '/api/proactive', snapshotKey: 'settings', form: 'proactive-form',
        status: 'proactive-draft-status', submit: 'proactive-submit', reload: 'proactive-reload',
        fields: {
          dailyEnabled: ['proactive-daily', 'checkbox', 'Daglig briefing'],
          weeklyEnabled: ['proactive-weekly', 'checkbox', 'Ugentlig opsamling'],
          discordEnabled: ['proactive-discord', 'checkbox', 'Discord-levering'],
          dailyTime: ['proactive-daily-time', 'time', 'Dagligt tidspunkt'],
          weeklyTime: ['proactive-weekly-time', 'time', 'Ugentligt tidspunkt'],
          quietStart: ['proactive-quiet-start', 'time', 'Stilletid fra'],
          quietEnd: ['proactive-quiet-end', 'time', 'Stilletid til'],
        },
      },
    });

    const secretPattern = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,})\b|\b(?:api[_ -]?key|password|adgangskode|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret)\s*["']?\s*[=:]\s*["']?[^\s,"'}]+/iu;
    const digest = value => (value && typeof value === 'object' && typeof value.digest === 'string' ? value.digest : null);

    function sensitive(value, owner = '') {
      const text = String(value);
      if (secretPattern.test(text) || (owner.length >= 6 && text.includes(owner))) return true;
      try { const url = new URL(text); return Boolean(url.username || url.password); } catch { return false; }
    }

    function validate(field, raw, type) {
      if (type === 'checkbox') return raw === true;
      if (typeof raw !== 'string') throw new Error('Et indstillingsfelt har et ugyldigt format.');
      const value = raw.trim();
      if (type === 'secret') {
        if (!value || value.length > (field === 'token' ? 300 : 200)) {
          throw new Error('Indtast en gyldig nøgle, eller lad feltet være tomt for at beholde den gemte nøgle.');
        }
        return value;
      }
      if (field === 'maxRunsPerDay') {
        const number = Number(value);
        if (!value || !Number.isInteger(number) || number < 1 || number > 100) {
          throw new Error('Daglig grænse skal være et helt tal mellem 1 og 100.');
        }
        return number;
      }
      if (type === 'time' && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
        throw new Error('Tidspunktet skal være HH:MM i Europe/Copenhagen.');
      }
      if (field === 'httpsUrl' && value) {
        let url;
        try { url = new URL(value); } catch { throw new Error('HTTPS-adressen er ugyldig.'); }
        if (url.protocol !== 'https:' || url.username || url.password || value.length > 500) {
          throw new Error('Brug en HTTPS-adresse uden brugernavn eller adgangskode.');
        }
      }
      if (['userId', 'guildId', 'reportChannelId'].includes(field) && value && !/^\d{15,22}$/.test(value)) {
        throw new Error('Discord-ID skal være 15–22 cifre.');
      }
      if (value.length > 500 || sensitive(value)) {
        throw new Error('Et almindeligt indstillingsfelt er for langt eller indeholder følsomme oplysninger.');
      }
      return value;
    }

    function attach({ document, api, getToken, storage, confirm = msg => globalThis.confirm(msg) }) {
      const byId = id => document.getElementById(id);
      let storageAccessible = true;
      if (storage === undefined) {
        try { storage = globalThis.sessionStorage; } catch { storageAccessible = false; }
      }

      function group(kind) {
        const config = definitions[kind];
        const form = byId(config.form);
        const status = byId(config.status);
        const submit = byId(config.submit);
        const reload = byId(config.reload);
        if (!form || !status || !submit || !reload) {
          return Object.freeze({ refresh: async () => {}, save: async () => {}, reset: () => {}, form });
        }

        const fieldMap = Object.fromEntries(
          Object.entries(config.fields).map(([name, [id, type, label]]) => [name, { node: byId(id), type, label }]),
        );
        const draftKey = `jarvis:v5:settings-draft:${kind}`;
        let owner = getToken();
        let generation = 0;
        let request = 0;
        let latest = null;
        let loaded = false;
        let saving = false;
        let storageReady = storageAccessible;
        let lastError = '';
        let lastSuccess = '';
        let basis = {};
        let dirty = new Set();
        let conflicts = new Set();
        let deferred = new Set();
        const edits = Object.fromEntries(Object.keys(fieldMap).map(name => [name, 0]));

        const raw = name => (fieldMap[name].type === 'checkbox' ? fieldMap[name].node.checked : fieldMap[name].node.value);
        const publicValue = (name, snapshot) => (fieldMap[name].type === 'checkbox'
          ? snapshot[name] === true
          : String(snapshot[name] ?? ''));
        const same = (name, left, right) => (fieldMap[name].type === 'checkbox'
          ? left === right
          : String(left ?? '').trim() === String(right ?? '').trim());
        const put = (name, value) => {
          if (fieldMap[name].type === 'checkbox') fieldMap[name].node.checked = value === true;
          else fieldMap[name].node.value = String(value ?? '');
        };
        const nonSecretUnsafe = name => fieldMap[name].type !== 'secret' && sensitive(raw(name), owner || '');
        const safeError = error => {
          let msg = String(error?.message || 'Ukendt fejl');
          for (const value of [owner, ...Object.keys(fieldMap).filter(n => fieldMap[n].type === 'secret').map(raw)]) {
            if (typeof value === 'string' && value.trim()) msg = msg.split(value.trim()).join('[hemmelighed skjult]');
          }
          return msg.replace(new RegExp(secretPattern.source, 'giu'), '[hemmelighed skjult]').slice(0, 700);
        };

        function persist() {
          const values = {};
          const savedBasis = {};
          for (const name of dirty) {
            if (fieldMap[name].type !== 'secret' && !nonSecretUnsafe(name)) {
              values[name] = raw(name);
              if (basis[name]) savedBasis[name] = { ...basis[name] };
            }
          }
          try {
            if (!owner || !Object.keys(values).length) storage?.removeItem(draftKey);
            else if (storage) storage.setItem(draftKey, JSON.stringify({ values, basis: savedBasis }));
            else throw new Error('Browser storage unavailable');
            storageReady = storageAccessible;
          } catch {
            storageReady = false;
          }
        }

        function message(text = '') {
          const scopeFields = Object.keys(fieldMap);
          const scopeDirty = [...dirty];
          const scopeConflicts = [...conflicts];
          const secrets = scopeFields.filter(name => fieldMap[name].type === 'secret' && String(raw(name)).trim());
          const blocked = scopeFields.some(nonSecretUnsafe);
          const missingBasis = scopeDirty.some(name => typeof basis[name]?.hash !== 'string');
          const conflictText = scopeConflicts.length
            ? `Ændret et andet sted: ${scopeConflicts.map(n => fieldMap[n].label).join(', ')}. Gennemgå før gemning.`
            : '';
          const next = [
            text || lastError || conflictText || lastSuccess || (scopeDirty.length ? 'Ugemte ændringer.' : ''),
            deferred.size ? 'Et fokuseret felt har nye serverværdier.' : '',
            !loaded || missingBasis ? 'Hent indstillingerne, før du gemmer.' : '',
            secrets.length ? 'Nye nøgler gemmes aldrig i browserlageret.' : '',
            blocked ? 'Fjern følsomme oplysninger fra almindelige felter.' : '',
            !storageReady && dirty.size ? 'Browseren afviser kladdelagring.' : '',
          ].filter(Boolean).join(' ');
          if (status.textContent !== next) status.textContent = next;
          status.classList.toggle('text-error', Boolean(lastError || scopeConflicts.length || blocked));
          submit.disabled = saving || !loaded || missingBasis || scopeConflicts.length > 0 || blocked;
          reload.disabled = saving;
        }

        function mark(name) {
          edits[name]++;
          lastSuccess = '';
          if (fieldMap[name].type === 'secret') {
            if (String(raw(name)).trim()) dirty.add(name);
            else { dirty.delete(name); conflicts.delete(name); }
          } else if (latest && same(name, raw(name), publicValue(name, latest)) && conflicts.has(name)) {
            dirty.delete(name);
            conflicts.delete(name);
            basis[name] = { value: publicValue(name, latest), hash: digest(latest.basis?.[name]) };
          } else if (basis[name] && same(name, raw(name), basis[name].value) && !conflicts.has(name)) {
            dirty.delete(name);
          } else {
            dirty.add(name);
          }
          deferred.delete(name);
          persist();
          message();
        }

        function renderStatus(snapshot) {
          if (kind === 'system') {
            const elStatus = byId('settings-status');
            if (elStatus) elStatus.textContent = `Pushover: ${snapshot.pushConfigured ? 'konfigureret' : 'mangler nøgler'}`;
          } else if (kind === 'discord') {
            const names = { disabled: 'Deaktiveret', connecting: 'Forbinder', reconnecting: 'Genopretter', connected: 'Forbundet', paused: 'Pauset', error: 'Fejl' };
            const elStatus = byId('discord-status');
            if (elStatus) {
              elStatus.textContent = `Status: ${names[snapshot.status] || 'Ukendt'} · Token: ${snapshot.hasToken ? 'gemt' : 'mangler'}${snapshot.lastError ? ` · ${snapshot.lastError}` : ''}`;
            }
          } else {
            const elStatus = byId('proactive-status');
            if (elStatus) elStatus.textContent = 'Tider følger dansk tid (Europe/Copenhagen).';
          }
        }

        function apply(snapshot, acknowledged = new Set()) {
          if (!snapshot || typeof snapshot !== 'object' || !snapshot.basis || typeof snapshot.basis !== 'object') {
            throw new Error('Serveren mangler et revisionsgrundlag for indstillingerne.');
          }
          latest = snapshot;
          loaded = Object.keys(fieldMap).every(name => Boolean(digest(snapshot.basis[name])));
          renderStatus(snapshot);
          for (const [name, field] of Object.entries(fieldMap)) {
            const next = { hash: digest(snapshot.basis[name]), ...(field.type === 'secret' ? {} : { value: publicValue(name, snapshot) }) };
            if (acknowledged.has(name)) { basis[name] = next; conflicts.delete(name); }
            if (field.type === 'secret') {
              if (dirty.has(name) && basis[name]?.hash && basis[name].hash !== next.hash) conflicts.add(name);
              else if (!dirty.has(name) || !basis[name]) basis[name] = next;
              continue;
            }
            if (dirty.has(name)) {
              if (!basis[name]) basis[name] = next;
              else if (same(name, raw(name), next.value)) { basis[name] = next; dirty.delete(name); conflicts.delete(name); }
              else if (basis[name].hash !== next.hash) conflicts.add(name);
            } else if (document.activeElement === field.node && !same(name, raw(name), next.value) && basis[name]) {
              deferred.add(name);
            } else {
              put(name, next.value);
              basis[name] = next;
              conflicts.delete(name);
              deferred.delete(name);
            }
          }
          persist();
          message();
        }

        function reset() {
          generation++;
          request++;
          dirty = new Set();
          conflicts = new Set();
          deferred = new Set();
          basis = {};
          latest = null;
          loaded = false;
          saving = false;
          lastError = '';
          lastSuccess = '';
          for (const [name, field] of Object.entries(fieldMap)) put(name, field.type === 'checkbox' ? false : '');
          try { storage?.removeItem(draftKey); } catch { /* ignore */ }
          message();
        }

        async function refresh() {
          if (!getToken()) return;
          if (owner !== getToken()) { reset(); owner = getToken(); }
          if (saving) return;
          const read = ++request;
          const scope = generation;
          const currentOwner = getToken();
          try {
            const response = await api(config.readPath || config.path);
            const snapshot = config.snapshotKey ? response?.[config.snapshotKey] : response;
            if (read !== request || scope !== generation || currentOwner !== getToken()) return;
            apply(snapshot);
          } catch (error) {
            if (read === request && scope === generation && currentOwner === getToken()) {
              lastError = `Indstillinger kunne ikke hentes: ${safeError(error)}`;
              message();
            }
          }
        }

        async function save(event) {
          event.preventDefault();
          if (saving) return;
          const currentOwner = getToken();
          const scope = generation;
          try {
            if (!currentOwner || !loaded) throw new Error('Hent et verificeret indstillingsgrundlag før gemning.');
            for (const [name, field] of Object.entries(fieldMap)) {
              if (field.type === 'secret') {
                if (String(raw(name)).trim()) dirty.add(name); else dirty.delete(name);
              } else if (!basis[name] || !same(name, raw(name), basis[name].value)) {
                dirty.add(name);
              }
            }
            if (conflicts.size) throw new Error('Et eller flere felter er ændret et andet sted. Genindlæs først.');
            const patch = {};
            const expectedBasis = {};
            const submitted = {};
            const versions = {};
            for (const name of dirty) {
              if (nonSecretUnsafe(name)) throw new Error('Fjern følsomme oplysninger fra almindelige felter.');
              if (!basis[name]?.hash) throw new Error('Et ændret felt mangler revisionsgrundlag.');
              patch[name] = validate(name, raw(name), fieldMap[name].type);
              expectedBasis[name] = { digest: basis[name].hash };
              submitted[name] = raw(name);
              versions[name] = edits[name];
            }
            if (!Object.keys(patch).length) {
              lastError = '';
              lastSuccess = 'Ingen ændrede felter.';
              message();
              return;
            }
            saving = true;
            request++;
            lastError = '';
            lastSuccess = '';
            message('Gemmer ændrede felter …');
            const result = await api(config.path, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ patch, expectedBasis }),
            });
            if (scope !== generation || currentOwner !== getToken()) return;
            if (!result?.ok || !result.settings?.basis) throw new Error('Serverens svar bekræfter ikke de gemte værdier.');
            for (const name of Object.keys(patch)) {
              if (versions[name] === edits[name] && raw(name) === submitted[name]) {
                dirty.delete(name);
                if (fieldMap[name].type === 'secret') put(name, '');
              } else if (fieldMap[name].type !== 'secret' || String(raw(name)).trim()) {
                dirty.add(name);
              }
            }
            lastSuccess = 'Gemt. Blanke nøglefelter bevarer gemte nøgler.';
            apply(result.settings, new Set(Object.keys(patch)));
          } catch (error) {
            if (scope === generation && currentOwner === getToken()) {
              lastError = `Gemning kunne ikke bekræftes: ${safeError(error)}`;
              persist();
              message();
            }
          } finally {
            if (scope === generation && currentOwner === getToken()) {
              saving = false;
              message();
            }
          }
        }

        for (const [name, field] of Object.entries(fieldMap)) {
          field.node.addEventListener('input', () => mark(name));
          field.node.addEventListener('change', () => mark(name));
          field.node.addEventListener('blur', () => {
            if (deferred.has(name) && !dirty.has(name) && latest) {
              put(name, publicValue(name, latest));
              basis[name] = { value: publicValue(name, latest), hash: digest(latest.basis[name]) };
              deferred.delete(name);
              message();
            }
          });
        }

        form.addEventListener('submit', save);
        reload.addEventListener('click', async () => {
          if ((dirty.size || Object.keys(fieldMap).some(n => fieldMap[n].type === 'secret' && raw(n)))
            && !confirm('Kassér ugemte ændringer og hent gemte værdier?')) return;
          reset();
          owner = getToken();
          await refresh();
        });

        for (const id of ['logout', 'logout-settings']) {
          byId(id)?.addEventListener('click', () => { reset(); owner = ''; });
        }

        try {
          const saved = owner && storage?.getItem(draftKey);
          if (saved && saved.length <= 15_000) {
            const data = JSON.parse(saved);
            if (data?.values && typeof data.values === 'object') {
              for (const [name, value] of Object.entries(data.values)) {
                if (!Object.hasOwn(fieldMap, name) || fieldMap[name].type === 'secret' || sensitive(value, owner || '')
                  || !['boolean', 'string'].includes(typeof value) || String(value).length > 500) continue;
                put(name, value);
                dirty.add(name);
                const base = data.basis?.[name];
                if (base && typeof base.hash === 'string' && base.hash.length <= 200 && !sensitive(base.value, owner || '')) {
                  basis[name] = { value: base.value, hash: base.hash };
                }
              }
              if (dirty.size) lastSuccess = 'Ikke-hemmelig kladde gendannet.';
            }
          } else if (!owner) {
            storage?.removeItem(draftKey);
          }
        } catch {
          storageReady = false;
        }

        message();
        return Object.freeze({ refresh, save, reset, form });
      }

      const system = group('system');
      const discord = group('discord');
      const proactive = group('proactive');
      return Object.freeze({
        refresh: () => Promise.all([system.refresh(), discord.refresh(), proactive.refresh()]),
        refreshProactive: () => proactive.refresh(),
        saveProactive: event => proactive.save(event),
        saveSystem: event => system.save(event),
        saveDiscord: event => discord.save(event),
      });
    }

    return Object.freeze({ definitions, sensitive, validate, attach });
  })();

  globalThis.JarvisHealth = JarvisHealth;
  globalThis.JarvisSettings = JarvisSettings;

  if (typeof document === 'undefined') return;

  function mount({ navigate, onStopVoice }) {
    const { api, toast, el, pill, getToken } = globalThis.JarvisApi;
    const byId = id => document.getElementById(id);

    const settingsDrafts = JarvisSettings.attach({ document, api, getToken });
    let latestUpdates = null;
    let updateBusy = false;
    let controlBusy = false;

    function agentCard({ title, level, badge, metric, actionLabel, onAction }) {
      return el('article', { className: 'agent-card' },
        el('div', { className: 'stack-sm' },
          el('div', { className: 'card-head' },
            el('strong', { text: title }),
            pill(level, badge),
          ),
          el('p', { className: 'muted small-text', text: metric }),
        ),
        actionLabel && onAction
          ? el('div', { className: 'row-actions' },
            el('button', { type: 'button', className: 'secondary compact-btn', text: actionLabel, onClick: onAction }),
          )
          : null,
      );
    }

    function renderUpdatesUI(updates) {
      latestUpdates = updates;
      const p = JarvisHealth.updatePresentation(updates);
      const statusEl = byId('update-status');
      const checkBtn = byId('update-check');
      const stageBtn = byId('update-stage');
      const approveBtn = byId('update-approve');
      if (statusEl) statusEl.textContent = p.text;
      if (checkBtn) checkBtn.disabled = updateBusy || !p.canCheck;
      if (stageBtn) {
        stageBtn.disabled = updateBusy || !p.canStage;
        stageBtn.textContent = p.availableVersion ? `Hent og test ${p.availableVersion}` : 'Hent og test';
      }
      if (approveBtn) {
        approveBtn.disabled = updateBusy || !p.canApprove;
        approveBtn.hidden = !p.canApprove;
        approveBtn.textContent = p.testedVersion ? `Godkend testet ${p.testedVersion}` : 'Godkend testet version';
      }
    }

    async function runUpdateAction(action) {
      if (updateBusy || !getToken()) return;
      const p = JarvisHealth.updatePresentation(latestUpdates);
      let body = { action };
      if (action === 'stage') {
        if (!p.canStage || !latestUpdates?.available) return;
        body = { action, version: latestUpdates.available.version, expectedSha: latestUpdates.available.sha };
      } else if (action === 'approve') {
        if (!p.canApprove || !p.target) return;
        if (typeof globalThis.confirm === 'function'
          && !globalThis.confirm(`Godkend testet opdatering ${p.target.version} (${p.target.sha})?`)) return;
        body = { action, version: p.target.version, expectedSha: p.target.sha, expectedTestedAt: p.target.testedAt };
      } else if (action === 'check' && !p.canCheck) {
        return;
      }
      updateBusy = true;
      renderUpdatesUI(latestUpdates);
      try {
        const result = await api('/api/updates/action', { method: 'POST', body: JSON.stringify(body) });
        const nextSnapshot = result?.updates || result;
        if (nextSnapshot && typeof nextSnapshot === 'object') renderUpdatesUI(nextSnapshot);
        else renderUpdatesUI(await api('/api/updates'));
        toast('Opdateringshandling gennemført.');
      } catch (error) {
        toast(error.message);
      } finally {
        updateBusy = false;
        renderUpdatesUI(latestUpdates);
      }
    }

    byId('update-check')?.addEventListener('click', () => runUpdateAction('check'));
    byId('update-stage')?.addEventListener('click', () => runUpdateAction('stage'));
    byId('update-approve')?.addEventListener('click', () => runUpdateAction('approve'));

    function renderAssistantControl(data) {
      const status = byId('assistant-control-status');
      const stopBtn = byId('assistant-control-stop');
      const resumeBtn = byId('assistant-control-resume');
      if (!data || !status) return;
      status.textContent = `${data.stopped ? 'Stoppet' : 'Aktiv'} · ${data.calls}/${data.limits?.callsPerDay || '—'} API-kald · Stemme: ${data.voice?.active || 0} aktive (${data.voice?.reservedSecondsToday || 0}/${data.voice?.secondsPerDay || '—'}s i dag)`;
      if (stopBtn) stopBtn.disabled = Boolean(data.stopped);
      if (resumeBtn) resumeBtn.disabled = !data.stopped;
    }

    async function loadAssistantControl(stopped) {
      if ((controlBusy && stopped !== true) || !getToken()) return;
      controlBusy = true;
      try {
        const data = await api('/api/assistant/control', stopped === undefined ? {} : {
          method: 'POST',
          body: JSON.stringify({ stopped }),
        });
        if (stopped === true && typeof onStopVoice === 'function') onStopVoice();
        renderAssistantControl(data);
        if (stopped !== undefined) toast(stopped ? 'Alt er stoppet.' : 'ASTINUS er genoptaget.');
      } catch (error) {
        toast(error.message);
      } finally {
        controlBusy = false;
      }
    }

    byId('assistant-control-refresh')?.addEventListener('click', () => loadAssistantControl());
    byId('assistant-control-stop')?.addEventListener('click', () => loadAssistantControl(true));
    byId('assistant-control-resume')?.addEventListener('click', () => loadAssistantControl(false));

    byId('push-test')?.addEventListener('click', async () => {
      try {
        await api('/api/notifications/test', { method: 'POST', body: '{}' });
        toast('Test-notifikation sendt.');
      } catch (error) {
        toast(error.message);
      }
    });

    async function refreshOpenClawSkills() {
      const list = byId('openclaw-skills-list');
      if (!list || !getToken()) return null;
      try {
        const data = await api('/api/openclaw/skills');
        const skills = data.skills || [];
        list.replaceChildren();
        if (!skills.length) {
          list.append(el('p', { className: 'muted small-text', text: 'Ingen OpenClaw skills registreret.' }));
          return skills;
        }
        for (const skill of skills) {
          list.append(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('strong', { text: `${skill.skillId} (${skill.callsLastHour}/${skill.maxCallsPerHour} t)` }),
              el('span', { className: 'muted small-text', text: skill.description || '' }),
            ),
            el('button', {
              type: 'button',
              className: `${skill.enabled ? 'primary' : 'secondary'} compact-btn`,
              text: skill.enabled ? 'Aktiv' : 'Deaktiveret',
              'aria-pressed': String(Boolean(skill.enabled)),
              onClick: async () => {
                try {
                  await api(`/api/openclaw/skills/${encodeURIComponent(skill.skillId)}`, {
                    method: 'POST',
                    body: JSON.stringify({ enabled: !skill.enabled }),
                  });
                  await refreshOpenClawSkills();
                } catch (error) { toast(error.message); }
              },
            }),
          ));
        }
        return skills;
      } catch (error) {
        list.replaceChildren(el('p', { className: 'text-error small-text', text: error.message }));
        return [];
      }
    }

    async function refresh() {
      if (!getToken()) return;

      const [
        discordRes, sysRes, controlRes, grocRes, transitRes, energyRes,
        emailRes, topicsRes, watchesRes, openclawSkills, ollamaRes, homeRes, devRes, updatesRes,
      ] = await Promise.all([
        api('/api/discord/settings').catch(() => null),
        api('/api/system-health').catch(() => null),
        api('/api/assistant/control').catch(() => null),
        api('/api/grocery/status').catch(() => null),
        api('/api/transit/status').catch(() => null),
        api('/api/energy-weather').catch(() => null),
        api('/api/email-triage').catch(() => null),
        api('/api/topics').catch(() => null),
        api('/api/price-watches').catch(() => null),
        refreshOpenClawSkills(),
        api('/api/ollama/status').catch(() => null),
        api('/api/home-network-health').catch(() => null),
        api('/api/self-development').catch(() => null),
        api('/api/updates').catch(() => null),
      ]);

      renderAssistantControl(controlRes);
      renderUpdatesUI(updatesRes);
      refreshMcpRegistry().catch(() => {});
      refreshTier2AndArchivePanels(controlRes).catch(() => {});
      settingsDrafts.refresh().catch(() => {});

      const grid = byId('agents-overview-grid');
      if (!grid) return;

      const healthPres = JarvisHealth.presentation(sysRes || {});
      const pendingCarts = (grocRes?.proposals || []).filter(p => p.status === 'pending').length;
      const enabledOpenClaw = (openclawSkills || []).filter(s => s.enabled).length;
      const topicsList = topicsRes?.topics || [];
      const watchesList = watchesRes?.watches || [];
      const devJobs = (devRes?.proposals || devRes?.jobs || []).length;

      const cards = [
        agentCard({
          title: 'Discord Bot & Stemme',
          level: discordRes?.status === 'connected' ? 'green' : discordRes?.status === 'error' ? 'red' : 'neutral',
          badge: healthPres.discord,
          metric: discordRes?.hasToken ? 'Token gemt · Klar til beskeder og stemme' : 'Mangler bot-token i indstillinger',
        }),
        agentCard({
          title: 'Web Stemme (Realtime)',
          level: controlRes?.stopped ? 'red' : 'green',
          badge: controlRes?.stopped ? 'Stoppet' : 'Aktiv',
          metric: `${controlRes?.voice?.active || 0} aktive · ${controlRes?.voice?.reservedSecondsToday || 0}/${controlRes?.voice?.secondsPerDay || '—'} sek i dag`,
          actionLabel: controlRes?.stopped ? 'Genoptag' : 'Stop',
          onAction: () => loadAssistantControl(!controlRes?.stopped),
        }),
        agentCard({
          title: 'HandleMCP Dagligvarer',
          level: grocRes?.provider ? 'green' : 'neutral',
          badge: pendingCarts ? `${pendingCarts} kurv(e)` : '3-butik klar',
          metric: 'Nemlig.com · BilkaToGo · REMA 1000 (aldrig auto-betaling)',
          actionLabel: 'Åbn Indkøb',
          onAction: () => navigate('food', { tab: 'meals' }),
        }),
        agentCard({
          title: 'Rejseplanen 2.0',
          level: transitRes?.configured ? 'green' : 'neutral',
          badge: transitRes?.configured ? 'Aktiv' : 'Ikke opsat',
          metric: transitRes?.configured ? 'Live afgange fra Emdrup St.' : 'Tilføj REJSEPLANEN_API_KEY i .env',
          actionLabel: 'Opdater',
          onAction: () => refresh(),
        }),
        agentCard({
          title: 'Energi & Vejr (DMI/DK2)',
          level: energyRes?.spotPrices?.available || energyRes?.weather?.available ? 'green' : 'yellow',
          badge: energyRes?.spotPrices?.available ? `${energyRes.spotPrices.current.priceDkkPerKwh} kr/kWh` : 'Utilgængelig',
          metric: energyRes?.weather?.available ? `${energyRes.weather.current.temperatureC} °C · ${energyRes.weather.current.condition}` : 'Henter DMI HARMONIE',
          actionLabel: 'Opdater',
          onAction: () => refresh(),
        }),
        agentCard({
          title: 'Email Triage (Pakker/Regninger)',
          level: emailRes?.configured ? 'green' : 'neutral',
          badge: emailRes?.configured ? 'Aktiv' : 'Ikke opsat',
          metric: `${(emailRes?.parcels || []).length} pakker · ${(emailRes?.bills || []).length} regninger (read-only IMAPS)`,
          actionLabel: 'Synkronisér',
          onAction: async () => {
            try {
              await api('/api/email-triage/sync', { method: 'POST', body: '{}' });
              toast('Email triage synkroniseret.');
              refresh();
            } catch (error) { toast(error.message); }
          },
        }),
        agentCard({
          title: 'Topic Briefings',
          level: topicsList.length ? 'green' : 'neutral',
          badge: `${topicsList.length} emner`,
          metric: topicsList.length ? topicsList.slice(0, 2).map(t => t.topic || t.name).join(', ') : 'Ingen aktive emner endnu',
          actionLabel: 'Kør nu',
          onAction: async () => {
            try {
              await api('/api/topics/run', { method: 'POST', body: '{}' });
              toast('Topic briefings kørt.');
              refresh();
            } catch (error) { toast(error.message); }
          },
        }),
        agentCard({
          title: 'Prisovervågning',
          level: watchesList.length ? 'green' : 'neutral',
          badge: `${watchesList.length} aktive`,
          metric: 'Overvåger målpriser på tværs af danske butikker',
          actionLabel: 'Tjek priser',
          onAction: async () => {
            try {
              await api('/api/price-watches/check', { method: 'POST', body: '{}' });
              toast('Prisovervågninger kontrolleret.');
              refresh();
            } catch (error) { toast(error.message); }
          },
        }),
        agentCard({
          title: 'OpenClaw Skills',
          level: enabledOpenClaw ? 'green' : 'neutral',
          badge: `${enabledOpenClaw}/${(openclawSkills || []).length} aktive`,
          metric: 'Read-only offentlige skills med timebegrænsning',
        }),
        agentCard({
          title: 'Ollama Lokal Fallback',
          level: ollamaRes?.configured ? (ollamaRes?.reachable === false ? 'yellow' : 'green') : 'neutral',
          badge: ollamaRes?.configured ? (ollamaRes.model || 'Konfigureret') : 'Ikke opsat',
          metric: ollamaRes?.configured ? 'Lokal/Tailscale fallback klar' : 'Tilføj OLLAMA_BASE_URL i .env for lokal fallback',
          actionLabel: 'Test',
          onAction: async () => {
            try {
              const res = await api('/api/ollama/test', { method: 'POST', body: '{}' });
              toast(res.reachable ? 'Ollama svarer.' : 'Ollama kunne ikke nås.');
              refresh();
            } catch (error) { toast(error.message); }
          },
        }),
        agentCard({
          title: 'Raspberry Pi LAN Agent',
          level: homeRes?.overall === 'green' ? 'green' : homeRes?.overall === 'yellow' ? 'yellow' : homeRes?.overall === 'red' ? 'red' : 'neutral',
          badge: homeRes?.configured ? 'Forbundet' : 'Ikke opsat',
          metric: homeRes?.configured
            ? `Grøn: ${homeRes.counts?.green || 0} · Gul: ${homeRes.counts?.yellow || 0} · Rød: ${homeRes.counts?.red || 0}`
            : 'Pi-hole, ARP/SSH og IKEA-sensorer',
          actionLabel: 'Åbn Hjem',
          onAction: () => navigate('home-network'),
        }),
        agentCard({
          title: 'Dev & PR Status',
          level: devJobs ? 'yellow' : 'green',
          badge: `v${sysRes?.version || updatesRes?.currentVersion || '6.1.0'}`,
          metric: `${devJobs} dev-opgaver · Auto-approve er permanent slået fra (M18.4)`,
        }),
      ];

      grid.replaceChildren(...cards);
      renderBriefingTopics(topicsList);
    }

    function renderBriefingTopics(topics = []) {
      const container = byId('briefing-topics-list');
      if (!container) return;
      container.replaceChildren();
      if (!topics.length) {
        container.append(el('p', {
          className: 'muted small-text',
          text: 'Ingen emner endnu. Tilføj ovenfor eller bed ASTINUS i Chat/Discord om at tilføje et emne.',
        }));
        return;
      }
      for (const t of topics) {
        container.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: t.topic }),
            el('span', { className: 'muted small-text', text: `${t.cadence === 'weekly' ? 'Ugentlig' : 'Daglig'}${t.query && t.query !== t.topic ? ` · ${t.query}` : ''}` }),
          ),
          el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Fjern',
            onClick: async () => {
              try {
                await api(`/api/topics/${encodeURIComponent(t.id)}`, { method: 'DELETE' });
                toast(`Emne fjernet: ${t.topic}`);
                refresh();
              } catch (error) { toast(error.message); }
            },
          }),
        ));
      }
    }

    byId('briefing-topic-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const input = byId('briefing-topic-input');
      const topic = (input?.value || '').trim();
      if (!topic) return;
      try {
        await api('/api/topics', { method: 'POST', body: JSON.stringify({ topic, cadence: 'daily' }) });
        if (input) input.value = '';
        toast(`Emne tilføjet til morgenrapport: ${topic}`);
        refresh();
      } catch (error) { toast(error.message); }
    });

    byId('briefing-topics-run')?.addEventListener('click', async () => {
      const btn = byId('briefing-topics-run');
      if (btn) btn.disabled = true;
      try {
        await api('/api/topics/run', { method: 'POST', body: '{}' });
        toast('Morgenrapport-emner kørt.');
        refresh();
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    function renderMcpRegistry(data) {
      const serversHost = byId('mcp-servers-list');
      const approvalsHost = byId('mcp-approvals-list');
      if (approvalsHost) {
        approvalsHost.replaceChildren();
        const pending = (data?.approvals || []).filter(a => a.status === 'pending' && !a.expired);
        for (const approval of pending) {
          approvalsHost.append(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('strong', { text: `Afventer godkendelse: ${approval.serverName} · ${approval.toolName}` }),
              el('span', { className: 'muted small-text', text: JSON.stringify(approval.arguments || {}).slice(0, 180) }),
            ),
            el('div', { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: 'primary compact-btn',
                text: 'Godkend én gang',
                onClick: async () => {
                  try {
                    const res = await api(`/api/mcp/approvals/${encodeURIComponent(approval.id)}/approve`, { method: 'POST', body: '{}' });
                    renderMcpRegistry(res.mcp);
                    toast(`MCP-kald godkendt og udført: ${approval.toolName}`);
                  } catch (error) { toast(error.message); }
                },
              }),
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Afvis',
                onClick: async () => {
                  try {
                    const res = await api(`/api/mcp/approvals/${encodeURIComponent(approval.id)}/reject`, { method: 'POST', body: '{}' });
                    renderMcpRegistry(res.mcp);
                    toast(`MCP-kald afvist: ${approval.toolName}`);
                  } catch (error) { toast(error.message); }
                },
              }),
            ),
          ));
        }
      }
      if (!serversHost) return;
      serversHost.replaceChildren();
      const servers = data?.servers || [];
      if (!servers.length) {
        serversHost.append(el('p', { className: 'muted small-text', text: 'Ingen eksterne MCP-servere tilføjet endnu.' }));
        return;
      }
      for (const srv of servers) {
        const readCount = (srv.discoveredTools || []).filter(t => t.risk === 'read').length;
        const confirmCount = (srv.discoveredTools || []).filter(t => t.risk === 'write_confirm').length;
        const blockedCount = (srv.discoveredTools || []).filter(t => t.risk === 'blocked').length;
        const detail = [
          srv.transport === 'http' ? srv.url : `${srv.command} ${(srv.args || []).join(' ')}`.trim(),
          srv.discoveredTools?.length ? `${srv.discoveredTools.length} værktøjer (${readCount} læs · ${confirmCount} godkend · ${blockedCount} blokeret)` : 'Ikke scannet endnu',
          srv.lastError ? `Fejl: ${srv.lastError}` : '',
        ].filter(Boolean).join(' · ');

        serversHost.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('div', { className: 'row-actions' },
              el('strong', { text: srv.name }),
              pill(srv.enabled ? 'green' : 'neutral', srv.enabled ? 'Aktiv' : 'Pauset'),
              srv.authEnvVar ? pill(srv.authConfigured ? 'green' : 'yellow', srv.authConfigured ? `${srv.authEnvVar} OK` : `${srv.authEnvVar} mangler`) : null,
            ),
            el('span', { className: 'muted small-text', text: detail }),
          ),
          el('div', { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Scan værktøjer',
              onClick: async () => {
                try {
                  const res = await api(`/api/mcp/servers/${encodeURIComponent(srv.id)}/discover`, { method: 'POST', body: '{}' });
                  renderMcpRegistry(res.mcp);
                  toast(`Fandt ${res.server?.discoveredTools?.length || 0} værktøjer på ${srv.name}.`);
                } catch (error) { toast(error.message); }
              },
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: srv.enabled ? 'Pause' : 'Aktivér',
              onClick: async () => {
                try {
                  const res = await api(`/api/mcp/servers/${encodeURIComponent(srv.id)}/toggle`, {
                    method: 'POST',
                    body: JSON.stringify({ enabled: !srv.enabled }),
                  });
                  renderMcpRegistry(res.mcp);
                } catch (error) { toast(error.message); }
              },
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: 'Slet',
              onClick: async () => {
                try {
                  const res = await api(`/api/mcp/servers/${encodeURIComponent(srv.id)}`, { method: 'DELETE' });
                  renderMcpRegistry(res.mcp);
                  toast(`MCP-server fjernet: ${srv.name}`);
                } catch (error) { toast(error.message); }
              },
            }),
          ),
        ));
      }
    }

    async function refreshMcpRegistry() {
      if (!getToken()) return;
      const data = await api('/api/mcp');
      renderMcpRegistry(data);
    }

    byId('mcp-server-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nameInput = byId('mcp-server-name');
      const urlInput = byId('mcp-server-url');
      const envInput = byId('mcp-server-env');
      const btn = byId('mcp-server-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/mcp/servers', {
          method: 'POST',
          body: JSON.stringify({
            name: nameInput?.value?.trim() || '',
            transport: 'http',
            url: urlInput?.value?.trim() || '',
            authEnvVar: envInput?.value?.trim() || '',
          }),
        });
        if (nameInput) nameInput.value = '';
        if (urlInput) urlInput.value = '';
        if (envInput) envInput.value = '';
        renderMcpRegistry(res.mcp);
        toast(`MCP-server tilføjet: ${res.server?.name}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('mcp-preset-ha')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/mcp/servers', {
          method: 'POST',
          body: JSON.stringify({ preset: 'ha-mcp' }),
        });
        renderMcpRegistry(res.mcp);
        toast('Home Assistant (ha-mcp) tilføjet med sikker politik (låse/alarmer blokeret).');
      } catch (error) { toast(error.message); }
    });

    function renderLlmProviders(llmData, controlRes) {
      const host = byId('llm-providers-list');
      const cachePill = byId('llm-cache-pill');
      const costs = llmData?.costs || null;
      const recent = Array.isArray(controlRes?.recent) ? controlRes.recent : [];
      const measuredInput = recent.reduce((sum, e) => sum + (Number.isFinite(e?.inputTokens) ? e.inputTokens : 0), 0);
      const measuredCached = recent.reduce((sum, e) => sum + (Number.isFinite(e?.cachedInputTokens) ? e.cachedInputTokens : 0), 0);
      const cachePct = costs?.last30Days?.cacheHitPct ?? (measuredInput > 0 ? Math.round((measuredCached / measuredInput) * 100) : null);
      if (cachePill) {
        const dkkToday = costs ? `${Number(costs.today?.costDkk || 0).toFixed(2).replace('.', ',')} kr i dag` : '';
        cachePill.textContent = [
          cachePct !== null ? `Cache-hit: ${cachePct}%` : '',
          dkkToday,
          `${controlRes?.calls || 0}/${controlRes?.limits?.callsPerDay || '—'} kald`,
        ].filter(Boolean).join(' · ');
        cachePill.className = `pill pill-${cachePct !== null && cachePct >= 40 ? 'green' : 'neutral'}`;
      }
      if (!host) return;
      host.replaceChildren();
      const providers = llmData?.providers || {};
      const roles = llmData?.roles || {};
      const providerRow = el('div', { className: 'row-actions' },
        ...Object.entries(providers).map(([name, info]) => pill(info?.configured ? 'green' : 'neutral', `${name}: ${info?.configured ? 'Klar' : 'Ikke opsat'}`)),
      );
      const roleLines = [
        roles.fast ? `Hurtig: ${roles.fast.provider}:${roles.fast.model}` : '',
        roles.primary ? `Primær: ${roles.primary.provider}:${roles.primary.model}` : '',
        roles.escalation ? `Eskalering (!stor): ${roles.escalation.provider}:${roles.escalation.model}` : '',
        roles.vision ? `Vision/OCR: ${roles.vision.provider}:${roles.vision.model}` : '',
      ].filter(Boolean).join(' · ');
      const costSummary = costs
        ? `Est. forbrug (vejl.): ${costs.today.costDkk.toFixed(2).replace('.', ',')} kr ($${costs.today.costUsd.toFixed(4)}) i dag · ${costs.last30Days.costDkk.toFixed(2).replace('.', ',')} kr seneste 30 dage · Cache-besparelse: ${costs.last30Days.savedDkk.toFixed(2).replace('.', ',')} kr`
        : '';
      const topModels = (costs?.byModel || []).slice(0, 4).map(m => `${m.model}: ${m.calls} kald · ${m.costDkk.toFixed(2).replace('.', ',')} kr`).join(' · ');
      host.append(
        providerRow,
        el('span', { className: 'muted small-text', text: roleLines || 'Standard OpenAI-ruting aktiv.' }),
        costSummary ? el('span', { className: 'muted small-text', text: costSummary }) : null,
        topModels ? el('span', { className: 'muted small-text', text: `Modeller (30d): ${topModels}` }) : null,
      );
    }

    function renderPlaybooks(list) {
      const host = byId('playbooks-list');
      const badge = byId('playbooks-count-pill');
      const items = Array.isArray(list) ? list : [];
      const draftCount = items.filter(p => p.status === 'draft').length;
      if (badge) {
        badge.textContent = draftCount ? `${draftCount} afventer · ${items.length} i alt` : `${items.length} i alt`;
        badge.className = `pill pill-${draftCount ? 'yellow' : 'neutral'}`;
      }
      if (!host) return;
      host.replaceChildren();
      if (!items.length) {
        host.append(el('span', { className: 'muted small-text', text: 'Ingen personlige playbooks endnu. Bed ASTINUS om at foreslå en arbejdsprocedure i chatten.' }));
        return;
      }
      for (const pb of items) {
        const statusLevel = pb.status === 'approved' ? 'green' : pb.status === 'draft' ? 'yellow' : 'neutral';
        const statusText = pb.status === 'approved' ? 'Godkendt' : pb.status === 'draft' ? 'Kladde (inaktiv)' : 'Erstattet';
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('div', { className: 'row-actions' },
              el('strong', { text: `${pb.title || pb.name} · v${pb.version || '1.0.0'}` }),
              pill(statusLevel, statusText),
            ),
            el('span', { className: 'muted small-text', text: `${pb.description || ''}${pb.triggers?.length ? ` · Triggers: ${pb.triggers.join(', ')}` : ''}` }),
          ),
          el('div', { className: 'row-actions' },
            pb.status === 'approved' ? el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Kør nu',
              onClick: async event => {
                const btn = event.currentTarget;
                btn.disabled = true;
                btn.textContent = 'Kører …';
                try {
                  const res = await api(`/api/playbooks/${encodeURIComponent(pb.id)}/run`, { method: 'POST', body: '{}' });
                  renderPlaybooks(res.playbooks);
                  toast(`Playbook kørt: ${pb.title || pb.name}`);
                } catch (error) {
                  toast(error.message);
                } finally {
                  btn.disabled = false;
                  btn.textContent = 'Kør nu';
                }
              },
            }) : null,
            pb.status === 'draft' ? el('button', {
              type: 'button',
              className: 'primary compact-btn',
              text: 'Godkend',
              onClick: async () => {
                try {
                  const res = await api(`/api/playbooks/${encodeURIComponent(pb.id)}/approve`, { method: 'POST', body: '{}' });
                  renderPlaybooks(res.playbooks);
                  toast(`Playbook godkendt og aktiveret: ${pb.title || pb.name}`);
                } catch (error) { toast(error.message); }
              },
            }) : null,
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: 'Slet',
              onClick: async () => {
                try {
                  const res = await api(`/api/playbooks/${encodeURIComponent(pb.id)}`, { method: 'DELETE' });
                  renderPlaybooks(res.playbooks);
                  toast(`Playbook slettet: ${pb.title || pb.name}`);
                } catch (error) { toast(error.message); }
              },
            }),
          ),
        ));
      }
    }

    function renderSubagents(jobs) {
      const host = byId('subagents-list');
      if (!host) return;
      host.replaceChildren();
      const items = Array.isArray(jobs) ? jobs : [];
      if (!items.length) {
        host.append(el('span', { className: 'muted small-text', text: 'Ingen subagent-opgaver kørt endnu.' }));
        return;
      }
      for (const job of items.slice(0, 12)) {
        const level = job.status === 'completed' ? 'green' : (job.status === 'failed' ? 'red' : (job.status === 'running' || job.status === 'queued' ? 'yellow' : 'neutral'));
        const active = job.status === 'queued' || job.status === 'running';
        const preview = job.result ? String(job.result).slice(0, 220) : (job.error ? `Fejl: ${job.error}` : job.prompt || '');
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('div', { className: 'row-actions' },
              el('strong', { text: job.title || 'Research-opgave' }),
              pill(level, job.status),
              job.roundsUsed ? pill('neutral', `${job.roundsUsed} trin`) : null,
            ),
            el('span', { className: 'muted small-text', text: preview }),
          ),
          el('div', { className: 'row-actions' },
            active ? el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: 'Annullér',
              onClick: async () => {
                try {
                  const res = await api(`/api/subagents/${encodeURIComponent(job.id)}/cancel`, { method: 'POST', body: '{}' });
                  renderSubagents(res.jobs);
                  toast(`Subagent annulleret: ${job.title}`);
                } catch (error) { toast(error.message); }
              },
            }) : null,
          ),
        ));
      }
    }

    function renderAutomations(data) {
      const countPill = byId('automations-count-pill');
      const rulesHost = byId('automations-rules-list');
      const hooksHost = byId('automations-webhooks-list');
      const rules = Array.isArray(data?.rules) ? data.rules : [];
      const webhooks = Array.isArray(data?.webhooks) ? data.webhooks : [];
      if (countPill) {
        countPill.textContent = `${rules.length} regler · ${webhooks.length} webhooks`;
      }
      if (rulesHost) {
        rulesHost.replaceChildren();
        if (!rules.length) {
          rulesHost.append(el('span', { className: 'muted small-text', text: 'Ingen automatiseringsregler oprettet endnu.' }));
        } else {
          for (const rule of rules) {
            const trig = rule.trigger?.type === 'dk2_price_below'
              ? `DK2 ≤ ${rule.trigger.maxDkkPerKwh} kr/kWh`
              : rule.trigger?.type === 'schedule'
                ? `Kl. ${rule.trigger.time}`
                : `Hver ${rule.trigger?.everyMinutes || '—'} min`;
            rulesHost.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('div', { className: 'row-actions' },
                  el('strong', { text: rule.name }),
                  pill(rule.enabled ? 'green' : 'neutral', rule.enabled ? 'Aktiv' : 'Pauset'),
                  pill('neutral', trig),
                ),
                el('span', { className: 'muted small-text', text: `Handling: ${rule.action?.type || 'notify'}${rule.lastFiredAt ? ` · Sidst kørt: ${fmtTime(rule.lastFiredAt)}` : ''}` }),
              ),
              el('div', { className: 'row-actions' },
                el('button', {
                  type: 'button',
                  className: 'secondary compact-btn',
                  text: 'Kør nu',
                  onClick: async () => {
                    try {
                      const res = await api(`/api/automations/rules/${encodeURIComponent(rule.id)}/run`, { method: 'POST', body: '{}' });
                      renderAutomations(res.automations);
                      toast(`Regel kørt: ${rule.name}`);
                    } catch (error) { toast(error.message); }
                  },
                }),
                el('button', {
                  type: 'button',
                  className: 'ghost compact-btn',
                  text: rule.enabled ? 'Pause' : 'Aktivér',
                  onClick: async () => {
                    try {
                      const res = await api(`/api/automations/rules/${encodeURIComponent(rule.id)}/toggle`, {
                        method: 'POST',
                        body: JSON.stringify({ enabled: !rule.enabled }),
                      });
                      renderAutomations(res.automations);
                    } catch (error) { toast(error.message); }
                  },
                }),
                el('button', {
                  type: 'button',
                  className: 'ghost compact-btn',
                  text: 'Slet',
                  onClick: async () => {
                    try {
                      const res = await api(`/api/automations/rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE' });
                      renderAutomations(res.automations);
                      toast(`Regel slettet: ${rule.name}`);
                    } catch (error) { toast(error.message); }
                  },
                }),
              ),
            ));
          }
        }
      }
      if (hooksHost) {
        hooksHost.replaceChildren();
        for (const hook of webhooks) {
          hooksHost.append(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('div', { className: 'row-actions' },
                el('strong', { text: hook.name }),
                pill(hook.enabled ? 'green' : 'neutral', hook.enabled ? 'Aktiv' : 'Pauset'),
                pill('neutral', `${hook.triggerCount || 0} kald`),
              ),
              el('span', { className: 'muted small-text', text: `POST /api/webhooks/${hook.id} · Handling: ${hook.action}` }),
            ),
            el('div', { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Slet',
                onClick: async () => {
                  try {
                    const res = await api(`/api/automations/webhooks/${encodeURIComponent(hook.id)}`, { method: 'DELETE' });
                    renderAutomations(res.automations);
                    toast(`Webhook slettet: ${hook.name}`);
                  } catch (error) { toast(error.message); }
                },
              }),
            ),
          ));
        }
      }
    }

    function renderArchiveStats(stats) {
      const statsPill = byId('archive-stats-pill');
      if (!statsPill) return;
      const total = Number(stats?.total ?? stats?.count ?? 0);
      statsPill.textContent = `${total} arkiverede beskeder`;
    }

    function renderArchiveResults(data) {
      const host = byId('archive-results-list');
      if (!host) return;
      host.replaceChildren();
      const hits = Array.isArray(data?.matches) ? data.matches : (Array.isArray(data?.results) ? data.results : []);
      if (!hits.length) {
        host.append(el('span', { className: 'muted small-text', text: 'Ingen tidligere samtaleuddrag matchede søgningen.' }));
        return;
      }
      for (const hit of hits) {
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('div', { className: 'row-actions' },
              pill('neutral', hit.role === 'user' ? 'Dig' : 'ASTINUS'),
              el('span', { className: 'muted small-text', text: hit.at ? fmtTime(hit.at) : '' }),
            ),
            el('span', { className: 'small-text', text: String(hit.excerpt || hit.text || '').slice(0, 280) }),
          ),
        ));
      }
    }

    function renderEmailAssistant(data) {
      const statusHost = byId('email-accounts-status');
      const batchesHost = byId('email-sort-batches-list');
      const draftsHost = byId('email-drafts-list');
      const p = data?.accounts?.personal || {};
      const a = data?.accounts?.assistant || {};
      if (statusHost) {
        statusHost.replaceChildren(
          pill(p.imapConfigured ? 'green' : 'neutral', `Personlig IMAP: ${p.imapConfigured ? 'Klar' : 'Ikke opsat'}`),
          pill(p.smtpConfigured ? 'green' : 'neutral', `Personlig SMTP: ${p.smtpConfigured ? 'Klar' : 'Ikke opsat'}`),
          pill(p.sortAllowed ? 'green' : 'neutral', p.sortAllowed ? 'Sortering: Tilladt' : 'Sortering: Kun visning'),
          pill(a.imapConfigured ? 'green' : 'neutral', `ASTINUS mail: ${a.from || (a.imapConfigured ? 'Klar' : 'Ikke opsat')}`),
        );
      }
      if (batchesHost) {
        batchesHost.replaceChildren();
        const pendingBatches = (data?.sortBatches || []).filter(b => b.status === 'pending' && !b.expired);
        for (const batch of pendingBatches) {
          const preview = (batch.moves || []).slice(0, 4).map(m => `${m.folder}: ${m.subject || m.from}`).join(' · ');
          batchesHost.append(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('strong', { text: `Batch-sortering (${(batch.moves || []).length} mails · ${batch.account})` }),
              el('span', { className: 'muted small-text', text: preview }),
            ),
            el('div', { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: 'primary compact-btn',
                text: 'Godkend sortering',
                onClick: async () => {
                  try {
                    const res = await api(`/api/email/sort/${encodeURIComponent(batch.id)}/approve`, { method: 'POST', body: '{}' });
                    renderEmailAssistant(res.email);
                    toast(`Batch-sortering udført (${res.batch?.movedCount || 0} mails flyttet).`);
                  } catch (error) { toast(error.message); }
                },
              }),
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Afvis',
                onClick: async () => {
                  try {
                    const res = await api(`/api/email/sort/${encodeURIComponent(batch.id)}/reject`, { method: 'POST', body: '{}' });
                    renderEmailAssistant(res.email);
                    toast('Batch-sortering afvist.');
                  } catch (error) { toast(error.message); }
                },
              }),
            ),
          ));
        }
      }
      if (draftsHost) {
        draftsHost.replaceChildren();
        const drafts = (data?.drafts || []).slice(0, 8);
        if (!drafts.length) {
          draftsHost.append(el('span', { className: 'muted small-text', text: 'Ingen e-mailudkast endnu.' }));
          return;
        }
        for (const draft of drafts) {
          const pending = draft.status === 'pending' && !draft.expired;
          draftsHost.append(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('div', { className: 'row-actions' },
                el('strong', { text: `${draft.subject} → ${draft.to}` }),
                pill(draft.status === 'sent' ? 'green' : pending ? 'yellow' : 'neutral', draft.status),
              ),
              el('span', { className: 'muted small-text', text: `Konto: ${draft.account} · ${String(draft.body || '').slice(0, 140)}` }),
            ),
            el('div', { className: 'row-actions' },
              pending ? el('button', {
                type: 'button',
                className: 'primary compact-btn',
                text: 'Godkend & Send',
                onClick: async () => {
                  try {
                    const res = await api(`/api/email/drafts/${encodeURIComponent(draft.id)}/approve`, { method: 'POST', body: '{}' });
                    renderEmailAssistant(res.email);
                    toast(`E-mail sendt til ${draft.to}.`);
                  } catch (error) { toast(error.message); }
                },
              }) : null,
              pending ? el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Afvis',
                onClick: async () => {
                  try {
                    const res = await api(`/api/email/drafts/${encodeURIComponent(draft.id)}/reject`, { method: 'POST', body: '{}' });
                    renderEmailAssistant(res.email);
                    toast('E-mailudkast afvist.');
                  } catch (error) { toast(error.message); }
                },
              }) : null,
            ),
          ));
        }
      }
    }

    function renderCalendarProposals(data) {
      const countPill = byId('calendar-proposals-pill');
      const host = byId('calendar-proposals-list');
      const items = Array.isArray(data?.proposals) ? data.proposals : [];
      const pending = items.filter(p => p.status === 'pending' && !p.expired);
      if (countPill) {
        countPill.textContent = `${pending.length} kalenderforslag`;
        countPill.className = `pill pill-${pending.length ? 'yellow' : 'neutral'}`;
      }
      if (!host) return;
      host.replaceChildren();
      if (!items.length) {
        host.append(el('span', { className: 'muted small-text', text: data?.canEdit ? 'Ingen kalenderforslag afventer.' : 'Google Kalender er skrivebeskyttet (sæt GOOGLE_CALENDAR_WRITE=yes for forslag).' }));
        return;
      }
      for (const prop of items.slice(0, 8)) {
        const isPending = prop.status === 'pending' && !prop.expired;
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('div', { className: 'row-actions' },
              el('strong', { text: prop.summary }),
              pill(prop.status === 'created' ? 'green' : isPending ? 'yellow' : 'neutral', prop.status),
            ),
            el('span', { className: 'muted small-text', text: `${fmtTime(prop.start)} → ${fmtTime(prop.end)}${prop.location ? ` · ${prop.location}` : ''}` }),
          ),
          el('div', { className: 'row-actions' },
            isPending ? el('button', {
              type: 'button',
              className: 'primary compact-btn',
              text: 'Godkend & Opret',
              onClick: async () => {
                try {
                  const res = await api(`/api/calendar/proposals/${encodeURIComponent(prop.id)}/approve`, { method: 'POST', body: '{}' });
                  renderCalendarProposals(res);
                  toast(`Kalenderaftale oprettet: ${prop.summary}`);
                } catch (error) { toast(error.message); }
              },
            }) : null,
            isPending ? el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: 'Afvis',
              onClick: async () => {
                try {
                  const res = await api(`/api/calendar/proposals/${encodeURIComponent(prop.id)}/reject`, { method: 'POST', body: '{}' });
                  renderCalendarProposals(res);
                  toast('Kalenderforslag afvist.');
                } catch (error) { toast(error.message); }
              },
            }) : null,
          ),
        ));
      }
    }

    function renderWebPush(data) {
      const countPill = byId('web-push-pill');
      const host = byId('web-push-devices-list');
      const count = Number(data?.subscriptionCount || 0);
      if (countPill) {
        countPill.textContent = `${count} push-enhed(er)`;
        countPill.className = `pill pill-${count ? 'green' : 'neutral'}`;
      }
      if (!host) return;
      host.replaceChildren();
      for (const sub of data?.subscriptions || []) {
        host.append(el('div', { className: 'list-row' },
          el('span', { className: 'muted small-text', text: `${sub.label} · ${sub.endpointOrigin}` }),
          el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Fjern',
            onClick: async () => {
              try {
                const res = await api('/api/web-push/subscribe', { method: 'DELETE', body: JSON.stringify({ id: sub.id }) });
                renderWebPush(res.webPush);
                toast('Web Push-enhed fjernet.');
              } catch (error) { toast(error.message); }
            },
          }),
        ));
      }
    }

    function urlBase64ToUint8Array(base64String) {
      const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
      const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
      const raw = atob(base64);
      return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
    }

    function renderConfigCenter(cfg) {
      if (!cfg) return;
      const vaultPill = byId('config-vault-pill');
      if (vaultPill && cfg.encryption) {
        vaultPill.textContent = cfg.encryption.persistedEncrypted
          ? `AES-256-GCM · Krypteret (${cfg.encryption.keySource})`
          : `AES-256-GCM · Klar (${cfg.encryption.keySource})`;
        vaultPill.className = 'pill pill-green';
      }
      const badges = byId('config-center-badges');
      if (badges) {
        badges.replaceChildren(
          pill(cfg.llm?.hasOpenaiKey ? 'green' : 'neutral', `OpenAI: ${cfg.llm?.hasOpenaiKey ? 'Gemt' : 'Mangler'}`),
          pill(cfg.llm?.hasAnthropicKey ? 'green' : 'neutral', `Anthropic: ${cfg.llm?.hasAnthropicKey ? 'Gemt' : 'Fra'}`),
          pill(cfg.llm?.hasGeminiKey ? 'green' : 'neutral', `Gemini: ${cfg.llm?.hasGeminiKey ? 'Gemt' : 'Fra'}`),
          pill(cfg.llm?.hasOpenrouterKey ? 'green' : 'neutral', `OpenRouter: ${cfg.llm?.hasOpenrouterKey ? 'Gemt' : 'Fra'}`),
          pill(cfg.voice?.hasGroqKey ? 'green' : 'neutral', `Groq STT: ${cfg.voice?.hasGroqKey ? 'Gemt' : 'Fra'}`),
          pill(cfg.voice?.hasSiriToken ? 'green' : 'neutral', `Siri-token: ${cfg.voice?.hasSiriToken ? 'Aktiv' : 'Ikke sat'}`),
          pill(cfg.calendar?.allowWrite ? 'green' : 'neutral', `Kalender: ${cfg.calendar?.allowWrite ? 'Forslag til' : 'Kun læsning'}`),
        );
      }

      const setVal = (id, val) => {
        const node = byId(id);
        if (!node || document.activeElement === node) return;
        node.value = val === null || val === undefined ? '' : String(val);
      };
      const setCheck = (id, flag) => {
        const node = byId(id);
        if (!node || document.activeElement === node) return;
        node.checked = Boolean(flag);
      };

      setVal('cfg-ollama-url', cfg.llm?.ollamaBaseUrl || '');
      setVal('cfg-ollama-model', cfg.llm?.ollamaModel || '');
      setVal('cfg-fast-model', cfg.llm?.fastModel || '');
      setVal('cfg-text-model', cfg.llm?.textModel || '');
      setVal('cfg-escalation-model', cfg.llm?.escalationModel || '');
      setVal('cfg-vision-model', cfg.llm?.visionModel || '');
      setVal('cfg-usd-dkk', cfg.llm?.usdToDkk ?? 7.0);

      setVal('cfg-p-imap-host', cfg.email?.personal?.imapHost || '');
      setVal('cfg-p-imap-user', cfg.email?.personal?.imapUser || '');
      setVal('cfg-p-smtp-host', cfg.email?.personal?.smtpHost || '');
      setVal('cfg-p-from', cfg.email?.personal?.from || '');
      setCheck('cfg-p-allow-sort', cfg.email?.personal?.allowSort);
      setVal('cfg-p-sort-hour', cfg.email?.personal?.dailySortHour ?? '');

      setVal('cfg-a-imap-host', cfg.email?.assistant?.imapHost || '');
      setVal('cfg-a-imap-user', cfg.email?.assistant?.imapUser || '');
      setVal('cfg-a-smtp-host', cfg.email?.assistant?.smtpHost || '');
      setVal('cfg-a-from', cfg.email?.assistant?.from || '');
      setVal('cfg-a-trusted', cfg.email?.assistant?.trustedSenders || '');
      setVal('cfg-a-auto-recip', cfg.email?.assistant?.autoRecipients || '');
      setVal('cfg-a-poll-min', cfg.email?.assistant?.pollMinutes ?? 10);
      setVal('cfg-a-digest-to', cfg.email?.assistant?.morningDigestTo || '');

      setVal('cfg-stt-provider', cfg.voice?.sttProvider || 'auto');
      setVal('cfg-local-stt-url', cfg.voice?.localSttUrl || '');
      setVal('cfg-gcal-client-id', cfg.calendar?.clientId || '');
      setVal('cfg-gcal-redirect-uri', cfg.calendar?.redirectUri || '');
      setCheck('cfg-gcal-write', cfg.calendar?.allowWrite);
      setVal('cfg-vapid-subject', cfg.limits?.vapidSubject || '');

      const rulesHost = byId('cfg-email-rules-list');
      if (rulesHost) {
        const rules = Array.isArray(cfg.email?.customSortRules) ? cfg.email.customSortRules : [];
        rulesHost.replaceChildren();
        if (!rules.length) {
          rulesHost.append(el('span', { className: 'muted small-text', text: 'Ingen egne e-mail sorteringsregler endnu (standardregler: Pakker, Regninger, Kvitteringer, Nyhedsbreve, Afventer svar).' }));
        } else {
          for (const rule of rules) {
            rulesHost.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('strong', { text: `${rule.match} → ${rule.folder}` }),
                el('span', { className: 'muted small-text', text: rule.label || rule.folder }),
              ),
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Slet',
                onClick: async () => {
                  try {
                    const res = await api(`/api/config/center/email-rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE' });
                    renderConfigCenter(res.config);
                    toast(`Sorteringsregel slettet: ${rule.match}`);
                  } catch (error) { toast(error.message); }
                },
              }),
            ));
          }
        }
      }
    }

    async function refreshTier2AndArchivePanels(controlRes) {
      if (!getToken()) return;
      const [llmData, playbooksData, subagentsData, automationsData, archiveStats, emailData, calData, pushData, configCenter] = await Promise.all([
        api('/api/llm/providers').catch(() => null),
        api('/api/playbooks').catch(() => null),
        api('/api/subagents').catch(() => null),
        api('/api/automations').catch(() => null),
        api('/api/archive/stats').catch(() => null),
        api('/api/email/status').catch(() => null),
        api('/api/calendar/proposals').catch(() => null),
        api('/api/web-push/status').catch(() => null),
        api('/api/config/center').catch(() => null),
      ]);
      renderLlmProviders(llmData, controlRes);
      renderPlaybooks(playbooksData?.playbooks);
      renderSubagents(subagentsData?.jobs);
      renderAutomations(automationsData);
      renderArchiveStats(archiveStats);
      renderEmailAssistant(emailData);
      renderCalendarProposals(calData);
      renderWebPush(pushData);
      renderConfigCenter(configCenter);
    }

    byId('cfg-llm-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const btn = byId('cfg-llm-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center', {
          method: 'POST',
          body: JSON.stringify({
            llm: {
              openaiApiKey: byId('cfg-openai-key')?.value || '',
              anthropicApiKey: byId('cfg-anthropic-key')?.value || '',
              geminiApiKey: byId('cfg-gemini-key')?.value || '',
              openrouterApiKey: byId('cfg-openrouter-key')?.value || '',
              ollamaBaseUrl: byId('cfg-ollama-url')?.value?.trim() || '',
              ollamaModel: byId('cfg-ollama-model')?.value?.trim() || '',
              fastModel: byId('cfg-fast-model')?.value?.trim() || '',
              textModel: byId('cfg-text-model')?.value?.trim() || '',
              escalationModel: byId('cfg-escalation-model')?.value?.trim() || '',
              visionModel: byId('cfg-vision-model')?.value?.trim() || '',
              usdToDkk: byId('cfg-usd-dkk')?.value || null,
            },
          }),
        });
        for (const id of ['cfg-openai-key', 'cfg-anthropic-key', 'cfg-gemini-key', 'cfg-openrouter-key']) {
          const node = byId(id);
          if (node) node.value = '';
        }
        renderConfigCenter(res.config);
        const llmData = await api('/api/llm/providers').catch(() => null);
        if (llmData) renderLlmProviders(llmData, null);
        toast('LLM-opsætning gemt krypteret (AES-256-GCM) og aktiveret live.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('cfg-email-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const btn = byId('cfg-email-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center', {
          method: 'POST',
          body: JSON.stringify({
            email: {
              personal: {
                imapHost: byId('cfg-p-imap-host')?.value?.trim() || '',
                imapUser: byId('cfg-p-imap-user')?.value?.trim() || '',
                imapPassword: byId('cfg-p-imap-pass')?.value || '',
                smtpHost: byId('cfg-p-smtp-host')?.value?.trim() || '',
                smtpPassword: byId('cfg-p-smtp-pass')?.value || '',
                from: byId('cfg-p-from')?.value?.trim() || '',
                allowSort: Boolean(byId('cfg-p-allow-sort')?.checked),
                dailySortHour: byId('cfg-p-sort-hour')?.value === '' ? null : byId('cfg-p-sort-hour')?.value,
              },
              assistant: {
                imapHost: byId('cfg-a-imap-host')?.value?.trim() || '',
                imapUser: byId('cfg-a-imap-user')?.value?.trim() || '',
                imapPassword: byId('cfg-a-imap-pass')?.value || '',
                smtpHost: byId('cfg-a-smtp-host')?.value?.trim() || '',
                smtpPassword: byId('cfg-a-smtp-pass')?.value || '',
                from: byId('cfg-a-from')?.value?.trim() || '',
                trustedSenders: byId('cfg-a-trusted')?.value?.trim() || '',
                autoRecipients: byId('cfg-a-auto-recip')?.value?.trim() || '',
                pollMinutes: byId('cfg-a-poll-min')?.value === '' ? null : byId('cfg-a-poll-min')?.value,
                morningDigestTo: byId('cfg-a-digest-to')?.value?.trim() || '',
              },
            },
          }),
        });
        for (const id of ['cfg-p-imap-pass', 'cfg-p-smtp-pass', 'cfg-a-imap-pass', 'cfg-a-smtp-pass']) {
          const node = byId(id);
          if (node) node.value = '';
        }
        renderConfigCenter(res.config);
        const emailData = await api('/api/email/status').catch(() => null);
        if (emailData) renderEmailAssistant(emailData);
        toast('E-mailkonti gemt krypteret (AES-256-GCM) og aktiveret live.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('cfg-email-rule-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const matchInput = byId('cfg-rule-match');
      const folderInput = byId('cfg-rule-folder');
      const labelInput = byId('cfg-rule-label');
      const btn = byId('cfg-rule-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center/email-rules', {
          method: 'POST',
          body: JSON.stringify({
            match: matchInput?.value?.trim() || '',
            folder: folderInput?.value?.trim() || '',
            label: labelInput?.value?.trim() || '',
          }),
        });
        if (matchInput) matchInput.value = '';
        if (folderInput) folderInput.value = '';
        if (labelInput) labelInput.value = '';
        renderConfigCenter(res.config);
        toast(`Sorteringsregel tilføjet: ${res.rule?.match} → ${res.rule?.folder}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('cfg-voice-cal-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const btn = byId('cfg-voice-cal-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center', {
          method: 'POST',
          body: JSON.stringify({
            voice: {
              sttProvider: byId('cfg-stt-provider')?.value?.trim() || 'auto',
              groqApiKey: byId('cfg-groq-key')?.value || '',
              localSttUrl: byId('cfg-local-stt-url')?.value?.trim() || '',
            },
            calendar: {
              clientId: byId('cfg-gcal-client-id')?.value?.trim() || '',
              clientSecret: byId('cfg-gcal-client-secret')?.value || '',
              redirectUri: byId('cfg-gcal-redirect-uri')?.value?.trim() || '',
              allowWrite: Boolean(byId('cfg-gcal-write')?.checked),
            },
            limits: {
              vapidSubject: byId('cfg-vapid-subject')?.value?.trim() || '',
              rejseplanenApiKey: byId('cfg-rejseplanen-key')?.value || '',
            },
          }),
        });
        for (const id of ['cfg-groq-key', 'cfg-gcal-client-secret', 'cfg-rejseplanen-key']) {
          const node = byId(id);
          if (node) node.value = '';
        }
        renderConfigCenter(res.config);
        toast('Stemme-, kalender- og tjenesteopsætning gemt krypteret.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('cfg-siri-rotate-btn')?.addEventListener('click', async () => {
      const btn = byId('cfg-siri-rotate-btn');
      const notice = byId('cfg-siri-token-notice');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center/siri-token', { method: 'POST', body: '{}' });
        renderConfigCenter(res.config);
        if (notice && res.token) {
          notice.replaceChildren(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('strong', { text: 'Ny Siri-token (vises kun denne ene gang · gem i iOS Genvej)' }),
              el('span', { className: 'muted small-text mono-data', text: `POST ${globalThis.location?.origin || ''}/api/siri · Authorization: Bearer ${res.token}` }),
            ),
          ));
        }
        toast('Ny Siri-token genereret og gemt krypteret.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('playbook-create-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nameInput = byId('playbook-name');
      const triggersInput = byId('playbook-triggers');
      const stepInput = byId('playbook-step');
      const btn = byId('playbook-submit');
      if (btn) btn.disabled = true;
      try {
        const name = nameInput?.value?.trim() || '';
        const triggers = (triggersInput?.value || '').split(',').map(s => s.trim()).filter(Boolean);
        const step = stepInput?.value?.trim() || '';
        const res = await api('/api/playbooks/drafts', {
          method: 'POST',
          body: JSON.stringify({ name, description: step.slice(0, 200), triggers, steps: [step] }),
        });
        if (nameInput) nameInput.value = '';
        if (triggersInput) triggersInput.value = '';
        if (stepInput) stepInput.value = '';
        renderPlaybooks(res.playbooks);
        toast(`Playbook-kladde oprettet: ${res.playbook?.title}`);
      } catch (error) { toast(error.message); } finally { if (btn) btn.disabled = false; }
    });

    byId('automation-schedule-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nameInput = byId('automation-sched-name');
      const timeInput = byId('automation-sched-time');
      const btn = byId('automation-sched-submit');
      if (btn) btn.disabled = true;
      try {
        const name = nameInput?.value?.trim() || '';
        const time = timeInput?.value?.trim() || '07:30';
        const res = await api('/api/automations/rules', {
          method: 'POST',
          body: JSON.stringify({
            name,
            trigger: { type: 'schedule', time, days: ['daily'] },
            action: { type: 'notify', title: name, message: `Planlagt påmindelse kl. ${time}: ${name}` },
          }),
        });
        if (nameInput) nameInput.value = '';
        renderAutomations(res.automations);
        toast(`Daglig tidsplan oprettet: ${res.rule?.name}`);
      } catch (error) { toast(error.message); } finally { if (btn) btn.disabled = false; }
    });

    byId('email-sort-propose-btn')?.addEventListener('click', async () => {
      const btn = byId('email-sort-propose-btn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/email/sort/propose', { method: 'POST', body: JSON.stringify({ account: 'personal', limit: 20 }) });
        renderEmailAssistant(res.email);
        toast(res.batch ? `Batch-sorteringsforslag klar (${res.batch.moves.length} mails).` : (res.message || 'Ingen mails at sortere.'));
      } catch (error) { toast(error.message); } finally { if (btn) btn.disabled = false; }
    });

    byId('email-assistant-ingest-btn')?.addEventListener('click', async () => {
      const btn = byId('email-assistant-ingest-btn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/email/assistant/ingest', { method: 'POST', body: JSON.stringify({ limit: 15 }) });
        renderEmailAssistant(res.email);
        toast(`ASTINUS-mail behandlet: ${res.processed || 0} nye (${res.receiptsAdded || 0} kvitteringer · ${res.documentsAdded || 0} dokumenter · ${res.quickCaptured || 0} fanget).`);
      } catch (error) { toast(error.message); } finally { if (btn) btn.disabled = false; }
    });

    byId('email-draft-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const toInput = byId('email-draft-to');
      const subInput = byId('email-draft-subject');
      const bodyInput = byId('email-draft-body');
      const btn = byId('email-draft-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/email/drafts', {
          method: 'POST',
          body: JSON.stringify({
            account: 'personal',
            to: toInput?.value?.trim() || '',
            subject: subInput?.value?.trim() || '',
            body: bodyInput?.value?.trim() || '',
          }),
        });
        if (toInput) toInput.value = '';
        if (subInput) subInput.value = '';
        if (bodyInput) bodyInput.value = '';
        renderEmailAssistant(res.email);
        toast('E-mailudkast oprettet — klik Godkend & Send for at afsende.');
      } catch (error) { toast(error.message); } finally { if (btn) btn.disabled = false; }
    });

    byId('web-push-enable-btn')?.addEventListener('click', async () => {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        toast('Din browser understøtter ikke Web Push.');
        return;
      }
      try {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') {
          toast('Notifikationstilladelse blev ikke givet.');
          return;
        }
        const status = await api('/api/web-push/status?ensure=yes');
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(status.publicKey),
        });
        const jsonSub = sub.toJSON();
        const res = await api('/api/web-push/subscribe', {
          method: 'POST',
          body: JSON.stringify({ endpoint: jsonSub.endpoint, keys: jsonSub.keys, label: navigator.platform || 'Mobil PWA' }),
        });
        renderWebPush(res.webPush);
        toast('Mobil Web Push (VAPID) aktiveret på denne enhed.');
      } catch (error) { toast(error.message); }
    });

    byId('web-push-test-btn')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/web-push/test', { method: 'POST', body: '{}' });
        renderWebPush(res.webPush);
        toast(`Web Push test sendt (${res.sent || 0} leveret, ${res.failed || 0} fejlet).`);
      } catch (error) { toast(error.message); }
    });

    byId('subagent-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const titleInput = byId('subagent-title');
      const promptInput = byId('subagent-prompt');
      const btn = byId('subagent-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/subagents', {
          method: 'POST',
          body: JSON.stringify({
            title: titleInput?.value?.trim() || '',
            prompt: promptInput?.value?.trim() || '',
            notify: true,
          }),
        });
        if (titleInput) titleInput.value = '';
        if (promptInput) promptInput.value = '';
        renderSubagents(res.jobs);
        toast(`Subagent startet: ${res.job?.title}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('automation-rule-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nameInput = byId('automation-rule-name');
      const dk2Input = byId('automation-rule-dk2');
      const btn = byId('automation-rule-submit');
      if (btn) btn.disabled = true;
      try {
        const maxDkk = Number(dk2Input?.value);
        const name = nameInput?.value?.trim() || '';
        const res = await api('/api/automations/rules', {
          method: 'POST',
          body: JSON.stringify({
            name,
            trigger: { type: 'dk2_price_below', maxDkkPerKwh: maxDkk },
            action: { type: 'notify', title: name, message: `DK2-elprisen er nu under ${maxDkk} kr/kWh.` },
          }),
        });
        if (nameInput) nameInput.value = '';
        if (dk2Input) dk2Input.value = '';
        renderAutomations(res.automations);
        toast(`Automatiseringsregel oprettet: ${res.rule?.name}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('webhook-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nameInput = byId('webhook-name');
      const notice = byId('webhook-secret-notice');
      const btn = byId('webhook-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/automations/webhooks', {
          method: 'POST',
          body: JSON.stringify({ name: nameInput?.value?.trim() || '', action: 'quick_capture' }),
        });
        if (nameInput) nameInput.value = '';
        renderAutomations(res.automations);
        if (notice && res.secret && res.webhook?.id) {
          notice.replaceChildren(el('div', { className: 'list-row' },
            el('div', { className: 'stack-sm' },
              el('strong', { text: 'Engangshemmelighed (vises kun nu · iOS Genvej)' }),
              el('span', { className: 'muted small-text', text: `POST ${globalThis.location?.origin || ''}/api/webhooks/${res.webhook.id} · Bearer ${res.secret}` }),
            ),
          ));
        }
        toast(`Webhook oprettet: ${res.webhook?.name}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('archive-wrapup-btn')?.addEventListener('click', async () => {
      const btn = byId('archive-wrapup-btn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/archive/wrap-up', { method: 'POST', body: JSON.stringify({ limit: 40 }) });
        toast(`Opsamling kørt: ${res.pulseAdded || 0} Pulse-punkter · ${res.claimsProposed || 0} hukommelsesforslag.`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('archive-search-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const input = byId('archive-search-input');
      const btn = byId('archive-search-submit');
      const query = input?.value?.trim() || '';
      if (!query) return;
      if (btn) btn.disabled = true;
      try {
        const res = await api(`/api/archive/search?q=${encodeURIComponent(query)}&limit=8`);
        renderArchiveResults(res);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('agents-refresh')?.addEventListener('click', () => {
      refresh().then(() => toast('Agentstatus opdateret.')).catch(error => toast(error.message));
    });

    return Object.freeze({ refresh });
  }

  globalThis.JarvisAgentsView = Object.freeze({ mount });
})();
