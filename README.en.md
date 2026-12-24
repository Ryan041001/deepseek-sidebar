<div align="center">

<p align="center">
  <img src="icons/icon.svg" width="88" height="88" alt="DeepSeek Sidebar icon">
</p>

# DeepSeek Sidebar

**Browse the web with DeepSeek alongside.**

Open the official DeepSeek web app in Chrome's native side panel while reading, researching, or writing.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Chrome 116+](https://img.shields.io/badge/Chrome-116%2B-4285F4)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-34A853)

[Download](../../releases/latest) · [Privacy](docs/PRIVACY.md) · [Contributing](CONTRIBUTING.md) · [简体中文](README.md)

</div>

---

## Features

DeepSeek Sidebar opens **[chat.deepseek.com](https://chat.deepseek.com/)** in Chrome's native side panel. It uses the website's chat interface and requires no API key. Accounts, models, history, and messaging are handled by the official website.

- **Official web app.** View DeepSeek and the current page side by side.
- **Selection quote cards.** With the sidebar open, selected text appears above the official composer as a quote card that can be removed individually.
- **Page identity.** The sidebar header shows the active tab's title and full URL.
- **Keep existing drafts.** Selecting text does not change the draft. Remaining quotes are merged with it only when you send.
- **Pending quotes.** Quotes are stored locally per window and can be removed individually or cleared. Sending only uses the quotes present when you submit.
- **No extension backend or telemetry.** Zero third-party runtime dependencies, with documented permissions and data flow.

**Testing:** Core features have prior Chrome usage coverage. Please manually verify quote cards, page identity, and sending using [Testing](docs/TESTING.md). Unit checks cover quote display and removal, draft preservation, send-time merging, no automatic sending, and queue isolation; real-site interaction still requires manual verification.

## Install

Requires **Chrome 116+**; the latest stable version is recommended.

1. Download `deepseek-sidebar-*.zip` from [Releases](../../releases/latest) and extract it.
2. Open `chrome://extensions/` and enable **Developer mode**.
3. Choose **Load unpacked**, then select the directory containing `manifest.json`.
4. Pin **DeepSeek 小副屏** in Chrome's extensions menu.
5. Click the icon and sign in to the official website.

No build step or npm installation is required. Keep the extracted folder in place while Chrome uses it. To update, replace its contents and reload the extension; save any unsent draft first.

## Use

Click the <img src="icons/icon.svg" width="16" height="16" alt="DeepSeek Sidebar icon"> in the toolbar to open the panel. Drag its edge to adjust the width; Chrome settings control which side it appears on.

Open the sidebar, then select text on a regular web page. After the selection settles, a quote card appears above the DeepSeek composer and the existing draft stays unchanged. Use the gear in the top-right to turn off automatic quote capture or the selection result notice independently. When you send with Enter or the send button, the remaining quotes are merged with your draft. The header shows the active page title and full URL. The extension does not send without your action or read the entire page body.

The default shortcut is **Alt + Shift + D**, or **Option + Shift + D** on macOS. Configure it at `chrome://extensions/shortcuts`. With selected text, it opens the panel and adds a quote (without closing an already open panel). Without a selection, it only toggles the panel.

Chrome 141+ closes only the current window's panel. The Chrome 116–140 compatibility workaround closes this extension's panels in all windows; using the latest Chrome is recommended. Extension-owned menu labels are currently in Simplified Chinese; the web app controls its own language.

Right-click the extension icon to open the official website in a tab, show pending quotes again, or clear the current window's quotes. The gear menu also provides one-click clearing for all quotes in the current window. Each card has its own × removal button. The badge shows pending quotes; **!** indicates an error available in the icon tooltip.

The gear menu sets the per-window limit from 1 to 20 quotes (default 20), each up to 60,000 characters. Lowering the limit preserves existing quotes. Clearing quotes does not erase the draft or retract sent messages. The extension removes submitted quotes when the website clears the composer, not on server confirmation. Otherwise it keeps the quotes and restores the draft if the text has not changed. Check the conversation before retrying.

## Privacy and security

The extension does not collect credentials, create user accounts, or run analytics, ads, or a content proxy. Pending quotes are stored in local session storage. Chrome extension messages carry quote text; public window notifications do not. When you send, the extension writes the quotes into the official composer with your draft. DeepSeek can read that text even if submission fails. Its privacy policy applies to content it receives.

The extension requests HTTP/HTTPS website access so it can detect selections and show page title/URL while the sidebar is open. It dynamically injects its selection listener only into the active tab; switching pages or closing the panel disables it. Chrome shows a broad website-access warning during installation.

**Embedding security:** The extension removes framing restrictions and CSP response headers from matching official-site subframes initiated by this extension. This weakens some protections for those embedded documents. Ordinary top-level tabs are outside the rule's scope. Review the [full permission and privacy documentation](docs/PRIVACY.md) before use.

Website changes, authentication policies, network restrictions, and browser cookie settings can affect compatibility. This project does not bypass CAPTCHA, rate limits, or access controls. Other Chromium-based browsers have not undergone formal compatibility testing for this project.

## Contribute

For basic development, use Node.js 22+, Python 3, and Git:

```sh
npm run check
npm test
npm run audit:source
npm run pack
```

No npm dependencies are required for these commands. Browser tests have separate setup instructions.

See [Contributing](CONTRIBUTING.md), [Architecture](docs/ARCHITECTURE.md), [Testing](docs/TESTING.md), and the [Changelog](CHANGELOG.md). Report vulnerabilities according to [Security](SECURITY.md), not in public issue reports.

## Community links

- [LINUX DO](https://linux.do/) — A tech community.

## License

Project code is available under the **[MIT License](LICENSE)**, including commercial use subject to its terms. This is an independent community project, not an official DeepSeek extension. Third-party trademarks and brand assets are not licensed by the code license; see [NOTICE](NOTICE.md).
