// Celestin Hands Off as an app for Windows, Mac and Linux: Celestin in its own window, its bar floating over everything,
// and its hands on this computer (the same helper the site talks to), with nothing else to install or keep open
const { app, BrowserWindow, Tray, Menu, shell, session, desktopCapturer, globalShortcut, nativeImage, screen, systemPreferences, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path"), fs = require("node:fs");
const SITE = "https://celestin.pages.dev", HOME = process.env.CELESTIN_SITE || SITE;
const hands = app.isPackaged ? path.join(process.resourcesPath, "hands", "tools") : path.join(__dirname, "hands", "tools");
let win = null, tray = null, helper = null, quitting = false;
if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => open());
function startHelper() {
	const own = path.join(app.getPath("userData"), "hands");
	fs.mkdirSync(own, { recursive: true });
	helper = spawn(process.execPath, [path.join(hands, "connector.mjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", CELESTIN_OWN: own, CELESTIN_NO_TRAY: "1" }, stdio: "ignore", windowsHide: true });
	const t0 = Date.now();
	// (turned off from the page: it stays off until the app is opened again; anything else: it comes back)
	helper.on("exit", (c) => { helper = null; if (!quitting && c !== 0 && Date.now() - t0 > 2000) setTimeout(startHelper, 2000); });
	return own;
}
const code = (own) => { try { return fs.readFileSync(path.join(own, ".connector-code"), "utf8").trim(); } catch { return ""; } };
async function open(hash) {
	if (win && !win.isDestroyed()) { win.show(); win.focus(); return; }
	win = new BrowserWindow({ width: 1180, height: 800, minWidth: 360, minHeight: 480, title: "Celestin", backgroundColor: "#0d0c14", icon: path.join(hands, "..", "icons", "icon-512.png"), autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, "preload.js"), backgroundThrottling: false } });
	// (closing the window leaves its bar and its hands on: the icon beside the clock turns it off)
	win.on("close", (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
	win.webContents.setWindowOpenHandler(({ url, frameName }) => {
		if (url === "about:blank" && frameName === "celestin-bar") {
			const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea, w = 460, h = 64;
			return { action: "allow", overrideBrowserWindowOptions: { width: w, height: h, x: Math.round(a.x + (a.width - w) / 2), y: a.y + a.height - h - 8, frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: true, backgroundColor: "#0d0c14", title: "Celestin", webPreferences: { preload: undefined, backgroundThrottling: false } } };
		}
		if (/^https:\/\//.test(url)) shell.openExternal(url);
		return { action: "deny" };
	});
	win.webContents.on("did-create-window", (w, d) => { if (d.frameName !== "celestin-bar") return; w.setAlwaysOnTop(true, "screen-saver"); w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); w.webContents.insertCSS("#bar{-webkit-app-region:drag}#bar button,input{-webkit-app-region:no-drag}"); });
	// (the app shows Celestin and nothing else: any other page opens in their own browser)
	win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(HOME)) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
	await win.loadURL(HOME + "/" + (hash || "#app")).catch(() => {});
}
app.whenReady().then(async () => {
	const own = startHelper(), ours = (u) => { try { return new URL(u).origin === new URL(HOME).origin; } catch { return false; } };
	session.defaultSession.setPermissionRequestHandler((wc, what, ok, d) => ok(ours(d.requestingUrl || wc.getURL()) && ["media", "display-capture", "notifications", "clipboard-sanitized-write", "fullscreen", "speaker-selection", "window-management", "screen-wake-lock"].includes(what)));
	session.defaultSession.setPermissionCheckHandler((wc, what, origin) => ours(origin));
	// sharing the screen: the whole screen it's on, with what the computer plays; with more than one screen, its page asks for
	// each in turn (the one it's on first), so it sees them all
	let want = 0;
	const mine = (e) => ours(e.senderFrame ? e.senderFrame.url : "");
	ipcMain.on("screens", (e) => { e.returnValue = mine(e) ? screen.getAllDisplays().length : 1; });
	ipcMain.on("pick", (e, i) => { if (mine(e)) want = Math.max(0, Number(i) || 0); e.returnValue = true; });
	session.defaultSession.setDisplayMediaRequestHandler(async (q, done) => {
		if (!ours(q.securityOrigin || (q.frame && q.frame.url))) return done({});
		try { const s = await Promise.race([desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } }), new Promise((r, no) => setTimeout(no, 12000, new Error("the system didn't answer")))]), here = String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id); const first = s.find((x) => x.display_id === here) || s[0], list = [first, ...s.filter((x) => x !== first)], at = Math.min(want, list.length - 1); want = 0; done({ video: list[at], ...(process.platform !== "linux" && q.audioRequested !== false ? { audio: "loopback" } : {}) }); } catch { done({}); }
	});
	if (process.platform === "darwin") { systemPreferences.askForMediaAccess("microphone").catch(() => {}); systemPreferences.isTrustedAccessibilityClient(true); }
	const pic = nativeImage.createFromPath(path.join(hands, "..", "icons", "icon-192.png")).resize({ width: process.platform === "darwin" ? 18 : 24 });
	try {
		tray = new Tray(pic);
		tray.setToolTip("Celestin Hands Off");
		const js = (c) => win && !win.isDestroyed() && win.webContents.executeJavaScript(c, true).catch(() => {});
		const menu = () => tray.setContextMenu(Menu.buildFromTemplate([
			{ label: "Open Celestin", click: () => open() },
			{ label: "Talk to it", accelerator: "CommandOrControl+Shift+Space", click: () => js("talk.toggle()") },
			{ label: "Start with this computer", type: "checkbox", checked: app.getLoginItemSettings().openAtLogin, click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked, args: ["--quiet"] }) },
			{ type: "separator" },
			{ label: "Turn off", click: () => { quitting = true; app.quit(); } },
		]));
		menu();
		tray.on("click", () => open());
		globalShortcut.register("CommandOrControl+Shift+Space", () => js("talk.toggle()"));
	} catch {}
	for (let i = 0; i < 50 && !code(own); i++) await new Promise((r) => setTimeout(r, 100));
	await open(code(own) ? "#pair=" + code(own) : "");
	if (process.argv.includes("--quiet") && win) win.hide();
	if (process.env.CELESTIN_SELFTEST) require(process.env.CELESTIN_SELFTEST)({ win, app, own, code: code(own) });
});
app.on("activate", () => open());
app.on("window-all-closed", () => {});
app.on("before-quit", () => { quitting = true; if (helper) helper.kill(); });
