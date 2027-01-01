package dev.pages.celestin;

import android.accessibilityservice.*;
import android.content.*;
import android.content.pm.*;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.os.*;
import android.util.Base64;
import android.view.*;
import android.view.accessibility.*;
import android.webkit.WebView;
import android.widget.*;
import org.json.*;
import java.io.ByteArrayOutputStream;
import java.util.*;
import java.util.concurrent.*;

/** This phone's hands: sees the screen, taps, types, swipes and draws, with a bar over everything whose X stops it at once. */
public class Hands extends AccessibilityService {
	interface Done { void done(String text, String pic); }
	static class Stopped extends RuntimeException { }
	static volatile Hands me;
	volatile boolean stop;
	float scale = 1;
	final ExecutorService work = Executors.newSingleThreadExecutor();
	final Handler ui = new Handler(Looper.getMainLooper());
	LinearLayout bar; TextView head, text; View dot; WebView panel; Cursor arrow; WindowManager wm; WindowManager.LayoutParams barAt, arrowAt;

	@Override protected void onServiceConnected() { me = this; wm = getSystemService(WindowManager.class); fresh(); if (Main.me != null) Main.me.state(); if (BuildConfig.SELFTEST) SelfTest.hands(this); }
	@Override public boolean onUnbind(Intent i) { me = null; if (Main.me != null) Main.me.state(); return super.onUnbind(i); }
	@Override public void onAccessibilityEvent(AccessibilityEvent e) { }
	@Override public void onInterrupt() { stop = true; }

	// ---- the bar and the cursor
	int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }
	static class Cursor extends View {
		final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG); final Path a = new Path(); final float d;
		Cursor(Context c, float d) { super(c); this.d = d; float[] q = { 1, 1, 1, 21, 6.5f, 16, 10, 24, 13.5f, 22.5f, 10, 15, 17, 15 }; a.moveTo(q[0] * d, q[1] * d); for (int i = 2; i < q.length; i += 2) a.lineTo(q[i] * d, q[i + 1] * d); a.close(); }
		@Override protected void onDraw(Canvas c) { p.setStyle(Paint.Style.FILL); p.setColor(0xff8b5cf6); c.drawPath(a, p); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(1.5f * d); p.setColor(Color.WHITE); c.drawPath(a, p); }
	}
	WindowManager.LayoutParams over(int w, int h, int flags) { WindowManager.LayoutParams l = new WindowManager.LayoutParams(w, h, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | flags, PixelFormat.TRANSLUCENT); return l; }
	void bar(boolean on, String h, String t, String show) {
		ui.post(() -> {
			if (!on) { if (bar != null) { wm.removeView(bar); bar = null; panel = null; } if (arrow != null) { wm.removeView(arrow); arrow = null; } return; }
			if (bar == null) {
				bar = new LinearLayout(this); bar.setOrientation(LinearLayout.VERTICAL);
				GradientDrawable g = new GradientDrawable(); g.setColor(0xf2171522); g.setCornerRadii(new float[] { dp(18), dp(18), dp(18), dp(18), 0, 0, 0, 0 }); bar.setBackground(g); bar.setClipToOutline(true);
				LinearLayout row = new LinearLayout(this); row.setGravity(Gravity.CENTER_VERTICAL); row.setPadding(dp(14), dp(7), dp(8), dp(7));
				dot = new View(this); GradientDrawable o = new GradientDrawable(); o.setShape(GradientDrawable.OVAL); o.setColor(0xffa78bfa); dot.setBackground(o); row.addView(dot, new LinearLayout.LayoutParams(dp(11), dp(11)));
				LinearLayout ts = new LinearLayout(this); ts.setOrientation(LinearLayout.VERTICAL); ts.setPadding(dp(10), 0, dp(8), 0);
				head = new TextView(this); head.setTextColor(0xfff4f2ff); head.setTextSize(13.5f); head.setTypeface(Typeface.DEFAULT_BOLD); head.setSingleLine(); ts.addView(head);
				text = new TextView(this); text.setTextColor(0xffb9b4cf); text.setTextSize(12.5f); text.setSingleLine(); text.setEllipsize(android.text.TextUtils.TruncateAt.END); ts.addView(text);
				ts.setOnClickListener(v -> startActivity(new Intent(this, Main.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)));
				row.addView(ts, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
				TextView x = new TextView(this); x.setText("\u2715"); x.setContentDescription("Stop Celestin"); x.setTextColor(0xffdcd8ee); x.setTextSize(16); x.setGravity(Gravity.CENTER); GradientDrawable xb = new GradientDrawable(); xb.setColor(0xff2a2738); xb.setCornerRadius(dp(11)); x.setBackground(xb);
				x.setOnClickListener(v -> { stop = true; text.setText("Stopped"); if (Main.me != null) Main.me.tell("stop"); });
				row.addView(x, new LinearLayout.LayoutParams(dp(46), dp(42))); bar.addView(row);
				barAt = over(Math.min(dp(440), getResources().getDisplayMetrics().widthPixels - dp(16)), ViewGroup.LayoutParams.WRAP_CONTENT, 0); barAt.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL; wm.addView(bar, barAt);
				arrow = new Cursor(this, getResources().getDisplayMetrics().density); arrowAt = over(dp(20), dp(27), WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN); arrowAt.gravity = Gravity.TOP | Gravity.LEFT; arrow.setVisibility(View.GONE); wm.addView(arrow, arrowAt);
			}
			head.setText(h); text.setText(t);
			if (show != null) {
				if (panel != null) { bar.removeView(panel); panel.destroy(); panel = null; }
				if (!show.isEmpty()) { panel = new WebView(this); panel.getSettings().setJavaScriptEnabled(true); panel.getSettings().setMediaPlaybackRequiresUserGesture(false); panel.getSettings().setAllowFileAccess(false); panel.setBackgroundColor(0xff0d0c14); bar.addView(panel, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(260))); panel.loadDataWithBaseURL(null, show, "text/html", "utf-8", null); }
			}
		});
	}
	void pointAt(float x, float y) { ui.post(() -> { if (arrow == null) return; arrow.setVisibility(View.VISIBLE); arrowAt.x = Math.round(x); arrowAt.y = Math.round(y); wm.updateViewLayout(arrow, arrowAt); }); }
	void veil(boolean hide) { CountDownLatch l = new CountDownLatch(1); ui.post(() -> { if (bar != null) bar.setVisibility(hide ? View.INVISIBLE : View.VISIBLE); if (arrow != null && hide) arrow.setVisibility(View.GONE); l.countDown(); }); try { l.await(500, TimeUnit.MILLISECONDS); } catch (InterruptedException e) { } }

	// ---- what it's asked to do, one thing at a time
	void run(String name, JSONObject a, Done d) {
		stop = false;
		work.execute(() -> {
			StringBuilder said = new StringBuilder(); String pic = null;
			try {
				if (name.equals("act")) { act(a, said); nap(450); }
				pic = shot(said);
			} catch (Stopped e) { said.append("STOPPED: the user pressed X. Do nothing more until they ask again."); }
			catch (Exception e) { said.append(e.getMessage() == null ? e.toString() : e.getMessage()); if (pic == null && !stop) try { nap(300); pic = shot(said.append("\n")); } catch (Exception e2) { } }
			d.done(said.toString().trim(), pic);
		});
	}
	void nap(long ms) { long end = SystemClock.uptimeMillis() + ms; while (true) { if (stop) throw new Stopped(); long left = end - SystemClock.uptimeMillis(); if (left <= 0) return; SystemClock.sleep(Math.min(30, left)); } }
	static final java.util.regex.Pattern PRIVATE = java.util.regex.Pattern.compile("camera|gallery|photos|\\.photo|authenticator|password|keepass|bitwarden", java.util.regex.Pattern.CASE_INSENSITIVE);
	// what's on the screen NOW: Android keeps a copy, and only renews it for changes it tells this service about, so a page that
	// opened inside the same app looked like the old one
	AccessibilityNodeInfo root() { if (Build.VERSION.SDK_INT >= 33) clearCache(); return getRootInActiveWindow(); }
	void fresh() { if (Build.VERSION.SDK_INT >= 33) return; AccessibilityServiceInfo i = getServiceInfo(); if (i == null) return; i.eventTypes |= AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED | AccessibilityEvent.TYPE_VIEW_SCROLLED | AccessibilityEvent.TYPE_WINDOWS_CHANGED; setServiceInfo(i); }
	String frontApp() { AccessibilityNodeInfo r = root(); return r == null || r.getPackageName() == null ? "" : r.getPackageName().toString(); }
	static class Shot { Bitmap b; int err; }
	String shot(StringBuilder said) throws Exception {
		if (PRIVATE.matcher(frontApp()).find()) { said.append("(No picture: their camera, photos or passwords are open. Leave them alone unless they ask for them by name.)"); return null; }
		for (int k = 0; k < 5; k++) {
			veil(true); SystemClock.sleep(60);
			CountDownLatch l = new CountDownLatch(1); Shot s = new Shot();
			takeScreenshot(Display.DEFAULT_DISPLAY, getMainExecutor(), new TakeScreenshotCallback() {
				@Override public void onSuccess(ScreenshotResult r) { Bitmap h = Bitmap.wrapHardwareBuffer(r.getHardwareBuffer(), r.getColorSpace()); s.b = h == null ? null : h.copy(Bitmap.Config.ARGB_8888, false); r.getHardwareBuffer().close(); l.countDown(); }
				@Override public void onFailure(int e) { s.err = e; l.countDown(); }
			});
			l.await(4, TimeUnit.SECONDS); veil(false);
			if (s.b != null) {
				float f = Math.min(1f, 1100f / Math.max(s.b.getWidth(), s.b.getHeight())); int w = Math.round(s.b.getWidth() * f), h = Math.round(s.b.getHeight() * f); scale = 1f / f;
				ByteArrayOutputStream o = new ByteArrayOutputStream(); Bitmap.createScaledBitmap(s.b, w, h, true).compress(Bitmap.CompressFormat.JPEG, 74, o);
				said.append("The phone's screen (").append(appName(frontApp())).append(" in front), ").append(w).append(" x ").append(h).append(": x and y are pixels in it.");
				return Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP);
			}
			// (Android allows about one a second)
			nap(s.err == ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT ? 450 : 250);
		}
		said.append("(The screen couldn't be seen: this app doesn't allow pictures of it.)"); return null;
	}
	String appName(String pkg) { try { return getPackageManager().getApplicationLabel(getPackageManager().getApplicationInfo(pkg, 0)).toString(); } catch (Exception e) { return pkg; } }

	void act(JSONObject a, StringBuilder said) throws Exception {
		JSONArray steps = a.optJSONArray("steps"); if (steps == null) steps = new JSONArray(); int n = 0;
		for (int i = 0; i < steps.length() && i < 60; i++) {
			if (stop) throw new Stopped();
			JSONObject s = steps.getJSONObject(i); String d = s.optString("do");
			if (!d.matches("press|open|wait") && PRIVATE.matcher(frontApp()).find() && !a.optBoolean("user_named")) throw new Exception("NOT DONE: their camera, photos or passwords are open, and they didn't ask for them.");
			try { one(d, s, said); } catch (Stopped e) { throw e; } catch (Exception e) { throw new Exception("Did " + n + " of " + steps.length() + " steps, then: " + e.getMessage()); }
			n++; nap(d.equals("open") ? 900 : 130);
		}
		said.append("Did all ").append(n).append(" steps.\n");
	}
	void one(String d, JSONObject s, StringBuilder said) throws Exception {
		float x = (float) s.optDouble("x", -1) * scale, y = (float) s.optDouble("y", -1) * scale;
		switch (d) {
			case "tap": case "hold": {
				String name = s.optString("name"); long ms = d.equals("hold") ? Math.max(500, Math.min(10000, s.optLong("ms", 800))) : 60;
				if (!name.isEmpty()) {
					AccessibilityNodeInfo f = find(name); if (f == null) throw new Exception("There's nothing called \"" + name + "\" on the screen: look at the picture, or scroll to it." + there());
					Rect r = new Rect(); f.getBoundsInScreen(r); pointAt(r.centerX(), r.centerY()); nap(90);
					AccessibilityNodeInfo c = f; while (c != null && !c.isClickable()) c = c.getParent();
					if (d.equals("tap") && c != null && c.performAction(AccessibilityNodeInfo.ACTION_CLICK)) { said.append("Pressed \"").append(label(f)).append("\".\n"); return; }
					x = r.exactCenterX(); y = r.exactCenterY(); said.append("Tapped \"").append(label(f)).append("\".\n");
				} else if (x < 0 || y < 0) throw new Exception("tap needs a name, or x and y.");
				pointAt(x, y); Path p = new Path(); p.moveTo(x, y); go(List.of(new GestureDescription.StrokeDescription(p, 0, ms))); return;
			}
			case "swipe": { float x2 = (float) s.optDouble("to_x") * scale, y2 = (float) s.optDouble("to_y") * scale; pointAt(x, y); Path p = new Path(); p.moveTo(x, y); p.lineTo(x2, y2); go(List.of(new GestureDescription.StrokeDescription(p, 0, Math.max(40, Math.min(8000, s.optLong("ms", 300)))))); pointAt(x2, y2); return; }
			case "draw": {
				JSONArray st = s.optJSONArray("strokes"); if (st == null || st.length() == 0) throw new Exception("There's nothing to draw.");
				for (int i = 0; i < st.length(); i++) {
					if (stop) throw new Stopped();
					JSONArray q = st.getJSONArray(i); Path p = new Path(); float lx = 0, ly = 0, len = 0;
					for (int k = 0; k + 1 < q.length(); k += 2) { float px = Math.max(0, (float) q.getDouble(k) * scale), py = Math.max(0, (float) q.getDouble(k + 1) * scale); if (k == 0) p.moveTo(px, py); else { p.lineTo(px, py); len += Math.hypot(px - lx, py - ly); } lx = px; ly = py; }
					go(List.of(new GestureDescription.StrokeDescription(p, 0, Math.max(45, Math.min(4000, (long) (len / 2.4f)))))); pointAt(lx, ly);
				}
				said.append("Drew ").append(st.length()).append(" strokes.\n"); return;
			}
			case "type": {
				AccessibilityNodeInfo r = root(), f = r == null ? null : r.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
				if (f == null && r != null) f = firstField(r); if (f == null) throw new Exception("No text field is open: tap it first.");
				if (f.isPassword()) throw new Exception("NOT DONE: that's a password field. They type it themselves.");
				CharSequence was = f.isShowingHintText() || f.getText() == null ? "" : f.getText(); Bundle b = new Bundle(); b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, was + s.optString("text"));
				if (!f.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b)) throw new Exception("That field didn't take the text."); return;
			}
			case "press": {
				String k = s.optString("key").toLowerCase(Locale.ROOT);
				if (k.equals("enter")) { AccessibilityNodeInfo r = root(), f = r == null ? null : r.findFocus(AccessibilityNodeInfo.FOCUS_INPUT); if (f == null || !f.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())) throw new Exception("There's nothing to press enter in."); return; }
				int g = k.equals("back") ? GLOBAL_ACTION_BACK : k.equals("home") ? GLOBAL_ACTION_HOME : k.equals("recents") ? GLOBAL_ACTION_RECENTS : k.equals("notifications") ? GLOBAL_ACTION_NOTIFICATIONS : -1;
				if (g < 0) throw new Exception("There's no key called \"" + k + "\" on a phone (back, home, recents, notifications, enter)."); performGlobalAction(g); return;
			}
			case "open": {
				String q = s.optString("app").trim().toLowerCase(Locale.ROOT); PackageManager pm = getPackageManager(); ResolveInfo best = null; int top = 0;
				for (ResolveInfo i : pm.queryIntentActivities(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)) { String l = i.loadLabel(pm).toString().toLowerCase(Locale.ROOT); int v = l.equals(q) ? 3 : l.startsWith(q) ? 2 : l.contains(q) ? 1 : 0; if (v > top) { top = v; best = i; } }
				if (best == null) throw new Exception("There's no app called \"" + s.optString("app") + "\" on this phone.");
				if (PRIVATE.matcher(best.activityInfo.packageName).find() && !q.matches(".*(camera|photo|gallery|password|authenticator).*")) throw new Exception("NOT DONE: that's their camera, photos or passwords.");
				startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setClassName(best.activityInfo.packageName, best.activityInfo.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)); said.append("Opened ").append(best.loadLabel(pm)).append(".\n"); return;
			}
			case "expect": { String q = s.optString("name"); long end = SystemClock.uptimeMillis() + Math.min(15000, s.optLong("ms", 3000)); while (find(q) == null) { if (SystemClock.uptimeMillis() > end) { said.append("NOT THERE YET: nothing called \"").append(q).append("\" appeared. Look, and fix it before saying it's done.").append(there()).append("\n"); return; } nap(200); } said.append("Checked: \"").append(q).append("\" is there.\n"); return; }
			case "wait": nap(Math.max(0, Math.min(15000, s.optLong("ms", 500)))); return;
		}
		throw new Exception("There's no step called \"" + d + "\".");
	}
	void go(List<GestureDescription.StrokeDescription> l) throws Exception {
		GestureDescription.Builder b = new GestureDescription.Builder(); long ms = 0; for (GestureDescription.StrokeDescription s : l) { b.addStroke(s); ms = Math.max(ms, s.getStartTime() + s.getDuration()); }
		CountDownLatch c = new CountDownLatch(1); boolean[] ok = { false };
		if (!dispatchGesture(b.build(), new GestureResultCallback() { @Override public void onCompleted(GestureDescription g) { ok[0] = true; c.countDown(); } @Override public void onCancelled(GestureDescription g) { c.countDown(); } }, null)) throw new Exception("Android didn't take the touch.");
		c.await(ms + 3000, TimeUnit.MILLISECONDS); if (stop) throw new Stopped(); if (!ok[0]) throw new Exception("The touch was interrupted (someone touched the screen).");
	}
	static String label(AccessibilityNodeInfo n) { CharSequence t = n.getText() != null && n.getText().length() > 0 ? n.getText() : n.getContentDescription(); return t == null ? "" : t.toString(); }
	AccessibilityNodeInfo firstField(AccessibilityNodeInfo n) { if (n.isEditable() && n.isVisibleToUser()) return n; for (int i = 0; i < n.getChildCount(); i++) { AccessibilityNodeInfo c = n.getChild(i); if (c == null) continue; AccessibilityNodeInfo f = firstField(c); if (f != null) return f; } return null; }
	// every window there is to use, the one in front first (a dialog, a keyboard or a half of a split screen is its own); never
	// Celestin's own bar and arrow
	List<AccessibilityNodeInfo> roots() {
		List<AccessibilityNodeInfo> out = new ArrayList<>(); AccessibilityNodeInfo front = root(); if (front != null) out.add(front);
		try { for (AccessibilityWindowInfo w : getWindows()) { if (w.getType() == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY || w.getType() == AccessibilityWindowInfo.TYPE_SYSTEM) continue; AccessibilityNodeInfo r = w.getRoot(); if (r != null && (front == null || r.getWindowId() != front.getWindowId())) out.add(r); } } catch (Exception e) { }
		return out;
	}
	interface Each { boolean node(AccessibilityNodeInfo n, String label); }
	void walk(Each each) {
		ArrayDeque<AccessibilityNodeInfo> todo = new ArrayDeque<>(roots());
		for (int seen = 0; !todo.isEmpty() && seen < 6000; seen++) {
			AccessibilityNodeInfo n = todo.poll(); Rect b = new Rect(); n.getBoundsInScreen(b);
			// (some apps say a thing isn't visible while it plainly is: on the screen and with a size counts too)
			if (n.isVisibleToUser() || (b.width() > 1 && b.height() > 1 && b.bottom > 0 && b.right > 0 && b.top < getResources().getDisplayMetrics().heightPixels && b.left < getResources().getDisplayMetrics().widthPixels))
				for (CharSequence c : new CharSequence[] { n.getText(), n.getContentDescription() }) if (c != null && c.toString().trim().length() > 0 && !each.node(n, c.toString().trim())) return;
			for (int i = 0; i < n.getChildCount(); i++) { AccessibilityNodeInfo c = n.getChild(i); if (c != null) todo.add(c); }
		}
	}
	AccessibilityNodeInfo find(String q) {
		String w = plain(q); if (w.isEmpty()) return null; AccessibilityNodeInfo[] best = { null }; int[] top = { 0 };
		walk((n, label) -> { String l = plain(label); int v = l.equals(w) ? 6 : l.startsWith(w) ? 4 : l.contains(w) ? 2 : 0; if (v > 0 && n.isVisibleToUser()) v++; if (v > top[0]) { top[0] = v; best[0] = n; } return true; });
		return best[0];
	}
	static String plain(String t) { return t.trim().toLowerCase(Locale.ROOT).replaceAll("[\\s\\u00a0\\u2010-\\u2015-]+", " "); }
	// what can be pressed or read there now, in its own words: said when something isn't found, so the next try isn't a guess
	String there() { if (PRIVATE.matcher(frontApp()).find()) return ""; LinkedHashSet<String> l = new LinkedHashSet<>(); walk((n, t) -> { if (t.length() <= 60) l.add(t); return l.size() < 30; }); return l.isEmpty() ? " Nothing on this screen has a name: use the picture." : " What's there by name: " + String.join("; ", l) + ". (Not everything gives its name: the picture shows the rest.)"; }
}
