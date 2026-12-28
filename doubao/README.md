# Web Chat Backup · 豆包后台同步 1.3

本组件面向日常用手机豆包 App 的 Windows 用户。电脑登录 Windows 并联网后，独立的 Chrome 配置定时读取同一豆包账号网页侧栏的对话。日常 Chrome 可以关闭。无需在手机安装其他软件。

## 安装和控制

1. 使用系统安装的 64 位 Google Chrome，并在这台电脑上完成 Web Chat Backup 的印象笔记授权。程序只读该授权和账号标识。与 Google AI Mode、DeepSeek 的扩展、接收程序、队列分开安装。
2. 解压独立包，运行 Install.cmd。首次运行 Login.cmd 时，在打开的独立窗口登录手机使用的豆包账号。等历史列表出现后关闭该窗口。
3. 运行 Enable.cmd。首次配置会先写入一篇真实对话并回读。Windows 计划任务 WebChatBackup-Doubao 在已登录的桌面会话中每天北京时间 22:00 启动同步。错过该分钟不补跑，失败当天不自动重试。
4. 在 %LOCALAPPDATA%\WebChatBackup-Doubao 中运行 Status.cmd。正常等待时 Enabled 为 True、TaskState 为 Ready、NextRun 为下一次运行的本地时间，LegacyStartup 为 False。

Sync.cmd 立即检查，Verify.cmd 跳过内容缓存，重新采集本批并与印象笔记对照，必要时会写入。漏备后可在每批结束后查看 pending 和 errors，再按需运行 Sync.cmd。Pause.cmd 关闭自动开关并禁用计划任务，让当前轮完成后暂停。Enable.cmd 恢复。RemoveTask.cmd 删除计划任务，保留登录、备份及本地进度。升级先暂停并等待旧进程退出，安装后重新启用。

### 调度与排查

旧版升级后无需看护和计时器。启用时会检查旧启动项的目标并移除匹配的快捷方式。注册、禁用或删除任务遇到拒绝访问时，以同一账号的管理员权限重试相应命令。Pause 会先关闭本地开关，即使无法禁用任务也会阻止同步。

计划任务经桌面打开 daily.lnk。任务成功只代表已请求启动，请结合 daily.log 和 Status.cmd 核对同步结果。派发前先登记日期，重复启动不会再次派发。Sync.cmd 可手动补备，不受时间窗口限制。

### 仅排除自动备份

在安装目录创建 UTF-8 文本 daily-exclude.txt，每行填写本机 doubao.sqlite 的 history 表中对应会话的 k 值（40 位小写十六进制）。只在本机保存。删除对应行即可恢复，下次任务生效。格式错误时自动同步停止并报告 invalid-daily-exclusion。

自动任务在选取批次前跳过这些会话，保留原笔记和回执。visible 仍包含被跳过的会话，excluded 是本轮实际排除数，其余统计只计算未排除的会话。手动 Sync.cmd 和 Verify.cmd 仍可处理这些会话。

## 备份范围

- 私有笔记本 ai-sessions / doubao-sessions 中每个会话对应一篇 DB- 笔记，另有一篇同步索引。不要手工改写索引或自动笔记。不会联动删除已备份的内容。原话题变化或云端被外部改写时保留原笔记，报告待核对。
- 以独立账号在网页侧栏可访问的普通会话为准，每轮最多 15 个，优先近期 5 个，其余按上次检查时间轮转。按会话和消息 ID 区分并核对翻页重叠。标题和尾部消息摘要没有变化时跳过，7 天后再做一次正文复查。只改中段的内容可能延后被发现。首次超长会话可能占用较多 CPU 和内存。
- 保存可见的提问、回答文字和能获取的网页图片预览。表格等按文字保存。搜索卡片、原始录音、视频、文件原件、隐藏分支、已归档或仅手机可见的记录不保证覆盖。网页图片不是原文件，单张最多 8 MiB，每会话约 24 MiB。未解析内容及识别到但没有取得的附件在笔记中标注。
- 账号切换时停止，重新运行 Login.cmd 登录原账号。登录失效提示每 12 小时至多一次。请保护个人 Windows 账号，勿分享独立 Chrome 配置、数据库或授权。不要在其他设备上同时初始化同一个空笔记本。

## 状态字段

start、end 使用 UTC。visible 是本轮侧栏会话数，checked 是本轮已检查数，confirmed 是当前列表中有成功回执且没有待处理错误的数量。changed 为本轮实际写入数，unchanged 包括缓存命中。pending 为当前列表待补录数，missing 是已发现但未解析的消息或附件数。messages 统计消息条目，连续图片可能单独计数。images 统计各笔记内已核对的图片资源。failed 和 errors 记录本轮异常。运行中 progress 为当时的加载或阅读进度。

遇到 browser-busy 先关闭独立登录窗口。出现 login-needed 请运行 Login.cmd。scroll-gap、history-changing、history-incomplete 会在后续轮次重试。出现 history-diverged、history-shortened、book-mismatch 或 index-mismatch 请保留现有笔记和本地数据核对。
