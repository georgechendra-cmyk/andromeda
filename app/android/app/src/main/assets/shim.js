// What Celestin's page finds in its Android app: this phone's hands, its ears and its voices, behind the same names a
// browser uses. Only Celestin's own page gets the line to the app, never a page shown inside it
(() => {
	const B = window.CelestinBridge;
	if (!B || window !== window.top || window.CelestinPhone) return;
	let state = { hands: false, voices: [] }, n = 0;
	const recs = new Map(), says = new Map(), send = (o) => B.postMessage(JSON.stringify(o));
	B.onmessage = (e) => {
		const m = JSON.parse(e.data);
		if (m.t === "phone") window.__phoneSaid && window.__phoneSaid(m.id, { text: m.text, pic: m.pic || "" });
		else if (m.t === "state") { state = { ...state, ...m }; window.dispatchEvent(new Event("celestin-phone")); }
		else if (m.t === "stop") window.dispatchEvent(new Event("celestin-stop"));
		else if (m.t === "rec") { const r = recs.get(m.id); if (r) r._on(m); }
		else if (m.t === "spoken") { const u = says.get(m.id); says.delete(m.id); S.speaking = says.size > 0; if (u && u.onend) u.onend({}); }
	};
	window.CelestinPhone = { v: 1, ready: () => !!state.hands, run: (id, name, args) => send({ t: "run", id, name, args }), turnOn: () => send({ t: "enable" }), bar: (o) => send({ t: "bar", ...o }) };
	class Rec {
		constructor() { this.id = ++n; this.done = []; this.lang = ""; this.continuous = false; this.interimResults = false; }
		start() { this.done = []; this.live = true; recs.set(this.id, this); send({ t: "listen", id: this.id, lang: this.lang || navigator.language }); }
		stop() { send({ t: "unlisten", id: this.id }); }
		abort() { this.live = false; recs.delete(this.id); send({ t: "unlisten", id: this.id }); if (this.onend) setTimeout(() => this.onend && this.onend({}), 0); }
		_on(m) {
			if (!this.live) return;
			const res = (text, fin) => Object.assign([{ transcript: text, confidence: 1 }], { isFinal: fin }), give = (list, i) => this.onresult && this.onresult({ resultIndex: i, results: list });
			if (m.text) { if (m.fin) { this.done.push(res(m.text, true)); give(this.done.slice(), this.done.length - 1); } else if (this.interimResults) give([...this.done, res(m.text, false)], this.done.length); }
			if (m.fin && !this.continuous) return this._end();
			if (m.err) { if (this.continuous && !/not-allowed/.test(m.err)) return send({ t: "listen", id: this.id, lang: this.lang || navigator.language }); if (this.onerror) this.onerror({ error: m.err }); this._end(); }
			else if (m.fin && this.continuous) send({ t: "listen", id: this.id, lang: this.lang || navigator.language });
		}
		_end() { this.live = false; recs.delete(this.id); if (this.onend) this.onend({}); }
	}
	window.SpeechRecognition = window.webkitSpeechRecognition = Rec;
	window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t || ""; this.rate = 1; this.pitch = 1; this.lang = ""; this.voice = null; } };
	const S = { speaking: false, pending: false, paused: false, getVoices: () => state.voices || [], speak: (u) => { const id = ++n; says.set(id, u); S.speaking = true; send({ t: "say", id, text: u.text, lang: u.lang, rate: u.rate, pitch: u.pitch, voice: u.voice ? u.voice.name : "" }); }, cancel: () => { says.clear(); S.speaking = false; send({ t: "hush" }); }, pause() {}, resume() {}, addEventListener() {}, removeEventListener() {} };
	Object.defineProperty(window, "speechSynthesis", { configurable: true, value: S });
	send({ t: "hello" });
	// the phone's own bars take the page's colour, whichever look it's in
	let was = "";
	const look = () => { const b = document.body && getComputedStyle(document.body).backgroundColor, m = /(\d+)\D+(\d+)\D+(\d+)(?:\D+([\d.]+))?/.exec(b || ""); if (!m || m[4] === "0" || b === was) return; was = b; send({ t: "look", r: +m[1], g: +m[2], b: +m[3] }); };
	addEventListener("DOMContentLoaded", () => { look(); new MutationObserver(() => setTimeout(look, 60)).observe(document.documentElement, { attributes: true }); new MutationObserver(() => setTimeout(look, 60)).observe(document.body, { attributes: true }); setTimeout(look, 1500); });
})();
