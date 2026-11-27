package ir.spartans.tasks;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** زنگ‌های دوره‌ای، یادآور ددلاین و روشن شدن دوباره گوشی */
public class AlarmReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        if (!Sync.loggedIn(c)) return;
        if (Sync.ACTION_REMIND.equals(intent.getAction())) {
            // اول وضعیت تازه گرفته می‌شود، بعد یادآور بررسی می‌شود
            final int id = intent.getIntExtra("task", 0);
            final Context app = c.getApplicationContext();
            final PendingResult result = goAsync();
            Sync.runAsync(app, () -> {
                Sync.remindNow(app, id);
                result.finish();
            });
            return;
        }
        Sync.schedulePoll(c);
        final PendingResult result = goAsync();
        Sync.runAsync(c, result::finish);
    }
}
