// Renders build/icon.png (1024×1024) for the app bundle. electron-builder turns it into icon.icns.
// Run with: npx electron scripts/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1c2029"/><stop offset="1" stop-color="#0f1115"/>
    </linearGradient>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="185" fill="url(#bg)"/>
  <g transform="translate(512 540)">
    <!-- stacked lakehouse layers (bronze / silver / gold), in the app's accent colour -->
    <path d="M0 -250 L270 -110 L0 30 L-270 -110 Z" fill="#ff5a3c"/>
    <path d="M-270 -20 L0 120 L270 -20" fill="none" stroke="#ff8a70" stroke-width="56" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="M-270 90 L0 230 L270 90" fill="none" stroke="#ffb8a6" stroke-width="56" stroke-linejoin="round" stroke-linecap="round"/>
  </g>
</svg>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true,
    webPreferences: { offscreen: true }, useContentSize: true });
  await win.loadURL('data:text/html,' + encodeURIComponent(
    `<html><body style="margin:0;background:transparent">${SVG}</body></html>`));
  await new Promise((r) => setTimeout(r, 300));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const out = path.join(__dirname, '..', 'build', 'icon.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, img.resize({ width: 1024, height: 1024 }).toPNG());
  console.log('wrote', out);
  app.quit();
});
