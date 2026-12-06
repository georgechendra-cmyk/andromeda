// ------------------------------------------------------------------ the shared whiteboard (Celestin Together)
// A live board everyone in a call can see and edit from one link, with Celestin on it too: it reads what people write, and
// puts the decisions, action items and its recommendations there (Grok Bot has no whiteboard; this is how Together beats
// it). One Durable Object per board holds its things and its people's sockets, hibernating: a board nobody is moving on
// costs nothing. The link carries the board's key after a "#", so the key never reaches a server log; the page sends it
// in its first message. Only the creator's Celestin (with the second key, which never leaves the creator) can be
// "Celestin" on a board.
//
// Free plan: Durable Objects on SQLite storage are on Workers Free. A message in is 1/20 of a request, so cursors are
// sent at most 8 times a second and a ping every 25 s is answered without waking the board (setWebSocketAutoResponse).
import { DurableObject } from "cloudflare:workers";
import PAGE from "./board.html";

const MAX_ITEMS = 3000, MAX_MSG = 400000, MAX_PEOPLE = 50, MAX_SOCKETS = 80;
const KINDS = new Set(["note", "text", "rect", "ellipse", "line", "arrow", "pen"]);
const COLORS = new Set(["yellow", "pink", "green", "blue", "purple", "orange", "gray", "white", "ink", "red"]);
const PEOPLE = ["#e5484d", "#0a7cff", "#2f9e5b", "#f76b15", "#8e4ec6", "#d6409f", "#12a594", "#e8a600", "#3e63dd", "#c2298a"];
const fin = (v, lo, hi, d = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const r1 = (n) => Math.round(n * 10) / 10;
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0")).join("");
export const boardSha = async (s) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)))));
export const boardKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replace(/[+/]/g, (c) => (c === "+" ? "-" : "_"));
const rid = () => hex(crypto.getRandomValues(new Uint8Array(6)));

// one thing on the board, as anyone may send it: checked, clamped, and only what the board knows (no markup anywhere:
// the page shows text as text)
export function cleanItem(raw) {
	if (!raw || typeof raw !== "object") return null;
	const id = String(raw.id || ""), k = String(raw.k || "");
	if (!/^[\w-]{1,40}$/.test(id) || !KINDS.has(k)) return null;
	const box = k === "note" || k === "text" || k === "rect" || k === "ellipse";
	const it = { id, k, x: r1(fin(raw.x, -1e6, 1e6)), y: r1(fin(raw.y, -1e6, 1e6)), z: fin(raw.z, -1e9, 1e9) };
	if (box) { it.w = r1(fin(raw.w, 8, 4000, 200)); it.h = r1(fin(raw.h, 8, 4000, 200)); it.t = String(raw.t == null ? "" : raw.t).slice(0, 4000); }
	else if (k !== "pen") { it.w = r1(fin(raw.w, -1e5, 1e5)); it.h = r1(fin(raw.h, -1e5, 1e5)); }
	if (k === "pen") {
		const pts = (Array.isArray(raw.pts) ? raw.pts.slice(0, 2000) : []).filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1]));
		if (!pts.length) return null;
		it.pts = pts.map((p) => [r1(fin(p[0], -1e5, 1e5)), r1(fin(p[1], -1e5, 1e5))]);
	}
	if (k !== "note" && k !== "text") it.sw = fin(raw.sw, 1, 40, 3);
	if (k === "text") it.s = fin(raw.s, 10, 200, 28);
	it.c = COLORS.has(raw.c) ? raw.c : k === "note" ? "yellow" : "ink";
	if (raw.g != null && raw.g !== "") it.g = String(raw.g).slice(0, 24);
	return it;
}

// the page anyone with the link opens (no account): its script is the only one allowed to run, and it may only talk to
// this server
export function boardPage(url) {
	const nonce = boardKey().replace(/[-_]/g, "x");
	return new Response(PAGE.replace(/__NONCE__/g, nonce), {
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"Content-Security-Policy": "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self' wss://" + url.host + (url.protocol === "http:" ? " ws://" + url.host : "") + "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
			"X-Frame-Options": "DENY",
			"X-Content-Type-Options": "nosniff",
			"Referrer-Policy": "no-referrer",
		},
	});
}

export class Board extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		this.items = null;
		this.meta = null;
		this.rate = new WeakMap();
		// (keeping the line open: answered here, without waking the board)
		try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}')); } catch {}
	}
	async load() {
		if (this.items) return;
		const [list, meta] = await Promise.all([this.ctx.storage.list({ prefix: "i:" }), this.ctx.storage.get("meta")]);
		const items = new Map();
		for (const [k, v] of list) items.set(k.slice(2), v);
		this.items = items;
		this.meta = meta || null;
	}
	async fetch(req) {
		const u = new URL(req.url);
		await this.load();
		if (u.pathname === "/init" && req.method === "POST") {
			if (this.meta) return new Response("exists", { status: 409 });
			const b = await req.json();
			this.meta = { hash: String(b.hash), ohash: String(b.ohash), title: String(b.title || "Whiteboard").slice(0, 80), owner: String(b.owner || ""), at: Date.now() };
			await this.ctx.storage.put("meta", this.meta);
			return new Response("ok");
		}
		if (u.pathname === "/drop" && req.method === "POST") {
			for (const s of this.ctx.getWebSockets()) { try { s.send(JSON.stringify({ t: "bad", why: "This board was deleted." })); s.close(4004, "Deleted"); } catch {} }
			await this.ctx.storage.deleteAll();
			this.items = new Map();
			this.meta = null;
			return new Response("ok");
		}
		if (u.pathname === "/ws") {
			if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
			const pair = new WebSocketPair(), [client, server] = Object.values(pair);
			this.ctx.acceptWebSocket(server);
			server.serializeAttachment({ ok: false });
			// (too many open lines to one board: this one is told why and closed)
			if (this.ctx.getWebSockets().length > MAX_SOCKETS) { try { server.send(JSON.stringify({ t: "bad", why: "Too many people are on this board right now. Try again in a minute." })); server.close(4029, "Full"); } catch {} }
			return new Response(null, { status: 101, webSocket: client });
		}
		return new Response("Not found", { status: 404 });
	}
	people(except) {
		return this.ctx.getWebSockets().filter((s) => s !== except).map((s) => s.deserializeAttachment() || {}).filter((a) => a.ok).map((a) => ({ id: a.id, name: a.name, color: a.color, ...(a.cel ? { cel: 1 } : {}) }));
	}
	cast(msg, except) {
		const s = JSON.stringify(msg);
		for (const w of this.ctx.getWebSockets()) {
			if (w === except) continue;
			const a = w.deserializeAttachment();
			if (a && a.ok) try { w.send(s); } catch {}
		}
	}
	async hello(ws, m) {
		const bad = (why) => { try { ws.send(JSON.stringify({ t: "bad", why })); ws.close(4003, "No"); } catch {} };
		if (m.t !== "hello") return bad("This page is out of date: reload it.");
		if (!this.meta) return bad("This board doesn't exist any more, or its link is wrong.");
		if ((await boardSha(String(m.key || ""))) !== this.meta.hash) return bad("This link isn't right: ask for the board's link again.");
		const live = this.ctx.getWebSockets().filter((s) => s !== ws && (s.deserializeAttachment() || {}).ok);
		if (live.length >= MAX_PEOPLE) return bad("This board is full (" + MAX_PEOPLE + " people are on it).");
		const cel = !!(m.okey && (await boardSha(String(m.okey))) === this.meta.ohash);
		let name = cel ? "Celestin" : String(m.name || "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 32) || "Guest";
		if (!cel && /^celestin\b/i.test(name)) name += " (guest)";
		const used = new Set(live.map((s) => s.deserializeAttachment().color));
		const color = cel ? "#111111" : PEOPLE.find((c) => !used.has(c)) || PEOPLE[live.length % PEOPLE.length];
		const who = { ok: true, id: rid(), name, color, ...(cel ? { cel: 1 } : {}) };
		ws.serializeAttachment(who);
		ws.send(JSON.stringify({ t: "state", me: who.id, name, color, title: this.meta.title, items: [...this.items.values()], people: this.people() }));
		this.cast({ t: "people", people: this.people() }, ws);
	}
	async webSocketMessage(ws, raw) {
		if (typeof raw !== "string" || raw.length > MAX_MSG) { try { ws.close(1009, "Too big"); } catch {} return; }
		let m;
		try { m = JSON.parse(raw); } catch { return; }
		if (!m || typeof m !== "object") return;
		await this.load();
		const me = ws.deserializeAttachment() || {};
		if (!me.ok) return this.hello(ws, m);
		// (a burst limit: past 80 messages a second from one person, the rest are dropped)
		const t = Date.now(), r = this.rate.get(ws) || { at: t, n: 0 };
		if (t - r.at > 1000) { r.at = t; r.n = 0; }
		r.n++;
		this.rate.set(ws, r);
		if (r.n > 80) return;
		if (m.t === "cur") { this.cast({ t: "cur", id: me.id, name: me.name, color: me.color, x: Math.round(fin(m.x, -1e6, 1e6)), y: Math.round(fin(m.y, -1e6, 1e6)) }, ws); return; }
		if (m.t === "ping") { try { ws.send('{"t":"pong"}'); } catch {} return; }
		if (m.t === "put") {
			const ok = [], keep = [], gone = [], store = {};
			let full = false;
			for (const one of Array.isArray(m.items) ? m.items.slice(0, 500) : []) {
				const it = cleanItem(one), oid = one && typeof one.id === "string" ? one.id : "";
				const had = it ? this.items.get(it.id) : oid && this.items.get(oid);
				// (what can't be taken is answered with how it really is, so the sender's board stays the same as everyone's:
				// a change to something already deleted, a new thing past the limit, a change of kind, or something malformed)
				if (!it || (!had && !one.new) || (had && had.k !== it.k) || (!had && this.items.size >= MAX_ITEMS)) {
					if (it && !had && one.new && this.items.size >= MAX_ITEMS) full = true;
					if (had) keep.push(had); else if (oid) gone.push(oid);
					continue;
				}
				it.o = had ? had.o : me.name;
				it.by = me.name;
				if (had ? had.cel : me.cel) it.cel = 1;
				this.items.set(it.id, it);
				store["i:" + it.id] = it;
				ok.push(it);
			}
			const ks = Object.keys(store);
			for (let i = 0; i < ks.length; i += 128) await this.ctx.storage.put(Object.fromEntries(ks.slice(i, i + 128).map((k) => [k, store[k]])));
			if (ok.length) this.cast({ t: "put", from: me.id, items: ok });
			if (keep.length || gone.length) try { ws.send(JSON.stringify({ t: "no", items: keep, gone, why: full ? "This board is full (" + MAX_ITEMS + " things on it): delete some to add more." : "" })); } catch {}
			return;
		}
		if (m.t === "del") {
			const ids = [...new Set((Array.isArray(m.ids) ? m.ids.slice(0, MAX_ITEMS) : []).map(String))].filter((id) => this.items.has(id));
			for (const id of ids) this.items.delete(id);
			for (let i = 0; i < ids.length; i += 128) await this.ctx.storage.delete(ids.slice(i, i + 128).map((id) => "i:" + id));
			if (ids.length) this.cast({ t: "del", from: me.id, ids });
		}
	}
	async webSocketClose(ws) {
		try { ws.close(1000, "Bye"); } catch {}
		this.cast({ t: "people", people: this.people(ws) }, ws);
	}
	async webSocketError(ws) {
		this.cast({ t: "people", people: this.people(ws) }, ws);
	}
}
