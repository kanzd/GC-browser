// Generates every logo/branding asset the installers and packages use, from
// src/pages/shared/logo.svg. Run with:  npm run icons
//
//   build/icon.png            1024×1024 master icon
//   build/icon.ico            Windows app + installer icon (16–256 px)
//   build/icon.icns           macOS app + DMG icon (16–1024 px, incl. retina)
//   build/icons/NxN.png       Linux icon set (16–1024 px) for menus, docks, AppImage
//   build/installerSidebar.bmp  Windows installer welcome/finish side panel (164×314)
//   build/installerHeader.bmp   Windows installer page header (150×57)
//   build/background.png (+ @2x) macOS DMG window background (540×380)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'build');
const SVG = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'shared', 'logo.svg'), 'utf8');
const SVG_URL = `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`;

// ------------------------------------------------------------ encoders

function ico(pngs) { // [{ size, png }] — PNG-compressed ICO entries (Windows Vista+)
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const dir = pngs.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0); e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8); e.writeUInt32LE(offset, 12);
    offset += png.length;
    return e;
  });
  return Buffer.concat([header, ...dir, ...pngs.map((p) => p.png)]);
}

function icns(entries) { // [{ type, png }]
  const chunks = entries.map(({ type, png }) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 'ascii'); h.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([h, png]);
  });
  const total = 8 + chunks.reduce((n, c) => n + c.length, 0);
  const h = Buffer.alloc(8);
  h.write('icns', 0, 'ascii'); h.writeUInt32BE(total, 4);
  return Buffer.concat([h, ...chunks]);
}

function bmp24(width, height, rgba) { // bottom-up 24-bit BMP (what NSIS expects)
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const size = 54 + rowSize * height;
  const b = Buffer.alloc(size);
  b.write('BM', 0); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14); b.writeInt32LE(width, 18); b.writeInt32LE(height, 22);
  b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.writeUInt32LE(rowSize * height, 34);
  for (let y = 0; y < height; y++) {
    const row = 54 + (height - 1 - y) * rowSize;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      b[row + x * 3] = rgba[i + 2]; b[row + x * 3 + 1] = rgba[i + 1]; b[row + x * 3 + 2] = rgba[i];
    }
  }
  return b;
}

// ----------------------------------------------------- branded artwork

const FONT = 'system-ui, "Segoe UI", "SF Pro Display", Roboto, Ubuntu, "Noto Sans", sans-serif';

// Draws installer/DMG artwork on a canvas in the page; returns RGBA + PNG.
const ART = String.raw`
async function art(kind, w, h, scale, svgUrl, font) {
  const logo = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = svgUrl; });
  const c = document.createElement('canvas');
  c.width = w * scale; c.height = h * scale;
  const x = c.getContext('2d');
  x.scale(scale, scale);
  const bg = (stops) => { const g = x.createLinearGradient(0, 0, w * 0.6, h); stops.forEach(([o, col]) => g.addColorStop(o, col)); return g; };
  const glow = (cx, cy, r, col) => { const g = x.createRadialGradient(cx, cy, 0, cx, cy, r); g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, w, h); };
  if (kind === 'sidebar') {
    x.fillStyle = bg([[0, '#1c1f27'], [1, '#0f1116']]); x.fillRect(0, 0, w, h);
    glow(w * 0.5, h * 0.3, 140, 'rgba(255,122,26,0.30)');
    x.drawImage(logo, (w - 96) / 2, 54, 96, 96);
    x.fillStyle = '#f3f4f7'; x.textAlign = 'center';
    x.font = '700 22px ' + font; x.fillText('Convertium', w / 2, 184);
    x.fillStyle = '#a9aebb'; x.font = '500 11.5px ' + font; x.fillText('by GetConvertor', w / 2, 204);
    x.fillStyle = 'rgba(255,255,255,0.08)'; x.fillRect(24, h - 40, w - 48, 1);
    x.fillStyle = '#7d828e'; x.font = '500 10px ' + font; x.fillText('getconvertor.com', w / 2, h - 20);
  } else if (kind === 'header') {
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, w, h);
    x.drawImage(logo, w - 50, (h - 42) / 2, 42, 42);
  } else if (kind === 'dmg') {
    x.fillStyle = bg([[0, '#1c1f27'], [1, '#0f1116']]); x.fillRect(0, 0, w, h);
    glow(w * 0.2, h * 0.05, 260, 'rgba(255,122,26,0.22)');
    glow(w * 0.95, h * 0.9, 260, 'rgba(124,58,237,0.18)');
    x.drawImage(logo, 24, 22, 30, 30);
    x.fillStyle = '#f3f4f7'; x.font = '700 17px ' + font; x.textAlign = 'left'; x.fillText('Convertium', 62, 43);
    x.fillStyle = '#a9aebb'; x.font = '500 13px ' + font; x.textAlign = 'center';
    x.fillText('Drag Convertium into Applications to install', w / 2, h - 34);
    // arrow between the app icon (x=140) and Applications (x=400), centered at y=190
    x.strokeStyle = 'rgba(255,138,76,0.9)'; x.lineWidth = 3; x.lineCap = 'round'; x.lineJoin = 'round';
    x.beginPath(); x.moveTo(218, 190); x.lineTo(320, 190); x.stroke();
    x.beginPath(); x.moveTo(306, 178); x.lineTo(322, 190); x.lineTo(306, 202); x.stroke();
  }
  const data = x.getImageData(0, 0, c.width, c.height).data;
  return { png: c.toDataURL('image/png').split(',')[1], rgba: Array.from(data) };
}`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL('data:text/html,<html><body></body></html>');
  await win.webContents.executeJavaScript(`${ART}; window.art = art; document.fonts.ready.then(() => 1)`);

  const renderIcon = async (size) => Buffer.from(await win.webContents.executeJavaScript(`new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${size};
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, ${size}, ${size});
      res(c.toDataURL('image/png').split(',')[1]); };
    img.onerror = rej; img.src = ${JSON.stringify(SVG_URL)};
  })`), 'base64');
  const renderArt = async (kind, w, h, scale = 1) => {
    const r = await win.webContents.executeJavaScript(`art(${JSON.stringify(kind)}, ${w}, ${h}, ${scale}, ${JSON.stringify(SVG_URL)}, ${JSON.stringify(FONT)})`);
    return { png: Buffer.from(r.png, 'base64'), rgba: r.rgba };
  };

  const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
  const png = {};
  for (const s of sizes) png[s] = await renderIcon(s);

  fs.mkdirSync(path.join(OUT, 'icons'), { recursive: true });
  const write = (name, buf) => { fs.writeFileSync(path.join(OUT, name), buf); console.log(`  wrote build/${name}  (${buf.length.toLocaleString()} bytes)`); };

  write('icon.png', png[1024]);
  for (const s of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) write(`icons/${s}x${s}.png`, png[s]);
  write('icon.ico', ico([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, png: png[size] }))));
  write('icon.icns', icns([
    { type: 'icp4', png: png[16] }, { type: 'icp5', png: png[32] }, { type: 'icp6', png: png[64] },
    { type: 'ic07', png: png[128] }, { type: 'ic08', png: png[256] }, { type: 'ic09', png: png[512] },
    { type: 'ic10', png: png[1024] }, { type: 'ic11', png: png[32] }, { type: 'ic12', png: png[64] },
    { type: 'ic13', png: png[256] }, { type: 'ic14', png: png[512] },
  ]));

  const side = await renderArt('sidebar', 164, 314);
  write('installerSidebar.bmp', bmp24(164, 314, side.rgba));
  const head = await renderArt('header', 150, 57);
  write('installerHeader.bmp', bmp24(150, 57, head.rgba));
  write('background.png', (await renderArt('dmg', 540, 380)).png);
  write('background@2x.png', (await renderArt('dmg', 540, 380, 2)).png);
  app.quit();
});
