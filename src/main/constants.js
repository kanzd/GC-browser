const path = require('path');

const SCHEME = 'cove';
// Before the rename (2026-11) the browser was called Convertium; used for one-time migrations.
const LEGACY = { name: 'Convertium', scheme: 'convertium', dataFile: 'convertium-data.json' };

module.exports = {
  APP_NAME: 'Cove',
  LEGACY,
  DATA_FILE: 'cove-data.json',
  BRAND_URL: 'https://getconvertor.com',
  SCHEME,
  NEWTAB_URL: `${SCHEME}://newtab/`,
  HISTORY_URL: `${SCHEME}://history/`,
  SETTINGS_URL: `${SCHEME}://settings/`,
  EXTENSIONS_URL: `${SCHEME}://extensions/`,
  DEVICES_URL: `${SCHEME}://devices/`,
  WEB_STORE_URL: 'https://chromewebstore.google.com/',
  PAGES_DIR: path.join(__dirname, '..', 'pages'),
  PAGE_HOSTS: new Set(['newtab', 'history', 'settings', 'extensions', 'error', 'shared', 'sleeping', 'tests', 'devices']),
  SLEEP_URL: `${SCHEME}://sleeping/`,
  ICON: path.join(__dirname, '..', '..', 'build', 'icon.png'),
  isMac: process.platform === 'darwin',
  isWin: process.platform === 'win32',
  SEARCH_ENGINES: {
    google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
    duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
    bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
    brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
    ecosia: { name: 'Ecosia', url: 'https://www.ecosia.org/search?q=%s' },
  },
  // Window chrome colours, kept in sync with src/ui/ui.css.
  CHROME_COLORS: {
    light: { bg: '#e8eaee', symbol: '#1d1f24' },
    dark: { bg: '#16171b', symbol: '#e8e9ed' },
    private: { bg: '#1e1a2b', symbol: '#ece8f7' },
  },
};
