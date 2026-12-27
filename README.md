# 权限提醒（Approval alerts）

当 DeepSeek Harness（DSH）弹出工具权限申请或用户提问时，立即**播放提示音**并**闪烁 Windows 任务栏图标**，避免因为提示停留太久而白白等待。

- 插件包名：`@local/dsh-approval-alerts`
- 插件行 ID：`approval-alerts`
- 当前版本：`1.1.0`
- 运行版本基线：DSH `0.4.0-rc.1`（`engines.dsh: ^0.4.0-rc.1`；1.0.0 的旧范围是 `^0.3.0-rc.5`）
- 宿主：Windows 上可获得声音 + 任务栏闪烁（桌面版，或标题含 DeepSeek Harness 的浏览器窗口）；非 Windows 系统只响铃。

## 安装与使用

1. 在 DSH 侧栏打开 **插件**，点击 **添加插件**，选择本目录的绝对路径（需要 DSH 0.4.0-rc.1 或兼容的 0.4.x 版本）。本包已经是可直接安装的 bundle。
2. 在已安装列表打开 **权限提醒**，点击该行的 **配置**（Configure）。
3. 在 **权限申请** 和 **用户提问** 两个区域分别调整提示音、音量与开关，再点击 **保存设置**。无需重启，下一次对应的提醒立即生效。
4. 也可以点 **试听** 先听当前选择的提示音。

无需手动编辑 `cordis.patch.yml`；配置页通过 DSH 的配置编辑器写入当前 profile。

## 设置项

| 提醒类别 | 默认提示音 | 默认状态 |
| --- | --- | --- |
| 权限申请 | 清亮铃声 | 启用、提示音、任务栏闪烁均为开 |
| 用户提问（含计划确认） | 叮叮双响 | 启用、提示音、任务栏闪烁均为开 |

两个类别各自独立拥有以下设置：

- **启用提醒**：该类别提示音与任务栏闪烁的总开关。
- **播放提示音**：只关闭该类别的声音，不影响任务栏闪烁。
- **提示音**：清亮铃声、叮叮双响、柔和钟声、急促警示、自定义音频。
- **音量**：0–100，默认 72。
- **闪烁任务栏图标**：仅在 Windows 上实际执行；支持桌面窗口或标题含 DeepSeek Harness 的窗口，等待结束或窗口被激活后停止闪烁。
- **自定义音频**：支持浏览器可解码的 MP3、WAV、OGG、M4A、AAC、FLAC，文件不超过 300 KB。选择后会先让浏览器解码验证；失败时不会替换当前音频。

内置提示音由本插件合成，随包附带 WAV 文件在 `sounds/` 中，并内嵌进客户端模块，不依赖系统提示音或网络。

两个类别的自定义音频各自保存，会以音频 data URL 的形式写入该插件的用户配置（当前 DSH profile 的补丁层），并随 volatile 配置同步到浏览器端，因此跨会话保留。不要放入过长的音乐片段；每段 300 KB 上限是为了控制 profile 大小。每个区域始终显示自己的自定义音频上传与移除控件，即使当前选中的是内置提示音。若试听或实际提醒播放失败，配置页会显示一条警告。

## 触发范围与行为

- **提示音**：监听 `uiSession.pendingInteractions`。`kind === 'approval'` 使用“权限申请”设置；`kind === 'question'` 与 `kind === 'plan-review'` 使用“用户提问”设置。每个待处理项首次被看到时按所属类别响一次。该视图每个会话只发布优先级最高的一个待处理项；若同一会话同时存在多个待处理项，被遮蔽的那个会在首次成为可见待处理项时响铃；已经响过的不会因暂时被遮蔽后重新出现而重复响铃。后台会话的待处理项也包含在这个视图中。
- **任务栏闪烁**：Host 端对权限申请监听持久化的 `approval/asked` 与 `approval/decided` 审计事件；对用户提问以 `{ prepend: true }` 包住 `user-questions/request` waterfall，在把请求交给 UI 之前登记等待、结束后移除（提问接口没有独立的 asked/decided 审计事件）。每个新等待先等 25 ms，让立即结束的请求不触发闪烁；仍有任一已启用类别的等待时开始/重新触发闪烁，全部已启用等待结束后停止。两个类别的闪烁开关互相独立。
- 任务栏闪烁由随包的隐藏 PowerShell 助手调用 Win32 `FlashWindowEx(FLASHW_ALL | FLASHW_TIMERNOFG)` 完成。助手优先定位宿主父进程拥有的可见窗口；若宿主页面由其他进程承载，则回退到标题含 `DeepSeek Harness` 的可见顶层窗口（包括承载 DSH Web UI 的浏览器窗口）。最小化的 DSH 窗口也会被识别（用 `IsIconic` 判断，不按最小化后的窗口矩形尺寸过滤）。助手只在首次需要闪烁时启动，之后复用一个隐藏进程；插件停用或卸载时会通知助手停止并退出，Host 退出时其 stdin 关闭，助手也会自行退出。
- 覆盖 DSH 的工具权限审批（Allow once / Reject 等）和提问工具（`AskUserQuestion`，包括计划确认）。不会对系统的 UAC 提示、浏览器自身的权限弹窗或普通消息提醒作响铃/闪烁。
- 如果浏览器禁止自动播放，首次与页面交互（点击或按键）时插件会预热音频；在 DSH 里能正常点击按钮/发送消息时，之后的提示音可以播放。若仍被系统静音或拦截，配置页试听会给出错误提示。
- 配置页只保存偏好，不检测操作系统是否真的显示了任务栏闪烁。Host 会在找不到可见窗口、系统拒绝闪烁请求或 PowerShell 助手退出异常时写入警告日志。
- 当前 DSH 版本若改变审批 UI 或 Windows 助手依赖的接口，可能导致对应行为失效；升级 DSH 后请按「开发与验证」重新验证。

## 隐私

没有网络请求、遥测或外部音频资源；隐藏的 PowerShell 助手只在首次需要闪烁时启动，并在插件停止时退出。自定义音频只保存在你的 DSH profile 中；所有播放都在本机完成。

## 开发与验证

- `index.js`：Host 半部（Schemastery 配置、volatile 字段、审批审计事件监听、用户提问 waterfall 包装、Win32 助手生命周期）。
- `client.js`：浏览器半部（手工打包的模块；两类提醒的提示音、音频解锁、双类别配置页 UI 与 CSS；内嵌合成提示音）。
- `win32/flash-worker.ps1`：无窗口 PowerShell 助手，C# P/Invoke `user32!FlashWindowEx`，不写磁盘、不联网。
- `sounds/*.wav`：32 kHz、16-bit、单声道合成提示音（`chime` / `double` / `soft` / `urgent`）。
- `locale/zh.json`、`locale/en.json`：插件管理器里的标题与描述；`icon.svg` 为原创铃铛图标。

### DSH 0.4.0-rc.1 兼容修复（2026-12-27）

- 用户更新到 DSH `0.4.0-rc.1` 后，插件被拒绝加载，`list_bundles` 返回 `incompatible-version`，原因为 `engines.dsh: ^0.3.0-rc.5` 不接受 `0.4.0-rc.1`。
- 检查了 `0.3.0-rc.5` 到 `0.4.0-rc.1` 之间安装包提供的升级指南（`v0.4.0-alpha.1`、`v0.4.0-alpha.2`、`v0.4.0-alpha.3`）。涉及 Cordis 的两项变更（关联服务键改用冒号、监听器选项改为对象）不影响本插件：本插件只通过 `ctx.*` 属性访问服务，`ctx.on()` 从未使用布尔选项。其他指南项（LLM 类型、Agent 创建、timer、Workspace、输入触发等）不在插件使用的接口范围内。
- 将 `engines.dsh` 从 `^0.3.0-rc.5` 更新为 `^0.4.0-rc.1`，版本升到 `1.0.1`；未使用版本豁免，也未改动 DSH 安装文件。重新启用 bundle 后，错误消失，Host 行 `include:approval-alerts` 为 `active`，客户端配置页注册（受 `configForms.whileServed` 约束）也恢复为活动状态。

### 1.1.0 新增用户提问提醒（2026-12-27）

- 客户端按 `PendingApproval.kind === 'approval'` 与 `PendingQuestion.kind === 'question' | 'plan-review'` 分流；两类弹窗分别使用自己的提示音、音量和开关。
- 权限申请沿用原有的 `enabled`、`soundEnabled`、`soundPreset`、`volume`、`customSound`、`customSoundName`、`flashTaskbar` 字段，已保存的旧设置不会丢失。用户提问使用新增的 `questionEnabled`、`questionSoundEnabled`、`questionSoundPreset`（默认 `double`）、`questionVolume`、`questionCustomSound`、`questionCustomSoundName`、`questionFlashTaskbar` 字段。
- Host 端新增 `user-questions/request` 的 prepend 包装器来跟踪提问等待；审批审计与提问 waterfall 的未决等待按类别计数，共用同一个任务栏闪烁助手。

### 本次已执行的验证（2026-12-27，DSH `0.4.0-rc.1`）

- 已在当前 `desktop` profile 启用：`@local/dsh-approval-alerts@1.1.0`，Host 行 `include:approval-alerts` 的 `fiberPhase` 为 `active`。
- 运行中的 DSH 已列出本插件的 `Config` schema；独立 schema 测试确认默认值正确、所有字段均为 volatile，且音量越界、未知提示音、过长字符串和非布尔开关都会被拒绝。
- 浏览器端模块已加载并生效：`plugins.row.config` 存在活动占用者 `@local/dsh-approval-alerts#approval-alerts`，且该注册被 `configForms.whileServed(['approval-alerts'])` 包裹，说明 Host 设置镜像正在服务本插件的命名空间。
- 自动化状态测试通过：审批使用清亮铃声、普通提问与计划确认使用叮叮双响；同类同请求不重复响；提问与审批的自定义音频、音量和开关互不影响；关闭某一类开关只静音该类；卸载停止播放并释放监听。设置页的可用/不可用/只读/自定义音频双类别分支通过最小 React hooks 运行器渲染成功。
- Host 逻辑测试通过：真实模块代码在 `approval/asked` 后与 `user-questions/request` 包装器内按 25 ms 防抖启动助手；审批与提问重叠时持续闪烁、全部结束后停止；新请求重新触发；立即结束的审批或提问不启动助手；两类开关可独立开关；卸载时发送 `STOP`/`QUIT`。
- Win32 助手对当前可见的 DSH 窗口实际运行：输出 `READY`、`FLASH 1`、`STOP`、`PONG` 后正常退出；在 DSH 窗口最小化的情况下复测，修正过滤逻辑后同样返回 `FLASH 1`。`icon.svg`、语言 JSON、WAV 文件头与模块语法均通过结构检查。

### 仍需人工确认的部分

- 本次会话没有把“实际听到声音”或“肉眼看到任务栏闪烁”作为已验证事实：GUI 访问授权请求超时，未能截图或点击配置页；也没有用真实权限申请/提问做端到端人工验证。请按下面的步骤确认一次：
  1. 打开 **插件 → 权限提醒 → 配置**，分别在 **权限申请** 与 **用户提问** 区域点一次 **试听**；可尝试各自上传一个小于 300 KB 的 MP3/WAV。
  2. 触发一个需要审批的工具操作，或让模型调用一次提问工具，此时应按所属类别的设置听到提示音且 Windows 任务栏图标闪烁；回答/拒绝后闪烁停止。
- 在没有桌面窗口或非 Windows 平台时，权限申请或提问仍会正常显示；闪烁不会发生，响铃由浏览器本地逻辑处理。若第 2 步不闪，请查看 DSH 日志中 `approval-alerts` / “Taskbar flash helper unavailable” 的警告。
