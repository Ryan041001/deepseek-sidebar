// Optional Chromium smoke test, with a mocked website (no real login or chats).
// npm run test:browser (install Playwright first, or set PLAYWRIGHT_MODULE).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import https from "node:https";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const profile = await mkdtemp(join(tmpdir(), "deepseek-sidebar-profile-"));
const artifacts = process.env.BROWSER_ARTIFACT_DIR || join(tmpdir(), "deepseek-sidebar-evidence");
await mkdir(artifacts, { recursive: true });
let context;
let httpsServer;
let proxyServer;
let richText = false;
const sockets = new Set();
function mockSite() {
  const editorMarkup = richText
    ? '<div id="chat-input" contenteditable="true" role="textbox">原有草稿</div>'
    : '<textarea id="chat-input" name="search" placeholder="给 DeepSeek 发送消息">原有草稿</textarea>';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body{font:14px system-ui;background:#f7f8fb;padding:20px;color:#242936}
        textarea,[contenteditable]{box-sizing:border-box;width:100%;min-height:180px;padding:12px;border:1px solid #ddd;border-radius:12px;font:14px system-ui;white-space:pre-wrap}
        button{padding:10px;background:#4d6bfe;color:white;border:0;border-radius:8px}
        #composer{display:flex;flex-direction:column;gap:8px}
        #send{align-self:flex-end;width:38px;height:38px;padding:0;border-radius:50%}
        </style></head><body><h2>官网输入框模拟页面</h2><p>仅用于自动化测试，不是真实 DeepSeek 对话。</p>
        <button id="login">模拟登录</button><form id="chat"></form>
        <script>window.submissions=0;window.inputs=0;
        window.publicMessages=[];
        window.addEventListener('message',event=>{
          if(event.data?.namespace==='deepseek-sidebar-v1')window.publicMessages.push(event.data);
        });
        window.lastSent='';window.rejectNext=false;
        document.querySelector('#login').addEventListener('click',()=>{
          document.querySelector('#chat').innerHTML=${JSON.stringify(`<div id="composer">${editorMarkup}<button id="send" type="button" aria-label="发送">发送</button></div>`)};
          const editor=document.querySelector('#chat-input');
          let draft=editor.value??editor.innerText;
          const send=()=>{
            if(window.rejectNext){window.rejectNext=false;return}
            window.lastSent=draft;
            window.submissions++;
            draft='';
            if(editor.tagName==='TEXTAREA')editor.value='';else editor.textContent='';
          };
          editor.addEventListener('input',()=>{window.inputs++;draft=editor.value??editor.innerText});
          editor.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&!e.metaKey){e.preventDefault();send()}});
          document.querySelector('#send').addEventListener('click',send);
          document.querySelector('#login').remove();
        });</script></body></html>`;
}
try {
  // CDP route.fulfill bypasses DNR response processing. Use a local HTTPS
  // fixture behind a CONNECT proxy so Chromium sees real network responses.
  // Certificate relaxation applies ONLY to this disposable mock profile.
  const key = join(profile, "fixture-key.pem");
  const cert = join(profile, "fixture-cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-keyout", key, "-out", cert, "-subj", "/CN=chat.deepseek.com"], { stdio: "ignore" });
  httpsServer = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (request, response) => {
    const host = request.headers.host?.split(":")[0];
    if (host === "chat.deepseek.com") {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
        "x-frame-options": "DENY",
        "content-security-policy": "frame-ancestors 'none'; script-src 'unsafe-inline'",
      });
      response.end(mockSite());
    } else if (host === "example.com" && request.url === "/reading") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end('<title>网页引用测试</title><p>阅读 <span id="sample">WebQuote</span> 示例。</p><script>window.selectionNoticeShown=false;new MutationObserver(records=>records.forEach(record=>{const node=record.target;if(record.type==="attributes"&&record.attributeName==="style"&&node.parentElement===document.documentElement&&node.style.display==="block"&&node.style.left)window.selectionNoticeShown=true})).observe(document.documentElement,{attributes:true,subtree:true})</script>');
    } else if (host === "example.com") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end('<iframe src="https://chat.deepseek.com/"></iframe>');
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((done) => httpsServer.listen(0, "127.0.0.1", done));
  proxyServer = http.createServer((request, response) => { response.writeHead(404); response.end(); });
  proxyServer.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  proxyServer.on("connect", (request, client, head) => {
    const upstream = net.connect(httpsServer.address().port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    client.on("close", () => upstream.destroy());
  });
  await new Promise((done) => proxyServer.listen(0, "127.0.0.1", done));
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: { width: 400, height: 800 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`,
      `--proxy-server=http://127.0.0.1:${proxyServer.address().port}`,
      "--ignore-certificate-errors", "--disable-quic"],
  });
  const isOurWorker = (worker) => worker.url().startsWith("chrome-extension://") && worker.url().endsWith("/background.js");
  const worker = context.serviceWorkers().find(isOurWorker) || await context.waitForEvent("serviceworker", { predicate: isOurWorker });
  console.log("Test extension worker:", worker.url());
  const id = new URL(worker.url()).hostname;
  const browserErrors = [];
  context.on("page", (page) => page.on("pageerror", (error) => browserErrors.push(error.message)));
  let rules = [];
  for (let attempt = 0; attempt < 100 && !rules.length; attempt++) {
    rules = await worker.evaluate(() => chrome.declarativeNetRequest?.getDynamicRules() ?? []);
    if (!rules.length) await new Promise((done) => setTimeout(done, 50));
  }
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0].condition.initiatorDomains, [id]);
  const options = await worker.evaluate(() => chrome.sidePanel.getOptions({}));
  assert.equal(options.path, "sidepanel.html");
  const windowId = await worker.evaluate(async () => (await chrome.windows.getCurrent()).id);
  await worker.evaluate(async ({ windowId }) => {
    await chrome.storage.session.set({ deepseekSidebarState: {
      queues: { [windowId]: [
        { id: "first", text: "第一段\n多行文字", createdAt: Date.now() },
        { id: "second", text: "第二段", createdAt: Date.now() },
        { id: "third", text: "第三段", createdAt: Date.now() },
      ] }, notices: {},
    } });
  }, { windowId });
  const panel = await context.newPage();
  const consoleErrors = [];
  panel.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  const settingsMenu = panel.locator("#settings-menu");
  await settingsMenu.locator("summary").click();
  await panel.locator("#notice-toggle:not(:disabled)").waitFor();
  const captureToggle = panel.locator("#capture-toggle");
  const noticeToggle = panel.locator("#notice-toggle");
  const quoteLimitInput = panel.locator("#quote-limit");
  const clearQuotesButton = panel.locator("#clear-quotes");
  await panel.locator("#clear-quotes:enabled").waitFor();
  assert.equal(await captureToggle.getAttribute("aria-checked"), "true");
  assert.equal(await noticeToggle.getAttribute("aria-checked"), "true");
  assert.equal(await quoteLimitInput.inputValue(), "20");
  assert.equal(await quoteLimitInput.getAttribute("max"), "20");
  assert.equal(await clearQuotesButton.isDisabled(), false);
  await noticeToggle.click();
  await captureToggle.click();
  const storedSettings = await worker.evaluate(async () => chrome.storage.local.get([
    "selectionNoticeEnabled", "selectionAutoAddEnabled",
  ]));
  assert.equal(storedSettings.selectionNoticeEnabled, false);
  assert.equal(storedSettings.selectionAutoAddEnabled, false);
  await quoteLimitInput.fill("21");
  await quoteLimitInput.press("Tab");
  assert.equal(await quoteLimitInput.inputValue(), "20");
  await settingsMenu.locator("summary").click();
  console.log("PASS: gear menu independently turns off the selection notice and automatic quote capture.");
  const layout = await panel.evaluate(() => ({
    children: Array.from(document.body.children, (node) => node.tagName),
    headerHeight: document.querySelector(".page-bar").getBoundingClientRect().height,
    x: document.querySelector("iframe").getBoundingClientRect().x,
    y: document.querySelector("iframe").getBoundingClientRect().y,
    width: document.querySelector("iframe").getBoundingClientRect().width,
    height: document.querySelector("iframe").getBoundingClientRect().height,
    viewport: [innerWidth, innerHeight],
  }));
  assert.deepEqual(layout.children, ["HEADER", "IFRAME"]);
  assert.equal(layout.x, 0);
  assert.equal(layout.y, layout.headerHeight);
  assert.equal(layout.width, layout.viewport[0]);
  assert.equal(layout.height, layout.viewport[1] - layout.headerHeight);
  console.log("PASS: sidebar shows the active page title and URL above the website iframe.");
  async function waitForQueue(count) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const queue = await worker.evaluate(async ({ windowId }) =>
        (await chrome.storage.session.get("deepseekSidebarState")).deepseekSidebarState.queues[windowId] ?? [], { windowId });
      if (queue.length === count) return;
      await new Promise((done) => setTimeout(done, 50));
    }
    throw new Error("Queue did not reach expected length " + count);
  }
  async function readQueue() {
    return worker.evaluate(async ({ windowId }) =>
      (await chrome.storage.session.get("deepseekSidebarState")).deepseekSidebarState.queues[windowId] ?? [], { windowId });
  }
  const site = panel.frameLocator("#deepseek-frame");
  await site.locator("#login").waitFor({ timeout: 15000 });
  console.log("PASS: extension iframe loads despite DENY/frame-ancestors response headers.");
  let pending = await readQueue();
  assert.equal(pending.length, 3);
  console.log("PASS: queue remains intact before the editor is available.");
  await site.locator("#login").click();
  const quoteHost = site.locator("[data-deepseek-sidebar-quotes]");
  await quoteHost.waitFor({ state: "visible", timeout: 15000 });
  assert.equal(await site.locator("#chat-input").inputValue(), "原有草稿");
  const counters = await site.locator("body").evaluate(() => ({ submissions: window.submissions, inputs: window.inputs }));
  assert.deepEqual(counters, { submissions: 0, inputs: 0 });
  pending = await readQueue();
  assert.equal(pending.length, 3);
  const cardBox = await quoteHost.boundingBox();
  const editorBox = await site.locator("#chat-input").boundingBox();
  assert(cardBox.y + cardBox.height <= editorBox.y, "quotes must sit above the editor");
  console.log("PASS: three quotes appear above an unchanged draft without submitting.");

  await site.locator("#chat-input").focus();
  await panel.keyboard.press("Shift+Tab");
  await panel.keyboard.press("Shift+Tab");
  await panel.keyboard.press("Enter");
  await waitForQueue(2);
  pending = await readQueue();
  assert.deepEqual(pending.map(({ id }) => id), ["first", "third"]);
  assert.equal(await quoteHost.isVisible(), true);
  assert.equal(await site.locator("#chat-input").inputValue(), "原有草稿");
  console.log("PASS: one quote can be removed independently without changing the draft.");

  await site.locator("#chat-input").evaluate((editor) => { window.rejectNext = true; });
  await site.locator("#send").click();
  await panel.waitForTimeout(6500);
  assert.equal(await site.locator("#chat-input").inputValue(), "原有草稿");
  assert.equal(await quoteHost.isVisible(), true);
  assert.deepEqual((await readQueue()).map(({ id }) => id), ["first", "third"]);
  const rejected = await site.locator("body").evaluate(() => ({ submissions: window.submissions, inputs: window.inputs }));
  assert.equal(rejected.submissions, 0);
  console.log("PASS: rejected send restores the draft and keeps quote references.");

  await site.locator("#send").click();
  await waitForQueue(0);
  const sent = await site.locator("body").evaluate(() => ({ submissions: window.submissions, lastSent: window.lastSent }));
  assert.deepEqual(sent, {
    submissions: 1,
    lastSent: "【引用 1】\n第一段\n多行文字\n\n【引用 2】\n第三段\n\n原有草稿",
  });
  assert.equal(await site.locator("#chat-input").inputValue(), "");
  await quoteHost.waitFor({ state: "hidden", timeout: 5000 });
  console.log("PASS: user-initiated send includes remaining quotes and then clears the queue.");
  const input = site.locator("#chat-input");
  await input.fill("请解释");
  const reader = await context.newPage();
  await reader.goto("https://example.com/reading");
  await reader.bringToFront();
  await panel.waitForFunction(() => document.querySelector("#page-title").textContent === "网页引用测试");
  assert.equal(await panel.locator("#page-url").textContent(), reader.url());
  await reader.locator("#sample").dblclick();
  await reader.waitForTimeout(500);
  assert.deepEqual(await readQueue(), [], "disabled automatic references must not change the quote queue");
  assert.equal(await reader.evaluate(() => window.selectionNoticeShown), false);
  await panel.bringToFront();
  await settingsMenu.locator("summary").click();
  await captureToggle.click();
  assert.equal(await captureToggle.getAttribute("aria-checked"), "true");
  await settingsMenu.locator("summary").click();
  await reader.bringToFront();
  await reader.locator("#sample").dblclick();
  const selected = await reader.evaluate(() => window.getSelection().toString());
  assert.equal(selected.trim(), "WebQuote");
  await waitForQueue(1);
  assert.equal((await readQueue())[0].text, selected);
  await quoteHost.waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await input.inputValue(), "请解释");
  const publicMessages = await input.evaluate(() => window.publicMessages);
  assert(publicMessages.length > 0);
  assert(publicMessages.every((message) => Object.keys(message).sort().join() === "namespace,token,type"));
  await panel.screenshot({ path: join(artifacts, "sidebar-page-header-mock.png") });
  await panel.bringToFront();
  await input.press("Enter");
  await waitForQueue(0);
  assert.equal(await input.evaluate(() => window.lastSent), `【引用 1】\n${selected}\n\n请解释`);
  console.log("PASS: webpage selection, page identity, private quote sync and Enter submission.");

  await input.fill("清空引用不影响草稿");
  await reader.bringToFront();
  await panel.waitForFunction(() => document.querySelector("#page-title").textContent === "网页引用测试");
  async function selectQuote(index) {
    await reader.locator("#sample").evaluate((node, index) => { node.textContent = `Quote${index}`; }, index);
    await reader.locator("#sample").dblclick();
  }
  for (let index = 1; index <= 20; index++) {
    await selectQuote(index);
    await waitForQueue(index);
  }
  const fullQueue = await readQueue();
  assert.equal(fullQueue.at(-1).text.trim(), "Quote20");
  await selectQuote(21);
  await panel.waitForFunction(async (windowId) => {
    const { deepseekSidebarState } = await chrome.storage.session.get("deepseekSidebarState");
    return deepseekSidebarState.notices[windowId]?.includes("上限");
  }, windowId, { timeout: 5000 });
  assert.deepEqual(await readQueue(), fullQueue);
  assert.equal(await reader.evaluate(() => window.selectionNoticeShown), false);
  console.log("PASS: 20 automatic quotes accepted, 21st rejected without evicting existing quotes.");
  await panel.bringToFront();
  await quoteHost.waitFor({ state: "visible", timeout: 5000 });
  await settingsMenu.locator("summary").click();
  await quoteLimitInput.fill("3");
  await quoteLimitInput.press("Tab");
  const storedLimit = await worker.evaluate(async () => chrome.storage.local.get("selectionQuoteLimit"));
  assert.equal(storedLimit.selectionQuoteLimit, 3);
  assert.deepEqual(await readQueue(), fullQueue, "lowering the limit preserves existing quotes");
  await clearQuotesButton.click();
  await waitForQueue(0);
  await quoteHost.waitFor({ state: "hidden", timeout: 5000 });
  assert.equal(await input.inputValue(), "清空引用不影响草稿");
  assert.equal(await clearQuotesButton.isDisabled(), true);
  console.log("PASS: gear menu clears all pending quotes without changing the draft.");
  await reader.close();

  // Verify the real browser's contenteditable quote and send path.
  richText = true;
  await worker.evaluate(async ({ windowId }) => {
    await chrome.storage.session.set({ deepseekSidebarState: {
      queues: { [windowId]: [{ id: "rich", text: "富文本引用", createdAt: Date.now() }] }, notices: {},
    } });
  }, { windowId });
  await panel.reload();
  await settingsMenu.locator("summary").click();
  await panel.locator("#quote-limit:enabled").waitFor();
  assert.equal(await quoteLimitInput.inputValue(), "3");
  assert.equal(await captureToggle.getAttribute("aria-checked"), "true");
  assert.equal(await noticeToggle.getAttribute("aria-checked"), "false");
  await settingsMenu.locator("summary").click();
  console.log("PASS: both switches and the adjusted limit survive a sidebar reload.");
  await site.locator("#login").click();
  await quoteHost.waitFor({ state: "visible", timeout: 15000 });
  assert.equal(await site.locator('[contenteditable="true"]').innerText(), "原有草稿");
  assert.equal((await readQueue()).length, 1);
  await site.locator("#send").click();
  await waitForQueue(0);
  const richResult = await site.locator("body").evaluate(() => ({
    sent: window.lastSent,
    submissions: window.submissions,
    value: document.querySelector('[contenteditable="true"]').innerText,
  }));
  assert.deepEqual(richResult, {
    sent: "【引用 1】\n富文本引用\n\n原有草稿",
    submissions: 1,
    value: "",
  });
  await quoteHost.waitFor({ state: "hidden", timeout: 5000 });
  console.log("PASS: contenteditable fallback sends a quote without pre-filling its draft.");

  // The same headers must still block an unrelated website's iframe.
  const outside = await context.newPage();
  const outsideErrors = [];
  outside.on("console", (message) => outsideErrors.push(message.text()));
  await outside.goto("https://example.com/");
  await outside.waitForTimeout(1000);
  assert(outsideErrors.some((text) => /frame-ancestors|X-Frame-Options|Refused to (frame|display)/i.test(text)), JSON.stringify(outsideErrors));
  assert.equal(browserErrors.length, 0, JSON.stringify(browserErrors));
  console.log("PASS: unrelated website iframe remains blocked; no extension page errors.");
  console.log("Mock browser evidence:", artifacts);
} finally {
  await context?.close();
  for (const socket of sockets) socket.destroy();
  proxyServer?.close();
  httpsServer?.closeAllConnections();
  httpsServer?.close();
  await rm(profile, { recursive: true, force: true });
}
