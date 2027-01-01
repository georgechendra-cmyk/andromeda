// Celestin Hands Off, on this computer: its hands and eyes here, and the apps on it, for Celestin in your browser.
//
// Any MCP server (the same ones Claude Desktop uses: Blender, Figma, Unity, your files, GitHub, a database...) runs here,
// and Celestin talks to it over http://127.0.0.1:8765. Servers come from connections.json beside this file and, if you
// use Claude Desktop, from its own config, so whatever you've set up for Claude works in Celestin too.
//
//   double-click "HANDS OFF.vbs"        (no window: a small Celestin icon beside the clock says it's on; or: node tools/connector.mjs)
//
// connections.json looks like Claude Desktop's:
//   { "mcpServers": { "blender": { "command": "uvx", "args": ["blender-mcp"] },
//                     "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:/Users/me/Documents"] },
//                     "some-online-one": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ..." } } } }
//
// Only Celestin can use it: it listens on this computer alone, answers only Celestin's own pages, and wants the
// pairing code it makes (its icon's Open Celestin pairs the browser by itself).
import http from "node:http";
import { spawn, execFile } from "node:child_process";
import vm from "node:vm";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, appendFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { randomBytes, createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { homedir, tmpdir, hostname, loadavg, cpus } from "node:os";
import { join, dirname, resolve, extname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ANDROMEDA_CONNECTOR_PORT || 8765);
const ORIGINS = [/^https:\/\/([a-z0-9-]+\.)?celestin\.pages\.dev$/, /^https:\/\/georgechendra-cmyk\.github\.io$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, /^null$/, ...(process.env.ANDROMEDA_ORIGINS || "").split(",").filter(Boolean).map((o) => new RegExp("^" + o.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$"))];

// the pairing code: made once, kept beside this file
// (an installed app keeps its own files in the user's folder, since the app's own can't be written to)
const OWN = process.env.CELESTIN_OWN || here;
if (OWN !== here) mkdirSync(OWN, { recursive: true });
const codeFile = join(OWN, ".connector-code");
const CODE = existsSync(codeFile) ? readFileSync(codeFile, "utf8").trim() : randomBytes(9).toString("base64url");
if (!existsSync(codeFile)) writeFileSync(codeFile, CODE);

if (!existsSync(join(OWN, "connections.json"))) { try { writeFileSync(join(OWN, "connections.json"), JSON.stringify({ mcpServers: { browser: { command: "npx", args: ["-y", "@playwright/mcp@latest"] } } }) + "\n"); } catch {} }
function readJson(p) { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } }
function servers() {
	const claude = process.platform === "win32" ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
		: process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json") : join(homedir(), ".config", "Claude", "claude_desktop_config.json");
	// this computer itself, built in (connections.json can say "computer": false to leave it out)
	const own = readJson(join(OWN, "connections.json"));
	const out = own && own.computer === false ? {} : { computer: { builtin: true } };
	for (const f of [claude, join(OWN, "connections.json")]) {
		const j = readJson(f);
		for (const [name, s] of Object.entries((j && j.mcpServers) || {})) if (s && (s.command || s.url)) out[name.replace(/[^\w-]/g, "-")] = s;
	}
	return out;
}

// ---- a server on this computer: a program that speaks MCP over its stdin and stdout, one JSON message a line
const RUNNING = new Map();
function start(name, s) {
	const child = spawn(s.command, s.args || [], { env: { ...process.env, ...(s.env || {}) }, shell: process.platform === "win32", stdio: ["pipe", "pipe", "pipe"] });
	const p = { child, waiting: new Map(), buf: "" };
	child.stdout.on("data", (d) => {
		p.buf += d;
		let i;
		while ((i = p.buf.indexOf("\n")) >= 0) {
			const line = p.buf.slice(0, i).trim();
			p.buf = p.buf.slice(i + 1);
			if (!line) continue;
			let m;
			try { m = JSON.parse(line); } catch { continue; }
			if (m.id != null && !m.method && p.waiting.has(m.id)) { p.waiting.get(m.id)(m); p.waiting.delete(m.id); }
			// the server asking Celestin something (roots, sampling): not offered, said so, so it never waits forever
			else if (m.id != null && m.method) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Not supported by Celestin" } }) + "\n");
		}
	});
	child.stderr.on("data", (d) => process.stderr.write("[" + name + "] " + d));
	child.on("exit", (code) => {
		console.log("[" + name + "] stopped (" + code + ")");
		for (const done of p.waiting.values()) done({ jsonrpc: "2.0", error: { code: -32000, message: name + " stopped" } });
		RUNNING.delete(name);
	});
	child.on("error", (e) => console.log("[" + name + "] couldn't start: " + e.message));
	RUNNING.set(name, p);
	return p;
}
function ask(name, s, msg) {
	const p = RUNNING.get(name) || start(name, s);
	if (msg.id == null) { p.child.stdin.write(JSON.stringify(msg) + "\n"); return Promise.resolve(null); }
	return new Promise((resolve) => {
		const t = setTimeout(() => { p.waiting.delete(msg.id); resolve({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: name + " took too long to answer" } }); }, 300000);
		p.waiting.set(msg.id, (m) => { clearTimeout(t); resolve(m); });
		p.child.stdin.write(JSON.stringify(msg) + "\n");
	});
}
// ---- an online server: passed straight through (from here there's no browser in the way)
async function relay(s, req, body) {
	const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(s.headers || {}) };
	for (const h of ["mcp-session-id", "mcp-protocol-version"]) if (req.headers[h]) headers[h] = req.headers[h];
	const r = await fetch(s.url, { method: "POST", headers, body });
	return { status: r.status, type: r.headers.get("content-type") || "application/json", session: r.headers.get("mcp-session-id"), text: await r.text() };
}

// (one thing going wrong never turns it off: said in its window, and it carries on)
const oops = (e) => { if (e && e.code === "EADDRINUSE" && e.syscall === "listen") { console.log("\n  Celestin Hands Off is already on.\n"); if (process.argv.includes("--open")) openCelestin(); setTimeout(() => process.exit(0), 300); return; } console.log("  (something went wrong, and it carries on: " + String((e && e.message) || e).slice(0, 200) + ")"); };
process.on("uncaughtException", oops);
process.on("unhandledRejection", oops);
http.createServer(async (req, res) => {
	const origin = req.headers.origin || "";
	const allowed = !origin || ORIGINS.some((re) => re.test(origin));
	const cors = allowed && origin ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Headers": "authorization, content-type, accept, mcp-session-id, mcp-protocol-version", "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS", "Access-Control-Expose-Headers": "mcp-session-id", "Access-Control-Allow-Private-Network": "true" } : {};
	const send = (status, obj, extra = {}) => { res.writeHead(status, { "Content-Type": "application/json", ...cors, ...extra }); res.end(obj == null ? "" : JSON.stringify(obj)); };
	if (req.method === "OPTIONS") { res.writeHead(allowed ? 204 : 403, cors); return res.end(); }
	if (!allowed) return send(403, { error: "Only Celestin can use this." });
	const u0 = new URL(req.url, "http://x");
	if (u0.pathname === "/vault" || u0.pathname.startsWith("/vault/")) return vaultRoute(req, res, u0);
	if ((req.headers.authorization || "") !== "Bearer " + CODE) return send(401, { error: "Wrong pairing code. Open Celestin from its icon beside the clock to pair this browser." });
	const url = new URL(req.url, "http://x");
	if (url.pathname === "/far") return farRoute(req, send);
	// (turned off from the page: the answer goes out first)
	if (url.pathname === "/off" && req.method === "POST") { send(200, { off: true }); setTimeout(() => process.exit(0), 200); return; }
	const all = servers();
	if (req.method === "GET" && url.pathname === "/servers") return send(200, { servers: Object.entries(all).map(([name, s]) => ({ name, url: "http://127.0.0.1:" + PORT + "/" + name + "/mcp", kind: s.url ? "online" : "local" })) });
	const m = url.pathname.match(/^\/([\w-]+)\/mcp$/);
	const s = m && all[m[1]];
	if (!s) return send(404, { error: "No server by that name. Add it to connections.json." });
	if (req.method === "DELETE") return send(204, null);
	if (req.method !== "POST") return send(405, { error: "POST MCP messages here." });
	let body = "";
	for await (const chunk of req) body += chunk;
	try {
		if (s.builtin) {
			const msgs = JSON.parse(body), list = Array.isArray(msgs) ? msgs : [msgs];
			// (Stop pressed on the page, or the tab closed: the page hangs up, and the mouse and keyboard stop with it)
			const line = { gone: false };
			res.on("close", () => { if (!res.writableEnded) line.gone = true; });
			const answers = (await ASKER.run(line, () => Promise.all(list.map(computer)))).filter(Boolean);
			if (!answers.length) return send(202, null);
			return send(200, Array.isArray(msgs) ? answers : answers[0], { "mcp-session-id": "local-computer" });
		}
		if (s.url) {
			const r = await relay(s, req, body);
			res.writeHead(r.status, { "Content-Type": r.type, ...cors, ...(r.session ? { "mcp-session-id": r.session } : {}) });
			return res.end(r.text);
		}
		const msgs = JSON.parse(body);
		const list = Array.isArray(msgs) ? msgs : [msgs];
		const answers = (await Promise.all(list.map((x) => ask(m[1], s, x)))).filter(Boolean);
		if (!answers.length) return send(202, null);
		return send(200, Array.isArray(msgs) ? answers : answers[0], { "mcp-session-id": "local-" + m[1] });
	} catch (e) {
		return send(500, { jsonrpc: "2.0", error: { code: -32603, message: String(e.message || e) } });
	}
}).listen(PORT, "127.0.0.1", () => {
	console.log("\n  Celestin Hands Off is on.  Pairing code: " + CODE + "\n  Apps: " + Object.keys(servers()).join(", ") + "\n");
	// (ready before it's first needed, so the first click doesn't wait for it; and its icon beside the clock)
	if (WIN && !process.env.CELESTIN_HANDS_DRY && !process.env.CELESTIN_NO_TRAY) hand("tray " + b64(join(here, "..", "icons", "icon-192.png")) + " " + (existsSync(BOOT_LINK) ? 1 : 0)).catch(() => {});
	if (process.argv.includes("--open")) openCelestin();
});
// Celestin in the browser, already paired with this computer (the part after # never leaves the browser)
function openCelestin() { const u = "https://celestin.pages.dev/#pair=" + CODE; spawn(WIN ? "rundll32" : process.platform === "darwin" ? "open" : "xdg-open", WIN ? ["url.dll,FileProtocolHandler", u] : [u], { detached: true, stdio: "ignore", windowsHide: true }).unref(); }
// on by itself when the computer starts: a shortcut in the user's own Startup folder, which they can see and delete
const BOOT_LINK = join(process.env.APPDATA || homedir(), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Celestin Hands Off.lnk");
async function startWithWindows(on) {
	if (!on) { try { unlinkSync(BOOT_LINK); } catch {} return; }
	const q = (x) => "'" + String(x).replace(/'/g, "''") + "'", vbs = join(here, "..", "HANDS OFF.vbs");
	await new Promise((done) => { const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$s=(New-Object -ComObject WScript.Shell).CreateShortcut(" + q(BOOT_LINK) + ");$s.TargetPath='wscript.exe';$s.Arguments=" + q('"' + vbs + '" quiet') + ";$s.WorkingDirectory=" + q(join(here, "..")) + ";$s.Save()"], { windowsHide: true }); c.on("close", done); c.on("error", done); });
}

// ------------------------------------------------------------------ this computer itself
// What an engineer at this computer does: run commands and programs (and keep long ones going in the background), read,
// write and edit files, find and search them, open things, and look at the screen. Celestin asks the user before
// anything that changes something, showing exactly what (the command, the file and the change).
const HOME = homedir(), WIN = process.platform === "win32";
const SKIP = /^(node_modules|\.git|\.gradle|build|dist|target|__pycache__|\.venv|venv|\.next|\.cache|AppData|\.celestin)$/;
const IMAGE = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp" };
const at = (p, cwd) => resolve(cwd ? resolve(HOME, cwd) : HOME, String(p || "."));
// (who asked for what's being done now: gone once they hang up)
const ASKER = new AsyncLocalStorage();
const S = (description) => ({ type: "string", description }), N = (description) => ({ type: "number", description });
const COMPUTER = [
	["run_command", "Run a command on the user's computer and wait for it to finish (" + (WIN ? "PowerShell" : "bash") + "). Returns everything it printed and its exit code. Anything that keeps running (a server, a watcher, a game) goes in start_command instead.", { command: S("the command"), cwd: S("the folder to run it in (default: the user's home folder)"), timeout_seconds: N("how long to wait, default 300, at most 3600") }, ["command"]],
	["start_command", "Start a long-running command in the background (a dev server, a long build, a game server). Returns a job id; read_job shows its output, send_input types into it.", { command: S("the command"), cwd: S("the folder to run it in") }, ["command"]],
	["read_job", "What a background job has printed since you last looked, and whether it's still running. wait_for waits (up to timeout_seconds) until a line matching it appears or the job ends, so you can wait for exactly what proves something happened (like: Done \\(|listening on|ERROR) instead of guessing a time; match keeps only the lines matching it (a big log, filtered).", { id: S("the job id"), wait_for: S("a regular expression to wait for in its new output"), timeout_seconds: N("how long to wait for it, default 60, at most 600"), match: S("only return the lines matching this regular expression") }, ["id"]],
	["send_input", "Type a line into a running background job, as if typed into its console and Enter pressed (a command into a game server or a REPL, an answer to a prompt it's waiting on). Returns what it printed after; wait_for waits for the reply you expect.", { id: S("the job id"), text: S("what to type"), enter: { type: "boolean", description: "press Enter after it (default true)" }, wait_for: S("a regular expression to wait for in what it prints next"), timeout_seconds: N("how long to wait, default 3 (60 with wait_for), at most 600"), match: S("only return the lines matching this regular expression") }, ["id", "text"]],
	["stop_job", "Stop a background job (and everything it started).", { id: S("the job id") }, ["id"]],
	["read_file", "Read a text file, with line numbers (or look at an image file)." + (existsSync(join(here, "..", "CELESTIN.md")) ? " Celestin's own code is in " + resolve(here, "..") + ": to change Celestin itself, start with its CELESTIN.md." : ""), { path: S("the file (absolute, or from the user's home folder)"), offset: N("the first line, from 1"), limit: N("how many lines, default 2000") }, ["path"]],
	["write_file", "Create a file or replace all of it (the folders are made as needed).", { path: S("the file"), content: S("everything that goes in it"), show: { type: "boolean", description: "write it in front of them: their code editor (VS Code) opens on it and the code appears as it's written. Use it when they're there watching you build" } }, ["path", "content"]],
	["edit_file", "Change part of a file: old_text (exactly as it is in the file, appearing once unless replace_all) becomes new_text.", { path: S("the file"), old_text: S("the exact text to replace"), new_text: S("what it becomes"), replace_all: { type: "boolean", description: "replace every copy" } }, ["path", "old_text", "new_text"]],
	["changes", "What Celestin has changed in files on this computer (with write_file and edit_file), newest first, each with an id: every one can be undone.", { path: S("only changes under this folder or file"), limit: N("how many, default 40") }, []],
	["undo_changes", "Put files back exactly as they were before changes made with write_file or edit_file: the given change ids, every change since a change id (that one included), or the last N. A file that didn't exist before is removed. Undoing is kept too, so it can be undone the same way.", { ids: S("change ids, separated by commas"), since: S("a change id: it and everything after it"), last: N("the last this many changes"), path: S("with last: only changes under this folder or file") }, []],
	["list_files", "List the files under a folder, optionally only those matching a pattern like **/*.java.", { path: S("the folder"), pattern: S("a glob pattern") }, ["path"]],
	["search_files", "Search the files under a folder for a regular expression (like grep). Returns the matching lines with where they are.", { path: S("the folder (or one file)"), regex: S("the regular expression"), pattern: S("only files matching this glob, like *.ts") }, ["path", "regex"]],
	["open", "Open a file, folder or web link in its usual app on the user's computer. Never their camera, OBS or stream, photos or screenshots unless user_named.", { target: S("the path or link"), user_named: { type: "boolean", description: "true only when the user's own words named the camera, OBS, photos or screenshots this opens" } }, ["target"]],
	["screenshot", "See the user's whole screen right now, as a picture whose pixels are what act's x and y mean. frames (2 to 8) watches it move: that many pictures, every_ms apart (a game, a video, a match: what changed between them). For something small, give x, y, w, h (a part of the last picture, in its pixels) to see just that part enlarged: act's x and y are then pixels in the enlarged one, so the aim is exact. Their camera, stream and photos windows are blacked out unless user_named.", { x: N("left edge of the part to enlarge"), y: N("its top edge"), w: N("its width"), h: N("its height"), user_named: { type: "boolean", description: "true only when the user's own words named their camera, stream, photos or screenshots" }, frames: N("2 to 8 pictures, to see movement"), every_ms: N("time between them, 100 to 3000 ms") }, []],
	["recall_screen", "Celestin's memory of what it has seen on this screen: every screenshot it took, kept on this computer only (the newest 500). Find what was there by the window's title or app (query) and/or about how long ago (minutes_ago), up to 4 pictures. Use it instead of opening something again: to draw or describe someone or something that was on screen (never open their camera for that), remember a number, pick up where a job was. forget: true deletes all of it, when the user asks.", { query: S("words in the window's title or app, like twitch"), minutes_ago: N("about how long ago"), forget: { type: "boolean", description: "delete everything it remembers seeing" } }, []],
	["windows", "The windows open on the user's computer right now: each one's title and app, and which one is in front. To work in one, give its title (or part of it) as act's window.", {}, []],
	["act", "Use the mouse and keyboard on the user's computer, the way a person does: for any desktop app or game (Roblox, Minecraft, a program that has no website), or anything the browse tools can't reach. Look first with screenshot: x and y are pixels in the last screenshot. Steps run in order, each {do, ...}: click {name} presses the control with that name in the front window (a button, menu item, tab, link or setting, found through Windows' accessibility, so it can't miss: use it whenever the thing has a name; nth picks among several), or click {x, y, button: left|right|middle, count: 2 for a double click} at a spot; find {name} lists the controls named like that and where they are; expect {name, ms} waits until something with that name is there (the page, window, menu or setting asked for) and says so if it isn't: end with it, so it's proven it got where the user asked; move {x, y}; drag {x, y, to_x, to_y}; draw {svg, x, y, to_x, to_y} draws any picture with the mouse in an app or game: write it as an SVG of outlines (paths, lines, circles; no fills), and x, y to to_x, to_y is the canvas it's fitted into (pick a colour or brush with a click first, one draw for each colour); or strokes: [[x,y,x,y,...], ...] in screenshot pixels; look {dx, dy, ms} turns a game's camera by moving the mouse that far (dx right, dy down), over ms; scroll {x, y, amount: notches, + down, - up}; type {text}; press {key} taps a key or combo (enter, esc, space, tab, ctrl+s, alt+tab, f5); hold {key, ms} holds keys down for that long (w for 2000 ms walks forward in most games; w+shift runs; w+a goes diagonally); down {key} / up {key} keep a key or mouse_left / mouse_right held across the steps that follow (hold mouse_left to mine in Minecraft while you look); wait {ms}. Everything held is let go at the end. It brings window to the front first when given, and returns a screenshot of how it ended: look at it before the next move. While it works, Celestin's own cursor (purple, marked Celestin) moves to each spot and a bar at the bottom of their screen says what it's doing, with an X that stops it at once; the user's own pointer stays theirs (after a click it's put back where they left it). Before clicking a spot it checks what's there. It never opens or clicks their camera, OBS or stream, photos or screenshots unless user_named. After acting, check the screenshot shows exactly what was asked (the right page, the setting changed); if not, fix it before saying it's done. Never buy anything, type a password or card, or accept terms with it.", { steps: { type: "array", description: "what to do, in order", items: { type: "object", properties: { do: { type: "string", enum: ["click", "find", "expect", "move", "drag", "draw", "look", "scroll", "type", "press", "hold", "down", "up", "wait"] }, name: S("click, find or expect: the control's name as it shows (Settings, Save, Wi-Fi)"), nth: N("which of several matches (1 is the best match)"), x: N("from the left of the last screenshot, in its pixels"), y: N("from the top of the last screenshot, in its pixels"), to_x: N("where a drag ends"), to_y: N("where a drag ends"), dx: N("look: how far right (negative: left)"), dy: N("look: how far down (negative: up)"), button: S("left, right or middle"), count: N("clicks (2: a double click)"), amount: N("scroll notches"), svg: S("draw: the picture as SVG"), strokes: { type: "array", description: "draw: lines as [x,y,x,y,...]", items: { type: "array", items: { type: "number" } } }, text: S("what to type"), key: S("a key or keys joined by +, like w, space, ctrl+c, w+shift, mouse_left"), ms: N("how long, in milliseconds") }, required: ["do"] } }, window: S("part of the title of the window to do it in (from windows), brought to the front first"), what: S("what this does, in a few words, as the user will see it on Celestin's bar (like: walk to the tree and mine it)"), user_named: { type: "boolean", description: "true only when the user's own words named the camera, OBS or stream app, photos or screenshots this needs" } }, ["what"]],
	["browse_open", "Open a website in Celestin's own browser window on the user's computer (they can see it; sites they've signed in to there stay signed in). Returns the page's words and its links, buttons and fields, numbered.", { url: S("the address") }, ["url"]],
	["browse_read", "Read the open page again (after it changed), with its controls numbered.", {}, []],
	["browse_click", "Click a link or button on the open page by its number (from browse_open or browse_read). Returns the page after.", { n: N("its number"), what: S("what it is, in a few words, as the user will see it when asked (like: the Post button)") }, ["n", "what"]],
	["browse_type", "Type into a field on the open page by its number, replacing what's in it (enter: true presses Enter after). Never a password: use browse_login.", { n: N("the field's number"), text: S("what to type"), what: S("what the field is, in a few words (like: the search box)"), enter: { type: "boolean", description: "press Enter after" } }, ["n", "text", "what"]],
	["browse_login", "Sign in on the open page with the login the user saved for this site in their password vault on their computer: the computer types it in itself, so you never see it, and only on the exact site it was saved for. If none is saved, ask them to add it under Plugins, then Passwords. Never ask the user for a password.", { site: S("the site, as the user will see it when asked (like: instagram.com)") }, ["site"]],
	["browse_pay", "Pay on the open payment page with a card the user saved on this computer, once they've said yes to it in the chat (Celestin asks them, with these details): this computer types the card in itself (number, expiry, security code, name), so you never see it, then presses the page's pay button. Only on the site and for the amount they agreed to: both are checked on the page first. Fill everything else on the page before (a plate or bill number, an email) and get to the step that asks for the card. Afterwards read the page: it's paid only if it says so. A code their bank sends goes to them with browse_ask. Never for moving money to a person or between accounts.", { amount: S("the amount exactly as the page shows it (like Rp15.000)"), payee: S("who gets paid, as the page names them (like: Parkir Kota Jakarta)"), site: S("the payment page's site (like: pay.parkir.go.id)"), card: S("the last 4 digits of the saved card, when they have more than one"), n: N("the pay button's number, if you know it (from browse_read)") }, ["amount", "payee", "site"]],
	["browse_look", "See the open page as a picture.", {}, []],
	["browse_upload", "Put files from the user's computer into the open page's upload: a photo or video to post on Instagram, TikTok, YouTube or X, an attachment, a CV. n is the upload button's or file field's number (from browse_read); with no n, the page's own file field is used. Only files the user asked to share there; it doesn't post anything by itself (the page's own Share or Post button does, with browse_click).", { paths: { type: "array", items: S("a file (absolute, or from the user's home folder)"), description: "the files" }, n: N("the upload button or file field's number"), what: S("what's uploaded where, in a few words, as the user will see it when asked (like: the beach photo to a new Instagram post)") }, ["paths", "what"]],
	["browse_ask", "Hand the window to the user for something only they can or should do: type a code a site sent them, a search or detail only they know, a password that isn't saved, or prove they're human. Celestin's cursor clicks into the field (n, when there is one), highlights it and waits until they press Continue or Enter. Returns the page after.", { what: S("what they need to do, in a few words (like: type the code the bank texted you)"), n: N("the field's number, if it's one field") }, ["what"]],
	["browse_teach", "Watch the user do a task once in Celestin's window, so you can do it for them after: they do it their way (open sites, click, type) and press Done, and you get every step they took in words (never a password or a card detail). Use it when they want to show you or teach you how they do something. Then save it with remember_routine.", { what: S("the task they'll show you, in a few words"), url: S("a site to open first, if they named one") }, ["what"]],
	["call_join", "Join a video call (Google Meet, Zoom, Microsoft Teams) from its link, in Celestin's browser on the user's computer, as a guest with the name given (Celestin unless they say), with no microphone or camera: it follows the call through its captions and reads its chat. Someone in the call may have to let it in. Only when the user asked for it.", { url: S("the call's full link (https://...)"), name: S("the name to join as (Celestin unless the user says)") }, ["url"]],
	["call_read", "What's been said in the call (from its captions, which can mishear) and written in its chat since you last looked, what's being said right now, and whether Celestin is still in the call.", {}, []],
	["call_say", "Write a message in the call's chat as Celestin: everyone in the call sees it. Short, and only what the user wants said there.", { text: S("the message") }, ["text"]],
	["call_leave", "Leave the call (it never ends the call for everyone).", {}, []],
];
const JOBS = new Map();
let jobN = 0;
const cap = (s, n = 60000) => (s.length > n ? s.slice(0, n / 2) + "\n… (" + (s.length - n) + " characters cut) …\n" + s.slice(-n / 2) : s);
function shell(command, cwd) {
	return spawn(WIN ? "powershell.exe" : "bash", WIN ? ["-NoProfile", "-NonInteractive", "-Command", command] : ["-lc", command], { cwd: cwd ? at(cwd) : HOME, env: process.env, windowsHide: true });
}
const kill = (child) => { try { if (WIN) spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)]); else child.kill("SIGTERM"); } catch {} };
const globRe = (g) => new RegExp("^" + String(g).replace(/\\/g, "/").replace(/[.+^${}()|[\]]/g, "\\$&").replace(/\*\*\//g, "(?:.*/)?").replace(/\*\*/g, ".*").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]") + "$", "i");
function walk(root, fn, limit = 20000) {
	let n = 0;
	const go = (dir) => {
		let items;
		try { items = readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const d of items) {
			if (n >= limit) return;
			const p = join(dir, d.name);
			if (d.isDirectory()) { if (!SKIP.test(d.name)) go(p); }
			else { n++; if (fn(p) === false) { n = limit; return; } }
		}
	};
	go(root);
}
const text = (t) => [{ type: "text", text: t }];

// ------------------------------------------------------------------ the password vault: on this computer only
// Logins are kept here encrypted (AES-256-GCM; its key in a file only this computer's user reads) and never leave this
// computer: Celestin's server, its web page and every AI model never see one. browse_login types a login into Celestin's
// browser window itself, only on the site it was saved for (a look-alike site gets nothing), and Celestin asks first.
const VDIR = join(HOME, ".celestin"), VKEY = join(VDIR, "vault.key"), VFILE = join(VDIR, "vault.json");
function vaultKey() { mkdirSync(VDIR, { recursive: true }); if (!existsSync(VKEY)) writeFileSync(VKEY, randomBytes(32).toString("base64"), { mode: 0o600 }); return Buffer.from(readFileSync(VKEY, "utf8").trim(), "base64"); }
const vaultData = () => readJson(VFILE) || {};
const vaultAll = () => vaultData().logins || [];
const cardsAll = () => vaultData().cards || [];
function vaultWrite(d) { mkdirSync(VDIR, { recursive: true }); writeFileSync(VFILE, JSON.stringify({ logins: d.logins || [], cards: d.cards || [], paid: (d.paid || []).slice(-50) }, null, 1), { mode: 0o600 }); }
function vaultSave(list) { vaultWrite({ ...vaultData(), logins: list }); }
function cardsSave(list) { vaultWrite({ ...vaultData(), cards: list }); }
// (the vault's own folder, with its key, the saved logins and cards, and the browser's sign-ins: no tool the AI uses may
// read, list, search, change, open or run anything in it)
const inVault = (p) => { const a = resolve(String(p || "")).replace(/\\/g, "/").toLowerCase(), v = VDIR.replace(/\\/g, "/").toLowerCase(); return a === v || a.startsWith(v + "/"); };
// ---- every change made to a file here, kept so it can be undone: a journal, oldest first, and each file as it was
// before, compressed. In Celestin's own folder on this PC, where no AI's file tools or commands reach
const HDIR = join(VDIR, "history"), HLOG = join(HDIR, "journal.jsonl");
function remember(p, how) {
	mkdirSync(HDIR, { recursive: true });
	const had = existsSync(p), hid = Date.now().toString(36) + randomBytes(3).toString("hex");
	if (had) writeFileSync(join(HDIR, hid + ".gz"), gzipSync(readFileSync(p)));
	appendFileSync(HLOG, JSON.stringify({ id: hid, t: Date.now(), path: p, had, how }) + "\n");
	return hid;
}
const journal = () => { try { return readFileSync(HLOG, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const underPath = (e, a) => !a.path || resolve(e.path).toLowerCase().startsWith(at(a.path).toLowerCase());
function changesList(a) {
	const all = journal().filter((e) => underPath(e, a)).reverse().slice(0, Math.max(1, Number(a.limit) || 40));
	return all.length ? all.map((e) => e.id + "  " + new Date(e.t).toLocaleString() + "  " + (e.how === "undo" ? "undone" : e.had ? "changed" : "created") + "  " + e.path).join("\n") + "\n(newest first; undo_changes puts any of them back)" : "No changes made here yet.";
}
// (newest first; undoing an earlier change of a file also takes back the later changes to that same file, so the file
// is exactly as it was before it)
function undoChanges(a) {
	const all = journal(), ids = new Set(String(a.ids || "").split(/[\s,]+/).filter(Boolean));
	let pick;
	if (ids.size) pick = all.filter((e) => ids.has(e.id));
	else if (a.since) { const i = all.findIndex((e) => e.id === String(a.since)); if (i < 0) throw new Error("No change " + a.since + ": see changes."); pick = all.slice(i); }
	else if (Number(a.last) > 0) pick = all.filter((e) => underPath(e, a)).slice(-Number(a.last));
	else throw new Error("Say which: ids, since (a change id) or last (how many).");
	if (!pick.length) throw new Error("Nothing matches: see changes.");
	const first = new Map();
	for (const e of all) if (pick.some((x) => x.path === e.path && x.t <= e.t) && !first.has(e.path)) first.set(e.path, e);
	const out = [];
	for (const [p, e] of first) {
		if (inVault(p)) continue;
		remember(p, "undo");
		if (e.had) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, gunzipSync(readFileSync(join(HDIR, e.id + ".gz")))); out.push("put back " + p); }
		else if (existsSync(p)) { unlinkSync(p); out.push("removed " + p + " (it didn't exist before)"); }
	}
	return out.join("\n") + "\n(undoing is kept too: undo these the same way to have them back)";
}
const VAULT_NO = "That's Celestin's vault on this computer (the saved passwords and cards, and its browser's sign-ins): no AI reads, lists, changes or runs anything in it.";
// a real card number (the Luhn check every card number passes), its brand, and how the AI sees it: the last 4 digits only
const luhn = (n) => { let t = 0; for (let i = 0; i < n.length; i++) { let d = +n[n.length - 1 - i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } t += d; } return n.length >= 12 && n.length <= 19 && t % 10 === 0; };
const brandOf = (n) => (/^4/.test(n) ? "Visa" : /^(5[1-5]|2[2-7])/.test(n) ? "Mastercard" : /^3[47]/.test(n) ? "Amex" : /^35/.test(n) ? "JCB" : /^(6011|65|64[4-9])/.test(n) ? "Discover" : /^62/.test(n) ? "UnionPay" : "Card");
const cardLabel = (c) => c.brand + " \u2022\u2022\u2022\u2022 " + c.last4;
const looksCard = (t) => { const d = String(t || "").replace(/[\s-]/g, ""); return /^\d{12,19}$/.test(d) && luhn(d); };
function seal(t) { const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", vaultKey(), iv), d = Buffer.concat([c.update(String(t), "utf8"), c.final()]); return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), d: d.toString("base64") }; }
function unseal(x) { const c = createDecipheriv("aes-256-gcm", vaultKey(), Buffer.from(x.iv, "base64")); c.setAuthTag(Buffer.from(x.tag, "base64")); return Buffer.concat([c.update(Buffer.from(x.d, "base64")), c.final()]).toString("utf8"); }
const hostOf = (u) => { try { return new URL(/^https?:\/\//i.test(u) ? u : "https://" + String(u).trim()).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
// a saved login fits a page only on its own site or that site's own subdomains (accounts.example.com for example.com)
const fits = (saved, host) => { const h = String(host || "").toLowerCase().replace(/^www\./, ""); return !!saved && (h === saved || h.endsWith("." + saved)); };
const escH = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function vaultPage(note) {
	const rows = vaultAll().map((x, i) => '<tr><td><b>' + escH(x.site) + '</b></td><td>' + escH(x.user) + '</td><td style="text-align:right"><form method="post" action="/vault/remove"><input type="hidden" name="code" value="' + CODE + '"><input type="hidden" name="i" value="' + i + '"><button class="q">Remove</button></form></td></tr>').join("");
	return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Passwords &amp; cards · Celestin</title><style>body{font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;max-width:620px;margin:48px auto;padding:0 16px;color:#0d0d0e;background:#f7f7f9}h1{font-size:24px;margin:0 0 6px}p.n{color:#5f6063;margin:0 0 18px}table{width:100%;border-collapse:collapse;margin:8px 0 26px;background:#fff;border-radius:12px}td{padding:10px 12px;border-bottom:1px solid #ececf0}label{display:block;font-weight:600;font-size:14px}input{font:inherit;padding:10px 12px;border:1px solid #d6d6dc;border-radius:10px;width:100%;box-sizing:border-box;margin:5px 0 14px;background:#fff}button{font:inherit;font-weight:600;padding:10px 18px;border:0;border-radius:999px;background:#0d0d0e;color:#fff;cursor:pointer}button.q{background:#ececf0;color:#0d0d0e;padding:6px 12px;font-weight:500}.ok{background:#fff;border-radius:10px;padding:10px 12px;margin:0 0 14px}</style></head><body>' +
		'<h1>Passwords &amp; cards</h1><p class="n">Kept encrypted on this computer, and only here. Celestin\'s server, its web page and every AI never see them. When your team needs to sign in, this computer types the login into Celestin\'s browser window itself, only on the site it was saved for, and Celestin asks you each time first.</p>' +
		(note ? '<div class="ok">' + escH(note) + '</div>' : '') + '<table>' + (rows || '<tr><td class="n" style="color:#5f6063">No logins saved yet.</td></tr>') + '</table>' +
		'<h2 style="font-size:17px">Add a login</h2><form method="post" action="/vault/add" autocomplete="off"><input type="hidden" name="code" value="' + CODE + '"><label>Website<input name="site" placeholder="instagram.com" required></label><label>Username or email<input name="user" required></label><label>Password<input name="pass" type="password" autocomplete="new-password" required></label><button>Save on this computer</button></form>' + cardsPart() + '</body></html>';
}
function cardsPart() {
	const rows = cardsAll().map((c, i) => '<tr><td><b>' + escH(cardLabel(c)) + '</b></td><td>' + escH(c.exp) + (c.name ? ' \u00b7 ' + escH(c.name) : '') + '</td><td style="text-align:right"><form method="post" action="/vault/cardremove"><input type="hidden" name="code" value="' + CODE + '"><input type="hidden" name="i" value="' + i + '"><button class="q">Remove</button></form></td></tr>').join("");
	const paid = (vaultData().paid || []).slice(-8).reverse().map((p) => '<tr><td>' + escH(new Date(p.at).toLocaleString()) + '</td><td>' + escH(p.amount) + ' to ' + escH(p.payee) + '</td><td>' + escH(p.host) + ' \u00b7 ' + escH(p.card) + '</td></tr>').join("");
	return '<h2 style="font-size:17px;margin-top:34px">Cards</h2><p class="n">For paying when you ask ("pay this parking bill"). Kept encrypted on this computer, and only here: Celestin\'s server and every AI only ever see a card\'s last 4 digits. Before every payment Celestin asks you, with the amount and who gets it; only when you say yes does this computer type the card into that payment page itself. If your bank sends you a code, you type it.</p>' +
		'<table>' + (rows || '<tr><td style="color:#5f6063">No cards saved yet.</td></tr>') + '</table>' +
		'<h2 style="font-size:17px">Add a card</h2><form method="post" action="/vault/card" autocomplete="off"><input type="hidden" name="code" value="' + CODE + '"><label>Card number<input name="number" inputmode="numeric" autocomplete="off" required></label><div style="display:flex;gap:12px"><label style="flex:1">Expiry (MM/YY)<input name="exp" placeholder="08/29" autocomplete="off" required></label><label style="flex:1">Security code<input name="cvc" type="password" inputmode="numeric" autocomplete="off" required></label></div><label>Name on card<input name="name" autocomplete="off"></label><button>Save card on this computer</button></form>' +
		(paid ? '<h2 style="font-size:17px;margin-top:34px">Payments Celestin pressed Pay on</h2><table>' + paid + '</table>' : '');
}
async function vaultRoute(req, res, u) {
	const html = (status, body) => { res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'" }); res.end(body); };
	let form = {};
	if (req.method === "POST") { let b = ""; for await (const c of req) { b += c; if (b.length > 1e5) break; } form = Object.fromEntries(new URLSearchParams(b)); }
	const code = req.method === "POST" ? form.code : u.searchParams.get("code");
	if (code !== CODE) return html(401, "<p style='font:15px system-ui;margin:40px'>Open Passwords from Celestin (Plugins, then Passwords), with this computer's connector running.</p>");
	if (u.pathname === "/vault/add" && req.method === "POST") {
		const site = hostOf(form.site || "");
		if (!site || !form.user || !form.pass) return html(400, vaultPage("Fill in the website, the username and the password."));
		const list = vaultAll().filter((x) => !(x.site === site && x.user === form.user));
		list.push({ site, user: String(form.user).slice(0, 200), secret: seal(String(form.pass)), at: Date.now() });
		vaultSave(list);
		return html(200, vaultPage("Saved for " + site + ", on this computer only."));
	}
	if (u.pathname === "/vault/card" && req.method === "POST") {
		const number = String(form.number || "").replace(/[\s-]/g, ""), cvc = String(form.cvc || "").trim(), m = String(form.exp || "").trim().match(/^(\d{1,2})\s*\/?\s*(\d{2}|\d{4})$/);
		if (!/^\d{12,19}$/.test(number) || !luhn(number)) return html(400, vaultPage("That card number isn't right: check it and try again."));
		if (!m || +m[1] < 1 || +m[1] > 12) return html(400, vaultPage("Write the expiry as MM/YY, like 08/29."));
		const mm = String(+m[1]).padStart(2, "0"), yy = m[2].slice(-2);
		if (new Date(2000 + +yy, +mm, 1) <= new Date()) return html(400, vaultPage("That card has expired."));
		if (!/^\d{3,4}$/.test(cvc)) return html(400, vaultPage("The security code is the 3 or 4 digits on the card."));
		const last4 = number.slice(-4), list = cardsAll().filter((c) => !(c.last4 === last4 && c.exp === mm + "/" + yy));
		list.push({ id: randomBytes(6).toString("hex"), brand: brandOf(number), last4, exp: mm + "/" + yy, name: String(form.name || "").trim().slice(0, 80), secret: seal(JSON.stringify({ number, cvc })), at: Date.now() });
		cardsSave(list);
		return html(200, vaultPage("Saved " + brandOf(number) + " \u2022\u2022\u2022\u2022 " + last4 + ", on this computer only."));
	}
	if (u.pathname === "/vault/cardremove" && req.method === "POST") { const list = cardsAll(), x = list[Number(form.i)]; if (x) { list.splice(Number(form.i), 1); cardsSave(list); } return html(200, vaultPage(x ? "Removed " + cardLabel(x) + "." : "")); }
	if (u.pathname === "/vault/remove" && req.method === "POST") { const list = vaultAll(), x = list[Number(form.i)]; if (x) { list.splice(Number(form.i), 1); vaultSave(list); } return html(200, vaultPage(x ? "Removed " + x.site + "." : "")); }
	return html(200, vaultPage(""));
}

// ------------------------------------------------------------------ websites, in a browser window on this computer
// Celestin's own browser window (Edge or Chrome, with its own profile in ~/.celestin/browser, so a site signed in to stays
// signed in): open a page, read it with its controls numbered, click, type, sign in from the vault, look at it. It's
// visible on the screen, so the user sees what their team does and types any code a site sends them themselves.
const BROWSERS = WIN ? [join(process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)", "Microsoft/Edge/Application/msedge.exe"), join(process.env.ProgramFiles || "C:/Program Files", "Microsoft/Edge/Application/msedge.exe"), join(process.env.ProgramFiles || "C:/Program Files", "Google/Chrome/Application/chrome.exe"), join(process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)", "Google/Chrome/Application/chrome.exe"), join(process.env.LOCALAPPDATA || HOME, "Google/Chrome/Application/chrome.exe")]
	: process.platform === "darwin" ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"] : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
let BR = null, CHOOSER = null;
// (each frame from another site on the open page, by its frame id: its own session with the browser)
const KIDS = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// what Celestin's window is doing: work (it's acting), paused (the user took over), hand (it's waiting for them), stop,
// idle. Kept here, so a new page shows the same; the page tells it what the user pressed (the __celSay binding)
const CEL = { state: "idle", step: "", hand: "" };
// (what they do while Celestin watches them show a task: browse_teach)
let TEACH = [];
function teachRec(r) {
	if (!r || TEACH.length >= 300) return;
	const x = { t: String(r.t || "").slice(0, 10) };
	for (const k of ["kind", "name", "value", "href", "url"]) if (r[k] != null && r[k] !== "") x[k] = String(r[k]).slice(0, k === "value" ? 300 : 200);
	if (x.value && looksCard(x.value)) x.value = "(a card detail)";
	const last = TEACH[TEACH.length - 1];
	if (last && JSON.stringify(last) === JSON.stringify(x)) return;
	if (x.t === "page" && TEACH.some((y) => y.t === "page" && y.url === x.url) && last && last.t === "page") return;
	TEACH.push(x);
}
let CEL_IDLE = null, CEL_CTX = 0, CEL_FRAME = "";
const OVERLAY = "(() => { if (window.__cel) return; const C = window.__cel = { acting: false, s: { state: 'idle', step: '', hand: '' } };" +
	" const say = (st) => { C.s.state = st; try { window.__celSay && window.__celSay(JSON.stringify({ state: st })); } catch (e) {} draw(); };" +
	" let sh = null; const mk = () => { if (sh || !document.documentElement) return; const root = document.createElement('div'); root.id = '__cel_root'; sh = root.attachShadow({ mode: 'closed' });" +
	" sh.innerHTML = '<style>.bar{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483647;display:none;align-items:center;gap:10px;padding:6px 6px 6px 14px;border-radius:999px;background:rgba(18,18,20,.93);color:#fff;font:500 13px/1.25 system-ui,-apple-system,Segoe UI,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.28);max-width:calc(100vw - 24px)}.bar.on{display:flex}.dot{width:7px;height:7px;border-radius:50%;background:#30d158;flex:none}.bar.paused .dot,.bar.hand .dot{background:#ff9f0a}.t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}button{font:inherit;border:0;border-radius:999px;padding:6px 13px;cursor:pointer;white-space:nowrap}.go{background:#fff;color:#111}.stop{background:rgba(255,255,255,.15);color:#fff}.cur{position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:transform .45s cubic-bezier(.2,.8,.2,1),opacity .3s;transform:translate(-60px,-60px);opacity:0}.cur.on{opacity:1}.cur svg{display:block;filter:drop-shadow(0 2px 4px rgba(0,0,0,.35))}.cur b{position:absolute;left:17px;top:19px;padding:2px 7px;border-radius:6px;background:#111;color:#fff;font:600 11px system-ui,sans-serif;white-space:nowrap}.ring{position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #0a84ff;border-radius:8px;box-shadow:0 0 0 5px rgba(10,132,255,.22);display:none}.tip{position:fixed;z-index:2147483647;pointer-events:none;padding:7px 11px;border-radius:9px;background:#0a84ff;color:#fff;font:500 12.5px/1.35 system-ui,sans-serif;display:none;max-width:300px}</style>' +" +
	" '<div class=\"bar\" role=\"status\"><i class=\"dot\"></i><span class=\"t\"></span><button class=\"go\" hidden>Continue</button><button class=\"stop\">Stop</button></div><div class=\"cur\"><svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\"><path d=\"M4 2l16 9.5-7 1.6L9.6 20z\" fill=\"#111\" stroke=\"#fff\" stroke-width=\"1.6\" stroke-linejoin=\"round\"/></svg><b>Celestin</b></div><div class=\"ring\"></div><div class=\"tip\"></div>';" +
	" document.documentElement.appendChild(root); sh.querySelector('.stop').onclick = () => say('stop'); sh.querySelector('.go').onclick = () => { const t = C.s.state === 'teach'; C.s.hand = ''; ring(null); say(t ? 'taught' : 'work'); }; draw(); };" +
	" const draw = () => { if (!sh) return; const s = C.s, bar = sh.querySelector('.bar'), on = s.state !== 'idle' && s.state !== 'stop'; bar.className = 'bar' + (on ? ' on ' + s.state : ''); sh.querySelector('.t').textContent = s.state === 'paused' ? 'Paused: you\u2019re using this window. Continue when you\u2019re ready' : s.state === 'hand' ? 'Your turn: ' + (s.hand || 'do it here') + ', then Continue' : s.state === 'teach' ? 'Show me: ' + (s.hand || 'the task') + '. I’m watching: press Done when you’ve finished' : 'Celestin: ' + (s.step || 'working'); sh.querySelector('.go').hidden = !(s.state === 'paused' || s.state === 'hand' || s.state === 'teach'); sh.querySelector('.go').textContent = s.state === 'teach' ? 'Done' : 'Continue'; sh.querySelector('.stop').hidden = !on; if (!on) { sh.querySelector('.cur').classList.remove('on'); ring(null); } };" +
	" const ring = (r, tip) => { if (!sh) return; const g = sh.querySelector('.ring'), t = sh.querySelector('.tip'); if (!r) { g.style.display = t.style.display = 'none'; return; } Object.assign(g.style, { display: 'block', left: (r.left - 4) + 'px', top: (r.top - 4) + 'px', width: (r.width + 8) + 'px', height: (r.height + 8) + 'px' }); if (tip) { t.textContent = tip; Object.assign(t.style, { display: 'block', left: Math.max(8, r.left) + 'px', top: (r.bottom + 10) + 'px' }); } };" +
	" C.set = (s) => { mk(); Object.assign(C.s, s); draw(); return 1; };" +
	" C.move = (x, y) => { mk(); const c = sh.querySelector('.cur'); c.classList.add('on'); c.style.transform = 'translate(' + (x - 4) + 'px,' + (y - 2) + 'px)'; return 1; };" +
	" C.teach = (what) => { mk(); C.s.hand = what; say('teach'); return 1; };" +
	" const nm = (e) => String(e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].innerText) || e.getAttribute('placeholder') || e.getAttribute('title') || e.getAttribute('alt') || (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) ? '' : e.innerText) || e.getAttribute('name') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);" +
	" const kd = (e) => e.tagName === 'A' ? 'link' : e.tagName === 'BUTTON' || e.getAttribute('role') === 'button' || /^(submit|button)$/.test(e.type) ? 'button' : e.tagName === 'SELECT' ? 'list' : e.tagName === 'TEXTAREA' ? 'text box' : e.tagName === 'INPUT' ? (e.type === 'checkbox' ? 'checkbox' : e.type === 'radio' ? 'choice' : (e.type || 'text') + ' field') : (e.getAttribute('role') || 'item');" +
	" const rec = (r) => { if (C.s.state !== 'teach') return; try { window.__celSay && window.__celSay(JSON.stringify({ rec: r })); } catch (e) {} };" +
	" const ours = (ev) => ev.composedPath && ev.composedPath().some((n) => n && n.id === '__cel_root');" +
	" const secret = (e) => e.__celPw || e.type === 'password' || /pass|pwd|\\bpw\\b|passcode|kata.?sandi|sandi|otp|one-time|2fa|mfa|token|secret|ssn|iban|account.?(no|num)|routing|security.?(code|answer)|cc-|card|cvc|cvv|pin\\b/i.test((e.autocomplete || '') + ' ' + (e.name || '') + ' ' + (e.id || ''));" +
	" const val = (e) => secret(e) ? (e.type === 'password' || e.__celPw || /pass|pwd|\\bpw\\b|sandi/i.test((e.autocomplete || '') + ' ' + (e.name || '') + ' ' + (e.id || '')) ? '(their password)' : '(a private detail, not recorded)') : e.tagName === 'SELECT' ? String((e.selectedOptions && e.selectedOptions[0] || {}).text || e.value).trim().slice(0, 120) : String(e.value || '').slice(0, 300);" +
	" addEventListener('click', (ev) => { if (!ev.isTrusted || ours(ev) || C.s.state !== 'teach') return; const e = ev.target.closest && ev.target.closest('a, button, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=checkbox], input[type=checkbox], input[type=radio], input[type=submit], input[type=button]'); if (!e) return; rec({ t: 'click', kind: kd(e), name: nm(e), href: e.tagName === 'A' ? String(e.href || '').slice(0, 200) : '' }); }, true);" +
	" addEventListener('input', (ev) => { const e = ev.target; if (e && e.type === 'password') e.__celPw = true; }, true); addEventListener('focusin', (ev) => { const e = ev.target; if (e && e.type === 'password') e.__celPw = true; }, true); addEventListener('change', (ev) => { const e = ev.target; if (!ev.isTrusted || C.s.state !== 'teach' || !e || !/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) || /^(checkbox|radio|submit|button)$/.test(e.type)) return; rec({ t: 'type', kind: kd(e), name: nm(e), value: val(e) }); }, true);" +
	" addEventListener('keydown', (ev) => { const e = ev.target; if (!ev.isTrusted || C.s.state !== 'teach' || ev.key !== 'Enter' || ours(ev) || !e || e.tagName !== 'INPUT') return; rec({ t: 'type', kind: kd(e), name: nm(e), value: val(e) }); rec({ t: 'enter', kind: kd(e), name: nm(e) }); }, true);" +
	" C.hand = (sel, what) => { mk(); const e = sel && document.querySelector(sel); if (e) { const r = e.getBoundingClientRect(); ring(r, 'Your turn: ' + what); } C.s.hand = what; say('hand'); return 1; };" +
	" const human = (ev) => { if (C.acting || !ev.isTrusted) return; if (ev.type === 'keydown' && ev.key === 'Escape' && C.s.state !== 'idle' && C.s.state !== 'stop') { say('stop'); return; } if (C.s.state === 'hand' && ev.type === 'keydown' && ev.key === 'Enter') { setTimeout(() => { C.s.hand = ''; ring(null); say('work'); }, 50); return; } if (C.s.state === 'work') say('paused'); };" +
	" for (const k of ['pointerdown', 'keydown']) addEventListener(k, (ev) => { if (sh && ev.composedPath && ev.composedPath().some((n) => n && n.id === '__cel_root')) return; human(ev); }, true);" +
	" if (document.readyState === 'loading') addEventListener('DOMContentLoaded', mk); else mk(); })()";
async function br() {
	if (BR && BR.ws.readyState === 1) return BR;
	if (typeof WebSocket === "undefined") throw new Error("Using websites needs Node 22 or newer on this computer: update it from nodejs.org, then start the connector again.");
	const exe = BROWSERS.find((p) => p && existsSync(p));
	if (!exe) throw new Error("No Edge or Chrome was found on this computer.");
	const port = 9500 + Math.floor(Math.random() * 400), prof = join(HOME, ".celestin", "browser");
	mkdirSync(prof, { recursive: true });
	const proc = spawn(exe, ["--remote-debugging-port=" + port, "--remote-allow-origins=http://127.0.0.1:" + port, "--user-data-dir=" + prof, "--no-first-run", "--no-default-browser-check", "--autoplay-policy=no-user-gesture-required", "--window-size=1280,900", ...(process.env.CELESTIN_HEADLESS ? ["--headless=new"] : []), "about:blank"], { stdio: "ignore" });
	let pages = [];
	for (let i = 0; i < 80; i++) { try { pages = await (await fetch("http://127.0.0.1:" + port + "/json")).json(); if (pages.some((p) => p.type === "page")) break; } catch {} await sleep(250); }
	const page = pages.find((p) => p.type === "page");
	if (!page) throw new Error("The browser didn't start.");
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error("Couldn't reach the browser window.")); });
	const wait = new Map();
	let n = 0;
	// (the cursor and its bar live in a world of their own, "celestin": the page's own code can't see them, fake them, or
	// press Continue for the user; the page tells the connector what the user pressed through a binding only that world has)
	ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.method === "Page.fileChooserOpened" && m.params) CHOOSER = m.params; if (m.method === "Target.attachedToTarget" && m.params) { const ti = m.params.targetInfo || {}; if (ti.type === "iframe") KIDS.set(ti.targetId, { session: m.params.sessionId, url: ti.url }); } else if (m.method === "Target.detachedFromTarget" && m.params) { for (const [k, v] of KIDS) if (v.session === m.params.sessionId) KIDS.delete(k); } else if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method === "Runtime.bindingCalled" && m.params && m.params.name === "__celSay") { try { const pl = JSON.parse(m.params.payload), st = pl.state; if (pl.rec && CEL.state === "teach") teachRec(pl.rec); if (["work", "paused", "hand", "stop", "teach", "taught"].includes(st)) CEL.state = st; } catch {} } else if (m.method === "Page.frameNavigated" && !m.sessionId && m.params && m.params.frame && !m.params.frame.parentId && CEL.state === "teach") { teachRec({ t: "page", url: m.params.frame.url }); } else if (m.method === "Runtime.executionContextCreated" && m.params && m.params.context && m.params.context.name === "celestin" && m.params.context.auxData && m.params.context.auxData.frameId === CEL_FRAME) { CEL_CTX = m.params.context.id; if (CEL.state === "teach") setTimeout(() => { celSync(); celIn("window.__cel ? window.__cel.teach(" + JSON.stringify(CEL.hand) + ") : 0").catch(() => 0); }, 60); } };
	const send = (method, params = {}, sessionId) => new Promise((ok) => { const i = ++n; wait.set(i, ok); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); setTimeout(() => { if (wait.delete(i)) ok({ error: { message: method + " took too long" } }); }, 30000); });
	await send("Page.enable");
	KIDS.clear();
	await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
	CEL_FRAME = ((await send("Page.getFrameTree")).result || {}).frameTree?.frame?.id || "";
	await send("Runtime.addBinding", { name: "__celSay", executionContextName: "celestin" });
	await send("Page.addScriptToEvaluateOnNewDocument", { source: OVERLAY, worldName: "celestin" });
	await send("Runtime.enable");
	{ const w = await send("Page.createIsolatedWorld", { frameId: CEL_FRAME, worldName: "celestin" }); if (w.result) { CEL_CTX = w.result.executionContextId; await send("Runtime.evaluate", { expression: OVERLAY, contextId: CEL_CTX }); } }
	BR = { proc, ws, send };
	proc.on("exit", () => { BR = null; });
	ws.onclose = () => { BR = null; };
	return BR;
}
async function inPage(expr) {
	const b = await br(), r = await b.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
	if (r.error) throw new Error(r.error.message);
	const x = r.result || {};
	if (x.exceptionDetails) throw new Error("The page said: " + String((x.exceptionDetails.exception && x.exceptionDetails.exception.description) || x.exceptionDetails.text || "error").slice(0, 200));
	return x.result && x.result.value;
}
// the page in words, and every control on it numbered (never a password field's contents)
const SNAP = "(() => { const out = []; let n = 0; const vis = (e) => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return b.width > 2 && b.height > 2 && s.visibility !== 'hidden' && s.display !== 'none'; };" +
	" for (const e of document.querySelectorAll('[data-celestin-n]')) e.removeAttribute('data-celestin-n');" +
	" for (const e of document.querySelectorAll('a[href], button, input, textarea, select, [role=button], [role=link], [role=tab], [role=menuitem], [contenteditable=true]')) { if (e.type === 'hidden' || !vis(e)) continue; n++; e.setAttribute('data-celestin-n', n);" +
	" const pw = e.type === 'password', label = String(e.getAttribute('aria-label') || e.placeholder || (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' ? '' : e.innerText) || e.name || e.title || '').trim().replace(/\\s+/g, ' ').slice(0, 80), cc = /^cc-/.test(e.getAttribute('autocomplete') || '') || /card.?num|cardnumber|cc.?(num|exp|csc)|cvc|cvv|security.?code/i.test((e.name || '') + ' ' + (e.id || '') + ' ' + (e.placeholder || '') + ' ' + (e.getAttribute('aria-label') || '')) || /^\\d{12,19}$/.test(String(e.value || '').replace(/[\\s-]/g, '')), val = !pw && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') && e.value ? (cc ? ' = (card details: hidden, typed by the computer)' : ' = \"' + String(e.value).slice(0, 60) + '\"') : '';" +
	" out.push(n + '. ' + (e.tagName === 'A' ? 'link' : e.tagName === 'INPUT' ? (pw ? 'password field (use browse_login)' : cc ? 'card field (only browse_pay fills it)' : (e.type || 'text') + ' field') : e.tagName === 'TEXTAREA' ? 'text box' : e.tagName === 'SELECT' ? 'choice' : 'button') + (label ? ': ' + label : '') + val); if (n >= 160) break; }" +
	" return { url: location.href, title: document.title, text: (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 9000), items: out }; })()";
async function settle() { for (let i = 0; i < 40; i++) { const st = await inPage("document.readyState").catch(() => ""); if (st === "complete") break; await sleep(250); } await sleep(600); }
async function snapshot(lead) { await settle(); await celSync(); const p = await inPage(SNAP); return text((lead ? lead + "\n\n" : "") + "Page: " + p.title + " (" + p.url + ")\n\n" + p.text + "\n\nWhat's on it to use (by number):\n" + (p.items.join("\n") || "(nothing)")); }
async function clickAt(x, y) { const b = await br(); await acting(true); try { for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); } finally { await acting(false); } }
// (run in Celestin's own world on the page, never the page's)
async function celIn(expr) { if (!CEL_CTX || !BR) return 0; const r = await BR.send("Runtime.evaluate", { expression: expr, contextId: CEL_CTX, returnByValue: true }); return r.result && r.result.result ? r.result.result.value : 0; }
const celSync = () => celIn("window.__cel ? window.__cel.set(" + JSON.stringify(CEL) + ") : 0").catch(() => 0);
const acting = (on) => celIn("window.__cel ? (window.__cel.acting = " + (on ? "true" : "false") + ", 1) : 0").catch(() => 0);
// before every action: stopped means stopped; paused waits for them (ten minutes at most)
async function gate(step) {
	clearTimeout(CEL_IDLE);
	if (CEL.state === "stop") { CEL.state = "idle"; await celSync(); throw new Error("STOPPED: the user pressed Stop in Celestin's window. Stop now: don't do anything more in it, and tell them in one line what was done so far."); }
	for (let i = 0; CEL.state === "paused" && i < 1200; i++) await sleep(500);
	if (CEL.state === "paused") throw new Error("The user is still using Celestin's window (they took over ten minutes ago). Stop, and ask them what they'd like you to do.");
	if (CEL.state === "stop") return gate(step);
	CEL.state = "work"; CEL.step = String(step || "working").slice(0, 90);
	await celSync();
	// (nothing for a minute: the bar goes away, the window is theirs)
	CEL_IDLE = setTimeout(() => { if (CEL.state === "work") { CEL.state = "idle"; celSync(); } }, 60000);
}
async function glide(x, y) { await celIn("window.__cel ? window.__cel.move(" + Number(x) + "," + Number(y) + ") : 0").catch(() => 0); await sleep(480); }
async function pressEnter() { const b = await br(); await acting(true); setTimeout(() => acting(false), 400); await b.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }); await b.send("Input.dispatchKeyEvent", { type: "char", text: "\r", key: "Enter" }); await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }); }
// a control by its number: scrolled into view, its middle (and whether it's a password field)
async function controlAt(n) {
	const r = await inPage("(() => { const e = document.querySelector('[data-celestin-n=\"" + Number(n) + "\"]'); if (!e) return null; e.scrollIntoView({ block: 'center', inline: 'center' }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, pw: e.type === 'password', cc: /^cc-(number|csc)/.test(e.getAttribute('autocomplete') || '') || /card.?num|cardnumber|cc.?num|cvc|cvv|security.?code/i.test((e.name || '') + ' ' + (e.id || '') + ' ' + (e.placeholder || '') + ' ' + (e.getAttribute('aria-label') || '')) }; })()");
	if (!r) throw new Error("There's no number " + n + " on the page now: read it again with browse_read.");
	return r;
}
// focus a field (found by an expression) by clicking it, its contents selected so typing replaces them
async function focusField(expr) {
	const r0 = await inPage("(() => { const e = " + expr + "; if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()");
	if (r0) await glide(r0.x, r0.y);
	const r = await inPage("(() => { const e = " + expr + "; if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()");
	if (!r) return false;
	await clickAt(r.x, r.y);
	await inPage("(() => { const a = document.activeElement; if (a && a.select) a.select(); return 1; })()");
	return true;
}
const VIS = "((e) => { const b = e.getBoundingClientRect(); return b.width > 2 && b.height > 2 && !e.disabled; })";
const USER_SEL = "input[type=email], input[autocomplete=username], input[name*=user i], input[name*=email i], input[name*=login i], input[id*=user i], input[id*=email i], input[type=text], input:not([type])";
async function browse(name, a) {
	if (name === "browse_open") {
		let url = String(a.url || "").trim();
		if (!/^https?:\/\//i.test(url)) url = "https://" + url;
		{ let h = null; try { h = new URL(url); } catch {} if (h && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(h.hostname) && Number(h.port) === PORT) throw new Error("That's Celestin's connector on this computer itself: not a page to open."); }
		const b = await br();
		await gate("opening " + url.replace(/^https?:\/\//, "").slice(0, 60));
		await b.send("Page.navigate", { url });
		return snapshot("");
	}
	if (name === "browse_read") return snapshot("");
	if (name === "browse_upload") {
		const files = [].concat(a.paths || a.path || []).map((p) => at(p));
		if (!files.length) throw new Error("Say which file to upload.");
		for (const f of files) { if (inVault(f)) throw new Error(VAULT_NO); let ok = false; try { ok = statSync(f).isFile(); } catch {} if (!ok) throw new Error("There's no file at " + f + "."); }
		const b = await br();
		await gate("uploading " + files.map((f) => f.split(/[\\/]/).pop()).join(", ").slice(0, 70));
		const put = async (target, many) => { const r = await b.send("DOM.setFileInputFiles", { files: many ? files : files.slice(0, 1), ...target }); if (r.error) throw new Error("The page didn't take the file: " + r.error.message); };
		const field = async (expr) => { const r = await b.send("Runtime.evaluate", { expression: expr, returnByValue: false }); return r.result && r.result.result && r.result.result.objectId; };
		let how = "";
		if (a.n != null) {
			const sel = "document.querySelector('[data-celestin-n=\"" + Number(a.n) + "\"]')";
			const kind = await inPage("(() => { const e = " + sel + "; return e ? (e.tagName === 'INPUT' && e.type === 'file' ? (e.multiple ? 'many' : 'one') : 'button') : ''; })()");
			if (!kind) throw new Error("There's no number " + a.n + " on the page now: read it again with browse_read.");
			if (kind !== "button") { await put({ objectId: await field(sel) }, kind === "many"); how = "its file field"; }
			else {
				// (a button that opens the file picker: the picker is answered here, never shown)
				CHOOSER = null;
				await b.send("Page.setInterceptFileChooserDialog", { enabled: true });
				try {
					const c = await controlAt(a.n);
					await glide(c.x, c.y);
					await clickAt(c.x, c.y);
					for (let i = 0; i < 50 && !CHOOSER; i++) await sleep(100);
					if (CHOOSER) { await put({ backendNodeId: CHOOSER.backendNodeId }, CHOOSER.mode === "selectMultiple"); how = "the file picker it opened"; }
				} finally { await b.send("Page.setInterceptFileChooserDialog", { enabled: false }); }
			}
		}
		if (!how) {
			// (the page's own file field: often hidden behind a styled button; the newest one, as in a window just opened)
			const many = await inPage("(() => { const l = [...document.querySelectorAll('input[type=file]')]; const e = l[l.length - 1]; return e ? (e.multiple ? 'many' : 'one') : ''; })()");
			if (!many) throw new Error(a.n != null ? "Clicking " + a.n + " didn't open a file picker, and the page has no file field: find its upload button (browse_read) and give its number." : "This page has no file field: click its upload or create button first, then give its number.");
			await put({ objectId: await field("[...document.querySelectorAll('input[type=file]')].pop()") }, many === "many");
			how = "its file field";
		}
		await sleep(1500);
		return snapshot("Put " + files.length + " file" + (files.length === 1 ? "" : "s") + " into " + how + ".");
	}
	if (name === "browse_click") { await gate("clicking " + String(a.what || "#" + a.n)); const c = await controlAt(a.n); await glide(c.x, c.y); await clickAt(c.x, c.y); await sleep(1200); return snapshot("Clicked " + a.n + "."); }
	if (name === "browse_ask") {
		await br(); await gate("handing it to you");
		let sel = "";
		if (a.n) { const c = await controlAt(a.n); await glide(c.x, c.y); await clickAt(c.x, c.y); sel = "[data-celestin-n=\"" + Number(a.n) + "\"]"; }
		CEL.state = "hand"; CEL.hand = String(a.what || "").slice(0, 120);
		await celIn("window.__cel ? window.__cel.hand(" + JSON.stringify(sel) + "," + JSON.stringify(CEL.hand) + ") : 0");
		for (let i = 0; CEL.state === "hand" && i < 1200; i++) await sleep(500);
		if (CEL.state === "stop") return gate("");
		if (CEL.state === "hand") { CEL.state = "idle"; await celSync(); return text("They haven't finished it after ten minutes: ask them in the chat whether to go on."); }
		CEL.hand = "";
		return snapshot("They did it (" + String(a.what || "") + ") and pressed Continue.");
	}
	if (name === "browse_teach") {
		const b = await br();
		if (a.url) { let url = String(a.url).trim(); if (!/^https?:\/\//i.test(url)) url = "https://" + url; await b.send("Page.navigate", { url }); await settle(); }
		TEACH = [];
		const at = await inPage("location.href").catch(() => "");
		if (at && !/^(about|chrome|edge):/.test(at)) TEACH.push({ t: "page", url: String(at).slice(0, 200) });
		clearTimeout(CEL_IDLE);
		CEL.state = "teach"; CEL.hand = String(a.what || "the task").slice(0, 120);
		await celSync();
		await celIn("window.__cel ? window.__cel.teach(" + JSON.stringify(CEL.hand) + ") : 0");
		for (let i = 0; CEL.state === "teach" && i < 1800; i++) await sleep(500);
		const was = CEL.state, steps = TEACH.splice(0), q = (x) => "“" + x + "”";
		CEL.state = "idle"; CEL.hand = "";
		await celSync();
		const said = steps.map((x, i) => i + 1 + ". " + (x.t === "page" ? "On the page " + x.url : x.t === "click" ? "Clicked the " + x.kind + (x.name ? " " + q(x.name) : "") + (x.href ? " (" + x.href + ")" : "") : x.t === "enter" ? "Pressed Enter in the " + x.kind + (x.name ? " " + q(x.name) : "") : x.kind === "list" ? "Chose " + q(x.value || "") + " in the list" + (x.name ? " " + q(x.name) : "") : "Typed " + (/^\(their password\)|^\(a card detail\)/.test(x.value || "") ? x.value : q(x.value || "")) + " into the " + x.kind + (x.name ? " " + q(x.name) : ""))).join("\n");
		const real = steps.filter((x) => x.t !== "page");
		if (!real.length) return text(was === "stop" ? "They pressed Stop before showing anything." : was === "teach" ? "They didn't show anything in 15 minutes: ask them in the chat." : "They pressed Done without doing anything in the window: ask them what they meant to show.");
		return text((was === "stop" ? "They pressed Stop partway; what they showed before that" : was === "teach" ? "They hadn't pressed Done after 15 minutes; what they showed so far" : "They showed you how they do it (" + String(a.what || "the task") + "), step by step") + ":\n" + said + "\n\nSave it now with remember_routine: a short name for the task, when it's used, and the steps in plain words someone could follow again on a site that may have changed a little (what changes each time, like a date or a name, as a blank to ask for). Sign-ins are browse_login, never a password; paying is browse_pay after they say yes.");
	}
	if (name === "browse_type") {
		await gate("typing into " + String(a.what || "#" + a.n));
		const c = await controlAt(a.n);
		if (c.pw) throw new Error("That's a password field: use browse_login, so the password is typed by this computer and never passes through you.");
		if (c.cc) throw new Error("That's a card field: only browse_pay fills it, with a card saved on this computer, after the user says yes.");
		if (looksCard(a.text)) throw new Error("That looks like a card number: Celestin never types one itself. Use browse_pay, which types the card saved on this computer after the user says yes.");
		await glide(c.x, c.y);
		await clickAt(c.x, c.y);
		await inPage("(() => { const a = document.activeElement; if (a && a.select) a.select(); return 1; })()");
		const b = await br();
		await acting(true);
		try { await b.send("Input.insertText", { text: String(a.text ?? "") }); } finally { await acting(false); }
		if (a.enter) { await pressEnter(); await sleep(1500); }
		return snapshot("Typed into " + a.n + ".");
	}
	if (name === "browse_pay") return payHere(a);
	if (name === "browse_look") { if (await cardOnScreen()) throw new Error(CARD_SHOWN); const b = await br(), r = await b.send("Page.captureScreenshot", { format: "jpeg", quality: 70 }); if (!r.result) throw new Error("Couldn't see the page."); return [{ type: "image", data: r.result.data, mimeType: "image/jpeg" }]; }
	if (name === "browse_login") {
		await br(); await gate("signing in with your saved login");
		await settle();
		const loc = await inPage("({ host: location.hostname, proto: location.protocol })");
		if (loc.proto !== "https:" && !/^(localhost|127.0.0.1)$/.test(loc.host)) throw new Error("Logins are only filled on secure (https) pages.");
		const saved = vaultAll().filter((x) => fits(x.site, loc.host));
		if (!saved.length) return text("No login is saved for " + loc.host + ". Ask the user to add it under Plugins, then Passwords (it stays on their computer), and try again.");
		const x = saved[0];
		const userField = "(() => { const vis = " + VIS + "; const pw = [...document.querySelectorAll('input[type=password]')].find(vis); const scope = (pw && pw.form) || document; const c = [...scope.querySelectorAll(" + JSON.stringify(USER_SEL) + ")].filter(vis).filter((e) => !pw || (e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING)); return c.length ? c[c.length - 1] : null; })()";
		const pwField = "[...document.querySelectorAll('input[type=password]')].find(" + VIS + ")";
		const b = await br();
		let hasPw = await inPage("!!(" + pwField + ")");
		// the username (pages that ask for it on its own first: then Enter, and the password on the next page)
		if (await focusField(userField)) { await acting(true); try { await b.send("Input.insertText", { text: x.user }); } finally { await acting(false); } }
		if (!hasPw) {
			await pressEnter(); await sleep(2500); await settle();
			hasPw = await inPage("!!(" + pwField + ")");
			if (!hasPw) return snapshot("Filled the username saved for " + x.site + ". The page hasn't asked for the password yet: a code or a choice may be on screen, which the user can do in the browser window.");
		}
		// still the site it was saved for, and the password field is what has the focus: only then is it typed
		if (!fits(x.site, await inPage("location.hostname"))) throw new Error("The page is no longer on " + x.site + ": nothing was filled.");
		if (!(await focusField(pwField)) || !(await inPage("(document.activeElement && document.activeElement.type) === 'password'"))) throw new Error("Couldn't put the cursor in the password field, so nothing was typed.");
		await acting(true);
		try { await b.send("Input.insertText", { text: unseal(x.secret) }); } finally { await acting(false); }
		await pressEnter();
		await sleep(2500);
		return snapshot("Signed in to " + x.site + " with the login saved on this computer (typed by the computer itself: it never reached you). If the site asks for a code, the user types it in the browser window.");
	}
	return null;
}

// ------------------------------------------------------------------ paying with a saved card
// Typed in by this computer, only after the user's yes in Celestin (it asks every time, with the amount, who's paid and
// the site, even when they've let it act without asking), only on that site, only when that amount is on the page, only
// into the page's card fields (also inside a payment provider's frame), only on https. The AI gets back the page with
// card fields hidden; while the card sits on the page no picture of it is taken.
let PAY_URL = "";
const CARD_SHOWN = "Not while a card is typed on the open page (it shows on screen): read it with browse_read instead.";
async function cardOnScreen() { if (!PAY_URL || !BR) return false; try { return (await inPage("location.href")) === PAY_URL; } catch { return false; } }
// an amount as a key: its whole units and its cents ("Rp15.000" and "Rp 15.000,00" are both 15000; "$12.50" is 12.50)
function amountKeys(t) {
	const out = new Set();
	for (const m of String(t || "").match(/\d{1,3}(?:[.,\u00a0\u202f ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?/g) || []) {
		const c = m.match(/[.,](\d{1,2})$/), whole = (c ? m.slice(0, -c[0].length) : m).replace(/\D/g, "").replace(/^0+(?=\d)/, ""), cents = c ? c[1].padEnd(2, "0") : "";
		out.add(whole + (cents && cents !== "00" ? "." + cents : ""));
	}
	return out;
}
// (run inside a frame: its card fields, each marked, with where it is)
function payFieldsInPage() {
	const vis = (e) => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return b.width > 2 && b.height > 2 && s.visibility !== "hidden" && s.display !== "none" && !e.disabled && !e.readOnly; };
	const said = (e) => [e.getAttribute("autocomplete"), e.name, e.id, e.placeholder, e.getAttribute("aria-label"), e.getAttribute("data-elements-stable-field-name"), e.labels && e.labels[0] ? e.labels[0].innerText : ""].join(" ").toLowerCase();
	const KINDS = [["expMonth", /cc-exp-month|exp\w*[ _-]?month|\bmonth\b|\bbulan\b/], ["expYear", /cc-exp-year|exp\w*[ _-]?year|\byear\b|\btahun\b/], ["number", /cc-number|card[ _-]?num|cardnumber|cc[ _-]?num|nomor[ _-]?kartu|card no\b|1234 1234/], ["cvc", /cc-csc|\bcvc|\bcvv|\bcsc\b|\bcvn\b|security[ _-]?code|kode[ _-]?keamanan|card[ _-]?code/], ["exp", /cc-exp\b|expir|exp[ _-]?date|\bmm ?\/ ?yy|masa[ _-]?berlaku|kedaluwarsa|kadaluarsa|valid[ _-]?(thru|until)/], ["name", /cc-name|name[ _-]?on[ _-]?card|card[ _-]?holder|cardholder|nama[ _-]?(di|pada)[ _-]?kartu|nama[ _-]?pemegang/]];
	for (const e of document.querySelectorAll("[data-celestin-pay]")) e.removeAttribute("data-celestin-pay");
	const out = [], used = new Set();
	for (const e of document.querySelectorAll("input, select")) {
		if (e.type === "hidden" || e.type === "checkbox" || e.type === "radio" || e.type === "submit" || !vis(e)) continue;
		const s = said(e);
		for (const [k, re] of KINDS) { if (used.has(k) || !re.test(s)) continue; used.add(k); e.setAttribute("data-celestin-pay", k); out.push({ kind: k, tag: e.tagName, ph: String(e.placeholder || ""), max: e.maxLength > 0 ? e.maxLength : 0, https: location.protocol === "https:" || /^(localhost|127\.0\.0\.1)$/.test(location.hostname) }); break; }
	}
	return out;
}
// (run inside a frame: a marked field scrolled into view, and its middle)
function payFieldAt(kind) { const e = document.querySelector('[data-celestin-pay="' + kind + '"]'); if (!e) return null; e.scrollIntoView({ block: "center", inline: "center" }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }
// (run inside a frame: its pay button, the card's own form first)
function payButtonInPage() {
	const vis = (e) => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return b.width > 2 && b.height > 2 && s.visibility !== "hidden" && s.display !== "none" && !e.disabled; };
	const num = document.querySelector('[data-celestin-pay="number"]'), scope = (num && num.form) || document;
	const said = (e) => String(e.innerText || e.value || e.getAttribute("aria-label") || "").trim();
	const all = [...scope.querySelectorAll("button, input[type=submit], [role=button]")].filter(vis).filter((e) => /\b(pay|bayar|submit|confirm|konfirmasi|place order|complete|checkout|proceed|lanjut|beli|buy)\b/i.test(said(e)) && !/cancel|batal|back|kembali/i.test(said(e)));
	const e = all.find((x) => /\b(pay|bayar)\b/i.test(said(x))) || all.find((x) => x.type === "submit") || all[0];
	if (!e) return null;
	e.setAttribute("data-celestin-pay", "button");
	e.scrollIntoView({ block: "center" }); const b = e.getBoundingClientRect();
	return { x: b.left + b.width / 2, y: b.top + b.height / 2, label: said(e).slice(0, 60) };
}
// every frame on the open page (the page itself first), each with a world of Celestin's own to read and mark it in
async function payFrames() {
	const b = await br(), out = [];
	const tree = ((await b.send("Page.getFrameTree")).result || {}).frameTree;
	const walkT = (t, depth) => { if (!t || depth > 3) return; out.push({ id: t.frame.id, url: t.frame.url, parent: t.frame.parentId || "", depth }); for (const c of t.childFrames || []) walkT(c, depth + 1); };
	walkT(tree, 0);
	for (const [id, k] of KIDS) if (!out.some((f) => f.id === id)) out.push({ id, url: k.url, parent: out[0] ? out[0].id : "", depth: 1 });
	const frames = [];
	for (const f of out) {
		const kid = KIDS.get(f.id), session = kid ? kid.session : undefined;
		const w = await b.send("Page.createIsolatedWorld", { frameId: f.id, worldName: "celestin-pay" }, session);
		if (w.result && w.result.executionContextId) frames.push({ ...f, session, ctx: w.result.executionContextId });
	}
	return frames;
}
async function frameEval(f, expr) {
	const b = await br(), r = await b.send("Runtime.evaluate", { expression: expr, contextId: f.ctx, returnByValue: true, awaitPromise: true }, f.session);
	if (r.error || !r.result || r.result.exceptionDetails) return null;
	return r.result.result ? r.result.result.value : null;
}
// where a frame's own top-left is on the screen (its element's content box in the frame around it)
async function frameOffset(f, frames) {
	if (!f.parent) return { x: 0, y: 0 };
	const b = await br(), parent = frames.find((x) => x.id === f.parent), ps = parent ? parent.session : undefined;
	let own = await b.send("DOM.getFrameOwner", { frameId: f.id }, ps);
	if (!own.result) { await b.send("DOM.getDocument", { depth: 0 }, ps); own = await b.send("DOM.getFrameOwner", { frameId: f.id }, ps); }
	const id = own.result && own.result.backendNodeId;
	if (!id) throw new Error("Couldn't find where the card's frame is on the page, so nothing more was typed.");
	await b.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: id }, ps);
	const box = await b.send("DOM.getBoxModel", { backendNodeId: id }, ps), q = box.result && box.result.model && box.result.model.content;
	if (!q) throw new Error("Couldn't find where the card's frame is on the page, so nothing more was typed.");
	// (a frame inside another site's frame: that frame's place added)
	const up = parent && parent.session ? await frameOffset(parent, frames) : { x: 0, y: 0 };
	return { x: q[0] + up.x, y: q[1] + up.y };
}
// one card field: the cursor clicks it, and only when that very field has the focus is the value typed
async function payType(field, value, frames) {
	const b = await br(), f = field.f;
	if (field.tag === "SELECT") {
		const ok = await frameEval(f, "((k, v) => { const e = document.querySelector('[data-celestin-pay=\"' + k + '\"]'); if (!e) return false; const o = [...e.options].find((x) => [x.value, x.text].some((t) => String(t).trim() === v || String(+String(t).trim()) === String(+v) || String(t).trim().slice(-2) === v.slice(-2) && v.length === 2 && String(t).trim().length === 4)); if (!o) return false; e.value = o.value; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })(" + JSON.stringify(field.kind) + "," + JSON.stringify(value) + ")");
		if (!ok) throw new Error("Couldn't choose the card's " + field.kind + " on the page.");
		return;
	}
	const off = f.parent ? await frameOffset(f, frames) : { x: 0, y: 0 }, p = await frameEval(f, "(" + payFieldAt.toString() + ")(" + JSON.stringify(field.kind) + ")");
	if (!p) throw new Error("The card's " + field.kind + " field went away, so nothing more was typed.");
	const off2 = f.parent ? await frameOffset(f, frames) : off, x = off2.x + p.x, y = off2.y + p.y;
	await glide(x, y); await clickAt(x, y);
	const focused = "(document.activeElement && document.activeElement.getAttribute('data-celestin-pay') === " + JSON.stringify(field.kind) + ")";
	if (!(await frameEval(f, focused))) { await frameEval(f, "(() => { const e = document.querySelector('[data-celestin-pay=\"" + field.kind + "\"]'); if (e) e.focus(); return 1; })()"); }
	if (!(await frameEval(f, focused))) throw new Error("Couldn't put the cursor in the card's " + field.kind + " field, so nothing more was typed.");
	await frameEval(f, "(() => { const a = document.activeElement; if (a && a.select) a.select(); return 1; })()");
	await acting(true);
	try { await b.send("Input.insertText", { text: value }); } finally { await acting(false); }
}
async function payHere(a) {
	await br(); await gate("paying " + String(a.amount || "").slice(0, 30) + " with your saved card");
	await settle();
	const loc = await inPage("({ host: location.hostname, proto: location.protocol, url: location.href })"), local = /^(localhost|127\.0\.0\.1)$/.test(loc.host);
	if (loc.proto !== "https:" && !local) throw new Error("Cards are only typed on secure (https) pages: nothing was typed.");
	const site = hostOf(a.site || "");
	if (!site || !fits(site, loc.host)) throw new Error("The open page is on " + loc.host + ", not " + (site || "the site they agreed to") + ": nothing was typed. If this is the right payment page, ask them again with this site.");
	const cards = cardsAll();
	if (!cards.length) return text("No card is saved on this computer, so nothing was typed. Ask the user to add one under Plugins, then Passwords & cards (it stays on their computer, encrypted), then try again.");
	const last4 = String(a.card || "").replace(/\D/g, "").slice(-4), card = last4 ? cards.find((c) => c.last4 === last4) : cards.length === 1 ? cards[0] : null;
	if (!card) return text(last4 ? "No saved card ends in " + last4 + " (saved: " + cards.map(cardLabel).join(", ") + "). Nothing was typed." : "They have " + cards.length + " cards saved (" + cards.map(cardLabel).join(", ") + "): ask which one, then try again with its last 4 digits. Nothing was typed.");
	const [mm, yy] = String(card.exp).split("/");
	if (new Date(2000 + +yy, +mm, 1) <= new Date()) return text(cardLabel(card) + " has expired (" + card.exp + "): ask them to add their new card under Plugins, then Passwords & cards. Nothing was typed.");
	const frames = await payFrames();
	// the amount they said yes to is on the page
	const want = amountKeys(a.amount);
	if (!want.size) throw new Error("Give the amount exactly as the page shows it. Nothing was typed.");
	let seen = false;
	for (const f of frames) { const t = await frameEval(f, "document.body ? document.body.innerText : ''"); if (t && [...amountKeys(t)].some((k) => want.has(k))) { seen = true; break; } }
	if (!seen) throw new Error("The page doesn't show " + a.amount + " anywhere, so nothing was typed. Read the page, and if the amount is different, ask them again with what it shows.");
	// its card fields (the page's own, or inside a payment provider's frame)
	const fields = [];
	for (const f of frames) { const r = await frameEval(f, "(" + payFieldsInPage.toString() + ")()"); if (Array.isArray(r)) for (const x of r) fields.push({ ...x, f }); }
	const num = fields.find((x) => x.kind === "number");
	if (!num) return text("There's no card number field on the page yet, so nothing was typed. Get to the step that asks for the card (choose card as the way to pay), then browse_pay again.");
	const here = fields.filter((x) => x.f === num.f || x.f.parent === num.f.parent);
	if (here.some((x) => !x.https)) throw new Error("A card field on this page isn't secure (https): nothing was typed.");
	if (!fits(site, await inPage("location.hostname"))) throw new Error("The page left " + site + ": nothing was typed.");
	const secret = JSON.parse(unseal(card.secret));
	PAY_URL = loc.url;
	const pick = (k) => here.find((x) => x.kind === k) || fields.find((x) => x.kind === k);
	try {
		await payType(num, secret.number, frames);
		const exp = pick("exp"), em = pick("expMonth"), ey = pick("expYear");
		if (exp) await payType(exp, /yyyy/i.test(exp.ph) || exp.max >= 7 ? mm + "/20" + yy : mm + "/" + yy, frames);
		else { if (em) await payType(em, mm, frames); if (ey) await payType(ey, em && /yyyy/i.test(ey.ph) || ey && ey.tag === "SELECT" ? "20" + yy : (ey && ey.max === 2 ? yy : "20" + yy), frames); }
		const cvc = pick("cvc"); if (cvc && secret.cvc) await payType(cvc, secret.cvc, frames);
		const nm = pick("name"); if (nm && card.name) await payType(nm, card.name, frames);
	} finally { secret.number = secret.cvc = ""; }
	// the pay button: the one they named, or the card's own form's
	let pressed = "";
	if (a.n) { const c = await controlAt(a.n); await glide(c.x, c.y); await clickAt(c.x, c.y); pressed = "#" + a.n; }
	else {
		for (const f of [num.f, ...frames.filter((x) => x !== num.f)]) {
			const p = await frameEval(f, "(" + payButtonInPage.toString() + ")()");
			if (!p) continue;
			const off = f.parent ? await frameOffset(f, frames) : { x: 0, y: 0 };
			await glide(off.x + p.x, off.y + p.y); await clickAt(off.x + p.x, off.y + p.y); pressed = p.label || "the pay button"; break;
		}
	}
	const v = vaultData(); vaultWrite({ ...v, paid: [...(v.paid || []), { at: Date.now(), host: loc.host, amount: String(a.amount).slice(0, 40), payee: String(a.payee || "").slice(0, 80), card: cardLabel(card), pressed: !!pressed }] });
	if (!pressed) return snapshot("Typed " + cardLabel(card) + " into the payment page on " + loc.host + " (by this computer: the card never reached you), but couldn't find its pay button. Find it with browse_read and press it with browse_click.");
	await sleep(3500);
	return snapshot("Typed " + cardLabel(card) + " (by this computer: the card never reached you) on " + loc.host + " and pressed " + pressed + " for " + a.amount + ". Read the page: tell them it's paid only if it says the payment went through. If their bank asks for a code, hand it to them with browse_ask.");
}

// ---- calls: Celestin joins a video call (Google Meet, Zoom, Microsoft Teams, and others like them) in its own tab of
// Celestin's browser, as a guest with the name it's given. It never sends sound or picture: the call's page is told there's
// no microphone or camera (or, when Celestin's page asks, one microphone that carries only Celestin's own voice), and the
// call's own sound is muted here (no echo when the user is in the same call). Once in, it
// turns the captions on and opens the chat, and keeps everything said (from the captions) and written; it can write in
// the chat. The buttons are found by what they say (their labels), not by each site's code, so a redesign rarely breaks it
let CALL = null;
const CALL_NO_MEDIA = "(() => { const no = () => Promise.reject(new DOMException('Celestin listens without a microphone or camera', 'NotAllowedError')); try { if (navigator.mediaDevices) { navigator.mediaDevices.getUserMedia = no; navigator.mediaDevices.enumerateDevices = () => Promise.resolve([]); } } catch (e) {} try { const q = navigator.permissions && navigator.permissions.query && navigator.permissions.query.bind(navigator.permissions); if (q) navigator.permissions.query = (d) => d && /camera|microphone/.test(d.name) ? Promise.resolve({ state: 'denied', status: 'denied', onchange: null, addEventListener() {}, removeEventListener() {} }) : q(d); } catch (e) {} setInterval(() => { for (const m of document.querySelectorAll('audio, video')) if (!m.muted) m.muted = true; }, 500); })()";
// one look at the call's page: where it stands, and the one thing to press or type next (pressed by the connector itself,
// as a real click)
function callStep(NAME, tried) {
	const vis = (e) => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return b.width > 1 && b.height > 1 && s.visibility !== "hidden" && s.display !== "none"; };
	const label = (e) => String(e.getAttribute("aria-label") || e.innerText || e.value || e.title || "").replace(/\s+/g, " ").trim();
	const els = [...document.querySelectorAll("button, [role=button], a, input[type=submit], input[type=button]")].filter(vis);
	const find = (re) => els.find((b) => re.test(label(b)) && !b.disabled && b.getAttribute("aria-disabled") !== "true");
	const at = (e, key, extra) => { e.scrollIntoView({ block: "center", inline: "center" }); const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2), what: label(e).slice(0, 60) || key, key, ...extra }; };
	const once = (key) => (tried[key] || 0) < 2;
	const body = document.body ? document.body.innerText : "";
	const no = body.match(/(You can't join this (video )?call|denied your request|No one responded to your request|This (meeting|call) has ended|meeting has been ended|Invalid meeting ID|This meeting link is invalid|Check your meeting code|couldn't find (the|this) meeting|You('ve| have| were) (been )?removed from|You left the (meeting|call)|You've left the (meeting|call)|The meeting has not started)[^\n]{0,80}/i);
	if (no) return { state: "out", why: no[0] };
	if (find(/^(leave( call| meeting)?|hang up|end call)\b/i)) return { state: "in" };
	const wait = body.match(/(Asking to be let in|Please wait until a meeting host brings you into the call|You'll join the call when someone lets you in|Someone in the (call|meeting) (should|will) let you in|host will let you in|Waiting for (the )?host|waiting room|in the lobby)[^\n]{0,60}/i);
	if (wait) return { state: "waiting", why: wait[0] };
	const inputs = [...document.querySelectorAll("input:not([type=hidden])")].filter(vis), says = (i) => [i.getAttribute("aria-label"), i.placeholder, i.id, i.name, i.autocomplete].join(" ");
	const pass = inputs.find((i) => /passcode|password/i.test(says(i) + " " + i.type));
	if (pass && !pass.value) return { state: "out", why: "This call asks for a passcode: use the full invite link (the passcode is in it), or ask the host to let Celestin in" };
	const skip = find(/^(continue without (microphone and camera|microphone|audio|camera|audio or video|mic and camera)|join without (audio|video|computer audio)|continue on this browser|join from (your|this) browser|use (the )?web app instead|join on the web instead|not now|got it|dismiss)$/i);
	if (skip && once("skip:" + label(skip))) return { state: "joining", act: at(skip, "skip:" + label(skip), { kind: "click" }) };
	for (const re of [/^turn off (the )?microphone\b/i, /^turn off (the )?camera\b/i, /^mute( microphone)?$/i, /^stop video$/i]) { const b = find(re); if (b && once("off:" + label(b))) return { state: "joining", act: at(b, "off:" + label(b), { kind: "click" }) }; }
	const nameIn = inputs.find((i) => i.type !== "password" && /name/i.test(says(i)) && !/meeting|room|passcode|e-?mail|search/i.test(says(i)));
	if (nameIn && nameIn.value.trim() !== NAME && once("name")) return { state: "joining", act: at(nameIn, "name", { kind: "type", text: NAME }) };
	const join = find(/^(ask to join|join now|join|join meeting|join call|join the meeting)$/i);
	if (join && once("join:" + label(join))) return { state: "joining", act: at(join, "join:" + label(join), { kind: "click" }) };
	return { state: "joining", why: join ? "pressed Join, nothing happened yet" : "" };
}
// once in: captions on, and the chat open (each tried twice at most)
function callSetup(tried) {
	const vis = (e) => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return b.width > 1 && b.height > 1 && s.visibility !== "hidden" && s.display !== "none"; };
	const label = (e) => String(e.getAttribute("aria-label") || e.innerText || e.title || "").replace(/\s+/g, " ").trim();
	const els = [...document.querySelectorAll("button, [role=button], [role=menuitem], [role=menuitemcheckbox]")].filter(vis);
	const find = (re) => els.find((b) => re.test(label(b)) && !b.disabled && b.getAttribute("aria-disabled") !== "true");
	const at = (e, key) => { const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2), what: label(e).slice(0, 60), key, kind: "click" }; };
	const box = [...document.querySelectorAll("textarea, [contenteditable=true], [contenteditable=plaintext-only], input[type=text]")].filter(vis).find((e) => /message|chat|send/i.test([e.getAttribute("aria-label"), e.getAttribute("placeholder"), e.getAttribute("data-placeholder"), e.getAttribute("data-tid")].join(" ")));
	const r = { caps: !!find(/^(turn off (captions|live captions|subtitles)|hide (captions|subtitles))/i), chat: !!box };
	if (!r.caps) { const b = find(/^(turn on (captions|live captions|subtitles)|show (captions|subtitles)|captions|subtitles|cc|live captions)( \(.*\))?$/i); if (b && (tried.caps || 0) < 2) return { ...r, act: at(b, "caps") }; }
	if (!r.chat) { const b = find(/^(chat with everyone|open chat|show conversation|chat|show chat|open the chat panel|in-call messages)( \(.*\))?$/i); if (b && (tried.chat || 0) < 2) return { ...r, act: at(b, "chat") }; }
	return r;
}
// kept on the call's page: what the captions and the chat have shown, as two running texts. Each new picture of the
// captions is lined up with what's kept (it grows, corrects itself and scrolls): from where it starts, it replaces the rest
function callCapture() {
	if (window.__celCall) return 1;
	const C = (window.__celCall = { cap: "", capAt: 0, capCut: 0, chat: "", chatCut: 0, last: {} });
	const vis = (e) => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return b.width > 1 && b.height > 1 && s.visibility !== "hidden" && s.display !== "none"; };
	const norm = (t) => String(t || "").replace(/[ \t ]+/g, " ").replace(/ *\n[\s]*/g, "\n").trim();
	const outer = (xs) => xs.filter((e) => !xs.some((o) => o !== e && o.contains(e)));
	const capRoots = () => outer([...document.querySelectorAll('[aria-label*="caption" i], [aria-label*="subtitle" i], [class*="caption" i], [class*="subtitle" i], [data-tid*="caption" i], [class*="transcript" i]')].filter((e) => vis(e) && !e.closest("button, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=switch]") && !e.querySelector("button, input, textarea") && norm(e.innerText)));
	const chatRoots = () => {
		const box = [...document.querySelectorAll("textarea, [contenteditable=true], [contenteditable=plaintext-only], input[type=text]")].filter(vis).find((e) => /message|chat|send/i.test([e.getAttribute("aria-label"), e.getAttribute("placeholder"), e.getAttribute("data-placeholder"), e.getAttribute("data-tid")].join(" ")));
		if (!box) return [];
		let p = box.parentElement;
		for (let i = 0; p && i < 8; i++, p = p.parentElement) { const xs = outer([...p.querySelectorAll("[aria-live], [role=log], [role=list]")].filter((e) => !e.contains(box) && vis(e))); if (xs.length) return xs; }
		return [];
	};
	const merge = (acc, snap) => {
		if (!acc) return { acc: snap, at: 0 };
		const tail = acc.slice(-6000), off = acc.length - tail.length;
		for (let k = Math.min(snap.length, 120); k >= 10; k = Math.floor(k * 0.75)) { const i = tail.lastIndexOf(snap.slice(0, k)); if (i >= 0) return { acc: acc.slice(0, off + i) + snap, at: off + i }; }
		return { acc: acc + "\n" + snap, at: acc.length + 1 };
	};
	const tick = () => {
		try {
			const cap = norm(capRoots().map((e) => e.innerText).join("\n"));
			if (cap && cap !== C.last.cap) { const m = merge(C.cap, cap); C.cap = m.acc; C.capAt = m.at; C.last.cap = cap; }
			const chat = norm(chatRoots().map((e) => e.innerText).join("\n"));
			if (chat && chat !== C.last.chat) { C.chat = merge(C.chat, chat).acc; C.last.chat = chat; }
			// (an hour of talk is kept, the oldest cut off)
			if (C.cap.length > 200000) { const cut = C.cap.length - 150000; C.cap = C.cap.slice(cut); C.capAt = Math.max(0, C.capAt - cut); C.capCut += cut; }
			if (C.chat.length > 100000) { const cut = C.chat.length - 75000; C.chat = C.chat.slice(cut); C.chatCut += cut; }
		} catch (e) {}
	};
	C.since = (capFrom, chatFrom) => { tick(); const a = Math.max(0, capFrom - C.capCut), at = C.capAt; return { said: at > a ? C.cap.slice(a, at) : "", now: C.cap.slice(at), capTo: C.capCut + Math.max(a, at), chat: C.chat.slice(Math.max(0, chatFrom - C.chatCut)), chatTo: C.chatCut + C.chat.length }; };
	C.timer = setInterval(tick, 700);
	tick();
	return 1;
}
async function callSend(method, params = {}) {
	const b = await br();
	if (!CALL || !CALL.sid) throw new Error("Celestin isn't in a call now.");
	const r = await b.send(method, params, CALL.sid);
	if (r.error) throw new Error(r.error.message);
	return r.result || {};
}
async function callEval(expr) {
	const r = await callSend("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
	if (r.exceptionDetails) throw new Error("The call's page said: " + String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || "error").slice(0, 200));
	return r.result && r.result.value;
}
async function callClick(x, y) { for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await callSend("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); }
async function callKey(key, code, vk, modifiers = 0) { await callSend("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk, modifiers }); await callSend("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers }); }
async function callAct(act) {
	CALL.tried[act.key] = (CALL.tried[act.key] || 0) + 1;
	await callClick(act.x, act.y);
	if (act.kind === "type") {
		await sleep(150);
		await callEval("(() => { const e = document.activeElement; if (e && e.select) e.select(); return 1; })()").catch(() => 0);
		await callSend("Input.insertText", { text: act.text });
	}
	await sleep(act.kind === "type" ? 300 : 900);
}
// (joining, then staying: it watches the page until Celestin is out of the call, or told to leave)
async function callLoop(c) {
	const live = () => CALL === c;
	const t0 = Date.now();
	while (live() && c.state !== "in" && c.state !== "out") {
		if (Date.now() - t0 > 10 * 60e3) { c.state = "out"; c.why = "Nobody let Celestin in within 10 minutes"; break; }
		await sleep(1200);
		if (!live()) return;
		let r = null;
		try { r = await callEval("(" + callStep + ")(" + JSON.stringify(c.name) + "," + JSON.stringify(c.tried) + ")"); } catch { continue; }
		if (!r || !live()) continue;
		c.state = r.state; c.why = r.why || "";
		if (r.state === "in") c.inAt = Date.now();
		if (r.act) { c.state = "joining"; c.why = r.act.what; await callAct(r.act).catch(() => {}); }
	}
	for (let i = 0; live() && c.state === "in" && i < 8; i++) {
		await sleep(800);
		const r = await callEval("(" + callSetup + ")(" + JSON.stringify(c.tried) + ")").catch(() => null);
		if (!r || !live()) continue;
		c.caps = r.caps; c.chat = r.chat;
		if (!r.act) break;
		await callAct(r.act).catch(() => {});
	}
	if (live() && c.state === "in") await callEval("(" + callCapture + ")()").catch(() => 0);
	while (live() && c.state === "in") {
		await sleep(3000);
		if (!live()) return;
		const r = await callEval("(" + callStep + ")(" + JSON.stringify(c.name) + ",{})").catch(() => null);
		if (r && r.state === "out") { c.state = "out"; c.why = r.why || "The call ended"; break; }
		// (the page reloaded or moved on: the keeping starts again)
		await callEval("(" + callCapture + ")()").catch(() => 0);
	}
}
const callWhere = (u) => /(^|\.)meet\.google\.com$/i.test(u.hostname) ? "Google Meet" : /(^|\.)zoom(gov)?\.(us|com)$/i.test(u.hostname) ? "Zoom" : /(^|\.)teams\.(microsoft|live)\.com$/i.test(u.hostname) ? "Microsoft Teams" : u.hostname;
function callStatus(c) {
	if (!c) return "Celestin isn't in a call.";
	const where = c.where;
	if (c.state === "in") return "In the " + where + " call as \"" + c.name + "\"" + (c.caps ? ", captions on" : ", captions off (what's said can't be heard: ask the host to turn captions on, or someone to press CC)") + (c.chat ? ", chat open." : ".");
	if (c.state === "waiting") return "Waiting to be let into the " + where + " call (\"" + c.why + "\"): someone in the call has to admit \"" + c.name + "\".";
	if (c.state === "out") return "Not in the " + where + " call: " + (c.why || "it ended") + ".";
	return "Joining the " + where + " call" + (c.why ? " (" + c.why + ")" : "") + "…";
}
// with a voice (call_join voice: true): the call's page gets one microphone, Celestin's own. It carries only what
// Celestin says (the sound its voice model made, played into it by call_speak), never this computer's microphone or
// anything in the room. Still no camera, and the call's own sound stays muted here
function callVoiceMic() {
	let ctx = null, dest = null;
	const get = () => { if (!ctx) { ctx = new AudioContext(); dest = ctx.createMediaStreamDestination(); } return dest; };
	const dev = { deviceId: "celestin", groupId: "celestin", kind: "audioinput", label: "Celestin" };
	try {
		const md = navigator.mediaDevices;
		if (md) {
			md.getUserMedia = async (c) => { if (c && c.audio) return new MediaStream(get().stream.getAudioTracks().map((t) => t.clone())); throw new DOMException("Celestin has no camera", "NotAllowedError"); };
			md.enumerateDevices = async () => [{ ...dev, toJSON: () => dev }];
		}
	} catch (e) {}
	try {
		const q = navigator.permissions && navigator.permissions.query && navigator.permissions.query.bind(navigator.permissions);
		if (q) navigator.permissions.query = (d) => d && /camera|microphone/.test(d.name) ? Promise.resolve({ state: d.name === "microphone" ? "granted" : "denied", status: d.name === "microphone" ? "granted" : "denied", onchange: null, addEventListener() {}, removeEventListener() {} }) : q(d);
	} catch (e) {}
	window.__celVoice = async (b64) => {
		get();
		if (ctx.state !== "running") await Promise.race([ctx.resume(), new Promise((_, no) => setTimeout(() => no(new Error("the browser didn't let the sound start")), 3000))]);
		const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
		const buf = await ctx.decodeAudioData(bytes.buffer);
		const src = ctx.createBufferSource();
		src.buffer = buf;
		src.connect(dest);
		src.start();
		return Math.round(buf.duration * 10) / 10;
	};
	setInterval(() => { for (const m of document.querySelectorAll("audio, video")) if (!m.muted) m.muted = true; }, 500);
}
const CALL_VOICE_MIC = "(" + callVoiceMic + ")()";
// the call's own microphone button, either way ("Turn on microphone", "Unmute", "unmute my microphone"; never a host's
// "Mute all")
function callMic() {
	const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 1 && b.height > 1; };
	const label = (e) => String(e.getAttribute("aria-label") || e.innerText || e.title || "").replace(/\s+/g, " ").trim();
	const els = [...document.querySelectorAll("button, [role=button]")].filter(vis);
	const at = (e) => { const b = e.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2), locked: !!e.disabled || e.getAttribute("aria-disabled") === "true" }; };
	const on = els.find((b) => /^(turn on (the )?microphone|unmute( my)?( microphone| mic)?)(\s*\(.*\))?$/i.test(label(b)));
	const off = els.find((b) => /^(turn off (the )?microphone|mute( my)?( microphone| mic)?)(\s*\(.*\))?$/i.test(label(b)));
	return { on: on ? at(on) : null, off: off ? at(off) : null };
}
// saying something out loud in the call: unmuted just for it (if it was muted), the sound played into Celestin's
// microphone, then muted again. A host who turned guests' microphones off keeps it quiet (it says so)
async function callSpeak(a) {
	const c = CALL;
	if (!c || c.state !== "in") throw new Error(callStatus(c) + " Speaking needs Celestin in the call.");
	if (!c.voice) throw new Error("Celestin joined this call without a voice: it can write in the chat.");
	const b64 = String(a.audio || "").replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
	if (!b64 || b64.length > 8e6 || !/^[A-Za-z0-9+/]+=*$/.test(b64)) throw new Error("No sound to play.");
	const m = await callEval("(" + callMic + ")()").catch(() => null);
	let unmuted = false;
	if (m && m.on) {
		if (m.on.locked) throw new Error("The host has turned guests' microphones off.");
		await callClick(m.on.x, m.on.y);
		unmuted = true;
		await sleep(500);
		const m2 = await callEval("(" + callMic + ")()").catch(() => null);
		if (m2 && m2.on && !m2.off) throw new Error("Couldn't turn Celestin's microphone on (the host may have to allow it).");
	}
	const r = await callSend("Runtime.evaluate", { expression: "window.__celVoice ? window.__celVoice(" + JSON.stringify(b64) + ") : -1", returnByValue: true, awaitPromise: true, userGesture: true });
	const back = async () => { if (unmuted && CALL === c && c.state === "in") { const m3 = await callEval("(" + callMic + ")()").catch(() => null); if (m3 && m3.off) await callClick(m3.off.x, m3.off.y).catch(() => {}); } };
	if (r.exceptionDetails) { await back(); throw new Error("Couldn't play the voice: " + String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || "error").slice(0, 160)); }
	const secs = Number(r.result && r.result.value);
	if (!(secs >= 0)) { await back(); throw new Error("This call's page has no voice for Celestin (leave and join again)."); }
	await sleep(Math.min(120, secs) * 1000 + 700);
	await back();
	return "Said out loud in the call (" + secs + " s): " + String(a.text || "").replace(/\s+/g, " ").slice(0, 300);
}
async function callJoin(a) {
	let url = String(a.url || "").trim();
	// (or a call served on this computer itself)
	if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(url)) throw new Error("Give the call's full link, starting with https://.");
	let u;
	try { u = new URL(url); } catch { throw new Error("That isn't a link to a call."); }
	// (a Zoom invite opens Zoom's app; its web client is the same call, in the browser)
	const zm = /(^|\.)zoom(gov)?\.(us|com)$/i.test(u.hostname) && u.pathname.match(/^\/[jw]\/(\d+)/);
	if (zm) { u = new URL("https://app.zoom.us/wc/join/" + zm[2] + u.search); url = u.toString(); }
	if (CALL) await callLeave().catch(() => {});
	const b = await br();
	const t = await b.send("Target.createTarget", { url: "about:blank" });
	if (t.error || !t.result) throw new Error("Couldn't open a tab for the call.");
	const s = await b.send("Target.attachToTarget", { targetId: t.result.targetId, flatten: true });
	if (s.error || !s.result) throw new Error("Couldn't reach the call's tab.");
	const c = (CALL = { tid: t.result.targetId, sid: s.result.sessionId, url, where: callWhere(u), name: String(a.name || "Celestin").replace(/[^\p{L}\p{N} .'-]/gu, "").trim().slice(0, 40) || "Celestin", state: "joining", why: "", tried: {}, capFrom: 0, chatFrom: 0, caps: false, chat: false, voice: a.voice === true });
	await callSend("Page.enable");
	await callSend("Page.addScriptToEvaluateOnNewDocument", { source: c.voice ? CALL_VOICE_MIC : CALL_NO_MEDIA });
	await callSend("Page.navigate", { url });
	callLoop(c).catch((e) => { if (CALL === c) { c.state = "out"; c.why = String(e.message || e); } });
	for (let i = 0; i < 40 && CALL === c && c.state === "joining"; i++) await sleep(500);
	return callStatus(c);
}
async function callLeave() {
	const c = CALL;
	if (!c) return "Celestin isn't in a call.";
	try {
		const leave = await callEval("(() => { const b = [...document.querySelectorAll('button, [role=button]')].find((e) => /^(leave( call| meeting)?|hang up)\\b/i.test(String(e.getAttribute('aria-label') || e.innerText || '').trim())); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
		if (leave) {
			await callClick(leave.x, leave.y);
			await sleep(900);
			// ("leave the meeting, or end it for everyone?": only leave)
			const just = await callEval("(() => { const b = [...document.querySelectorAll('button, [role=button]')].find((e) => /^(just leave( the (call|meeting))?|leave( meeting| call)?)$/i.test(String(e.getAttribute('aria-label') || e.innerText || '').trim())); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()").catch(() => null);
			if (just) { await callClick(just.x, just.y); await sleep(600); }
		}
	} catch {}
	CALL = null;
	try { const b = await br(); await b.send("Target.closeTarget", { targetId: c.tid }); } catch {}
	return "Left the " + c.where + " call.";
}
async function callRead() {
	const c = CALL;
	if (!c) return { text: "Celestin isn't in a call.", data: { state: "none" } };
	let got = null;
	if (c.state === "in") {
		await callEval("(" + callCapture + ")()").catch(() => 0);
		got = await callEval("window.__celCall ? window.__celCall.since(" + Number(c.capFrom) + "," + Number(c.chatFrom) + ") : null").catch(() => null);
		if (got) { c.capFrom = got.capTo; c.chatFrom = got.chatTo; }
	}
	const said = (got && got.said.trim()) || "", now = (got && got.now.trim()) || "", chat = (got && got.chat.trim()) || "";
	const data = { state: c.state, why: c.why, where: c.where, caps: c.caps, chat: c.chat, voice: !!c.voice, said, now, written: chat };
	return { data, text: callStatus(c) + (said ? "\n\nSaid since you last looked (from the captions, which can mishear):\n" + said : "") + (now ? "\n\nBeing said right now:\n" + now : "") + (chat ? "\n\nNew in the chat:\n" + chat : "") + (c.state === "in" && !said && !now && !chat ? "\n\nNothing new." : "") };
}
async function callSay(a) {
	const c = CALL;
	if (!c || c.state !== "in") throw new Error(callStatus(c) + " Writing in the chat needs Celestin in the call.");
	const msg = String(a.text || "").replace(/\s*\n+\s*/g, " · ").trim().slice(0, 1500);
	if (!msg) throw new Error("Nothing to write.");
	const FIND = "(() => { const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 1 && b.height > 1; }; const e = [...document.querySelectorAll('textarea, [contenteditable=true], [contenteditable=plaintext-only], input[type=text]')].filter(vis).find((e) => /message|chat|send/i.test([e.getAttribute('aria-label'), e.getAttribute('placeholder'), e.getAttribute('data-placeholder'), e.getAttribute('data-tid')].join(' '))); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.left + Math.min(b.width / 2, 40), y: b.top + b.height / 2, n: (e.value != null ? e.value : e.innerText).trim().length }; })()";
	let box = await callEval(FIND);
	if (!box) {
		const r = await callEval("(" + callSetup + ")(" + JSON.stringify({ caps: 9 }) + ")").catch(() => null);
		if (r && r.act) { await callAct(r.act); box = await callEval(FIND); }
	}
	if (!box) throw new Error("Couldn't find the call's chat box (the host may have turned chat off).");
	await callClick(box.x, box.y);
	await sleep(150);
	await callSend("Input.insertText", { text: msg });
	await sleep(150);
	await callKey("Enter", "Enter", 13);
	await sleep(700);
	const after = await callEval(FIND).catch(() => null);
	if (after && after.n > 0) throw new Error("Wrote it, but the chat didn't send it (it's still in the box).");
	return "Written in the call's chat: " + msg;
}
// Watching a video for real, in Celestin's browser on this computer (the owner, Dec 6: Celestin has to be ABLE to watch):
// its own muted tab plays the video (ads let run or skipped), the captions are read from the player, and frames are taken
// evenly through it; the tab is closed after. The page shows them to a model that sees pictures
async function videoWatch(a) {
	const url = String(a.url || "").trim();
	if (!/^https:\/\/(www\.|m\.)?(youtube\.com\/(watch\?|shorts\/|embed\/)|youtu\.be\/)/i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(url)) throw new Error("Give a YouTube link.");
	const frames = Math.max(4, Math.min(40, Number(a.frames) || 16)), maxS = Math.max(10, Math.min(3600, Number(a.seconds) || 1200));
	const b = await br();
	const t = await b.send("Target.createTarget", { url: "about:blank" });
	if (t.error || !t.result) throw new Error("Couldn't open a tab for the video.");
	const tid = t.result.targetId;
	try {
		const s = await b.send("Target.attachToTarget", { targetId: tid, flatten: true });
		if (s.error || !s.result) throw new Error("Couldn't reach the video's tab.");
		const sid = s.result.sessionId;
		const send = async (m, p = {}) => { const r = await b.send(m, p, sid); if (r.error) throw new Error(r.error.message); return r.result || {}; };
		const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); return r.result && r.result.value; };
		await send("Page.enable");
		await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
		await send("Page.navigate", { url });
		const V = `document.querySelector("video")`, AD = `!!document.querySelector("#movie_player.ad-showing, .ad-showing")`;
		let info = null;
		for (let i = 0; i < 60 && !info; i++) {
			await sleep(500);
			info = await ev(`(() => { const v = ${V}; if (!v) return null; v.muted = true; if (v.paused) v.play().catch(() => {}); return v.readyState >= 1 && v.duration > 0 && !(${AD}) ? { d: v.duration, title: document.title.replace(/ - YouTube$/, "") } : null; })()`).catch(() => null);
			// (an ad first: skipped when it can be, let run when it can't)
			if (!info) await ev(`(() => { const k = document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern"); if (k) k.click(); })()`).catch(() => {});
		}
		if (!info) throw new Error("No video played on that page (it may need a sign-in, or be private).");
		const captions = String(await ev(`(async () => { try {
			const pr = (document.querySelector("#movie_player") && document.querySelector("#movie_player").getPlayerResponse && document.querySelector("#movie_player").getPlayerResponse()) || window.ytInitialPlayerResponse;
			const tr = pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer && pr.captions.playerCaptionsTracklistRenderer.captionTracks;
			if (tr && tr.length) {
				const pick = tr.find((x) => x.kind !== "asr") || tr[0];
				const x = await (await fetch(pick.baseUrl + "&fmt=json3")).json();
				return (x.events || []).filter((e) => e.segs).map((e) => "[" + Math.floor(e.tStartMs / 1000) + "s] " + e.segs.map((s) => s.utf8).join("").replace(/\\s+/g, " ").trim()).filter((l) => !/\\]\\s*$/.test(l)).join("\\n");
			}
			const v = ${V}, tt = v && [...v.textTracks].find((k) => k.cues && k.cues.length);
			return tt ? [...tt.cues].map((c) => "[" + Math.floor(c.startTime) + "s] " + c.text).join("\\n") : "";
		} catch { return ""; } })()`).catch(() => "") || "").slice(0, 60000);
		const dur = Math.min(info.d, maxS), shots = [];
		await ev(`(() => { const v = ${V}; v.muted = true; v.pause(); })()`);
		for (let k = 0; k < frames; k++) {
			const at = Math.min(dur - 0.2, (dur * (k + 0.5)) / frames);
			await ev(`new Promise((r) => { const v = ${V}; const done = () => { v.removeEventListener("seeked", done); setTimeout(r, 350); }; v.addEventListener("seeked", done); v.currentTime = ${at.toFixed(2)}; setTimeout(r, 5000); })`);
			const box = await ev(`(() => { const r = ${V}.getBoundingClientRect(); return { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.max(16, r.width), height: Math.max(16, r.height) }; })()`);
			const r = await send("Page.captureScreenshot", { format: "jpeg", quality: 62, clip: { ...box, scale: Math.min(1, 768 / box.width) } });
			shots.push({ at: Math.round(at), data: r.data });
		}
		const text = "Watched \"" + info.title + "\" (" + Math.round(info.d) + " s): " + shots.length + " frames" + (captions ? " and its captions" : ", no captions") + ".";
		return { text, data: { title: info.title, seconds: Math.round(info.d), upTo: Math.round(dur), captions, frames: shots } };
	} finally { await b.send("Target.closeTarget", { targetId: tid }).catch(() => {}); }
}
// ---- told at once when a change broke the file (JavaScript, a page's scripts, JSON, Python): read, never run. Only what
// surely is broken is said: a file still being written in parts, or one that was already broken, stays quiet
const checkedBy = (exe, args, input) => new Promise((done) => { const c = execFile(exe, args, { timeout: 6000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } }, (e, out, err) => done(String(err || ""))); c.on("error", () => done("")); try { c.stdin.on("error", () => {}); c.stdin.end(input); } catch {} });
async function brokenAt(p, t) {
	if (!t || t.length > 8e6) return null;
	if (/\.json$/i.test(p)) {
		try { JSON.parse(t); return null; } catch (e) {
			if (/^([tj]sconfig.*|\..*|settings|launch|tasks|keybindings|extensions)\.json$/i.test(p.split(/[\\/]/).pop()) || /^\s*\/[/*]/m.test(t)) return null;
			const m = /position (\d+)/.exec(e.message), i = m ? +m[1] : t.length;
			return { line: t.slice(0, i).split("\n").length, why: e.message.slice(0, 140), end: i >= t.trimEnd().length };
		}
	}
	const last = t.trimEnd().split("\n").length;
	if (/\.py$/i.test(p)) {
		const code = "import ast,sys\ntry:\n ast.parse(sys.stdin.buffer.read())\nexcept SyntaxError as e:\n sys.stderr.write('BROKEN %s %s' % (e.lineno or 0, e.msg))";
		for (const exe of process.platform === "win32" ? ["python", "py"] : ["python3", "python"]) { const m = /BROKEN (\d+) (.*)/.exec(await checkedBy(exe, ["-I", "-c", code], t)); if (m) return { line: +m[1] || 1, why: m[2].slice(0, 140), end: +m[1] >= last }; }
		return null;
	}
	const html = /\.html?$/i.test(p);
	if (!html && !/\.[mc]?js$/i.test(p)) return null;
	const parts = [];
	if (html) { for (const m of t.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) if (!/\bsrc\s*=/i.test(m[1]) && /^(?:|module|text\/javascript|application\/javascript)$/i.test((/\btype\s*=\s*["']?([^"'\s>]*)/i.exec(m[1]) || [, ""])[1])) parts.push({ code: m[2], at: m.index + m[0].indexOf(">") + 1, mod: /module/i.test(m[1]) }); }
	else parts.push({ code: t.replace(/^#!.*/, ""), at: 0, mod: /\.mjs$/i.test(p) || /^\s*(import\b(?!\s*\()|export\b)/m.test(t) });
	for (const x of parts) {
		let why = "", line = 0;
		if (!x.mod) { try { new vm.Script(html ? x.code : "(async function (exports, require, module, __filename, __dirname) {" + x.code + "\n})", { filename: "f.js" }); continue; } catch (e) { if (!(e instanceof SyntaxError)) continue; why = e.message; line = Number((/^f\.js:(\d+)/.exec(e.stack || "") || [])[1]) || 1; } }
		else { const err = await checkedBy(process.execPath, ["--check", "--input-type=module", "-"], x.code), m = /SyntaxError: (.*)/.exec(err); if (!m) continue; why = m[1]; line = Number((/^(?:\[stdin\]|file:[^\n]*?|[^\n]*?):(\d+)\s*$/m.exec(err) || [])[1]) || 1; }
		if (!html && /from\s*["'](?:react|preact)|React\.|return\s*\(?\s*<[A-Za-z>]/.test(x.code)) continue;
		return { line: t.slice(0, x.at).split("\n").length + line - 1, why: why.slice(0, 160), end: !html && (line >= x.code.trimEnd().split("\n").length || /end of input/i.test(why)) };
	}
	return null;
}
async function brokenNote(p, t, was, whole) {
	const b = await brokenAt(p, t).catch(() => null);
	if (!b || (b.end && !whole) || (was && (await brokenAt(p, was).catch(() => null)))) return "";
	const ls = t.split("\n"), from = Math.max(0, b.line - 4);
	return "\n\nThis change BROKE the file: nothing in it can run now. Line " + b.line + ": " + b.why + (b.end ? " (something opened earlier is never closed)" : "") + ". Fix it before anything else:\n" + ls.slice(from, b.line + 2).map((l, i) => String(from + i + 1).padStart(6) + "\t" + l.slice(0, 200)).join("\n");
}
async function callTool(name, a) {
	if (name === "call_watch") { const r = await videoWatch(a); return { content: text(r.text), structured: r.data }; }
	if (name === "call_join") return text(await callJoin(a));
	if (name === "call_read") { const r = await callRead(); return { content: text(r.text), structured: r.data }; }
	if (name === "call_say") return text(await callSay(a));
	// (Celestin's page only: the sound comes from its voice models, so it isn't offered to the models as a tool)
	if (name === "call_speak") return text(await callSpeak(a));
	if (name === "call_leave") return text(await callLeave());
	throw new Error("There's no tool called " + name + ".");
}
// a project's own instructions for working on it (CELESTIN.md, AGENTS.md or CLAUDE.md in its folder or one above), given
// with the first look at its files, and again after half an hour
const PROJ_SEEN = new Map();
function projNote(p) {
	let d;
	try { d = statSync(p).isDirectory() ? p : dirname(p); } catch { d = dirname(p); }
	for (let i = 0; i < 12; i++) {
		for (const f of ["CELESTIN.md", "AGENTS.md", "CLAUDE.md"]) {
			const fp = join(d, f);
			if (!existsSync(fp)) continue;
			if (Date.now() - (PROJ_SEEN.get(fp) || 0) < 30 * 60e3) return "";
			PROJ_SEEN.set(fp, Date.now());
			try { return "\n\n(This project has instructions for working on it, in " + fp + ". Follow them:)\n" + cap(readFileSync(fp, "utf8"), 16000); } catch { return ""; }
		}
		const up = dirname(d);
		if (up === d) break;
		d = up;
	}
	return "";
}
async function useComputer(name, a) {
	// (they pressed X: the next thing it was going to do on this computer doesn't happen either)
	if (DESK.stopAt && Date.now() - DESK.stopAt < 120000 && /^(open|run_command|start_command|send_input|write_file|edit_file|browse_|call_)/.test(name)) throw stopErr();
	const r = await useComputer1(name, a);
	if (["read_file", "write_file", "edit_file", "list_files", "search_files"].includes(name) && Array.isArray(r) && r[0] && r[0].type === "text") { const pn = projNote(at(a.path)); if (pn) r[0].text += pn; }
	return r;
}
async function useComputer1(name, a) {
	if (["read_file", "write_file", "edit_file", "list_files", "search_files"].includes(name) && inVault(at(a.path))) throw new Error(VAULT_NO);
	if (name === "open" && !/^[a-z][a-z0-9+.-]*:\/\//i.test(String(a.target || "")) && inVault(at(a.target))) throw new Error(VAULT_NO);
	if ((name === "run_command" || name === "start_command") && (/\.celestin|vault\.(key|json)/i.test(String(a.command || "")) || (a.cwd && inVault(at(a.cwd))))) throw new Error(VAULT_NO);
	if (/^browse_/.test(name)) { const r = await browse(name, a); if (r) return r; }
	if (/^call_/.test(name)) return callTool(name, a);
	if (name === "run_command" || name === "start_command") {
		const child = shell(String(a.command || ""), a.cwd);
		if (name === "start_command") {
			const id = "job" + ++jobN, j = { child, out: "", read: 0, done: false, code: null };
			// (a server left running for hours: only its last 2 MB is kept)
			const add = (d) => { j.out += d; if (j.out.length > 4e6) { const cut = j.out.length - 2e6; j.out = j.out.slice(cut); j.read = Math.max(0, j.read - cut); } };
			child.stdout.on("data", add); child.stderr.on("data", add);
			// (its console stays open for send_input; a write after it ended mustn't take the connector down)
			child.stdin.on("error", () => {});
			child.on("close", (code) => { j.done = true; j.code = code; });
			child.on("error", (e) => { j.done = true; j.out += "\n" + e.message; });
			JOBS.set(id, j);
			await new Promise((r) => setTimeout(r, 1500));
			const first = j.out;
			j.read = first.length;
			return text("Started " + id + (j.done ? " (it already finished, exit code " + j.code + ")" : "") + ". So far:\n" + (cap(first, 8000) || "(nothing yet)"));
		}
		const limit = Math.min(3600, Math.max(5, Number(a.timeout_seconds) || 300)) * 1000;
		// (nobody can type into it: a command that asks for input gets "no more input" instead of hanging till the time limit)
		child.stdin.on("error", () => {});
		child.stdin.end();
		return new Promise((done) => {
			let out = "", late = false;
			const t = setTimeout(() => { late = true; kill(child); }, limit);
			child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
			child.on("error", (e) => { clearTimeout(t); done(text("It couldn't start: " + e.message)); });
			child.on("close", (code) => { clearTimeout(t); done(text(cap(out) + "\n(exit code " + code + (late ? ", stopped after " + limit / 1000 + "s" : "") + ")")); });
		});
	}
	if (name === "read_job" || name === "stop_job" || name === "send_input") {
		const j = JOBS.get(String(a.id));
		if (!j) return text("There's no job " + a.id + ".");
		if (name === "stop_job") { kill(j.child); return text("Stopped " + a.id + "."); }
		let wait, only;
		try { wait = a.wait_for ? new RegExp(String(a.wait_for), "m") : null; only = a.match ? new RegExp(String(a.match)) : null; }
		catch (e) { return text("That isn't a valid regular expression: " + e.message); }
		if (name === "send_input") {
			if (j.done) return text(a.id + " has already finished (exit code " + j.code + "), so nothing was typed. What it printed last:\n" + cap(j.out.slice(j.read), 8000));
			// (typed into a shell it could reach the vault, like a command can't)
			if (/\.celestin|vault\.(key|json)/i.test(String(a.text || ""))) throw new Error(VAULT_NO);
			j.read = j.out.length;
			j.child.stdin.write(String(a.text ?? "") + (a.enter === false ? "" : WIN ? "\r\n" : "\n"));
		}
		// waiting for the line that proves it happened (or the job ending), not a guessed number of seconds
		const secs = Math.min(600, Math.max(0, Number(a.timeout_seconds) || (wait ? 60 : name === "send_input" ? 3 : 0)));
		const end = Date.now() + secs * 1000;
		let seen = false, size = j.out.length, still = 0;
		for (;;) {
			seen = !!wait && wait.test(j.out.slice(j.read));
			// (typed with nothing to wait for: back once its reply has come and it's gone quiet)
			if (!wait && name === "send_input") { if (j.out.length !== size) { size = j.out.length; still = 0; } else if (size > j.read && ++still >= 3) break; }
			if (seen || j.done || Date.now() >= end) break;
			await sleep(200);
		}
		let fresh = j.out.slice(j.read);
		j.read = j.out.length;
		if (only) { const lines = fresh.split(/\r?\n/), kept = lines.filter((l) => only.test(l)); fresh = kept.join("\n") + "\n(" + kept.length + " of " + lines.length + " lines matched " + a.match + ")"; }
		const note = wait ? (seen ? "\n(saw " + a.wait_for + ")" : "\n(" + (j.done ? "it ended" : "waited " + secs + "s") + " without a line matching " + a.wait_for + ")") : "";
		return text((cap(fresh, 30000) || "(nothing new)") + note + (j.done ? "\n(finished, exit code " + j.code + ")" : "\n(still running)"));
	}
	if (name === "read_file") {
		const p = at(a.path), type = IMAGE[extname(p).toLowerCase()];
		if (type) return [{ type: "image", data: readFileSync(p).toString("base64"), mimeType: type }];
		const lines = readFileSync(p, "utf8").split(/\r?\n/), from = Math.max(1, Number(a.offset) || 1), n = Math.max(1, Number(a.limit) || 2000);
		// (a very long line shows its start, and a read stops at about 60,000 characters, saying where to go on from:
		// whole minified lines and whole 3 MB files cost a lot and are rarely what's needed)
		const out = [];
		let size = 0, i = from - 1;
		for (; i < Math.min(lines.length, from - 1 + n); i++) {
			const l = lines[i].length > 2000 ? lines[i].slice(0, 2000) + " …(+" + (lines[i].length - 2000) + " more characters on this line: search_files shows the part you need)" : lines[i];
			if (size + l.length > 60000 && out.length) break;
			out.push(String(i + 1).padStart(6) + "\t" + l);
			size += l.length + 8;
		}
		return text(out.join("\n") + (i < Math.min(lines.length, from - 1 + n) ? "\n(stopped at about 60,000 characters: read on from line " + (i + 1) + ")" : "") + (lines.length > i ? "\n(" + lines.length + " lines in all)" : ""));
	}
	if (name === "write_file") {
		const p = at(a.path), hurt = () => brokenNote(p, String(a.content ?? ""), "", false);
		mkdirSync(dirname(p), { recursive: true });
		remember(p, "write");
		const shown = a.show ? await writeInFront(p, String(a.content ?? "")) : "";
		writeFileSync(p, String(a.content ?? ""));
		if (a.show) return text("Wrote " + p + " (" + String(a.content ?? "").split("\n").length + " lines)" + (shown ? ", in front of them in " + shown : " (there's no code editor here to show it in)") + "." + (await hurt()));
		return text("Wrote " + p + " (" + String(a.content ?? "").split("\n").length + " lines)." + (await hurt()));
	}
	if (name === "edit_file") {
		const p = at(a.path), was = readFileSync(p, "utf8"), old = String(a.old_text ?? "");
		const n = old ? was.split(old).length - 1 : 0;
		if (!n) throw new Error("old_text isn't in " + p + " exactly as written. Read the file and copy it exactly.");
		if (n > 1 && !a.replace_all) throw new Error("old_text appears " + n + " times in " + p + ": give more of the text around it, or set replace_all.");
		remember(p, "edit");
		const now = a.replace_all ? was.split(old).join(String(a.new_text ?? "")) : was.replace(old, () => String(a.new_text ?? ""));
		writeFileSync(p, now);
		return text("Changed " + p + (n > 1 ? " (" + n + " places)" : "") + "." + (await brokenNote(p, now, was, true)));
	}
	if (name === "changes") return text(changesList(a));
	if (name === "undo_changes") return text(undoChanges(a));
	if (name === "list_files") {
		const root = at(a.path), re = a.pattern ? globRe(a.pattern) : null, out = [];
		walk(root, (p) => { const r = relative(root, p).replace(/\\/g, "/"); if (!re || re.test(r) || re.test(r.split("/").pop())) out.push(r); if (out.length >= 2000) return false; });
		return text(out.length ? out.join("\n") + (out.length >= 2000 ? "\n… (more: narrow it with a pattern)" : "") : "Nothing there matches.");
	}
	if (name === "search_files") {
		const root = at(a.path), re = new RegExp(String(a.regex), "i"), only = a.pattern ? globRe(a.pattern) : null, out = [];
		const look = (p) => {
			if (only && !only.test(p.split(/[\\/]/).pop())) return;
			let st;
			try { st = statSync(p); } catch { return; }
			if (st.size > 2e7 || IMAGE[extname(p).toLowerCase()]) return;
			let body;
			try { body = readFileSync(p, "utf8"); } catch { return; }
			if (body.includes("\u0000")) return;
			// (a long line: the part around what matched)
			body.split(/\r?\n/).forEach((l, i) => {
				if (out.length >= 300) return;
				const m = l.match(re);
				if (!m) return;
				const s = l.length <= 300 ? l.trim() : (m.index > 120 ? "…" : "") + l.slice(Math.max(0, m.index - 120), m.index + 180) + (m.index + 180 < l.length ? "…" : "");
				out.push((relative(root, p).replace(/\\/g, "/") || p.split(/[\\/]/).pop()) + ":" + (i + 1) + ": " + s);
			});
			if (out.length >= 300) return false;
		};
		if (statSync(root).isFile()) look(root); else walk(root, look);
		return text(out.length ? cap(out.join("\n"), 40000) + (out.length >= 300 ? "\n(the first 300 matches: narrow it)" : "") : "No matches.");
	}
	if (name === "recall_screen") return recallScreen(a);
	if (name === "open") {
		const target = String(a.target || "");
		if (touchyPath(target) && !a.user_named) throw touchyErr("\"" + target + "\"");
		spawn(WIN ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open", WIN ? ["/c", "start", "", target] : [target], { detached: true, stdio: "ignore", windowsHide: true }).unref();
		return text("Opened " + target + ".");
	}
	if (name === "act") { const r = await act(a); if (process.env.CELESTIN_HANDS_DRY && hand.dry) { r.push({ type: "text", text: "DRY: " + hand.dry.log.join(" | ") }); if (!(ASKER.getStore() || {}).gone) hand.dry.log = []; } return r; }
	if (name === "windows") return text(unb64(await hand("wins")).trim() + "\n(* is the window in front.)");
	if (name === "screenshot") {
		if (await cardOnScreen()) throw new Error(CARD_SHOWN);
		try { const area = [a.x, a.y, a.w, a.h].every((v) => Number.isFinite(Number(v)) && v !== null && v !== "" && v !== undefined) ? { x: Number(a.x), y: Number(a.y), w: Number(a.w), h: Number(a.h) } : null; return Number(a.frames) > 1 ? await watchNow(a) : await shotNow({ named: !!a.user_named, area }); } catch (e) { if (/isn't on the screen/.test(e.message) || e.message === CARD_SHOWN) throw e; }
		// (the plain way, when the helper can't run, has nothing to paint over with)
		if (!a.user_named && (await privateRunning())) throw new Error("The user's camera, stream or photos app is open and can't be hidden from a picture right now: ask them to close it, or whether you may see it.");
		const file = join(tmpdir(), "andromeda-screen-" + Date.now() + ".jpg");
		const ps = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $m=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($m); $g.CopyFromScreen($b.Left,$b.Top,0,0,$m.Size); $w=[Math]::Min(1600,$b.Width); $s=New-Object System.Drawing.Bitmap $m,$w,([int]($b.Height*$w/$b.Width)); $s.Save('" + file.replace(/'/g, "''") + "',[System.Drawing.Imaging.ImageFormat]::Jpeg)";
		await new Promise((done) => { const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true }); c.on("close", done); c.on("error", done); });
		if (!existsSync(file)) throw new Error("Couldn't take the screenshot.");
		return [{ type: "image", data: readFileSync(file).toString("base64"), mimeType: "image/jpeg" }];
	}
	throw new Error("There's no tool called " + name + ".");
}
// ------------------------------------------------------------------ the mouse and keyboard
// What a person at the computer does with their hands, in any app or game: one helper that stays running (a game gets
// its keys at once, not after a program starts each time), aware of the screen's scaling so a screenshot's pixels are
// the screen's. Keys go in as the keyboard's own scan codes, which games read.
const HANDS_CS = [
	"using System; using System.Collections.Generic; using System.Diagnostics; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices; using System.Text; using System.Threading; using System.Windows.Forms; using System.Windows.Automation; using System.Drawing.Drawing2D;",
	"public static class Hands {",
	"[StructLayout(LayoutKind.Sequential)] public struct MI { public int dx; public int dy; public uint data; public uint flags; public uint time; public IntPtr extra; }",
	"[StructLayout(LayoutKind.Sequential)] public struct KI { public ushort vk; public ushort scan; public uint flags; public uint time; public IntPtr extra; }",
	"[StructLayout(LayoutKind.Explicit)] public struct U { [FieldOffset(0)] public MI mi; [FieldOffset(0)] public KI ki; }",
	"[StructLayout(LayoutKind.Sequential)] public struct IN { public uint type; public U u; }",
	"[StructLayout(LayoutKind.Sequential)] public struct PT { public int x; public int y; }",
	"[StructLayout(LayoutKind.Sequential)] public struct RC { public int l; public int t; public int r; public int b; }",
	"public delegate bool EnumProc(IntPtr h, IntPtr p);",
	"[DllImport(\"user32.dll\")] static extern uint SendInput(uint n, IN[] i, int size);",
	"[DllImport(\"user32.dll\")] static extern bool SetCursorPos(int x, int y);",
	"[DllImport(\"user32.dll\")] static extern bool GetCursorPos(out PT p);",
	"[DllImport(\"user32.dll\")] static extern uint MapVirtualKey(uint c, uint t);",
	"[DllImport(\"user32.dll\")] static extern bool SetProcessDPIAware();",
	"[DllImport(\"user32.dll\")] static extern bool EnumWindows(EnumProc f, IntPtr p);",
	"[DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);",
	"[DllImport(\"user32.dll\")] static extern bool IsWindowVisible(IntPtr h);",
	"[DllImport(\"user32.dll\")] static extern bool IsIconic(IntPtr h);",
	"[DllImport(\"user32.dll\")] static extern bool GetWindowRect(IntPtr h, out RC r);",
	"[DllImport(\"user32.dll\")] static extern bool SetForegroundWindow(IntPtr h);",
	"[DllImport(\"user32.dll\")] static extern bool ShowWindow(IntPtr h, int c);",
	"[DllImport(\"user32.dll\")] static extern IntPtr GetForegroundWindow();",
	"[DllImport(\"user32.dll\")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);",
	"[DllImport(\"user32.dll\")] static extern int GetSystemMetrics(int i);",
	"static void Send(IN x) { if (SendInput(1, new IN[] { x }, Marshal.SizeOf(typeof(IN))) != 1) throw new Exception(\"Windows didn't take the input (a window run as administrator only takes input from programs run as administrator).\"); }",
	"static IN Mouse(int dx, int dy, int data, uint flags) { IN x = new IN(); x.type = 0; x.u.mi.dx = dx; x.u.mi.dy = dy; x.u.mi.data = unchecked((uint)data); x.u.mi.flags = flags; return x; }",
	"static IN Key(ushort vk, ushort scan, uint flags) { IN x = new IN(); x.type = 1; x.u.ki.vk = vk; x.u.ki.scan = scan; x.u.ki.flags = flags; return x; }",
	"public static void Init() { try { SetProcessDPIAware(); } catch { } }",
	"static string B64(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s)); }",
	"static string Un(string s) { return Encoding.UTF8.GetString(Convert.FromBase64String(s)); }",
	"static string Title(IntPtr h) { StringBuilder b = new StringBuilder(512); GetWindowText(h, b, 512); return b.ToString(); }",
	"static string App(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); try { return Process.GetProcessById((int)pid).ProcessName; } catch { return \"\"; } }",
	"static List<IntPtr> Wins() { List<IntPtr> l = new List<IntPtr>(); EnumWindows(delegate (IntPtr h, IntPtr p) { if (IsWindowVisible(h) && Title(h).Trim().Length > 0) { RC r; GetWindowRect(h, out r); if (IsIconic(h) || (r.r - r.l > 40 && r.b - r.t > 40)) l.Add(h); } return true; }, IntPtr.Zero); return l; }",
	"// ---- Celestin's own cursor and its stop bar: the user's pointer stays theirs, and the X stops everything at once",
	"public class Glass : Form {",
	" bool through;",
	" public Glass(bool t) { through = t; FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual; }",
	" protected override bool ShowWithoutActivation { get { return true; } }",
	" protected override CreateParams CreateParams { get { CreateParams p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80 | 0x8; if (through) p.ExStyle |= 0x20 | 0x80000; return p; } }",
	"}",
	"[DllImport(\"user32.dll\")] static extern short GetAsyncKeyState(int k);",
	"public static Glass Bar, Arrow; static Label BarText; static volatile bool FaceUp; static bool BarUp = true; static float Dpi = 1f; static int AX = -1, AY = -1;",
	"static Thread FaceThread; static ManualResetEvent FaceReady = new ManualResetEvent(false);",
	"static int Sc(double v) { return (int)Math.Round(v * Dpi); }",
	"static void RoundTop(Form f, int r) { GraphicsPath p = new GraphicsPath(); int w = f.Width, h = f.Height; p.AddArc(0, 0, r * 2, r * 2, 180, 90); p.AddArc(w - r * 2, 0, r * 2, r * 2, 270, 90); p.AddLine(w, r, w, h); p.AddLine(w, h, 0, h); p.CloseFigure(); f.Region = new Region(p); }",
	"public static void FaceBuild() {",
	" using (Graphics g = Graphics.FromHwnd(IntPtr.Zero)) Dpi = Math.Max(1f, g.DpiX / 96f);",
	" Bar = new Glass(false); Bar.BackColor = Color.FromArgb(18, 18, 24); Bar.Size = new Size(Sc(360), Sc(36));",
	" Bar.Paint += delegate (object s, PaintEventArgs e) { e.Graphics.SmoothingMode = SmoothingMode.AntiAlias; using (SolidBrush b = new SolidBrush(Color.FromArgb(167, 139, 250))) e.Graphics.FillEllipse(b, Sc(14), Sc(13), Sc(10), Sc(10)); };",
	" BarText = new Label(); BarText.ForeColor = Color.FromArgb(235, 235, 245); BarText.BackColor = Bar.BackColor; BarText.Font = new Font(\"Segoe UI\", 9f); BarText.AutoSize = false; BarText.AutoEllipsis = true; BarText.TextAlign = ContentAlignment.MiddleLeft; BarText.SetBounds(Sc(32), 0, Sc(360 - 32 - 46), Sc(36));",
	" Label x = new Label(); x.Text = \"\\u2715\"; x.ForeColor = Color.FromArgb(200, 200, 210); x.BackColor = Color.FromArgb(44, 44, 54); x.Font = new Font(\"Segoe UI\", 9f, FontStyle.Bold); x.TextAlign = ContentAlignment.MiddleCenter; x.Cursor = Cursors.Hand; x.SetBounds(Sc(360 - 40), Sc(6), Sc(30), Sc(24));",
	" x.MouseEnter += delegate { x.BackColor = Color.FromArgb(220, 50, 60); x.ForeColor = Color.White; };",
	" x.MouseLeave += delegate { x.BackColor = Color.FromArgb(44, 44, 54); x.ForeColor = Color.FromArgb(200, 200, 210); };",
	" x.Click += delegate { Halt = true; Console.Out.WriteLine(\"STOP\"); Console.Out.Flush(); BarText.Text = \"Stopped\"; };",
	" Bar.Controls.Add(BarText); Bar.Controls.Add(x); RoundTop(Bar, Sc(12));",
	" Arrow = new Glass(true); Arrow.BackColor = Color.FromArgb(255, 0, 255); Arrow.TransparencyKey = Arrow.BackColor; Arrow.Size = new Size(Sc(96), Sc(40));",
	" Arrow.Paint += delegate (object s, PaintEventArgs e) {",
	"  Graphics g = e.Graphics; g.SmoothingMode = SmoothingMode.None;",
	"  Point[] pts = new Point[] { new Point(Sc(1), Sc(1)), new Point(Sc(1), Sc(21)), new Point(Sc(6.5), Sc(16)), new Point(Sc(10), Sc(24)), new Point(Sc(13.5), Sc(22.5)), new Point(Sc(10), Sc(15)), new Point(Sc(17), Sc(15)) };",
	"  using (SolidBrush b = new SolidBrush(Color.FromArgb(139, 92, 246))) g.FillPolygon(b, pts);",
	"  using (Pen p = new Pen(Color.White, Math.Max(1f, Dpi))) g.DrawPolygon(p, pts);",
	"  Rectangle tag = new Rectangle(Sc(16), Sc(22), Sc(62), Sc(16));",
	"  using (SolidBrush b = new SolidBrush(Color.FromArgb(139, 92, 246))) g.FillRectangle(b, tag);",
	"  using (Font f = new Font(\"Segoe UI\", 7.5f, FontStyle.Bold)) TextRenderer.DrawText(g, \"Celestin\", f, tag, Color.White, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);",
	" };",
	" IntPtr h1 = Bar.Handle, h2 = Arrow.Handle;",
	"}",
	"static void FaceMain() { try { FaceBuild(); } catch { } FaceReady.Set(); Application.Run(); }",
	"static void OnUi(MethodInvoker m) { if (Bar == null || !Bar.IsHandleCreated) return; try { Bar.Invoke(m); } catch { } }",
	"// ---- the small Celestin icon beside the clock: the only thing that shows that it's on. Open it, stop it, turn it off",
	"static NotifyIcon Icon1; static ToolStripMenuItem Boot1;",
	"static void Said(string s) { Console.Out.WriteLine(s); Console.Out.Flush(); }",
	"static void UiUp() { if (FaceThread == null) { FaceThread = new Thread(FaceMain); FaceThread.SetApartmentState(ApartmentState.STA); FaceThread.IsBackground = true; FaceThread.Start(); } if (!FaceReady.WaitOne(3000) || Bar == null) throw new Exception(\"Celestin's bar didn't start.\"); }",
	"static void TrayOn(string pic, bool boot) {",
	" UiUp();",
	" OnUi(delegate {",
	"  if (Icon1 != null) { Boot1.Checked = boot; return; }",
	"  Icon1 = new NotifyIcon(); Icon1.Text = \"Celestin Hands Off is on\";",
	"  try { using (Bitmap b = new Bitmap(pic)) using (Bitmap s = new Bitmap(b, new Size(32, 32))) Icon1.Icon = System.Drawing.Icon.FromHandle(s.GetHicon()); } catch { Icon1.Icon = SystemIcons.Application; }",
	"  ContextMenuStrip m = new ContextMenuStrip();",
	"  m.Items.Add(\"Open Celestin\", null, delegate { Said(\"OPEN\"); });",
	"  m.Items.Add(\"Stop what it's doing\", null, delegate { Halt = true; Said(\"STOP\"); });",
	"  Boot1 = new ToolStripMenuItem(\"Start with Windows\"); Boot1.Checked = boot; Boot1.Click += delegate { Boot1.Checked = !Boot1.Checked; Said(Boot1.Checked ? \"BOOT 1\" : \"BOOT 0\"); }; m.Items.Add(Boot1);",
	"  m.Items.Add(new ToolStripSeparator());",
	"  m.Items.Add(\"Turn off\", null, delegate { Icon1.Visible = false; Said(\"QUIT\"); });",
	"  Icon1.ContextMenuStrip = m; Icon1.MouseClick += delegate (object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) Said(\"OPEN\"); };",
	"  Icon1.Visible = true;",
	" });",
	"}",
	"static void TrayOff() { OnUi(delegate { if (Icon1 != null) { Icon1.Visible = false; Icon1.Dispose(); Icon1 = null; } }); }",
	"// ---- one stroke of a drawing, along its points, smoothly and fast; the X (or the user's own button) ends it at once",
	"static volatile bool Halt;",
	"static string Stroke(string pts, double speed, string b) {",
	" string[] ps = pts.Split(' '); uint f = b == \"right\" ? 0x0008u : b == \"middle\" ? 0x0020u : 0x0002u; double lx = 0, ly = 0; bool down = false; Halt = false;",
	" try {",
	"  for (int i = 0; i < ps.Length; i++) {",
	"   string[] q = ps[i].Split(','); double x = double.Parse(q[0], System.Globalization.CultureInfo.InvariantCulture), y = double.Parse(q[1], System.Globalization.CultureInfo.InvariantCulture);",
	"   if (!down) { SetCursorPos((int)Math.Round(x), (int)Math.Round(y)); Thread.Sleep(16); Send(Mouse(0, 0, 0, f)); down = true; Thread.Sleep(12); lx = x; ly = y; if (ps.Length == 1) { Send(Mouse(1, 0, 0, 1)); Thread.Sleep(10); } continue; }",
	"   double d = Math.Sqrt((x - lx) * (x - lx) + (y - ly) * (y - ly)); int n = Math.Max(1, (int)Math.Ceiling(d / speed));",
	"   for (int k = 1; k <= n; k++) { if (Halt) return \"halted\"; double t = (double)k / n; int cx = (int)Math.Round(lx + (x - lx) * t), cy = (int)Math.Round(ly + (y - ly) * t); SetCursorPos(cx, cy); Send(Mouse(0, 0, 0, 1)); if (FaceUp && k % 3 == 0) { AX = cx; AY = cy; OnUi(delegate { Arrow.Location = new Point(cx + 2, cy + 2); }); } Thread.Sleep(4); }",
	"   lx = x; ly = y;",
	"  }",
	"  Thread.Sleep(12);",
	" } finally { if (down) Send(Mouse(0, 0, 0, f << 1)); }",
	" return \"drawn\";",
	"}",
	"static void FaceOn(string what, bool bar) {",
	" UiUp();",
	" OnUi(delegate {",
	"  BarText.Text = \"Celestin: \" + what;",
	"  Rectangle wa = Screen.PrimaryScreen.WorkingArea; Bar.Location = new Point(wa.Left + (wa.Width - Bar.Width) / 2, wa.Bottom - Bar.Height);",
	"  if (AX < 0) { AX = wa.Left + wa.Width / 2; AY = wa.Bottom - Bar.Height - Sc(60); }",
	"  Arrow.Location = new Point(AX - 1, AY - 1);",
	"  BarUp = bar; Bar.Visible = bar; Arrow.Visible = true; Bar.TopMost = true; Arrow.TopMost = true;",
	" });",
	" FaceUp = true;",
	"}",
	"static void FaceOff() { FaceUp = false; OnUi(delegate { Bar.Visible = false; Arrow.Visible = false; }); }",
	"static void Glide(int x, int y) {",
	" if (!FaceUp || Arrow == null) return;",
	" int sx = AX < 0 ? x : AX, sy = AY < 0 ? y : AY, n = Math.Max(1, Math.Min(10, (int)(Math.Sqrt((double)(x - sx) * (x - sx) + (double)(y - sy) * (y - sy)) / 50)));",
	" for (int i = 1; i <= n; i++) { double t = 1 - Math.Pow(1 - (double)i / n, 3); int cx = (int)(sx + (x - sx) * t), cy = (int)(sy + (y - sy) * t); OnUi(delegate { Arrow.Location = new Point(cx - 1, cy - 1); }); Thread.Sleep(9); }",
	" AX = x; AY = y;",
	"}",
	"// a click at one spot, the user's own pointer put back where it was (and never while they're holding their button down)",
	"static void Tap(int x, int y, string b, int n) {",
	" for (int i = 0; i < 100 && (GetAsyncKeyState(1) & 0x8000) != 0; i++) Thread.Sleep(20);",
	" PT was; GetCursorPos(out was);",
	" SetCursorPos(x, y); Thread.Sleep(45);",
	" uint f = b == \"right\" ? 0x0008u : b == \"middle\" ? 0x0020u : 0x0002u;",
	" for (int i = 0; i < n; i++) { Send(Mouse(0, 0, 0, f)); Thread.Sleep(30); Send(Mouse(0, 0, 0, f << 1)); if (i < n - 1) Thread.Sleep(60); }",
	" Thread.Sleep(25); SetCursorPos(was.x, was.y);",
	"}",
	"// what a spot on the screen is (its name and kind, through Windows' accessibility), before it's clicked",
	"static string Within(Func<string> f, int ms) { string r = \"\"; Thread t = new Thread(delegate () { try { r = f(); } catch { } }); t.IsBackground = true; t.Start(); t.Join(ms); return r ?? \"\"; }",
	"static string Kind(AutomationElement e) { try { return e.Current.ControlType.ProgrammaticName.Replace(\"ControlType.\", \"\"); } catch { return \"\"; } }",
	"static string What(int x, int y) {",
	" return Within(delegate () {",
	"  AutomationElement e = AutomationElement.FromPoint(new System.Windows.Point(x, y)); string k = Kind(e), nm = e.Current.Name ?? \"\";",
	"  for (int i = 0; i < 4 && nm.Trim().Length == 0; i++) { e = TreeWalker.ControlViewWalker.GetParent(e); if (e == null) break; nm = e.Current.Name ?? \"\"; }",
	"  return nm.Replace(\"\\t\", \" \").Replace(\"\\n\", \" \") + \"\\t\" + k;",
	" }, 900);",
	"}",
	"// controls by name in the front window (exactly, then partly), each with where it is: a click that can't miss",
	"static List<AutomationElement> Found = new List<AutomationElement>(); public static IntPtr FindRoot = IntPtr.Zero;",
	"[DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string w);",
	"static string Find(string q, int max) {",
	" Found.Clear(); string ql = q.Trim().ToLowerInvariant();",
	" if (ql.Length == 0) return \"\";",
	" AutomationElement root; try { root = AutomationElement.FromHandle(FindRoot != IntPtr.Zero ? FindRoot : GetForegroundWindow()); } catch { return \"\"; }",
	" List<KeyValuePair<int, AutomationElement>> hits = new List<KeyValuePair<int, AutomationElement>>();",
	" try { foreach (AutomationElement e in root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.NameProperty, q.Trim(), PropertyConditionFlags.IgnoreCase))) hits.Add(new KeyValuePair<int, AutomationElement>(30, e)); } catch { }",
	" if (hits.Count == 0) {",
	"  Queue<AutomationElement> todo = new Queue<AutomationElement>(); todo.Enqueue(root); int seen = 0; Stopwatch sw = Stopwatch.StartNew();",
	"  while (todo.Count > 0 && seen < 4000 && sw.ElapsedMilliseconds < 2500) {",
	"   AutomationElement e = todo.Dequeue(); seen++;",
	"   string nm = \"\"; try { nm = (e.Current.Name ?? \"\").ToLowerInvariant(); } catch { }",
	"   if (nm.Length > 0 && nm.Contains(ql)) hits.Add(new KeyValuePair<int, AutomationElement>(nm.StartsWith(ql) ? 20 : 10, e));",
	"   try { AutomationElement c = TreeWalker.ControlViewWalker.GetFirstChild(e); while (c != null) { todo.Enqueue(c); c = TreeWalker.ControlViewWalker.GetNextSibling(c); } } catch { }",
	"  }",
	" }",
	" List<KeyValuePair<int, AutomationElement>> ok = new List<KeyValuePair<int, AutomationElement>>();",
	" foreach (KeyValuePair<int, AutomationElement> h in hits) { int s = h.Key; try { if (h.Value.Current.IsOffscreen) s -= 8; if (!h.Value.Current.IsEnabled) s -= 4; if (h.Value.Current.BoundingRectangle.IsEmpty) continue; } catch { continue; } ok.Add(new KeyValuePair<int, AutomationElement>(s, h.Value)); }",
	" ok.Sort(delegate (KeyValuePair<int, AutomationElement> p1, KeyValuePair<int, AutomationElement> p2) { return p2.Key.CompareTo(p1.Key); });",
	" StringBuilder o = new StringBuilder();",
	" for (int i = 0; i < ok.Count && i < max; i++) {",
	"  AutomationElement e = ok[i].Value; System.Windows.Rect r = e.Current.BoundingRectangle; Found.Add(e);",
	"  o.Append(i + \"\\t\" + (e.Current.Name ?? \"\").Replace(\"\\t\", \" \").Replace(\"\\n\", \" \") + \"\\t\" + Kind(e) + \"\\t\" + (int)r.X + \" \" + (int)r.Y + \" \" + (int)r.Width + \" \" + (int)r.Height + \"\\t\" + (e.Current.IsOffscreen ? \"hidden\" : \"shown\") + \"\\n\");",
	" }",
	" return o.ToString();",
	"}",
	"// press a found control the way Windows' accessibility does (no pointer needed), or click its middle when it can't be pressed",
	"// where a control is, scrolled into sight first when it isn't (a click on something out of sight would hit whatever is there)",
	"static System.Windows.Rect Seen(AutomationElement e) { object p; if (e.Current.IsOffscreen && e.TryGetCurrentPattern(ScrollItemPattern.Pattern, out p)) { ((ScrollItemPattern)p).ScrollIntoView(); Thread.Sleep(150); } System.Windows.Rect r = e.Current.BoundingRectangle; if (r.IsEmpty || e.Current.IsOffscreen) throw new Exception(\"\\\"\" + e.Current.Name + \"\\\" is out of sight: scroll to it first.\"); return r; }",
	"static string Spot(int i) { if (i < 0 || i >= Found.Count) throw new Exception(\"That control isn't in the last find: find it again.\"); System.Windows.Rect r = Seen(Found[i]); return (int)(r.X + r.Width / 2) + \" \" + (int)(r.Y + r.Height / 2); }",
	"static string Hit(int i) {",
	" if (i < 0 || i >= Found.Count) throw new Exception(\"That control isn't in the last find: find it again.\");",
	" if (!Found[i].Current.IsEnabled) throw new Exception(\"\\\"\" + Found[i].Current.Name + \"\\\" is greyed out right now, so it can't be pressed.\");",
	" AutomationElement e = Found[i]; string nm = e.Current.Name ?? \"\"; object p;",
	" if (e.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { InvokePattern ip = (InvokePattern)p; bool bad = false; Thread t = new Thread(delegate () { try { ip.Invoke(); } catch { bad = true; } }); t.IsBackground = true; t.Start(); t.Join(3000); if (!bad) return \"pressed\"; }",
	" if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { ((SelectionItemPattern)p).Select(); return \"selected\"; }",
	" if (e.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { ((TogglePattern)p).Toggle(); return \"switched\"; }",
	" if (e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p)) { ExpandCollapsePattern x = (ExpandCollapsePattern)p; if (x.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) x.Expand(); else x.Collapse(); return \"opened\"; }",
	" System.Windows.Rect r = Seen(e); Tap((int)(r.X + r.Width / 2), (int)(r.Y + r.Height / 2), \"left\", 1); return \"clicked\";",
	"}",
	"// (an app from the Store shows as ApplicationFrameHost: the app inside it is the one that counts)",
	"[DllImport(\"user32.dll\")] static extern bool EnumChildWindows(IntPtr h, EnumProc f, IntPtr p);",
	"[DllImport(\"user32.dll\")] static extern int GetWindowLong(IntPtr h, int i);",
	"[DllImport(\"dwmapi.dll\")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);",
	"static string RealApp(IntPtr h) { string a = App(h); if (a != \"ApplicationFrameHost\") return a; uint me; GetWindowThreadProcessId(h, out me); string got = a; EnumChildWindows(h, delegate (IntPtr c, IntPtr p) { uint q; GetWindowThreadProcessId(c, out q); if (q == me) return true; try { got = Process.GetProcessById((int)q).ProcessName; } catch { } return false; }, IntPtr.Zero); return got; }",
	"// the user's camera, stream and photos: an app that shows them, or a folder of them",
	"public static string AlsoPrivate = \"\";",
	"static bool Private(IntPtr h) { string a = RealApp(h).ToLowerInvariant(), t = Title(h).Trim().ToLowerInvariant(); if (AlsoPrivate.Length > 0 && a == AlsoPrivate) return true; if (a == \"windowscamera\" || a == \"obs64\" || a == \"obs32\" || a == \"obs\" || a.StartsWith(\"streamlabs\") || a == \"photos\" || a == \"microsoft.photos\") return true; return a == \"explorer\" && (t == \"pictures\" || t == \"camera roll\" || t == \"screenshots\" || t == \"saved pictures\"); }",
	"// paints over whatever part of them is showing (what other windows cover isn't showing; a see-through overlay covers nothing)",
	"public static bool Hide(Graphics g, int l, int t) {",
	" Region vis = new Region(); vis.MakeEmpty(); Region over = new Region(); over.MakeEmpty(); bool any = false;",
	" foreach (IntPtr h in Wins()) {",
	"  if (IsIconic(h)) continue; int cloaked = 0; try { DwmGetWindowAttribute(h, 14, out cloaked, 4); } catch { } if (cloaked != 0) continue;",
	"  RC r; GetWindowRect(h, out r); Rectangle q = Rectangle.FromLTRB(r.l, r.t, r.r, r.b);",
	"  if (Private(h)) { Region v = new Region(q); v.Exclude(over); vis.Union(v); any = true; }",
	"  if ((GetWindowLong(h, -20) & (0x80000 | 0x20)) == 0) { q.Inflate(-8, -8); over.Union(q); }",
	" }",
	" if (!any) return false;",
	" vis.Translate(-l, -t); if (vis.IsEmpty(g)) return false;",
	" using (SolidBrush b = new SolidBrush(Color.FromArgb(24, 24, 30))) g.FillRegion(b, vis);",
	" return true;",
	"}",
	"public static string Run(string line) {",
	" string[] a = line.Split(' ');",
	" switch (a[0]) {",
	"  case \"face\": FaceOn(Un(a[1]), a.Length < 3 || a[2] != \"0\"); return \"OK\";",
	"  case \"faceoff\": FaceOff(); return \"OK\";",
	"  case \"tray\": TrayOn(Un(a[1]), a[2] == \"1\"); return \"OK\";",
	"  case \"stroke\": return \"OK \" + Stroke(Un(a[1]), double.Parse(a[2], System.Globalization.CultureInfo.InvariantCulture), a.Length > 3 ? a[3] : \"left\");",
	"  case \"veil\": { if (FaceUp) { bool v = a[1] == \"1\"; OnUi(delegate { Bar.Visible = v && BarUp; Arrow.Visible = v; }); if (!v) Thread.Sleep(40); } return \"OK\"; }",
	"  case \"ai\": Glide(int.Parse(a[1]), int.Parse(a[2])); return \"OK\";",
	"  case \"tap\": Tap(int.Parse(a[1]), int.Parse(a[2]), a[3], int.Parse(a[4])); return \"OK\";",
	"  case \"at\": return \"OK \" + B64(What(int.Parse(a[1]), int.Parse(a[2])));",
	"  case \"find\": { string q = Un(a[1]); int mx = int.Parse(a[2]); return \"OK \" + B64(Within(delegate () { return Find(q, mx); }, 6000)); }",
	"  case \"hit\": return \"OK \" + Hit(int.Parse(a[1]));",
	"  case \"spot\": return \"OK \" + Spot(int.Parse(a[1]));",
	"  case \"fg\": { IntPtr w = GetForegroundWindow(); return \"OK \" + B64(Title(w) + \"\\t\" + RealApp(w) + \"\\t\" + (Private(w) ? \"private\" : \"\")); }",
	"  case \"move\": Send(Mouse(int.Parse(a[1]), int.Parse(a[2]), 0, 0x0001)); return \"OK\";",
	"  case \"to\": SetCursorPos(int.Parse(a[1]), int.Parse(a[2])); return \"OK\";",
	"  case \"btn\": { uint f = a[1] == \"right\" ? 0x0008u : a[1] == \"middle\" ? 0x0020u : 0x0002u; if (a[2] == \"up\") f = f << 1; Send(Mouse(0, 0, 0, f)); return \"OK\"; }",
	"  case \"wheel\": Send(Mouse(0, 0, int.Parse(a[1]) * 120, a.Length > 2 && a[2] == \"h\" ? 0x1000u : 0x0800u)); return \"OK\";",
	"  case \"key\": { ushort vk = ushort.Parse(a[1]); ushort sc = (ushort)MapVirtualKey(vk, 0); uint f = (sc != 0 ? 0x0008u : 0u) | (a[2] == \"up\" ? 0x0002u : 0u) | (a[3] == \"1\" ? 0x0001u : 0u); Send(Key(vk, sc, f)); return \"OK\"; }",
	"  case \"text\": { foreach (char c in Un(a[1])) { if (c == '\\r') continue; if (c == '\\n') { ushort e = (ushort)MapVirtualKey(13, 0); Send(Key(13, e, 0)); Send(Key(13, e, 2)); continue; } Send(Key(0, c, 0x0004)); Send(Key(0, c, 0x0006)); System.Threading.Thread.Sleep(4); } return \"OK\"; }",
	"  case \"pos\": { PT p; GetCursorPos(out p); return \"OK \" + p.x + \" \" + p.y; }",
	"  case \"wins\": { IntPtr fg = GetForegroundWindow(); StringBuilder o = new StringBuilder(); foreach (IntPtr h in Wins()) { RC r; GetWindowRect(h, out r); o.Append((h == fg ? \"* \" : \"\") + Title(h).Replace(\"\\n\", \" \") + \"  [\" + App(h) + (IsIconic(h) ? \", minimized\" : \", \" + (r.r - r.l) + \"x\" + (r.b - r.t)) + \"]\\n\"); } return \"OK \" + B64(o.ToString()); }",
	"  case \"focus\": { string q = Un(a[1]).ToLowerInvariant(); IntPtr best = IntPtr.Zero; foreach (IntPtr h in Wins()) { string t = Title(h).ToLowerInvariant(); if (t.Contains(q) || App(h).ToLowerInvariant() == q) { best = h; break; } } if (best == IntPtr.Zero) return \"ERR No open window has \" + Un(a[1]) + \" in its title: see windows.\"; if (IsIconic(best)) ShowWindow(best, 9); Send(Key(0x12, (ushort)MapVirtualKey(0x12, 0), 0)); Send(Key(0x12, (ushort)MapVirtualKey(0x12, 0), 2)); SetForegroundWindow(best); System.Threading.Thread.Sleep(250); if (GetForegroundWindow() != best) { ShowWindow(best, 5); SetForegroundWindow(best); System.Threading.Thread.Sleep(300); } if (GetForegroundWindow() != best) return \"ERR Windows didn't let \" + Title(best) + \" come to the front, so nothing was typed or clicked: ask the user to click on it once.\"; return \"OK \" + B64(Title(best)); }",
	"  case \"shot\": { int l = GetSystemMetrics(76), t = GetSystemMetrics(77), w = GetSystemMetrics(78), h = GetSystemMetrics(79); int mw = int.Parse(a[2]); bool part = a.Length > 7, hid = false;",
	"   if (part) { int x0 = Math.Max(l, int.Parse(a[4])), y0 = Math.Max(t, int.Parse(a[5])), x1 = Math.Min(l + w, int.Parse(a[4]) + int.Parse(a[6])), y1 = Math.Min(t + h, int.Parse(a[5]) + int.Parse(a[7])); if (x1 - x0 < 8 || y1 - y0 < 8) throw new Exception(\"That part isn't on the screen.\"); l = x0; t = y0; w = x1 - x0; h = y1 - y0; }",
	"   int ow = part ? Math.Min(mw, w * 3) : Math.Min(mw, w), oh = (int)Math.Round(h * (double)ow / w);",
	"   using (Bitmap m = new Bitmap(w, h)) { using (Graphics g = Graphics.FromImage(m)) { g.CopyFromScreen(l, t, 0, 0, m.Size); if (a[3] == \"1\") hid = Hide(g, l, t); } using (Bitmap s = new Bitmap(ow, oh)) { using (Graphics g = Graphics.FromImage(s)) { g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic; g.DrawImage(m, 0, 0, ow, oh); } ImageCodecInfo jpg = null; foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == \"image/jpeg\") jpg = c; EncoderParameters ep = new EncoderParameters(1); ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 82L); s.Save(Un(a[1]), jpg, ep); } }",
	"   return \"OK \" + l + \" \" + t + \" \" + w + \" \" + h + \" \" + ow + \" \" + oh + \" \" + (hid ? \"1\" : \"0\"); }",
	" }",
	" return \"ERR There's no step called \" + a[0];",
	"}",
	"}",
].join("\n");
const HANDS_PS = "$ErrorActionPreference = 'Stop'\nAdd-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase -TypeDefinition @'\n" + HANDS_CS + "\n'@\n[Hands]::Init()\n[Console]::Out.WriteLine('READY')\nwhile ($true) { $l = [Console]::In.ReadLine(); if ($l -eq $null) { break }; try { $r = [Hands]::Run($l) } catch { $r = 'ERR ' + $_.Exception.Message }; [Console]::Out.WriteLine($r) }\n";
let HANDS = null, SHOT = null;
function hands() {
	if (HANDS && !HANDS.dead) return HANDS;
	const file = join(tmpdir(), "celestin-hands-" + process.pid + ".ps1");
	writeFileSync(file, HANDS_PS);
	const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
	const h = { c, file, q: [], buf: "", err: "", dead: false };
	h.ready = new Promise((ok) => { h.isReady = ok; });
	c.stdout.on("data", (d) => {
		h.buf += d;
		for (let i; (i = h.buf.indexOf("\n")) >= 0; ) {
			const line = h.buf.slice(0, i).trim();
			h.buf = h.buf.slice(i + 1);
			if (line === "READY") { h.isReady(true); try { unlinkSync(file); } catch {} }
			else if (line === "STOP") DESK.stopAt = Date.now();
			else if (line === "OPEN") openCelestin();
			else if (line === "QUIT") process.exit(0);
			else if (/^BOOT [01]$/.test(line)) startWithWindows(line.endsWith("1")).catch(() => {});
			else if (/^(OK|ERR)\b/.test(line)) { const w = h.q.shift(); if (w) w(line); }
		}
	});
	c.stderr.on("data", (d) => { h.err = (h.err + d).slice(-2000); });
	const gone = () => { h.dead = true; h.isReady(false); for (const w of h.q.splice(0)) w("ERR The mouse and keyboard helper stopped" + (h.err ? ": " + h.err.trim().split("\n").pop() : ".")); try { unlinkSync(file); } catch {} };
	c.on("exit", gone);
	c.on("error", gone);
	HANDS = h;
	return h;
}
async function hand(cmd) {
	// (CELESTIN_HANDS_DRY: a test of the steps that sends nothing, the pointer kept in memory)
	if (process.env.CELESTIN_HANDS_DRY && /^(move|to|btn|wheel|key|text|focus|pos|face|faceoff|veil|ai|tap|at|find|hit|fg|shot|spot|stroke|tray)\b/.test(cmd)) {
		const D = hand.dry || (hand.dry = { x: 500, y: 500, log: [] }), p = cmd.split(" ");
		D.log.push(cmd.slice(0, 80));
		if (p[0] === "to") { D.x = +p[1]; D.y = +p[2]; }
		if (p[0] === "move") { D.x += +p[1]; D.y += +p[2]; }
		if (p[0] === "shot") { writeFileSync(unb64(p[1]), Buffer.from("dry")); const [X, Y, W, H] = p.slice(4).map(Number); return p.length > 7 ? [X, Y, W, H, Math.min(1280, W * 3), Math.round((H * Math.min(1280, W * 3)) / W), 0].join(" ") : "0 0 1920 1080 1280 720 " + (p[3] === "1" && process.env.CELESTIN_HANDS_DRY_PRIVATE ? 1 : 0); }
		// (the user pressing X on the bar as Celestin's cursor moves)
		if (process.env.CELESTIN_HANDS_DRY_STOP && cmd.startsWith(process.env.CELESTIN_HANDS_DRY_STOP)) setTimeout(() => { DESK.stopAt = Date.now(); }, 60);
		if (p[0] === "spot") return "140 115";
		if (p[0] === "at") return b64((process.env.CELESTIN_HANDS_DRY_AT || "Dry button") + "\tButton");
		if (p[0] === "find") return unb64(p[1]) === "nothing" ? "" : b64("0\t" + (process.env.CELESTIN_HANDS_DRY_AT || unb64(p[1])) + "\tButton\t100 100 80 30\tshown\n");
		if (p[0] === "hit") return "pressed";
		if (p[0] === "fg") return b64("Dry window\tdry\t" + (process.env.CELESTIN_HANDS_DRY_PRIVATE ? "private" : ""));
		return p[0] === "pos" ? D.x + " " + D.y : p[0] === "focus" ? p[1] : "";
	}
	if (!WIN) return (await import("./hands-unix.mjs")).handUnix(cmd);
	const h = hands();
	if (!(await Promise.race([h.ready, sleep(60000).then(() => false)]))) throw new Error("The mouse and keyboard helper didn't start" + (h.err ? ": " + h.err.trim().split("\n").pop() : "."));
	return new Promise((ok, no) => {
		const t = setTimeout(() => no(new Error("The mouse and keyboard helper didn't answer.")), 30000);
		h.q.push((line) => { clearTimeout(t); if (line.startsWith("ERR")) no(new Error(line.slice(4).trim() || "That didn't work.")); else ok(line.replace(/^OK ?/, "")); });
		h.c.stdin.write(cmd + "\n");
	});
}
process.on("exit", () => { if (HANDS && !HANDS.dead) { try { HANDS.c.kill(); } catch {} try { unlinkSync(HANDS.file); } catch {} } });
// (Celestin's bar on the desktop: up while it works; the X sets stopAt, and the next step stops)
const DESK = { up: false, stopAt: 0, idle: null };
const halted = () => DESK.stopAt || (ASKER.getStore() || {}).gone;
const STOP_SAID = "STOPPED: the user pressed X on Celestin's bar. Do nothing more with the mouse or keyboard until they ask again. Tell them in one line what was done before they stopped it; if they ask to undo it, undo exactly that (close what it opened, go back, ctrl+z).";
const stopErr = () => { DESK.stopAt = 0; return Object.assign(new Error(STOP_SAID), { stopped: true }); };
const nap = async (ms) => { const end = Date.now() + ms; for (;;) { if (halted()) throw stopErr(); const left = end - Date.now(); if (left <= 0) return; await sleep(Math.min(40, left)); } };
// (their camera, stream, photos and screenshots: never opened or clicked unless the user named them in their own words,
// so a misclick can't put something private on a stream)
const TOUCHY = /^(?:(?:open|start|show|turn on|launch|view|my|your|the|all|see)\s+)*(?:camera|webcam|video capture device|obs(?:64| studio)?(?:\s+\d.*)?|streamlabs(?: desktop)?|photos|pictures|camera roll|gallery|screenshots|recent\s+(?:images?|photos?|pictures?|files?|uploads?|screenshots?))(?:\s*[-:|(].*)?$/i;
const TOUCHY_PATH = /(^|[\\/])(pictures|camera roll|screenshots|saved pictures)([\\/]|$)|ms-photos:|microsoft\.windows\.(camera|photos)|(^|[\\/\s"'])(obs64|obs32|streamlabs[^\\/]*)(\.exe|\.lnk)?["']?\s*$/i;
const touchy = (x) => TOUCHY.test(String(x || "").trim());
const touchyPath = (x) => touchy(x) || TOUCHY_PATH.test(String(x || ""));
// (and never worked in while it's the window in front)
async function notPrivate(a) { if (a.user_named) return; const [title, , priv] = unb64(await hand("fg").catch(() => "")).split("\t"); if (priv) throw touchyErr("the window in front (\"" + title + "\")"); }
const touchyErr = (what) => new Error("NOT DONE: " + what + " is the user's camera, stream, photos or screenshots, and they didn't name it in their own words, so nothing was opened or clicked. Find the control the job needs by its name (click {name}), or ask them.");
const SEEN = join(homedir(), ".celestin", "seen");
let seenN = 0;
async function seeIt(file) {
	if (process.env.CELESTIN_HANDS_DRY) { try { unlinkSync(file); } catch {} return; }
	const t = Date.now(), to = join(SEEN, t + ".jpg");
	try { mkdirSync(SEEN, { recursive: true }); writeFileSync(to, readFileSync(file)); } catch { return; } finally { try { unlinkSync(file); } catch {} }
	const [title, app] = unb64(await hand("fg").catch(() => "")).split("\t");
	appendFileSync(join(SEEN, "index.jsonl"), JSON.stringify({ t, title: String(title || "").slice(0, 200), app: String(app || "").slice(0, 60) }) + "\n");
	if (++seenN % 40 === 1) {
		let rows = [];
		try { rows = readFileSync(join(SEEN, "index.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return; }
		if (rows.length <= 600) return;
		for (const r of rows.slice(0, rows.length - 500)) { try { unlinkSync(join(SEEN, r.t + ".jpg")); } catch {} }
		writeFileSync(join(SEEN, "index.jsonl"), rows.slice(-500).map((r) => JSON.stringify(r)).join("\n") + "\n");
	}
}
function recallScreen(a) {
	if (a.forget) { let n = 0; try { for (const x of readdirSync(SEEN)) { unlinkSync(join(SEEN, x)); n++; } } catch {} return text("Forgot everything Celestin had seen on this screen (" + n + " files)."); }
	let all = [];
	try { all = readFileSync(join(SEEN, "index.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => existsSync(join(SEEN, r.t + ".jpg"))); } catch {}
	if (!all.length) return text("Nothing seen on this screen yet (Celestin remembers what it sees with screenshot and act).");
	const words = String(a.query || "").toLowerCase().split(/\s+/).filter(Boolean);
	let rows = words.length ? all.filter((r) => words.every((w) => (r.title + " " + r.app).toLowerCase().includes(w))) : all;
	const when = (r) => new Date(r.t).toLocaleString();
	if (!rows.length) { const seen = [...new Map(all.slice(-200).map((r) => [r.title, r])).values()].slice(-20); return text("Nothing seen in a window like \"" + a.query + "\". Windows seen lately, newest last:\n" + seen.map((r) => when(r) + ": " + r.title + " (" + r.app + ")").join("\n")); }
	if (Number(a.minutes_ago) > 0) { const at = Date.now() - Number(a.minutes_ago) * 60e3; rows = [...rows].sort((x, y) => Math.abs(x.t - at) - Math.abs(y.t - at)).slice(0, 4).sort((x, y) => x.t - y.t); } else rows = rows.slice(-4);
	const out = [];
	for (const r of rows) { out.push({ type: "image", data: readFileSync(join(SEEN, r.t + ".jpg")).toString("base64"), mimeType: "image/jpeg" }); out.push({ type: "text", text: "Seen " + when(r) + " in \"" + r.title + "\" (" + r.app + ")." }); }
	return out;
}
const privateRunning = () => new Promise((done) => { let o = ""; const c = spawn("tasklist.exe", ["/fo", "csv", "/nh"], { windowsHide: true }); c.stdout.on("data", (d) => (o += d)); c.on("close", () => done(/"(obs(64|32)?|WindowsCamera|Streamlabs[^"]*|Microsoft\.Photos|Photos)\.exe"/i.test(o))); c.on("error", () => done(true)); });
// the screen over time: that many pictures, a set time apart
async function watchNow(a) {
	const n = Math.max(2, Math.min(8, Math.round(Number(a.frames) || 2))), gap = Math.max(100, Math.min(3000, Number(a.every_ms) || 500)), t0 = Date.now(), out = [];
	for (let i = 0; i < n; i++) {
		if (i) await sleep(Math.max(0, t0 + i * gap - Date.now()));
		const p = await shotNow({ named: !!a.user_named });
		out.push(p[0], { type: "text", text: "Frame " + (i + 1) + " of " + n + ", at +" + (Date.now() - t0) + " ms." });
	}
	out.push({ type: "text", text: "act's x and y are pixels in the last frame." });
	return out;
}
// a control by its name in the front window: listed, or pressed (never one of the touchy places unasked)
async function named(st, a, list) {
	const q = String(st.name || "").trim().slice(0, 120);
	if (!q) throw new Error("Give the control's name.");
	const ls = unb64(await hand("find " + b64(q) + " 8")).split("\n").filter(Boolean).map((l) => { const [i, name, kind, box, vis] = l.split("\t"), [x, y, w, h] = String(box || "").split(" ").map(Number); return { i: Number(i), name, kind, x, y, w, h, vis }; });
	if (list) return ls;
	if (!ls.length) throw new Error("There's no control named like \"" + q + "\" in the front window (it may not be open yet, or be called something else): take a screenshot, or find a shorter part of its name.");
	const c = ls[Math.max(0, Math.min(ls.length - 1, (Number(st.nth) || 1) - 1))];
	if (touchy(c.name) && !a.user_named) throw touchyErr("\"" + c.name + "\"");
	if (DESK.up) await hand("ai " + Math.round(c.x + c.w / 2) + " " + Math.round(c.y + c.h / 2));
	const d = String(st.do || "click").toLowerCase(), b = d === "right" ? "right" : /^(right|middle)$/.test(String(st.button || "")) ? String(st.button) : "left", n = d === "double" ? 2 : Math.max(1, Math.min(3, Number(st.count) || 1));
	let how = "";
	if (b === "left" && n === 1) how = await hand("hit " + c.i);
	else { await hand("tap " + (await hand("spot " + c.i)) + " " + b + " " + n); how = b === "left" ? "double-clicked" : b + "-clicked"; }
	return how.charAt(0).toUpperCase() + how.slice(1) + " \"" + c.name + "\" (" + c.kind + ")" + (ls.length > 1 ? ", number " + (ls.indexOf(c) + 1) + " of " + ls.length + " that matched" : "") + ".";
}
const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64"), unb64 = (s) => Buffer.from(String(s || ""), "base64").toString("utf8");
// the screen as a picture no wider than a model reads it whole (the picture's pixels are what act's x and y mean)
// (named: they named their camera, stream or photos, so nothing is painted over. area: a part of the last picture, enlarged)
async function shotNow({ named, area, keep } = {}) {
	if (await cardOnScreen()) throw new Error(CARD_SHOWN);
	const file = join(tmpdir(), "andromeda-screen-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7) + ".jpg");
	let part = "";
	if (area && !SHOT) await shotNow({ named, keep: false });
	if (area) part = " " + [SHOT.l + area.x / SHOT.s, SHOT.t + area.y / SHOT.s, area.w / SHOT.s, area.h / SHOT.s].map(Math.round).join(" ");
	if (DESK.up) await hand("veil 0").catch(() => {});
	let got;
	try { got = await hand("shot " + b64(file) + " 1280 " + (named ? "0" : "1") + part); } finally { if (DESK.up) await hand("veil 1").catch(() => {}); }
	const [l, t, w, h, ow, oh, hid] = got.split(" ").map(Number);
	SHOT = { l, t, w, h, ow, oh, s: ow / w };
	const data = readFileSync(file).toString("base64");
	if (keep === false) { try { unlinkSync(file); } catch {} } else seeIt(file).catch(() => {});
	return [{ type: "image", data, mimeType: "image/jpeg" }, { type: "text", text: (area ? "That part of the screen, enlarged" : "The screen") + ", as a " + ow + " x " + oh + " picture: act's x and y are pixels in it." + (hid ? " The dark area is the user's camera, stream or photos, hidden from you on purpose: they didn't ask about it, so leave it alone." : "") }];
}
const VK = { backspace: 8, tab: 9, enter: 13, return: 13, shift: 16, ctrl: 17, control: 17, alt: 18, pause: 19, capslock: 20, esc: 27, escape: 27, space: 32, spacebar: 32, pageup: 33, pagedown: 34, end: 35, home: 36, left: 37, up: 38, right: 39, down: 40, printscreen: 44, insert: 45, delete: 46, del: 46, win: 91, windows: 91, meta: 91, cmd: 91, menu: 93, numlock: 144, scrolllock: 145, lshift: 160, rshift: 161, lctrl: 162, rctrl: 163, lalt: 164, ralt: 165, ";": 186, "=": 187, plus: 187, ",": 188, "-": 189, minus: 189, ".": 190, "/": 191, "`": 192, "[": 219, "\\": 220, "]": 221, "'": 222 };
const EXTENDED = new Set([33, 34, 35, 36, 37, 38, 39, 40, 45, 46, 91, 93, 163, 165]);
const MOUSE_KEY = { mouse_left: "left", mouse1: "left", lmb: "left", left_click: "left", mouse_right: "right", mouse2: "right", rmb: "right", right_click: "right", mouse_middle: "middle", mouse3: "middle" };
function keyOf(k) {
	const s = String(k).trim().toLowerCase().replace(/\s+/g, "");
	if (MOUSE_KEY[s]) return { mouse: MOUSE_KEY[s] };
	if (/^[a-z0-9]$/.test(s)) return { vk: s.toUpperCase().charCodeAt(0) };
	if (/^f([1-9]|1\d|2[0-4])$/.test(s)) return { vk: 111 + Number(s.slice(1)) };
	if (/^num(pad)?\d$/.test(s)) return { vk: 96 + Number(s.slice(-1)) };
	if (s in VK) return { vk: VK[s] };
	if (s === "arrowup" || s === "arrowdown" || s === "arrowleft" || s === "arrowright") return { vk: VK[s.slice(5)] };
	throw new Error("There's no key called \"" + k + "\" (keys are named like w, space, shift, ctrl, enter, esc, tab, up, f5, mouse_left).");
}
const keysOf = (k) => String(k || "").split("+").filter((x) => x.trim()).map(keyOf);
const keyId = (k) => (k.mouse ? "m:" + k.mouse : "k:" + k.vk);
async function keyDown(k) { if (k.mouse) await hand("btn " + k.mouse + " down"); else await hand("key " + k.vk + " down " + (EXTENDED.has(k.vk) ? 1 : 0)); }
async function keyUp(k) { if (k.mouse) await hand("btn " + k.mouse + " up"); else await hand("key " + k.vk + " up " + (EXTENDED.has(k.vk) ? 1 : 0)); }
// A drawing as strokes of the mouse: lines given as points, or an SVG (the way a model describes any picture best), fitted
// into the part of the picture given, drawn one stroke at a time. Works in any app or game that draws with the mouse
function strokesOf(st) {
	const out = [], add = (pts) => { if (pts.length) out.push(pts); };
	for (const s of Array.isArray(st.strokes) ? st.strokes : []) { const n = (Array.isArray(s) ? s.flat() : String(s).match(/-?[\d.]+/g) || []).map(Number).filter(Number.isFinite), p = []; for (let i = 0; i + 1 < n.length; i += 2) p.push([n[i], n[i + 1]]); add(p); }
	const svg = String(st.svg || "");
	const at = (tag, k, d = 0) => { const m = new RegExp("(?:^|\\s)" + k + "\\s*=\\s*[\"']([^\"']*)", "i").exec(tag); return m ? parseFloat(m[1]) : d; };
	for (const m of svg.matchAll(/<(path|line|polyline|polygon|rect|circle|ellipse)\b([^>]*)>/gi)) {
		const t = m[1].toLowerCase(), g = m[2];
		if (t === "path") { const d = /(?:^|\s)d\s*=\s*["']([^"']*)/i.exec(g); if (d) for (const p of pathPoints(d[1])) add(p); }
		else if (t === "line") add([[at(g, "x1"), at(g, "y1")], [at(g, "x2"), at(g, "y2")]]);
		else if (t === "rect") { const x = at(g, "x"), y = at(g, "y"), w = at(g, "width"), h = at(g, "height"); add([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]); }
		else if (t === "circle" || t === "ellipse") { const cx = at(g, "cx"), cy = at(g, "cy"), rx = at(g, t === "circle" ? "r" : "rx"), ry = at(g, t === "circle" ? "r" : "ry"), p = []; for (let i = 0; i <= 40; i++) p.push([cx + rx * Math.cos((i / 20) * Math.PI), cy + ry * Math.sin((i / 20) * Math.PI)]); add(p); }
		else { const n = (/points\s*=\s*["']([^"']*)/i.exec(g) || ["", ""])[1].match(/-?[\d.]+/g) || [], p = []; for (let i = 0; i + 1 < n.length; i += 2) p.push([+n[i], +n[i + 1]]); if (t === "polygon" && p.length) p.push(p[0]); add(p); }
	}
	// (the SVG's own frame, so a picture keeps its shape and its margins)
	const vb = /viewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(svg);
	return { strokes: out.slice(0, 600), box: vb ? vb.slice(1).map(Number) : null };
}
// an SVG path as points: every command it has (moves, lines, curves, arcs), curves cut into short lines
function pathPoints(d) {
	const tk = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || [], out = [];
	let i = 0, c = "", x = 0, y = 0, sx = 0, sy = 0, px = 0, py = 0, pc = "", cur = [];
	const n = () => Number(tk[i++]), put = (a, b) => { x = a; y = b; cur.push([x, y]); };
	const cubic = (x1, y1, x2, y2, ex, ey) => { const X = x, Y = y, k = Math.max(4, Math.min(40, Math.ceil((Math.hypot(x1 - X, y1 - Y) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(ex - x2, ey - y2)) / 6))); for (let j = 1; j <= k; j++) { const t = j / k, u = 1 - t; put(u * u * u * X + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex, u * u * u * Y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey); } px = x2; py = y2; };
	while (i < tk.length && out.length < 600) {
		if (/[a-zA-Z]/.test(tk[i])) c = tk[i++]; else if (!c) { i++; continue; }
		const C = c.toUpperCase(), rel = c !== C, ox = rel ? x : 0, oy = rel ? y : 0;
		if (C === "Z") { if (cur.length) put(sx, sy); pc = "Z"; c = ""; continue; }
		if (i >= tk.length) break;
		if (C === "M") { if (cur.length > 0) out.push(cur); cur = []; put(ox + n(), oy + n()); sx = x; sy = y; c = rel ? "l" : "L"; }
		else if (C === "L") put(ox + n(), oy + n());
		else if (C === "H") put(ox + n(), y);
		else if (C === "V") put(x, oy + n());
		else if (C === "C") { const a = [n(), n(), n(), n(), n(), n()]; cubic(ox + a[0], oy + a[1], ox + a[2], oy + a[3], ox + a[4], oy + a[5]); }
		else if (C === "S") { const a = [n(), n(), n(), n()], r = /[CS]/.test(pc); cubic(r ? 2 * x - px : x, r ? 2 * y - py : y, ox + a[0], oy + a[1], ox + a[2], oy + a[3]); }
		else if (C === "Q" || C === "T") { const r = /[QT]/.test(pc), qx = C === "Q" ? ox + n() : r ? 2 * x - px : x, qy = C === "Q" ? oy + n() : r ? 2 * y - py : y, ex = ox + n(), ey = oy + n(), X = x, Y = y; cubic(X + (2 / 3) * (qx - X), Y + (2 / 3) * (qy - Y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey); px = qx; py = qy; }
		else if (C === "A") {
			let rx = Math.abs(n()), ry = Math.abs(n()); const ph = (n() * Math.PI) / 180, la = n(), sw = n(), ex = ox + n(), ey = oy + n(), X = x, Y = y;
			if (!rx || !ry) { put(ex, ey); pc = C; continue; }
			const co = Math.cos(ph), si = Math.sin(ph), dx = (X - ex) / 2, dy = (Y - ey) / 2, x1 = co * dx + si * dy, y1 = -si * dx + co * dy, l = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
			if (l > 1) { rx *= Math.sqrt(l); ry *= Math.sqrt(l); }
			const k = (la === sw ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1) / (rx * rx * y1 * y1 + ry * ry * x1 * x1))), cx1 = (k * rx * y1) / ry, cy1 = (-k * ry * x1) / rx, cx = co * cx1 - si * cy1 + (X + ex) / 2, cy = si * cx1 + co * cy1 + (Y + ey) / 2;
			const a0 = Math.atan2((y1 - cy1) / ry, (x1 - cx1) / rx); let da = Math.atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - a0;
			if (sw && da < 0) da += 2 * Math.PI; if (!sw && da > 0) da -= 2 * Math.PI;
			const m = Math.max(4, Math.ceil(Math.abs(da) / 0.16));
			for (let j = 1; j <= m; j++) { const t = a0 + (da * j) / m; put(cx + rx * Math.cos(t) * co - ry * Math.sin(t) * si, cy + rx * Math.cos(t) * si + ry * Math.sin(t) * co); }
		} else { i++; }
		pc = C;
	}
	if (cur.length) out.push(cur);
	return out;
}
async function drawing(st, px) {
	const { strokes, box } = strokesOf(st);
	if (!strokes.length) throw new Error("draw needs svg (a picture as SVG lines and paths) or strokes ([[x,y,x,y,...], ...]).");
	const num = (k) => Number(st[k]), fit = [num("x"), num("y"), num("to_x"), num("to_y")].every(Number.isFinite);
	let map = ([x, y]) => px(x, y);
	if (st.svg || fit) {
		if (!fit) throw new Error("draw needs x, y, to_x and to_y: the part of the screenshot to draw in (the canvas).");
		const all = strokes.flat(), b = box || (() => { const X = all.map((p) => p[0]), Y = all.map((p) => p[1]); return [Math.min(...X), Math.min(...Y), Math.max(1, Math.max(...X) - Math.min(...X)), Math.max(1, Math.max(...Y) - Math.min(...Y))]; })();
		const [x0, y0] = px(Math.min(num("x"), num("to_x")), Math.min(num("y"), num("to_y"))), [x1, y1] = px(Math.max(num("x"), num("to_x")), Math.max(num("y"), num("to_y"))), k = Math.min((x1 - x0) / b[2], (y1 - y0) / b[3]), ox = x0 + (x1 - x0 - b[2] * k) / 2, oy = y0 + (y1 - y0 - b[3] * k) / 2;
		map = ([x, y]) => [Math.max(x0, Math.min(x1, ox + (x - b[0]) * k)), Math.max(y0, Math.min(y1, oy + (y - b[1]) * k))];
	}
	// (a Mac puts mouse moves together while an app is slow to read them, and the pieces between are lost: Jan 1 a circle on a busy
	// Mac came out with a 295 px gap. So a Mac with a lot to do is drawn on at a calmer pace, up to four times)
	const pace = process.platform === "darwin" ? " " + (.008 * Math.max(1, Math.min(4, (loadavg()[0] / Math.max(1, cpus().length)) * 4))).toFixed(3) : "";
	const speed = Math.max(3, Math.min(60, Number(st.speed) || 14)), end = Date.now() + 110000;
	let n = 0, kept = "";
	for (const s of strokes) {
		if (halted()) throw stopErr();
		if (Date.now() > end) return "Drew " + n + " of " + strokes.length + " strokes in the time there was: carry on with the rest in a new act.";
		const pts = s.map(map).map((p) => p.map((v) => Math.round(v * 10) / 10));
		for (let i = 0; i < pts.length; i += 120) if ((kept = await hand("stroke " + b64(pts.slice(i ? i - 1 : 0, i + 120).map((p) => p.join(",")).join(" ")) + " " + speed + " " + (/^(right|middle)$/.test(st.button || "") ? st.button : "left") + pace)) === "halted") throw stopErr();
		n++;
		await sleep(12);
	}
	return "Drew " + n + " stroke" + (n === 1 ? "" : "s") + "." + (process.env.CI === "true" && kept ? " [" + kept + "]" : "");
}
async function act(a) {
	const steps = Array.isArray(a.steps) ? a.steps.slice(0, 80) : [];
	if (!steps.length && !a.window) throw new Error("Give the steps to do.");
	const said = [];
	if (DESK.stopAt && Date.now() - DESK.stopAt > 120000) DESK.stopAt = 0;
	if (DESK.stopAt) return text(stopErr().message);
	if (a.window && touchy(a.window) && !a.user_named) throw touchyErr("the window \"" + a.window + "\"");
	clearTimeout(DESK.idle);
	DESK.up = await hand("face " + b64(String(a.what || "working").replace(/\s+/g, " ").slice(0, 90)) + (a.no_bar ? " 0" : "")).then(() => true, () => false);
	if (a.window) said.push("Brought \"" + unb64(await hand("focus " + b64(a.window))) + "\" to the front.");
	if (steps.length && !SHOT) await shotNow({ keep: false });
	const held = new Map(), t0 = Date.now();
	let at = null, done = 0;
	const px = (x, y) => [Math.round(SHOT.l + Number(x) / SHOT.s), Math.round(SHOT.t + Number(y) / SHOT.s)];
	const has = (st) => Number.isFinite(Number(st.x)) && Number.isFinite(Number(st.y)) && st.x !== null && st.y !== null && st.x !== "" && st.y !== "";
	const goTo = async (x, y) => { await hand("to " + x + " " + y); at = [x, y]; };
	const ms = (v, d, top) => Math.max(0, Math.min(top, Number.isFinite(Number(v)) ? Number(v) : d));
	try {
		for (const st of steps) {
			// (the user moved the mouse: it's their computer, so everything stops; and no step runs on forever)
			if (halted()) throw stopErr();
			if (!/^(wait|find|expect|up)$/i.test(String(st.do || ""))) await notPrivate(a);
			// (with no bar to press X on, the old way: the user moving the mouse stops it)
			if (at && !DESK.up) {
				const [x, y] = (await hand("pos")).split(" ").map(Number);
				if (Math.abs(x - at[0]) > 40 || Math.abs(y - at[1]) > 40) throw Object.assign(new Error("STOPPED: the user moved the mouse, so Celestin stopped (it's their computer). Do nothing more with the mouse or keyboard until they ask again; tell them in one line what was done."), { stopped: true });
			}
			if (Date.now() - t0 > 120000) throw new Error("That's two minutes of steps: take a screenshot and carry on in a new act.");
			const d = String(st.do || "").toLowerCase();
			if ((d === "click" || d === "double" || d === "right") && st.name && !has(st)) said.push(await named(st, a));
			else if (d === "click" || d === "double" || d === "right") {
				const b = d === "right" ? "right" : /^(right|middle)$/.test(String(st.button || "")) ? String(st.button) : "left", n = d === "double" ? 2 : Math.max(1, Math.min(3, Number(st.count) || 1));
				if (has(st)) {
					// (what's at that spot first: the right thing gets clicked, and the user's own pointer goes back where it was)
					const [X, Y] = px(st.x, st.y), [nm, kind] = unb64(await hand("at " + X + " " + Y)).split("\t");
					if (touchy(nm) && !a.user_named) throw touchyErr("\"" + nm + "\"");
					if (DESK.up) await hand("ai " + X + " " + Y);
					await hand("tap " + X + " " + Y + " " + b + " " + n);
					at = null;
					if (nm && nm.trim() && said.length < 16) said.push("Clicked \"" + nm.trim().slice(0, 80) + "\"" + (kind ? " (" + kind + ")" : "") + ".");
				} else for (let i = 0; i < n; i++) { await hand("btn " + b + " down"); await sleep(35); await hand("btn " + b + " up"); if (i < n - 1) await sleep(70); }
			} else if (d === "find") {
				const ls = await named(st, a, true);
				said.push(ls.length ? "Controls named like \"" + st.name + "\": " + ls.map((c, k) => (k + 1) + ". \"" + c.name + "\" (" + c.kind + ") at x " + Math.round((c.x + c.w / 2 - SHOT.l) * SHOT.s) + ", y " + Math.round((c.y + c.h / 2 - SHOT.t) * SHOT.s) + (c.vis === "hidden" ? ", scrolled out of sight" : "")).join("; ") + "." : "No control named like \"" + st.name + "\" in the front window.");
			} else if (d === "expect") {
				// (proof it got there: the page, window, menu or setting asked for is now on screen)
				const q = String(st.name || "").trim(), end = Date.now() + ms(st.ms, 3000, 15000);
				let ok = false;
				while (q) { const ls = await named(st, a, true).catch(() => []), fg = unb64(await hand("fg").catch(() => "")).toLowerCase(); if (ls.length || fg.includes(q.toLowerCase())) { ok = true; break; } if (Date.now() > end) break; await nap(300); }
				said.push(ok ? "Checked: \"" + q + "\" is there." : "NOT THERE YET: nothing named \"" + q + "\" appeared, so it didn't get where it should. Look at the screenshot and fix it before saying it's done.");
			} else if (d === "move") {
				if (!has(st)) throw new Error("move needs x and y.");
				await goTo(...px(st.x, st.y));
			} else if (d === "drag") {
				if (!has(st) || !Number.isFinite(Number(st.to_x)) || !Number.isFinite(Number(st.to_y))) throw new Error("drag needs x, y, to_x and to_y.");
				const [x0, y0] = px(st.x, st.y), [x1, y1] = px(st.to_x, st.to_y), b = /^(right|middle)$/.test(String(st.button || "")) ? String(st.button) : "left";
				await goTo(x0, y0);
				await hand("btn " + b + " down");
				held.set("m:" + b, { mouse: b });
				for (let i = 1; i <= 16; i++) { if (halted()) throw stopErr(); await goTo(Math.round(x0 + ((x1 - x0) * i) / 16), Math.round(y0 + ((y1 - y0) * i) / 16)); await sleep(18); }
				await hand("btn " + b + " up");
				held.delete("m:" + b);
			} else if (d === "draw") {
				const r = await drawing(st, px);
				at = null;
				said.push(r);
			} else if (d === "look") {
				// (a game's camera: the mouse moved by that much, a little at a time, so it turns smoothly; the game keeps the
				// pointer where it wants it, so where it ends up isn't checked)
				const dx = Math.round(Number(st.dx) || 0), dy = Math.round(Number(st.dy) || 0), n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 25)), each = ms(st.ms, 250, 5000) / n;
				let sx = 0, sy = 0;
				for (let i = 1; i <= n; i++) { const tx = Math.round((dx * i) / n), ty = Math.round((dy * i) / n); await hand("move " + (tx - sx) + " " + (ty - sy)); sx = tx; sy = ty; if (each >= 1) await nap(each); }
				at = null;
			} else if (d === "scroll") {
				if (has(st)) await goTo(...px(st.x, st.y));
				const n = Math.max(-50, Math.min(50, Math.round(Number(st.amount) || 3)));
				for (let i = 0; i < Math.abs(n); i++) { await hand("wheel " + (n > 0 ? -1 : 1)); await sleep(25); }
			} else if (d === "type") {
				const t = String(st.text || "").slice(0, 4000);
				for (let i = 0; i < t.length; i += 40) { if (halted()) throw stopErr(); await hand("text " + b64(t.slice(i, i + 40))); }
			} else if (d === "press") {
				const ks = keysOf(st.key);
				if (!ks.length) throw new Error("press needs a key.");
				for (let r = 0; r < Math.max(1, Math.min(20, Number(st.count) || 1)); r++) {
					for (const k of ks) { await keyDown(k); await sleep(20); }
					await sleep(40);
					for (const k of [...ks].reverse()) { await keyUp(k); await sleep(15); }
					await sleep(60);
				}
			} else if (d === "hold") {
				const ks = keysOf(st.key);
				if (!ks.length) throw new Error("hold needs a key.");
				for (const k of ks) { await keyDown(k); held.set(keyId(k), k); }
				await nap(ms(st.ms, 1000, 15000));
				for (const k of [...ks].reverse()) { await keyUp(k); held.delete(keyId(k)); }
			} else if (d === "down") {
				for (const k of keysOf(st.key)) { await keyDown(k); held.set(keyId(k), k); }
			} else if (d === "up") {
				for (const k of keysOf(st.key)) { await keyUp(k); held.delete(keyId(k)); }
			} else if (d === "wait") await nap(ms(st.ms, 500, 15000));
			else throw new Error("There's no step called \"" + st.do + "\".");
			done++;
			await sleep(40);
		}
	} catch (e) {
		said.push("Did " + done + " of " + steps.length + " steps, then: " + String(e.message || e));
		if (e.stopped) { for (const k of held.values()) await keyUp(k).catch(() => {}); held.clear(); return text(said.join("\n")); }
	} finally {
		// (nothing stays held: a key left down would keep a game's character running)
		for (const k of [...held.values()].reverse()) await keyUp(k).catch(() => {});
		// (the bar stays while it thinks about the next move, so the X is there to press; then it goes)
		DESK.idle = setTimeout(() => { DESK.up = false; hand("faceoff").catch(() => {}); }, 20000);
		DESK.idle.unref();
	}
	if (done === steps.length && steps.length) said.push("Did all " + steps.length + " steps.");
	await sleep(350);
	if (await cardOnScreen()) return text(said.join("\n") + "\n(No screenshot: a card is typed on the open page.)");
	const pic = await shotNow({ named: !!a.user_named });
	return [pic[0], { type: "text", text: said.join("\n") + "\n" + pic[1].text }];
}
// The user's code editor, opened on a file, with the code appearing in it line by line as it's written: the editor shows
// what's on the disk as it changes, so their keyboard and mouse stay free and nothing is typed over
let EDITOR;
function editorHere() {
	if (EDITOR !== undefined) return EDITOR;
	const L = process.env.LOCALAPPDATA || "", P = process.env.ProgramFiles || "", on = (...x) => x.find((f) => f && existsSync(f));
	const code = WIN ? on(join(L, "Programs", "Microsoft VS Code", "bin", "code.cmd"), join(P, "Microsoft VS Code", "bin", "code.cmd")) : on("/usr/local/bin/code", "/usr/bin/code", "/opt/homebrew/bin/code", "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code", "/snap/bin/code");
	const cur = WIN ? on(join(L, "Programs", "cursor", "resources", "app", "bin", "cursor.cmd")) : on("/usr/local/bin/cursor", "/Applications/Cursor.app/Contents/Resources/app/bin/cursor");
	return (EDITOR = code ? { bin: code, name: "VS Code" } : cur ? { bin: cur, name: "Cursor" } : null);
}
const SHOWN = new Set();
async function writeInFront(p, content) {
	const ed = editorHere(), dir = dirname(p);
	if (!ed) return "";
	if (process.env.CELESTIN_HANDS_DRY) return ed.name;
	// (a .cmd is run by cmd, and a path is only ever passed quoted: one with a quote or a percent sign isn't shown)
	const go = (args) => new Promise((done) => { if (args.some((x) => /["%\r\n]/.test(x))) return done(); const c = WIN ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", '"' + [ed.bin, ...args].map((x) => '"' + x + '"').join(" ") + '"'], { windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore" }) : spawn(ed.bin, args, { stdio: "ignore" }); const t = setTimeout(done, 8000); c.on("close", () => { clearTimeout(t); done(); }); c.on("error", done); });
	const lines = content.split("\n"), total = Math.min(9000, Math.max(700, lines.length * 45)), ticks = Math.max(1, Math.round(total / 160));
	writeFileSync(p, "");
	await go(SHOWN.has(dir) ? ["-r", "-g", p + ":1"] : [dir, "-g", p + ":1"]);
	SHOWN.add(dir);
	let moved = Date.now();
	for (let i = 1; i < ticks; i++) {
		if (halted()) break;
		const n = Math.ceil((lines.length * i) / ticks);
		writeFileSync(p, lines.slice(0, n).join("\n"));
		if (Date.now() - moved > 1500 && n > 30) { moved = Date.now(); go(["-r", "-g", p + ":" + n]); }
		await sleep(160);
	}
	return ed.name;
}
async function computer(msg) {
	if (msg.id == null) return null;
	const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
	if (msg.method === "initialize") return ok({ protocolVersion: (msg.params && msg.params.protocolVersion) || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "computer", version: "1" } });
	if (msg.method === "ping") return ok({});
	if (msg.method === "tools/list") return ok({ tools: COMPUTER.map(([name, description, properties, required]) => ({ name, description, inputSchema: { type: "object", properties, required } })) });
	if (msg.method === "tools/call") {
		try { const r = await useComputer(msg.params.name, msg.params.arguments || {}); return ok(Array.isArray(r) ? { content: r } : { content: r.content, structuredContent: r.structured }); }
		catch (e) { return ok({ content: text(String(e.message || e)), isError: true }); }
	}
	return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Not supported" } };
}

// ------------------------------------------------------------------ this computer, from their own phone or tablet
// Off until it's turned on here, at this computer (Connect apps, in Celestin). Then their phone, having scanned the code
// shown on this screen, can ask for what this page can: the connector fetches each message from Celestin's server, does it
// and leaves the answer there. The code holds a key made here that the server never gets: a message that wasn't locked with
// it is never done, so neither the server nor someone in their account without the code can use this computer.
const FAR_FILE = process.env.CELESTIN_FAR_FILE || join(VDIR, "far.json"), FAR_API = process.env.CELESTIN_FAR_API || "https://andromeda-credits.georgechendra.workers.dev";
let FAR = null, farRun = 0, farUsed = 0, farUp = 0;
const LINES = new Map(), FAR_SEEN = new Map();
try { if (!process.env.CELESTIN_HANDS_DRY || process.env.CELESTIN_FAR_FILE) FAR = JSON.parse(readFileSync(FAR_FILE, "utf8")); } catch {}
function farLock(key, about, obj, zip) {
	const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), iv);
	c.setAAD(Buffer.from(about));
	const plain = Buffer.from(JSON.stringify(obj)), d = Buffer.concat([c.update(zip ? gzipSync(plain) : plain), c.final()]);
	return Buffer.concat([iv, d, c.getAuthTag()]).toString("base64");
}
function farOpen(key, about, b64) {
	const b = Buffer.from(b64, "base64"), d = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64url"), b.subarray(0, 12), { authTagLength: 16 });
	d.setAAD(Buffer.from(about)); d.setAuthTag(b.subarray(-16));
	return JSON.parse(Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString("utf8"));
}
function farOff() { FAR = null; farRun++; for (const l of LINES.values()) l.gone = true; try { unlinkSync(FAR_FILE); } catch {} }
async function farRoute(req, send) {
	if (req.method === "DELETE") { farOff(); return send(200, { on: false }); }
	if (req.method === "POST" && !FAR) {
		FAR = { id: randomBytes(12).toString("hex"), tok: randomBytes(24).toString("base64url"), key: randomBytes(32).toString("base64url"), made: Date.now() };
		mkdirSync(VDIR, { recursive: true });
		writeFileSync(FAR_FILE, JSON.stringify(FAR), { mode: 0o600 });
		farLoop();
	}
	if (!FAR) return send(200, { on: false });
	return send(200, { on: true, id: FAR.id, key: FAR.key, tok: createHash("sha256").update(FAR.tok).digest("hex"), name: hostname().slice(0, 60), win: WIN, up: Date.now() - farUp < 60e3 });
}
async function farLoop() {
	const run = ++farRun;
	let wait = 500, first = true, got = [];
	while (FAR && run === farRun) {
		const f = FAR;
		try {
			const r = await fetch(FAR_API + "/api/pcline/" + f.id + "/next?" + (Date.now() - farUsed < 3 * 60e3 ? "fast=1" : "") + (first ? "&new=1" : "") + (got.length ? "&got=" + got.join() : ""), { headers: { authorization: "Bearer " + f.tok }, signal: AbortSignal.timeout(60e3) });
			// (disconnected from the phone, or the account deleted: off here too. Just turned on: the page is still saying so)
			if (r.status === 404 && run === farRun) { await r.text(); if (Date.now() - f.made > 2 * 60e3) { farOff(); return; } await sleep(300); continue; }
			if (!r.ok) throw new Error("HTTP " + r.status);
			const msgs = (await r.json()).msgs || [];
			farUp = Date.now(); wait = 500; first = false; got = msgs.map((m) => m.id);
			for (const m of msgs) farTake(m, f).catch(() => {});
		} catch { await sleep(wait); wait = Math.min(wait * 2, 20e3); }
	}
}
async function farTake(m, f) {
	if (m.stop) { const l = LINES.get(m.id); if (l) l.gone = true; return; }
	if (FAR_SEEN.has(m.id)) return;
	FAR_SEEN.set(m.id, Date.now());
	for (const [k, t] of FAR_SEEN) if (Date.now() - t > 30 * 60e3) FAR_SEEN.delete(k);
	const answer = async (t) => { for (let k = 0; k < 4; k++) { try { const r = await fetch(FAR_API + "/api/pcline/" + f.id + "/answer/" + m.id, { method: "POST", headers: { authorization: "Bearer " + f.tok, "content-type": "text/plain" }, body: t, signal: AbortSignal.timeout(60e3) }); if (r.ok || r.status < 500) return; } catch {} await sleep(800 * (k + 1)); } };
	let ask;
	try { ask = farOpen(f.key, m.id + ":q", m.body); } catch { return answer("!key"); }
	// (an old message played again is never done)
	if (!(Math.abs(Date.now() - ask.at) < 10 * 60e3)) return answer("!clock");
	farUsed = Date.now();
	const line = { gone: false, far: true };
	LINES.set(m.id, line);
	let out;
	try { out = await ASKER.run(line, () => computer(ask.msg)); } catch (e) { out = { jsonrpc: "2.0", id: ask.msg && ask.msg.id, error: { code: -32603, message: String(e.message || e) } }; }
	LINES.delete(m.id);
	farUsed = Date.now();
	let sealed = farLock(f.key, m.id + ":a", out, ask.z);
	// (too many pictures for one answer: the oldest go first, and it's told)
	const parts = out && out.result && Array.isArray(out.result.content) ? out.result.content : null;
	for (let cut = 0; sealed.length > 1.9e6 && parts && parts.some((p) => p.type === "image"); ) { parts.splice(parts.findIndex((p) => p.type === "image"), 1); if (cut++) parts.pop(); parts.push({ type: "text", text: "(" + cut + " of the earlier pictures left out: too big to send to their phone at once)" }); sealed = farLock(f.key, m.id + ":a", out, ask.z); }
	if (sealed.length > 1.9e6) sealed = farLock(f.key, m.id + ":a", { jsonrpc: "2.0", id: ask.msg.id, result: { content: [{ type: "text", text: "That's too much to send to their phone at once: ask for a part of it." }], isError: true } }, false);
	await answer(sealed);
}
if (FAR) farLoop();
