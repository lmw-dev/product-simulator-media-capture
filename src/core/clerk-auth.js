/**
 * clerk-auth.js
 *
 * 统一管理 Script Snap（Clerk）的认证状态读取与自动续登：
 * 1. 基于 Clerk Backend API (POST /v1/sign_in_tokens) 签发一次性登录票据，
 *    在 7 天 Session 过期后自动刷新 Chrome Profile 登录态，无需人工干预。
 * 2. 直接读取 Chrome 专用 Profile 的 Default/Cookies SQLite 元数据，
 *    基于 __client / __refresh_* 的真实创建时间计算 Session 剩余寿命，
 *    彻底解决历史 state.json 假数据问题。
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const config = require('../config/app-config');
const logger = require('./logger');

// Chrome WebKit 时间戳起点 (1601-01-01) 与 Unix 起点 (1970-01-01) 的秒差
const WEBKIT_EPOCH_OFFSET_SEC = 11644473600;

/**
 * 将 Chrome Cookies 表中的 WebKit 微秒时间戳转为 Unix 毫秒时间戳
 */
function webkitMicroToUnixMs(webkitMicro) {
  if (!webkitMicro || webkitMicro <= 0) return null;
  const unixSec = webkitMicro / 1000000 - WEBKIT_EPOCH_OFFSET_SEC;
  if (unixSec <= 0) return null;
  return Math.floor(unixSec * 1000);
}

/**
 * 判断页面 URL 是否处于登录/注册重定向状态
 */
function isLoginRedirectUrl(url) {
  if (!url) return false;
  return (
    url.includes('sign-in') ||
    url.includes('sign-up') ||
    url.includes('accounts.script-snap.com')
  );
}

/**
 * 检查是否已配置 Clerk Sign-in Token 自动续登能力
 */
function isAutoRefreshConfigured() {
  return Boolean(config.clerk.secretKey && config.clerk.botUserId);
}

/**
 * 调用 Clerk Backend API 创建一次性 Sign-in Token
 * 文档: https://clerk.com/docs/reference/backend-api/tag/Sign-in-Tokens#operation/CreateSignInToken
 */
function createClerkSignInToken({
  secretKey = config.clerk.secretKey,
  userId = config.clerk.botUserId,
  apiBaseUrl = config.clerk.apiBaseUrl,
  expiresInSeconds = 300,
  timeoutMs = 15000,
} = {}) {
  if (!secretKey || !userId) {
    return Promise.reject(new Error('Missing CLERK_SECRET_KEY or CLERK_BOT_USER_ID'));
  }

  return new Promise((resolve, reject) => {
    const endpoint = new URL(`${apiBaseUrl}/v1/sign_in_tokens`);
    const payload = JSON.stringify({
      user_id: userId,
      expires_in_seconds: expiresInSeconds,
    });

    const transport = endpoint.protocol === 'http:' ? http : https;
    const req = transport.request(
      {
        hostname: endpoint.hostname,
        port: endpoint.port || (endpoint.protocol === 'http:' ? 80 : 443),
        path: `${endpoint.pathname}${endpoint.search}`,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = JSON.parse(body);
          } catch {
            // ignore JSON parse error here, handle below
          }

          if (res.statusCode < 200 || res.statusCode >= 300) {
            const clerkMsg =
              parsed?.errors?.[0]?.long_message ||
              parsed?.errors?.[0]?.message ||
              body.slice(0, 200);
            return reject(
              new Error(`Clerk API HTTP ${res.statusCode}: ${clerkMsg}`)
            );
          }

          if (!parsed || (!parsed.token && !parsed.url)) {
            return reject(new Error('Clerk API returned invalid sign-in token payload'));
          }

          resolve({
            id: parsed.id,
            token: parsed.token,
            url: parsed.url || null,
            status: parsed.status,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Clerk API request timeout after ${timeoutMs}ms`));
    });
    req.on('error', (err) => reject(err));
    req.write(payload);
    req.end();
  });
}

/**
 * 构造带 __clerk_ticket 与 redirect_url 的核销链接
 */
function buildTicketSignInUrl(tokenResult, currentSignInUrl, dashboardUrl) {
  if (tokenResult.url) {
    try {
      const u = new URL(tokenResult.url);
      if (!u.searchParams.has('redirect_url')) {
        u.searchParams.set('redirect_url', dashboardUrl);
      }
      return u.toString();
    } catch {
      // fall through
    }
  }

  // 回退方案：直接基于当前被重定向的登录页拼装 ticket
  const baseUrl = currentSignInUrl || 'https://accounts.script-snap.com/sign-in';
  const u = new URL(baseUrl);
  u.searchParams.set('__clerk_ticket', tokenResult.token);
  u.searchParams.set('redirect_url', dashboardUrl);
  return u.toString();
}

/**
 * 使用 Clerk Sign-in Token 在当前 Playwright Page 中自动完成续登
 * 成功后，新的 7 天 Session 会自动持久化写入当前 Chrome Profile
 */
async function autoRefreshClerkSession(page, currentSignInUrl) {
  if (!isAutoRefreshConfigured()) {
    return { refreshed: false, reason: 'not_configured' };
  }

  logger.info('[AUTH] Session expired. Attempting automatic refresh via Clerk Sign-in Token...');

  let tokenResult;
  try {
    tokenResult = await createClerkSignInToken();
  } catch (err) {
    logger.error(`[AUTH] Failed to create Clerk sign-in token: ${err.message}`);
    return { refreshed: false, reason: `api_error: ${err.message}` };
  }

  const ticketUrl = buildTicketSignInUrl(tokenResult, currentSignInUrl, config.dashboardUrl);
  const maskedTokenId = tokenResult.id ? `${tokenResult.id.slice(0, 12)}...` : 'unknown';
  logger.info(`[AUTH] Sign-in token issued (${maskedTokenId}). Redeeming ticket in browser...`);

  try {
    await page.goto(ticketUrl, {
      waitUntil: 'domcontentloaded',
      timeout: config.timeout.pageLoad,
    });

    // 等待 Clerk 完成前端 ticket 核销并离开 sign-in / accounts 域名
    await page.waitForURL(
      (url) => {
        const href = url.toString();
        return href.includes('script-snap.com') && !isLoginRedirectUrl(href);
      },
      { timeout: 30000 }
    );

    // 若核销后落地在站点首页而非 /dashboard，则再显式跳转到 dashboard
    const landedUrl = page.url();
    if (!landedUrl.includes('/dashboard')) {
      logger.info(`[AUTH] Ticket redeemed (landed on ${landedUrl}). Navigating to dashboard...`);
      await page.goto(config.dashboardUrl, {
        waitUntil: 'domcontentloaded',
        timeout: config.timeout.pageLoad,
      });
      await page.waitForTimeout(1000);
    }

    const finalUrl = page.url();
    if (isLoginRedirectUrl(finalUrl)) {
      return {
        refreshed: false,
        reason: `redirected_back_to_login: ${finalUrl}`,
      };
    }

    logger.info(`[AUTH] ✅ Clerk session auto-refreshed successfully: ${finalUrl}`);
    return { refreshed: true, url: finalUrl };
  } catch (err) {
    logger.error(`[AUTH] Failed to redeem sign-in ticket in browser: ${err.message}`);
    return { refreshed: false, reason: `browser_redeem_error: ${err.message}` };
  }
}

/**
 * 读取 Chrome 专用 Profile 的真实登录态（替代过时的 playwright/.auth/state.json）
 *
 * 核心原则：
 *   Clerk 的 Cookie expires_utc 固定设为 1 年，不能反映 Hobby 套餐 7 天的服务端最大寿命。
 *   因此以 __client / __refresh_* 的 creation_utc + sessionMaxDays 推算真实剩余天数，
 *   并结合最近一次运行元数据（latestMeta）做交叉校验。
 */
function readChromeProfileAuthStatus({
  profilePath = path.join(config.chromeUserDataDir, config.chromeProfileDir),
  sessionMaxDays = config.clerk.sessionMaxDays,
  autoRefreshEnabled = isAutoRefreshConfigured(),
  latestMeta = null,
} = {}) {
  const cookiesDbPath = path.join(profilePath, 'Default', 'Cookies');
  if (!fs.existsSync(cookiesDbPath)) {
    return {
      valid: false,
      source: 'chrome_profile',
      profilePath,
      autoRefreshEnabled,
      reason: 'Chrome profile Cookies database not found',
    };
  }

  let db = null;
  try {
    const Database = require('better-sqlite3');
    db = new Database(cookiesDbPath, { readonly: true, fileMustExist: true, timeout: 3000 });
    const rows = db
      .prepare(
        `
        SELECT host_key, name, creation_utc, expires_utc, last_access_utc
        FROM cookies
        WHERE host_key LIKE '%script-snap%' OR host_key LIKE '%clerk%'
      `
      )
      .all();
    db.close();
    db = null;

    if (!rows || rows.length === 0) {
      return {
        valid: false,
        source: 'chrome_profile',
        profilePath,
        autoRefreshEnabled,
        cookieCount: 0,
        reason: 'no Script Snap / Clerk cookies found in Chrome profile',
      };
    }

    // 找关键认证 cookie：优先用 __client 或 __refresh_* 的 creation_utc 作为会话创建时间
    const clientCookie = rows.find((r) => r.name === '__client');
    const refreshCookie = rows.find((r) => r.name && r.name.startsWith('__refresh_'));
    const sessionCookie = rows.find((r) => r.name === '__session');
    const uatCookie = rows.find((r) => r.name === '__client_uat');

    const anchorCookie = clientCookie || refreshCookie || uatCookie || sessionCookie;
    if (!anchorCookie) {
      return {
        valid: false,
        source: 'chrome_profile',
        profilePath,
        autoRefreshEnabled,
        cookieCount: rows.length,
        reason: 'no Clerk session cookies (__client/__session) found',
      };
    }

    const sessionCreatedMs = webkitMicroToUnixMs(anchorCookie.creation_utc);
    const cookieExpiresMs = webkitMicroToUnixMs(anchorCookie.expires_utc);
    const nowMs = Date.now();

    if (!sessionCreatedMs) {
      return {
        valid: false,
        source: 'chrome_profile',
        profilePath,
        autoRefreshEnabled,
        cookieCount: rows.length,
        reason: 'invalid cookie creation timestamp',
      };
    }

    const maxLifetimeMs = sessionMaxDays * 24 * 60 * 60 * 1000;
    const estimatedExpiryMs = sessionCreatedMs + maxLifetimeMs;
    const remainingMs = estimatedExpiryMs - nowMs;
    const daysLeft = Math.floor(remainingMs / (24 * 60 * 60 * 1000));
    const hoursLeft = Math.floor(remainingMs / (60 * 60 * 1000));

    // 交叉校验：如果最近一次运行是在本次登录之后且报了 AUTH REQUIRED，则实际已失效
    const lastRunHitAuthError = Boolean(
      latestMeta &&
        typeof latestMeta.errorState === 'string' &&
        latestMeta.errorState.includes('AUTH REQUIRED') &&
        latestMeta.finishedAt &&
        new Date(latestMeta.finishedAt).getTime() > sessionCreatedMs
    );

    const cookieNotExpired = !cookieExpiresMs || cookieExpiresMs > nowMs;
    const withinSessionWindow = remainingMs > 0;

    let valid = cookieNotExpired && withinSessionWindow && !lastRunHitAuthError;
    let reason = null;

    if (lastRunHitAuthError) {
      reason = 'last run hit AUTH REQUIRED';
    } else if (!cookieNotExpired) {
      reason = 'cookie expired';
    } else if (!withinSessionWindow) {
      reason = `exceeded ${sessionMaxDays}-day Clerk session lifetime`;
      // 如果已配置自动续登，下一次 runner 执行会自动签发新 token 续期
      if (autoRefreshEnabled) {
        valid = true;
        reason = `session due for auto-refresh (>${sessionMaxDays}d)`;
      }
    }

    return {
      valid,
      source: 'chrome_profile',
      profilePath,
      anchorCookie: anchorCookie.name,
      sessionCreatedAt: new Date(sessionCreatedMs).toISOString(),
      estimatedExpiryAt: new Date(estimatedExpiryMs).toISOString(),
      sessionMaxDays,
      daysLeft,
      hoursLeft,
      autoRefreshEnabled,
      cookieCount: rows.length,
      relevantCookieCount: [clientCookie, refreshCookie, sessionCookie, uatCookie].filter(Boolean).length,
      ...(reason ? { reason } : {}),
    };
  } catch (err) {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
    return {
      valid: false,
      source: 'chrome_profile',
      profilePath,
      autoRefreshEnabled,
      reason: `cookies db read error: ${err.message}`,
    };
  }
}

module.exports = {
  isLoginRedirectUrl,
  isAutoRefreshConfigured,
  createClerkSignInToken,
  buildTicketSignInUrl,
  autoRefreshClerkSession,
  readChromeProfileAuthStatus,
};
