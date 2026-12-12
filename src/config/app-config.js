const path = require('path');
const os = require('os');
const dotenv = require('dotenv');

// 加载项目根目录 .env（静默模式，避免污染 --json 标准输出）
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

const config = {
  dashboardUrl: process.env.SCRIPT_SNAP_DASHBOARD_URL || 'https://script-snap.com/dashboard',
  chromeExecutablePath: process.env.CHROME_EXECUTABLE_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',

  // Chrome 专用 profile 目录（自动化运行时使用）
  // 默认使用专用 Bot profile，避免冲击用户日常使用的主 profile
  chromeUserDataDir: process.env.CHROME_USER_DATA_DIR ||
    path.join(os.homedir(), 'Library/Application Support/Google/Chrome'),
  chromeProfileDir: process.env.CHROME_PROFILE_DIR || 'ScriptSnapBot',

  // Clerk 自动续登与 Session 寿命配置（Hobby 套餐默认 7 天强制过期）
  clerk: {
    secretKey: (process.env.CLERK_SECRET_KEY || '').trim(),
    botUserId: (process.env.CLERK_BOT_USER_ID || '').trim(),
    apiBaseUrl: (process.env.CLERK_API_BASE_URL || 'https://api.clerk.com').replace(/\/+$/, ''),
    sessionMaxDays: Math.max(1, Number(process.env.AUTH_SESSION_MAX_DAYS || 7)),
  },

  // storageState 路径（历史遗留，保留作备用）
  storageStatePath: process.env.STORAGE_STATE_PATH ||
    path.join(__dirname, '../../playwright/.auth/state.json'),
  urlPoolDbPath: process.env.URL_POOL_DB_PATH ||
    path.join(__dirname, '../../data/url-source-pool.sqlite'),

  timeout: {
    pageLoad: 60000,
    analysisCompletion: 900000,
    selectorWait: 15000,
  },
  devMode: process.env.DEV_MODE === 'true'
};

module.exports = config;
