(() => {
  if (window.__deepseekSidebarSelectionInstalled) return;
  window.__deepseekSidebarSelectionInstalled = true;

  const host = document.createElement("div");
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    :host {
      all: initial;
      position: fixed;
      z-index: 2147483647;
      top: 0;
      left: 0;
      display: none;
      pointer-events: none;
    }
    div {
      box-sizing: border-box;
      max-width: min(280px, calc(100vw - 16px));
      padding: 9px 12px;
      border: 1px solid #5369b8;
      border-radius: 11px;
      background: #1c2235;
      box-shadow: 0 5px 22px #0005;
      color: #f4f6ff;
      font: 600 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      overflow-wrap: anywhere;
      pointer-events: none;
    }
  `;
  const notice = document.createElement("div");
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  shadow.append(style, notice);
  document.documentElement.append(host);

  let active = false;
  let noticeEnabled = true;
  let autoAddEnabled = true;
  let gestureId = 0;
  let lastSendKey = "";
  let writes = Promise.resolve();
  let updateTimer;
  let hideTimer;

  function getSelection() {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return undefined;
    const text = selection.toString();
    return text.trim() ? { selection, text } : undefined;
  }

  function hide() {
    host.style.display = "none";
  }

  function position(rect) {
    const box = notice.getBoundingClientRect();
    const width = box.width || 220;
    const height = box.height || 38;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const below = rect.bottom + 9;
    const top = below + height <= window.innerHeight - 8
      ? below : Math.max(8, rect.top - height - 9);
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
  }

  async function addSelection(rect, text) {
    if (!active || !autoAddEnabled) return;
    if (text.length > 60000) {
      if (!noticeEnabled) return;
      notice.textContent = "选区超过 60,000 字符，请分段选择。";
      host.style.display = "block";
      position(rect);
      return;
    }
    if (noticeEnabled) {
      notice.textContent = "正在加入 DeepSeek 侧栏引用…";
      host.style.display = "block";
      position(rect);
      clearTimeout(hideTimer);
    }
    try {
      const response = await chrome.runtime.sendMessage({ type: "ADD_SELECTION_FROM_PAGE", text });
      if (!response?.ok) throw new Error(response?.error || "添加失败，请重试。");
      if (active && autoAddEnabled && noticeEnabled) {
        notice.textContent = "已作为引用加入 DeepSeek 侧栏，可在输入框上方单独移除。";
      }
    } catch (error) {
      if (active && autoAddEnabled && noticeEnabled) {
        notice.textContent = String(error?.message || "添加失败，请重试。").slice(0, 180);
      }
    } finally {
      if (active && autoAddEnabled && noticeEnabled) hideTimer = setTimeout(hide, 1800);
    }
  }

  function schedule() {
    if (!active || !autoAddEnabled) return;
    clearTimeout(updateTimer);
    updateTimer = setTimeout(() => {
      const selected = getSelection();
      if (!selected) {
        hide();
        return;
      }
      const sendKey = `${gestureId}\n${selected.text}`;
      if (sendKey === lastSendKey) return;
      lastSendKey = sendKey;
      const rect = selected.selection.getRangeAt(0).getBoundingClientRect();
      writes = writes.then(() => addSelection(rect, selected.text)).catch(() => {});
    }, 350);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "SELECTION_ACTIVE") {
      active = true;
    } else if (message?.type === "SELECTION_DISABLED") {
      active = false;
      clearTimeout(updateTimer);
      clearTimeout(hideTimer);
      hide();
    } else if (message?.type === "SELECTION_SETTINGS" &&
        typeof message.noticeEnabled === "boolean" && typeof message.autoAddEnabled === "boolean") {
      noticeEnabled = message.noticeEnabled;
      autoAddEnabled = message.autoAddEnabled;
      if (!noticeEnabled || !autoAddEnabled) {
        clearTimeout(hideTimer);
        hide();
      }
    }
  });

  document.addEventListener("pointerdown", () => {
    gestureId += 1;
    lastSendKey = "";
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.shiftKey && /^(Arrow|Home|End|Page)/.test(event.key)) {
      gestureId += 1;
      lastSendKey = "";
    }
  }, true);
  document.addEventListener("selectionchange", schedule, true);
  document.addEventListener("pointerup", schedule, true);
  document.addEventListener("keyup", schedule, true);
  window.addEventListener("scroll", () => {
    const selected = getSelection();
    if (active && selected && host.style.display !== "none") {
      position(selected.selection.getRangeAt(0).getBoundingClientRect());
    }
  }, true);
  window.addEventListener("resize", () => {
    const selected = getSelection();
    if (active && selected && host.style.display !== "none") {
      position(selected.selection.getRangeAt(0).getBoundingClientRect());
    }
  }, true);
})();
