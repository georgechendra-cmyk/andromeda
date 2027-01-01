package dev.pages.celestin;

import android.os.*;
import android.util.Log;
import android.view.accessibility.*; import org.json.*; import java.util.*;

/** Only in the copy GitHub tests on a pretend phone (BuildConfig.SELFTEST), never in the one people install. */
class SelfTest {
	static boolean did, paged;
	static void log(String s) { Log.i("CELESTIN-TEST", s); }
	static void hands(Hands h) {
		if (did) return; did = true; log("hands on");
		h.bar(true, "Working", "Testing its hands", null);
		new Handler(Looper.getMainLooper()).postDelayed(() -> step(h, 0), 4000);
	}
	// (not "Airplane mode": Android leaves that row out of what it tells a service like this one, though it is in the picture)
	static final String[][] STEPS = {
		{ "sees the screen", "screenshot", "{}", "x and y are pixels" },
		{ "opens an app by its name, and proves it's there", "act", "{\"steps\":[{\"do\":\"open\",\"app\":\"settings\"},{\"do\":\"expect\",\"name\":\"Network & internet\",\"ms\":9000}]}", "Checked: \"Network & internet\" is there" },
		{ "presses by name, and gets there", "act", "{\"steps\":[{\"do\":\"tap\",\"name\":\"Network & internet\"},{\"do\":\"expect\",\"name\":\"Hotspot & tethering\",\"ms\":9000}]}", "Checked: \"Hotspot & tethering\" is there" },
		{ "goes back", "act", "{\"steps\":[{\"do\":\"press\",\"key\":\"back\"},{\"do\":\"expect\",\"name\":\"Network & internet\",\"ms\":6000}]}", "Checked: \"Network & internet\"" },
		{ "swipes and draws", "act", "{\"steps\":[{\"do\":\"swipe\",\"x\":250,\"y\":800,\"to_x\":250,\"to_y\":400,\"ms\":250},{\"do\":\"draw\",\"strokes\":[[100,300,200,420,300,300],[120,500,280,500]]}]}", "Drew 2 strokes" },
		{ "says plainly what isn't there", "act", "{\"steps\":[{\"do\":\"tap\",\"name\":\"Nothing called this\"}]}", "There's nothing called" },
	};
	// (what Android says is on the screen, for finding out why something wasn't found)
	static void seen(Hands h) {
		StringBuilder b = new StringBuilder("tree:");
		for (AccessibilityNodeInfo r : h.roots()) { int[] c = { 0, 0, 0 }; ArrayDeque<AccessibilityNodeInfo> q = new ArrayDeque<>(); q.add(r); while (!q.isEmpty() && c[0] < 3000) { AccessibilityNodeInfo n = q.poll(); c[0]++; if (n.isVisibleToUser()) c[1]++; if (n.getText() != null) c[2]++; for (int i = 0; i < n.getChildCount(); i++) { AccessibilityNodeInfo k = n.getChild(i); if (k != null) q.add(k); else b.append(" (child ").append(i).append(" of ").append(n.getClassName()).append(" missing)"); } } b.append(" window ").append(r.getWindowId()).append(" ").append(r.getPackageName()).append(": ").append(c[0]).append(" things, ").append(c[1]).append(" visible, ").append(c[2]).append(" with words, 'Hotspot' found by Android ").append(r.findAccessibilityNodeInfosByText("Hotspot").size()).append("x;"); }
		log(b.toString());
	}
	static void step(Hands h, int i) {
		if (i >= STEPS.length) { stop(h); return; }
		long t = SystemClock.uptimeMillis();
		try { h.run(STEPS[i][1], new JSONObject(STEPS[i][2]), (text, pic) -> { log((text.contains(STEPS[i][3]) && (pic != null) ? "ok   " : "FAIL ") + STEPS[i][0] + " (" + (SystemClock.uptimeMillis() - t) + " ms, picture " + (pic == null ? 0 : pic.length() / 1000) + "k) " + text.replace("\n", " | ")); if (!text.contains(STEPS[i][3])) seen(h); new Handler(Looper.getMainLooper()).postDelayed(() -> step(h, i + 1), 900); }); } catch (JSONException e) { log("FAIL " + e); }
	}
	static void stop(Hands h) {
		try { long[] t = { 0 }; h.run("act", new JSONObject("{\"steps\":[{\"do\":\"wait\",\"ms\":9000}]}"), (text, pic) -> { log((text.startsWith("STOPPED") && SystemClock.uptimeMillis() - t[0] < 300 ? "ok   " : "FAIL ") + "the X stops it at once (" + (SystemClock.uptimeMillis() - t[0]) + " ms)"); log("HANDS DONE"); }); new Handler(Looper.getMainLooper()).postDelayed(() -> { t[0] = SystemClock.uptimeMillis(); h.stop = true; }, 1000); } catch (JSONException e) { log("FAIL " + e); }
	}
	static void page(Main m) {
		if (paged) return; paged = true;
		new Handler(Looper.getMainLooper()).postDelayed(() -> m.web.evaluateJavascript("JSON.stringify({ phone: !!window.CelestinPhone, bridgeInFrames: (() => { const f = document.createElement('iframe'); f.sandbox = 'allow-scripts'; document.body.append(f); return 'n/a'; })(), rec: /Rec/.test(String(window.SpeechRecognition)), handsOff: typeof hoTurn, hands: !!(window.phoneHands && phoneHands()), voices: speechSynthesis.getVoices().length })", r -> { log("page " + r); log("PAGE DONE"); }), 9000);
	}
}
