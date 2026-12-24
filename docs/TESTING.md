# 测试与发布验证

## 当前验证状态

基础功能此前在 Chrome 中完成过实际使用测试。本次新增的引用卡片、发送合并、网页标题和完整 URL 仍需手动验收：

- 官网在原生侧栏中正常显示。
- 官网账号登录与消息发送、接收正常。
- 网页选区显示为可单独删除的引用卡片，原有官网草稿保持不变。
- 侧栏右上角齿轮可分别关闭自动加入引用和划词结果提示，刷新侧栏后设置仍保留。
- 划词上限默认 20 条，测试确认第 20 条可加入、第 21 条提示已达上限并被拒绝；也可在 1–20 条之间调整。
- 齿轮菜单可清空当前窗口的全部引用，不影响官网草稿或其他窗口。
- 用户主动发送时才合并引用与草稿；官网未清空输入框时引用保留。

下文的模拟测试用于验证扩展行为，不能代替真实账号的登录与官网聊天测试。真实官网的 DOM、发送确认时机与输入框交互尚需手动复核。测试尚未覆盖所有浏览器、企业策略、网络环境和官网功能。

## 基础检查

要求 Node.js 22+、Python 3 与 Git。项目根目录执行：

```sh
npm run check
npm test
npm run audit:source
npm run pack
```

这些命令无需 npm 依赖：

- `check`：Manifest、权限范围、资源、语法、版本及页面标题/URL 栏布局。
- `test`：选择校验、自动划词、菜单、队列隔离、并发、逐条删除与批量消耗、来源校验、引用卡片显示、草稿保留、主动发送合并和失败保留路径。
- `audit:source`：检查受版本控制的文件中常见本机主目录路径和凭据模式，不能替代完整的凭据泄露检查或安全审计。
- `pack`：白名单打包运行资源和公开文档，不包含测试、依赖、profile 或诊断产物。

## Chromium 集成测试

需要 OpenSSL 和 Playwright。可单独安装开发工具，不会给扩展引入运行时依赖：

```sh
npm install --no-save --package-lock=false playwright@1.56.1
npx playwright install chromium
npm run test:browser
```

Linux CI 可用 `npx playwright install --with-deps chromium` 安装浏览器系统依赖。也可设置 `PLAYWRIGHT_MODULE`，指向已有 Playwright 的 `index.mjs`。

测试使用一次性的独立 Chromium profile，以及本地 HTTPS 模拟站点与 CONNECT 代理。脚本预期验证：

- 双击普通网页选词时，标题和网址显示在官网 iframe 上方，网页可见的同步通知不含选区正文；
- 响应头规则允许本扩展嵌入，但不允许无关网站嵌入；
- 输入框未出现时引用队列保留；
- 多张引用卡片出现且草稿不变，并可逐条删除；
- 主动发送时按顺序合并引用和草稿，官网拒绝发送时引用与草稿保留；
- textarea 与 contenteditable 两种路径。

随后运行 `tests/browser-shortcut.mjs`，用 Chromium 141+ 的真实原生侧栏验证无选区开关、选区引用、文本输入框选区、重新打开以及多窗口关闭隔离，并移除原生关闭方法以测试旧版兼容分支。脚本用 `runtime.getContexts()` 检查侧栏是否真的存在，不只检查 API 调用；结果保存在忽略提交的 `browser-evidence/shortcut-toggle/result.json`。

快捷键测试只在临时扩展副本中增加模拟站点权限和按钮驱动，用真实用户手势调用生产代码的命令监听器；不修改生产扩展的权限。它不验证操作系统快捷键绑定或快捷键冲突，也不等于在每个旧版 Chrome 中完成兼容性验证。

证书验证放宽只作用于该一次性模拟测试 profile。模拟页面、代理与证书均不属于扩展运行功能。不要用日常浏览器 profile 运行测试。

## 自动划词手动验收

1. 在 `chrome://extensions` 重新加载扩展，并接受 Chrome 显示的 HTTP/HTTPS 网页访问权限提示。
2. 在普通网页打开 DeepSeek 侧栏，先在官网输入框输入草稿，再选中一段网页文字；等待约半秒，确认引用卡片出现在输入框上方且草稿未变。
3. 再选另一段文字，点第一张卡片上的 ×；确认只删除第一段，剩余引用仍显示。侧栏顶部应显示当前网页标题和完整 URL；切换标签页后确认标题/URL 更新且选区监听切换到新页面。
4. 输入问题并主动按 Enter 或点击官网发送按钮；确认剩余引用与问题一并发出，官网接受发送后引用卡片消失。关闭侧栏后划词应不再自动加入；重新打开后再次验证。
5. 使用一次性模拟站点或可安全复现的发送失败路径，确认未接受发送时原草稿与引用都保留。不要用真实账号发送敏感内容。

普通网页自动划词需要较宽的 HTTP/HTTPS 网站访问权限。Chrome 内部页面、扩展商店和部分 PDF 页面仍不支持自动检测；右键菜单/快捷键可作为兼容入口。当前文档只说明手动验收步骤，不代表这些真实官网步骤已经通过。

## 可选真实站点诊断

```sh
npm run test:live
```

这个脚本检查官网加载、侧栏地址和测试用存储数据，不填写凭据、登录账号或发送消息。官网状态和网络环境可能影响结果，因此未将它设为 CI 必须通过的检查。

真实网页可能通过第三方登录组件显示身份信息。诊断 JSON、日志与截图一律保存在系统临时目录或显式指定的 `BROWSER_ARTIFACT_DIR` 中；不要未经审查上传，即使 profile 是新建的。

## 图标

图标资源有两组；每组都有 16、32、48、128 四种 PNG：

| 预览 | 源文件 | 用途 |
| --- | --- | --- |
| <img src="../icons/icon.svg" width="40" height="40" alt="小鲸鱼项目图标"> | `icons/icon.svg` | README 项目标识、工具栏按钮（`action.default_icon`）和扩展标识（`manifest.icons`），包括选中文字的原生右键菜单、扩展管理页与原生侧栏标题 |
| <img src="../icons/sidebar.svg" width="40" height="40" alt="简洁侧边栏图标"> | `icons/sidebar.svg` | 保留的备用图标资源，当前未在 Manifest 中使用 |

Chrome 原生右键菜单不能为单个菜单项指定图标，而是使用 `manifest.icons` 中的扩展图标。选中文字后应显示小鲸鱼图标和「deepseek一下」菜单；修改后在 `chrome://extensions` 重新加载扩展，再复核菜单。

修改对应 SVG 后，安装 Playwright 并运行以下命令，同时更新两组 PNG：

```sh
npm run icons
```

也可以通过 `PLAYWRIGHT_MODULE` 指定已有的 Playwright 模块，通过 `PLAYWRIGHT_EXECUTABLE_PATH` 指定已有的 Chromium 可执行文件。

小鲸鱼项目图标含第三方品牌元素，见 [NOTICE](../NOTICE.md)。简洁侧边栏图标由项目绘制，不含鲸鱼品牌图形。重新品牌化时应替换含品牌元素的 SVG 并生成 PNG。

## 发布清单

- 运行上述静态、单元与浏览器测试。
- 在实际 Chrome 中复核登录、消息发送/接收与选中文字。
- 确认 Manifest 与 package 版本一致，更新 Changelog。
- 审查 Git 差异及 Release ZIP，移除个人信息与凭据。
- 将 ZIP 附加到与提交对应的版本标签，保留 LICENSE 和 NOTICE。
- 不上传测试截图、浏览器数据、安装依赖或机器配置。
