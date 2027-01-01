package dev.pages.celestin;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.speech.*;
import android.speech.tts.*;
import android.util.Log;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import androidx.webkit.*;
import org.json.*;
import java.io.InputStream;
import java.util.*;

/** Celestin's own page, with a line to this phone's hands, ears and voices that only that page can use. */
public class Main extends Activity {
	static final String SITE = "https://celestin.pages.dev";
	static Main me;
	WebView web;
	FrameLayout box;
	JavaScriptReplyProxy line;
	SpeechRecognizer ears;
	TextToSpeech voice;
	boolean canSay;
	int hearing;
	ValueCallback<Uri[]> picking;
	PermissionRequest asking;
	final Handler ui = new Handler(Looper.getMainLooper());

	@Override protected void onCreate(Bundle b) {
		super.onCreate(b);
		me = this;
		web = new WebView(this);
		web.setBackgroundColor(0xff0d0c14);
		box = new FrameLayout(this);
		box.addView(web);
		box.setOnApplyWindowInsetsListener((v, in) -> { android.graphics.Insets s = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime()); v.setPadding(s.left, s.top, s.right, s.bottom); return WindowInsets.CONSUMED; });
		box.setBackgroundColor(0xfff6f5fa);
		setContentView(box);
		// (dark icons in the phone's own bars, on Celestin's light page)
		getWindow().getInsetsController().setSystemBarsAppearance(WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
		WebSettings s = web.getSettings();
		s.setJavaScriptEnabled(true);
		s.setDomStorageEnabled(true);
		s.setMediaPlaybackRequiresUserGesture(false);
		s.setAllowFileAccess(false);
		s.setAllowContentAccess(false);
		web.setWebViewClient(new WebViewClient() {
			@Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
				if (r.getUrl().toString().startsWith(SITE + "/")) return false;
				if (r.isForMainFrame()) { try { startActivity(new Intent(Intent.ACTION_VIEW, r.getUrl())); } catch (Exception e) { } return true; }
				return false;
			}
			// (no internet: said plainly, with a way to try again, and tried again by itself)
			@Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
				if (!r.isForMainFrame()) return;
				v.loadDataWithBaseURL(null, "<meta name=viewport content='width=device-width'><body style='margin:0;height:100vh;display:grid;place-content:center;gap:14px;text-align:center;font:17px sans-serif;background:#f6f5fa;color:#14121d'><b style='font-size:22px'>No internet</b><span>Celestin needs it to think. Trying again\u2026</span>", "text/html", "utf-8", null);
				ui.postDelayed(() -> v.loadUrl(SITE + "/#app"), 5000);
			}
			@Override public void onPageFinished(WebView v, String u) { if (BuildConfig.SELFTEST && u.startsWith(SITE)) SelfTest.page(Main.this); }
		});
		web.setWebChromeClient(new WebChromeClient() {
			@Override public void onPermissionRequest(PermissionRequest r) {
				if (!SITE.equals(r.getOrigin().toString().replaceAll("/$", ""))) { r.deny(); return; }
				List<String> need = new ArrayList<>();
				for (String x : r.getResources()) { if (x.equals(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) need.add(Manifest.permission.RECORD_AUDIO); if (x.equals(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) need.add(Manifest.permission.CAMERA); }
				need.removeIf(p -> checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED);
				if (need.isEmpty()) r.grant(r.getResources()); else { asking = r; requestPermissions(need.toArray(new String[0]), 7); }
			}
			@Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams p) {
				if (picking != null) picking.onReceiveValue(null);
				picking = done;
				try { Intent i = p.createIntent(); if (p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true); startActivityForResult(i, 8); } catch (Exception e) { picking = null; return false; }
				return true;
			}
		});
		Set<String> ours = Collections.singleton(SITE);
		WebViewCompat.addWebMessageListener(web, "CelestinBridge", ours, (v, m, from, main, reply) -> { if (!main) return; line = reply; try { take(new JSONObject(m.getData())); } catch (Exception e) { Log.w("Celestin", "message", e); } });
		try (InputStream in = getAssets().open("shim.js")) { WebViewCompat.addDocumentStartJavaScript(web, new String(in.readAllBytes()), ours); } catch (Exception e) { Log.w("Celestin", "shim", e); }
		voice = new TextToSpeech(this, ok -> { canSay = ok == TextToSpeech.SUCCESS; state(); });
		voice.setOnUtteranceProgressListener(new UtteranceProgressListener() {
			@Override public void onStart(String id) { }
			@Override public void onDone(String id) { over(id); }
			@Override public void onError(String id) { over(id); }
			void over(String id) { ui.post(() -> tell("spoken", "id", Integer.parseInt(id))); }
		});
		web.loadUrl(SITE + "/#app");
	}
	@Override protected void onResume() { super.onResume(); state(); }
	@Override protected void onDestroy() { if (ears != null) ears.destroy(); voice.shutdown(); stopService(new Intent(this, Stay.class)); if (me == this) me = null; super.onDestroy(); }
	@Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else moveTaskToBack(true); }
	@Override protected void onActivityResult(int q, int r, Intent d) { if (q == 8 && picking != null) { picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r, d)); picking = null; } }
	@Override public void onRequestPermissionsResult(int q, String[] p, int[] g) {
		boolean all = g.length > 0; for (int x : g) all &= x == PackageManager.PERMISSION_GRANTED;
		if (q == 7 && asking != null) { if (all) asking.grant(asking.getResources()); else asking.deny(); asking = null; }
		if (q == 9) { if (all && hearing > 0) hear(hearing, ""); else tell("rec", "id", hearing, "err", "not-allowed"); }
	}

	void tell(String t, Object... kv) { try { JSONObject o = new JSONObject().put("t", t); for (int i = 0; i < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]); String s = o.toString(); ui.post(() -> { if (line != null) try { line.postMessage(s); } catch (Exception e) { } }); } catch (JSONException e) { } }
	void state() {
		JSONArray vs = new JSONArray();
		try { if (canSay) for (Voice v : voice.getVoices()) if (!v.isNetworkConnectionRequired()) vs.put(new JSONObject().put("name", v.getName()).put("lang", v.getLocale().toLanguageTag()).put("localService", true)); } catch (Exception e) { }
		tell("state", "hands", Hands.me != null, "voices", vs);
	}
	void take(JSONObject m) throws JSONException {
		switch (m.getString("t")) {
			case "hello": state(); break;
			case "look": { int r = m.getInt("r"), g = m.getInt("g"), b = m.getInt("b"), on = r * 3 + g * 6 + b > 1280 ? WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS : 0; box.setBackgroundColor(android.graphics.Color.rgb(r, g, b)); getWindow().getInsetsController().setSystemBarsAppearance(on, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS); break; }
			case "enable": new AlertDialog.Builder(this).setTitle("Give Celestin hands on this phone").setMessage("1. Tap Open settings, find Celestin Hands Off and turn it on.\n\n2. If your phone says it's a restricted setting: come back, tap App info, then the three dots at the top, Allow restricted settings. Then do step 1 again.\n\nIt only acts while Hands Off is on and you've asked for something, and the X stops it at once.")
				.setPositiveButton("Open settings", (d, w) -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))).setNeutralButton("App info", (d, w) -> startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())))).setNegativeButton("Not now", null).show(); break;
			case "run": { String id = m.getString("id"); Hands h = Hands.me; if (h == null) { tell("phone", "id", id, "text", "Hands Off isn't turned on in this phone's Accessibility settings yet."); break; } h.run(m.getString("name"), new JSONObject(m.optString("args", "{}")), (text, pic) -> tell("phone", "id", id, "text", text, "pic", pic == null ? "" : pic)); break; }
			case "bar": { boolean on = m.optBoolean("on"); if (on) { if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) try { startForegroundService(new Intent(this, Stay.class)); } catch (Exception e) { } } else stopService(new Intent(this, Stay.class)); if (Hands.me != null) Hands.me.bar(on, m.optString("head"), m.optString("text"), m.has("show") ? m.optString("show") : null); break; }
			case "listen": hear(m.getInt("id"), m.optString("lang")); break;
			case "unlisten": if (m.getInt("id") == hearing) { hearing = 0; if (ears != null) ears.cancel(); } break;
			case "say": {
				String lang = m.optString("lang"); if (!lang.isEmpty()) voice.setLanguage(Locale.forLanguageTag(lang));
				String want = m.optString("voice"); if (!want.isEmpty()) try { for (Voice v : voice.getVoices()) if (v.getName().equals(want)) voice.setVoice(v); } catch (Exception e) { }
				voice.setSpeechRate((float) m.optDouble("rate", 1)); voice.setPitch((float) m.optDouble("pitch", 1));
				int id = m.getInt("id"); if (!canSay || voice.speak(m.optString("text"), TextToSpeech.QUEUE_ADD, null, "" + id) != TextToSpeech.SUCCESS) tell("spoken", "id", id);
				break;
			}
			case "hush": voice.stop(); break;
		}
	}
	void hear(int id, String lang) {
		hearing = id;
		if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, 9); return; }
		if (!SpeechRecognizer.isRecognitionAvailable(this)) { tell("rec", "id", id, "err", "service-not-allowed"); return; }
		if (ears == null) {
			ears = SpeechRecognizer.createSpeechRecognizer(this);
			ears.setRecognitionListener(new RecognitionListener() {
				String best(Bundle b) { ArrayList<String> l = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION); return l == null || l.isEmpty() ? "" : l.get(0); }
				@Override public void onPartialResults(Bundle b) { String t = best(b); if (!t.isEmpty()) tell("rec", "id", hearing, "text", t, "fin", false); }
				@Override public void onResults(Bundle b) { tell("rec", "id", hearing, "text", best(b), "fin", true); }
				@Override public void onError(int e) { tell("rec", "id", hearing, "err", e == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "not-allowed" : e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ? "no-speech" : e == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ? "language-not-supported" : e == SpeechRecognizer.ERROR_CLIENT || e == SpeechRecognizer.ERROR_RECOGNIZER_BUSY ? "aborted" : "network"); }
				@Override public void onReadyForSpeech(Bundle b) { } @Override public void onBeginningOfSpeech() { } @Override public void onRmsChanged(float v) { } @Override public void onBufferReceived(byte[] b) { } @Override public void onEndOfSpeech() { } @Override public void onEvent(int t, Bundle b) { }
			});
		}
		Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM).putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
		if (!lang.isEmpty()) i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
		ears.cancel();
		ears.startListening(i);
	}
}
