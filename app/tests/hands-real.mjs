// Celestin Hands Off with a REAL mouse, keyboard and screen, on GitHub's own Windows, Mac and Linux machines: a page is
// opened in Chrome, and what the page felt (where it was clicked, what was typed, what was drawn) is what's judged.
// It moves the real mouse, so it only runs on a test machine (CI=true), never on someone's computer.
//   CI=true node app/tests/hands-real.mjs [folder for pictures]
import { spawn } from "node:child_process";
import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
if (process.env.CI !== "true") { console.log("This moves the real mouse: it only runs on a test machine."); process.exit(2); }
const root = join(dirname(fileURLToPath(import.meta.url)), "..", ".."), out = process.argv[2] || "";
const WIN = process.platform === "win32", MAC = process.platform === "darwin", sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (out) mkdirSync(out, { recursive: true });
let bad = 0, pics = 0;
const ok = (c, what, got) => { if (!c) bad++; console.log((c ? "ok   " : "FAIL ") + what + (c || got === undefined ? "" : "\n  got: " + (typeof got === "string" ? got : JSON.stringify(got)).slice(0, 700))); };
// ---- the page that feels it
let felt = {};
const PAGE = `<!doctype html><meta charset=utf-8><title>Practice page</title><style>body{margin:0;font:20px sans-serif;background:#fff}#b{position:absolute;left:60px;top:40px;width:180px;height:60px;font-size:20px}#i{position:absolute;left:300px;top:40px;width:400px;height:54px;font-size:20px}#c{position:absolute;left:60px;top:130px;border:2px solid #333;touch-action:none}#l{position:absolute;left:740px;top:130px;width:200px;height:300px;overflow:auto;border:1px solid}</style>
<button id=b>Press me</button><input id=i placeholder="Your name" aria-label="Your name"><canvas id=c width=640 height=400></canvas><div id=l><div style="height:3000px">Long list</div></div><script>
const S={ups:0,clicks:[],dbl:0,right:0,text:"",pts:[],keys:[],look:[0,0]};const tell=()=>{const q=(e)=>{const r=e.getBoundingClientRect(),ox=screenX+(outerWidth-innerWidth)/2,oy=screenY+outerHeight-innerHeight-(outerWidth-innerWidth)/2;return[Math.round((r.x+ox)*devicePixelRatio*(${MAC}?1/devicePixelRatio:1)),Math.round((r.y+oy)*devicePixelRatio*(${MAC}?1/devicePixelRatio:1)),r.width,r.height]};fetch("/felt",{method:"POST",body:JSON.stringify({...S,scroll:l.scrollTop,b:q(b),i:q(i),c:q(c),l:q(l),focus:document.hasFocus(),dpr:devicePixelRatio,screen:[screen.width,screen.height]})})};
b.onclick=(e)=>{S.clicks.push([e.offsetX,e.offsetY]);b.textContent="Pressed "+S.clicks.length;tell()};b.ondblclick=()=>{S.dbl++;tell()};b.oncontextmenu=(e)=>{e.preventDefault();S.right++;tell()};i.oninput=()=>{S.text=i.value;tell()};addEventListener("keydown",(e)=>{S.keys.push(e.key);tell()});
const g=c.getContext("2d");g.lineWidth=3;let on=0;c.onpointerdown=(e)=>{on=1;S.pts.push([]);S.pts.at(-1).push([e.offsetX,e.offsetY]);g.beginPath();g.moveTo(e.offsetX,e.offsetY)};c.onpointermove=(e)=>{if(!on)return;for(const k of e.getCoalescedEvents?e.getCoalescedEvents():[e]){const r=c.getBoundingClientRect();S.pts.at(-1).push([k.clientX-r.x-2,k.clientY-r.y-2,Math.round(k.timeStamp)])}g.lineTo(e.offsetX,e.offsetY);g.stroke()};addEventListener("pointerup",()=>{if(on){on=0;S.ups++;tell()}});l.onscroll=tell;setInterval(tell,400);tell()</script>`;
const site = http.createServer((q, r) => { if (q.url === "/felt") { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => { felt = JSON.parse(b); r.end(); }); return; } r.setHeader("content-type", "text/html"); r.end(PAGE); });
await new Promise((r) => site.listen(8123, "127.0.0.1", r));
const exe = process.env.CHROME || (WIN ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : MAC ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
const chrome = spawn(exe, ["--app=http://127.0.0.1:8123/", "--user-data-dir=" + mkdtempSync(join(tmpdir(), "cel-")), "--no-first-run", "--no-default-browser-check", "--window-position=20,40", "--window-size=980,640", "--force-renderer-accessibility", ...(WIN || MAC ? [] : ["--no-sandbox"])], { stdio: "ignore" });
// ---- Celestin's helper, for real
const own = mkdtempSync(join(tmpdir(), "own-")), port = 8799, base = "http://127.0.0.1:" + port;
let log = "";
const helper = spawn(process.execPath, [join(root, "tools", "connector.mjs")], { env: { ...process.env, ANDROMEDA_CONNECTOR_PORT: String(port), CELESTIN_OWN: own, CELESTIN_NO_TRAY: "1" }, stdio: ["ignore", "pipe", "pipe"] });
helper.stdout.on("data", (d) => (log += d)); helper.stderr.on("data", (d) => (log += d));
let code = "", id = 0;
for (let i = 0; i < 80 && !code; i++) { await sleep(250); try { code = readFileSync(join(own, ".connector-code"), "utf8").trim(); } catch {} }
for (let i = 0; i < 40; i++) { try { await fetch(base + "/servers"); break; } catch { await sleep(250); } }
async function call(name, args, signal) {
	const t0 = Date.now(), r = await (await fetch(base + "/computer/mcp", { method: "POST", signal, headers: { authorization: "Bearer " + code, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }) })).text();
	const j = JSON.parse(r.replace(/^[\s\S]*?data: /, "").split("\n")[0] || r), c = (j.result || {}).content || [], im = c.filter((x) => x.type === "image");
	if (out) for (const x of im) writeFileSync(join(out, process.platform + "-" + String(++pics).padStart(2, "0") + "-" + name + ".jpg"), Buffer.from(x.data, "base64"));
	return { err: !!(j.result || {}).isError || !!j.error, text: c.filter((x) => x.type === "text").map((x) => x.text).join("\n") || JSON.stringify(j.error || ""), images: im.length, ms: Date.now() - t0 };
}
const until = async (f, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; ) { if (f()) return true; await sleep(60); } return false; };
try {
	ok(!!code, "the helper started and made its own pairing code", log);
	ok(await until(() => felt.b, 25000), "the practice page is open", felt);
	await sleep(1500);
	let r = await call("screenshot", {}), m = /(\d+) x (\d+) picture/.exec(r.text);
	ok(!r.err && r.images === 1 && m, "it sees the screen (" + r.ms + " ms)", r.text);
	r = await call("windows", {});
	ok(/Practice page/.test(r.text), "it lists the open windows", r.text);
	const [W, H] = (WIN || !MAC ? [felt.screen[0] * felt.dpr, felt.screen[1] * felt.dpr] : felt.screen), k = m ? Number(m[1]) / W : 1, at = (q, x, y) => ({ x: Math.round((q[0] + x) * k * 10) / 10, y: Math.round((q[1] + y) * k * 10) / 10 });
	r = await call("act", { what: "press the button", window: "Practice page", steps: [{ do: "click", ...at(felt.b, 90, 30) }] });
	let good = await until(() => felt.clicks.length === 1);
	ok(!r.err && good && Math.hypot(felt.clicks[0][0] - 90, felt.clicks[0][1] - 30) < 4, "a click lands where it aimed (off by " + (good ? Math.hypot(felt.clicks[0][0] - 90, felt.clicks[0][1] - 30).toFixed(1) : "?") + " px, " + r.ms + " ms with the picture after)", [r.text, felt]);
	const TXT = "Hello from Celestin 123! (ok?) @home #1";
	r = await call("act", { what: "type a name", steps: [{ do: "click", ...at(felt.i, 200, 27) }, { do: "type", text: TXT }] });
	ok(!r.err && (await until(() => felt.text === TXT)), "it types exactly what it means to (" + r.ms + " ms)", [r.text, felt.text]);
	r = await call("act", { what: "replace it", steps: [{ do: "press", key: MAC ? "cmd+a" : "ctrl+a" }, { do: "type", text: "Second" }, { do: "press", key: "enter" }] });
	ok(!r.err && (await until(() => felt.text === "Second" && felt.keys.includes("Enter"))), "key combos work: select all, type over it, enter", [r.text, felt.text, felt.keys.slice(-8)]);
	r = await call("act", { what: "draw a circle", steps: [{ do: "draw", svg: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>', ...at(felt.c, 120, 0), to_x: at(felt.c, 520, 0).x, to_y: at(felt.c, 0, 400).y }] });
	// (the page tells what it felt a moment later, and a slow machine later still: judged once the pen is up and nothing more comes)
	await until(() => felt.ups >= 1, 8000); for (let was = -1, n = 0; n < 8 && was !== felt.pts.flat().length; n++) { was = felt.pts.flat().length; await sleep(900); }
	const P = felt.pts.flat(), off = P.map(([x, y]) => Math.abs(Math.hypot(x - 320, y - 200) - 160)), around = new Set(P.map(([x, y]) => Math.floor((Math.atan2(y - 200, x - 320) + Math.PI) / (Math.PI / 8)))).size;
	ok(!r.err && P.length > 20 && around >= 16 && Math.max(...off) < 9, "it draws a round circle (" + P.length + " points, at most " + (P.length ? Math.max(...off).toFixed(1) : "?") + " px off, " + r.ms + " ms)", [r.text, P.length, around, Math.max(...off), "pen up " + felt.ups, "first " + P[0], "last " + P.at(-1), "gaps " + P.slice(1).map((p, i) => [Math.round(Math.hypot(p[0] - P[i][0], p[1] - P[i][1])), i + 1, (p[2] || 0) - (P[i][2] || 0)]).filter((g) => g[0] > 30).map((g) => g[0] + " px before point " + g[1] + " (" + g[2] + " ms)").join(", ")]);
	r = await call("act", { what: "scroll the list", steps: [{ do: "scroll", ...at(felt.l, 100, 150), amount: 4 }] });
	ok(!r.err && (await until(() => felt.scroll > 20)), "it scrolls down", [r.text, felt.scroll]);
	r = await call("act", { what: "two clicks and a right click", steps: [{ do: "click", ...at(felt.b, 90, 30), count: 2 }, { do: "click", ...at(felt.b, 60, 30), button: "right" }] });
	ok(!r.err && (await until(() => felt.dbl === 1 && felt.right >= 1)), "double click and right click", [r.text, felt.dbl, felt.right]);
	if (WIN || MAC) { const n = felt.clicks.length; r = await call("act", { what: "press it by name", window: "Practice page", steps: [{ do: "click", name: "Pressed" }] }); ok(!r.err && (await until(() => felt.clicks.length > n)), "it presses a button by its name (" + r.ms + " ms)", r.text); }
	const ctl = new AbortController(), t0 = Date.now(), long = call("act", { what: "hold", steps: [{ do: "hold", key: "w", ms: 8000 }, { do: "type", text: "never" }] }, ctl.signal).catch(() => null);
	await sleep(1500); ctl.abort(); await long; await sleep(1200); const n = felt.keys.length; await sleep(900);
	ok(Date.now() - t0 < 5000 && felt.keys.length === n && !/never/.test(felt.text), "stopped half way: the key is let go and nothing after it happens", [felt.keys.length, n, felt.text]);
} catch (e) { bad++; console.log("FAIL stopped: " + (e.stack || e) + "\n" + log.slice(-800)); }
console.log(bad ? bad + " FAILED on " + process.platform : "ALL PASSED on " + process.platform);
helper.kill(); chrome.kill(); site.close(); setTimeout(() => process.exit(bad ? 1 : 0), 300);
