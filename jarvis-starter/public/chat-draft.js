// Durable chat draft manager.
// Preserves drafts across navigation/reloads without persisting sensitive values,
// never auto-retries on unknown server outcomes, and clears on logout.
(() => {
  const KEY = 'jarvis:v5:chat-draft';
  const sensitive = text => /\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{16,})\b|\beyJ[\w-]{12,}\.[\w-]{10,}\.[\w-]{10,}\b|PRIVATE KEY|Authorization\s*:\s*Bearer|\b(?:api[_ -]?key|password|adgangskode|token|secret|cpr|personnummer)\s*[:=]|https?:\/\/[^/\s]+@/i.test(text);

  function normalizeContext(value) {
    if (!value || typeof value.label !== 'string' || !value.label.trim() || value.label.length > 160 || /[\r\n\x00-\x1f]/.test(value.label)) {
      return null;
    }
    const sourceId = typeof value.sourceId === 'string' && value.sourceId.length <= 2000 && !/[\r\n\x00-\x1f]/.test(value.sourceId)
      ? value.sourceId
      : null;
    if (sensitive(value.label) || (sourceId && sensitive(sourceId))) return null;
    return Object.freeze({ label: value.label, sourceId });
  }

  function compose(text, context) {
    const selected = normalizeContext(context);
    if (!selected) return text;
    return `[Brugervalgt kontekst: ${selected.label}]${selected.sourceId ? `\n[Kilde-ID: ${selected.sourceId}]` : '\n[Sidekontekst; intet enkelt objekt valgt]'}\n\n${text}`;
  }

  function attach({
    document,
    api,
    refresh,
    getToken,
    getStorage = () => globalThis.sessionStorage,
    getContext = () => null,
    setContext = () => {},
    canSend = () => true,
    streamMessage = null,
    onReply = null,
  }) {
    const field = document.getElementById('message');
    const form = document.getElementById('message-form');
    const send = document.getElementById('send');
    const logoutButtons = [document.getElementById('logout'), document.getElementById('logout-settings')].filter(Boolean);

    const status = document.createElement('p');
    status.id = 'chat-draft-status';
    status.className = 'muted small-text';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;

    const review = document.createElement('button');
    review.type = 'button';
    review.className = 'secondary';
    review.hidden = true;
    review.textContent = 'Jeg har gennemgået udfaldet – behold kladden';

    form.after(status, review);

    let busy = false;
    let blocked = false;
    let generation = 0;
    let storageFailed = false;

    const message = text => {
      status.textContent = text;
      status.hidden = !text;
    };

    const updateControls = () => {
      send.disabled = busy || blocked || !canSend();
      send.textContent = busy ? 'Tænker …' : 'Send ↗';
      review.hidden = !blocked || busy;
    };

    function persist() {
      if (!getToken()) return;
      try {
        const storage = getStorage();
        const text = sensitive(field.value) ? '' : field.value.slice(0, 5000);
        const context = normalizeContext(getContext());
        if (text || busy || blocked || context) {
          storage.setItem(KEY, JSON.stringify({ text, context, pending: busy, requiresReview: blocked }));
        } else {
          storage.removeItem(KEY);
        }
        storageFailed = false;
      } catch {
        storageFailed = true;
      }
    }

    const unknown = error => {
      blocked = true;
      updateControls();
      persist();
      const reason = /^CHAT_[A-Z_]+$/.test(error?.code || '') ? `${error.message}. ` : '';
      message(reason + 'Beskedens udfald er ikke bekræftet. Den kan have udført handlinger. Kladden er bevaret; gennemgå historikken, før du sender en ny anmodning.');
    };

    try {
      const saved = getToken() ? JSON.parse(getStorage().getItem(KEY) || 'null') : null;
      if (saved && typeof saved.text === 'string' && saved.text.length <= 5000 && !sensitive(saved.text)) {
        field.value = saved.text;
        setContext(normalizeContext(saved.context));
        if (saved.pending === true || saved.requiresReview === true) unknown();
        else if (saved.text) message('Uafsendt kladde gendannet fra denne browserfane.');
      }
    } catch { /* Blocked or malformed storage never prevents chatting. */ }

    document.addEventListener('jarvis:chat-context-change', () => {
      if (!busy && !blocked) persist();
    });
    document.addEventListener('jarvis:refreshed', updateControls);

    field.addEventListener('input', () => {
      persist();
      updateControls();
      if (blocked) return;
      message(sensitive(field.value)
        ? 'Denne tekst kan indeholde følsomme oplysninger og gemmes kun i hukommelsen på denne side.'
        : storageFailed
          ? 'Browseren kunne ikke gemme kladden. Teksten er bevaret på denne side.'
          : busy
            ? 'Den afsendte besked behandles. Nye ændringer bevares som kladde.'
            : field.value
              ? 'Uafsendt kladde – bevares ved navigation og opdatering.'
              : '');
    });

    field.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        submit(event);
      }
    });

    review.addEventListener('click', () => {
      if (busy) return;
      blocked = false;
      persist();
      updateControls();
      field.focus();
      message('Kladden er bevaret efter gennemgang. En ny besked er en ny anmodning.');
    });

    async function submit(event) {
      event?.preventDefault();
      if (busy || blocked || !getToken()) return;
      if (!canSend()) {
        message('Samtalen mangler AI-opsætning. Din kladde er bevaret; se Agenter & Indstillinger.');
        return;
      }
      const submitted = field.value;
      const text = submitted.trim();
      const auth = getToken();
      const epoch = generation;
      const selectedContext = normalizeContext(getContext());
      const outgoing = compose(text, selectedContext);
      if (!text || outgoing.length > 5000) {
        message('Beskeden må fylde mellem 1 og 5.000 tegn.');
        return;
      }
      const current = () => generation === epoch && getToken() === auth;
      busy = true;
      updateControls();
      persist();
      message('Beskeden behandles …');
      let acknowledged = false;
      try {
        let replyPayload = null;
        if (typeof streamMessage === 'function') {
          replyPayload = await streamMessage(outgoing, stepLabel => {
            if (current() && stepLabel) message(stepLabel);
          });
        } else {
          replyPayload = await api('/api/message', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: outgoing }),
          });
        }
        if (!current()) return;
        acknowledged = true;
        busy = false;
        if (field.value === submitted) field.value = '';
        persist();
        message(field.value ? 'Beskeden er gennemført. Din nyere kladde er bevaret.' : 'Beskeden er gennemført.');
        try {
          await refresh();
        } catch {
          if (current()) message('Beskeden er gennemført, men historikken kunne ikke opdateres.');
        }
        if (current() && typeof onReply === 'function') {
          const answer = replyPayload?.answer || replyPayload?.reply || '';
          const execution = replyPayload?.execution || replyPayload?.toolTrace || replyPayload?.provider || replyPayload?.unavailableIntegrations
            ? replyPayload
            : null;
          if (answer || execution) onReply({ prompt: text, answer, execution });
        }
      } catch (error) {
        if (!current()) return;
        busy = false;
        if (error.outcome === 'no_actions' && /^(?:CHAT|LOCAL_PRIVACY|LOCAL_ONLY|BROWSER_RESEARCH)_[A-Z_]+$/.test(error.code || '')) {
          persist();
          message(`${error.message} Din kladde er bevaret; der er ikke genforsøgt.`);
        } else if (error.outcome !== 'unknown' && [400, 401, 403, 413, 422].includes(error.status)) {
          persist();
          message(`Beskeden blev afvist før behandling: ${error.message}. Din kladde er bevaret.`);
        } else {
          unknown(error);
        }
      } finally {
        if (current()) {
          busy = false;
          updateControls();
          if (acknowledged) persist();
        }
      }
    }

    function clearDraft() {
      generation++;
      busy = false;
      blocked = false;
      field.value = '';
      setContext(null);
      message('');
      updateControls();
      try { getStorage().removeItem(KEY); } catch { /* ignore */ }
    }

    form.addEventListener('submit', submit);
    for (const btn of logoutButtons) btn.addEventListener('click', clearDraft);
    globalThis.addEventListener?.('beforeunload', event => {
      if (busy || blocked || field.value) {
        event.preventDefault();
        event.returnValue = '';
      }
    });

    updateControls();
    return { submit, clearDraft };
  }

  globalThis.JarvisChat = Object.freeze({ attach, compose, normalizeContext });
})();
