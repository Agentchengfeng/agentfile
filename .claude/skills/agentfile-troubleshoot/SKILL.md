---
name: agentfile-troubleshoot
description: |
  排查 Agentfile 正式版或开发版的启动、文件预览、目录为空、Markdown/HTML 加载中、macOS 权限、
  内存占用过高、打包后行为异常等问题时使用。适用于用户说“正式版看不到内容”“目录没有文件”
  “md 一直加载”“为什么又 1GB”“Agentfile 卡住/闪退/启动失败”等场景。
---

# Agentfile Troubleshoot

面向 Agentfile 本地应用的故障排查流程。先定位是哪一层坏了，再改代码；不要把 macOS 权限、数据目录、开发服务残留误判成前端 bug。

## 快速判断

1. 先确认用户打开的是哪一种：
   - 正式版：`/Applications/Agentfile.app`
   - 本地开发版：仓库里的 Electron dev/quickdev
2. 查进程和数据目录：
   - `pgrep -fl Agentfile`
   - `tail -n 200 "$HOME/Library/Application Support/Agentfile/waveapp.log"`
   - 正常正式版日志应出现 `data_dir=.../Agentfile`、`config_dir=.../.config/Agentfile`。
3. 查最近日志，不要只看 UI 截图：
   - 重点搜：`error`、`panic`、`failed`、`FileRead`、`FileInfo`、`ReadPump`、`conn:local`。
   - 看到 `conn:local` 已注册，说明本地文件后端大概率已启动。

## macOS 权限优先项

症状：

- 正式版能启动，但 `~/Desktop` 显示“没有文件”。
- Markdown/HTML 预览一直“加载中”。
- 开发版能看文件，正式版看不到同一路径。
- 日志里后端、数据库、`conn:local` 都正常，但没有正常的文件读取结果。

先判断为 macOS TCC 权限问题，而不是直接改文件预览代码。

处理：

- 打开系统设置：`隐私与安全性 -> 文件和文件夹` 或 `完全磁盘访问权限`。
- 给 `/Applications/Agentfile.app` 授权访问 Desktop/Documents/Downloads，必要时给完全磁盘访问权限。
- 授权后退出并重新打开 Agentfile。
- 注意：开发版 Electron 和正式版 `/Applications/Agentfile.app` 是不同 App 身份，权限不会自动继承。

## 内存排查

用户问“为什么又 1GB/1.18GB”时，先拆进程，不要只看 Activity Monitor 总数。

运行：

```bash
ps -ax -o pid,ppid,rss,vsz,etime,state,command | rg -i 'Agentfile|wavesrv|Agentfile Helper'
ps -ax -o rss,command | awk '/\/Applications\/Agentfile.app/ || /Application Support\/Agentfile\/bin\/wavesrv/ {sum += $1; printf "%8.1f MB  %s\n", $1/1024, $0} END {printf "TOTAL %.1f MB\n", sum/1024}'
ps -ax -o pid,ppid,rss,vsz,etime,state,command | rg -i 'vite|electron-vite|npm run dev|task electron|task dev'
```

解释口径：

- 正式版少了 Vite/dev server，但 Electron 仍是多进程：主进程、Renderer、GPU、NetworkService、Go 后端 `wavesrv`。
- 常见 1GB 来源是单个 Renderer 加 Markdown/HTML/编辑器相关前端栈，再叠加 GPU 进程和 `wavesrv`。
- 如果有多个 `Agentfile Helper (Renderer)`，说明多个标签/窗口 renderer 仍在；检查 tab cache 和是否有多个窗口。
- 如果还有 `vite`、`electron-vite`、`task electron:*dev`，说明开发版也在跑，不能把它算进正式版。

## 打包后异常

正式版打包前后要确认：

- 包名：`make/mac-arm64/Agentfile.app`
- 安装路径：`/Applications/Agentfile.app`
- Bundle 信息：

```bash
/usr/libexec/PlistBuddy -c 'Print :CFBundleName' -c 'Print :CFBundleDisplayName' -c 'Print :CFBundleIdentifier' /Applications/Agentfile.app/Contents/Info.plist
```

期望：

- `CFBundleName`: `Agentfile`
- `CFBundleDisplayName`: `Agentfile`
- `CFBundleIdentifier`: `dev.ceeon.agentfile`

如果启动日志出现自动更新 404，例如 `alpha-mac.yml` 找不到，这是更新配置问题；它不等于文件预览失败，但正式版发布前应清理更新通道。

## 排查顺序

1. 进程是否重复：是否同时跑正式版、开发版、旧 Wave。
2. 数据目录是否正确：是否落在 `Agentfile`，不是 `waveterm2-dev`。
3. macOS 权限是否给正式版。
4. 文件 RPC 是否发起：日志里有没有 `FileInfo` / `FileRead` / `conn:local`。
5. Renderer 是否报错：必要时打开开发者工具看 console。
6. 再进入代码层修复。

## 禁止误判

- 不要把 `http://localhost:5173/` 当成用户界面；那只是开发版 renderer server。
- 不要因为终端能 `ls ~/Desktop` 就认为正式版也有权限；macOS TCC 是按 App 身份授权。
- 不要看到 1GB 就直接归因于 Monaco；先看 Renderer/GPU/wavesrv/dev server 的拆分。
- 不要为了排查删除用户数据目录，除非用户明确要求重置。
