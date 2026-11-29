// Shared timing for the keynote film: the soundtrack (compose.js), the picture
// (keynote.html) and the renderer (render.js) all read this, so cuts land on bar lines.
// Loads as a plain <script> in the page (works from file://) and via require() in Node.
(function (timeline) {
  if (typeof module !== 'undefined' && module.exports) module.exports = timeline;
  else window.TIMELINE = timeline;
})({
  "bpm": 96,
  "beatsPerBar": 4,
  "duration": 57.5,
  "fps": 60,
  "scenes": [
    {
      "id": "intro",
      "bar": 0,
      "bars": 2
    },
    {
      "id": "hero",
      "bar": 2,
      "bars": 2
    },
    {
      "id": "apps",
      "bar": 4,
      "bars": 2
    },
    {
      "id": "devtitle",
      "bar": 6,
      "bars": 2
    },
    {
      "id": "network",
      "bar": 8,
      "bars": 2
    },
    {
      "id": "ai",
      "bar": 10,
      "bars": 2
    },
    {
      "id": "models",
      "bar": 12,
      "bars": 2
    },
    {
      "id": "inspect",
      "bar": 14,
      "bars": 2
    },
    {
      "id": "everyone",
      "bar": 16,
      "bars": 2
    },
    {
      "id": "theme",
      "bar": 18,
      "bars": 2
    },
    {
      "id": "outro",
      "bar": 20,
      "bars": 3
    }
  ]
});
