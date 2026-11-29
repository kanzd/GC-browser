// electron-builder afterPack hook (runs before code signing).
//  - macOS: Widevine VMP signing must happen BEFORE Apple code signing.
//  - Linux: wrap the binary in a tiny launcher that clears CHROME_DESKTOP,
//    which otherwise crashes the castLabs zygote when Convertium is started
//    from a terminal inside another Chromium/Electron app.
const fs = require('fs');
const path = require('path');
const { vmpSign } = require('./vmp');

exports.default = async function afterPack(context) {
  const platform = context.electronPlatformName;
  const winSigning = !!(process.env.CSC_LINK || process.env.WIN_CSC_LINK || process.env.AZURE_TENANT_ID);
  if (platform === 'darwin' || (platform === 'win32' && !winSigning)) {
    // Unsigned Windows builds never reach afterSign, so VMP-sign them here.
    vmpSign(context.appOutDir);
  } else if (platform === 'linux') {
    const exe = context.packager.executableName;
    const bin = path.join(context.appOutDir, exe);
    const real = path.join(context.appOutDir, `${exe}-bin`);
    if (!fs.existsSync(real)) fs.renameSync(bin, real);
    fs.writeFileSync(bin, `#!/bin/sh
# Convertium launcher: see scripts/after-pack.js
unset CHROME_DESKTOP ELECTRON_RUN_AS_NODE
HERE="$(dirname "$(readlink -f "$0")")"
exec "$HERE/${exe}-bin" "$@"
`, { mode: 0o755 });
  }
};
