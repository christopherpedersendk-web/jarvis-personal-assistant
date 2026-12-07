// View 3: Home & Network Traffic-Light Dashboard (Hjem & Netværk)
// Exports window.JarvisHome (pure connection helpers) and window.JarvisHomeView.
// Never auto-calls 409 CAPABILITY_DEFERRED Hue/Sonos HTTP control endpoints.
(() => {
  globalThis.JarvisHome = Object.freeze({
    connection(status = {}) {
      const labels = {
        not_configured: 'Ikke sat op',
        not_verified: 'Opsat · forbindelse endnu ikke kontrolleret',
        connected: 'Forbundet',
        stale: 'Forbindelsesstatus er forældet',
        expired_login: 'Login eller tilladelse kræver kontrol',
        unavailable: 'Midlertidigt utilgængelig',
      };
      return {
        label: labels[status.connectionState] || 'Forbindelse ukendt',
        checkedAt: status.lastCheckedAt || null,
        successfulAt: status.lastSuccessfulAt || null,
        error: status.lastError || '',
      };
    },
    confirmed(result) {
      return (result?.ok === true && (!result.outcome || result.outcome === 'completed') && (!result.status || result.status === 'completed'))
        || (result?.alreadyRecorded === true && result?.status === 'completed');
    },
  });

  if (typeof document === 'undefined') return;

  const STATUS_LABELS = {
    green: 'Grøn · OK',
    yellow: 'Gul · Advarsel',
    red: 'Rød · Kritisk',
    unknown: 'Ikke opsat',
  };

  function mount({ onAskChat }) {
    const { api, toast, el, pill, formatTime, getToken } = globalThis.JarvisApi;
    const byId = id => document.getElementById(id);

    function indicatorCard(item) {
      const level = ['green', 'yellow', 'red'].includes(item.status) ? item.status : 'neutral';
      return el('article', { className: 'card stack-sm' },
        el('div', { className: 'card-head' },
          el('strong', { text: item.label || item.id }),
          pill(level, STATUS_LABELS[item.status] || 'Ikke opsat'),
        ),
        item.value ? el('span', { className: 'metric-strong', text: String(item.value) }) : null,
        item.detail ? el('p', { className: 'muted small-text', text: String(item.detail) }) : null,
      );
    }

    function renderQuickControls(smartHome) {
      const host = byId('home-quick-controls');
      if (!host) return;
      host.replaceChildren();

      const hueConn = globalThis.JarvisHome.connection(smartHome?.hue || {});
      const sonosConn = globalThis.JarvisHome.connection(smartHome?.sonos || {});
      const googleStatus = smartHome?.google?.status || 'Under forberedelse via LAN-agent';

      host.append(
        el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: 'Philips Hue · Sonos · Google Home' }),
            el('span', {
              className: 'muted small-text',
              text: `Hue: ${hueConn.label} · Sonos: ${sonosConn.label} · Google: ${googleStatus}`,
            }),
          ),
          pill('neutral', 'Styres via Chat / LAN-agent'),
        ),
      );

      const prompts = [
        { label: 'Tænd lyset i stuen', prompt: 'Tænd lyset i stuen' },
        { label: 'Sæt Sonos på pause', prompt: 'Sæt Sonos på pause' },
        { label: 'Tjek sensorer & batterier', prompt: 'Giv mig status på luftkvalitet, temperatur og batterier i hjemmet' },
        { label: 'Tjek Pi-hole & netværk', prompt: 'Tjek Pi-hole DNS og sikkerhedsadvarsler på netværket' },
      ];

      const btnRow = el('div', { className: 'row-actions' });
      for (const item of prompts) {
        btnRow.append(el('button', {
          type: 'button',
          className: 'secondary compact-btn',
          text: item.label,
          onClick: () => onAskChat(item.prompt),
        }));
      }
      host.append(btnRow);
    }

    function renderEvents(events) {
      const host = byId('home-events-list');
      if (!host) return;
      host.replaceChildren();
      const recent = (events || []).slice(0, 5);
      if (!recent.length) {
        host.append(el('p', { className: 'muted small-text', text: 'Ingen registrerede hændelser endnu.' }));
        return;
      }
      for (const ev of recent) {
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: ev.label || 'Hændelse' }),
            ev.detail ? el('span', { className: 'muted small-text', text: ev.detail }) : null,
          ),
          el('span', {
            className: 'muted small-text',
            text: `${ev.source === 'test' ? 'Test · ' : ''}${formatTime(ev.at)}`,
          }),
        ));
      }
    }

    async function refresh() {
      if (!getToken()) return;
      const [healthRes, homeRes] = await Promise.allSettled([
        api('/api/home-network-health'),
        api('/api/smart-home'),
      ]);

      const report = healthRes.status === 'fulfilled' ? healthRes.value : null;
      const smartHome = homeRes.status === 'fulfilled' ? homeRes.value : null;

      // Overall traffic-light banner
      const banner = byId('home-overall-banner');
      if (banner) {
        const overall = report?.overall || 'unknown';
        const dotClass = ['green', 'yellow', 'red'].includes(overall) ? `dot-${overall}` : 'dot-neutral';
        banner.replaceChildren(
          el('div', { className: 'banner-lamp-row' },
            el('span', { className: `lamp-lg ${dotClass}`, 'aria-hidden': 'true' }),
            el('div', { className: 'stack-sm' },
              el('strong', { text: `Samlet status: ${STATUS_LABELS[overall] || 'Ikke opsat'}` }),
              el('span', {
                className: 'muted small-text',
                text: report
                  ? `Grøn: ${report.counts?.green || 0} · Gul: ${report.counts?.yellow || 0} · Rød: ${report.counts?.red || 0}${report.observedAt ? ` · Opdateret ${formatTime(report.observedAt)}` : ''}`
                  : 'Kunne ikke hente trafiklys-status.',
              }),
            ),
          ),
          pill(overall === 'unknown' ? 'neutral' : overall, report?.configured ? 'LAN-agent forbundet' : 'LAN-agent ikke opsat'),
        );
      }

      // Hjem & Sensorer grid
      const sensorsGrid = byId('home-sensors-grid');
      if (sensorsGrid) {
        sensorsGrid.replaceChildren();
        const homeIndicators = report?.home?.indicators || [];
        if (homeIndicators.length) {
          for (const ind of homeIndicators) sensorsGrid.append(indicatorCard(ind));
        } else {
          const fallback = [
            { id: 'hue', label: 'Philips Hue', status: smartHome?.hue?.connectionState === 'connected' ? 'green' : 'unknown', detail: globalThis.JarvisHome.connection(smartHome?.hue).label },
            { id: 'sonos', label: 'Sonos', status: smartHome?.sonos?.connectionState === 'connected' ? 'green' : 'unknown', detail: globalThis.JarvisHome.connection(smartHome?.sonos).label },
            { id: 'google', label: 'Google Home / Nest', status: 'unknown', detail: smartHome?.google?.status || 'Afventer LAN-agent' },
            { id: 'ikea', label: 'IKEA Luft, Klima & Batteri', status: 'unknown', detail: 'Tilslut Raspberry Pi LAN-agent for live sensordata.' },
          ];
          for (const ind of fallback) sensorsGrid.append(indicatorCard(ind));
        }
      }

      // Netværk & Sikkerhed grid
      const netGrid = byId('network-security-grid');
      if (netGrid) {
        netGrid.replaceChildren();
        const netIndicators = report?.network?.indicators || [];
        if (netIndicators.length) {
          for (const ind of netIndicators) netGrid.append(indicatorCard(ind));
        } else {
          const fallback = [
            { id: 'pihole', label: 'Pi-hole DNS', status: 'unknown', detail: 'Ikke forbundet' },
            { id: 'security', label: 'ARP · Fail2Ban · SSH', status: 'unknown', detail: 'Ikke forbundet' },
            { id: 'pi-host', label: 'Raspberry Pi LAN Agent', status: 'unknown', detail: 'Konfigurér JARVIS_LAN_AGENT_URL i .env' },
          ];
          for (const ind of fallback) netGrid.append(indicatorCard(ind));
        }
      }

      renderQuickControls(smartHome);
      renderEvents(smartHome?.events || []);
      await refreshDocuments();
    }

    function renderDocuments(documents) {
      const host = byId('doc-vault-list');
      if (!host) return;
      host.replaceChildren();
      const list = Array.isArray(documents) ? documents : [];
      if (!list.length) {
        host.append(el('p', { className: 'muted small-text', text: 'Ingen husstandsdokumenter gemt endnu.' }));
        return;
      }
      for (const doc of list) {
        const kb = Math.max(1, Math.round((Number(doc.sizeBytes) || 0) / 1024));
        const actions = el('div', { className: 'row-actions' },
          doc.hasFile
            ? el('a', {
                className: 'ghost compact-btn',
                href: `/api/documents/${encodeURIComponent(doc.id)}/file`,
                text: 'Hent',
              })
            : null,
          el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Slet',
            onClick: async () => {
              try {
                const res = await api(`/api/documents/${encodeURIComponent(doc.id)}`, { method: 'DELETE' });
                renderDocuments(res.documents || []);
                toast('Dokument slettet.');
              } catch (error) {
                toast(error.message);
              }
            },
          }),
        );
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('div', { className: 'row-actions' },
              el('strong', { text: doc.title }),
              pill('neutral', doc.category || 'andet'),
            ),
            el('span', {
              className: 'muted small-text',
              text: `${doc.filename} · ${kb} KB · ${doc.chunkCount} afsnit · ${formatTime(doc.uploadedAt)}`,
            }),
          ),
          actions,
        ));
      }
    }

    function renderDocumentSearchResults(result) {
      const host = byId('doc-search-results');
      if (!host) return;
      host.replaceChildren();
      if (!result) return;
      const matches = Array.isArray(result.matches) ? result.matches : [];
      if (!matches.length) {
        host.append(el('p', { className: 'muted small-text', text: `Ingen træffere i dokumentboksen for "${result.query}".` }));
        return;
      }
      for (const match of matches) {
        host.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('div', { className: 'row-actions' },
              el('strong', { text: match.title }),
              pill('neutral', `${match.category} · #${match.chunkIndex + 1}`),
            ),
            el('span', { className: 'small-text', text: match.snippet || match.text }),
          ),
        ));
      }
    }

    async function refreshDocuments() {
      if (!getToken()) return;
      try {
        const res = await api('/api/documents');
        renderDocuments(res.documents || []);
      } catch {
        // Keep view resilient if documents endpoint is unavailable
      }
    }

    byId('doc-upload-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const fileInput = byId('doc-upload-file');
      const titleInput = byId('doc-upload-title');
      const categoryInput = byId('doc-upload-category');
      const submitBtn = byId('doc-upload-submit');
      const file = fileInput?.files?.[0];
      if (!file) {
        toast('Vælg en PDF-, TXT- eller Markdown-fil først.');
        return;
      }
      if (submitBtn) submitBtn.disabled = true;
      try {
        const dataBase64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Kunne ikke læse filen.'));
          reader.readAsDataURL(file);
        });
        const res = await api('/api/documents/upload', {
          method: 'POST',
          body: JSON.stringify({
            title: titleInput?.value?.trim() || '',
            category: categoryInput?.value?.trim() || 'andet',
            filename: file.name,
            contentType: file.type || '',
            dataBase64,
          }),
        });
        if (titleInput) titleInput.value = '';
        if (categoryInput) categoryInput.value = '';
        if (fileInput) fileInput.value = '';
        renderDocuments(res.documents || []);
        toast(`Dokument gemt og indekseret (${res.document?.chunkCount || 0} afsnit).`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    byId('doc-search-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const input = byId('doc-search-input');
      const query = input?.value?.trim() || '';
      if (!query) {
        renderDocumentSearchResults(null);
        return;
      }
      try {
        const res = await api(`/api/documents/search?q=${encodeURIComponent(query)}&limit=6`);
        renderDocumentSearchResults(res);
      } catch (error) {
        toast(error.message);
      }
    });

    byId('doc-search-clear')?.addEventListener('click', () => {
      const input = byId('doc-search-input');
      if (input) input.value = '';
      renderDocumentSearchResults(null);
    });

    byId('home-refresh')?.addEventListener('click', () => {
      refresh().then(() => toast('Hjem & Netværk opdateret.')).catch(error => toast(error.message));
    });

    byId('home-test-event')?.addEventListener('click', async () => {
      const btn = byId('home-test-event');
      btn.disabled = true;
      try {
        await api('/api/smart-home/test-event', {
          method: 'POST',
          body: JSON.stringify({ kind: 'doorbell', label: 'Dørklokke (test)' }),
        });
        toast('Test-hændelse registreret.');
        await refresh();
      } catch (error) {
        toast(error.message);
      } finally {
        btn.disabled = false;
      }
    });

    return Object.freeze({ refresh });
  }

  globalThis.JarvisHomeView = Object.freeze({ mount });
})();
