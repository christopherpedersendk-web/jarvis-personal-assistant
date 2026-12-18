(() => {
  const { api, el, toast } = globalThis.JarvisApi;
  const field = key => document.getElementById('movia-' + key);
  const panel = field('panel');
  if (!panel) return;
  const access = ['tenant', 'client', 'secret', 'namespace', 'topic', 'subscription'];
  const stop = ['name', 'destination', 'label', 'line', 'stop', 'quay', 'direction'];
  const values = keys => Object.fromEntries(keys.map(k => [k, field(k).value.trim()]));
  const post = (name, data = {}) => api('/api/movia/' + name, { method: 'POST', body: JSON.stringify(data) });
  const local = seconds => new Date(seconds * 1000).toLocaleString('da-DK', { timeZone: 'Europe/Copenhagen' });
  let timer, busy = false;

  function render(status) {
    field('state').textContent = [
      status.board ? 'Køreplan importeret' : 'Ingen webimport',
      status.saved ? 'Adgang gemt krypteret' : 'Ingen gemt adgang',
      status.running ? 'Live-lytter startet' : status.enabled ? 'Venter på live-lytter' : 'Live slået fra',
    ].join(' · ');
    panel.querySelector('[data-movia="enable"]').disabled = !status.verified;
    if (status.pending) {
      field('result').textContent = 'Behandler køreplanen på serveren …';
      timer = setTimeout(() => perform('status'), 3000);
    } else if (status.failure) field('result').textContent = status.failure;
    else if (status.choices) {
      const choices = status.choices;
      field('choice').replaceChildren(...choices.map(choice => el('button', {
        type: 'button', className: 'secondary',
        text: [choice.name, choice.label, choice.direction, choice.quay].join(' · '),
        onclick: () => {
          stop.forEach(k => { field(k).value = choice[k] || ''; });
          field('choice').replaceChildren();
          field('result').textContent = 'Kontrollér felterne og importér køreplanen.';
          field('name').focus();
        },
      })));
      field('result').textContent = choices.length ? 'Vælg stoppested og retning.' : 'Ingen fund. Prøv stop-ID eller udfyld felterne manuelt.';
    } else if (status.imported) field('result').textContent = 'Køreplanen er klar. Kontrollér forhåndsvisningen.';
  }

  async function perform(name) {
    if (busy) return;
    if (name === 'clear' && !confirm('Slet gemt Movia-adgang og slå live fra?')) return;
    clearTimeout(timer);
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    field('result').textContent = 'Arbejder …';
    try {
      if (name === 'preview') {
        const tile = await api('/api/movia/preview');
        field('preview').textContent = [tile.title, tile.value, tile.sub].join(' · ');
        field('result').textContent = 'Forhåndsvisning opdateret.';
        return;
      }
      const file = field('zip').files[0];
      if (file && ['search', 'import'].includes(name)) {
        if (file.size > 512 * 1024 ** 2) throw Error('ZIP er for stor.');
        await api('/api/movia/upload', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file });
        field('zip').value = '';
      }
      const data = name === 'save' ? values(access) : name === 'import' ? values(stop)
        : name === 'search' ? values(['query']) : name === 'match' ? {
          mapping: field('mapping').value.trim().split(/\r?\n/).map(line => line.split('|').map(v => v.trim())),
        } : {};
      const status = name === 'status' ? await api('/api/movia/status') : await post(name, data);
      if (name === 'save' || name === 'clear') access.forEach(k => { field(k).value = ''; });
      field('result').textContent = '';
      render(status);
      const message = { save: 'Adgang gemt.', clear: 'Adgang slettet.', connect: 'Forbindelse bekræftet.',
        disable: 'Live slået fra.', enable: 'Live aktiveret.' }[name];
      if (message) { field('result').textContent = message; toast(message); }
      if (name === 'match') field('result').textContent = 'Planlagt ' + local(status.planned) +
        ' · Forventet ' + local(status.expected) + '. Kontrollér afgangen og aktivér inden fem minutter.';
    } catch (error) {
      field('result').textContent = error.message;
      toast(error.message);
    } finally {
      busy = false;
      panel.removeAttribute('aria-busy');
    }
  }

  field('toggle').addEventListener('click', () => {
    const hidden = panel.classList.toggle('hidden');
    field('toggle').setAttribute('aria-expanded', String(!hidden));
    if (!hidden) perform('status');
    else { clearTimeout(timer); field('secret').value = ''; }
  });
  document.getElementById('logout-settings')?.addEventListener('click', () => {
    clearTimeout(timer);
    panel.querySelectorAll('input, textarea').forEach(node => { node.value = ''; });
    panel.classList.add('hidden');
    field('toggle').setAttribute('aria-expanded', 'false');
  });
  panel.addEventListener('input', () => { panel.querySelector('[data-movia="enable"]').disabled = true; });
  panel.querySelectorAll('[data-movia]').forEach(button => button.addEventListener('click', () => perform(button.dataset.movia)));
})();
