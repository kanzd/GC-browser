// Dev launcher: starts Electron with a clean environment.
//  - ELECTRON_RUN_AS_NODE (set by VS Code and other Electron hosts) would make
//    Electron behave like plain Node.
//  - CHROME_DESKTOP (set inside Chromium-based apps' terminals) crashes the
//    castLabs build's Linux zygote at startup.
const { spawn } = require('child_process');
const electron = require('electron'); // path to the binary when run under Node

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.CHROME_DESKTOP;

const child = spawn(electron, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env, cwd: __dirname + '/..' });
child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 0));
