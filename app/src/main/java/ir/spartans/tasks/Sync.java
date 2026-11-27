package ir.spartans.tasks;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.BitmapFactory;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.HashSet;
import java.util.Set;

/** دریافت تسک‌ها از سرور، ساخت اعلان و زمان‌بندی یادآور ددلاین */
final class Sync {
    private static final String CHANNEL = "tasks";
    private static final long POLL_MS = 3 * 60 * 1000L;
    private static final long REMIND_BEFORE_MS = 5 * 60 * 60 * 1000L;
    static final String ACTION_POLL = "ir.spartans.tasks.POLL";
    static final String ACTION_REMIND = "ir.spartans.tasks.REMIND";

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("spartans", Context.MODE_PRIVATE);
    }

    static synchronized void setSession(Context c, String url, String token, String user) {
        SharedPreferences p = prefs(c);
        // اعلان‌های دیده‌شده هر کاربر جداگانه نگه داشته می‌شود تا تکراری نشود
        if (!user.equals(p.getString("user", ""))) cancelReminders(c);
        p.edit().putString("url", url).putString("token", token).putString("user", user).commit();
        schedulePoll(c);
    }

    static synchronized void clearSession(Context c) {
        cancelReminders(c);
        prefs(c).edit().remove("url").remove("token").remove("user").remove("cache").commit();
        alarms(c).cancel(pending(c, ACTION_POLL, 0));
        manager(c).cancelAll();
    }

    static boolean loggedIn(Context c) {
        return prefs(c).contains("token");
    }

    static void runAsync(Context context, Runnable after) {
        final Context c = context.getApplicationContext();
        new Thread(() -> {
            try {
                run(c);
            } finally {
                if (after != null) after.run();
            }
        }).start();
    }

    private static synchronized void run(Context c) {
        SharedPreferences p = prefs(c);
        String url = p.getString("url", null);
        String token = p.getString("token", null);
        if (url == null || token == null) return;
        schedulePoll(c);
        try {
            String body = post(url + "?action=list", "token=" + URLEncoder.encode(token, "UTF-8"));
            JSONObject json = new JSONObject(body);
            if (!json.optBoolean("ok")) return;
            p.edit().putString("cache", body).commit();
            process(c, json);
        } catch (Exception e) {
            // بدون اینترنت: یادآورها از آخرین اطلاعات ذخیره‌شده کار می‌کنند
        }
    }

    private static String post(String url, String form) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        try {
            h.setConnectTimeout(4000);
            h.setReadTimeout(4000);
            h.setRequestMethod("POST");
            h.setDoOutput(true);
            h.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            try (OutputStream o = h.getOutputStream()) {
                o.write(form.getBytes("UTF-8"));
            }
            try (InputStream in = h.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                return out.toString("UTF-8");
            }
        } finally {
            h.disconnect();
        }
    }

    private static void process(Context c, JSONObject json) throws Exception {
        SharedPreferences p = prefs(c);
        JSONObject me = json.getJSONObject("me");
        String myId = me.getString("id");
        boolean master = "master".equals(me.getString("role"));
        String seenKey = "seen_" + myId;
        Set<String> seen = new HashSet<>(p.getStringSet(seenKey, new HashSet<>()));
        Set<String> oldReminders = new HashSet<>(p.getStringSet("reminders", new HashSet<>()));
        Set<String> newReminders = new HashSet<>();
        long now = System.currentTimeMillis();

        JSONArray tasks = json.getJSONArray("tasks");
        for (int i = 0; i < tasks.length(); i++) {
            JSONObject t = tasks.getJSONObject(i);
            int id = t.getInt("id");
            String title = t.getString("title");
            long deadline = t.getLong("deadline") * 1000;
            JSONArray list = t.getJSONArray("assignees");
            for (int j = 0; j < list.length(); j++) {
                JSONObject a = list.getJSONObject(j);
                String user = a.getString("user");
                boolean done = "done".equals(a.getString("status"));

                if (user.equals(myId)) {
                    // زمان ساخت هم در کلید هست تا بعد از پاک شدن سرور اشتباه نشود
                    String key = "new_" + id + "_" + a.optLong("assignedAt");
                    if (seen.add(key) && !done) {
                        show(c, key, "⚔️ تسک جدید برای شما", title);
                    }
                    if (!done && deadline > now) {
                        long at = deadline - REMIND_BEFORE_MS;
                        if (at > now) {
                            alarmAt(c, at, pending(c, ACTION_REMIND, id));
                            newReminders.add(String.valueOf(id));
                        } else {
                            remind(c, seen, id, title, deadline);
                        }
                    }
                } else if (master && done) {
                    String key = "done_" + id + "_" + user + "_" + a.optLong("doneAt");
                    if (seen.add(key)) {
                        boolean hasFile = a.getJSONArray("files").length() > 0;
                        show(c, key, "✅ " + userName(json, user) + " تسک را انجام داد",
                                title + (hasFile ? " 📎 (فایل پیوست دارد)" : ""));
                    }
                }
            }
        }
        for (String id : oldReminders) {
            if (!newReminders.contains(id)) alarms(c).cancel(pending(c, ACTION_REMIND, Integer.parseInt(id)));
        }
        p.edit().putStringSet(seenKey, seen).putStringSet("reminders", newReminders).commit();
    }

    /** وقتی زنگ یادآور می‌خورد؛ حتی بدون اینترنت */
    static synchronized void remindNow(Context c, int taskId) {
        SharedPreferences p = prefs(c);
        String cache = p.getString("cache", null);
        if (cache == null || !loggedIn(c)) return;
        try {
            JSONObject json = new JSONObject(cache);
            String myId = json.getJSONObject("me").getString("id");
            if (!myId.equals(p.getString("user", ""))) return;
            String seenKey = "seen_" + myId;
            Set<String> seen = new HashSet<>(p.getStringSet(seenKey, new HashSet<>()));
            JSONArray tasks = json.getJSONArray("tasks");
            for (int i = 0; i < tasks.length(); i++) {
                JSONObject t = tasks.getJSONObject(i);
                if (t.getInt("id") != taskId) continue;
                JSONArray list = t.getJSONArray("assignees");
                for (int j = 0; j < list.length(); j++) {
                    JSONObject a = list.getJSONObject(j);
                    long deadline = t.getLong("deadline") * 1000;
                    long now = System.currentTimeMillis();
                    if (a.getString("user").equals(myId) && !"done".equals(a.getString("status"))
                            && deadline > now && deadline - REMIND_BEFORE_MS <= now + 60000) {
                        remind(c, seen, taskId, t.getString("title"), deadline);
                    }
                }
            }
            p.edit().putStringSet(seenKey, seen).commit();
        } catch (Exception ignored) {
        }
    }

    private static void remind(Context c, Set<String> seen, int id, String title, long deadline) {
        String key = "remind_" + id + "_" + deadline;
        if (!seen.add(key)) return;
        long minutes = Math.max(1, (deadline - System.currentTimeMillis() + 59999) / 60000);
        String left = minutes >= 60
                ? (minutes / 60) + " ساعت" + (minutes % 60 > 0 ? " و " + (minutes % 60) + " دقیقه" : "")
                : minutes + " دقیقه";
        show(c, key, "⏳ " + left + " تا پایان ددلاین", title);
    }

    private static String userName(JSONObject json, String id) throws Exception {
        JSONArray users = json.getJSONArray("users");
        for (int i = 0; i < users.length(); i++) {
            JSONObject u = users.getJSONObject(i);
            if (u.getString("id").equals(id)) return u.getString("name");
        }
        return id;
    }

    static void createChannel(Context c) {
        NotificationChannel ch = new NotificationChannel(CHANNEL, "تسک‌ها و ددلاین‌ها", NotificationManager.IMPORTANCE_HIGH);
        ch.enableVibration(true);
        manager(c).createNotificationChannel(ch);
    }

    private static void show(Context c, String key, String title, String text) {
        createChannel(c);
        Intent open = new Intent(c, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(c, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_notify)
                .setLargeIcon(BitmapFactory.decodeResource(c.getResources(), R.drawable.logo))
                .setColor(0xFFC8102E)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build();
        manager(c).notify(key.hashCode(), n);
    }

    private static NotificationManager manager(Context c) {
        return (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private static AlarmManager alarms(Context c) {
        return (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
    }

    private static PendingIntent pending(Context c, String action, int taskId) {
        Intent i = new Intent(c, AlarmReceiver.class).setAction(action).putExtra("task", taskId);
        return PendingIntent.getBroadcast(c, taskId, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static void alarmAt(Context c, long at, PendingIntent pi) {
        AlarmManager am = alarms(c);
        if (Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    static void schedulePoll(Context c) {
        alarmAt(c, System.currentTimeMillis() + POLL_MS, pending(c, ACTION_POLL, 0));
    }

    private static void cancelReminders(Context c) {
        for (String id : prefs(c).getStringSet("reminders", new HashSet<>())) {
            alarms(c).cancel(pending(c, ACTION_REMIND, Integer.parseInt(id)));
        }
        prefs(c).edit().remove("reminders").commit();
    }
}
