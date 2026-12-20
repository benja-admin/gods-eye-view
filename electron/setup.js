(async () => {
  const form = document.getElementById('form');
  const errorEl = document.getElementById('error');
  const saveBtn = document.getElementById('save');
  const firstRun = new URLSearchParams(location.search).get('firstRun') === '1';
  if (!firstRun) saveBtn.textContent = 'Save and restart';

  const { fields, values, envPath } = await window.gev.getConfig();
  document.getElementById('envPath').textContent = envPath;

  for (const f of fields) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const label = document.createElement('label');
    label.htmlFor = f.key;
    label.textContent = f.label;
    if (f.required) {
      const star = document.createElement('span');
      star.className = 'req';
      star.textContent = '*';
      label.appendChild(star);
    }
    const row = document.createElement('div');
    row.className = 'row';
    const input = document.createElement('input');
    input.id = f.key;
    input.name = f.key;
    input.type = f.secret ? 'password' : 'text';
    input.spellcheck = false;
    input.value = values[f.key] || '';
    if (f.required) input.required = true;
    row.appendChild(input);
    if (f.secret) {
      const t = document.createElement('button');
      t.type = 'button';
      t.className = 'toggle';
      t.textContent = 'Show';
      t.addEventListener('click', () => {
        const hidden = input.type === 'password';
        input.type = hidden ? 'text' : 'password';
        t.textContent = hidden ? 'Hide' : 'Show';
      });
      row.appendChild(t);
    }
    wrap.append(label, row);
    if (f.help) {
      const help = document.createElement('div');
      help.className = 'help';
      help.textContent = f.help;
      wrap.appendChild(help);
    }
    form.appendChild(wrap);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.hidden = true;
    saveBtn.disabled = true;
    const data = Object.fromEntries(new FormData(form).entries());
    try {
      const res = await window.gev.saveConfig(data);
      if (!res?.ok) {
        errorEl.textContent = res?.error || 'Could not save.';
        errorEl.hidden = false;
      }
    } catch (err) {
      errorEl.textContent = String(err?.message || err);
      errorEl.hidden = false;
    } finally {
      saveBtn.disabled = false;
    }
  });

  document.getElementById(fields[0].key)?.focus();
})();
