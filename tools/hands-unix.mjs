// The mouse, keyboard and screen on a Mac (through macOS's own scripting, nothing installed) and on Linux (xdotool), behind
// the same commands the Windows helper takes. A Mac asks the user once for Accessibility and Screen Recording.
import { spawn, execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64"), unb64 = (s) => Buffer.from(String(s || ""), "base64").toString("utf8"), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, o = {}) => new Promise((ok, no) => execFile(cmd, args, { timeout: 15000, maxBuffer: 4e6, ...o }, (e, out, err) => (e ? no(new Error(String(err || e.message).trim().split("\n").pop())) : ok(String(out)))));
const MAC = process.platform === "darwin";
// Windows' key numbers, as the steps use them, in each system's own
const NAMES = { 8: "BackSpace", 9: "Tab", 13: "Return", 16: "shift", 17: "ctrl", 18: "alt", 20: "Caps_Lock", 27: "Escape", 32: "space", 33: "Prior", 34: "Next", 35: "End", 36: "Home", 37: "Left", 38: "Up", 39: "Right", 40: "Down", 45: "Insert", 46: "Delete", 91: "super", 186: "semicolon", 187: "equal", 188: "comma", 189: "minus", 190: "period", 191: "slash", 192: "grave", 219: "bracketleft", 220: "backslash", 221: "bracketright", 222: "apostrophe" };
const MACK = { 8: 51, 9: 48, 13: 36, 16: 56, 17: 59, 18: 58, 20: 57, 27: 53, 32: 49, 33: 116, 34: 121, 35: 119, 36: 115, 37: 123, 38: 126, 39: 124, 40: 125, 46: 117, 91: 55, 186: 41, 187: 24, 188: 43, 189: 27, 190: 47, 191: 44, 192: 50, 219: 33, 220: 42, 221: 30, 222: 39, 112: 122, 113: 120, 114: 99, 115: 118, 116: 96, 117: 97, 118: 98, 119: 100, 120: 101, 121: 109, 122: 103, 123: 111 };
"A0 S1 D2 F3 H4 G5 Z6 X7 C8 V9 B11 Q12 W13 E14 R15 Y16 T17 118 219 320 421 622 523 925 726 828 029 O31 U32 I34 P35 L37 J38 K40 N45 M46".split(" ").forEach((x) => { MACK[x.charCodeAt(0)] = Number(x.slice(1)); });
const keyName = (vk) => (vk >= 65 && vk <= 90 ? String.fromCharCode(vk + 32) : vk >= 48 && vk <= 57 ? String.fromCharCode(vk) : vk >= 112 && vk <= 135 ? "F" + (vk - 111) : NAMES[vk] || "");
// ---- a Mac: one script that stays on, a command a line, an answer a line
const JXA = `
ObjC.import("Cocoa"); ObjC.import("ApplicationServices");
var SE = Application("System Events"), App = Application.currentApplication(); App.includeStandardAdditions = true;
var down = {}, flags = 0, found = [];
var FL = { 56: 0x20000, 59: 0x40000, 58: 0x80000, 55: 0x100000 };
function pos() { var p = $.CGEventGetLocation($.CGEventCreate(null)); return { x: p.x, y: p.y }; }
function mouse(type, p, b, n) { var e = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(p.x, p.y), b); if (n) $.CGEventSetIntegerValueField(e, 1, n); if (flags) $.CGEventSetFlags(e, flags); $.CGEventPost(0, e); }
// (the app in front answers this on the same thread that reads the mouse: no answer until it's caught up, so nothing drawn is lost)
function keepUp(el) { var t = Date.now(); try { var r = Ref(); $.AXUIElementCopyAttributeValue(el, $("AXRole"), r); } catch (e) { return -1; } return Date.now() - t; }
function B(s) { return s === "right" ? 1 : s === "middle" ? 2 : 0; }
var T = { down: [1, 3, 25], up: [2, 4, 26], drag: [6, 7, 27] };
function moveTo(p) { var held = ["0", "1", "2"].filter(function (k) { return down[k]; })[0]; if (held != null) mouse(T.drag[+held], p, +held); else mouse(5, p, 0); }
function btn(b, up) { var k = B(b), p = pos(); mouse(T[up ? "up" : "down"][k], p, k, 1); down[k] = !up; }
function de(s) { return ObjC.unwrap($.NSString.alloc.initWithDataEncoding($.NSData.alloc.initWithBase64EncodedStringOptions(s, 0), 4)) || ""; }
function en(s) { return ObjC.unwrap($.NSString.alloc.initWithUTF8String(String(s)).dataUsingEncoding(4).base64EncodedStringWithOptions(0)); }
function front() { var p = SE.applicationProcesses.whose({ frontmost: true })[0], t = ""; try { t = p.windows[0].name() || ""; } catch (e) {} return { p: p, n: p.name(), t: t }; }
function look(q, max) { found = []; var f = front(), out = [], todo = [], n = 0, end = Date.now() + 4000; q = q.toLowerCase(); try { todo = f.p.windows().slice(0, 3).concat(f.p.menuBars[0].menuBarItems()); } catch (e) { try { todo = f.p.windows(); } catch (e2) {} }
 while (todo.length && n++ < 900 && Date.now() < end && found.length < max) { var e = todo.shift(), nm = "", role = ""; try { nm = e.name() || ""; } catch (x) {} if (!nm) try { nm = e.description() || ""; } catch (x) {} if (!nm) try { nm = e.title() || ""; } catch (x) {} if (nm && nm.toLowerCase().indexOf(q) >= 0) { try { var a = e.position(), s = e.size(); role = e.role(); out.push(found.length + "\\t" + nm.replace(/[\\t\\n]/g, " ") + "\\t" + role.replace("AX", "") + "\\t" + [a[0], a[1], s[0], s[1]].map(Math.round).join(" ") + "\\tshown"); found.push(e); } catch (x) {} } try { todo = todo.concat(e.uiElements()); } catch (x) {} }
 out.sort(function (a, b) { return (b.split("\\t")[1].toLowerCase() === q) - (a.split("\\t")[1].toLowerCase() === q); }); return out.join("\\n"); }
function one(line) { var a = line.split(" "), p;
 switch (a[0]) {
 case "pos": p = pos(); return Math.round(p.x) + " " + Math.round(p.y);
 case "to": moveTo({ x: +a[1], y: +a[2] }); return "";
 case "move": p = pos(); var q = { x: p.x + +a[1], y: p.y + +a[2] }, e = $.CGEventCreateMouseEvent(null, 5, $.CGPointMake(q.x, q.y), 0); $.CGEventSetIntegerValueField(e, 4, +a[1]); $.CGEventSetIntegerValueField(e, 5, +a[2]); $.CGEventPost(0, e); return "";
 case "btn": btn(a[1], a[2] === "up"); return "";
 case "tap": var was = pos(), at = { x: +a[1], y: +a[2] }, k = B(a[3]); mouse(5, at, 0); delay(.04); for (var i = 1; i <= +a[4]; i++) { mouse(T.down[k], at, k, i); delay(.03); mouse(T.up[k], at, k, i); delay(.05); } mouse(5, was, 0); return "";
 case "wheel": var w = $.CGEventCreateScrollWheelEvent(null, 1, 1, +a[1]); $.CGEventPost(0, w); return "";
 case "key": var c = +a[1], up = a[2] === "up"; if (FL[c]) flags = up ? flags & ~FL[c] : flags | FL[c]; var ev = $.CGEventCreateKeyboardEvent(null, c, !up); $.CGEventSetFlags(ev, flags); $.CGEventPost(0, ev); return "";
 case "text": SE.keystroke(de(a[1])); return "";
 case "fg": var f = front(); return en(f.t + "\\t" + f.n + "\\t" + (/^(Photos|Photo Booth|OBS|obs|Image Capture|Messages)$/.test(f.n) ? "private" : ""));
 case "wins": var o = [], ps = SE.applicationProcesses.whose({ backgroundOnly: false })(); for (var i = 0; i < ps.length; i++) { try { var ws = ps[i].windows(), fr = ps[i].frontmost(); for (var j = 0; j < ws.length; j++) o.push((fr && j === 0 ? "* " : "") + (ws[j].name() || "") + "  [" + ps[i].name() + "]"); } catch (e) {} } return en(o.join("\\n"));
 case "focus": var s = de(a[1]).toLowerCase(), pl = SE.applicationProcesses.whose({ backgroundOnly: false })(); for (var i = 0; i < pl.length; i++) { var nm = pl[i].name(); if (nm.toLowerCase() === s || nm.toLowerCase().indexOf(s) >= 0) { pl[i].frontmost = true; return en(nm); } try { var ws = pl[i].windows(); for (var j = 0; j < ws.length; j++) if ((ws[j].name() || "").toLowerCase().indexOf(s) >= 0) { ws[j].actions["AXRaise"].perform(); pl[i].frontmost = true; return en(ws[j].name()); } } catch (e) {} } throw new Error("There's no window like that open.");
 case "find": return en(look(de(a[1]), +a[2]));
 case "spot": var e = found[+a[1]], r = e.position(), z = e.size(); return Math.round(r[0] + z[0] / 2) + " " + Math.round(r[1] + z[1] / 2);
 case "hit": var e = found[+a[1]]; try { e.actions["AXPress"].perform(); return "pressed"; } catch (x) { var r = e.position(), z = e.size(); one("tap " + Math.round(r[0] + z[0] / 2) + " " + Math.round(r[1] + z[1] / 2) + " left 1"); return "clicked"; }
 case "screen": var m = $.CGDisplayBounds($.CGMainDisplayID()); return Math.round(m.size.width) + " " + Math.round(m.size.height);
 case "stroke": var ps2 = de(a[1]).split(" ").map(function (x) { return x.split(",").map(Number); }), sp = +a[2], b = B(a[3]), pace = +a[4] || .008, el = null, kept = 0, slow = 0, asked = 0; try { el = $.AXUIElementCreateApplication(front().p.unixId()); $.AXUIElementSetMessagingTimeout(el, .6); } catch (e) { el = null; } moveTo({ x: ps2[0][0], y: ps2[0][1] }); delay(.016); mouse(T.down[b], { x: ps2[0][0], y: ps2[0][1] }, b, 1); delay(.016); var l = ps2[0]; for (var i = 1; i < ps2.length; i++) { var d = Math.sqrt(Math.pow(ps2[i][0] - l[0], 2) + Math.pow(ps2[i][1] - l[1], 2)), n = Math.max(1, Math.ceil(d / sp)); for (var k = 1; k <= n; k++) { mouse(T.drag[b], { x: l[0] + (ps2[i][0] - l[0]) * k / n, y: l[1] + (ps2[i][1] - l[1]) * k / n }, b); delay(pace); if (el && ++kept % 3 === 0) { var w = keepUp(el); if (w < 0) { el = null; asked = -1; } else { asked++; slow += w; if (w > 12) delay(.012); } } } l = ps2[i]; } delay(.02); mouse(T.up[b], { x: l[0], y: l[1] }, b, 1); return "drawn asked=" + asked + " waited=" + slow;
 } throw new Error("There's no step called " + a[0]); }
function run() { var I = $.NSFileHandle.fileHandleWithStandardInput, O = $.NSFileHandle.fileHandleWithStandardOutput, buf = ""; function say(s) { O.writeData($.NSString.alloc.initWithUTF8String(s + "\\n").dataUsingEncoding(4)); } say("READY");
 while (true) { var d = I.availableData; if (d.length == 0) break; buf += ObjC.unwrap($.NSString.alloc.initWithDataEncoding(d, 4)) || ""; var i; while ((i = buf.indexOf("\\n")) >= 0) { var l = buf.slice(0, i); buf = buf.slice(i + 1); try { say("OK " + one(l)); } catch (e) { say("ERR " + String(e.message || e).replace(/\\n/g, " ")); } } } }`;
// (the app brings its own finder of names, which sees inside web pages too; without it, macOS's scripting does it)
const NATIVE = join(dirname(fileURLToPath(import.meta.url)), "hands-mac");
let J = null, N = null;
async function mac(cmd) {
	const k = cmd.split(" ")[0];
	if (!/^(find|spot|hit|at)$/.test(k)) return macLine(cmd, false);
	if (!existsSync(NATIVE)) return k === "at" ? "" : macLine(cmd, false);
	const r = await macLine(cmd, true);
	if (k !== "hit" || r === "pressed") return r;
	await macLine("tap " + (await macLine("spot " + cmd.split(" ")[1], true)) + " left 1", false);
	return "clicked";
}
function macLine(cmd, native) {
	let J1 = native ? N : J;
	if (!J1 || J1.dead) {
		const c = native ? spawn(NATIVE, [], { stdio: ["pipe", "pipe", "pipe"] }) : spawn("osascript", ["-l", "JavaScript", "-e", JXA], { stdio: ["pipe", "pipe", "pipe"] });
		const j = (J1 = { c, q: [], buf: "", dead: false, err: "" });
		if (native) N = j; else J = j;
		j.ready = new Promise((ok) => { j.up = ok; });
		c.stdout.on("data", (d) => { j.buf += d; for (let i; (i = j.buf.indexOf("\n")) >= 0; ) { const l = j.buf.slice(0, i); j.buf = j.buf.slice(i + 1); if (l === "READY") j.up(); else if (/^(OK|ERR)/.test(l)) { const w = j.q.shift(); if (w) w(l); } } });
		c.stderr.on("data", (d) => { j.err = (j.err + d).slice(-500); });
		const gone = () => { j.dead = true; j.up(); for (const w of j.q.splice(0)) w("ERR " + (j.err.trim() || "macOS stopped the helper.")); };
		c.on("exit", gone); c.on("error", gone);
	}
	const j = J1;
	return j.ready.then(() => new Promise((ok, no) => { if (j.dead) return no(new Error(j.err.trim() || "macOS didn't start the helper.")); const t = setTimeout(() => no(new Error("macOS didn't answer: allow Celestin under System Settings, Privacy & Security, Accessibility.")), 20000); j.q.push((l) => { clearTimeout(t); l.startsWith("ERR") ? no(new Error(/not allowed|assistive|1743|25211/i.test(l) ? "Your Mac hasn't allowed this yet: System Settings, Privacy & Security, Accessibility, and turn on Celestin." : l.slice(4))) : ok(l.replace(/^OK ?/, "")); }); j.c.stdin.write(cmd + "\n"); }));
}
// ---- Linux, through xdotool
const X = (...a) => run("xdotool", a.map(String)).catch((e) => { throw new Error(/ENOENT/.test(e.message) ? "This needs xdotool: install it with your system's package manager (sudo apt install xdotool)." : e.message); });
const XB = { left: 1, middle: 2, right: 3 };
async function linux(cmd) {
	const a = cmd.split(" ");
	switch (a[0]) {
		case "pos": { const m = /x:(\d+) y:(\d+)/.exec(await X("getmouselocation")); return m[1] + " " + m[2]; }
		case "to": await X("mousemove", a[1], a[2]); return "";
		case "move": await X("mousemove_relative", "--", a[1], a[2]); return "";
		case "btn": await X(a[2] === "up" ? "mouseup" : "mousedown", XB[a[1]] || 1); return "";
		case "tap": { const w = (await linux("pos")).split(" "); await X("mousemove", a[1], a[2], "sleep", "0.04", "click", "--repeat", a[4], "--delay", "70", XB[a[3]] || 1); await X("mousemove", w[0], w[1]); return ""; }
		case "wheel": await X("click", "--repeat", Math.max(1, Math.abs(+a[1])), +a[1] > 0 ? 4 : 5); return "";
		case "key": { const k = keyName(+a[1]); if (!k) throw new Error("That key isn't on this keyboard."); await X(a[2] === "up" ? "keyup" : "keydown", k); return ""; }
		case "text": await X("type", "--delay", "8", "--", unb64(a[1])); return "";
		case "fg": { const id = (await X("getactivewindow").catch(() => "")).trim(), t = id ? (await X("getwindowname", id).catch(() => "")).trim() : "", c = id ? (await X("getwindowclassname", id).catch(() => "")).trim() : ""; return b64(t + "\t" + c + "\t" + (/^(obs|cheese|shotwell|eog|gwenview)$/i.test(c) ? "private" : "")); }
		case "wins": { const ids = (await X("search", "--onlyvisible", "--name", ".").catch(() => "")).split("\n").filter(Boolean), fg = (await X("getactivewindow").catch(() => "")).trim(), o = []; for (const id of ids.slice(0, 40)) { const t = (await X("getwindowname", id).catch(() => "")).trim(); if (t) o.push((id === fg ? "* " : "") + t); } return b64(o.join("\n")); }
		case "focus": { const q = unb64(a[1]), esc = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), id = (await X("search", "--onlyvisible", "--name", esc).catch(() => "")).split("\n")[0] || (await X("search", "--onlyvisible", "--class", esc).catch(() => "")).split("\n")[0]; if (!id) throw new Error("There's no window like \"" + q + "\" open."); await X("windowactivate", "--sync", id).catch(() => X("windowfocus", id)); return b64((await X("getwindowname", id)).trim()); }
		case "screen": return (await X("getdisplaygeometry")).trim();
		case "find": return "";
		case "stroke": { const p = unb64(a[1]).split(" ").map((x) => x.split(",").map(Number)), sp = +a[2], n = ["mousemove", ...p[0].map(Math.round), "sleep", "0.02", "mousedown", XB[a[3]] || 1]; let l = p[0]; for (const q of p.slice(1)) { const d = Math.hypot(q[0] - l[0], q[1] - l[1]), k = Math.max(1, Math.ceil(d / sp)); for (let i = 1; i <= k; i++) n.push("mousemove", Math.round(l[0] + ((q[0] - l[0]) * i) / k), Math.round(l[1] + ((q[1] - l[1]) * i) / k), "sleep", "0.004"); l = q; } n.push("sleep", "0.01", "mouseup", XB[a[3]] || 1); await X(...n); return "drawn"; }
	}
	throw new Error("There's no step called " + a[0]);
}
async function shot(a) {
	const file = unb64(a[1]), mw = +a[2], [W, H] = (await (MAC ? mac("screen") : linux("screen"))).split(" ").map(Number), part = a.length > 7, r = part ? [Math.max(0, +a[4]), Math.max(0, +a[5]), Math.min(W - Math.max(0, +a[4]), +a[6]), Math.min(H - Math.max(0, +a[5]), +a[7])] : [0, 0, W, H], ow = part ? Math.min(mw, r[2] * 3) : Math.min(mw, W), oh = Math.round((r[3] * ow) / r[2]);
	if (MAC) { await run("screencapture", ["-x", "-t", "jpg", ...(part ? ["-R", r.join(",")] : ["-m"]), file]); await run("sips", ["-z", String(oh), String(ow), file]); }
	else {
		const tries = [["import", ["-window", "root", ...(part ? ["-crop", r[2] + "x" + r[3] + "+" + r[0] + "+" + r[1]] : []), "-resize", ow + "x" + oh + "!", file]], ["scrot", ["-o", ...(part ? ["-a", r.join(",")] : []), file]], ["gnome-screenshot", ["-f", file]], ["grim", ["-t", "jpeg", file]]];
		let got = false;
		for (const [c, args] of tries) { try { await run(c, args); if (existsSync(file) && statSync(file).size > 500) { got = true; break; } } catch {} }
		if (!got) throw new Error("This needs a screenshot program: install ImageMagick or scrot with your system's package manager.");
	}
	if (!existsSync(file)) throw new Error("No picture came: on a Mac, allow Celestin under System Settings, Privacy & Security, Screen Recording.");
	return [r[0], r[1], r[2], r[3], ow, oh, 0].join(" ");
}
export async function handUnix(cmd) {
	const a = cmd.split(" ");
	// (the page's own bar has the X; with no bar of any kind, moving the mouse stops it, as the steps already know)
	if (a[0] === "face") { if (a[2] === "0") return ""; throw new Error("no bar"); }
	if (/^(faceoff|veil|ai|tray)$/.test(a[0])) return "";
	if (a[0] === "at") return MAC ? mac(cmd).catch(() => "") : "";
	if (a[0] === "shot") return shot(a);
	if (!MAC) return linux(cmd);
	if (a[0] === "key") { const k = MACK[+a[1]]; if (k == null) throw new Error("That key isn't on a Mac's keyboard."); return mac("key " + k + " " + a[2]); }
	return mac(cmd);
}
export { sleep };
