// Auto-updates from this fork's GitHub Releases (feed set by desktop/prepare.mjs
// in app-update.yml). Downloads in the background, then offers a restart; if
// the user picks "Later", the update installs the next time the app quits.
import { app, dialog } from 'electron';
import electronUpdater from 'electron-updater';

const { autoUpdater } = electronUpdater;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

let getWindow = () => null;
let interactive = false;
let prompted = false;

function parentWindow() {
  const w = getWindow();
  return w && !w.isDestroyed() ? w : undefined;
}

async function message(options) {
  const w = parentWindow();
  return w ? dialog.showMessageBox(w, options) : dialog.showMessageBox(options);
}

export function initAutoUpdates(windowGetter) {
  getWindow = windowGetter;
  // A dev run (`electron .` from a checkout) has no app-update.yml.
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;

  autoUpdater.on('update-available', (info) => {
    if (interactive) {
      interactive = false;
      message({ type: 'info', title: 'Update available', message: `Downloading God's Eye View ${info.version}…`, detail: 'You will be asked to restart when it is ready.' });
    }
  });

  autoUpdater.on('update-not-available', () => {
    if (interactive) {
      interactive = false;
      message({ type: 'info', title: 'No updates', message: `God's Eye View ${app.getVersion()} is the latest version.` });
    }
  });

  autoUpdater.on('error', (err) => {
    console.error('Auto-update error:', err);
    if (interactive) {
      interactive = false;
      message({ type: 'warning', title: 'Update check failed', message: 'Could not check for updates.', detail: String(err?.message || err) });
    }
  });

  autoUpdater.on('update-downloaded', async (info) => {
    if (prompted) return;
    prompted = true;
    const { response } = await message({
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update ready',
      message: `God's Eye View ${info.version} is ready to install.`,
      detail: 'Restart now to update, or it will install the next time you close the app.',
    });
    if (response === 0) setImmediate(() => autoUpdater.quitAndInstall(true, true));
  });

  const check = () => autoUpdater.checkForUpdates().catch((err) => console.error('Auto-update check failed:', err));
  setTimeout(check, 10_000);
  setInterval(check, CHECK_EVERY_MS);
}

export function checkForUpdatesInteractive() {
  if (!app.isPackaged) {
    message({ type: 'info', title: 'Updates', message: 'Updates are only available in the installed app.' });
    return;
  }
  interactive = true;
  autoUpdater.checkForUpdates().catch(() => {});
}
