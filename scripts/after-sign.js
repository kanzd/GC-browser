// electron-builder afterSign hook.
// Windows: Widevine VMP signing must happen AFTER Authenticode signing.
const { vmpSign } = require('./vmp');

exports.default = async function afterSign(context) {
  if (context.electronPlatformName === 'win32') vmpSign(context.appOutDir);
};
