// Extracted Kiosk Controller UI module for ASTINUS v9.3.0 (from view-agents.js).
(() => {
  function create({ api, toast, el, pill, byId }) {
    const kioskState = {
      layout: null,
      meta: null,
      preview: null,
      devices: [],
      selectedDeviceId: '',
      selectedBoard: 'guition-4848s040',
      activePageIdx: 0,
      dirty: false,
    };

    function kioskWidgetMeta(type) {
      return (kioskState.meta?.widgetCatalog || []).find(w => w.type === type) || { type, label: type, defaultTitle: type, targetHint: '' };
    }

    function kioskTargetValue(widget) {
      const cfg = widget?.config || {};
      switch (widget?.type) {
        case 'hue_scene': return cfg.sceneId || '';
        case 'ha_action': return cfg.entityId ? `${cfg.domain || 'light'}.${cfg.service || 'toggle'}:${cfg.entityId}` : '';
        case 'quick_playbook': return cfg.playbookId || '';
        case 'quick_capture_btn': return cfg.text || '';
        case 'transit_next': return cfg.stopQuery || '';
        default: return '';
      }
    }

    function applyKioskTargetValue(widget, rawVal) {
      const val = String(rawVal || '').trim();
      if (!widget.config || typeof widget.config !== 'object') widget.config = {};
      switch (widget.type) {
        case 'hue_scene':
          widget.config = { sceneId: val };
          break;
        case 'ha_action': {
          const parts = val.split(':');
          const left = (parts[0] || '').split('.');
          widget.config = {
            domain: (left[0] || 'light').trim(),
            service: (left[1] || 'toggle').trim(),
            entityId: (parts[1] || '').trim(),
          };
          break;
        }
        case 'quick_playbook':
          widget.config = { playbookId: val };
          break;
        case 'quick_capture_btn':
          widget.config = { text: val };
          break;
        case 'transit_next':
          widget.config = { stopQuery: val };
          break;
        default:
          widget.config = {};
      }
    }

    function renderKioskPreview() {
      const frame = byId('kiosk-preview-frame');
      const layout = kioskState.layout;
      if (!frame || !layout) return;
      const theme = layout.theme || 'dark';
      const is480x320 = kioskState.selectedBoard === 'generic-480x320';
      frame.className = `kiosk-preview-frame kiosk-theme-${theme}${is480x320 ? ' kiosk-preview-480x320' : ''}`;

      const pages = Array.isArray(layout.pages) && layout.pages.length ? layout.pages : [{ id: 'home', title: 'Overblik', widgets: [] }];
      const pIdx = Math.max(0, Math.min(kioskState.activePageIdx, pages.length - 1));
      kioskState.activePageIdx = pIdx;
      const activePage = pages[pIdx];
      const livePage = kioskState.preview?.layout?.pages?.[pIdx] || null;
      const liveHdr = kioskState.preview?.layout?.header || [];

      const headerBar = el('div', { className: 'kiosk-preview-header' });
      const headerItems = Array.isArray(layout.headerWidgets) && layout.headerWidgets.length ? layout.headerWidgets : ['clock'];
      for (const hType of headerItems.slice(0, 3)) {
        const liveMatch = liveHdr.find(h => h.type === hType);
        const fallback = hType === 'clock' ? '08:15' : hType === 'weather' ? '8°C' : hType === 'dk2_price' ? '1,25 kr' : hType === 'alerts' ? '0 godk.' : 'I dag';
        headerBar.append(el('span', { text: liveMatch?.text || fallback }));
      }

      const grid = el('div', { className: `kiosk-preview-grid kiosk-cols-${layout.columns === 3 ? 3 : 2}` });
      for (let i = 0; i < (activePage.widgets || []).length; i++) {
        const w = activePage.widgets[i];
        const liveTile = (livePage?.tiles || []).find(t => t.id === w.id) || null;
        const meta = kioskWidgetMeta(w.type);
        const valText = liveTile?.value || (meta.interactive ? 'Tryk' : 'Live data');
        const subText = liveTile?.sub || kioskTargetValue(w) || meta.label;
        grid.append(el('div', { className: 'kiosk-preview-tile' },
          el('span', { className: 'kiosk-preview-tile-title', text: w.type === 'transit_next' && liveTile?.title || w.title || meta.defaultTitle }),
          el('span', { className: 'kiosk-preview-tile-val', text: valText }),
          el('span', { className: 'kiosk-preview-tile-sub', text: subText }),
        ));
      }

      const footer = el('div', { className: 'kiosk-preview-footer' },
        el('span', { text: pages.length > 1 ? '< Side' : (is480x320 ? '4" 480×320' : '4" 480×480') }),
        el('span', { text: `${activePage.title} (${pIdx + 1}/${pages.length})` }),
        el('span', { text: pages.length > 1 ? 'Side >' : `${layout.refreshSeconds || 30}s` }),
      );

      frame.replaceChildren(headerBar, grid, footer);
    }

    function renderKioskLayoutEditor() {
      const layout = kioskState.layout;
      if (!layout) return;

      const targetRow = byId('kiosk-target-row');
      if (targetRow) {
        targetRow.replaceChildren();
        const devices = kioskState.devices || [];
        targetRow.append(el('button', {
          type: 'button',
          className: `${!kioskState.selectedDeviceId ? 'primary' : 'ghost'} compact-btn`,
          text: 'Layout: Standard (alle)',
          onClick: () => {
            kioskState.selectedDeviceId = '';
            kioskState.layout = structuredClone(kioskState.meta?.layout);
            kioskState.activePageIdx = 0;
            kioskState.dirty = false;
            renderKioskLayoutEditor();
          },
        }));
        for (const dev of devices) {
          targetRow.append(el('button', {
            type: 'button',
            className: `${kioskState.selectedDeviceId === dev.id ? 'primary' : 'ghost'} compact-btn`,
            text: `${dev.name}${dev.hasLayoutOverride ? ' ★' : ''}`,
            onClick: () => {
              kioskState.selectedDeviceId = dev.id;
              kioskState.layout = structuredClone(dev.layoutOverride || kioskState.meta?.layout);
              kioskState.activePageIdx = 0;
              kioskState.dirty = false;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      const boardsRow = byId('kiosk-boards-row');
      if (boardsRow) {
        boardsRow.replaceChildren();
        const boards = kioskState.meta?.boards || [
          { id: 'guition-4848s040', label: 'Guition 4848S040' },
          { id: 'waveshare-4inch-s3', label: 'Waveshare 4" S3' },
          { id: 'sunton-4848s040', label: 'Sunton 4" RGB' },
          { id: 'generic-480x320', label: '4" 480×320 Landskab' },
          { id: 'generic-480x480', label: 'Generisk 480×480' },
        ];
        for (const b of boards) {
          boardsRow.append(el('button', {
            type: 'button',
            className: `${kioskState.selectedBoard === b.id ? 'secondary' : 'ghost'} compact-btn`,
            text: `Board: ${b.label}`,
            onClick: () => {
              kioskState.selectedBoard = b.id;
              renderKioskLayoutEditor();
              renderKioskPreview();
            },
          }));
        }
      }

      const presetsRow = byId('kiosk-presets-row');
      if (presetsRow) {
        presetsRow.replaceChildren();
        const presets = kioskState.meta?.presets || [
          { preset: 'balanced', label: 'Balanceret' },
          { preset: 'morning', label: 'Morgen' },
          { preset: 'smarthome', label: 'Smart Home' },
          { preset: 'family', label: 'Familie' },
        ];
        for (const p of presets) {
          presetsRow.append(el('button', {
            type: 'button',
            className: `${layout.preset === p.preset ? 'primary' : 'secondary'} compact-btn`,
            text: p.label,
            onClick: async () => {
              try {
                const res = await api('/api/config/center/kiosk/layout', {
                  method: 'POST',
                  body: JSON.stringify({
                    preset: p.preset,
                    ...(kioskState.selectedDeviceId ? { deviceId: kioskState.selectedDeviceId } : {}),
                  }),
                });
                kioskState.dirty = false;
                kioskState.activePageIdx = 0;
                renderKioskController(res.kiosk, res.preview);
                toast(`Skærmlayout skiftet til ${p.label}.`);
              } catch (error) { toast(error.message); }
            },
          }));
        }
      }

      const styleRow = byId('kiosk-style-row');
      if (styleRow) {
        styleRow.replaceChildren();
        const themeLabels = { dark: 'Tema: Mørk', light: 'Tema: Lys', midnight: 'Tema: Midnat' };
        for (const t of ['dark', 'light', 'midnight']) {
          styleRow.append(el('button', {
            type: 'button',
            className: `${layout.theme === t ? 'primary' : 'ghost'} compact-btn`,
            text: themeLabels[t],
            onClick: () => {
              layout.theme = t;
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
        for (const cols of [2, 3]) {
          styleRow.append(el('button', {
            type: 'button',
            className: `${layout.columns === cols ? 'primary' : 'ghost'} compact-btn`,
            text: `${cols} kolonner`,
            onClick: () => {
              layout.columns = cols;
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      const headerRow = byId('kiosk-header-row');
      if (headerRow) {
        headerRow.replaceChildren();
        const headers = kioskState.meta?.headerWidgets || [
          { id: 'clock', label: 'Ur' },
          { id: 'weather', label: 'Vejr' },
          { id: 'dk2_price', label: 'DK2 Elpris' },
          { id: 'alerts', label: 'Godkendelser' },
          { id: 'date', label: 'Dato' },
        ];
        const activeSet = new Set(layout.headerWidgets || ['clock']);
        for (const h of headers) {
          const active = activeSet.has(h.id);
          headerRow.append(el('button', {
            type: 'button',
            className: `${active ? 'secondary' : 'ghost'} compact-btn`,
            text: `${active ? '✓ ' : '+ '}Top: ${h.label}`,
            onClick: () => {
              const cur = Array.isArray(layout.headerWidgets) ? [...layout.headerWidgets] : ['clock'];
              if (cur.includes(h.id)) {
                if (cur.length <= 1) return;
                layout.headerWidgets = cur.filter(x => x !== h.id);
              } else {
                if (cur.length >= 3) cur.shift();
                cur.push(h.id);
                layout.headerWidgets = cur;
              }
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      const setNum = (id, val) => {
        const node = byId(id);
        if (node && document.activeElement !== node) node.value = val ?? '';
      };
      setNum('kiosk-refresh-sec', layout.refreshSeconds ?? 30);
      setNum('kiosk-night-start', layout.nightMode?.startHour ?? 22);
      setNum('kiosk-night-end', layout.nightMode?.endHour ?? 7);
      setNum('kiosk-night-bright', layout.nightMode?.brightness ?? 15);
      const nightCheck = byId('kiosk-night-enabled');
      if (nightCheck && document.activeElement !== nightCheck) nightCheck.checked = layout.nightMode?.enabled !== false;

      const pages = Array.isArray(layout.pages) && layout.pages.length ? layout.pages : [];
      if (kioskState.activePageIdx >= pages.length) kioskState.activePageIdx = Math.max(0, pages.length - 1);
      const activePage = pages[kioskState.activePageIdx];

      const pagesBar = byId('kiosk-pages-bar');
      if (pagesBar) {
        pagesBar.replaceChildren();
        pages.forEach((p, idx) => {
          pagesBar.append(el('button', {
            type: 'button',
            className: `${idx === kioskState.activePageIdx ? 'primary' : 'secondary'} compact-btn`,
            text: `${idx + 1}. ${p.title}`,
            onClick: () => {
              kioskState.activePageIdx = idx;
              renderKioskLayoutEditor();
            },
          }));
        });
        if (pages.length < 4) {
          pagesBar.append(el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: '+ Ny side',
            onClick: () => {
              pages.push({
                id: `page-${Date.now().toString(36)}`,
                title: `Side ${pages.length + 1}`,
                widgets: [{ id: `w-${Date.now().toString(36)}`, type: 'clock_weather', title: 'Vejr & Tid', config: {} }],
              });
              kioskState.activePageIdx = pages.length - 1;
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
        if (pages.length > 1) {
          pagesBar.append(el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: 'Fjern side',
            onClick: () => {
              pages.splice(kioskState.activePageIdx, 1);
              kioskState.activePageIdx = Math.max(0, kioskState.activePageIdx - 1);
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      const pageTitleInput = byId('kiosk-page-title-input');
      if (pageTitleInput && activePage && document.activeElement !== pageTitleInput) {
        pageTitleInput.value = activePage.title || '';
      }

      const tilesEditor = byId('kiosk-tiles-editor');
      if (tilesEditor && activePage) {
        tilesEditor.replaceChildren();
        const widgets = activePage.widgets || [];
        widgets.forEach((w, idx) => {
          const meta = kioskWidgetMeta(w.type);
          const titleInput = el('input', {
            type: 'text',
            maxlength: '28',
            value: w.title || meta.defaultTitle,
            placeholder: 'Felt-titel',
            'aria-label': `Titel for felt ${idx + 1}`,
          });
          titleInput.addEventListener('input', () => {
            w.title = titleInput.value;
            layout.preset = 'custom';
            kioskState.dirty = true;
            renderKioskPreview();
          });

          const fields = [titleInput];
          if (meta.targetHint) {
            const targetInput = el('input', {
              type: 'text',
              maxlength: '160',
              value: kioskTargetValue(w),
              placeholder: meta.targetHint,
              'aria-label': `${meta.label} mål`,
            });
            targetInput.addEventListener('input', () => {
              applyKioskTargetValue(w, targetInput.value);
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskPreview();
            });
            fields.push(targetInput);
          }

          const controls = el('div', { className: 'row-actions' },
            el('span', { className: 'pill pill-neutral', text: meta.label }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: '▲',
              'aria-label': 'Flyt op',
              disabled: idx === 0,
              onClick: () => {
                if (idx <= 0) return;
                [widgets[idx - 1], widgets[idx]] = [widgets[idx], widgets[idx - 1]];
                layout.preset = 'custom';
                kioskState.dirty = true;
                renderKioskLayoutEditor();
              },
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: '▼',
              'aria-label': 'Flyt ned',
              disabled: idx >= widgets.length - 1,
              onClick: () => {
                if (idx >= widgets.length - 1) return;
                [widgets[idx], widgets[idx + 1]] = [widgets[idx + 1], widgets[idx]];
                layout.preset = 'custom';
                kioskState.dirty = true;
                renderKioskLayoutEditor();
              },
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: 'Fjern',
              disabled: widgets.length <= 1,
              onClick: () => {
                if (widgets.length <= 1) return;
                widgets.splice(idx, 1);
                layout.preset = 'custom';
                kioskState.dirty = true;
                renderKioskLayoutEditor();
              },
            }),
          );

          tilesEditor.append(el('div', { className: 'stack-sm' },
            controls,
            el('div', { className: 'fields-grid' }, ...fields),
          ));
        });
      }

      const palette = byId('kiosk-widget-palette');
      if (palette && activePage) {
        palette.replaceChildren();
        const catalog = kioskState.meta?.widgetCatalog || [];
        const full = (activePage.widgets || []).length >= 6;
        for (const item of catalog) {
          palette.append(el('button', {
            type: 'button',
            className: 'ghost compact-btn',
            text: `+ ${item.label}`,
            disabled: full,
            onClick: () => {
              if ((activePage.widgets || []).length >= 6) return;
              activePage.widgets.push({
                id: `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                type: item.type,
                title: item.defaultTitle,
                config: {},
              });
              layout.preset = 'custom';
              kioskState.dirty = true;
              renderKioskLayoutEditor();
            },
          }));
        }
      }

      renderKioskPreview();
    }

    function renderKioskDevices(devices = []) {
      const pill = byId('kiosk-devices-pill');
      const list = byId('kiosk-devices-list');
      if (pill) {
        pill.textContent = `${devices.length} skærm${devices.length === 1 ? '' : 'e'}`;
        pill.className = `pill ${devices.length ? 'pill-green' : 'pill-neutral'}`;
      }
      if (!list) return;
      list.replaceChildren();
      if (!devices.length) {
        list.append(el('span', { className: 'muted small-text', text: 'Ingen 4" ESP32-skærme registreret endnu. Opret en enhed ovenfor for at få et krypteret device-token.' }));
        return;
      }
      for (const dev of devices) {
        const scopesText = (dev.scopes || []).join(', ');
        const seenText = dev.lastSeenAt ? ` · Sidst set ${new Date(dev.lastSeenAt).toLocaleTimeString('da-DK', { hour: '2-digit', minute: '2-digit' })}` : '';
        list.append(el('div', { className: 'list-row' },
          el('div', { className: 'stack-sm' },
            el('strong', { text: `${dev.name} (${dev.tokenHint || 'krypteret'})` }),
            el('span', { className: 'muted small-text', text: `Tilladelser: ${scopesText}${seenText}` }),
          ),
          el('div', { className: 'row-actions' },
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'YAML',
              onClick: () => showKioskEspHomeYaml(dev.id),
            }),
            el('button', {
              type: 'button',
              className: 'secondary compact-btn',
              text: 'Rotér',
              onClick: async () => {
                try {
                  const res = await api(`/api/config/center/kiosk/devices/${encodeURIComponent(dev.id)}/rotate`, { method: 'POST', body: '{}' });
                  showKioskTokenNotice(res.device?.name || dev.name, res.token);
                  renderKioskDevices(res.kiosk?.devices || []);
                  toast(`Nyt token genereret for ${dev.name}.`);
                } catch (error) { toast(error.message); }
              },
            }),
            el('button', {
              type: 'button',
              className: 'ghost compact-btn',
              text: 'Tilbagekald',
              onClick: async () => {
                try {
                  const res = await api(`/api/config/center/kiosk/devices/${encodeURIComponent(dev.id)}`, { method: 'DELETE' });
                  renderKioskDevices(res.kiosk?.devices || []);
                  toast(`Skærm tilbagekaldt: ${dev.name}`);
                } catch (error) { toast(error.message); }
              },
            }),
          ),
        ));
      }
    }

    function showKioskTokenNotice(name, token) {
      const notice = byId('kiosk-token-notice');
      if (!notice || !token) return;
      notice.replaceChildren(el('div', { className: 'list-row' },
        el('div', { className: 'stack-sm' },
          el('strong', { text: `Engangstoken til ${name} (vises kun nu · indsæt i ESPHome secrets.yaml)` }),
          el('span', { className: 'muted small-text mono-data', text: `astinus_kiosk_bearer: "Bearer ${token}"` }),
        ),
      ));
    }

    async function showKioskEspHomeYaml(deviceId = '') {
      const box = byId('kiosk-esphome-box');
      const pre = byId('kiosk-esphome-pre');
      const fname = byId('kiosk-esphome-filename');
      if (!box || !pre) return;
      try {
        const params = new URLSearchParams();
        const targetDevice = deviceId || kioskState.selectedDeviceId || '';
        if (targetDevice) params.set('deviceId', targetDevice);
        if (kioskState.selectedBoard) params.set('board', kioskState.selectedBoard);
        const qs = params.toString() ? `?${params.toString()}` : '';
        const res = await api(`/api/config/center/kiosk/esphome${qs}`);
        if (fname) fname.textContent = res.filename || 'astinus-kiosk.yaml';
        pre.textContent = res.yaml || '';
        box.hidden = false;
      } catch (error) { toast(error.message); }
    }

    function renderKioskController(kioskMeta, preview) {
      if (!kioskMeta) return;
      kioskState.meta = kioskMeta;
      kioskState.devices = kioskMeta.devices || [];
      if (preview) kioskState.preview = preview;
      if (kioskState.selectedDeviceId && !kioskState.devices.some(d => d.id === kioskState.selectedDeviceId)) {
        kioskState.selectedDeviceId = '';
      }
      if (!kioskState.dirty || !kioskState.layout) {
        const activeDev = kioskState.selectedDeviceId
          ? kioskState.devices.find(d => d.id === kioskState.selectedDeviceId)
          : null;
        kioskState.layout = structuredClone(activeDev?.layoutOverride || kioskMeta.layout);
      }
      renderKioskLayoutEditor();
      renderKioskDevices(kioskState.devices);
    }

    byId('kiosk-page-title-input')?.addEventListener('input', event => {
      const page = kioskState.layout?.pages?.[kioskState.activePageIdx];
      if (!page) return;
      page.title = event.target.value;
      kioskState.layout.preset = 'custom';
      kioskState.dirty = true;
      renderKioskPreview();
    });

    for (const [id, fn] of [
      ['kiosk-refresh-sec', v => { if (kioskState.layout) kioskState.layout.refreshSeconds = Number(v) || 30; }],
      ['kiosk-night-start', v => { if (kioskState.layout?.nightMode) kioskState.layout.nightMode.startHour = Number(v); }],
      ['kiosk-night-end', v => { if (kioskState.layout?.nightMode) kioskState.layout.nightMode.endHour = Number(v); }],
      ['kiosk-night-bright', v => { if (kioskState.layout?.nightMode) kioskState.layout.nightMode.brightness = Number(v) || 15; }],
    ]) {
      byId(id)?.addEventListener('input', event => {
        fn(event.target.value);
        kioskState.dirty = true;
      });
    }

    byId('kiosk-night-enabled')?.addEventListener('change', event => {
      if (kioskState.layout?.nightMode) {
        kioskState.layout.nightMode.enabled = Boolean(event.target.checked);
        kioskState.dirty = true;
      }
    });

    byId('kiosk-layout-save-btn')?.addEventListener('click', async () => {
      const btn = byId('kiosk-layout-save-btn');
      if (!kioskState.layout) return;
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center/kiosk/layout', {
          method: 'POST',
          body: JSON.stringify({
            layout: kioskState.layout,
            ...(kioskState.selectedDeviceId ? { deviceId: kioskState.selectedDeviceId } : {}),
          }),
        });
        kioskState.dirty = false;
        renderKioskController(res.kiosk, res.preview);
        toast('4" display-layout gemt krypteret — ESP32 opdaterer automatisk.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('kiosk-esphome-btn')?.addEventListener('click', () => showKioskEspHomeYaml());
    byId('kiosk-esphome-close-btn')?.addEventListener('click', () => {
      const box = byId('kiosk-esphome-box');
      if (box) box.hidden = true;
    });
    byId('kiosk-esphome-copy-btn')?.addEventListener('click', async () => {
      const text = byId('kiosk-esphome-pre')?.textContent || '';
      if (!text) return;
      try {
        await navigator.clipboard?.writeText(text);
        toast('ESPHome YAML kopieret til udklipsholder.');
      } catch {
        toast('Markér og kopiér teksten manuelt.');
      }
    });

    byId('kiosk-device-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const nameInput = byId('kiosk-device-name');
      const btn = byId('kiosk-device-submit');
      const name = nameInput?.value?.trim() || '';
      if (!name) return;
      const scopes = ['read:snapshot'];
      if (byId('kiosk-scope-smarthome')?.checked) scopes.push('act:smarthome');
      if (byId('kiosk-scope-tasks')?.checked) scopes.push('act:tasks');
      if (byId('kiosk-scope-playbooks')?.checked) scopes.push('act:playbooks');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/config/center/kiosk/devices', {
          method: 'POST',
          body: JSON.stringify({ name, scopes }),
        });
        if (nameInput) nameInput.value = '';
        showKioskTokenNotice(res.device?.name || name, res.token);
        renderKioskDevices(res.kiosk?.devices || []);
        toast(`4" skærm oprettet: ${res.device?.name || name}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    return Object.freeze({ renderKioskController });
  }
  globalThis.JarvisAgentsKiosk = Object.freeze({ create });
})();
