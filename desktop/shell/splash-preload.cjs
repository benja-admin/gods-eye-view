// Preload for the splash window: the main process sends progress, this writes
// it into the page. The page itself runs no script.
const { ipcRenderer } = require('electron');

let pending = null;

function apply(update) {
  const set = (id, text) => {
    const el = document.getElementById(id);
    if (el && typeof text === 'string') el.textContent = text;
  };
  set('status', update.status);
  set('detail', update.detail);
  set('version', update.version);
  const fill = document.getElementById('fill');
  if (fill && Number.isFinite(update.percent)) {
    fill.style.width = `${Math.max(4, Math.min(100, update.percent))}%`;
  }
}

ipcRenderer.on('splash:update', (_event, update) => {
  if (document.readyState === 'loading') pending = { ...(pending || {}), ...update };
  else apply(update);
});

window.addEventListener('DOMContentLoaded', () => {
  if (pending) apply(pending);
  pending = null;
});
