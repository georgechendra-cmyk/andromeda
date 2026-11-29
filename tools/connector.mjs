// Celestin Connector: the apps on this computer, for Celestin in your browser.
//
// Any MCP server (the same ones Claude Desktop uses: Blender, Figma, Unity, your files, GitHub, a database...) runs here,
// and Celestin talks to it over http://127.0.0.1:8765. Servers come from connections.json beside this file and, if you
// use Claude Desktop, from its own config, so whatever you've set up for Claude works in Celestin too.
//
//   node tools/connector.mjs            (or double-click "CONNECT APPS.bat")
//
// connections.json looks like Claude Desktop's:
//   { "mcpServers": { "blender": { "command": "uvx", "args": ["blender-mcp"] },
//                     "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:/Users/me/Documents"] },
//                     "some-online-one": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ..." } } } }
//
// Only Celestin can use it: it listens on this computer alone, answers only Celestin's own pages, and wants the
// pairing code it prints (paste it into Celestin once, under Connect apps).
import http from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join, dirname, resolve, extname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ANDROMEDA_CONNECTOR_PORT || 8765);
const ORIGINS = [/^https:\/\/([a-z0-9-]+\.)?celestin\.pages\.dev$/, /^https:\/\/georgechendra-cmyk\.github\.io$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, /^null$/, ...(process.env.ANDROMEDA_ORIGINS || "").split(",").filter(Boolean).map((o) => new RegExp("^" + o.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$"))];

// the pairing code: made once, kept beside this file
const codeFile = join(here, ".connector-code");
const CODE = existsSync(codeFile) ? readFileSync(codeFile, "utf8").trim() : randomBytes(9).toString("base64url");
if (!existsSync(codeFile)) writeFileSync(codeFile, CODE);

function readJson(p) { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } }
function servers() {
	const claude = process.platform === "win32" ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
		: process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json") : join(homedir(), ".config", "Claude", "claude_desktop_config.json");
	// this computer itself, built in (connections.json can say "computer": false to leave it out)
	const own = readJson(join(here, "connections.json"));
	const out = own && own.computer === false ? {} : { computer: { builtin: true } };
	for (const f of [claude, join(here, "connections.json")]) {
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

http.createServer(async (req, res) => {
	const origin = req.headers.origin || "";
	const allowed = !origin || ORIGINS.some((re) => re.test(origin));
	const cors = allowed && origin ? { "Access-Control-Allow-Origin": origin, "Vary": "Origin", "Access-Control-Allow-Headers": "authorization, content-type, accept, mcp-session-id, mcp-protocol-version", "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS", "Access-Control-Expose-Headers": "mcp-session-id", "Access-Control-Allow-Private-Network": "true" } : {};
	const send = (status, obj, extra = {}) => { res.writeHead(status, { "Content-Type": "application/json", ...cors, ...extra }); res.end(obj == null ? "" : JSON.stringify(obj)); };
	if (req.method === "OPTIONS") { res.writeHead(allowed ? 204 : 403, cors); return res.end(); }
	if (!allowed) return send(403, { error: "Only Celestin can use this connector." });
	const u0 = new URL(req.url, "http://x");
	if (u0.pathname === "/vault" || u0.pathname.startsWith("/vault/")) return vaultRoute(req, res, u0);
	if ((req.headers.authorization || "") !== "Bearer " + CODE) return send(401, { error: "Wrong pairing code. Copy it from the connector's window." });
	const url = new URL(req.url, "http://x");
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
			const answers = (await Promise.all(list.map(computer))).filter(Boolean);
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
	const names = Object.keys(servers());
	console.log("\n  Celestin Connector is on. Leave this window open while you use Celestin.\n");
	console.log("  Pairing code (paste it into Celestin, under Connect apps):  " + CODE + "\n");
	console.log("  Apps: " + (names.length ? names.join(", ") : "none yet. Add them to tools/connections.json (see connections.example.json)") + "\n");
});

// ------------------------------------------------------------------ this computer itself
// What an engineer at this computer does: run commands and programs (and keep long ones going in the background), read,
// write and edit files, find and search them, open things, and look at the screen. Celestin asks the user before
// anything that changes something, showing exactly what (the command, the file and the change).
const HOME = homedir(), WIN = process.platform === "win32";
const SKIP = /^(node_modules|\.git|\.gradle|build|dist|target|__pycache__|\.venv|venv|\.next|\.cache|AppData|\.celestin)$/;
const IMAGE = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp" };
const at = (p, cwd) => resolve(cwd ? resolve(HOME, cwd) : HOME, String(p || "."));
const S = (description) => ({ type: "string", description }), N = (description) => ({ type: "number", description });
const COMPUTER = [
	["run_command", "Run a command on the user's computer and wait for it to finish (" + (WIN ? "PowerShell" : "bash") + "). Returns everything it printed and its exit code. Anything that keeps running (a server, a watcher, a game) goes in start_command instead.", { command: S("the command"), cwd: S("the folder to run it in (default: the user's home folder)"), timeout_seconds: N("how long to wait, default 300, at most 3600") }, ["command"]],
	["start_command", "Start a long-running command in the background (a dev server, a long build, a game server). Returns a job id; read_job shows its output.", { command: S("the command"), cwd: S("the folder to run it in") }, ["command"]],
	["read_job", "What a background job has printed since you last looked, and whether it's still running.", { id: S("the job id") }, ["id"]],
	["stop_job", "Stop a background job (and everything it started).", { id: S("the job id") }, ["id"]],
	["read_file", "Read a text file, with line numbers (or look at an image file).", { path: S("the file (absolute, or from the user's home folder)"), offset: N("the first line, from 1"), limit: N("how many lines, default 2000") }, ["path"]],
	["write_file", "Create a file or replace all of it (the folders are made as needed).", { path: S("the file"), content: S("everything that goes in it") }, ["path", "content"]],
	["edit_file", "Change part of a file: old_text (exactly as it is in the file, appearing once unless replace_all) becomes new_text.", { path: S("the file"), old_text: S("the exact text to replace"), new_text: S("what it becomes"), replace_all: { type: "boolean", description: "replace every copy" } }, ["path", "old_text", "new_text"]],
	["list_files", "List the files under a folder, optionally only those matching a pattern like **/*.java.", { path: S("the folder"), pattern: S("a glob pattern") }, ["path"]],
	["search_files", "Search the files under a folder for a regular expression (like grep). Returns the matching lines with where they are.", { path: S("the folder (or one file)"), regex: S("the regular expression"), pattern: S("only files matching this glob, like *.ts") }, ["path", "regex"]],
	["open", "Open a file, folder or web link in its usual app on the user's computer.", { target: S("the path or link") }, ["target"]],
	["screenshot", "See the user's whole screen right now.", {}, []],
	["browse_open", "Open a website in Celestin's own browser window on the user's computer (they can see it; sites they've signed in to there stay signed in). Returns the page's words and its links, buttons and fields, numbered.", { url: S("the address") }, ["url"]],
	["browse_read", "Read the open page again (after it changed), with its controls numbered.", {}, []],
	["browse_click", "Click a link or button on the open page by its number (from browse_open or browse_read). Returns the page after.", { n: N("its number"), what: S("what it is, in a few words, as the user will see it when asked (like: the Post button)") }, ["n", "what"]],
	["browse_type", "Type into a field on the open page by its number, replacing what's in it (enter: true presses Enter after). Never a password: use browse_login.", { n: N("the field's number"), text: S("what to type"), what: S("what the field is, in a few words (like: the search box)"), enter: { type: "boolean", description: "press Enter after" } }, ["n", "text", "what"]],
	["browse_login", "Sign in on the open page with the login the user saved for this site in their password vault on their computer: the computer types it in itself, so you never see it, and only on the exact site it was saved for. If none is saved, ask them to add it under Plugins, then Passwords. Never ask the user for a password.", { site: S("the site, as the user will see it when asked (like: instagram.com)") }, ["site"]],
	["browse_pay", "Pay on the open payment page with a card the user saved on this computer, once they've said yes to it in the chat (Celestin asks them, with these details): this computer types the card in itself (number, expiry, security code, name), so you never see it, then presses the page's pay button. Only on the site and for the amount they agreed to: both are checked on the page first. Fill everything else on the page before (a plate or bill number, an email) and get to the step that asks for the card. Afterwards read the page: it's paid only if it says so. A code their bank sends goes to them with browse_ask. Never for moving money to a person or between accounts.", { amount: S("the amount exactly as the page shows it (like Rp15.000)"), payee: S("who gets paid, as the page names them (like: Parkir Kota Jakarta)"), site: S("the payment page's site (like: pay.parkir.go.id)"), card: S("the last 4 digits of the saved card, when they have more than one"), n: N("the pay button's number, if you know it (from browse_read)") }, ["amount", "payee", "site"]],
	["browse_look", "See the open page as a picture.", {}, []],
	["browse_ask", "Hand the window to the user for something only they can or should do: type a code a site sent them, a search or detail only they know, a password that isn't saved, or prove they're human. Celestin's cursor clicks into the field (n, when there is one), highlights it and waits until they press Continue or Enter. Returns the page after.", { what: S("what they need to do, in a few words (like: type the code the bank texted you)"), n: N("the field's number, if it's one field") }, ["what"]],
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
let BR = null;
// (each frame from another site on the open page, by its frame id: its own session with the browser)
const KIDS = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// what Celestin's window is doing: work (it's acting), paused (the user took over), hand (it's waiting for them), stop,
// idle. Kept here, so a new page shows the same; the page tells it what the user pressed (the __celSay binding)
const CEL = { state: "idle", step: "", hand: "" };
let CEL_IDLE = null, CEL_CTX = 0, CEL_FRAME = "";
const OVERLAY = "(() => { if (window.__cel) return; const C = window.__cel = { acting: false, s: { state: 'idle', step: '', hand: '' } };" +
	" const say = (st) => { C.s.state = st; try { window.__celSay && window.__celSay(JSON.stringify({ state: st })); } catch (e) {} draw(); };" +
	" let sh = null; const mk = () => { if (sh || !document.documentElement) return; const root = document.createElement('div'); root.id = '__cel_root'; sh = root.attachShadow({ mode: 'closed' });" +
	" sh.innerHTML = '<style>.bar{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483647;display:none;align-items:center;gap:10px;padding:6px 6px 6px 14px;border-radius:999px;background:rgba(18,18,20,.93);color:#fff;font:500 13px/1.25 system-ui,-apple-system,Segoe UI,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.28);max-width:calc(100vw - 24px)}.bar.on{display:flex}.dot{width:7px;height:7px;border-radius:50%;background:#30d158;flex:none}.bar.paused .dot,.bar.hand .dot{background:#ff9f0a}.t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}button{font:inherit;border:0;border-radius:999px;padding:6px 13px;cursor:pointer;white-space:nowrap}.go{background:#fff;color:#111}.stop{background:rgba(255,255,255,.15);color:#fff}.cur{position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transition:transform .45s cubic-bezier(.2,.8,.2,1),opacity .3s;transform:translate(-60px,-60px);opacity:0}.cur.on{opacity:1}.cur svg{display:block;filter:drop-shadow(0 2px 4px rgba(0,0,0,.35))}.cur b{position:absolute;left:17px;top:19px;padding:2px 7px;border-radius:6px;background:#111;color:#fff;font:600 11px system-ui,sans-serif;white-space:nowrap}.ring{position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #0a84ff;border-radius:8px;box-shadow:0 0 0 5px rgba(10,132,255,.22);display:none}.tip{position:fixed;z-index:2147483647;pointer-events:none;padding:7px 11px;border-radius:9px;background:#0a84ff;color:#fff;font:500 12.5px/1.35 system-ui,sans-serif;display:none;max-width:300px}</style>' +" +
	" '<div class=\"bar\" role=\"status\"><i class=\"dot\"></i><span class=\"t\"></span><button class=\"go\" hidden>Continue</button><button class=\"stop\">Stop</button></div><div class=\"cur\"><svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\"><path d=\"M4 2l16 9.5-7 1.6L9.6 20z\" fill=\"#111\" stroke=\"#fff\" stroke-width=\"1.6\" stroke-linejoin=\"round\"/></svg><b>Celestin</b></div><div class=\"ring\"></div><div class=\"tip\"></div>';" +
	" document.documentElement.appendChild(root); sh.querySelector('.stop').onclick = () => say('stop'); sh.querySelector('.go').onclick = () => { C.s.hand = ''; ring(null); say('work'); }; draw(); };" +
	" const draw = () => { if (!sh) return; const s = C.s, bar = sh.querySelector('.bar'), on = s.state !== 'idle' && s.state !== 'stop'; bar.className = 'bar' + (on ? ' on ' + s.state : ''); sh.querySelector('.t').textContent = s.state === 'paused' ? 'Paused: you\u2019re using this window. Continue when you\u2019re ready' : s.state === 'hand' ? 'Your turn: ' + (s.hand || 'do it here') + ', then Continue' : 'Celestin: ' + (s.step || 'working'); sh.querySelector('.go').hidden = !(s.state === 'paused' || s.state === 'hand'); sh.querySelector('.stop').hidden = !on; if (!on) { sh.querySelector('.cur').classList.remove('on'); ring(null); } };" +
	" const ring = (r, tip) => { if (!sh) return; const g = sh.querySelector('.ring'), t = sh.querySelector('.tip'); if (!r) { g.style.display = t.style.display = 'none'; return; } Object.assign(g.style, { display: 'block', left: (r.left - 4) + 'px', top: (r.top - 4) + 'px', width: (r.width + 8) + 'px', height: (r.height + 8) + 'px' }); if (tip) { t.textContent = tip; Object.assign(t.style, { display: 'block', left: Math.max(8, r.left) + 'px', top: (r.bottom + 10) + 'px' }); } };" +
	" C.set = (s) => { mk(); Object.assign(C.s, s); draw(); return 1; };" +
	" C.move = (x, y) => { mk(); const c = sh.querySelector('.cur'); c.classList.add('on'); c.style.transform = 'translate(' + (x - 4) + 'px,' + (y - 2) + 'px)'; return 1; };" +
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
	const proc = spawn(exe, ["--remote-debugging-port=" + port, "--remote-allow-origins=http://127.0.0.1:" + port, "--user-data-dir=" + prof, "--no-first-run", "--no-default-browser-check", "--window-size=1280,900", ...(process.env.CELESTIN_HEADLESS ? ["--headless=new"] : []), "about:blank"], { stdio: "ignore" });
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
	ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.method === "Target.attachedToTarget" && m.params) { const ti = m.params.targetInfo || {}; if (ti.type === "iframe") KIDS.set(ti.targetId, { session: m.params.sessionId, url: ti.url }); } else if (m.method === "Target.detachedFromTarget" && m.params) { for (const [k, v] of KIDS) if (v.session === m.params.sessionId) KIDS.delete(k); } else if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method === "Runtime.bindingCalled" && m.params && m.params.name === "__celSay") { try { const st = JSON.parse(m.params.payload).state; if (["work", "paused", "hand", "stop"].includes(st)) CEL.state = st; } catch {} } else if (m.method === "Runtime.executionContextCreated" && m.params && m.params.context && m.params.context.name === "celestin" && m.params.context.auxData && m.params.context.auxData.frameId === CEL_FRAME) CEL_CTX = m.params.context.id; };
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

async function useComputer(name, a) {
	if (["read_file", "write_file", "edit_file", "list_files", "search_files"].includes(name) && inVault(at(a.path))) throw new Error(VAULT_NO);
	if (name === "open" && !/^[a-z][a-z0-9+.-]*:\/\//i.test(String(a.target || "")) && inVault(at(a.target))) throw new Error(VAULT_NO);
	if ((name === "run_command" || name === "start_command") && (/\.celestin|vault\.(key|json)/i.test(String(a.command || "")) || (a.cwd && inVault(at(a.cwd))))) throw new Error(VAULT_NO);
	if (/^browse_/.test(name)) { const r = await browse(name, a); if (r) return r; }
	if (name === "run_command" || name === "start_command") {
		const child = shell(String(a.command || ""), a.cwd);
		if (name === "start_command") {
			const id = "job" + ++jobN, j = { child, out: "", read: 0, done: false, code: null };
			child.stdout.on("data", (d) => (j.out += d)); child.stderr.on("data", (d) => (j.out += d));
			child.on("close", (code) => { j.done = true; j.code = code; });
			child.on("error", (e) => { j.done = true; j.out += "\n" + e.message; });
			JOBS.set(id, j);
			await new Promise((r) => setTimeout(r, 1500));
			const first = j.out;
			j.read = first.length;
			return text("Started " + id + (j.done ? " (it already finished, exit code " + j.code + ")" : "") + ". So far:\n" + (cap(first, 8000) || "(nothing yet)"));
		}
		const limit = Math.min(3600, Math.max(5, Number(a.timeout_seconds) || 300)) * 1000;
		return new Promise((done) => {
			let out = "", late = false;
			const t = setTimeout(() => { late = true; kill(child); }, limit);
			child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
			child.on("error", (e) => { clearTimeout(t); done(text("It couldn't start: " + e.message)); });
			child.on("close", (code) => { clearTimeout(t); done(text(cap(out) + "\n(exit code " + code + (late ? ", stopped after " + limit / 1000 + "s" : "") + ")")); });
		});
	}
	if (name === "read_job" || name === "stop_job") {
		const j = JOBS.get(String(a.id));
		if (!j) return text("There's no job " + a.id + ".");
		if (name === "stop_job") { kill(j.child); return text("Stopped " + a.id + "."); }
		const fresh = j.out.slice(j.read);
		j.read = j.out.length;
		return text(cap(fresh, 30000) + (j.done ? "\n(finished, exit code " + j.code + ")" : "\n(still running)"));
	}
	if (name === "read_file") {
		const p = at(a.path), type = IMAGE[extname(p).toLowerCase()];
		if (type) return [{ type: "image", data: readFileSync(p).toString("base64"), mimeType: type }];
		const lines = readFileSync(p, "utf8").split(/\r?\n/), from = Math.max(1, Number(a.offset) || 1), n = Math.max(1, Number(a.limit) || 2000);
		return text(cap(lines.slice(from - 1, from - 1 + n).map((l, i) => String(from + i).padStart(6) + "\t" + l).join("\n"), 200000) + (lines.length > from - 1 + n ? "\n(" + lines.length + " lines in all)" : ""));
	}
	if (name === "write_file") {
		const p = at(a.path);
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(p, String(a.content ?? ""));
		return text("Wrote " + p + " (" + String(a.content ?? "").split("\n").length + " lines).");
	}
	if (name === "edit_file") {
		const p = at(a.path), was = readFileSync(p, "utf8"), old = String(a.old_text ?? "");
		const n = old ? was.split(old).length - 1 : 0;
		if (!n) throw new Error("old_text isn't in " + p + " exactly as written. Read the file and copy it exactly.");
		if (n > 1 && !a.replace_all) throw new Error("old_text appears " + n + " times in " + p + ": give more of the text around it, or set replace_all.");
		writeFileSync(p, a.replace_all ? was.split(old).join(String(a.new_text ?? "")) : was.replace(old, () => String(a.new_text ?? "")));
		return text("Changed " + p + (n > 1 ? " (" + n + " places)" : "") + ".");
	}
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
			if (st.size > 2e6 || IMAGE[extname(p).toLowerCase()]) return;
			let body;
			try { body = readFileSync(p, "utf8"); } catch { return; }
			if (body.includes("\u0000")) return;
			body.split(/\r?\n/).forEach((l, i) => { if (out.length < 300 && re.test(l)) out.push(relative(root, p).replace(/\\/g, "/") + ":" + (i + 1) + ": " + l.trim().slice(0, 300)); });
			if (out.length >= 300) return false;
		};
		if (statSync(root).isFile()) look(root); else walk(root, look);
		return text(out.length ? out.join("\n") : "No matches.");
	}
	if (name === "open") {
		const target = String(a.target || "");
		spawn(WIN ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open", WIN ? ["/c", "start", "", target] : [target], { detached: true, stdio: "ignore", windowsHide: true }).unref();
		return text("Opened " + target + ".");
	}
	if (name === "screenshot") {
		if (await cardOnScreen()) throw new Error(CARD_SHOWN);
		if (!WIN) throw new Error("Screenshots work on Windows for now.");
		const file = join(tmpdir(), "andromeda-screen-" + Date.now() + ".jpg");
		const ps = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $m=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($m); $g.CopyFromScreen($b.Left,$b.Top,0,0,$m.Size); $w=[Math]::Min(1600,$b.Width); $s=New-Object System.Drawing.Bitmap $m,$w,([int]($b.Height*$w/$b.Width)); $s.Save('" + file.replace(/'/g, "''") + "',[System.Drawing.Imaging.ImageFormat]::Jpeg)";
		await new Promise((done) => { const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true }); c.on("close", done); c.on("error", done); });
		if (!existsSync(file)) throw new Error("Couldn't take the screenshot.");
		return [{ type: "image", data: readFileSync(file).toString("base64"), mimeType: "image/jpeg" }];
	}
	throw new Error("There's no tool called " + name + ".");
}
async function computer(msg) {
	if (msg.id == null) return null;
	const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
	if (msg.method === "initialize") return ok({ protocolVersion: (msg.params && msg.params.protocolVersion) || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "computer", version: "1" } });
	if (msg.method === "ping") return ok({});
	if (msg.method === "tools/list") return ok({ tools: COMPUTER.map(([name, description, properties, required]) => ({ name, description, inputSchema: { type: "object", properties, required } })) });
	if (msg.method === "tools/call") {
		try { return ok({ content: await useComputer(msg.params.name, msg.params.arguments || {}) }); }
		catch (e) { return ok({ content: text(String(e.message || e)), isError: true }); }
	}
	return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Not supported" } };
}
