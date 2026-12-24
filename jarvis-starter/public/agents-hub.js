// Extracted Agent Hub UI module for ASTINUS v9.5.0 (from view-agents.js).
(() => {
  function create({ api, toast, el, pill, byId }) {
    function showAgentHubSetup(title, content) {
      const box = byId('agent-hub-setup-box');
      const titleEl = byId('agent-hub-setup-title');
      const preEl = byId('agent-hub-setup-pre');
      if (titleEl) titleEl.textContent = title || 'MCP-opsætning';
      if (preEl) preEl.textContent = content || '';
      if (box) box.hidden = false;
    }

    let latestLearningInstruction = '';

    function styleButton(text, action, choice, claim, group = claim?.preference?.group) {
      return el('button', { type: 'button', className: 'secondary compact-btn', text,
        onClick: async event => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            await api('/api/agent-hub/learning/reply-style', { method: 'POST',
              body: JSON.stringify({ action, choice, group, id: claim?.id, expectedRevision: claim?.revision }) });
            toast(action === 'delete' ? 'Præferencen er slettet.' : 'Gennemgå forslaget, før du bekræfter.');
          } catch (error) { toast(error.message); }
          finally {
            try { renderAgentHub((await api('/api/agent-hub')).hub); }
            catch { toast('Genindlæs siden for at se den aktuelle hukommelse.'); }
            button.disabled = false;
          }
        },
      });
    }

    function renderAgentHub(hub) {
      if (!hub) return;
      const peers = Array.isArray(hub.peers) ? hub.peers : [];
      const tasks = Array.isArray(hub.tasks) ? hub.tasks : [];

      const peersPill = byId('agent-hub-peers-pill');
      if (peersPill) {
        peersPill.textContent = `${peers.length} ${peers.length === 1 ? 'agent' : 'agenter'}`;
        peersPill.className = `pill ${peers.length ? 'pill-green' : 'pill-neutral'}`;
      }
      const mcpLine = byId('agent-hub-mcp-line');
      if (mcpLine) {
        const oauthInfo = hub.oauth?.enabled
          ? ` · OAuth 2.1 + PKCE aktiv (${hub.oauth.registeredClientsCount || 0} klienter · klar til ChatGPT Custom Connectors over HTTPS)`
          : '';
        mcpLine.textContent = `Inbound MCP-endpoint: ${hub.mcpEndpoint || '/api/agent-hub/mcp'} (Bearer asta_...)${oauthInfo}`;
      }
      const flowPill = byId('agent-hub-flow-pill');
      if (flowPill) {
        const ready = Boolean(hub.flowStudio?.ready);
        flowPill.textContent = ready ? 'Gemini API klar (Veo + Imagen)' : 'Tilføj GEMINI_API_KEY i Indstillinger';
        flowPill.className = `pill ${ready ? 'pill-green' : 'pill-yellow'}`;
      }

      const gh = hub.githubHub || {};
      const ghRepos = Array.isArray(gh.allowedRepos) ? gh.allowedRepos : [];
      const ghPill = byId('agent-hub-github-pill');
      if (ghPill) {
        if (gh.ready) {
          ghPill.textContent = `Aktiv (${ghRepos.length} ${ghRepos.length === 1 ? 'repo' : 'repos'})`;
          ghPill.className = 'pill pill-green';
        } else if (gh.hasToken) {
          ghPill.textContent = gh.enabled ? 'Mangler allowlist-repos' : 'PAT gemt · deaktiveret';
          ghPill.className = 'pill pill-yellow';
        } else {
          ghPill.textContent = 'Ikke konfigureret';
          ghPill.className = 'pill pill-neutral';
        }
      }
      const ghStatusLine = byId('agent-hub-gh-status-line');
      if (ghStatusLine) {
        ghStatusLine.textContent = gh.hasToken
          ? `GitHub PAT gemt krypteret (AES-256-GCM · deles aldrig med eksterne agenter). Skriveforslag (issues/kommentarer/draft PRs) kræver altid ejergodkendelse.`
          : 'Tilføj en GitHub PAT og allowlistede repos, så Antigravity, ChatGPT og Gemini kan læse samme projekter sikkert via ASTINUS.';
      }
      const ghOwnerEl = byId('agent-hub-gh-owner');
      if (ghOwnerEl && document.activeElement !== ghOwnerEl) ghOwnerEl.value = gh.defaultOwner || '';
      const ghReposEl = byId('agent-hub-gh-repos');
      if (ghReposEl && document.activeElement !== ghReposEl) ghReposEl.value = ghRepos.join(', ');
      const ghEnabledEl = byId('agent-hub-gh-enabled');
      if (ghEnabledEl) ghEnabledEl.checked = Boolean(gh.enabled);

      const ghReposList = byId('agent-hub-gh-repos-list');
      if (ghReposList) {
        ghReposList.replaceChildren();
        for (const repoSlug of ghRepos) {
          ghReposList.append(el('button', {
            type: 'button',
            className: 'secondary compact-btn',
            text: repoSlug,
            onClick: () => {
              const chainRepoEl = byId('agent-hub-chain-repo');
              if (chainRepoEl) {
                chainRepoEl.value = repoSlug;
                chainRepoEl.focus();
                toast(`Valgte ${repoSlug} til multi-agent samarbejde.`);
              }
            },
          }));
        }
      }

      const peersHost = byId('agent-hub-peers-list');
      if (peersHost) {
        peersHost.replaceChildren();
        if (!peers.length) {
          peersHost.append(el('span', { className: 'muted small-text', text: 'Ingen agenter forbundet endnu. Klik på Antigravity, ChatGPT, Gemini eller Google Flow ovenfor.' }));
        } else {
          for (const p of peers) {
            const seen = p.lastSeenAt
              ? `Sidst set ${new Date(p.lastSeenAt).toLocaleString('da-DK', { dateStyle: 'short', timeStyle: 'short' })}`
              : 'Ikke forbundet endnu';
            const sub = [
              p.direction,
              p.model || p.endpointUrl || '',
              `token ${p.tokenPrefix || 'asta_…'}`,
              seen,
            ].filter(Boolean).join(' · ');
            peersHost.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('div', { className: 'row-actions' },
                  el('strong', { text: p.name }),
                  pill(p.enabled ? 'green' : 'neutral', p.kind),
                ),
                el('span', { className: 'muted small-text', text: sub }),
              ),
              el('div', { className: 'row-actions' },
                el('button', {
                  type: 'button',
                  className: 'secondary compact-btn',
                  text: 'MCP-opsætning',
                  onClick: async () => {
                    try {
                      const res = await api(`/api/agent-hub/peers/${encodeURIComponent(p.id)}/setup`);
                      showAgentHubSetup(`MCP-forbindelse · ${p.name}`, res.setup?.mcpJson || '');
                    } catch (error) { toast(error.message); }
                  },
                }),
                el('button', {
                  type: 'button',
                  className: 'secondary compact-btn',
                  text: 'Rotér token',
                  onClick: async () => {
                    try {
                      const res = await api(`/api/agent-hub/peers/${encodeURIComponent(p.id)}/rotate`, { method: 'POST', body: '{}' });
                      renderAgentHub(res.hub);
                      const filled = (res.setup?.mcpJson || '').replace(/<INDSÆT_[^>]+>/, res.token || '');
                      showAgentHubSetup(`Ny engangstoken · ${p.name} (vises kun nu)`, `Token: ${res.token}\n\n${filled}`);
                      toast(`Ny token genereret til ${p.name}.`);
                    } catch (error) { toast(error.message); }
                  },
                }),
                el('button', {
                  type: 'button',
                  className: 'ghost compact-btn',
                  text: 'Fjern',
                  onClick: async () => {
                    try {
                      const res = await api(`/api/agent-hub/peers/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
                      renderAgentHub(res.hub);
                      toast(`Agent fjernet: ${p.name}`);
                    } catch (error) { toast(error.message); }
                  },
                }),
              ),
            ));
          }
        }
      }

      const playbooksHost = byId('agent-hub-playbooks-list');
      if (playbooksHost) {
        const playbooks = Array.isArray(hub.playbooks) ? hub.playbooks : [];
        playbooksHost.replaceChildren();
        for (const pb of playbooks.slice(0, 12)) {
          const sched = pb.schedule || {};
          const meta = `${pb.templateName || pb.templateId}${pb.repo ? ` · ${pb.repo}` : ''} · ${sched.cadence || 'daily'} kl. ${sched.time || '08:00'}${sched.enabled ? '' : ' · pause'}`;
          playbooksHost.append(el('div', { className: 'list-row stack-xs' },
            el('div', { className: 'row-actions' },
              el('strong', { text: pb.name || pb.templateName }),
              el('span', { className: `pill ${sched.enabled ? 'pill-green' : 'pill-neutral'}`, text: sched.enabled ? 'Planlagt' : 'Pause' }),
            ),
            el('span', { className: 'muted small-text', text: meta }),
            el('div', { className: 'row-actions' },
              el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'Kør nu',
                onClick: async () => {
                  try {
                    const res = await api(`/api/agent-hub/playbooks/${encodeURIComponent(pb.id)}/run`, { method: 'POST', body: '{}' });
                    renderAgentHub(res.hub);
                    toast(`Playbook kørt: ${pb.name}`);
                  } catch (error) { toast(error.message); }
                },
              }),
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: sched.enabled ? 'Sæt på pause' : 'Aktivér',
                onClick: async () => {
                  try {
                    const res = await api(`/api/agent-hub/playbooks/${encodeURIComponent(pb.id)}/toggle`, {
                      method: 'POST',
                      body: JSON.stringify({ enabled: !sched.enabled }),
                    });
                    renderAgentHub(res.hub);
                    toast(sched.enabled ? `Playbook sat på pause: ${pb.name}` : `Playbook aktiveret: ${pb.name}`);
                  } catch (error) { toast(error.message); }
                },
              }),
              el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Slet',
                onClick: async () => {
                  try {
                    const res = await api(`/api/agent-hub/playbooks/${encodeURIComponent(pb.id)}`, { method: 'DELETE' });
                    renderAgentHub(res.hub);
                    toast(`Playbook slettet: ${pb.name}`);
                  } catch (error) { toast(error.message); }
                },
              }),
            ),
          ));
        }
      }

      const tasksPill = byId('agent-hub-tasks-pill');
      const waitingCount = tasks.filter(t => t.status === 'waiting_approval').length;
      if (tasksPill) {
        tasksPill.textContent = waitingCount ? `${waitingCount} afventer · ${tasks.length} i alt` : `${tasks.length} opgaver`;
        tasksPill.className = `pill ${waitingCount ? 'pill-yellow' : 'pill-neutral'}`;
      }

      const tasksHost = byId('agent-hub-tasks-list');
      if (tasksHost) {
        tasksHost.replaceChildren();
        if (!tasks.length) {
          tasksHost.append(el('span', { className: 'muted small-text', text: 'Ingen opgaver på den fælles Agent Task Bus endnu.' }));
        } else {
          for (const t of tasks.slice(0, 20)) {
            const level = t.status === 'completed' ? 'green'
              : t.status === 'failed' ? 'red'
                : (t.status === 'waiting_approval' || t.status === 'running' || t.status === 'claimed') ? 'yellow' : 'neutral';
            const detail = t.result
              ? String(t.result).slice(0, 260)
              : t.error
                ? `Fejl: ${t.error}`
                : String(t.instructions || '').slice(0, 200);
            const schedTxt = t.schedule?.enabled && t.schedule?.cadence ? ` · ${t.schedule.cadence} kl. ${t.schedule.time || '08:00'}` : '';
            const btns = [
              t.status === 'waiting_approval' ? el('button', {
                type: 'button',
                className: 'primary compact-btn',
                text: 'Godkend & Kør',
                onClick: async () => {
                  try {
                    const res = await api(`/api/agent-hub/tasks/${encodeURIComponent(t.id)}/approve`, { method: 'POST', body: '{}' });
                    renderAgentHub(res.hub);
                    toast(`Godkendt: ${t.title}`);
                  } catch (error) { toast(error.message); }
                },
              }) : null,
              (t.status === 'running' && t.mediaRequest?.operationName) ? el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'Tjek Veo-status',
                onClick: async () => {
                  try {
                    const res = await api(`/api/agent-hub/flow/${encodeURIComponent(t.id)}/poll`, { method: 'POST', body: '{}' });
                    renderAgentHub(res.hub);
                    toast(res.done ? 'Veo videogenerering færdig.' : 'Veo arbejder stadig…');
                  } catch (error) { toast(error.message); }
                },
              }) : null,
              t.status === 'completed' ? el('button', {
                type: 'button',
                className: 'secondary compact-btn',
                text: 'Udtræk læring',
                onClick: async () => {
                  try {
                    const res = await api(`/api/agent-hub/learning/distill/${encodeURIComponent(t.id)}`, { method: 'POST', body: '{}' });
                    renderAgentHub(res.hub);
                    toast(`Udtrak ${res.proposedClaimsCount || 0} hukommelsesforslag og ${res.pulseItemsCreated || 0} opfølgninger.`);
                  } catch (error) { toast(error.message); }
                },
              }) : null,
              (['queued', 'claimed', 'waiting_approval'].includes(t.status)) ? el('button', {
                type: 'button',
                className: 'ghost compact-btn',
                text: 'Annullér',
                onClick: async () => {
                  try {
                    const res = await api(`/api/agent-hub/tasks/${encodeURIComponent(t.id)}/cancel`, { method: 'POST', body: '{}' });
                    renderAgentHub(res.hub);
                    toast(`Opgave annulleret: ${t.title}`);
                  } catch (error) { toast(error.message); }
                },
              }) : null,
            ].filter(Boolean);

            tasksHost.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('div', { className: 'row-actions' },
                  el('strong', { text: `${t.title} · ${t.assignedPeerName}${schedTxt}` }),
                  pill(level, t.status),
                ),
                el('span', { className: 'muted small-text', text: detail }),
              ),
              el('div', { className: 'row-actions' }, ...btns),
            ));
          }
        }
      }

      const learn = hub.learning || {};
      const learnPill = byId('agent-hub-learning-pill');
      if (learnPill) {
        const pending = Number(learn.pendingMemoryProposals || 0);
        const archived = Number(learn.archivedExternalTurns || 0);
        learnPill.textContent = pending
          ? `${pending} afventer godkendelse · ${archived} arkiveret`
          : `${archived} arkiveret · ${Number(learn.confirmedMemories || 0)} bekræftet`;
        learnPill.className = `pill ${pending ? 'pill-yellow' : archived ? 'pill-green' : 'pill-neutral'}`;
      }
      const learnLine = byId('agent-hub-learning-status-line');
      if (learnLine) {
        learnLine.textContent = 'Antigravity, ChatGPT og Gemini kan foreslå læring live via MCP (astinus_propose_memory) og søge godkendt hukommelse (astinus_search_memory). Godkend forslag nedenfor med 1 klik.';
      }
      if (hub.learningInstruction) {
        latestLearningInstruction = hub.learningInstruction;
      }

      const queue = hub.learningQueue || {};
      const proposedList = Array.isArray(queue.proposed) ? queue.proposed : [];
      const confirmedList = Array.isArray(queue.confirmed) ? queue.confirmed : [];

      const proposalsHost = byId('agent-hub-learning-proposals');
      if (proposalsHost) {
        proposalsHost.replaceChildren();
        if (![...proposedList, ...confirmedList].some(c => c.replyStyle)) {
          proposalsHost.append(el('div', { className: 'stack-sm' },
            el('h3', { text: 'Svarlængde i din chat' }),
            el('span', { className: 'muted small-text',
              text: 'Valgfrit. Dit valg opretter et forslag. Først når du bekræfter, bruges det i almindelig ejerchat og delt hukommelse.' }),
            el('div', { className: 'row-actions' },
              styleButton('Foreslå korte svar', 'propose', 'concise'),
              styleButton('Foreslå udførlige svar', 'propose', 'detailed'))));
        }
        for (const [key, spec] of Object.entries(queue.preferenceGroups || {})) {
          if (key === 'reply' || [...proposedList, ...confirmedList].some(c => c.preference?.group === key)) continue;
          proposalsHost.append(el('div', { className: 'stack-sm' },
            el('h3', { text: spec.label }),
            el('span', { className: 'small-text muted', text: spec.reason + ' Kræver din bekræftelse.' }),
            el('div', { className: 'row-actions' }, ...Object.entries(spec.choices).map(([choice, label]) =>
              styleButton(label, 'propose', choice, null, key)))));
        }
        if (proposedList.length) {
          proposalsHost.append(el('h3', { text: `Afventer din godkendelse (${proposedList.length})` }));
          for (const c of proposedList) {
            proposalsHost.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('div', { className: 'row-actions' },
                  el('strong', { text: c.value }),
                  pill('yellow', c.category || 'fact'),
                ),
                el('span', { className: 'muted small-text', text: c.reason || `${c.subject} · kilde: ${c.sourceId || 'agent'}` }),
              ),
              el('div', { className: 'row-actions' },
                ...(c.preference && !c.replyStyle ? Object.entries(queue.preferenceGroups?.[c.preference.group]?.choices || {})
                  .filter(([choice]) => choice !== c.preference.choice)
                  .map(([choice, label]) => styleButton('Skift til · ' + label, 'edit', choice, c)) : []),
                c.replyStyle && styleButton(c.replyStyle === 'concise' ? 'Skift til udførlige svar' : 'Skift til korte svar',
                  'edit', c.replyStyle === 'concise' ? 'detailed' : 'concise', c),
                el('button', {
                  type: 'button',
                  className: 'primary compact-btn',
                  text: 'Bekræft',
                  onClick: async () => {
                    try {
                      await api(`/api/personal-claims/${encodeURIComponent(c.id)}/confirm`, {
                        method: 'POST',
                        body: JSON.stringify({ expectedRevision: c.revision }),
                      });
                      const fresh = await api('/api/agent-hub');
                      renderAgentHub(fresh.hub);
                      toast(`Bekræftet i delt hukommelse: ${c.subject}`);
                    } catch (error) { toast(error.message); }
                  },
                }),
                c.preference || c.replyStyle ? styleButton('Afvis og slet', 'delete', undefined, c) : el('button', {
                  type: 'button',
                  className: 'ghost compact-btn',
                  text: 'Afvis',
                  onClick: async () => {
                    try {
                      await api(`/api/personal-claims/${encodeURIComponent(c.id)}/archive`, {
                        method: 'POST',
                        body: JSON.stringify({ expectedRevision: c.revision }),
                      });
                      const fresh = await api('/api/agent-hub');
                      renderAgentHub(fresh.hub);
                      toast(`Afvist: ${c.subject}`);
                    } catch (error) { toast(error.message); }
                  },
                }),
              ),
            ));
          }
        }
      }

      const confirmedHost = byId('agent-hub-learning-confirmed');
      if (confirmedHost) {
        confirmedHost.replaceChildren();
        if (confirmedList.length) {
          confirmedHost.append(el('h3', { text: `Aktiv delt hukommelse (${confirmedList.length})` }));
          for (const c of confirmedList.slice(0, 8)) {
            confirmedHost.append(el('div', { className: 'list-row' },
              el('div', { className: 'stack-sm' },
                el('div', { className: 'row-actions' },
                  el('strong', { text: c.value }),
                  pill('green', c.category || 'fact'),
                ),
                el('span', { className: 'muted small-text', text: c.reason || `${c.subject} · kilde: ${c.sourceId || 'manual'}` }),
              ),
              el('div', { className: 'row-actions' },
                c.preference || c.replyStyle ? styleButton('Slet præference', 'delete', undefined, c) : el('button', {
                  type: 'button',
                  className: 'ghost compact-btn',
                  text: 'Arkivér',
                  onClick: async () => {
                    try {
                      await api(`/api/personal-claims/${encodeURIComponent(c.id)}/archive`, {
                        method: 'POST',
                        body: JSON.stringify({ expectedRevision: c.revision }),
                      });
                      const fresh = await api('/api/agent-hub');
                      renderAgentHub(fresh.hub);
                      toast(`Arkiveret: ${c.subject}`);
                    } catch (error) { toast(error.message); }
                  },
                }),
              ),
            ));
          }
        }
      }
    }

    byId('agent-hub-copy-profile-btn')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/agent-hub/learning/profile');
        const text = res.briefing || '';
        showAgentHubSetup('ASTINUS Profil-Briefing (til Gemini Gem / ChatGPT / Antigravity)', text);
        try {
          await navigator.clipboard.writeText(text);
          toast('ASTINUS Profil-Briefing kopieret — indsæt i Gemini, ChatGPT eller Antigravity.');
        } catch {
          toast('Profil-Briefing vist ovenfor — markér og kopiér teksten.');
        }
      } catch (error) { toast(error.message); }
    });

    byId('agent-hub-copy-instructions-btn')?.addEventListener('click', async () => {
      const text = latestLearningInstruction || 'Use ASTINUS MCP tools astinus_search_memory and astinus_propose_memory for preferences and decisions.';
      showAgentHubSetup('Agent-instruktion til ChatGPT / Gemini / Antigravity', text);
      try {
        await navigator.clipboard.writeText(text);
        toast('Agent-instruktion kopieret — indsæt i ChatGPT Custom Instructions, Gemini eller Antigravity.');
      } catch {
        toast('Instruktion vist ovenfor — markér og kopiér teksten.');
      }
    });

    byId('agent-hub-import-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const btn = byId('agent-hub-import-submit');
      const fileEl = byId('agent-hub-import-file');
      const textEl = byId('agent-hub-import-text');
      const titleEl = byId('agent-hub-import-title');
      const aiEl = byId('agent-hub-import-ai');
      if (btn) btn.disabled = true;
      try {
        let content = textEl?.value?.trim() || '';
        const file = fileEl?.files?.[0] || null;
        if (file) {
          if (file.size > 5 * 1024 * 1024) {
            throw new Error('Eksportfilen må højst være 5 MB.');
          }
          content = await file.text();
        }
        if (!content) {
          throw new Error('Indsæt samtaletekst eller vælg en ChatGPT/Gemini eksportfil først.');
        }
        const res = await api('/api/agent-hub/learning/import', {
          method: 'POST',
          body: JSON.stringify({
            source: 'auto',
            title: titleEl?.value?.trim() || (file?.name || ''),
            content,
            extractLearnings: true,
            useLlm: Boolean(aiEl?.checked),
          }),
        });
        if (textEl) textEl.value = '';
        if (titleEl) titleEl.value = '';
        if (fileEl) fileEl.value = '';
        renderAgentHub(res.hub);
        toast(`Importerede ${res.archivedTurns || 0} beskeder (${res.source}) og foreslog ${res.proposedClaimsCount || 0} hukommelsespunkter${res.llmUsed ? ' (inkl. AI-udtræk)' : ''}.`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    async function addAgentPreset(preset) {
      try {
        const res = await api('/api/agent-hub/peers', { method: 'POST', body: JSON.stringify({ preset }) });
        renderAgentHub(res.hub);
        const filled = (res.setup?.mcpJson || '').replace(/<INDSÆT_[^>]+>/, res.token || '');
        showAgentHubSetup(`Tilføjet: ${res.peer?.name} (engangstoken vises kun nu)`, `Token: ${res.token}\n\n${filled}`);
        toast(`Agent tilføjet i Agent Hub: ${res.peer?.name}`);
      } catch (error) { toast(error.message); }
    }

    byId('agent-hub-preset-antigravity')?.addEventListener('click', () => addAgentPreset('antigravity'));
    byId('agent-hub-preset-chatgpt')?.addEventListener('click', () => addAgentPreset('chatgpt'));
    byId('agent-hub-preset-gemini')?.addEventListener('click', () => addAgentPreset('gemini'));
    byId('agent-hub-preset-flow')?.addEventListener('click', () => addAgentPreset('flow'));
    byId('agent-hub-oauth-guide-btn')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/agent-hub/oauth/guide');
        showAgentHubSetup('ChatGPT Custom Connector · OAuth 2.1 + PKCE Guide', res.guide || '');
        toast('ChatGPT OAuth 2.1-guide hentet.');
      } catch (error) { toast(error.message); }
    });

    byId('agent-hub-setup-copy-btn')?.addEventListener('click', async () => {
      const text = byId('agent-hub-setup-pre')?.textContent || '';
      try {
        await navigator.clipboard.writeText(text);
        toast('MCP-konfiguration kopieret.');
      } catch { toast('Kunne ikke kopiere automatisk — markér teksten manuelt.'); }
    });

    byId('agent-hub-setup-close-btn')?.addEventListener('click', () => {
      const box = byId('agent-hub-setup-box');
      if (box) box.hidden = true;
    });

    byId('agent-hub-a2a-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const btn = byId('agent-hub-a2a-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/agent-hub/peers', {
          method: 'POST',
          body: JSON.stringify({
            name: byId('agent-hub-a2a-name')?.value?.trim() || '',
            kind: 'a2a',
            direction: 'outbound_a2a',
            endpointUrl: byId('agent-hub-a2a-url')?.value?.trim() || '',
            outboundSecret: byId('agent-hub-a2a-secret')?.value || '',
          }),
        });
        for (const id of ['agent-hub-a2a-name', 'agent-hub-a2a-url', 'agent-hub-a2a-secret']) {
          const n = byId(id);
          if (n) n.value = '';
        }
        renderAgentHub(res.hub);
        showAgentHubSetup(`A2A-agent tilføjet: ${res.peer?.name}`, `Callback Bearer token: ${res.token}\nCallback URL: ${res.setup?.callbackUrl || ''}`);
        toast(`Ekstern A2A-agent tilføjet: ${res.peer?.name}`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('agent-hub-github-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const btn = byId('agent-hub-gh-save-btn');
      if (btn) btn.disabled = true;
      try {
        const tokenEl = byId('agent-hub-gh-token');
        const payload = {
          token: tokenEl?.value?.trim() || '',
          defaultOwner: byId('agent-hub-gh-owner')?.value?.trim() || '',
          allowedRepos: byId('agent-hub-gh-repos')?.value || '',
          enabled: Boolean(byId('agent-hub-gh-enabled')?.checked),
        };
        const res = await api('/api/agent-hub/github/config', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (tokenEl) tokenEl.value = '';
        renderAgentHub(res.hub);
        toast('GitHub Projekt-Broker gemt krypteret.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('agent-hub-gh-test-btn')?.addEventListener('click', async () => {
      const btn = byId('agent-hub-gh-test-btn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/agent-hub/github/test', { method: 'POST', body: '{}' });
        renderAgentHub(res.hub);
        toast(`GitHub forbundet som @${res.login || 'ukendt'} (${res.allowedReposCount || 0} allowlist-repos).`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    async function runOrScheduleTemplate(templateId) {
      const goal = byId('agent-hub-chain-goal')?.value?.trim() || '';
      const repo = byId('agent-hub-chain-repo')?.value?.trim() || '';
      const daily = Boolean(byId('agent-hub-chain-daily')?.checked);
      const time = byId('agent-hub-chain-time')?.value || '08:00';
      try {
        if (daily) {
          const res = await api('/api/agent-hub/playbooks', {
            method: 'POST',
            body: JSON.stringify({ templateId, goal, repo, cadence: 'daily', time }),
          });
          renderAgentHub(res.hub);
          toast(`Daglig multi-agent playbook gemt: ${res.playbook?.name} (kl. ${time}).`);
        } else {
          const res = await api('/api/agent-hub/templates/run', {
            method: 'POST',
            body: JSON.stringify({ templateId, goal, repo }),
          });
          renderAgentHub(res.hub);
          toast(`Skabelon startet: ${res.templateName} (${res.tasks?.length || 0} trin).`);
        }
      } catch (error) {
        toast(error.message);
      }
    }

    byId('agent-hub-tpl-repo-digest')?.addEventListener('click', () => runOrScheduleTemplate('repo_digest'));
    byId('agent-hub-tpl-research')?.addEventListener('click', () => runOrScheduleTemplate('deep_research_draft'));
    byId('agent-hub-tpl-code-handoff')?.addEventListener('click', () => runOrScheduleTemplate('code_review_handoff'));
    byId('agent-hub-tpl-media-flow')?.addEventListener('click', () => runOrScheduleTemplate('media_brief_flow'));

    byId('agent-hub-chain-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const goalEl = byId('agent-hub-chain-goal');
      const goal = goalEl?.value?.trim() || '';
      const repoEl = byId('agent-hub-chain-repo');
      const repo = repoEl?.value?.trim() || '';
      if (!goal) return;
      const steps = [];
      if (byId('agent-hub-step-gemini')?.checked) {
        steps.push({ agent: 'gemini', instructions: `Undersøg og saml nøglefakta om: ${goal}` });
      }
      if (byId('agent-hub-step-chatgpt')?.checked) {
        steps.push({ agent: 'chatgpt', instructions: `Gennemgå research og lav en konkret handlingsplan for: ${goal}` });
      }
      if (byId('agent-hub-step-antigravity')?.checked) {
        steps.push({ agent: 'antigravity', instructions: `Udfør næste tekniske skridt baseret på handoff-planen for: ${goal}` });
      }
      if (!steps.length) {
        toast('Vælg mindst én agent i samarbejdskæden.');
        return;
      }
      const btn = byId('agent-hub-chain-submit');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/agent-hub/chains', {
          method: 'POST',
          body: JSON.stringify({ goal, steps, ...(repo ? { repo } : {}) }),
        });
        if (goalEl) goalEl.value = '';
        renderAgentHub(res.hub);
        toast(`Multi-agent samarbejde startet (${steps.length} trin${res.repo ? ` · ${res.repo}` : ''}).`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    byId('agent-hub-task-form')?.addEventListener('submit', async event => {
      event.preventDefault();
      const btn = byId('agent-hub-task-submit');
      if (btn) btn.disabled = true;
      try {
        const daily = Boolean(byId('agent-hub-task-daily')?.checked);
        const time = byId('agent-hub-task-time')?.value?.trim() || '08:00';
        const res = await api('/api/agent-hub/tasks', {
          method: 'POST',
          body: JSON.stringify({
            assignedKind: byId('agent-hub-task-target')?.value?.trim() || 'antigravity',
            assignedPeerId: byId('agent-hub-task-target')?.value?.trim() || '',
            title: byId('agent-hub-task-title')?.value?.trim() || '',
            instructions: byId('agent-hub-task-instructions')?.value?.trim() || '',
            ...(daily ? { schedule: { cadence: 'daily', time } } : {}),
          }),
        });
        for (const id of ['agent-hub-task-title', 'agent-hub-task-instructions']) {
          const n = byId(id);
          if (n) n.value = '';
        }
        renderAgentHub(res.hub);
        toast(`Opgave sendt til ${res.task?.assignedPeerName || 'agent'}.`);
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    async function triggerFlowMedia(mode) {
      const promptEl = byId('agent-hub-flow-prompt');
      const prompt = promptEl?.value?.trim() || '';
      if (!prompt) {
        toast('Skriv først en prompt til Google Flow.');
        return;
      }
      const btn = byId(mode === 'video' ? 'agent-hub-flow-video-btn' : 'agent-hub-flow-image-btn');
      if (btn) btn.disabled = true;
      try {
        const res = await api('/api/agent-hub/flow/generate', {
          method: 'POST',
          body: JSON.stringify({ mode, prompt, aspectRatio: '16:9' }),
        });
        if (promptEl) promptEl.value = '';
        renderAgentHub(res.hub);
        toast(mode === 'video' ? 'Google Flow (Veo) videogenerering startet.' : 'Google Flow (Imagen) billede genereret.');
      } catch (error) {
        toast(error.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    byId('agent-hub-flow-image-btn')?.addEventListener('click', () => triggerFlowMedia('image'));
    byId('agent-hub-flow-video-btn')?.addEventListener('click', () => triggerFlowMedia('video'));
    byId('agent-hub-flow-form')?.addEventListener('submit', event => {
      event.preventDefault();
      triggerFlowMedia('image');
    });

    return Object.freeze({ renderAgentHub });
  }
  globalThis.JarvisAgentsHub = Object.freeze({ create });
})();
