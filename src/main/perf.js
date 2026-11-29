// Performance tuning for low-end devices: startup Chromium switches and the
// sleeping-tabs policy. Switches must be applied before app 'ready', so the
// settings file is read synchronously here.
const fs = require('fs');
const os = require('os');
const path = require('path');

const GB = 1024 ** 3;

function deviceInfo() {
  const memGB = os.totalmem() / GB;
  const cores = os.cpus().length;
  return { memGB: Math.round(memGB * 10) / 10, cores, lowEnd: memGB <= 4.5 || cores <= 2 };
}

function readEarlySettings(app) {
  try {
    const dir = app.getPath('userData');
    const file = ['cove-data.json', 'convertium-data.json'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
    return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  } catch {
    return {};
  }
}

let efficient = false;

// Call before app is ready.
function applyStartupFlags(app) {
  const s = readEarlySettings(app);
  const mode = s.efficiencyMode || 'auto';
  efficient = mode === 'on' || (mode === 'auto' && deviceInfo().lowEnd);
  if (efficient) {
    // (No process-per-site: legacy showModalDialog() blocks its opener, and a
    // same-site dialog sharing that process could never run.)
    // Don't keep pages you navigated away from alive in memory (back-forward cache).
    app.commandLine.appendSwitch('disable-features', 'BackForwardCache');
    // Fewer renderer processes overall.
    // (Chromium's enable-low-end-device-mode is deliberately not used: on desktop it
    // switches to 16-bit colour and visibly tints pages.)
    app.commandLine.appendSwitch('renderer-process-limit', String(Math.max(3, Math.min(6, os.cpus().length * 2))));
    app.commandLine.appendSwitch('disk-cache-size', String(100 * 1024 * 1024));
  }
  if (s.hardwareAcceleration === false) app.disableHardwareAcceleration();
  return { efficient };
}

// Minutes of inactivity before a background tab is put to sleep (0 = never).
function sleepAfterMinutes(setting) {
  if (setting === 'never') return 0;
  if (setting === 'auto' || !setting) return efficient ? 10 : 30;
  const n = Number(setting);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

// In efficiency mode, also cap the number of awake background tabs.
const maxAwakeTabs = () => (efficient ? 6 : 0);

module.exports = {
  deviceInfo,
  applyStartupFlags,
  sleepAfterMinutes,
  maxAwakeTabs,
  isEfficient: () => efficient,
};
