// Shared timing for "A tour of Cove", the full feature film: picture (tour.html),
// soundtrack (compose.js) and renderer (render.js) all read this, so chapter cuts
// land on bar lines. 100 BPM: one bar = 2.4 s.
(function (timeline) {
  if (typeof module !== 'undefined' && module.exports) module.exports = timeline;
  else window.TIMELINE = timeline;
})({
  bpm: 100,
  beatsPerBar: 4,
  duration: 130,
  fps: 60,
  scenes: [
    { id: 'intro', bar: 0, bars: 2 },
    { id: 'browsing', bar: 2, bars: 3, title: 'Browsing', head: 'Fast, calm browsing.', sub: 'Tabs, a bookmarks bar, one box for search and addresses, and sessions that come back where you left them.' },
    { id: 'tools', bar: 5, bars: 3, title: 'GetConvertor tools', head: 'Sixteen tools, built in.', sub: 'PDF, developer and everyday converters on the New Tab page. Each one opens in its own tab.' },
    { id: 'extensions', bar: 8, bars: 2, title: 'Extensions', head: 'Chrome extensions.', sub: 'Install from the Chrome Web Store, or add older extensions — even Manifest V2 — from a file.' },
    { id: 'streaming', bar: 10, bars: 2, title: 'Streaming', head: 'Protected streaming.', sub: 'Widevine DRM is built in, so subscription video plays like it does in Chrome.' },
    { id: 'private', bar: 12, bars: 2, title: 'Private windows', head: 'Private windows.', sub: 'Separate cookies and storage, nothing kept after you close it, and extensions stay off.' },
    { id: 'performance', bar: 14, bars: 3, title: 'Performance', head: 'Made for every computer.', sub: 'Efficiency mode turns itself on for lighter hardware, and tabs you aren\'t using go to sleep.' },
    { id: 'compat', bar: 17, bars: 2, title: 'Older websites', head: 'Old sites, welcome.', sub: 'Per-site compatibility mode, plus prompt() and showModalDialog() brought back.' },
    { id: 'network', bar: 19, bars: 3, title: 'Network inspector', head: 'The Developer Hub.', sub: 'Every request beside the page: headers, payload, response and timing. Copy as cURL in one click.' },
    { id: 'aiexplain', bar: 22, bars: 3, title: 'AI explanations', head: 'Errors, explained.', sub: 'Click Explain on any console error. AI reads the message, the stack and the code around it.' },
    { id: 'api', bar: 25, bars: 2, title: 'API tester', head: 'Test APIs in place.', sub: 'Methods, params, headers and bodies, sent from the browser itself — no CORS walls.' },
    { id: 'inspect', bar: 27, bars: 3, title: 'React & compare', head: 'See inside. Side by side.', sub: 'Inspect React components on any page, and diff two environments down to the pixel.' },
    { id: 'workspace', bar: 30, bars: 2, title: 'Workspace', head: 'Your project, served.', sub: 'Open a folder: live reload, file editing and npm scripts, right in the Developer Hub.' },
    { id: 'testlab', bar: 32, bars: 5, title: 'Test Lab', head: 'Tests that write themselves.', sub: 'Use your app in Dev mode. AI turns it into regression and unit tests you can run, compare and export.' },
    { id: 'devices', bar: 37, bars: 3, title: 'Devices', head: 'Every screen, at once.', sub: 'Phones, tablets and desktops side by side, with layout checks and an AI design review.' },
    { id: 'seo', bar: 40, bars: 3, title: 'SEO', head: 'Search-ready.', sub: 'Content, crawling, social cards, structured data and speed — scored, then explained.' },
    { id: 'models', bar: 43, bars: 3, title: 'Any AI model', head: 'Your AI. Any model.', sub: 'Claude, OpenAI, Gemini and more in the cloud — or Ollama and LM Studio on your own machine.' },
    { id: 'themes', bar: 46, bars: 2, title: 'Light & dark', head: 'Light. Or dark.', sub: 'Follows your system, or pick one.' },
    { id: 'platforms', bar: 48, bars: 3, title: 'Every platform', head: 'Windows. macOS. Linux.', sub: 'Native installers for x64 and ARM: an app for Mac, a zip for Windows, AppImage and .deb for Linux.' },
    { id: 'outro', bar: 51, bars: 3 },
  ],
});
