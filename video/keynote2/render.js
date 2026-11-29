// Renders keynote.html to cove-keynote-2.mp4 (1920×1080, 60 fps, H.264 + AAC).
//   npm run video:keynote2             full film (needs ffmpeg; soundtrack.wav from compose.js)
//   STILLS="3,12.5,27" npm run video:keynote2   review stills into video/keynote2/stills/
const { app, BrowserWindow } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// A private, throwaway profile per render, so two renders (or a running browser)
// never share caches or locks.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cove-render-')));

const DIR = __dirname;
const W = 1920, H = 1080;
const OUT = process.env.VIDEO_OUT || path.join(DIR, 'cove-keynote-2.mp4');
const TIMELINE = require(path.join(DIR, 'timeline.js'));

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 720, show: false, webPreferences: { offscreen: true, backgroundThrottling: false } });
  const wc = win.webContents;
  await win.loadFile(path.join(DIR, 'keynote.html'), { search: 'render' });
  wc.debugger.attach('1.3');
  const cdp = (m, p) => wc.debugger.sendCommand(m, p);
  // An emulated 1920×1080 viewport (real windows can't exceed the screen). Must follow load.
  await cdp('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  await wc.executeJavaScript(`(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
    VIDEO.init(${JSON.stringify(TIMELINE)});
  })()`);
  const frame = async (t, format = 'jpeg') => {
    for (let attempt = 0; ; attempt++) {
      try {
        await wc.executeJavaScript(`VIDEO.renderFrame(${t}); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
        const r = await cdp('Page.captureScreenshot', { format, quality: format === 'jpeg' ? 95 : undefined, fromSurface: true });
        return Buffer.from(r.data, 'base64');
      } catch (e) {
        if (attempt >= 2) throw e;
        await new Promise((res) => setTimeout(res, 300)); // transient capture failure: try again
      }
    }
  };

  if (process.env.STILLS) {
    const dir = process.env.STILLS_DIR || path.join(DIR, 'stills');
    fs.mkdirSync(dir, { recursive: true });
    for (const t of process.env.STILLS.split(',').map(Number)) {
      fs.writeFileSync(path.join(dir, `still-${t}.png`), await frame(t, 'png'));
      console.log('still', t);
    }
    return app.quit();
  }

  const fps = TIMELINE.fps, frames = Math.round(TIMELINE.duration * fps);
  const audio = path.join(DIR, 'soundtrack.wav');
  const args = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-'];
  if (fs.existsSync(audio)) args.push('-i', audio);
  args.push(
    '-vf', 'scale=in_range=full:out_range=tv,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-profile:v', 'high', '-tune', 'film',
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
  );
  if (fs.existsSync(audio)) args.push('-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-shortest');
  args.push('-movflags', '+faststart', OUT);
  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'inherit', 'inherit'] });
  const write = (b) => new Promise((res) => (ff.stdin.write(b) ? res() : ff.stdin.once('drain', res)));
  const started = Date.now();
  for (let f = 0; f < frames; f++) {
    await write(await frame(f / fps));
    if (f % 120 === 0) console.log(`frame ${f}/${frames}  ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
  ff.stdin.end();
  await new Promise((res) => ff.on('close', res));
  console.log(`wrote ${OUT}`);
  app.quit();
}).catch((e) => {
  console.error(`render failed: ${e && e.stack ? e.stack : e}`);
  app.exit(1);
});
