import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../selection.js", import.meta.url), "utf8");

function fixture(initialText = "选中的网页文字") {
  const documentListeners = {};
  const windowListeners = {};
  const sent = [];
  let extensionMessage;
  const selection = {
    rangeCount: 1,
    isCollapsed: false,
    text: initialText,
    toString() { return this.text; },
    getRangeAt() { return { getBoundingClientRect: () => ({ left: 40, right: 110, top: 100, bottom: 118 }) }; },
  };
  const notice = {
    textContent: "",
    setAttribute() {},
    getBoundingClientRect() { return { width: 220, height: 38 }; },
  };
  const style = { textContent: "" };
  const host = {
    style: {},
    attachShadow() { return { append(...nodes) { assert.deepEqual(nodes, [style, notice]); } }; },
  };
  const document = {
    documentElement: { append(node) { assert.equal(node, host); } },
    createElement(tag) { return tag === "div" && !this.createdHost ? (this.createdHost = true, host) : tag === "style" ? style : notice; },
    addEventListener(type, handler) { documentListeners[type] = handler; },
  };
  const window = {
    innerWidth: 900,
    innerHeight: 700,
    getSelection: () => selection,
    addEventListener(type, handler) { windowListeners[type] = handler; },
  };
  const chrome = {
    runtime: {
      onMessage: { addListener(handler) { extensionMessage = handler; } },
      async sendMessage(message) { sent.push(message); return { ok: true }; },
    },
  };
  vm.runInNewContext(source, { window, document, chrome, setTimeout, clearTimeout });
  return { documentListeners, extensionMessage, host, notice, selection, sent, windowListeners };
}

const waitForSelection = () => new Promise((resolve) => setTimeout(resolve, 400));

test("stable selection automatically enters the sidebar quote list once per gesture", async () => {
  const f = fixture();
  f.documentListeners.selectionchange();
  await waitForSelection();
  assert.equal(f.sent.length, 0, "selection listener stays inactive until the panel enables it");

  f.extensionMessage({ type: "SELECTION_ACTIVE" });
  f.documentListeners.selectionchange();
  f.documentListeners.pointerup();
  await waitForSelection();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].type, "ADD_SELECTION_FROM_PAGE");
  assert.equal(f.sent[0].text, "选中的网页文字");
  assert.match(f.notice.textContent, /已作为引用加入/);

  f.documentListeners.selectionchange();
  f.documentListeners.pointerup();
  await waitForSelection();
  assert.equal(f.sent.length, 1, "duplicate selection events do not duplicate one gesture");

  f.documentListeners.pointerdown();
  f.documentListeners.pointerup();
  await waitForSelection();
  assert.equal(f.sent.length, 2, "a new deliberate selection gesture can add the same text again");

  f.extensionMessage({ type: "SELECTION_DISABLED" });
  f.documentListeners.pointerdown();
  f.documentListeners.pointerup();
  await waitForSelection();
  assert.equal(f.sent.length, 2);
});

test("oversized selection is reported without sending it", async () => {
  const f = fixture("x".repeat(60001));
  f.extensionMessage({ type: "SELECTION_ACTIVE" });
  f.documentListeners.selectionchange();
  await waitForSelection();
  assert.match(f.notice.textContent, /60,000/);
  assert.equal(f.sent.length, 0);
});

test("disabling the selection notice keeps automatic quote capture enabled", async () => {
  const f = fixture();
  f.extensionMessage({ type: "SELECTION_ACTIVE" });
  f.extensionMessage({ type: "SELECTION_SETTINGS", noticeEnabled: false, autoAddEnabled: true });
  f.documentListeners.selectionchange();
  f.documentListeners.pointerup();
  await waitForSelection();
  assert.equal(f.sent.length, 1);
  assert.equal(f.sent[0].type, "ADD_SELECTION_FROM_PAGE");
  assert.equal(f.host.style.display, "none");

  f.extensionMessage({ type: "SELECTION_SETTINGS", noticeEnabled: true, autoAddEnabled: true });
  f.documentListeners.pointerdown();
  f.documentListeners.pointerup();
  await waitForSelection();
  assert.equal(f.sent.length, 2);
  assert.equal(f.host.style.display, "block");
  assert.match(f.notice.textContent, /已作为引用加入/);
});

test("disabling automatic references leaves oversized-selection feedback disabled", async () => {
  const f = fixture("x".repeat(60001));
  f.extensionMessage({ type: "SELECTION_ACTIVE" });
  f.extensionMessage({ type: "SELECTION_SETTINGS", noticeEnabled: true, autoAddEnabled: false });
  f.documentListeners.selectionchange();
  await waitForSelection();
  assert.equal(f.sent.length, 0);
  assert.equal(f.host.style.display, "none");
  assert.equal(f.notice.textContent, "");
});
