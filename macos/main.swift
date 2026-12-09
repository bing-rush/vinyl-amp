import Cocoa
import WebKit
import MediaPlayer

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var serverProcess: Process?
    private var serverPort: Int = 18453
    private var keyMonitor: Any?

    // 顶部菜单栏状态项 + 复古迷你黑胶下拉 Popover
    private var statusItem: NSStatusItem!
    private var popover: NSPopover!
    private var miniWebView: WKWebView!

    private var currentTitle: String = "未播放曲目"
    private var currentArtist: String = ""
    private var currentDuration: Double = 0
    private var currentElapsed: Double = 0
    private var isPlaying: Bool = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMainMenu()
        setupStatusBarAndPopover()
        serverPort = findPreferredPort(preferred: 18453)
        startBackendServer(port: serverPort)
        setupWindow()
        setupKeyMonitor()
        setupRemoteMediaKeys()
        loadAppWhenReady(retries: 40)
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let monitor = keyMonitor {
            NSEvent.removeMonitor(monitor)
            keyMonitor = nil
        }
        webView?.evaluateJavaScript("window.__vinylAmpControl && window.__vinylAmpControl('saveState')", completionHandler: nil)
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.15))
        if let proc = serverProcess, proc.isRunning {
            proc.terminate()
        }
    }

    // 点关闭红叉或按 Command+W 时直接收进顶部菜单栏，音乐不中断
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        hideMainWindow()
        return false
    }

    private func setupStatusBarAndPopover() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let btn = statusItem.button {
            if let img = NSImage(systemSymbolName: "opticaldisc.fill", accessibilityDescription: "黑胶功放 HiFi") {
                img.isTemplate = true
                btn.image = img
            } else {
                btn.title = "♪"
            }
            btn.toolTip = "黑胶功放 HiFi · 点击展开复古迷你控台"
            btn.target = self
            btn.action = #selector(togglePopover(_:))
        }

        let miniConfig = WKWebViewConfiguration()
        miniConfig.userContentController.add(self, name: "miniAction")
        miniWebView = WKWebView(frame: NSRect(x: 0, y: 0, width: 312, height: 184), configuration: miniConfig)
        miniWebView.setValue(false, forKey: "drawsBackground")

        let vc = NSViewController()
        vc.view = miniWebView

        popover = NSPopover()
        popover.contentSize = NSSize(width: 312, height: 184)
        popover.behavior = .transient
        popover.animates = true
        popover.appearance = NSAppearance(named: .darkAqua)
        popover.contentViewController = vc
    }

    @objc private func togglePopover(_ sender: Any?) {
        guard let btn = statusItem.button else { return }
        if popover.isShown {
            popover.performClose(sender)
        } else {
            popover.show(relativeTo: btn.bounds, of: btn, preferredEdge: .minY)
            popover.contentViewController?.view.window?.makeKey()
            pushStateToMini()
        }
    }

    private func pushStateToMini() {
        let payload: [String: Any] = [
            "title": currentTitle,
            "artist": currentArtist,
            "duration": currentDuration,
            "elapsed": currentElapsed,
            "playing": isPlaying,
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let json = String(data: data, encoding: .utf8) {
            miniWebView?.evaluateJavaScript("window.__updateMini && window.__updateMini(\(json))", completionHandler: nil)
        }
        let prefix = isPlaying ? "♪ 正在播放：" : "❚❚ 已暂停："
        let line = currentArtist.isEmpty ? currentTitle : "\(currentTitle) — \(currentArtist)"
        statusItem.button?.toolTip = "\(prefix)\(line)"
    }

    private func showMainWindow() {
        popover?.performClose(nil)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func hideMainWindow() {
        window.orderOut(nil)
    }

    // 最高优先级键盘监听：确保 Command+W / Command+M 收起窗口到菜单栏，Command+Q 彻底退出
    private func setupKeyMonitor() {
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self = self else { return event }
            let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let key = event.charactersIgnoringModifiers?.lowercased() ?? ""
            if mods == [.command] && (key == "w" || key == "m") {
                self.hideMainWindow()
                return nil
            }
            if mods == [.command] && key == "q" {
                NSApp.terminate(nil)
                return nil
            }
            return event
        }
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(NSMenuItem(title: "退出 黑胶功放 HiFi", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        appMenuItem.submenu = appMenu

        // 编辑菜单：确保搜索框与收歌输入框支持 Command+C/V/X/A
        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(NSMenuItem(title: "撤销", action: Selector(("undo:")), keyEquivalent: "z"))
        editMenu.addItem(NSMenuItem(title: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        editMenu.addItem(NSMenuItem(title: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        editMenu.addItem(NSMenuItem(title: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        editMenu.addItem(NSMenuItem(title: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    private func setupWindow() {
        let contentRect = NSRect(x: 0, y: 0, width: 1180, height: 760)
        window = NSWindow(
            contentRect: contentRect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "黑胶功放 HiFi · VA-70"
        window.minSize = NSSize(width: 960, height: 640)
        window.center()
        window.delegate = self
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(calibratedRed: 0.08, green: 0.085, blue: 0.095, alpha: 1.0)
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false

        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "nowPlaying")
        config.userContentController.add(self, name: "pickFolder")
        config.mediaTypesRequiringUserActionForPlayback = []
        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.setValue(false, forKey: "drawsBackground")

        window.contentView?.addSubview(webView)
        showMainWindow()
    }

    private func findPreferredPort(preferred: Int) -> Int {
        func tryPort(_ p: UInt16) -> Int? {
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_addr.s_addr = inet_addr("127.0.0.1")
            addr.sin_port = p.bigEndian

            let sock = socket(AF_INET, SOCK_STREAM, 0)
            if sock < 0 { return nil }
            defer { close(sock) }

            var reuse: Int32 = 1
            setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

            let bindRes = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.bind(sock, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if bindRes != 0 { return nil }

            var boundAddr = sockaddr_in()
            var len = socklen_t(MemoryLayout<sockaddr_in>.size)
            _ = withUnsafeMutablePointer(to: &boundAddr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    getsockname(sock, $0, &len)
                }
            }
            return Int(UInt16(bigEndian: boundAddr.sin_port))
        }
        return tryPort(UInt16(preferred)) ?? tryPort(0) ?? preferred
    }

    private func startBackendServer(port: Int) {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let radarPy = "\(home)/.gemini/config/plugins/music-radar/.venv/bin/python"
        let pyExec = FileManager.default.fileExists(atPath: radarPy) ? radarPy : "/usr/bin/python3"
        let serverScript = "\(home)/.local/share/vinyl-amp/server.py"

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: pyExec)
        proc.arguments = [serverScript, "--port", "\(port)"]
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            serverProcess = proc
        } catch {
            NSLog("Failed to launch VinylAmp backend: \(error)")
        }
    }

    private func loadAppWhenReady(retries: Int) {
        guard let url = URL(string: "http://127.0.0.1:\(serverPort)/api/health") else { return }
        let task = URLSession.shared.dataTask(with: url) { [weak self] _, response, _ in
            guard let self = self else { return }
            if let http = response as? HTTPURLResponse, http.statusCode == 200 {
                DispatchQueue.main.async {
                    if let pageURL = URL(string: "http://127.0.0.1:\(self.serverPort)/") {
                        self.webView.load(URLRequest(url: pageURL))
                    }
                    if let miniURL = URL(string: "http://127.0.0.1:\(self.serverPort)/mini.html") {
                        self.miniWebView.load(URLRequest(url: miniURL))
                    }
                }
            } else if retries > 0 {
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.15) {
                    self.loadAppWhenReady(retries: retries - 1)
                }
            }
        }
        task.resume()
    }

    private func setupRemoteMediaKeys() {
        let center = MPRemoteCommandCenter.shared()
        center.togglePlayPauseCommand.isEnabled = true
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            self?.evalControl("toggle")
            return .success
        }
        center.playCommand.isEnabled = true
        center.playCommand.addTarget { [weak self] _ in
            self?.evalControl("play")
            return .success
        }
        center.pauseCommand.isEnabled = true
        center.pauseCommand.addTarget { [weak self] _ in
            self?.evalControl("pause")
            return .success
        }
        center.nextTrackCommand.isEnabled = true
        center.nextTrackCommand.addTarget { [weak self] _ in
            self?.evalControl("next")
            return .success
        }
        center.previousTrackCommand.isEnabled = true
        center.previousTrackCommand.addTarget { [weak self] _ in
            self?.evalControl("prev")
            return .success
        }
    }

    private func evalControl(_ cmd: String) {
        DispatchQueue.main.async {
            self.webView?.evaluateJavaScript("window.__vinylAmpControl && window.__vinylAmpControl('\(cmd)')", completionHandler: nil)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "miniAction", let body = message.body as? [String: Any], let action = body["action"] as? String {
            DispatchQueue.main.async {
                switch action {
                case "prev", "toggle", "next":
                    self.evalControl(action)
                case "openMain":
                    self.showMainWindow()
                case "quit":
                    NSApp.terminate(nil)
                default:
                    break
                }
            }
            return
        }

        if message.name == "pickFolder" {
            DispatchQueue.main.async {
                let panel = NSOpenPanel()
                panel.title = "选择要挂载到黑胶功放的音乐文件夹"
                panel.prompt = "挂载文件夹"
                panel.canChooseFiles = false
                panel.canChooseDirectories = true
                panel.allowsMultipleSelection = true
                panel.beginSheetModal(for: self.window) { resp in
                    guard resp == .OK else { return }
                    let paths = panel.urls.map { $0.path }
                    if let data = try? JSONSerialization.data(withJSONObject: paths),
                       let jsonStr = String(data: data, encoding: .utf8) {
                        self.webView?.evaluateJavaScript("window.__onFolderPicked && window.__onFolderPicked(\(jsonStr))", completionHandler: nil)
                    }
                }
            }
            return
        }

        guard message.name == "nowPlaying", let body = message.body as? [String: Any] else { return }
        currentTitle = (body["title"] as? String) ?? "黑胶功放 HiFi"
        currentArtist = (body["artist"] as? String) ?? ""
        currentDuration = (body["duration"] as? Double) ?? 0
        currentElapsed = (body["elapsed"] as? Double) ?? 0
        isPlaying = (body["playing"] as? Bool) ?? false

        DispatchQueue.main.async {
            self.pushStateToMini()
        }

        var info: [String: Any] = [:]
        info[MPMediaItemPropertyTitle] = currentTitle
        info[MPMediaItemPropertyArtist] = currentArtist
        info[MPMediaItemPropertyAlbumTitle] = (body["album"] as? String) ?? ""
        if currentDuration > 0 {
            info[MPMediaItemPropertyPlaybackDuration] = currentDuration
        }
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = currentElapsed
        info[MPNowPlayingInfoPropertyPlaybackRate] = isPlaying ? 1.0 : 0.0
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = isPlaying ? .playing : .paused
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
