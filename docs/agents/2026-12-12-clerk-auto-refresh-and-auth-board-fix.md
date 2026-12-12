# 交接文档：Clerk Sign-in Token 自动续登与 Auth 状态板修复

- **日期**: 2026-12-12
- **范围**: `product-simulator-media-capture` 认证续登链路与状态板监控

## 1. 背景与根因
1. **每 7 天掉登录的真实原因**：Clerk Hobby 免费版将 Web Session 的 `Maximum lifetime` 硬锁在 **7 天**（不可在后台关闭或调长）。虽然 Chrome Profile 中 `__client` / `__session` Cookie 的 `expires_utc` 为 1 年，但服务端满 7 天仍会强制吊销 Session，导致 runner 周期性报 `[AUTH REQUIRED]`。
2. **Watchdog 假数据（112 天）的原因**：`src/status-board.js` 与 `src/check-auth.js` 仍在读取废弃的 `playwright/.auth/state.json`（停留在 2026-04-10），未与 runner 实际使用的 Chrome Profile（`ScriptSnapBot/Default/Cookies`）对齐。

## 2. 本次修改摘要
- **[src/config/app-config.js](file:///Users/liumingwei/01-project/12-liumw/18-product-simulator-media-capture/src/config/app-config.js)**
  - 在配置入口统一加载根目录 `.env`（静默模式，避免影响 `--json` 输出）。
  - 新增 `config.clerk` 配置项：`CLERK_SECRET_KEY`、`CLERK_BOT_USER_ID`、`CLERK_API_BASE_URL`、`AUTH_SESSION_MAX_DAYS`（默认 `7`）。
- **[src/core/clerk-auth.js](file:///Users/liumingwei/01-project/12-liumw/18-product-simulator-media-capture/src/core/clerk-auth.js)**（新增）
  - `createClerkSignInToken()`：调用 Clerk Backend API `POST /v1/sign_in_tokens` 签发 5 分钟一次性票据。
  - `autoRefreshClerkSession(page, currentSignInUrl)`：在 Playwright 页面中核销 `__clerk_ticket` 并重定向回 Dashboard，将新一轮 7 天 Session 持久化写入 `ScriptSnapBot` Chrome Profile。
  - `readChromeProfileAuthStatus()`：直接只读查询 `ScriptSnapBot/Default/Cookies` 中 `__client` / `__refresh_*` 的 `creation_utc`，结合 `AUTH_SESSION_MAX_DAYS` 与 `outputs/latest-run-meta.json` 交叉校验，输出真实剩余天数。
- **[src/steps/open-dashboard.js](file:///Users/liumingwei/01-project/12-liumw/18-product-simulator-media-capture/src/steps/open-dashboard.js)**
  - 当检测到重定向至登录页时，优先尝试调用 `autoRefreshClerkSession()` 无感续登；仅当未配置密钥或续登失败时才抛出 `[AUTH REQUIRED]`。
- **[src/status-board.js](file:///Users/liumingwei/01-project/12-liumw/18-product-simulator-media-capture/src/status-board.js)** & **[src/check-auth.js](file:///Users/liumingwei/01-project/12-liumw/18-product-simulator-media-capture/src/check-auth.js)**
  - 统一改用 `readChromeProfileAuthStatus()`，废弃对 `playwright/.auth/state.json` 的读取。
- **[.env.example](file:///Users/liumingwei/01-project/12-liumw/18-product-simulator-media-capture/.env.example)**
  - 补充 `CLERK_SECRET_KEY`、`CLERK_BOT_USER_ID`、`AUTH_SESSION_MAX_DAYS` 模板项。

## 3. 部署与验收步骤（Mac mini）
1. 在 Mac mini 项目根目录 `.env` 中填入：
   ```env
   CLERK_SECRET_KEY=sk_live_你的密钥
   CLERK_BOT_USER_ID=user_你的机器人用户ID
   AUTH_SESSION_MAX_DAYS=7
   ```
2. 收紧 `.env` 文件权限：
   ```bash
   chmod 600 .env
   ```
3. 运行预检验证：
   ```bash
   node src/check-auth.js
   node src/status-board.js --json
   ```
4. （可选）强制验证自动续登：等待 12-18 自然触发，或手动退出 `ScriptSnapBot` 中的登录态后运行一次 `node src/run-single-analysis.js --from-pool` 观察日志中 `[AUTH] ✅ Clerk session auto-refreshed successfully`。

## 4. 后续建议
- **排查分析超时问题**：2026-12-12 06:01 与 06:16 两次运行均已通过登录页，但在 15 分钟后报 `result_page_failed: timeout`，建议单独排查 Script Snap 服务端任务队列或长视频处理超时问题。
- **定期轮换密钥**：如在 Clerk Dashboard 轮换了 `CLERK_SECRET_KEY`，需同步更新 Mac mini 的 `.env`。
