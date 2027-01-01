// The app, tried for real on GitHub's machines: is it Celestin, paired with its own hands, able to see the screen, show its
// bar over everything, and do a job with a pretend model? Run with CELESTIN_SELFTEST pointing here; never part of the app.
const fs = require("fs"), path = require("path"), { BrowserWindow, app } = require("electron");
const OUT = process.env.CELESTIN_SELFTEST_OUT || ".", lines = []; let bad = 0;
const say = (s) => { lines.push(s); console.log(s); fs.writeFileSync(path.join(OUT, "app-" + process.platform + ".txt"), lines.join("\n") + "\n"); };
const ok = (c, l, x) => { if (!c) bad++; say((c ? "ok   " : "FAIL ") + l + (c ? "" : "  " + JSON.stringify(x).slice(0, 700))); };
module.exports = async ({ win, code }) => {
	const js = (c) => Promise.race([win.webContents.executeJavaScript("(async () => { try { " + c + " } catch (e) { return { error: String(e && e.stack || e) }; } })()", true), new Promise((r) => setTimeout(r, 40000, { error: "no answer in 40 s" }))]), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	try {
		await sleep(5000);
		ok(!!code, "its hands started with the app", code);
		let r = await js("return { desk: !!window.CelestinDesk, sr: !!SR, here: canHearHere(), url: location.href, title: document.title, bridge: appsConf().code ? true : false }");
		ok(r.desk && !r.sr && r.here, "Celestin knows it's in its app, and uses its own ears", r);
		r = await js("APPS.at = 0; await loadApps(); const s = APPS.servers.find((x) => x.local && x.name === 'computer'); return { paired: !!s, tools: s ? s.tools.length : 0, note: APPS.note }");
		ok(r.paired && r.tools > 5, "paired with this computer's hands by itself, nothing to type", r);
		r = await js("const n = CelestinDesk.screens(); CelestinDesk.pick(0); return { n, v: CelestinDesk.v }");
		ok(r.v === 2 && r.n >= 1, "its page knows how many screens there are (" + r.n + ")", r);
		r = await js("const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true, systemAudio: 'include' }); const v = document.createElement('video'); v.srcObject = s; v.muted = true; await v.play(); await new Promise((r) => setTimeout(r, 800)); const o = { w: v.videoWidth, h: v.videoHeight, sound: s.getAudioTracks().length }; s.getTracks().forEach((t) => t.stop()); return o");
		ok((r.w > 300 && (process.platform === "linux" || r.sound === 1)) || (process.platform === "darwin" && /NotAllowed|NotReadable|Abort|Invalid|no answer/.test(r.error || "") && (say("     (this test Mac has no one to allow screen recording: " + String(r.error).slice(0, 120) + ")"), true)), "it sees the screen" + (r.sound ? " and hears the computer" : " (the computer's sound: not on this system)") + " with no window to pick from", r);
		await js(`if (typeof showApp === 'function') showApp(true); catalog = [{ id: 'a/one', name: 'One', input: ['text', 'image'], output: ['text'], pin: 1, pout: 5, ctx: 2e5, created: 1 }]; ARENA = ARENA || { x: 1 }; connected = () => true; bestFor = () => [{ m: { id: 'a/one' } }]; hoModels = () => [{ id: 'a/one', name: 'One' }]; creditsMode = () => false; speech.device = () => Promise.resolve(); settings.trustComputer = true;
			window.__sent = []; window.__script = [{ do: [['computer__screenshot', {}]] }, { do: [['computer__act', { what: 'look around', steps: [{ do: 'move', x: 300, y: 300 }, { do: 'move', x: 420, y: 340 }] }]] }, { say: 'I looked around.' }];
			agentCall = async (model, messages, signal, acc, tools) => { const l = messages[messages.length - 1]; const k = [...messages].reverse().find((m) => m.role === 'tool'); __sent.push({ tools: tools.map((t) => t.function.name), got: k ? (typeof k.content === 'string' ? k.content : JSON.stringify(k.content)).slice(0, 400) : '', last: typeof l.content === 'string' ? l.content : l.content.map((x) => x.text || x.type).join(' ') }); const s = __script.shift() || { say: 'Okay.' }; if (s.say && acc.onSay) acc.onSay(s.say); return { content: s.say || '', ...(s.do ? { tool_calls: s.do.map((c) => ({ id: 'c' + Math.random(), type: 'function', function: { name: c[0], arguments: JSON.stringify(c[1]) } })) } : {}) }; };
			talk.toggle(); await new Promise((r) => setTimeout(r, 1500));`);
		const bar = BrowserWindow.getAllWindows().find((w) => w !== win);
		ok(bar && bar.isAlwaysOnTop() && bar.getBounds().width >= 400, "turned on: its bar floats over everything", bar ? bar.getBounds() : 0);
		if (bar) { const b = await bar.webContents.executeJavaScript("({ x: !!document.querySelector('#x'), t: (document.querySelector('#t') || {}).innerText })"); ok(b.x && b.t, "the bar says what it's doing and has an X", b); fs.writeFileSync(path.join(OUT, "app-" + process.platform + "-bar.png"), (await bar.webContents.capturePage()).toPNG()); }
		r = await js("const t = hoTurn('look around my screen'); await t; return { sent: __sent.map((x) => ({ got: x.got, last: x.last.slice(0, 120) })), chat: current.msgs.map((m) => m.role + ':' + (m.text || m.error)) }");
		ok(r.sent && r.sent.length === 3 && /picture/.test(r.sent[1].got) && /image/.test(r.sent[1].last) && !/^(Error|NOT |Did \d+ of)|no mouse|didn't answer/.test(r.sent[2].got) && /picture/.test(r.sent[2].got) && /looked around/.test(r.chat[1]), "a job, start to end: it looked at the real screen, moved the real mouse, and said so", r);
		fs.writeFileSync(path.join(OUT, "app-" + process.platform + ".png"), (await win.webContents.capturePage()).toPNG());
		r = await js("talk.toggle(); await new Promise((r) => setTimeout(r, 500)); return { on: talk.on }");
		ok(!r.on && BrowserWindow.getAllWindows().length === 1, "ended: the bar is gone", BrowserWindow.getAllWindows().length);
	} catch (e) { bad++; say("FAIL stopped: " + (e.stack || e)); }
	say(bad ? bad + " FAILED" : "APP ALL PASSED"); app.exit(bad ? 1 : 0);
};
