// Shared timing for the second keynote film (Test Lab, Devices and SEO launch):
// the soundtrack (compose.js), the picture (keynote.html) and the renderer
// (render.js) all read this, so every cut lands on a bar line. 96 BPM: 1 bar = 2.5 s.
// Loads as a plain <script> in the page (works from file://) and via require() in Node.
(function (timeline) {
  if (typeof module !== 'undefined' && module.exports) module.exports = timeline;
  else window.TIMELINE = timeline;
})({
  bpm: 96,
  beatsPerBar: 4,
  duration: 105,
  fps: 60,
  // The "for your web app" chapter (Test Lab → SEO) plays on a dark stage, a whole step higher.
  music: { keyChangeBar: 15, semitones: 2 },
  scenes: [
    { id: 'intro', bar: 0, bars: 2 },
    { id: 'hero', bar: 2, bars: 2 },
    { id: 'apps', bar: 4, bars: 2 },
    { id: 'devtitle', bar: 6, bars: 2 },
    { id: 'network', bar: 8, bars: 2 },
    { id: 'ai', bar: 10, bars: 2 },
    { id: 'inspect', bar: 12, bars: 2 },
    { id: 'tltitle', bar: 14, bars: 2 },
    { id: 'tlrecord', bar: 16, bars: 2 },
    { id: 'tlgen', bar: 18, bars: 2 },
    { id: 'tlrun', bar: 20, bars: 2 },
    { id: 'tlreport', bar: 22, bars: 2 },
    { id: 'tlvisual', bar: 24, bars: 2 },
    { id: 'tlexport', bar: 26, bars: 2 },
    { id: 'devices', bar: 28, bars: 3 },
    { id: 'seo', bar: 31, bars: 2 },
    { id: 'models', bar: 33, bars: 2 },
    { id: 'everyone', bar: 35, bars: 2 },
    { id: 'theme', bar: 37, bars: 2 },
    { id: 'outro', bar: 39, bars: 3 },
  ],
});
