# Web Chat Backup · 会话归档

独立的 Windows 网页会话备份工具。一个 Manifest V3 扩展按网站注册采集脚本，支持 DeepSeek 和 Google 搜索 AI Mode。0.4.0 按当前标签页展示平台与会话，首次确认账号后，通过印象笔记私有索引恢复绑定和自动备份开关。只核对打开的会话。真实跨电脑使用仍需验证。

## 安装与使用

使用交付包中的 Install.cmd 和 Authorize.cmd，详细步骤见 [安装与恢复](docs/使用说明.md)。无需将项目目录部署到使用电脑。扩展、本机接收端和印象笔记写入独立于原有 Codex 自动备份和知识库。

0.5.0 需要同时升级扩展与接收端。Google AI Mode 会把网页配图嵌入对应问答下方。重开原会话可为旧笔记补图，纯文字队列与 Takeout 无法恢复图片。采集范围和上限见[使用说明](docs/使用说明.md#google-ai-mode)。

已有备份请先升级所有设备的扩展与接收端，再在原机核对旧代号。DeepSeek 网页缺少账号标识时默认逐次确认。只用一个账号的用户可核对上次关联的手机号尾号或脱敏邮箱，打开“单账号模式（仅此浏览器）”。此后刷新、切换或重开对话可自动沿用原绑定。换号前请先关闭，网页隐藏账号时插件无法判定是否换号。新账号通过对应卡片导入、同步，旧版命令行按原代号操作。

## 源码与构建

- `extension/identity.ts` 识别页面和登录账号，`receiver/accounts.ts`、`receiver/bridge.ts` 处理绑定、账号隔离与只读核对。
- `extension/background.ts` 管理授权、采集开关、持久发送队列和原生消息通道。`extension/sites/deepseek/` 只处理已授权页面的 DOM。
- `contracts/model.ts` 给出平台标识、会话快照、消息、附件和传输限制。
- `receiver/imports/` 处理官方 v3 ZIP，`receiver/storage.ts` 维护 SQLite 队列、重试租约和回执，`receiver/merge.ts` 负责对齐及选择分支。
- `receiver/yinxiang/` 将受控 Markdown 转为 ENML，按版本号更新云端，核对资源和消息。状态附在本工具笔记的 XML 注释中，外部软件重写正文或移除注释会触发待核对。
- `installer/` 含 Windows 原生桥、打包脚本及当前用户安装器。新增平台时应先扩展契约，再接入网站权限、URL 匹配、页面采集、导入与分支测试。Google 的采集与身份检查见 `extension/sites/google-ai-mode/`。

开发环境使用 Windows x64、Node.js 24.24、pnpm 11、.NET Framework 4.x 的 x64 csc.exe。构建时设置 NODE_LICENSE 为当前 Node 发布版官方 LICENSE 路径。不要启用 esbuild 压缩参数名，Evernote SDK 会根据参数名注入授权。

```powershell
pnpm install --frozen-lockfile --ignore-scripts
node node_modules/typescript/bin/tsc --noEmit
node --no-warnings --test --test-isolation=none tests/*.test.ts
node installer/build.mjs
```

`dist/app/extension` 是可加载扩展，整个 `dist` 是安装目录的分发源。打包前补充使用说明并检查许可文件。禁止将本机配置、待传数据库或用户的导出包放入分发包。

## Google Takeout 导入

普通用户使用扩展面板中的 Google Takeout ZIP 入口。接收端可用 `node dist/app/main.cjs --google-preview <zip>` 离线预览。确认导出属于已绑定的 Google 代号后，`--google-import <代号> <zip> --confirm` 会加入正式同步队列，`--google-drain <代号>` 处理到期任务。导入后已启用的浏览器也会自动同步。

网页 mtid 的前四个解码字节按小端序读出秒级时间，只作为对应候选。导出 HTML 的带时区时间转换为 UTC 秒，mstk 仅存摘要。Google 索引从 v2 起在相同作用域下通过版本比较更新登记网页和导出键。索引的一个条目对应一篇笔记。跨来源合并复核问答，严格保留已有前缀，矛盾时停止。v3 另存账号绑定和开关，旧客户端无法继续写入，升级所有设备后再导入。格式和时间含义来自样本观察。

## Google 验证

`node tests/google-takeout.ts <ZIP路径>` 仅在内存中扫描两次 AI Mode 活动并核对统计，不处理普通搜索与 Gemini，不导入。只将本次导出已确认的问答标签用于统计，不将 mstk 当作 mtid。原生通信隔离测试使用 `node tests/google-native.mjs`。双浏览器测试设置 WCB_CHROME 和 WCB_TEST_DIR 后执行 `node tests/google-spa.mjs dist/app/extension chrome` 或将末尾改为 edge。测试在临时配置运行，移除原生通信权限。真实回读脚本仅用于获准的合成算术会话。

## 测试分界

`node tests/archive.ts <ZIP路径>` 在内存里重复导入两遍并比较结果。脚本只输出汇总，不连接云端。普通回归使用虚拟笔记服务。

构建后，使用 `node tests/panel.mjs` 检查弹窗与跨平台队列。测试前将 WCB_CHROME 指向本机浏览器程序，运行 `node tests/spa.mjs dist/app/extension chrome` 或 `node tests/spa.mjs dist/app/extension edge`。该测试使用独立浏览器配置和合成页面，移除测试副本的原生通信权限，校验首页新建、切换、暂停、残留旧内容等场景。可通过 WCB_TEST_DIR 指定临时工作目录。

`tests/probe.mjs --write`、`tests/live.ts --write-test-book` 与 `tests/desktop.ps1` 是有真实云端写入的开发验收脚本。仅在已授权的环境中运行，使用本机用户已有的印象笔记授权和 WebChatBackup-QA 测试本。desktop.ps1 还会临时注册本机通信，在已有同名注册时拒绝替换。测试只用合成问答，使用临时浏览器配置，不向真实 DeepSeek 账号发送消息。tests/site.mjs 仅用于在全新的无登录浏览器中探测公开网页入口，若允许匿名提问会提交一个合成问题。

## T3 Code 多模型对话

[独立 T3 备份服务](t3/README.md)在 Windows 上按已完成轮次归档手动对话。原生 Codex 继续由自己的插件处理。此服务需单独安装，常规浏览器扩展安装不会启用它。
