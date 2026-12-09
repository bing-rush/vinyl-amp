# 黑胶功放 HiFi · VinylAmp (Model VA-70)

> 一台仅 **~1 MB** 的 macOS 原生 70 年代复古 Hi-Fi 无损音乐播放器材。  
> **零 Electron 臃肿 · 零后台常驻 · 顶部菜单栏隐身常驻 · 直读本地 FLAC/Hi-Res 无损母带**。

---

## 核心特性

- **70 年代复古功放机工业美学**：深胡桃木侧板 + 阳极氧化拉丝黑金属面板 + 暖黄背光实时驱动 **VU 电平表**（Web Audio API 真音频电平采样）+ **33⅓ RPM 黑胶唱片与动态唱臂** + 琥珀荧光 VFD 无损规格屏（实时显示 `FLAC · 48kHz / 24-bit · 1700 kbps` 与 `HI-RES AUDIO` 徽章）。
- **macOS 顶部菜单栏隐身模式（Menu Bar App）**：
  - 程序坞（Dock）零占位，右上角顶部菜单栏常驻一枚唱片图标；
  - 点击弹出**专属复古迷你黑胶控台（NSPopover）**：暗调旋转黑胶背景 + 纯质感无文字物理三键（上一首 / 播放暂停 / 下一首）+ 实时进度微条 + 一键召唤完整功放主机。
- **主流播放器级黄金交互**：
  - 底部通栏大控制面板：封面、红心收藏、大号暖金播放键、可拖拽宽幅进度条、顺序/随机/单曲循环、播放队列与同步 `.lrc` 歌词；
  - **真实 3 段功放 EQ 音调均衡器**（`100Hz` 低音 / `1kHz` 中音 / `8kHz` 高音 + 6 套调音预设：原音直出、复古暖声、重低音、人声清亮、摇滚现场、爵士厅堂）；
  - **多文件夹自由挂载 + 4 秒自动静默监测**：通过原生访达弹窗一键挂载电脑或外接硬盘中的任意音乐文件夹，新拖入歌曲自动同步上架，无需复制双份文件；
  - **断点记忆续播**：退出重开精准接续上次曲目、播放秒数、音量、EQ 设定与红心收藏。
- **极致轻量原生封装**：Apple Swift + `AppKit` + `WKWebView` + `MediaPlayer` 编译打包，成品 `.app` 不到 1 MB；随开随启本地音频服务，退出即释放全部进程，0 后台残留。

---

## 快捷键一览

| 快捷键 | 功能 |
| :--- | :--- |
| `Command + W` / `Command + M` | 收起主控窗口至顶部菜单栏（无损播放不中断） |
| `Command + Q` | 彻底退出应用并关闭本地引擎（0 后台残留） |
| `空格 Space` | 播放 / 暂停 |
| `←` / `→` | 上一首 / 下一首 |
| `↑` / `↓` | 音量加 / 减 |
| `M` | 静音 / 取消静音 |
| `L` | 切换同步滚动歌词 |
| Mac 键盘媒体键（F7 / F8 / F9） | 原生全局控制上一首 / 播放暂停 / 下一首（联动控制中心） |

---

## 快速编译与安装（macOS Apple Silicon）

### 环境要求
- macOS 13.0+（已安装 Xcode Command Line Tools，提供 `swiftc`）
- Python 3.9+ 及 `mutagen` 音频元数据库：
  ```bash
  pip3 install mutagen
  ```

### 一键编译安装
```bash
git clone https://github.com/bing-rush/vinyl-amp.git
cd vinyl-amp
chmod +x macos/build.sh
./macos/build.sh
open -a "/Applications/黑胶功放 HiFi.app"
```

---

## 项目结构

```text
vinyl-amp/
├── server.py          # 本地无损元数据扫描、Range 206 流式音频、歌词解析与断点状态服务
├── ui/
│   ├── index.html     # 主功放控制台界面
│   ├── style.css      # 70s 胡桃木 + 拉丝黑金属工业风样式
│   ├── app.js         # 播放控制、Web Audio 真实 VU 表与 3 段 EQ 引擎
│   └── mini.html      # 顶部菜单栏复古黑胶迷你 Popover 面板
└── macos/
    ├── main.swift     # macOS 原生 Swift 外壳（菜单栏、快捷键拦截、媒体键、原生选文件夹）
    └── build.sh       # 矢量复古图标生成与 .app 一键编译打包脚本
```

---

## License

[MIT](LICENSE)
