#!/usr/bin/env node
/**
 * check-auth.js
 *
 * 【本地预检】检查 Chrome 专用 Profile (ScriptSnapBot/Default/Cookies) 中的真实登录态，
 * 并基于 Clerk 服务端最大 Session 寿命（Hobby 套餐默认 7 天）估算剩余有效期。
 *
 * 用法：
 *   node src/check-auth.js
 *   npm run auth:check
 *
 * 退出码：
 *   0 = 当前 Session 在有效期内（或已配置 Clerk Sign-in Token 自动续登）
 *   1 = Profile 缺失 / Cookie 缺失 / 已超期且未配置自动续登
 */

const fs = require('fs');
const path = require('path');
const { readChromeProfileAuthStatus } = require('./core/clerk-auth');

const latestMetaPath = path.join(__dirname, '..', 'outputs', 'latest-run-meta.json');
let latestMeta = null;
if (fs.existsSync(latestMetaPath)) {
  try {
    latestMeta = JSON.parse(fs.readFileSync(latestMetaPath, 'utf-8'));
  } catch {
    latestMeta = null;
  }
}

const status = readChromeProfileAuthStatus({ latestMeta });

console.log('\n[auth:check] 检查 Chrome 专用 Profile 真实登录态...');
console.log(`[auth:check] Profile 路径: ${status.profilePath}`);
console.log(`[auth:check] 自动续登 (Clerk Sign-in Token): ${status.autoRefreshEnabled ? '✅ 已配置' : '⚠️ 未配置'}\n`);

if (status.sessionCreatedAt) {
  console.log(`  锚点 Cookie : ${status.anchorCookie}`);
  console.log(`  登录时间    : ${status.sessionCreatedAt}`);
  console.log(`  预计过期    : ${status.estimatedExpiryAt} (按 ${status.sessionMaxDays} 天上限估算)`);
  console.log(`  剩余时间    : ${status.daysLeft} 天 (${status.hoursLeft} 小时)`);
  console.log(`  相关 Cookie : ${status.cookieCount} 个 (核心 ${status.relevantCookieCount} 个)`);
}

if (status.reason) {
  console.log(`  状态说明    : ${status.reason}`);
}

if (status.valid) {
  console.log('\n[auth:check] ✅ 登录态可用。\n');
  process.exit(0);
} else {
  console.log('\n[auth:check] ❌ 登录态不可用或已超过 Clerk 7 天上限。');
  console.log('  推荐方式（彻底免人工）：在 .env 中配置 CLERK_SECRET_KEY 与 CLERK_BOT_USER_ID 启用自动续登');
  console.log('  手动方式（临时刷新）  ：node src/capture-auth-state.js\n');
  process.exit(1);
}
