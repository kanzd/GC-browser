// Shared timing for the Cove TV spot ("Zero surprises."): picture (ad.html),
// soundtrack and sound effects (compose.js) and renderer (render.js) all read this.
// 120 BPM: one beat = 0.5 s, one bar = 2 s. Cuts land on beats.
(function (timeline) {
  if (typeof module !== 'undefined' && module.exports) module.exports = timeline;
  else window.TIMELINE = timeline;
})((() => {
  const T = {
    bpm: 120,
    beatsPerBar: 4,
    duration: 46,
    fps: 60,
    scenes: [
      { id: 'cold', bar: 0, bars: 1 },      // "It works on my machine."
      { id: 'bugs', bar: 1, bars: 1 },      // …meanwhile, in production
      { id: 'brand', bar: 2, bars: 1 },     // the drop: Cove
      { id: 'tagline', bar: 3, bars: 1 },   // The browser that checks your work.
      { id: 'devices', bar: 4, bars: 2 },   // Every screen. At once.
      { id: 'tests', bar: 6, bars: 2 },     // Use your app. AI writes the tests.
      { id: 'catch', bar: 8, bars: 1 },     // Catch it before your users do.
      { id: 'seo', bar: 9, bars: 2 },       // Get found.
      { id: 'ai', bar: 11, bars: 1 },       // Ask why. Get the fix.
      { id: 'montage', bar: 12, bars: 4 },  // one feature per beat
      { id: 'payoff', bar: 16, bars: 3 },   // Zero surprises.
      { id: 'end', bar: 19, bars: 4 },      // end card
    ],
    typing: { text: 'It works on my machine.', start: 0.32, step: 0.058 },
    // One card per beat in the montage (bar 12–15).
    montage: [
      ['16 tools.', 'Built in.', 'orange'], ['Chrome', 'extensions.', 'ink'], ['Streaming', 'ready.', 'blue'], ['Private', 'windows.', 'bone'],
      ['Sleeping', 'tabs.', 'ink'], ['Efficiency', 'mode.', 'mint'], ['Old sites', 'welcome.', 'bone'], ['Network', 'inspector.', 'ink'],
      ['API', 'tester.', 'orange'], ['React', 'inspector.', 'ink'], ['Local', 'workspace.', 'blue'], ['Any AI', 'model.', 'bone'],
      ['Light.', '', 'bone'], ['Dark.', '', 'ink'], ['Windows. macOS.', 'Linux.', 'orange'],
    ], // the 16th beat is a beat of silence before the payoff
  };
  const beat = 60 / T.bpm;
  const at = (bar, b = 0) => (bar * T.beatsPerBar + b) * beat;
  T.at = at;
  // Sound-effect cues the picture is animated to.
  T.cues = {
    keys: [...T.typing.text].map((_, i) => T.typing.start + i * T.typing.step),
    glitches: [at(1, 0), at(1, 1), at(1, 2), at(1, 3)],
    clicks: [at(6, 1.75), at(9, 3.0)],                         // "Create order", "What should I fix first?"
    ticks: [...Array(8)].map((_, i) => at(6, 2) + 0.05 + i * 0.125) // recorded steps
      .concat([...Array(10)].map((_, i) => at(7, 0) + 0.1 + i * 0.1)), // tests passing
    alert: at(7, 3),                                             // 1 new regression
    count: [at(9, 0.6), at(9, 2.4)],                             // SEO score counting
    stabs: [...Array(15)].map((_, i) => at(12, i)),              // montage cuts (then a silent beat)
    whooshes: [at(3, 0), at(4, 0), at(6, 0), at(8, 0), at(9, 0), at(11, 0), at(16, 0)],
  };
  return T;
})());
