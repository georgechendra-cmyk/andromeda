package dev.pages.celestin;

import android.app.*;
import android.content.*;
import android.content.pm.ServiceInfo;
import android.os.IBinder;

/** Keeps Celestin listening while you're in another app, with a notification that says so. Only while Hands Off is on. */
public class Stay extends Service {
	@Override public IBinder onBind(Intent i) { return null; }
	@Override public int onStartCommand(Intent i, int f, int id) {
		NotificationManager nm = getSystemService(NotificationManager.class);
		nm.createNotificationChannel(new NotificationChannel("on", "Hands Off is on", NotificationManager.IMPORTANCE_LOW));
		PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, Main.class), PendingIntent.FLAG_IMMUTABLE);
		Notification n = new Notification.Builder(this, "on").setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("Celestin Hands Off is on").setContentText("Say what you need. Tap to open Celestin.").setContentIntent(open).setOngoing(true).build();
		try { startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE); } catch (Exception e) { stopSelf(); }
		return START_NOT_STICKY;
	}
}
