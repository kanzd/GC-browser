// Widevine VMP (Verified Media Path) signing via castLabs EVS.
// Streaming services such as Netflix and Disney+ only license content to
// VMP-signed browsers on Windows and macOS. (Linux has no VMP.)
//
// One-time setup (free castLabs account):
//   python3 -m pip install --upgrade castlabs-evs
//   python3 -m castlabs_evs.account signup      # or: reauth
//
// Set COVE_REQUIRE_VMP=1 to make release builds fail when signing is
// not possible instead of skipping with a warning.
const { execFileSync } = require('child_process');

function python() {
  return process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

function vmpSign(appOutDir) {
  const required = (process.env.COVE_REQUIRE_VMP || process.env.CONVERTIUM_REQUIRE_VMP) === '1';
  try {
    execFileSync(python(), ['-m', 'castlabs_evs.vmp', 'sign-pkg', appOutDir], { stdio: 'inherit' });
    console.log(`  • Widevine VMP signed  dir=${appOutDir}`);
  } catch (err) {
    const msg = 'Widevine VMP signing skipped: castlabs-evs is not installed or not logged in. '
      + 'DRM streaming (Netflix, Disney+…) will not work in this build. See scripts/vmp.js.';
    if (required) throw new Error(msg);
    console.warn(`  ⚠ ${msg}`);
  }
}

module.exports = { vmpSign };
