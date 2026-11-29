// Renders video/launch.html to video/convertium-launch.mp4 (1920×1080, 30 fps, H.264).
// Run with:  npm run video        (needs ffmpeg on PATH)
//
// Each frame is produced by calling renderFrame(t) in an offscreen Chromium
// window and capturing it, so the result is smooth and exactly repeatable.
const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.VIDEO_OUT || path.join(ROOT, 'video', 'convertium-launch.mp4');
const W = 1920, H = 1080;

// Catalogue of GetConvertor apps, shared with the browser.
const { APPS } = require(path.join(ROOT, 'src', 'main', 'apps.js'));
fs.writeFileSync(path.join(ROOT, 'video', 'apps.json'), JSON.stringify(APPS.map(({ name, color, icon }) => ({ name, color, icon }))));

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280, height: 720, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false },
  });
  const wc = win.webContents;
  // Emulate a true 1920×1080 viewport via the DevTools protocol; real windows
  // can't be larger than the screen, but an emulated viewport can.
  wc.debugger.attach('1.3');
  const cdp = (method, params) => wc.debugger.sendCommand(method, params);
  await win.loadFile(path.join(ROOT, 'video', 'launch.html'), { search: 'render' });
  // Must be sent after the page has loaded, or the command never resolves.
  await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  const shot = async (format = 'jpeg') => Buffer.from((await cdp('Page.captureScreenshot', {
    format, quality: format === 'jpeg' ? 96 : undefined, fromSurface: true, captureBeyondViewport: false,
  })).data, 'base64');
  const { FPS, DURATION } = await wc.executeJavaScript(`(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    VIDEO.init(${JSON.stringify(APPS.map(({ name, color, icon }) => ({ name, color, icon })))});
    return { FPS: VIDEO.FPS, DURATION: VIDEO.DURATION };
  })()`);

  // VIDEO_STILLS="2,7.5,13" → write those moments as PNGs (for reviewing) instead of a video.
  if (process.env.VIDEO_STILLS) {
    const dir = process.env.VIDEO_STILLS_DIR || path.join(ROOT, 'video', 'stills');
    fs.mkdirSync(dir, { recursive: true });
    for (const t of process.env.VIDEO_STILLS.split(',').map(Number)) {
      await wc.executeJavaScript(`VIDEO.renderFrame(${t}); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
      fs.writeFileSync(path.join(dir, `still-${t}.png`), await shot('png'));
      console.log('  still', t);
    }
    return app.quit();
  }

  const frames = Math.round(FPS * DURATION);
  const ff = spawn('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-',
    '-vf', `scale=${W}:${H}:flags=lanczos:in_range=full:out_range=tv,format=yuv420p`, // JPEG frames are full-range; output standard TV range
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-profile:v', 'high',
    '-movflags', '+faststart', OUT,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const write = (buf) => new Promise((res) => (ff.stdin.write(buf) ? res() : ff.stdin.once('drain', res)));

  const started = Date.now();
  for (let f = 0; f < frames; f++) {
    const t = f / FPS;
    await wc.executeJavaScript(`VIDEO.renderFrame(${t}); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    await write(await shot());
    if (f % 60 === 0) process.stdout.write(`\r  frame ${f}/${frames}  ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
  ff.stdin.end();
  await new Promise((res) => ff.on('close', res));
  console.log(`\n  wrote ${OUT}`);
  app.quit();
});
