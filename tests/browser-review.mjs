// Local and CI. Give each test a new browser profile, D1, R2 and simulated session.
import assert from "node:assert/strict";
import { createHash, pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { after, test } from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import wrangler from "wrangler";
import { inspectBackupZip } from "../app/lib/backup-zip.ts";
import { browserFiles } from "./fixtures/browser-files.mjs";
import { seedUploadUsage } from "./fixtures/upload-usage.mjs";

const { chromium, webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
const origin = "http://localhost";
const owner = "ui-fixture";
const tags = ["Project Sekai", "北,南", "朝、夕"];
const client = resolve("dist/client");
const root = resolve("dist/server");
const config = JSON.parse(readFileSync(join(root, "wrangler.json"), "utf8"));
const main = resolve(root, config.main);
const scripts = readdirSync(root, { recursive: true }).filter(name => name.endsWith(".js")).map(name => resolve(root, name));
const modules = [main, ...scripts.filter(path => path !== main)].map(path => ({ type: "ESModule", path }));
const migrations = readdirSync("drizzle").filter(name => name.endsWith(".sql")).sort()
  .map(name => wrangler.unstable_splitSqlQuery(readFileSync(join("drizzle", name), "utf8")));
const mime = { ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png" };

let browser;
after(async () => { await browser?.close(); });

async function fixture(t, width, count, useWebKit = false) {
  if (!useWebKit && !browser) {
    browser = await chromium.launch({ headless: true, channel: process.env.REVIEW_BROWSER || undefined });
  }
  const worker = new Miniflare(convertV4MiniflareOptions({
    modulesRoot: root, modules, compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
    d1Databases: ["DB"], r2Buckets: ["BUCKET"], bindings: { DEFAULT_USER_ID: owner },
    outboundService: () => new Response(null, { status: 503 }),
  }));
  const errors = [];
  let context, files;
  t.after(async () => {
    try { await context?.close(); } finally {
      files?.close();
      await worker.dispose();
    }
    assert.deepEqual(errors, []);
  });
  const db = await worker.getD1Database("DB");
  for (const statements of migrations) await db.batch(statements.map(query => db.prepare(query)));
  const token = randomUUID();
  const digest = createHash("sha256").update(token).digest("hex");
  const now = Date.now();
  const titles = ["晴空列车", "夜航图书室", "薄荷汽水", "冬日来信"];
  await db.batch([
    db.prepare("INSERT INTO admin_account(id,username,password_hash,created_at,updated_at) VALUES(1,'demo','unused',1,1)"),
    db.prepare("INSERT INTO admin_sessions(session_token_hash,created_at,expires_at,last_used_at) VALUES(?,?,?,?)")
      .bind(digest, now, now + 900000, now),
    ...Array.from({ length: count }, (_, i) => db.prepare(
      "INSERT INTO user_subjects(id,user_key,type,title,note,source,score,global_score,status,tags,updated_at) VALUES(?,?,'anime',?,?,'manual',?,8.4,'watching',?,?)",
    ).bind(i + 1, owner, titles[i] || "作品 " + (i + 1), "模拟备注 " + (i + 1), 6 + i % 4, JSON.stringify(tags), now + i)),
  ]);
  const control = {};
  async function dispatch(url, method, original, body) {
    const headers = { ...original, cookie: control.anonymous ? "" : "__Host-yuexiaji_session=" + token };
    delete headers["accept-encoding"];
    delete headers["content-length"];
    const response = await worker.dispatchFetch(url, { method, headers, body });
    const result = Object.fromEntries(response.headers);
    for (const name of ["content-encoding", "content-length", "transfer-encoding", "set-cookie", "connection"]) delete result[name];
    return { status: response.status, headers: result, body: Buffer.from(await response.arrayBuffer()) };
  }
  if (useWebKit) files = await browserFiles(dispatch, errors);
  const mobile = width === 390;
  const options = {
    viewport: { width, height: mobile ? 844 : 980 }, isMobile: mobile, hasTouch: mobile,
    locale: "zh-CN", reducedMotion: "reduce", serviceWorkers: "block", baseURL: files?.origin ?? origin,
  };
  // WebKit private contexts reject IndexedDB Blob writes. An empty profile path
  // creates a fresh temporary directory that Playwright removes on close.
  context = useWebKit
    ? await webkit.launchPersistentContext("", { ...options, headless: true })
    : await browser.newContext(options);
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(12000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", dialog => control.dialog ? control.dialog(dialog) : dialog.accept());
  const writes = [];
  const requests = [];
  await context.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    if (url.origin !== options.baseURL) return route.abort();
    if (url.protocol === "blob:") return route.continue();
    try {
      const info = { path, method, req, url, route };
      requests.push({ path, method });
      if (await control.before?.(info)) return;
      if (files?.handles(info)) return await files.send(route);
      if (/^\/(?:_next\/|assets\/|favicon)/.test(path)) {
        const file = resolve(client, "." + path);
        if (!file.startsWith(client + sep) || !existsSync(file)) return await route.fulfill({ status: 404 });
        return await route.fulfill({ path: file, contentType: mime[extname(file)] });
      }
      const response = await dispatch(url.href, method, req.headers(), req.postDataBuffer() || undefined);
      if (method !== "GET" && path === "/api/media") {
        writes.push({ method, status: response.status, body: method === "POST" ? req.postDataJSON() : null });
      }
      if (await control.after?.({ ...info, status: response.status, data: response.body })) return;
      await route.fulfill(response);
    } catch (error) {
      if (!page.isClosed() && !/Target.*closed|already handled/.test(error.message)) errors.push(error.message);
      await route.abort().catch(() => {});
    }
  });
  const shot = async name => {
    const output = process.env.REVIEW_SHOTS;
    if (!output) return;
    const directory = useWebKit ? join(output, "webkit") : output;
    mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: join(directory, name + "-" + page.viewportSize().width + ".png"), animations: "disabled" });
  };
  return { db, worker, page, writes, requests, control, shot };
}

function screens(name, scenario, count = 4, useWebKit = false) {
  for (const width of [1440, 390]) {
    test((useWebKit ? "WebKit " : "") + name + " at " + width + "px", { timeout: 60000 }, async t => {
      await scenario(await fixture(t, width, count, useWebKit));
    });
  }
}

function coreScreens(name, scenario, count) {
  screens(name, scenario, count);
  screens(name, scenario, count, true);
}

async function openLibrary(page) {
  await page.goto("/");
  await page.getByText("冬日来信", { exact: true }).first().waitFor();
}
const addButton = page => page.locator(".add-trigger:visible, .mobile-nav-add:visible, .mobile-add:visible").first();
const action = (page, name) => page.getByRole("button", { name, exact: true }).first();

coreScreens("login accepts recovery codes with letters, digits and punctuation", async ({ page, control, shot }) => {
  control.anonymous = true;
  const submissions = [];
  control.before = async ({ path, req, route }) => {
    if (path === "/api/auth/login") await route.fulfill({ json: { ok: true, requires2fa: true } });
    else if (path === "/api/auth/2fa") {
      submissions.push(req.postDataJSON());
      await route.fulfill({ status: 401, json: { error: "验证码错误" } });
    } else return false;
    return true;
  };
  await page.goto("/login");
  await page.getByLabel("密码", { exact: true }).fill("fixture-only");
  await action(page, "登录").click();
  const input = page.getByLabel("6 位验证码或恢复码", { exact: true });
  await input.waitFor();
  assert.match(await page.locator(".auth-card").innerText(), /若用最后一枚登录，之后重新生成恢复码或关闭两步验证仍需验证器动态口令/);
  assert.doesNotMatch(await page.locator(".auth-card").innerText(), /剩余 \d+ 枚/);
  assert.equal(await input.getAttribute("inputmode"), "text");
  assert.equal(await input.getAttribute("autocomplete"), "one-time-code");
  assert.equal(await input.getAttribute("autocorrect"), "off");
  assert.equal(await input.evaluate(field => field.spellcheck), false);
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  for (const label of ["验证并登录", "返回密码登录"]) {
    assert.ok((await action(page, label).boundingBox()).height >= 44);
  }
  if (page.viewportSize().width < 680) {
    assert.ok(await input.evaluate(field => parseFloat(getComputedStyle(field).fontSize) >= 16));
  }
  await shot("login-recovery");
  await input.pressSequentially("AB_1-CD23Z");
  await action(page, "验证并登录").click();
  await page.getByText("验证码错误", { exact: true }).waitFor();
  assert.deepEqual(submissions, [{ code: "AB_1-CD23Z" }]);
  await action(page, "返回密码登录").click();
  assert.equal(await page.getByLabel("密码", { exact: true }).inputValue(), "");
});

screens("tag aliases migrate only on confirmation, sync without local settings and reject stale edits", async ({ page, db, writes, requests, shot }) => {
  const key = "yuexiaji:tag-preferences:v1";
  const legacy = { aliases: { "Project Sekai": "初音企划" }, pinned: ["Project Sekai"], hidden: ["其他"] };
  await page.addInitScript(([name, settings]) => {
    if (!sessionStorage.getItem("initialized")) {
      localStorage.setItem(name, JSON.stringify(settings));
      sessionStorage.setItem("initialized", "1");
    }
  }, [key, legacy]);
  const aliasWrites = () => requests.filter(req => req.method === "POST" && req.path === "/api/state").length;
  const stored = async () => (await db.prepare("SELECT tag_aliases_json FROM user_state WHERE user_key=?").bind(owner).first())?.tag_aliases_json;
  const original = () => db.prepare("SELECT id,score,note,tags,character_tags FROM user_subjects ORDER BY id").all().then(r => r.results);
  const before = await original();
  const modal = page.locator(".tag-manager-modal");
  const row = label => modal.locator(".tag-manager-row").filter({ has: page.getByText(label, { exact: true }) });
  const openTags = async () => {
    await page.locator(".tag-manage-trigger:visible").first().click();
    await action(modal, "管理列表显示").click();
  };
  const preview = async (from, to) => {
    await action(row(from), "重命名").click();
    await modal.getByLabel("重命名" + from, { exact: true }).fill(to);
    await action(modal, "预览").click();
    await modal.getByText(/影响 4 条收藏/).waitFor();
  };
  await openLibrary(page);
  await openTags();
  const migrate = action(modal, "保存到账号");
  await migrate.waitFor();
  await action(row("初音企划"), "已置顶").waitFor();
  await action(row("北,南"), "置顶").click();
  await page.waitForFunction(name => JSON.parse(localStorage.getItem(name)).pinned.includes("北,南"), key);
  assert.equal(aliasWrites(), 0);
  assert.equal(await stored(), undefined);
  await shot("tag-alias-import");
  await migrate.click();
  await migrate.waitFor({ state: "hidden" });
  assert.deepEqual(JSON.parse(await stored()), Object.entries(legacy.aliases));
  await preview("初音企划", "世界计划");
  await shot("tag-alias-preview");
  assert.equal(aliasWrites(), 1);
  await action(modal, "确认更新").click();
  await row("世界计划").waitFor();
  assert.deepEqual(JSON.parse(await stored()), [["Project Sekai", "世界计划"]]);
  const savedLocal = await page.evaluate(name => JSON.parse(localStorage.getItem(name)), key);
  assert.deepEqual(savedLocal.pinned, ["Project Sekai", "北,南"]);
  assert.deepEqual(savedLocal.hidden, ["其他"]);
  assert.deepEqual(savedLocal.aliases, legacy.aliases);
  await page.evaluate(name => localStorage.removeItem(name), key);
  await page.reload();
  await openTags();
  await action(row("世界计划"), "置顶").waitFor();
  await action(row("北,南"), "合并").click();
  await action(row("世界计划"), "合并到此处").click();
  await action(modal, "确认更新").click();
  await modal.getByText("合并 2 个来源标签").waitFor();
  assert.deepEqual(Object.fromEntries(JSON.parse(await stored())), { "Project Sekai": "世界计划", "北,南": "世界计划" });
  await preview("世界计划", "未提交的草稿");
  const changed = JSON.stringify([["Project Sekai", "另一设备"]]);
  await db.prepare("UPDATE user_state SET tag_aliases_json=? WHERE user_key=?").bind(changed, owner).run();
  await action(modal, "确认更新").click();
  await modal.getByRole("alert").filter({ hasText: "请刷新后重新核对" }).waitFor();
  assert.equal(await modal.getByLabel("重命名世界计划", { exact: true }).inputValue(), "未提交的草稿");
  assert.equal(await stored(), changed);
  await shot("tag-alias-conflict");
  await page.evaluate(([name, settings]) => localStorage.setItem(name, JSON.stringify(settings)), [key, legacy]);
  await page.reload();
  await openTags();
  await preview("另一设备", "Project Sekai");
  await action(modal, "确认更新").click();
  await row("Project Sekai").waitFor();
  assert.equal(await stored(), "[]");
  await page.reload();
  await openTags();
  await action(row("Project Sekai"), "已置顶").waitFor();
  assert.equal(await migrate.count(), 0);
  assert.equal(aliasWrites(), 5);
  assert.deepEqual(await original(), before);
  assert.deepEqual(writes, []);
});

test("unconfirmed local aliases stay private and a failed alias save keeps the preview for retry", { timeout: 60000 }, async t => {
  const { page, db, control, requests } = await fixture(t, 390, 4);
  await page.addInitScript(() => localStorage.setItem("yuexiaji:tag-preferences:v1",
    JSON.stringify({ aliases: { "Project Sekai": "待确认别名", "北,南": "另一个别名" } })));
  const failOnce = methodToBlock => async ({ path, method, route }) => {
    if (path !== "/api/state" || method !== methodToBlock) return;
    control.before = undefined;
    await route.fulfill({ status: 503, json: { error: "暂时无法连接" } });
    return true;
  };
  control.before = failOnce("GET");
  await openLibrary(page);
  const retry = action(page, "重新读取设置");
  await retry.waitFor();
  const modal = page.locator(".tag-manager-modal");
  const openTags = async () => {
    await page.locator(".tag-manage-trigger:visible").first().click();
    await action(modal, "管理列表显示").click();
  };
  await openTags();
  await modal.getByText("Project Sekai", { exact: true }).waitFor();
  assert.equal(await modal.getByText("待确认别名", { exact: true }).count(), 0);
  assert.equal(await action(modal, "保存到账号").count(), 0);
  assert.ok(await action(modal, "重命名").isDisabled());
  await action(modal, "完成").click();
  await retry.click();
  await retry.waitFor({ state: "hidden" });
  await openTags();
  const legacy = modal.locator(".tag-manager-row").filter({ hasText: "待确认别名" });
  await action(legacy, "重命名").click();
  const name = modal.getByLabel("重命名待确认别名", { exact: true });
  await name.fill("新别名");
  await action(modal, "预览").click();
  await modal.getByText(/一并保存本机/).waitFor();
  assert.equal(requests.filter(req => req.method === "POST" && req.path === "/api/state").length, 0);
  control.before = failOnce("POST");
  await action(modal, "确认更新").click();
  await modal.getByRole("alert").filter({ hasText: "暂时无法连接" }).waitFor();
  assert.equal(await name.inputValue(), "新别名");
  const stored = () => db.prepare("SELECT tag_aliases_json FROM user_state WHERE user_key=?").bind(owner).first();
  assert.equal(await stored(), null);
  await action(modal, "确认更新").click();
  await modal.getByText("新别名", { exact: true }).waitFor();
  assert.deepEqual(Object.fromEntries(JSON.parse((await stored()).tag_aliases_json)), { "Project Sekai": "新别名", "北,南": "另一个别名" });
});

screens("autofilled search keeps its rounded shell and cache help has breathing room", async ({ page, writes }) => {
  await page.addInitScript(() => localStorage.setItem("yuexiaji:theme", "ziye"));
  await openLibrary(page);
  const search = page.locator(".library-search input");
  // Exercise the native pseudo-class without saving credentials in a browser profile.
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    const { root } = await session.send("DOM.getDocument");
    const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector: ".library-search input" });
    await session.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["autofill"] });
    assert.ok(await search.evaluate(el => el.matches(":autofill") && getComputedStyle(el).backgroundClip === "text"));
  } finally {
    await session.detach();
  }
  await search.fill("#4");
  await page.locator(".number-search-heading").waitFor();
  await search.clear();
  await page.locator(".number-search-heading").waitFor({ state: "hidden" });
  await action(page, "打开偏好设置").click();
  await page.locator('[data-route="cache"]').click();
  await page.locator(".cache-summary").waitFor();
  const checkbox = page.getByRole("checkbox", { name: "后台预取全部画廊预览图" });
  const hint = page.locator("#" + await checkbox.getAttribute("aria-describedby"));
  assert.match(await hint.textContent(), /默认只预取邻近页面/);
  const help = await hint.boundingBox();
  const summary = await page.locator(".cache-summary").boundingBox();
  assert.ok(summary.y - help.y - help.height >= 12);
  assert.deepEqual(writes, []);
});

screens("Agent upload usage loads on demand, warns per identity and retries unavailable data", async ({ page, control, db, requests, shot }) => {
  if (page.viewportSize().width === 390) await page.addInitScript(() => localStorage.setItem("yuexiaji:theme", "ziye"));
  const { month } = await seedUploadUsage(db, owner);
  await openLibrary(page);
  const usageRequests = () => requests.filter(req => req.path === "/api/upload-usage");
  await action(page, "打开偏好设置").click();
  const entry = page.locator('[data-route="uploads"]');
  await entry.waitFor();
  assert.deepEqual(usageRequests(), []);
  await entry.click();
  const panel = page.getByRole("region", { name: "本月上传统计" });
  const totals = panel.locator("strong");
  await totals.waitFor();
  assert.equal(await totals.innerText(), "1,312 张 · 1.51 GiB");
  const [year, number] = month.split("-");
  assert.ok((await panel.innerText()).includes(year + " 年 " + Number(number) + " 月新增 · 北京时间"));
  const rows = panel.locator("dl > div");
  assert.deepEqual(await rows.locator("dt").allInnerTexts(), ["Nova", "Hikari", "Codex", "MCP 音乐封面"]);
  assert.equal(await rows.nth(0).getByRole("status").innerText(), "张数已达到提醒值");
  assert.equal(await rows.nth(1).getByRole("status").innerText(), "用量已达到提醒值");
  assert.equal(await rows.getByRole("status").count(), 2);
  assert.match(await rows.nth(3).innerText(), /展示图 2 MiB · 预览图 0 B/);
  assert.match(await panel.innerText(), /1,000 张或 1 GiB.*仍可上传/);
  const fits = () => panel.evaluate(el => [el, el.closest(".preferences-content"), document.documentElement]
    .every(node => node.scrollWidth <= node.clientWidth));
  assert.ok(await fits());
  await shot("agent-upload-usage");
  if (page.viewportSize().width === 390) {
    await page.setViewportSize({ width: 320, height: 760 });
    assert.ok(await fits());
  }
  control.before = async ({ route, path }) => {
    if (path !== "/api/upload-usage") return;
    await route.fulfill({ status: 503, json: { error: "private database details" } });
    return true;
  };
  await action(panel, "刷新统计").click();
  await panel.getByRole("alert").waitFor();
  assert.equal(await totals.count(), 0);
  assert.ok(!(await panel.innerText()).includes("private database details"));
  control.before = null;
  await db.prepare("UPDATE agent_operations SET upload_confirmed_at=1").run();
  await action(panel, "重试").click();
  await totals.waitFor();
  assert.equal(await totals.innerText(), "0 张 · 0 B");
  assert.equal(await rows.getByRole("status").count(), 0);
  assert.deepEqual(usageRequests().map(req => req.method), ["GET", "GET", "GET"]);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  if (page.viewportSize().width === 320) await page.locator('[data-route="uploads"]:focus').waitFor();
});

test("appearance highlights align after resizing and the check follows the selected theme", { timeout: 60000 }, async t => {
  const { page, shot } = await fixture(t, 1440, 4);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("yuexiaji:theme", "ziye"));
  await openLibrary(page);
  await action(page, "打开偏好设置").click();
  await action(page, "书卷宋体").click();
  await page.getByRole("button", { name: /日文优先/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".theme-options").waitFor();
  await page.setViewportSize({ width: 1440, height: 980 });
  await page.locator(".landscape-options").waitFor();

  // The desktop entrance scales the entire panel. Check the painted highlights after it settles.
  const positions = await page.locator(".preferences").evaluate(async panel => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(panel.getAnimations({ subtree: true }).map(animation => animation.finished));
    return Array.from(panel.querySelectorAll(".font-options, .title-options"), group => {
      const button = group.querySelector('button[aria-pressed="true"]');
      const rect = button.getBoundingClientRect();
      const bounds = group.getBoundingClientRect();
      const highlight = getComputedStyle(group, "::before");
      const translation = new DOMMatrixReadOnly(highlight.transform);
      return {
        label: button.querySelector("b").textContent,
        opacity: highlight.opacity,
        errors: [
          bounds.left + group.clientLeft + translation.m41 - rect.left,
          bounds.top + group.clientTop + translation.m42 - rect.top,
          parseFloat(highlight.width) - rect.width, parseFloat(highlight.height) - rect.height,
        ],
      };
    });
  });
  assert.deepEqual(positions.map(item => item.label), ["书卷宋体", "日文优先"]);
  for (const { label, opacity, errors } of positions) {
    assert.equal(opacity, "1");
    assert.ok(errors.every(error => Math.abs(error) <= 1), label + " highlight offsets: " + errors.join(", "));
  }
  await shot("appearance-restored");

  const themeChecks = () => page.locator('.landscape-options .theme-check[aria-hidden="true"]').evaluateAll(marks =>
    marks.filter(mark => getComputedStyle(mark).stroke !== "none").map(mark => mark.closest("button").getAttribute("aria-pressed")));
  assert.deepEqual(await themeChecks(), ["true"]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".landscape-options button").filter({ hasText: "月华" }).press("Enter");
  await page.locator('html[data-theme="yuehua"]').waitFor();
  assert.deepEqual(await themeChecks(), ["true"]);
});

test("summary and library tabs fit narrow screens and the calendar breakpoint", { timeout: 60000 }, async t => {
  const { page, shot } = await fixture(t, 1440, 4);
  await openLibrary(page);
  // Exercise both directions without pausing for unrelated animations.
  const check = async width => {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const fits = await page.locator(".unified-library-tabs").evaluate(tabs => {
      const summary = document.querySelector(".collection-summary");
      const box = tabs.getBoundingClientRect();
      const buttons = Array.from(tabs.querySelectorAll("button"));
      const nav = document.querySelector(".mobile-view-tabs");
      return document.documentElement.scrollWidth <= innerWidth && nav.scrollWidth <= nav.clientWidth
        && parseFloat(getComputedStyle(summary).paddingTop) >= 12
        && buttons.length === 6 && buttons.every(button => {
          const r = button.getBoundingClientRect();
          return r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom && r.top >= box.top;
        });
    });
    assert.ok(fits, "Overflow or clipped shortcuts at " + width + "px");
    if (width === 901) {
      assert.ok(await page.evaluate(() =>
        document.querySelector(".library-panel").getBoundingClientRect().right <=
        document.querySelector(".schedule-panel").getBoundingClientRect().left
      ), "calendar must occupy the right column at 901px");
    }
  };
  for (const width of [320, 390, 680, 681, 900, 901, 1024, 1440]) await check(width);
  for (const reducedMotion of ["reduce", "no-preference"]) {
    await page.emulateMedia({ reducedMotion });
    for (let round = 0; round < 4; round++) {
      for (const width of [1440, 320, 900, 901, 900, 320]) await check(width);
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [320, 901]) {
    await check(width);
    await shot("resize");
  }
});

test("filtered mobile gallery separates collection statistics from working page controls", { timeout: 60000 }, async t => {
  const { page, db, writes } = await fixture(t, 390, 65);
  const collection = "雨天片单";
  await db.prepare("UPDATE user_subjects SET type='visual', collection=?").bind(collection).run();
  await page.goto("/?media=visual&status=all&collection=" + encodeURIComponent(collection));
  const stats = page.locator(".gallery-library .collection-stats");
  const pages = page.locator(".page-numbers").first();
  await pages.waitFor();
  assert.match(await stats.innerText(), /雨天片单/);
  const card = await stats.boundingBox();
  assert.ok((await pages.boundingBox()).y - card.y - card.height >= 12);
  await action(page, "下一页").click();
  await pages.locator('[aria-current="page"][aria-label="第 2 页"]').waitFor();
  assert.deepEqual(writes, []);
});

screens("library preload checks exactly once, fences old previews and edits the refreshed row", async ({ page, db, control, requests, writes }) => {
  const lists = [];
  control.before = ({ path, method, url }) => {
    if (method === "GET" && path === "/api/media") lists.push(url.searchParams.get("view"));
  };
  const response = await page.goto("/");
  assert.match(response.headers().link, /<\/api\/library-versions>; rel=preload; as=fetch; crossorigin=anonymous/);
  assert.match(response.headers()["cache-control"], /private, no-store/);
  const original = page.getByText("冬日来信", { exact: true }).first();
  await original.waitFor();
  await page.waitForFunction(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("yuexiaji-library");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const request = db.transaction("snapshots").objectStore("snapshots").get("media");
      request.onsuccess = () => resolve(!!request.result?.version);
      request.onerror = () => reject(request.error);
      db.close();
    };
  }));
  const checks = () => requests.filter(r => r.path === "/api/library-versions").length;
  assert.equal(checks(), 1);
  assert.deepEqual(lists, ["library"]);
  await db.prepare("UPDATE user_subjects SET title='更新的来信',progress=3,updated_at=updated_at+100 WHERE id=4").run();
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const observe = control.before;
  control.before = async info => {
    observe(info);
    if (info.path === "/api/library-versions") await hold;
  };
  const updating = page.getByText("正在核对云端数据", { exact: false });
  const card = title => page.locator(".anime-card, .anime-list-row").filter({ hasText: title }).locator(".record").first();
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await original.waitFor();
    await updating.waitFor();
    await card("冬日来信").click();
    await page.getByText("待收藏核对完成后再修改", { exact: true }).waitFor();
    assert.deepEqual(writes, []);
    assert.deepEqual(lists, ["library"]);
  } finally {
    release();
  }
  await page.getByText("更新的来信", { exact: true }).first().waitFor();
  await updating.waitFor({ state: "hidden" });
  assert.equal(checks(), 2);
  assert.deepEqual(lists, ["library", "library"]);
  const saved = page.waitForResponse(r => r.url().endsWith("/api/media") && r.request().method() === "POST");
  await card("更新的来信").click();
  assert.equal((await saved).status(), 200);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.progress, 4);
  assert.equal(writes[0].body.title, undefined);
  assert.deepEqual(await db.prepare("SELECT title,progress FROM user_subjects WHERE id=4").first(), {
    title: "更新的来信", progress: 4,
  });
});

screens("closing a pending panel never resurrects the dialog or a draft when its code arrives", async ({ page, control, writes }) => {
  await openLibrary(page);
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  let panelPath;
  control.before = async ({ path }) => {
    const file = resolve(client, "." + path);
    if (path.endsWith(".js") && file.startsWith(client + sep) && existsSync(file) && readFileSync(file, "utf8").includes("add-title")) {
      panelPath = path;
      await hold;
    }
  };
  const loaded = page.waitForResponse(r => !!panelPath && new URL(r.url()).pathname === panelPath);
  try {
    await addButton(page).click();
    const notice = page.getByRole("dialog", { name: "正在打开窗口" });
    await action(notice, "关闭").click();
    await notice.waitFor({ state: "hidden" });
  } finally {
    release();
  }
  await (await loaded).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await page.getByRole("dialog").count(), 0);
  await addButton(page).click();
  const form = page.getByRole("dialog", { name: "新的收藏" });
  await form.locator("textarea").fill("临时草稿");
  assert.equal(await form.locator("textarea").inputValue(), "临时草稿");
  assert.deepEqual(writes, []);
});

screens("gallery rejects an over-capacity selection before uploading", async ({ page, writes, requests, shot }) => {
  await openLibrary(page);
  await addButton(page).click();
  await page.locator(".media-type-picker button").filter({ hasText: "画廊" }).click();
  await page.locator("#add-gallery-images-input").setInputFiles(Array.from({ length: 61 }, (_, i) => ({
    name: "mock" + i + ".webp", mimeType: "image/webp",
    buffer: Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvB8AAAAdQ1UZ0t/+BiOh/AAA=", "base64"),
  })));
  const alert = page.getByText(/本次未上传/);
  await alert.waitFor();
  await alert.scrollIntoViewIfNeeded();
  await shot("capacity");
  assert.equal(requests.filter(r => r.path === "/api/media-assets" && r.method === "POST").length, 0);
  assert.equal(writes.length, 0);
});

async function selectAll(page) {
  await page.getByRole("button", { name: "批量选择" }).last().click();
  await page.getByRole("button", { name: /全选筛选结果/ }).first().click();
}

async function appendTags(page) {
  await openLibrary(page);
  await selectAll(page);
  await page.getByLabel("待追加标签").fill("归档 新增");
  await action(page, "应用到 4 项").click();
}

coreScreens("append preserves exact existing tags, notes and ratings in D1", async ({ page, db, writes, shot }) => {
  await appendTags(page);
  await page.getByText("已保存 4 项。", { exact: true }).waitFor();
  assert.equal(writes.length, 4);
  for (const write of writes) {
    assert.deepEqual(Object.keys(write.body).sort(), ["expectedRevision", "id", "tags"]);
    assert.equal(write.status, 200);
  }
  const rows = (await db.prepare("SELECT id,tags,note,score,global_score,source FROM user_subjects ORDER BY id").all()).results;
  assert.equal(rows.length, 4);
  for (const [i, row] of rows.entries()) assert.deepEqual(row, {
    id: i + 1, tags: JSON.stringify([...tags, "归档 新增"]), note: "模拟备注 " + (i + 1),
    score: 6 + i, global_score: 8.4, source: "manual",
  });
  await shot("batch");
});

for (const mode of ["cancel", "filter", "remote delete", "remote edit"]) {
  screens("in-flight organization stops on " + mode, async ({ page, db, writes, control, shot }) => {
    const first = Promise.withResolvers();
    const release = Promise.withResolvers();
    control.before = async ({ path, method }) => {
      if (path === "/api/media" && method === "POST") {
        first.resolve();
        await release.promise;
      }
    };
    const remove = page.getByRole("button", { name: /删除已选/ }).first();
    const saved = page.waitForResponse(r => r.url().includes("/api/media") && r.request().method() === "POST");
    try {
      await appendTags(page);
      await first.promise;
      assert.equal(await remove.isDisabled(), true);
      if (mode === "cancel") {
        await shot("batch-busy");
        await page.getByRole("button", { name: "取消选择" }).last().click();
      }
      if (mode === "filter") await page.getByRole("button", { name: /未开始/ }).first().click();
      if (mode === "remote delete") await db.prepare("DELETE FROM user_subjects WHERE id=3").run();
      if (mode === "remote edit") await db.prepare("UPDATE user_subjects SET note='edited' WHERE id=3").run();
    } finally { release.resolve(); }
    await saved;
    if (mode.startsWith("remote")) await page.getByText(/第 2 项未确认/).waitFor();
    await page.waitForLoadState("networkidle");
    assert.deepEqual(writes.map(write => write.status), mode.startsWith("remote") ? [200, mode === "remote delete" ? 404 : 409] : [200]);
    assert.deepEqual(writes[0].body.tags, [...tags, "归档 新增"]);
    if (mode === "cancel") {
      await selectAll(page);
      await remove.click();
      await page.getByText(/已删除 4 项收藏/).waitFor();
      assert.deepEqual(writes.map(write => write.method), ["POST", "DELETE", "DELETE", "DELETE", "DELETE"]);
      assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM user_subjects").first()).n, 0);
    }
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM user_subjects WHERE id>4").first()).n, 0);
    if (mode === "remote edit") assert.equal((await db.prepare("SELECT note FROM user_subjects WHERE id=3").first()).note, "edited");
  });
}

for (const mode of ["a lost creation", "two lost responses", "a long review after two lost responses"]) {
  const doubleLoss = mode !== "a lost creation";
  const longReview = mode.startsWith("a long review");
  screens("device draft recovers " + mode, async ({ page, control, db }) => {
    const posts = [];
    control.after = async ({ path, req, route, method, status }) => {
      if (path !== "/api/devices" || method !== "POST") return;
      posts.push({ status, data: req.postDataJSON() });
      if (posts.length === 1 || (doubleLoss && posts.length === 3)) {
        await route.abort("connectionreset");
        return true;
      }
    };
    await page.goto("/?view=devices");
    await action(page, "添加设备").waitFor();
    await addButton(page).click();
    const name = page.getByLabel("设备名称");
    const add = action(page, "加入藏品库");
    await name.fill("初始名称");
    await page.getByLabel("特性标签").fill("Project Sekai");
    await page.getByLabel("评价", { exact: true }).fill("模拟备注");
    await add.click();
    await page.locator(".detail-save-error").waitFor();
    const review = page.getByPlaceholder("使用感受、购入理由…");
    if (longReview) await review.fill("长".repeat(2010));
    await name.fill("修改后名称");
    await add.click();
    if (doubleLoss) {
      await page.locator(".detail-save-error").waitFor();
      if (longReview) await review.fill("保留草稿");
      await name.fill("初始名称");
      await add.click();
    }
    await name.waitFor({ state: "hidden" });
    const expected = doubleLoss ? "初始名称" : "修改后名称";
    await page.getByText(expected, { exact: true }).first().waitFor();
    assert.deepEqual(posts.map(p => p.status), doubleLoss ? [200, 200, 200, 200] : [200, 200, 200]);
    assert.deepEqual(posts[0].data, posts[1].data);
    const fields = ["expectedUpdatedAt", "id", "name"];
    if (longReview) fields.push("review");
    for (const { data } of posts.slice(2)) assert.deepEqual(Object.keys(data).sort(), fields);
    const rows = (await db.prepare("SELECT id,name,tags,review FROM user_devices").all()).results;
    assert.deepEqual(rows, [{ id: posts[2].data.id, name: expected, tags: JSON.stringify(["Project Sekai"]), review: longReview ? "保留草稿" : "模拟备注" }]);
  });
}

screens("disabling two-factor authentication hides obsolete recovery codes", async ({ page, control, shot }) => {
  let enabled = true;
  control.before = async ({ path, method, req, route }) => {
    if (path !== "/api/auth/security") return;
    const respond = async json => { await route.fulfill({ json }); return true; };
    if (method === "GET") return respond({
      account: { username: "demo", twoFactorEnabled: enabled, mustChangePassword: false, sessionDuration: 2592000 },
      durations: [2592000], sessions: [],
    });
    const op = req.postDataJSON().action;
    if (op === "recovery-regenerate") return respond({ ok: true, backupCodes: ["SYNTHETIC-DISPLAY"] });
    if (op === "2fa-disable") { enabled = false; return respond({ ok: true }); }
    throw Error("Unexpected mock action");
  };
  await openLibrary(page);
  await action(page, "打开偏好设置").click();
  await page.getByText("账号安全", { exact: true }).first().click();
  const card = page.locator(".twofa-card");
  for (const [start, finish] of [["重新生成恢复码", "确认生成"], ["关闭两步验证", "确认关闭"]]) {
    await action(card, start).click();
    await card.locator('input[type=password]:not([autocomplete="one-time-code"])').fill("simulated");
    await card.getByPlaceholder("6 位动态口令或一次性恢复码").fill("D3MO-RC_42");
    await action(card, finish).click();
    if (finish === "确认生成") await card.locator(".backup-codes").waitFor();
  }
  await card.getByText("未开启", { exact: true }).waitFor();
  await card.scrollIntoViewIfNeeded();
  assert.equal(await card.locator(".backup-codes").count(), 0);
  await shot("account");
});

coreScreens("an exact storage duplicate shows the conflict and keeps the unsaved draft", async ({ db, page, shot }) => {
  await db.prepare("INSERT INTO media_storage_links(user_key,media_id,provider,path,url,is_primary,created_at,updated_at) VALUES(?,4,'mega','/动画/冬日来信','https://example.invalid/letter',1,1,1)")
    .bind(owner).run();
  await openLibrary(page);
  await page.locator(".anime-card").filter({ hasText: "冬日来信" }).getByRole("button", { name: /详情/ }).first().click();
  const drawer = page.locator(".detail-drawer");
  await action(drawer, "编辑").click();
  const storage = drawer.locator(".detail-storage-links");
  await storage.locator(".detail-source-links-toggle").click();
  await storage.locator(".detail-storage-add").click();
  await storage.getByLabel("网盘链接").fill("https://example.invalid/letter");
  await storage.getByLabel("网盘路径").fill("/动画/冬日来信");
  await action(storage.locator(".detail-storage-editor"), "保存").click();
  const alert = storage.getByRole("alert");
  await alert.filter({ hasText: /相同路径和分享链接/ }).waitFor();
  assert.equal(await storage.getByLabel("网盘路径").inputValue(), "/动画/冬日来信");
  assert.equal(await storage.locator("article").count(), 1);
  await alert.scrollIntoViewIfNeeded();
  assert.ok(await alert.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await shot("storage-duplicate");
  await storage.getByLabel("网盘路径").fill("/动画/冬日来信/第二份");
  await action(storage.locator(".detail-storage-editor"), "保存").click();
  await storage.locator("article").nth(1).waitFor();
  assert.equal(await alert.count(), 0);
});

screens("archive review reflects provider IDs and saved links without exporting paths", async ({ db, page, shot }) => {
  for (const [id, metadata] of [[1, { tmdbId: 123 }], [2, { vndbId: "v42" }], [3, { sources: { anilist: "456" } }]]) {
    await db.prepare("UPDATE user_subjects SET metadata=? WHERE id=?").bind(JSON.stringify(metadata), id).run();
  }
  await openLibrary(page);
  await page.locator(".archive-review summary").click();
  const filters = page.locator(".review-filters button");
  const missing = filters.filter({ hasText: "缺来源" });
  const noLinks = filters.filter({ hasText: "无存储关联" });
  assert.match(await missing.innerText(), /1$/);
  const row = page.locator(".review-rows button").filter({ hasText: "冬日来信" });
  const toggle = page.locator(".detail-storage-links .detail-source-links-toggle");
  const link = page.locator(".detail-storage-links article");
  await row.click();
  await action(page.locator(".detail-drawer"), "编辑").click();
  await toggle.click();
  await page.locator(".detail-storage-add").click();
  await page.getByLabel("网盘路径").fill("/fixtures/archive");
  await action(page.locator(".detail-storage-editor"), "保存").click();
  await link.waitFor();
  await action(link, "编辑").click();
  await page.getByLabel("网盘路径").fill("/fixtures/archive-check");
  const [update] = await Promise.all([
    page.waitForRequest(req => req.method() === "PATCH" && new URL(req.url()).pathname === "/api/media/storage"),
    action(page.locator(".detail-storage-editor"), "保存").click(),
  ]);
  assert.ok(update.postDataJSON().expectedUpdatedAt > 0);
  await link.getByText(/archive-check/).waitFor();
  await page.getByLabel("关闭详情").click();
  await page.locator("#detail-title").waitFor({ state: "hidden" });
  assert.match(await noLinks.innerText(), /3$/);
  assert.match(await row.innerText(), /仅关联或未验证/);
  await missing.scrollIntoViewIfNeeded();
  await shot("archive");
  const [file] = await Promise.all([page.waitForEvent("download"), action(page, "导出清单").click()]);
  const exported = JSON.parse(readFileSync(await file.path(), "utf8"));
  assert.ok(exported.find(item => item.id === 4).flags.includes("仅关联或未验证"));
  assert.ok(!JSON.stringify(exported).includes("/fixtures"));
  await row.click();
  await action(page.locator(".detail-drawer"), "编辑").click();
  await toggle.click();
  await link.getByText("删除", { exact: true }).click();
  await link.waitFor({ state: "hidden" });
  await page.getByLabel("关闭详情").click();
  assert.match(await noLinks.innerText(), /4$/);
});

coreScreens("reload and Forward select the right work and Back aborts delayed reads", async ({ page, control, shot }) => {
  const title = page.locator("#detail-title");
  const open = async text => {
    await page.locator(".anime-card").filter({ hasText: text }).getByRole("button", { name: /详情/ }).first().click();
    await title.waitFor();
  };
  const back = async () => { await page.goBack(); await title.waitFor({ state: "hidden" }); };
  await openLibrary(page);
  await open("冬日来信");
  await page.reload();
  await page.getByText("冬日来信", { exact: true }).first().waitFor();
  await open("薄荷汽水");
  await back();
  await page.goForward();
  await title.waitFor();
  assert.equal(await page.locator("[role=dialog]").filter({ has: title }).locator("h3").first().textContent(), "薄荷汽水");
  await shot("forward");
  await back();
  const release = Promise.withResolvers();
  const started = Promise.withResolvers();
  control.before = async ({ path, method, url }) => {
    if (path === "/api/media" && method === "GET" && url.searchParams.has("id")) {
      started.resolve();
      await release.promise;
    }
  };
  try {
    await page.goForward();
    await started.promise;
    await page.getByText("正在读取收藏详情…", { exact: true }).waitFor();
    await page.goBack();
  } finally { release.resolve(); }
  await page.waitForLoadState("networkidle");
  assert.equal(await title.isVisible(), false);
  assert.equal(await page.evaluate(() => history.state?.libraryDetail), undefined);
});

screens("changing a rating on the second page keeps that page after reordering", async ({ db, page, shot }) => {
  await page.goto("/?media=anime&status=all&sort=personal&page=2");
  const pager = page.locator(".collection-pagination:visible").first();
  await pager.getByText(/第 2\/2 页/).waitFor();
  await page.locator(".anime-card").first().getByRole("button", { name: /详情/ }).first().click();
  const detail = page.getByRole("dialog").filter({ has: page.locator("#detail-title") });
  await action(detail, "编辑").click();
  await detail.locator('.rating-stars button[aria-label^="10分"]').click();
  await action(detail, "保存修改").click();
  await detail.waitFor({ state: "hidden" });
  await page.waitForLoadState("networkidle");
  assert.equal(new URL(page.url()).searchParams.get("page"), "2");
  assert.match(await pager.innerText(), /第 2\/2 页/);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM user_subjects WHERE score=10").first()).n, 1);
  await pager.scrollIntoViewIfNeeded();
  await shot("page-after-edit");
}, 65);

screens("avatar upload failure announces local fallback and keeps the saved avatar", async ({ db, page, shot }) => {
  const saved = "/api/avatar?v=123";
  await db.prepare("INSERT INTO user_state(user_key,anime_json,avatar_image,updated_at) VALUES(?,'[]',?,1)")
    .bind(owner, saved).run();
  await page.route("**/api/avatar?*", route => route.fulfill({ path: "public/favicon-32.png", contentType: "image/png" }));
  await page.route("**/api/avatar", route => route.fulfill({ status: 503, json: { error: "模拟上传失败" } }));
  await openLibrary(page);
  await action(page, "打开偏好设置").click();
  await page.locator(".preferences-profile input[type=file]").setInputFiles("public/favicon-192.png");
  const toast = page.getByText("头像上传失败，仅在此浏览器显示", { exact: true }).first();
  await toast.waitFor();
  await shot("avatar-local");
  await toast.waitFor({ state: "hidden" });
  assert.ok(await page.evaluate(() => localStorage.getItem("yuexiaji:avatar")?.startsWith("data:image/")));
  assert.equal((await db.prepare("SELECT avatar_image FROM user_state WHERE user_key=?").bind(owner).first()).avatar_image, saved);
});

screens("restored pagination remains interactive and does not cross library boundaries", async ({ db, page, shot }) => {
  await db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<65) " +
    "INSERT INTO user_devices(user_key,name,category,updated_at) SELECT ?,'模拟设备 ' || i,'audio',i FROM n").bind(owner).run();
  const pager = page.locator(".collection-pagination:visible").first();
  const atPage = async n => {
    await pager.getByText(new RegExp("第 " + n + "/2 页")).waitFor();
    await page.waitForFunction(pageNumber => new URL(location.href).searchParams.get("page") === pageNumber, n === 1 ? null : String(n));
    // Allow deferred effects a chance to schedule an unintended second restoration.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.match(await pager.innerText(), new RegExp("第 " + n + "/2 页"));
  };
  await page.goto("/?page=2");
  await atPage(2);
  await action(pager, "上一页").click();
  await atPage(1);
  await action(pager, "下一页").click();
  await atPage(2);
  await action(page, "藏品库").click();
  await page.locator(".device-library").waitFor();
  await atPage(1);
  await shot("pager");
  await action(pager, "下一页").click();
  await atPage(2);
  await action(page, "ACGNM").click();
  await page.locator(".library-panel").waitFor();
  await atPage(1);
}, 65);

screens("time-only changes stay quiet and a failed version request recovers on focus", async ({ page, control, shot }) => {
  let checks = 0;
  let phase = "time";
  control.after = async ({ path, data, route }) => {
    if (path !== "/api/library-versions") return;
    checks++;
    if (phase === "failed") {
      await route.abort("failed");
    } else {
      const body = JSON.parse(data);
      body.airing = "schedule-" + checks;
      if (phase === "changed") body.media = "changed";
      await route.fulfill({ status: 200, json: body });
    }
    return true;
  };
  await openLibrary(page);
  const banner = page.locator(".save-notices").filter({ hasText: "稍后" });
  const focus = async () => {
    const response = page.waitForResponse(r => r.url().endsWith("/api/library-versions"));
    await page.evaluate(() => {
      const future = Date.now() + 31000;
      Date.now = () => future;
      window.dispatchEvent(new Event("focus"));
    });
    await (await response).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  };
  await focus();
  await focus();
  assert.equal(await banner.isVisible(), false);
  phase = "changed";
  await focus();
  await banner.waitFor();
  await shot("cloud");
  await action(banner, "稍后").click();
  await focus();
  assert.equal(await banner.isVisible(), false);
  phase = "failed";
  checks = 0;
  await page.reload();
  await page.getByText("冬日来信", { exact: true }).first().waitFor();
  assert.equal(checks, 1);
  phase = "recovered";
  await focus();
  await banner.waitFor();
  await action(banner, "稍后").click();
  await focus();
  assert.equal(checks, 3);
  assert.equal(await banner.isVisible(), false);
});

async function seedGalleryPair(worker) {
  const bucket = await worker.getR2Bucket("BUCKET");
  const key = "media-assets/" + createHash("sha256").update(owner).digest("hex") + "/gallery/000123";
  await bucket.put(key, Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvB8AAAAdQ1UZ0t/+BiOh/AAA=", "base64"),
    { httpMetadata: { contentType: "image/webp" } });
  await bucket.put(key + ".wall-v1.webp", Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvA0AAAAdQ1UZ0t/+BiOh/AAA=", "base64"));
}

coreScreens("restored shared photos download only wall previews and reuse the distinct refs", async ({ db, worker, page, control }) => {
  await seedGalleryPair(worker);
  for (const id of [1, 2]) {
    const path = "/api/media-assets?v=000123&ref=" + (id - 1);
    await db.prepare("UPDATE user_subjects SET type='visual',thumbnail=? WHERE id=?").bind(path, id).run();
    await db.prepare("INSERT INTO user_subject_images(user_key,subject_id,thumbnail,created_at,updated_at) VALUES(?,?,?,1,1)")
      .bind(owner, id, path).run();
  }
  const downloads = [];
  control.before = async ({ path, url }) => {
    if (path === "/api/media-assets") downloads.push([url.searchParams.get("ref"), url.searchParams.get("preview")]);
  };
  const loaded = async () => {
    await page.waitForFunction(() => {
      const images = [...document.querySelectorAll(".gallery-wall img")];
      return images.length === 2 && images.every(img => img.complete && img.naturalWidth > 0);
    });
    assert.deepEqual(await page.locator(".gallery-wall img").evaluateAll(images => images.map(img => img.naturalWidth)), [4, 4]);
  };
  await page.goto("/?media=visual&status=all");
  await loaded();
  assert.deepEqual(downloads.sort(), [["0", "wall"], ["1", "wall"]]);
  await page.reload();
  await loaded();
  assert.equal(downloads.length, 2);
}, 2);

const waitForDisplay = (page, width) => page.waitForFunction(
  expected => document.querySelector(".viewer-image img:not(.viewer-preview)")?.naturalWidth === expected, width,
);

async function openGallerySequence({ db, worker, page, control }, onSecondDisplay) {
  await seedGalleryPair(worker);
  await db.prepare("UPDATE user_subjects SET type='visual',thumbnail='/api/media-assets?v=000123&ref=' || id").run();
  const displays = [];
  control.before = async ({ path, url, route }) => {
    if (path !== "/api/media-assets") return;
    const ref = url.searchParams.get("ref");
    const preview = url.searchParams.has("preview");
    if (!preview) displays.push(ref);
    // Use distinct sizes to detect a stale first photo or the wrong resolution.
    if (ref !== "2") return;
    if (!preview) await onSecondDisplay?.();
    await route.fulfill({ path: preview ? "public/favicon-32.png" : "public/favicon-192.png", contentType: "image/png" });
    return true;
  };
  await page.goto("/?media=visual&status=all&sort=oldest");
  const first = page.locator(".gallery-picture").first();
  await first.waitFor();
  assert.deepEqual(displays, []);
  await first.click();
  await waitForDisplay(page, 8);
  return displays;
}

coreScreens("gallery viewer preloads one display and shares the request while showing the selected preview", async fixture => {
  const { page } = fixture;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  try {
    const displays = await openGallerySequence(fixture, () => {
      started.resolve();
      return release.promise;
    });
    await started.promise;
    assert.deepEqual(displays, ["1", "2"]);
    await action(page, "下一张").click();
    await page.waitForFunction(() => document.querySelector(".viewer-image img.viewer-preview")?.naturalWidth === 32);
    assert.ok(await page.locator(".viewer-image img.viewer-preview").isVisible());
    release.resolve();
    await waitForDisplay(page, 192);
    await page.locator(".viewer-image img.viewer-preview").waitFor({ state: "hidden" });
    assert.equal(displays.filter(ref => ref === "2").length, 1);
  } finally { release.resolve(); }
}, 3);

test("gallery viewer respects data saver while allowing explicit navigation", { timeout: 60000 }, async t => {
  const current = await fixture(t, 390, 3);
  const { page } = current;
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  const displays = await openGallerySequence(current);
  await page.waitForLoadState("networkidle");
  assert.deepEqual(displays, ["1"]);
  await page.keyboard.press("ArrowRight");
  await waitForDisplay(page, 192);
  assert.deepEqual(displays, ["1", "2"]);
});

test("gallery viewer can turn back while the next display is still downloading", { timeout: 60000 }, async t => {
  const current = await fixture(t, 1440, 3);
  const { page } = current;
  const release = Promise.withResolvers();
  try {
    const displays = await openGallerySequence(current, () => release.promise);
    await page.keyboard.press("ArrowRight");
    await page.locator(".viewer-preview").waitFor();
    await page.keyboard.press("ArrowLeft");
    await waitForDisplay(page, 8);
    release.resolve();
    await page.waitForLoadState("networkidle");
    assert.equal(await page.locator(".viewer-image img").evaluate(img => img.naturalWidth), 8);
    assert.equal(await action(page, "上一张").isDisabled(), true);
    assert.equal(displays.includes("3"), false);
  } finally { release.resolve(); }
});

screens("correcting a rejected gallery create replaces the invalid payload but keeps the key", async ({ page, db, writes, shot }) => {
  await openLibrary(page);
  await addButton(page).click();
  await page.locator(".media-type-picker button").filter({ hasText: "画廊" }).click();
  await page.getByPlaceholder("作品名称", { exact: true }).fill("修正地址");
  const add = async url => {
    await page.getByLabel("画廊图片地址").fill(url);
    await action(page, "添加地址").click();
  };
  await add("https://fixture.invalid/" + "z".repeat(502));
  await action(page, "加入月下集").click();
  const retry = action(page.locator(".overlay"), "重试保存");
  await retry.waitFor();
  assert.equal(writes[0].status, 400);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM agent_operations").first()).n, 0);
  await page.getByLabel("移除第 1 张图片").click();
  await retry.scrollIntoViewIfNeeded();
  await shot("gallery-retry");
  const valid = "https://fixture.invalid/correct";
  await add(valid);
  await retry.click();
  await page.locator("#add-title").waitFor({ state: "hidden" });
  assert.deepEqual(writes.map(write => write.status), [400, 201]);
  assert.ok(writes[0].body.idempotencyKey);
  assert.equal(writes[0].body.idempotencyKey, writes[1].body.idempotencyKey);
  const rows = (await db.prepare("SELECT thumbnail FROM user_subjects WHERE type='visual'").all()).results;
  assert.deepEqual(rows, [{ thumbnail: valid }]);
});

for (const failure of ["unknown write", "lost receipt"]) {
  screens("edited gallery draft retries original creation after " + failure, async ({ page, db, writes, control }) => {
    const unknown = failure === "unknown write";
    if (unknown) {
      await db.prepare("CREATE TRIGGER fail_child BEFORE INSERT ON user_subject_images BEGIN SELECT RAISE(ABORT,'fixture'); END").run();
    } else {
      control.after = async ({ path, method, route }) => {
        if (path !== "/api/media" || method !== "POST" || writes.length !== 1) return;
        await route.abort();
        return true;
      };
    }
    await openLibrary(page);
    await addButton(page).click();
    await page.locator(".media-type-picker button").filter({ hasText: "画廊" }).click();
    const title = page.getByPlaceholder("作品名称", { exact: true });
    await title.fill("原始名称");
    await page.getByLabel("画廊图片地址").fill("https://fixture.invalid/wall");
    await action(page, "添加地址").click();
    await action(page, "加入月下集").click();
    const retry = action(page.locator(".overlay"), "重试保存");
    await retry.waitFor();
    assert.equal(writes[0].status, unknown ? 503 : 201);
    assert.ok(writes[0].body.idempotencyKey);
    await title.fill("修改名称");
    await retry.click();
    if (unknown) {
      await page.getByText(/相同操作正在处理中/).first().waitFor();
      assert.deepEqual(writes.map(w => w.status), [503, 409]);
    } else {
      await page.locator("#add-title").waitFor({ state: "hidden" });
      assert.deepEqual(writes.map(w => w.status), [201, 201, 200]);
      assert.ok(writes[2].body.expectedRevision);
      assert.ok(writes[2].body.id);
    }
    assert.deepEqual(writes[0].body, writes[1].body);
    const rows = (await db.prepare("SELECT title FROM user_subjects WHERE type='visual'").all()).results;
    assert.deepEqual(rows, unknown ? [] : [{ title: "修改名称" }]);
    const ops = (await db.prepare("SELECT status_code FROM agent_operations").all()).results;
    assert.deepEqual(ops, [{ status_code: unknown ? 102 : 201 }]);
  });
}

screens("the gallery editor repairs an overlong legacy cover without changing private fields", async ({ page, db, worker, writes, shot }) => {
  const old = "https://fixture.invalid/" + "x".repeat(512);
  await db.prepare("UPDATE user_subjects SET type='visual',thumbnail=? WHERE id=1").bind(old).run();
  await db.prepare(
    "INSERT INTO media_storage_links(user_key,media_id,provider,path,is_primary,created_at,updated_at) VALUES(?,1,'baidu','/fixtures/art',1,1,1)"
  ).bind(owner).run();
  const fresh = "/api/media-assets?v=000123";
  await seedGalleryPair(worker);
  const read = () => db.prepare("SELECT id,note,score,global_score,tags,thumbnail FROM user_subjects WHERE id=1").first();
  const before = await read();
  await page.goto("/?media=visual&status=all");
  const retry = page.getByRole("button", { name: "重新加载 晴空列车" });
  await retry.click();
  await retry.waitFor();
  assert.equal(await page.locator(".gallery-viewer").count(), 0);
  const details = page.getByRole("button", { name: "查看详情 晴空列车" });
  await details.waitFor();
  await shot("broken-cover");
  await details.click();
  const info = page.locator(".photo-details");
  await info.getByText("百度网盘 · 已关联", { exact: true }).click();
  await info.getByText("/fixtures/art").waitFor();
  assert.equal(await info.locator("input,textarea,[role=radio]").count(), 0);
  await action(page, "编辑作品").click();
  const edit = page.locator(".photo-edit-dialog");
  await edit.locator(".photo-manage summary").click();
  await edit.getByLabel("移除第 1 张图片").click();
  await edit.getByLabel("画廊图片地址").fill(fresh);
  await action(edit, "添加地址").click();
  await action(edit.locator(".photo-heading"), "保存").click();
  await edit.waitFor({ state: "hidden" });
  assert.deepEqual(writes.map(write => write.status), [200]);
  assert.ok(writes[0].body.expectedRevision);
  assert.equal(writes[0].body.id, before.id);
  assert.deepEqual(await read(), { ...before, thumbnail: fresh });
  assert.deepEqual(await db.prepare("SELECT subject_id,thumbnail,is_cover FROM user_subject_images").first(),
    { subject_id: 1, thumbnail: fresh, is_cover: 1 });
  await page.getByLabel("关闭大图").click();
  await page.waitForFunction(() => document.querySelector(".gallery-wall img")?.naturalWidth === 4);
  await shot("repaired-cover");
}, 1);

screens("number lookup keeps the underlying scope, history and keyword grouping", async ({ db, page, writes, shot }) => {
  await db.prepare("INSERT INTO user_devices(id,user_key,name,category,updated_at) VALUES(1,?,'同号设备','audio',1)").bind(owner).run();
  await db.prepare("UPDATE user_subjects SET type='movie',status='finished' WHERE id=1").run();
  await page.goto("/?media=anime");
  await page.locator(".archive-review").waitFor();
  const input = page.locator("input[name=collection-search]");
  const heading = page.locator(".number-search-heading");
  const assertSearch = async (query, number, title) => {
    await input.fill(query);
    await heading.getByText(new RegExp(number + "$")).waitFor();
    await page.getByText(title, { exact: true }).first().waitFor();
    assert.deepEqual(await page.locator(".page-wrap .collection-number").allTextContents(), [number]);
    assert.equal(new URL(page.url()).search, "?media=anime");
    assert.equal(new URL(page.url()).hash, "");
    assert.equal(await page.locator(".batch-select-trigger").count(), 0);
  };
  await assertSearch("#D1", "#D1", "同号设备");
  await shot("number-device");
  await assertSearch("＃１", "#1", "晴空列车");
  await shot("number-media");
  await input.fill("#9999");
  await heading.getByText("未找到编号 #9999").waitFor();
  await action(heading, "清除搜索").click();
  await page.locator(".archive-review").waitFor();
  assert.equal(await page.locator(".anime-card").count(), 3);
  await input.fill("晴空");
  await page.locator(".search-groups").getByRole("button", { name: /电影.*1/ }).waitFor();
  await page.getByText("当前范围内没有匹配的收藏").waitFor();
  assert.equal(writes.length, 0);
});

async function setBackupPassword(db) {
  const password = randomUUID();
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("base64url");
  await db.prepare("UPDATE admin_account SET password_hash=? WHERE id=1")
    .bind(["pbkdf2-sha256", 100000, salt.toString("base64url"), hash].join("$")).run();
  return password;
}

async function verifyBackup(page, password) {
  const dialog = page.locator(".sensitive-dialog");
  await dialog.getByLabel("当前密码").fill(password);
  await action(dialog, "验证并继续").click();
}

coreScreens("a ZIP download verifies the account before submitting the scoped grant", async ({ db, page, shot }) => {
  const password = await setBackupPassword(db);
  await openLibrary(page);
  await action(page, "打开偏好设置").click();
  await page.getByText("数据备份", { exact: true }).first().click();
  const backups = page.locator(".backup-panel");
  await action(backups, "创建完整备份").click();
  await verifyBackup(page, password);
  const button = action(backups, "下载 ZIP");
  const prompt = page.locator(".sensitive-dialog");
  // A pointer click need not focus a button in WebKit. Exercise keyboard
  // focus restoration first, then use the pointer for the actual download.
  await button.focus();
  await button.press("Enter");
  await prompt.waitFor();
  await shot("backup-password");
  await page.keyboard.press("Escape");
  await prompt.waitFor({ state: "hidden" });
  assert.ok(await button.evaluate(el => document.activeElement === el));
  await button.click();
  await prompt.getByLabel("当前密码").fill(password);
  const [download] = await Promise.all([page.waitForEvent("download"), action(prompt, "验证并继续").click()]);
  assert.ok(!download.url().includes("grant") && !download.url().includes(password));
  assert.equal(readFileSync(await download.path()).subarray(0, 2).toString(), "PK");
  assert.ok(await backups.isVisible());
});

screens("archive preview names conflicting backup IDs and blocks confirmation", async ({ db, worker, page, shot }) => {
  const password = await setBackupPassword(db);
  await db.prepare("INSERT INTO media_storage_links(id,user_key,media_id,provider,path,operation_key,created_at,updated_at) VALUES(21,?,4,'mega','/first','fixture-private',1,1)")
    .bind(owner).run();
  await openLibrary(page);
  await action(page, "打开偏好设置").click();
  await page.getByText("数据备份", { exact: true }).first().click();
  const backups = page.locator(".backup-panel");
  await action(backups, "创建完整备份").click();
  await verifyBackup(page, password);
  const preview = action(backups, "预览恢复");
  await preview.waitFor();
  const bucket = await worker.getR2Bucket("BUCKET");
  const prefix = "backups-v2/" + createHash("sha256").update(owner).digest("hex") + "/records/";
  const [{ key }] = (await bucket.list({ prefix })).objects;
  const record = await (await bucket.get(key)).json();
  const { format, version, tables, counts, sequences } = record.manifest.data;
  tables.media_storage_links.push({ ...tables.media_storage_links[0], id: 22, path: "/second" });
  counts.storageLinks++;
  sequences.media_storage_links = 22;
  record.counts = counts;
  record.manifest.dataSha256 = createHash("sha256").update(JSON.stringify({ format, version, tables, counts, sequences })).digest("hex");
  await bucket.put(key, JSON.stringify(record));
  await preview.click();
  await verifyBackup(page, password);
  const error = backups.getByText(/收藏 #4.*#21.*#22.*归档操作键/).first();
  await error.waitFor();
  await error.scrollIntoViewIfNeeded();
  assert.doesNotMatch(await error.innerText(), /fixture-private/);
  assert.match(await error.innerText(), /恢复未开始，当前数据未改变.*不会自动合并.*请保留原包.*仍可下载/);
  assert.ok(await error.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  assert.equal(await backups.locator(".backup-restore-preview").count(), 0);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM media_storage_links").first()).n, 1);
  await shot("backup-duplicate");
});

coreScreens("archive preview requires confirmation and cancellation keeps the library intact", async ({ db, page, control, shot }) => {
  const password = await setBackupPassword(db);
  const actions = [];
  control.before = ({ path, method, req }) => {
    if (method === "POST" && (path === "/api/backup/archives" || path === "/api/backup/archive")) {
      actions.push(req.postDataJSON().action);
    }
  };
  await openLibrary(page);
  await action(page, "打开偏好设置").click();
  await page.getByText("数据备份", { exact: true }).first().click();
  const backups = page.locator(".backup-panel");
  await action(backups, "创建完整备份").click();
  await verifyBackup(page, password);
  await action(backups, "预览恢复").click();
  await verifyBackup(page, password);
  const preview = backups.locator(".backup-restore-preview");
  const confirm = action(preview, "确认恢复");
  await preview.waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await shot("restore-preview");
  await preview.getByRole("checkbox").check();
  assert.equal(await confirm.isEnabled(), true);
  await action(preview, "取消").click();
  await preview.waitFor({ state: "hidden" });
  await action(backups, "预览恢复").click();
  await verifyBackup(page, password);
  await preview.waitFor();
  assert.equal(await confirm.isDisabled(), true);
  assert.equal(await preview.getByRole("checkbox").isChecked(), false);
  assert.ok(actions.includes("create"));
  assert.equal(actions.filter(action => action === "preview").length, 2);
  assert.equal(actions.includes("restore"), false);
  const counts = await db.prepare("SELECT COUNT(*) AS n FROM user_subjects WHERE user_key=?").bind(owner).first();
  assert.equal(counts.n, 4);
});

async function recoveryBackups({ db, page, worker }, withImage = false) {
  const password = await setBackupPassword(db);
  const bucket = await worker.getR2Bucket("BUCKET");
  const scope = createHash("sha256").update(owner).digest("hex");
  const prefix = "backups-v2/" + scope + "/";
  if (withImage) {
    const bytes = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvB8AAAAdQ1UZ0t/+BiOh/AAA=", "base64");
    await bucket.put("media-assets/" + scope + "/gallery/1700000001222", bytes, { httpMetadata: { contentType: "image/webp" } });
    await db.prepare("UPDATE user_subjects SET thumbnail='/api/media-assets?v=1700000001222' WHERE id=1").run();
  }
  const backups = page.locator(".backup-panel");
  const prompt = page.locator(".sensitive-dialog");
  const preview = backups.locator(".backup-restore-preview");
  const openBackup = async () => {
    await openLibrary(page);
    await action(page, "打开偏好设置").click();
    await page.getByText("数据备份", { exact: true }).first().click();
    await backups.getByRole("switch", { name: "自动备份" }).waitFor();
  };
  await openBackup();
  const create = async () => {
    const count = await backups.locator(".backup-history-row").count();
    await action(backups, "创建完整备份").click();
    await verifyBackup(page, password);
    await backups.locator(".backup-history-row").nth(count).waitFor();
    await backups.getByText(/完整备份已保存/).waitFor();
  };
  const download = async () => {
    await action(backups, "下载 ZIP").click();
    const [file] = await Promise.all([page.waitForEvent("download"), verifyBackup(page, password)]);
    return readFileSync(await file.path());
  };
  const select = buffer => backups.getByLabel("选择完整备份的全部 ZIP 文件")
    .setInputFiles({ name: "fixture.zip", mimeType: "application/zip", buffer });
  const codes = Array.from({ length: 10 }, () => randomBytes(8).toString("base64url").slice(0, 10).toUpperCase());
  const hashes = codes.map(value => createHash("sha256").update(value).digest("hex"));
  const activate = async (count = 10) => {
    await db.batch([
      db.prepare("UPDATE admin_account SET two_factor_enabled=1,totp_secret='unavailable',backup_codes=?").bind(JSON.stringify(hashes.slice(0, count))),
      db.prepare("UPDATE user_subjects SET title='恢复前的记录' WHERE id=1"),
    ]);
    await openBackup();
  };
  const verify = async index => {
    await prompt.getByLabel("TOTP 验证码或恢复码", { exact: true }).fill(codes[index]);
    await verifyBackup(page, password);
  };
  const remaining = async () => JSON.parse((await db.prepare("SELECT backup_codes FROM admin_account").first()).backup_codes);
  const title = async () => (await db.prepare("SELECT title FROM user_subjects WHERE id=1").first()).title;
  return { backups, prompt, preview, bucket, prefix, create, download, select, activate, verify, remaining, title, codes, hashes, password };
}

coreScreens("one recovery code covers ZIP upload, preview and confirmed restore with a live remaining count", async fixture => {
  const { page, control, shot, requests } = fixture;
  const { backups, prompt, preview, bucket, prefix, create, download, select, activate, verify, title, hashes, remaining } =
    await recoveryBackups(fixture, true);
  await create();
  const buffer = await download();
  await activate();
  const actions = [];
  control.before = ({ path, method, req }) => {
    if (method !== "POST" || !path.startsWith("/api/backup/archive")) return;
    const body = req.postDataJSON();
    actions.push([body.action, !!body.grant, "currentPassword" in body || "totpCode" in body]);
  };
  const damaged = Buffer.from(buffer);
  const image = (await inspectBackupZip(new Blob([buffer]))).find(entry => entry.name.startsWith("assets/"));
  // Without a missing image this round trip reuses the export's own local
  // blob and never exercises a browser's binary upload. Keep the ZIP intact.
  const hash = image.name.slice("assets/".length);
  const key = prefix + "blobs/" + hash;
  assert.equal((await bucket.head(key)).size, image.size);
  await bucket.delete(key);
  const imagePuts = () => requests.filter(r => r.method === "PUT" && r.path === "/api/backup/archive").length;
  damaged[image.dataOffset + image.size - 1] ^= 1;
  await select(damaged);
  await backups.getByText(/备份文件校验失败/).first().waitFor();
  assert.equal(await prompt.count(), 0);
  assert.deepEqual(actions, []);
  assert.equal(imagePuts(), 0);
  assert.deepEqual(await remaining(), hashes);
  await select(buffer);
  await prompt.getByText("剩余 10 枚。", { exact: true }).waitFor();
  assert.match(await prompt.innerText(), /恢复码每批 10 枚，每枚只能用一次。验证通过后，即使操作失败也会消耗一枚/);
  assert.ok(await prompt.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await shot("recovery-code-count");
  await verify(0);
  await backups.getByText(/备份文件已上传并校验/).waitFor();
  assert.equal(imagePuts(), 1);
  const uploaded = await bucket.get(key);
  assert.equal(createHash("sha256").update(Buffer.from(await uploaded.arrayBuffer())).digest("hex"), hash);
  await action(backups, "创建完整备份").click();
  await prompt.getByText("剩余 9 枚。", { exact: true }).waitFor();
  await action(prompt, "取消").click();
  await action(backups.locator(".backup-history-row").filter({ hasText: "上传的备份" }), "预览恢复").click();
  await preview.waitFor();
  assert.equal(await action(preview, "确认恢复").isDisabled(), true);
  assert.equal(await title(), "恢复前的记录");
  await preview.getByRole("checkbox").check();
  const reloaded = page.waitForEvent("load");
  await action(preview, "确认恢复").click();
  await reloaded;
  assert.deepEqual(actions, [
    ["upload-start", false, true], ["upload-finish", true, false], ["preview", true, false],
    ["restore", true, false], ["continue", true, false], ["restore", true, false],
  ]);
  assert.equal(await title(), "晴空列车");
  assert.deepEqual(await remaining(), hashes.slice(1));
});

screens("a busy restore keeps its scoped ticket before and during safety backup without automatic retry", async fixture => {
  const { page, control } = fixture;
  const { backups, preview, bucket, prefix, create, activate, verify, title, remaining, hashes } = await recoveryBackups(fixture, true);
  await create();
  await activate();
  await action(backups, "预览恢复").click();
  await verify(0);
  await preview.waitFor();
  const lock = prefix + "lock.json";
  const occupy = () => bucket.put(lock, JSON.stringify({ expiresAt: Date.now() + 30000 }));
  const attempts = [];
  const safetyIds = new Set();
  control.after = async ({ path, method, req, status, data }) => {
    if (method !== "POST" || !path.startsWith("/api/backup/archive")) return;
    const body = req.postDataJSON();
    const result = JSON.parse(data);
    attempts.push([body.action, status, !!body.grant, !!body.totpCode]);
    if (result.preRestoreBackupId) safetyIds.add(result.preRestoreBackupId);
    if ((status === 202 && !body.preRestoreBackupId) || (body.action === "continue" && status === 200)) await occupy();
  };
  const confirm = async () => {
    await preview.getByRole("checkbox").check();
    await action(preview, "确认恢复").click();
  };
  await occupy();
  for (const expected of ["restore", "continue", "restore"]) {
    await confirm();
    await backups.getByText(/另一项备份操作正在进行/).first().waitFor();
    assert.deepEqual(attempts.at(-1), [expected, 409, true, false]);
    assert.equal(await preview.getByRole("checkbox").isChecked(), false);
    assert.equal(await action(preview, "确认恢复").isDisabled(), true);
    assert.equal(await title(), "恢复前的记录");
    assert.deepEqual(await remaining(), hashes.slice(1));
    await bucket.delete(lock);
  }
  await Promise.all([page.waitForEvent("load"), confirm()]);
  assert.equal(await title(), "晴空列车");
  assert.deepEqual(await remaining(), hashes.slice(1));
  assert.equal(safetyIds.size, 1);
  assert.ok(attempts.every(([, , grant, proof]) => grant && !proof));
});

screens("selecting another ZIP clears the old confirmation and preserves each uploaded preview ticket", async fixture => {
  const { db, page, control } = fixture;
  const { backups, preview, create, download, select, activate, verify, title, remaining, hashes } = await recoveryBackups(fixture);
  await create();
  const first = await download();
  await db.prepare("UPDATE user_subjects SET title='第二份备份' WHERE id=1").run();
  await create();
  const second = await download();
  await activate();
  await action(backups, "预览恢复").click();
  await verify(0);
  await preview.getByRole("checkbox").check();
  const ids = [];
  const previews = [];
  const restores = new Set();
  control.before = ({ path, method, req }) => {
    if (path !== "/api/backup/archive" || method !== "POST") return;
    const body = req.postDataJSON();
    if (body.action === "upload-finish") ids.push(body.id);
    if (body.action === "preview") previews.push([body.id, !!body.grant]);
    if (body.action === "restore") restores.add(body.id);
  };
  const uploaded = backups.locator(".backup-history-row").filter({ hasText: "上传的备份" });
  for (const [index, file] of [first, second].entries()) {
    await select(file);
    await preview.waitFor({ state: "hidden" });
    await verify(index + 1);
    await uploaded.nth(index).waitFor();
    await backups.getByText(/备份文件已上传并校验/).waitFor();
    assert.equal(await preview.count(), 0);
  }
  assert.equal(new Set(ids).size, 2);
  assert.deepEqual(await remaining(), hashes.slice(3));
  for (const [index, row] of [uploaded.first(), uploaded.last()].entries()) {
    await action(row, "预览恢复").click();
    await preview.waitFor();
    const label = await preview.locator(".backup-meta").innerText();
    assert.equal(label, await row.locator(".backup-history-title b").innerText());
    assert.ok(label.endsWith("#" + ids[1 - index].slice(-8)));
    assert.ok(await preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.equal(await action(preview, "确认恢复").isDisabled(), true);
    if (index === 0) await action(preview, "取消").click();
  }
  assert.deepEqual(previews, [[ids[1], true], [ids[0], true]]);
  assert.equal(restores.size, 0);
  await preview.getByRole("checkbox").check();
  await Promise.all([page.waitForEvent("load"), action(preview, "确认恢复").click()]);
  assert.deepEqual([...restores], [ids[0]]);
  assert.equal(await title(), "晴空列车");
  assert.deepEqual(await remaining(), hashes.slice(3));
});

screens("another session spending recovery codes refreshes the dialog and its last-code warning", async fixture => {
  const { db, worker, page, control, shot } = fixture;
  const { activate, backups, prompt, password, codes, remaining } = await recoveryBackups(fixture);
  await activate(3);
  const token = randomUUID();
  const now = Date.now();
  await db.prepare("INSERT INTO admin_sessions(session_token_hash,created_at,expires_at,last_used_at) VALUES(?,?,?,?)")
    .bind(createHash("sha256").update(token).digest("hex"), now, now + 600000, now).run();
  const spend = async index => {
    const response = await worker.dispatchFetch(origin + "/api/backup/archives", {
      method: "POST",
      headers: { cookie: "__Host-yuexiaji_session=" + token, "content-type": "application/json" },
      body: JSON.stringify({ action: "configure", enabled: true, retentionDays: 14, currentPassword: password, totpCode: codes[index] }),
    });
    assert.equal(response.status, 200);
    assert.equal((await remaining()).length, 2 - index);
  };
  await spend(0);
  // Check the first render too. A later Playwright read can miss a stale count
  // if React has already committed the refresh effect.
  await page.evaluate(() => {
    document.addEventListener("beforetoggle", event => {
      if (event.newState === "open" && event.target.matches("dialog.sensitive-dialog")) {
        window.countAtDialogOpen ??= /剩余 \d+ 枚/.test(event.target.textContent);
      }
    }, true);
  });
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  control.before = async ({ path }) => {
    if (path !== "/api/auth/status") return;
    started.resolve();
    await delayed.promise;
  };
  try {
    await action(backups, "创建完整备份").click();
    await started.promise;
    await prompt.waitFor();
    assert.equal(await page.evaluate(() => window.countAtDialogOpen), false, "never show a previous count when opening the dialog");
    assert.doesNotMatch(await prompt.innerText(), /剩余 \d+ 枚/);
  } finally {
    control.before = undefined;
    delayed.resolve();
  }
  await prompt.getByText("剩余 2 枚。", { exact: true }).waitFor();
  await spend(1);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await prompt.getByText("剩余 1 枚。", { exact: true }).waitFor();
  assert.match(await prompt.innerText(), /请先用最后一枚重新生成恢复码或关闭两步验证/);
  assert.ok(await prompt.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await shot("recovery-last-code");
  await prompt.getByLabel("当前密码").fill("unsent draft");
  await spend(2);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await prompt.getByText("剩余 0 枚。", { exact: true }).waitFor();
  assert.match(await prompt.innerText(), /恢复码已用完，重新生成或关闭两步验证需要验证器动态口令/);
  assert.equal(await prompt.getByLabel("当前密码").inputValue(), "unsent draft");
  await action(prompt, "取消").click();
});

coreScreens("on-demand gallery upload persists a prepared cover with its preview", async ({ page, db, worker, writes, requests, shot }) => {
  await openLibrary(page);
  await addButton(page).click();
  await page.locator(".media-type-picker button").filter({ hasText: "画廊" }).click();
  await page.getByPlaceholder("作品名称", { exact: true }).fill("窗边的白昼");
  await page.locator("#add-gallery-images-input").setInputFiles({
    name: "local.webp", mimeType: "image/webp",
    buffer: Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvB8AAAAdQ1UZ0t/+BiOh/AAA=", "base64"),
  });
  await page.getByLabel("移除第 1 张图片").waitFor();
  await shot("uploaded-image");
  await action(page, "加入月下集").click();
  await page.locator("#add-title").waitFor({ state: "hidden" });
  assert.equal(requests.filter(r => r.path === "/api/media-assets" && r.method === "POST").length, 1);
  assert.deepEqual(writes.map(write => write.status), [201]);
  const row = await db.prepare("SELECT id, thumbnail FROM user_subjects WHERE type='visual' AND title=?")
    .bind("窗边的白昼").first();
  assert.ok(row.id > 0);
  assert.match(row.thumbnail, /^\/api\/media-assets\?/);
  const image = await db.prepare("SELECT thumbnail, is_cover FROM user_subject_images WHERE subject_id=?")
    .bind(row.id).first();
  assert.equal(image.is_cover, 1);
  assert.equal(image.thumbnail, row.thumbnail);
  const bucket = await worker.getR2Bucket("BUCKET");
  const keys = (await bucket.list()).objects.map(object => object.key);
  assert.ok(keys.some(key => keys.includes(key + ".wall-v1.webp")));
});

screens("metadata refresh respects field preferences and keeps media ids and notes", async ({ db, page, writes, control, shot }) => {
  let count = 0;
  control.before = async ({ path, method, route }) => {
    if (path === "/api/cover") {
      await route.fulfill({ contentType: "image/png", body: readFileSync(join(client, "favicon-32.png")) });
      return true;
    }
    if (path !== "/api/bangumi/sync" || method !== "POST") return;
    count++;
    await db.prepare("UPDATE user_subjects SET global_score=7.3, note='同步中添加的备注' WHERE id=1").run();
    await route.fulfill({ json: {
      updates: [{ mediaId: 1, title: "远端标题", globalScore: 7.3, overview: "替换简介" }],
      synced: 1,
    } });
    return true;
  };
  await openLibrary(page);
  const trigger = page.locator(".sync-trigger:visible, .mobile-nav button:visible").filter({ hasText: "同步" }).first();
  await trigger.click();
  const menu = page.locator(".sync-menu");
  await menu.waitFor();
  const { width, height } = page.viewportSize();
  if (width <= 680) {
    const box = await menu.boundingBox();
    const nav = await page.locator(".mobile-nav").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width);
    assert.ok(box.y >= 0 && box.y + box.height <= nav.y && nav.y < height);
    await page.locator(".popover-dismiss").click({ position: { x: 4, y: height / 2 } });
    await menu.waitFor({ state: "hidden" });
    await trigger.click();
  }
  await page.getByText("刷新条目资料", { exact: true }).first().click();
  const sync = page.locator(".sync-dialog-modal");
  await sync.waitFor();
  await shot("refresh-fields");
  await sync.locator(".sync-dialog-action").click();
  await page.getByText("Bangumi 已刷新 1 部", { exact: true }).waitFor();
  assert.equal(count, 1);
  assert.equal(writes.length, 0, "a server refresh must never trigger stale client writes");
  const row = await db.prepare("SELECT title, note, global_score FROM user_subjects WHERE id = 1").first();
  assert.deepEqual(row, { title: "晴空列车", note: "同步中添加的备注", global_score: 7.3 });
});

screens("integration credentials stay in their own form and account requests", async ({ db, page, control, requests, writes, shot }) => {
  await db.prepare("UPDATE admin_account SET two_factor_enabled=1").run();
  const password = randomUUID();
  const prompt = page.locator(".sensitive-dialog");
  const verify = async () => {
    await prompt.getByLabel("当前密码").fill(password);
    await prompt.getByLabel("TOTP 验证码").fill("123456");
    await action(prompt, "验证并继续").click();
  };
  const draftA = "fixture-" + randomUUID();
  const draftB = "fixture-" + randomUUID();
  const accountPath = "/api/bangumi/account";
  const schedulePath = "/api/integrations/animeschedule";
  const calls = [];
  let account = null;
  let configured = false;
  control.before = async ({ path, method, req, route }) => {
    const respond = async json => { await route.fulfill({ json }); return true; };
    const body = req.postData() || "";
    if (body.includes(draftA)) assert.equal(path, accountPath);
    if (body.includes(draftB)) assert.equal(path, schedulePath);
    if (body.includes(password)) assert.ok(path === accountPath || path === schedulePath);
    if (method === "POST" && (path === accountPath || path === schedulePath)) {
      assert.ok(req.postDataJSON().currentPassword === password);
      assert.equal(req.postDataJSON().totpCode, "123456");
    }
    if (path === "/api/health") return respond({ services: [{ id: "anilist", ok: true, latency: 9 }] });
    if (path === accountPath) {
      if (method === "POST") {
        assert.equal(req.postDataJSON().accessToken === draftA, true);
        assert.equal(req.postDataJSON().tokenValidityDays, 7);
        account = { username: "demo", bangumiUserId: 42, tokenExpiresAt: null, lastSyncAt: null };
        calls.push("account");
      }
      return respond({ account });
    }
    if (path === schedulePath) {
      if (method === "POST") {
        assert.equal(req.postDataJSON().token === draftB, true);
        configured = true;
        calls.push("schedule");
      }
      return respond({ configured, source: configured ? "settings" : null });
    }
  };
  await openLibrary(page);
  await action(page, "打开偏好设置").click();
  await page.getByText("数据源与同步", { exact: true }).first().click();
  const accountCard = page.locator(".bangumi-card");
  const scheduleCard = page.locator(".anime-schedule-card");
  const tokenA = accountCard.locator("input[type=password]");
  const tokenB = scheduleCard.locator("input[type=password]");
  await page.locator(".anilist-card").getByText("正常", { exact: true }).waitFor();
  await shot("integrations");
  await tokenA.fill(draftA);
  await tokenB.fill(draftB);
  assert.equal(await page.evaluate(([a,b]) => {
    const storage = JSON.stringify([localStorage, sessionStorage]);
    return storage.includes(a) || storage.includes(b);
  }, [draftA, draftB]), false);
  await action(accountCard, "保存并绑定").click();
  await prompt.waitFor();
  await shot("integration-verify");
  await verify();
  await accountCard.getByText("已绑定", { exact: true }).waitFor();
  assert.equal((await tokenA.inputValue()).length, 0);
  assert.equal(await tokenB.inputValue() === draftB, true);
  await action(scheduleCard, "保存并连接").click();
  await verify();
  await scheduleCard.getByText("已连接", { exact: true }).waitFor();
  assert.equal((await tokenB.inputValue()).length, 0);
  assert.deepEqual(calls, ["account", "schedule"]);
  assert.equal(requests.some(r => r.path === "/api/bangumi/account/sync"), false);
  assert.equal(writes.length, 0);
});

coreScreens("calendar and collection dialogs trap Tab, handle Escape and return focus", async ({ page, shot, writes }) => {
  await openLibrary(page);
  const mobile = page.viewportSize().width <= 680;
  for (const [trigger, selector] of [
    [mobile ? page.locator(".mobile-nav button").filter({ hasText: "日历" }) : page.locator(".schedule-title button"), ".calendar-modal"],
    [page.locator(".new-collection:visible").first(), ".collection-modal"],
    [page.locator(".collection-menu-button:visible").first(), ".collection-manager-modal"],
    [page.locator(".tag-manage-trigger:visible").first(), ".tag-manager-modal"],
  ]) {
    await trigger.focus();
    await trigger.press("Enter");
    const dialog = page.locator(selector);
    await dialog.waitFor();
    await page.waitForFunction(css => document.activeElement === document.querySelector(css), selector);
    const edge = () => dialog.evaluate(el => {
      const items = [...el.querySelectorAll("button,input,textarea,select,a[href],[tabindex]")]
        .filter(node => node.tabIndex >= 0 && !node.matches(":disabled") && node.getClientRects().length > 0
          && !node.closest("[inert],[hidden]") && getComputedStyle(node).visibility !== "hidden");
      return { first: items[0] === document.activeElement, last: items.at(-1) === document.activeElement };
    });
    await page.keyboard.press("Shift+Tab");
    assert.ok((await edge()).last, selector);
    await page.keyboard.press("Tab");
    assert.ok((await edge()).first, selector);
    if (selector === ".calendar-modal") await shot("calendar-keyboard");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(el => document.activeElement === el, await trigger.elementHandle());
  }
  assert.deepEqual(writes, []);
});

screens("a slow detail is dismissible immediately and a failed read can retry without adding history", async ({ page, control, writes, shot }) => {
  await openLibrary(page);
  const release = Promise.withResolvers();
  const requested = Promise.withResolvers();
  let attempt = 0;
  control.before = async ({ path, method, url, route }) => {
    if (path !== "/api/media" || method !== "GET" || !url.searchParams.has("id")) return;
    attempt++;
    if (attempt === 1) {
      requested.resolve();
      await release.promise;
    } else if (attempt === 2) {
      await route.fulfill({ status: 503, json: { error: "暂时无法读取" } });
      return true;
    }
  };
  const open = () => page.locator(".anime-card").filter({ hasText: "冬日来信" }).getByRole("button", { name: /详情/ }).first().click();
  const pending = page.locator(".panel-notice");
  await open();
  try {
    await requested.promise;
    await pending.getByText("正在读取收藏详情…", { exact: true }).waitFor();
    assert.equal(await page.locator(".detail-form").count(), 0);
    await shot("detail-pending");
    await page.keyboard.press("Escape");
    await pending.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => history.state?.libraryDetail), undefined);
  } finally { release.resolve(); }
  await open();
  await pending.getByRole("alert").waitFor();
  const length = await page.evaluate(() => history.length);
  await action(pending, "重试读取").click();
  await page.locator("#detail-title").waitFor();
  assert.equal(attempt, 3);
  assert.equal(await page.evaluate(() => history.length), length);
  await page.goBack();
  await page.locator("#detail-title").waitFor({ state: "hidden" });
  assert.deepEqual(writes, []);
});

screens("batch removal can preview and recover original numbers only after proof", async ({ db, page, requests, shot }) => {
  const password = randomUUID(), salt = randomBytes(16);
  const hash = pbkdf2Sync(password, salt, 100000, 32, "sha256").toString("base64url");
  await db.prepare("UPDATE admin_account SET password_hash=? WHERE id=1")
    .bind(["pbkdf2-sha256", 100000, salt.toString("base64url"), hash].join("$")).run();
  const read = async () => (await db.prepare("SELECT id,title,note,score,tags FROM user_subjects ORDER BY id").all()).results;
  const before = await read();
  await openLibrary(page);
  await selectAll(page);
  await page.locator(".batch-delete-button:visible").first().click();
  await page.getByText(/已删除 4 项收藏/).first().waitFor();
  assert.deepEqual(await read(), []);
  await action(page, "打开偏好设置").click();
  await page.getByText("数据备份", { exact: true }).first().click();
  const recent = page.locator(".recent-deletions");
  await recent.locator("summary").click();
  await recent.getByText("模拟备注 1", { exact: true }).waitFor();
  assert.equal(await recent.getByRole("checkbox").count(), 4);
  assert.equal(requests.filter(r => r.path === "/api/deletions" && r.method === "POST").length, 0);
  await action(recent, "全选本页").click();
  const restore = action(recent, "恢复选中（4）");
  await recent.evaluate(element => element.scrollIntoView({ block: "center" }));
  await shot("recent-deletions");
  await restore.click();
  const prompt = page.locator(".sensitive-dialog");
  await prompt.waitFor();
  await page.keyboard.press("Escape");
  await prompt.waitFor({ state: "hidden" });
  assert.deepEqual(await read(), []);
  await restore.click();
  await prompt.getByLabel("当前密码").fill(password);
  await Promise.all([page.waitForEvent("load"), action(prompt, "验证并继续").click()]);
  await page.getByText("冬日来信", { exact: true }).first().waitFor();
  assert.deepEqual(await read(), before);
  assert.equal(requests.filter(r => r.path === "/api/deletions" && r.method === "POST").length, 1);
});

screens("ratings keep one Tab stop per card and selects support keyboard and pointer", async ({ db, page, writes }) => {
  await db.prepare("UPDATE user_subjects SET score=NULL WHERE id=65").run();
  await page.goto("/?media=anime&status=all");
  const groups = page.locator(".anime-card .rating-stars");
  await groups.nth(59).waitFor({ state: "attached" });
  assert.equal(await groups.count(), 60);
  assert.equal(await groups.locator('button[role="radio"]').count(), 600);
  assert.equal(await groups.locator('button[tabindex="0"]').count(), 60);
  assert.ok(await groups.evaluateAll(nodes => nodes.every(group =>
    group.querySelectorAll('button[tabindex="0"]').length === 1 &&
    group.querySelector('button[tabindex="0"]') ===
      (group.querySelector('button[aria-checked="true"]') || group.firstElementChild)
  )));
  const card = page.locator(".anime-card").filter({ hasText: "作品 65" });
  // Compact mobile cards omit inline scoring. The editor covers their keyboard path.
  if (page.viewportSize().width === 390) {
    assert.equal(await card.getByRole("radio").count(), 0);
  } else {
    const first = card.getByRole("radio").first();
    await first.focus();
    await page.keyboard.press("ArrowLeft");
    await card.locator('[role="radio"][aria-checked="true"][aria-label^="10分"]:focus').waitFor();
    await page.keyboard.press("Tab");
    assert.equal(await card.locator('.rating-stars :focus').count(), 0);
    await page.waitForLoadState("networkidle");
    assert.equal((await db.prepare("SELECT score FROM user_subjects WHERE id=65").first()).score, 10);
    assert.equal(writes.length, 1);
    assert.ok(writes[0].body.expectedRevision);
  }
  const sort = page.getByRole("combobox", { name: "排序方式" });
  const original = await sort.innerText();
  await sort.focus();
  await page.keyboard.press("ArrowDown");
  const options = page.getByRole("option");
  await options.first().waitFor();
  assert.equal(await options.evaluateAll(nodes => nodes.filter(n => n.tabIndex >= 0).length), 0);
  await page.keyboard.press("End");
  assert.equal(await sort.getAttribute("aria-activedescendant"), await options.last().getAttribute("id"));
  await page.keyboard.press("Escape");
  assert.equal(await sort.getAttribute("aria-expanded"), "false");
  assert.equal(await sort.innerText(), original);
  await page.keyboard.press("Space");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  const next = await options.nth(1).innerText();
  await page.keyboard.press("Enter");
  assert.equal(await sort.innerText(), next);
  await sort.click();
  await options.first().click();
  assert.equal(await sort.innerText(), original);
  await sort.press("Enter");
  await page.keyboard.press("Tab");
  assert.equal(await sort.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator(".sort-select :focus").count(), 0);
}, 65);

screens("detail starts read-only and protects the editor on every exit", async ({ db, page, control, writes, shot }) => {
  await db.prepare(
    "UPDATE user_subjects SET source='bangumi',subject_id=42,jp='冬の手紙',collection='四季来信',progress=6,tags=? WHERE id=4"
  ).bind(JSON.stringify(["日常", "旅行", "冬天"])).run();
  await db.prepare(
    "INSERT INTO media_storage_links(user_key,media_id,provider,path,state,is_primary,created_at,updated_at) VALUES(?,4,'baidu','/fixtures/letter','verified',1,1,1)"
  ).bind(owner).run();
  control.before = async ({ path, route }) => {
    if (path !== "/api/subject") return;
    await route.fulfill({ json: {
      id: 42, title: "冬日来信", jp: "冬の手紙", summary: "入冬的第一天，停靠在小镇的邮车送来了一封没有署名的信。",
      date: "2026-01-06", platform: "TV", ratingTotal: 32, score: 8.4, total: 12, tags: ["原创", "日常"],
    } });
    return true;
  };
  await openLibrary(page);
  await page.locator(".anime-card").filter({ hasText: "冬日来信" }).getByRole("button", { name: /详情/ }).first().click();
  const drawer = page.locator(".detail-drawer");
  const reader = drawer.locator(".detail-reader");
  await reader.getByText(/入冬的第一天/).waitFor();
  assert.equal(await drawer.locator("input,textarea,select,[role=combobox],[role=radio]").count(), 0);
  assert.equal(await reader.getByRole("link", { name: /Bangumi/ }).getAttribute("href"), "https://bgm.tv/subject/42");
  assert.deepEqual(await reader.locator("dt").allTextContents(), ["来源", "系列", "标签", "进度", "存储"]);
  for (const text of ["四季来信", "旅行", "6 / 12 集", "百度网盘 · 已验证", "模拟备注 4"]) {
    assert.ok((await reader.innerText()).includes(text), text);
  }
  const storage = reader.locator(".reader-storage summary");
  const rect = await storage.boundingBox();
  await shot("detail-read");
  assert.ok(rect.y + rect.height <= page.viewportSize().height / 2, "primary details must fit the upper half, bottom=" + (rect.y + rect.height));
  assert.ok(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth));
  await storage.click();
  await reader.getByText("/fixtures/letter", { exact: true }).waitFor();
  await action(drawer, "编辑").click();
  const note = drawer.getByLabel("私人备注");
  await note.waitFor();
  const confirms = [];
  control.dialog = async dialog => {
    confirms.push(dialog.message());
    await dialog.dismiss();
  };
  assert.equal(await drawer.getByText("未保存", { exact: true }).count(), 0);
  const choice = drawer.getByRole("combobox", { name: "状态", exact: true });
  await choice.click();
  await choice.press("End");
  await drawer.getByRole("option", { name: "抛弃" }).waitFor();
  await choice.press("Escape");
  assert.ok(await drawer.isVisible());
  assert.equal(await choice.innerText(), "进行中");
  assert.equal(await choice.getAttribute("aria-expanded"), "false");
  const score = drawer.getByRole("radiogroup");
  await score.locator('[aria-checked="true"]').focus();
  await page.keyboard.press("Home");
  assert.match(await score.locator('[aria-checked="true"]:focus').getAttribute("aria-label"), /^1分/);
  await page.keyboard.press("End");
  assert.match(await score.locator('[aria-checked="true"]:focus').getAttribute("aria-label"), /^10分/);
  await note.fill("保留这份尚未保存的草稿");
  await drawer.getByText("未保存", { exact: true }).waitFor();
  await drawer.evaluate(el => el.scrollTop = 0);
  await shot("detail-edit");
  const canUnload = () => page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  assert.equal(await canUnload(), false);
  await page.keyboard.press("Escape");
  await action(drawer, "关闭详情").click();
  await page.goBack();
  await page.waitForFunction(() => history.state?.libraryDetail === 4);
  assert.equal(confirms.length, 3);
  assert.ok(confirms.every(message => message.includes("尚未保存")));
  assert.equal(await note.inputValue(), "保留这份尚未保存的草稿");
  control.dialog = null;
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  assert.equal(await canUnload(), true);
  assert.deepEqual(writes, []);
  assert.deepEqual(await db.prepare("SELECT note,score FROM user_subjects WHERE id=4").first(), { note: "模拟备注 4", score: 9 });
});

test("touch options stay within the drawer at both edges of a 320px screen", { timeout: 60000 }, async t => {
  const { page, writes, shot } = await fixture(t, 390, 4);
  await page.setViewportSize({ width: 320, height: 760 });
  await openLibrary(page);
  await page.locator(".anime-card").filter({ hasText: "冬日来信" }).getByRole("button", { name: /详情/ }).first().tap();
  const drawer = page.locator(".detail-drawer");
  await action(drawer, "编辑").tap();
  const status = drawer.getByRole("combobox", { name: "状态", exact: true });
  // Locator.tap() may center the target. Use actual touch coordinates so that
  // the drawer stays where someone stopped scrolling.
  const tap = async target => {
    const { x, y, width, height } = await target.boundingBox();
    await page.touchscreen.tap(x + width / 2, y + height / 2);
  };
  for (const [top, label] of [[668, "已完成"], [100, "进行中"]]) {
    await status.evaluate((el, y) => { el.closest(".detail-drawer").scrollTop += el.getBoundingClientRect().top - y; }, top);
    const start = await status.boundingBox();
    assert.ok(Math.abs(start.y - top) < 1);
    await tap(status);
    const list = drawer.getByRole("listbox", { name: "状态" });
    const box = await list.boundingBox();
    const header = await drawer.locator(":scope > header").boundingBox();
    assert.ok(box.y >= header.y + header.height && box.y + box.height <= page.viewportSize().height);
    assert.ok(top === 668 ? box.y + box.height <= start.y : box.y >= start.y + start.height);
    if (top === 668) await shot("detail-select");
    await tap(list.getByRole("option", { name: label }));
    await list.waitFor({ state: "hidden" });
    assert.equal(await status.innerText(), label);
    assert.equal(await status.getAttribute("aria-expanded"), "false");
  }
  await action(drawer, "关闭详情").tap();
  await drawer.waitFor({ state: "hidden" });
  assert.deepEqual(writes, []);
});

test("narrow dark details wrap long fields and expose every tag without editing", { timeout: 60000 }, async t => {
  const { page, db, writes, shot } = await fixture(t, 390, 4);
  const lots = Array.from({ length: 30 }, (_, n) => "长标签" + n);
  await db.prepare("UPDATE user_subjects SET tags=?,collection=?,note=? WHERE id=4")
    .bind(JSON.stringify(lots), "合集中收录的作品", "内容".repeat(180)).run();
  await db.prepare(
    "INSERT INTO media_storage_links(user_key,media_id,provider,path,url,created_at,updated_at) VALUES(?,4,'nas',?,'javascript:void(0)',1,1)"
  ).bind(owner, "/fixtures/" + "a".repeat(360)).run();
  await page.addInitScript(() => localStorage.setItem("yuexiaji:theme", "ziye"));
  await page.setViewportSize({ width: 320, height: 760 });
  await openLibrary(page);
  await page.locator(".anime-card").filter({ hasText: "冬日来信" }).getByRole("button", { name: /详情/ }).first().click();
  const drawer = page.locator(".detail-drawer");
  const more = drawer.locator(".reader-tags summary");
  await more.waitFor();
  await shot("detail-compact");
  await more.focus();
  await page.keyboard.press("Enter");
  assert.ok(await drawer.getByText("长标签29", { exact: true }).isVisible());
  await page.keyboard.press("Tab");
  await drawer.locator(".reader-storage summary:focus").waitFor();
  await page.keyboard.press("Enter");
  await drawer.getByText(/^\/fixtures\//).waitFor();
  assert.equal(await drawer.locator(".reader-storage a").count(), 0);
  assert.ok(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.keyboard.press("Tab");
  assert.equal(await action(drawer, "编辑").evaluate(el => document.activeElement === el), true);
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  assert.deepEqual(writes, []);
});

screens("delete consent describes administrator-only recovery without granting access", async ({ page, worker, db, shot }) => {
  const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
  const registered = await worker.dispatchFetch(origin + "/api/mcp/oauth/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "月下集本地验证", redirect_uris: [redirect], token_endpoint_auth_method: "none" }),
  });
  assert.equal(registered.status, 201);
  const client = await registered.json();
  const params = new URLSearchParams({
    client_id: client.client_id, redirect_uri: redirect, response_type: "code", resource: origin + "/mcp",
    scope: "content:read content:write content:delete", state: "fixture",
    code_challenge_method: "S256", code_challenge: randomBytes(32).toString("base64url"),
  });
  await page.goto("/connect/chatgpt?" + params);
  await page.getByText(/30 天内验证身份/).waitFor();
  assert.ok(!(await page.locator("body").innerText()).includes("永久删除"));
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM mcp_oauth_grants").first()).n, 0);
  await shot("consent");
});
