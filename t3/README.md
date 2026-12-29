# T3 Code 非 Codex 会话备份

请 Agent 执行「用已授权的 Web Chat Backup 安装 T3 非 Codex 服务到 F 盘。只备份启用后完成的手动轮次，先验证授权和数据库，再核对登录启动项及心跳。」需要 Windows、Node 24、已登录并完成授权的桌面账户和本机 T3 Code。已核对 T3 0.1.18 的投影版本 2。关闭 T3 不影响已落库轮次的补备。

启动后在 T3 用非 Codex 模型手动问一道普通问题，检查安装目录 status.json 的 saved 增加，以及印象笔记 ai-sessions 下的私有 t3-sessions 笔记本。笔记标题以 T3- 开头，使用第一条提问和稳定标识。同一 T3 线程按轮次排序。原生 Codex 不进入这篇笔记。请勿修改自动生成的笔记正文或分享专用笔记本。

## 构建和启动

仓库根目录安装锁定依赖后，在 PowerShell 7 执行以下命令。Node 发行目录应含 Node-LICENSE.txt。可选第三个构建参数为支持 t3OwnsTab 的桥接扩展 ID。

```powershell
node --no-warnings t3/test.mjs
node t3/build.mjs dist/t3
./t3/install.ps1 -Package dist/t3 -Node (Get-Command node.exe).Source -Destination F:/Apps/WebChatBackup-T3
```

首次安装使用全新目录。复用网页备份的 DPAPI 授权并锁定账号，授权检查只列出笔记本。第一次收到符合条件的轮次才创建云端笔记本。默认取用户目录下 .t3，使用自定义 T3CODE_HOME 时须确保登录启动时也可见。当前用户登录项 WebChatBackup-T3 隐藏运行 watch.cjs，子进程异常退出一分钟后重试。重复启动受单实例保护。

只有配置了桥接 ID 且同时安装配套桥接插件时，才用本包的 background.js 更新同版网页备份扩展。先备份两个原文件，再重新加载两个扩展。桥接只回答标签页是否属于 T3。桥接离线、升级覆盖专用构建或以普通网页重开时仍可能走网页备份。暂停 T3 服务时一并恢复原版 background.js 并重新加载。豆包手机同步继续独立运行，不跨平台合并笔记。

## 数据和排障

- 只读打开 userdata/statev2.sqlite。文件变化合并约 1.5 秒，另有一分钟兜底。按轮次的真实驱动跳过 Codex，保留 web 和 mobile 手动提问、追加消息及完成的回答。忽略定时任务、代理转发、工具、过程消息、已删除线程及未完成轮次。升级后投影版本改变会报 schema-changed。
- ledger.sqlite 存放起始时间、账号指纹、笔记绑定及回执，不另存原始消息。重启从 T3 重新读取未成功的轮次，失败退避最长一小时。成功回读云端后才登记。源记录被删除后不能补备。已备份轮次后续修改不覆盖云端。不回填安装前的历史。
- 支持 Markdown、T3 附件及两种已识别缓存的本地配图。单文件最多 8 MiB，不读取任意 Markdown 路径或下载远程图片。未取到的附件会标注并计入 missingFiles。超出整篇限制时暂停该轮，不自动拆篇。创建结果不明且找不到原笔记时保留 creation-unconfirmed，核对云端后再处理，防止重复创建。
- 在 status.json 核对 watching、at、failed、errors。停用时移除当前用户 Run 下的 WebChatBackup-T3 值，退出登录或先结束安装目录的 watch.cjs 再结束 worker.cjs，保留账本和授权。恢复时运行 ./t3/enable.ps1 -Destination F:/Apps/WebChatBackup-T3。
