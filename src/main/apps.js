// GetConvertor tools, shown as apps on the New Tab page. Each one opens in its
// own app window (see app-window.js). Icons are 20×20 stroke glyphs drawn on a
// coloured tile.

const APPS = [
  // PDF
  {
    id: 'pdf-editor', name: 'PDF Editor', category: 'PDF', color: ['#f43f5e', '#e11d48'],
    description: 'Edit, annotate and fill in PDF files',
    url: 'https://getconvertor.com/tools/pdf-editor',
    icon: '<path d="M5 2.8h6.3L15 6.5v10.7H5z"/><path d="M11 2.8v4h4"/><path d="m8 14.2 4.6-4.6 1.4 1.4-4.6 4.6H8z"/>',
  },
  {
    id: 'pdf-merger', name: 'PDF Merger', category: 'PDF', color: ['#fb7185', '#e11d48'],
    description: 'Combine several PDFs into one',
    url: 'https://getconvertor.com/tools/pdf-merger/',
    icon: '<path d="M3 3.5h5v6H3zM12 3.5h5v6h-5z"/><path d="M5.5 9.5v2.5l4.5 3 4.5-3V9.5"/><path d="M10 15v2"/>',
  },
  {
    id: 'pdf-splitter', name: 'PDF Splitter', category: 'PDF', color: ['#fb923c', '#ea580c'],
    description: 'Split a PDF into separate pages or ranges',
    url: 'https://getconvertor.com/tools/pdf-spliter/',
    icon: '<path d="M5 2.8h10v14.4H5z"/><path d="M2.5 10h2M7 10h2M11 10h2M15.5 10h2"/><path d="M8 6h4M8 14h4"/>',
  },
  {
    id: 'pdf-demerger', name: 'PDF Demerger', category: 'PDF', color: ['#f97316', '#c2410c'],
    description: 'Pull pages out of a PDF into new files',
    url: 'https://getconvertor.com/tools/pdf-demerger-split/',
    icon: '<path d="M7.5 3h5v6.5h-5z"/><path d="M10 9.5v2.5l-4.5 2.5M10 12l4.5 2.5"/><path d="M3 14.5h5v3H3zM12 14.5h5v3h-5z"/>',
  },
  // Developer
  {
    id: 'js-editor', name: 'JS Editor', category: 'Developer', color: ['#facc15', '#ca8a04'],
    description: 'Write and run JavaScript in the browser',
    url: 'https://getconvertor.com/code-editor/',
    icon: '<path d="m7 6-4 4 4 4M13 6l4 4-4 4M11.2 4 8.8 16"/>',
  },
  {
    id: 'json-formatter', name: 'JSON Formatter', category: 'Developer', color: ['#a78bfa', '#7c3aed'],
    description: 'Prettify, validate and minify JSON',
    url: 'https://getconvertor.com/json-prettfier/',
    icon: '<path d="M7 3.5c-1.8 0-2 .8-2 2.2v1.8c0 1.2-.5 2-1.8 2.5 1.3.5 1.8 1.3 1.8 2.5v1.8c0 1.4.2 2.2 2 2.2M13 3.5c1.8 0 2 .8 2 2.2v1.8c0 1.2.5 2 1.8 2.5-1.3.5-1.8 1.3-1.8 2.5v1.8c0 1.4-.2 2.2-2 2.2"/><path d="M8.5 10h.01M11.5 10h.01"/>',
  },
  {
    id: 'jwt-decoder', name: 'JWT Decoder', category: 'Developer', color: ['#ec4899', '#be185d'],
    description: 'Decode and inspect JSON Web Tokens',
    url: 'https://getconvertor.com/tools/jwt-decoder/',
    icon: '<circle cx="6.8" cy="13.2" r="3.3"/><path d="m9.2 10.8 7.3-7.3M14 6l2 2M12 8l1.5 1.5"/>',
  },
  {
    id: 'regex-tester', name: 'Regex Tester', category: 'Developer', color: ['#22d3ee', '#0891b2'],
    description: 'Build and test regular expressions live',
    url: 'https://getconvertor.com/tools/regex-tester/',
    icon: '<path d="M13.5 3v7M10.5 4.8l6 3.5M16.5 4.8l-6 3.5"/><circle cx="5.5" cy="14.5" r="1.6" fill="currentColor" stroke="none"/>',
  },
  {
    id: 'sql-formatter', name: 'SQL Formatter', category: 'Developer', color: ['#60a5fa', '#2563eb'],
    description: 'Format and beautify SQL queries',
    url: 'https://getconvertor.com/tools/sql-formatter/',
    icon: '<ellipse cx="10" cy="5" rx="6" ry="2.3"/><path d="M4 5v10c0 1.3 2.7 2.3 6 2.3s6-1 6-2.3V5"/><path d="M4 10c0 1.3 2.7 2.3 6 2.3s6-1 6-2.3"/>',
  },
  {
    id: 'xml-html-prettifier', name: 'XML/HTML Prettifier', category: 'Developer', color: ['#34d399', '#059669'],
    description: 'Indent and tidy XML and HTML markup',
    url: 'https://getconvertor.com/tools/xml-html-prettifier/',
    icon: '<path d="m6.5 5-4 5 4 5M13.5 5l4 5-4 5"/><path d="M8.5 8h3M8.5 10.5h3M8.5 13h2"/>',
  },
  {
    id: 'text-diff', name: 'Text Diff Viewer', category: 'Developer', color: ['#2dd4bf', '#0d9488'],
    description: 'Compare two texts side by side',
    url: 'https://getconvertor.com/tools/text-diff-viewer/',
    icon: '<path d="M3 3.5h6v13H3zM11 3.5h6v13h-6z"/><path d="M4.8 8h2.4M6 6.8v2.4M12.8 12h2.4"/>',
  },
  {
    id: 'url-parser', name: 'URL Parser', category: 'Developer', color: ['#818cf8', '#4f46e5'],
    description: 'Break a URL into its parts and query params',
    url: 'https://getconvertor.com/tools/complete-url-parser/',
    icon: '<path d="M8.5 11.5a3.2 3.2 0 0 0 4.6 0l2.6-2.6a3.2 3.2 0 0 0-4.6-4.6l-.9.9"/><path d="M11.5 8.5a3.2 3.2 0 0 0-4.6 0l-2.6 2.6a3.2 3.2 0 0 0 4.6 4.6l.9-.9"/>',
  },
  // Utilities
  {
    id: 'qr-generator', name: 'QR Generator', category: 'Utilities', color: ['#94a3b8', '#475569'],
    description: 'Create QR codes for links and text',
    url: 'https://getconvertor.com/tools/qr-generator/',
    icon: '<path d="M3 3h5v5H3zM12 3h5v5h-5zM3 12h5v5H3z"/><path d="M12 12h2v2h-2zM15 15h2v2h-2zM15 12h2M12 16v1"/>',
  },
  {
    id: 'time-convertor', name: 'Time Convertor', category: 'Utilities', color: ['#38bdf8', '#0284c7'],
    description: 'Convert between time zones and timestamps',
    url: 'https://getconvertor.com/tools/time-convertor/',
    icon: '<circle cx="10" cy="10" r="7"/><path d="M10 5.8V10l3 1.8"/>',
  },
  {
    id: 'currency-converter', name: 'Currency Converter', category: 'Utilities', color: ['#4ade80', '#16a34a'],
    description: 'Live exchange rates for world currencies',
    url: 'https://getconvertor.com/tools/live-currency-converter-tool-with-real-time-exchange-rates/',
    icon: '<circle cx="7.5" cy="7.5" r="4.5"/><circle cx="12.5" cy="12.5" r="4.5"/><path d="M12.5 10.5v4M11 11.5h2.4a.9.9 0 0 1 0 1.8h-1.8a.9.9 0 0 0 0 1.8H14"/>',
  },
  {
    id: 'salary-checker', name: 'Salary Reality Checker', category: 'Utilities', color: ['#fbbf24', '#d97706'],
    description: 'See what your salary is really worth',
    url: 'https://getconvertor.com/tools/salary-reality-checker/',
    icon: '<path d="M3 16.5h14"/><path d="M5 13.5v3M9 10v6.5M13 7v9.5"/><path d="m4 9 4-3.5 3 2 5-4.5"/><path d="M13.5 3H16v2.5"/>',
  },
];

const byId = new Map(APPS.map((a) => [a.id, a]));

module.exports = { APPS, getApp: (id) => byId.get(id) };
