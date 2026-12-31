# FoldNote 桌面便签

把提示贴在编辑器旁边。双击标题，便签缩成一行，再次双击回到原来的正文、选区和滚动位置。每张便签独占一个 Tauri 2 WebviewWindow，Rust 管理窗口与 SQLite，界面使用原生 TypeScript、CSS 和 Tiptap。无需登录，数据保存在本机。

[下载 v0.1.0 预发行版](https://github.com/liuzhouquan/stickynotes/releases/tag/v0.1.0)

![一张展开的便签和四张收起的便签，摄于 Linux X11](docs/desktop.png)

## 快速开始

- Windows 11 x64 解压 FoldNote-windows-x64.zip，在原目录运行 foldnote.exe。需要 Microsoft Edge WebView2 Runtime。保留包里的 WebView2Loader.dll（如有）。预览包未签名。
- Linux x86_64 解压 FoldNote-linux-x86_64.tar.gz，进入目录运行 `./foldnote`。以 Ubuntu 24.04 为构建基线，依赖 GTK 3、WebKitGTK 4.1、D-Bus 会话。Ubuntu 可安装 `libwebkit2gtk-4.1-0 libgtk-3-0t64 libxdo3 fonts-noto-cjk`。要加入应用菜单，可把 foldnote 放在 PATH 中，把 foldnote.png 和 foldnote.desktop 分别复制到 ~/.local/share/icons 和 ~/.local/share/applications。
- 开发环境在项目根目录执行 `npm ci` 和 `npm run tauri dev`。只启动 Vite 无法使用桌面窗口和数据库。

| 操作 | 入口 |
| --- | --- |
| 新建 | Ctrl+N |
| 折叠、展开 | 双击标题文字区域、左侧箭头或 Ctrl+M |
| 移动、缩放 | 拖动标题、边缘或四角。折叠后只拖左右边缘调整宽度 |
| 切换颜色、置顶、透明度、默认样式 | 标题右键或右上角菜单，按当前后端提供选项 |
| 文字格式、编号或项目列表 | 正文右键，Ctrl+B / I / U，列表内 Tab 或 Shift+Tab 缩进 |
| 查找、替换 | Ctrl+F 查当前便签，Ctrl+Shift+F 查全部未删除便签。Aa 区分大小写 |
| 保存并隐藏 | Ctrl+W 或关闭窗口。最后一张隐藏后打开小列表 |
| 找回、排序、排列 | 菜单 → 显示便签与排列，或再次启动程序。排列先确认，再收起可见便签 |
| 删除与恢复 | 菜单 → 删除本张，确认后移到回收区，可恢复 |
| 保存并退出 | Ctrl+Q。关闭最后一个列表窗口且没有可见便签时也会退出 |

标题取第一逻辑行。空行显示“空白便签”。收起前降低窗口最小高度，然后调整真实窗口尺寸。编辑器始终挂载，原正文区域可点击下层窗口。最大化后收起再展开会请求重新最大化，还原使用普通尺寸。Wayland 保留系统拖动和逐张找回，关闭绝对定位、排列和置顶选项。半透明仍接收鼠标事件。X11 没有合成器时隐藏透明度选项。

## 保存和迁移

- Windows 数据库在 `%APPDATA%\io.github.liuzhouquan.foldnote\notes.sqlite3`。Linux 在 `$XDG_DATA_HOME/io.github.liuzhouquan.foldnote/notes.sqlite3`，默认根目录为 ~/.local/share。
- 编辑停顿 300 ms 后写入，持续输入时每 1.6 秒触发一次。窗口状态独立保存。正常隐藏、删除和退出会先刷新待写入内容。保存失败请保留窗口并点提示重试，进程崩溃或断电可能丢失尚未提交的编辑。迁移旧库前生成 .bak。
- 正文存 Tiptap JSON 和纯文本。外部文本以纯文本粘贴，保留代码缩进。查找按段内文本匹配，替换保留相邻格式，跳过附件。批量替换会逐张执行，不提供跨窗口整体撤销，操作前建议先备份。
- 可粘贴图片或拖入 PNG、JPEG、WebP 与 PDF。单文件上限 12 MiB，图片不超过 1600 万像素。附件以 UUID 保存在数据库，PDF 调用系统阅读器打开缓存副本。暂不清理撤销后未引用的附件，备份也包含它们。
- 菜单 → 文件可插入 UTF-8 文本（最多 2 MiB）、导出纯文本或备份全部便签。纯文本丢失格式与附件。备份为带 SHA-256 校验的 .foldnote 文件，上限 128 MiB，包含回收区，不加密。导出使用新文件名。
- 恢复会核对版本、校验和、附件和编号，重复或失败整批回滚。恢复后从列表打开，回收区保留原状态。仅恢复信任的备份。要完整迁移也可正常退出后复制整个数据目录，在目标端启动前保留其原目录副本。

## 可复现构建

实测 Node.js 24.18.0、Rust 1.97.1，依赖以 package-lock.json 和 src-tauri/Cargo.lock 为准。Windows 原生构建需要 MSVC C++ 工具、Windows SDK 和 Rust x64 MSVC 工具链。Ubuntu 24.04 构建依赖如下。

```sh
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev libxdo-dev libssl-dev librsvg2-dev
npm ci
npm run build
npm test
cargo test --manifest-path src-tauri/Cargo.toml --locked
npm run tauri dev
```

在 Windows 或 Linux 上运行 `npm run package` 生成对应平台的目录包与 release/ 压缩包，含第三方声明。Linux 交叉构建 Windows 包可安装 gcc-mingw-w64-x86-64-posix 和 zip，执行 `rustup target add x86_64-pc-windows-gnu`，再运行 `npm run package -- --mingw`。发布前检查包中的第三方声明与目标系统依赖。

## 验证

`npm run smoke` 使用独立标识 io.github.liuzhouquan.foldnote.tests 和专用测试库，连续切换 50 次。Linux 可分别加 `GDK_BACKEND=x11` 或 `GDK_BACKEND=wayland`。需要对应显示服务器。测试窗口会自动退出。测试后用 `npm run tauri dev` 或 `npm run package` 切回常规构建。

| 环境 | 实测 | 仍需验证 |
| --- | --- | --- |
| Windows 11 x64，build 26300 | MinGW 交叉编译，原生 EXE + WebView2 连续收放、实际尺寸、滚动、选区、撤销、长标题省略通过 | 100% / 150% 混合 DPI、任务栏、Alt+Tab、置顶与半透明 |
| Ubuntu 24.04 WSL2，Xvfb + Openbox，GTK X11 | 以上收放测试通过。另测标题双击、拖动、下层点击、快速隐藏、重启恢复与隐藏搜索 | 真实显示器热插拔、合成器透明度、置顶 |
| 同机 Weston 13 无头，GDK 原生 Wayland | 以上收放测试通过，未使用 XWayland。没有保存绝对坐标 | KDE Plasma、GNOME、物理输入设备与手动拖放 |

还需用中文输入法、Emoji、多行代码、列表和截图测试粘贴与重启，在不同显示缩放下检查标题裁切；三张便签分别置顶、半透明、普通，再全部收起和重新展开。移走附件源文件，确认 PDF 可打开，备份到新目录并在独立配置恢复。数据库单元测试覆盖迁移、写失败、回收状态、备份损坏和重复恢复，不能替代这些桌面验收。

### 多窗口资源测量

从 v0.1.0 Linux 压缩包解压后测量，Ubuntu 24.04 WSL2，16 个逻辑 CPU，约 13 GiB 内存，Xvfb 1280×900，Openbox，WebKitGTK 2.52.6，GTK 3.24.41。每张内容相同。每组均重新启动应用，先测第一次，再测紧接着的热启动。未清空系统页缓存，第一轮不代表严格冷启动。

| 张数 / 轮次 | 进程数 | 启动秒 | 空闲 PSS MiB | 编辑 PSS MiB | 空闲 CPU | 编辑 CPU | 收起 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 / 首次 | 3 | 0.86 | 312.5 | 322.5 | 3.2% | 45.7% | 75 |
| 1 / 重启 | 3 | 0.80 | 310.7 | 320.0 | 2.6% | 46.2% | 75 |
| 10 / 首次 | 12 | 2.51 | 1192.3 | 1199.3 | 10.6% | 45.5% | 73 |
| 10 / 重启 | 12 | 1.78 | 1191.6 | 1197.5 | 7.4% | 48.7% | 72 |
| 30 / 首次 | 32 | 5.72 | 3122.5 | 3082.7 | 7.5% | 44.6% | 85 |
| 30 / 重启 | 32 | 5.16 | 3124.7 | 3100.0 | 11.9% | 46.7% | 73 |

汇总主进程及所有后代进程的 PSS 和 CPU 时间，含 WebKit 网络和页面进程。100% CPU 对应一个逻辑核。启动计到全部窗口可见，等待两秒后采样空闲和单窗口连续输入各三秒。收起计时包含 xdotool 发键与检测窗口高度的开销。无头环境没有桌面硬件加速，部分采样时同机还在跑其他窗口测试。此表不代表其他机器或平台。折叠保留 WebView，若需降低内存用量可关闭并隐藏暂时不用的便签。

复测需要独立的 X11 测试显示器、窗口管理器、xdotool 和 Python 3。确保没有其他应用抢焦点，在专用测试会话执行以下命令，勿在日常桌面模拟输入。

```sh
dbus-run-session -- python3 scripts/bench-x11.py src-tauri/target/release/foldnote
```
