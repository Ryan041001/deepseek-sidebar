# Changelog

Notable changes are documented here. Version numbers follow Semantic Versioning.

## [Unreleased]

### Added
- Show the active page title and URL, and capture selections as removable quote cards above the official composer while the panel is open.
- Add controls for automatic capture, selection notices, the per-window limit (1–20, default 20) and clearing all quotes in the current window.

### Changed
- Merge remaining quotes with the user's draft only on an explicit send action; remove submitted quotes when the website clears its composer.
- Request HTTP and HTTPS site access to display active page details and listen for selections in the active tab.

### Fixed
- Avoid posting bridge messages to the iframe before the DeepSeek page has loaded.
- Wait for the extension's embedding rule before starting the iframe request.

## [1.0.4]

### Changed
- The shortcut adds selected text without closing the panel; with no selection it toggles the panel without adding text.

### Fixed
- Close window-scoped panels with the native API on Chrome 141+, instead of ineffective tab-specific options.
- Use global disable/restore on older Chrome versions; this fallback closes the extension's panels in all windows.
- Start reading text-input selections before opening the panel can move focus.

### Added
- Real Chromium side-panel regression tests for selection, toggling, reopening, window isolation and the legacy fallback.

## [1.0.3]

### Added
- A LINUX DO community link in the Chinese and English READMEs.

### Changed
- Renamed the selected-text context menu to “deepseek一下”.
- Reused the whale extension icon for the native context menu, extension management and panel title.

## [1.0.2]

### Added
- Illustrated reading and research examples in the README.
- Separate sidebar icon assets alongside the whale icon.

### Changed
- Simplified context-menu labels, shortcut descriptions, and error messages.
- Revised Chinese and English documentation for clearer wording and privacy guidance.
- Assigned the whale icon to the toolbar and the sidebar icon to the panel title and extension management.

## [1.0.1]

### Added
- MIT license for project code and separate third-party brand notices.
- Chinese and English product documentation, contribution and security policies.
- Architecture, privacy, and testing documentation.
- Source hygiene checks and continuous integration for packaging and behavior tests.

### Changed
- Formalized installation, update, and support guidance for a public open-source release.
- Documented successful manual Chrome acceptance for login, messaging, and selected text.
- Standardized Playwright tooling setup without changing extension runtime behavior.

## [1.0.0]

### Added
- Official DeepSeek website in a full-size Chrome native side panel.
- Context-menu and keyboard-shortcut selection append, without automatic submission.
- Per-window session queues with acknowledgement, retry, and clear controls.
- Scoped iframe embedding rules and draft-preserving input bridge.
- SVG icon source with Chrome-compatible PNG sizes.
