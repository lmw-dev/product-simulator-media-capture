const config = require('../config/app-config');
const logger = require('../core/logger');
const { isLoginRedirectUrl, autoRefreshClerkSession } = require('../core/clerk-auth');

async function openDashboard(page) {
  logger.info(`Opening dashboard at ${config.dashboardUrl}`);
  await page.goto(config.dashboardUrl, { waitUntil: 'domcontentloaded', timeout: config.timeout.pageLoad });
  await page.waitForTimeout(1000);

  let currentUrl = page.url();
  if (isLoginRedirectUrl(currentUrl)) {
    // 尝试通过 Clerk Sign-in Token 自动续登（解决 Hobby 套餐 7 天强制过期问题）
    const refreshResult = await autoRefreshClerkSession(page, currentUrl);
    if (!refreshResult.refreshed) {
      const detail =
        refreshResult.reason === 'not_configured'
          ? 'Auto-refresh not configured (set CLERK_SECRET_KEY & CLERK_BOT_USER_ID in .env) or run: node src/capture-auth-state.js'
          : `Auto-refresh failed (${refreshResult.reason}). Fallback: node src/capture-auth-state.js`;

      throw new Error(
        `[AUTH REQUIRED] Redirected to login page: ${currentUrl}\n` +
        `  ${detail}`
      );
    }

    currentUrl = page.url();
  }

  logger.info(`Dashboard opened successfully (${currentUrl})`);
}

module.exports = openDashboard;
