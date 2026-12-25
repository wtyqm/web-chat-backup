# Web Chat Backup · 豆包后台同步 1.2

本组件面向日常用手机豆包 App 的 Windows 用户。电脑登录 Windows 并联网后，独立的 Chrome 配置定时读取同一豆包账号网页侧栏的对话。日常 Chrome 可以关闭。无需在手机安装其他软件。

## 安装和控制

1. 使用系统安装的 64 位 Google Chrome，并在这台电脑上完成 Web Chat Backup 的印象笔记授权。程序只读该授权和账号标识。与 Google AI Mode、DeepSeek 的扩展、接收程序、队列分开安装。
2. 解压独立包，运行 Install.cmd。首次运行 Login.cmd 时，在打开的独立窗口登录手机使用的豆包账号。等历史列表出现后关闭该窗口。
3. 运行 Enable.cmd。首次配置时会先写入一篇真实对话并回读。登录 Windows 后，看护进程会启动计时器，计时器退出后通常约 5 秒恢复。每天北京时间 22:00 自动同步一次。若这一分钟电脑关机、睡眠或未登录，跳过当天任务，次日 22:00 再运行。失败不会在当天自动重跑。
4. 在 %LOCALAPPDATA%\WebChatBackup-Doubao 中运行 Status.cmd。正常等待时 Enabled、Startup 和 GuardedStartup 都为 True，WatchdogPID 和 TimerPID 都有值，timer.txt 中的 next 是下一次北京时间 22:00。仅有开关或旧的时间记录无法确认计时器仍在运行。

Sync.cmd 立即检查，Verify.cmd 跳过内容缓存，重新采集本批并与印象笔记对照，必要时会写入。漏备后可在每批结束后查看 pending 和 errors，再按需运行 Sync.cmd。Pause.cmd 禁用自动拉起，让当前轮完成后暂停。Enable.cmd 恢复。RemoveTask.cmd 取消登录启动，保留登录、备份及本地进度。升级先暂停并等待进程退出，安装后重新启用。

### 计时器恢复

启用 1.2 时，原登录快捷方式改为启动 DoubaoWatchdog.exe。它用当前用户权限运行，只负责启动和等待 DoubaoTimer.exe。已有计时器时每 5 秒检查一次，计时器退出后只要 enabled 标记仍在就会重新启动。看护和计时器分别限制同一登录会话中只运行一个实例，无需注册 Windows 计划任务。

每天派发前，计时器先登记日期。恢复计时器不会重复派发，也不会补跑已错过的整分钟或中断的同步。若看护本身也退出，需重新登录 Windows 或运行 Enable.cmd。可用 Sync.cmd 手动补备。

## 备份范围

- 私有笔记本 ai-sessions / doubao-sessions 中每个会话对应一篇 DB- 笔记，另有一篇同步索引。不要手工改写索引或自动笔记。不会联动删除已备份的内容。原话题变化或云端被外部改写时保留原笔记，报告待核对。
- 以独立账号在网页侧栏可访问的普通会话为准，每轮最多 15 个，优先近期 5 个，其余按上次检查时间轮转。按会话和消息 ID 区分并核对翻页重叠。标题和尾部消息摘要没有变化时跳过，7 天后再做一次正文复查。只改中段的内容可能延后被发现。首次超长会话可能占用较多 CPU 和内存。
- 保存可见的提问、回答文字和能获取的网页图片预览。表格等按文字保存。搜索卡片、原始录音、视频、文件原件、隐藏分支、已归档或仅手机可见的记录不保证覆盖。网页图片不是原文件，单张最多 8 MiB，每会话约 24 MiB。未解析内容及识别到但没有取得的附件在笔记中标注。
- 账号切换时停止，重新运行 Login.cmd 登录原账号。登录失效提示每 12 小时至多一次。请保护个人 Windows 账号，勿分享独立 Chrome 配置、数据库或授权。不要在其他设备上同时初始化同一个空笔记本。

## 状态字段

start、end 使用 UTC。visible 是本轮侧栏会话数，checked 是本轮已检查数，confirmed 是当前列表中有成功回执且没有待处理错误的数量。changed 为本轮实际写入数，unchanged 包括缓存命中。pending 为当前列表待补录数，missing 是已发现但未解析的消息或附件数。messages 统计消息条目，连续图片可能单独计数。images 统计各笔记内已核对的图片资源。failed 和 errors 记录本轮异常。运行中 progress 为当时的加载或阅读进度。

遇到 browser-busy 先关闭独立登录窗口。出现 login-needed 请运行 Login.cmd。scroll-gap、history-changing、history-incomplete 会在后续轮次重试。出现 history-diverged、history-shortened、book-mismatch 或 index-mismatch 请保留现有笔记和本地数据核对。
