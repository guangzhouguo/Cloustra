package com.cloustra.workspace;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Bundle;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Runs in the test APK's own process, independent of the Workspace runtime. */
public class PhoneAssistantTestScreen extends Activity {
    private int count;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        TextView status = new TextView(this);
        status.setText("点击次数 0");
        column.addView(status);
        for (String label : new String[]{"验收按钮", "重名按钮", "重名按钮"}) {
            Button button = new Button(this);
            button.setText(label);
            button.setOnClickListener(view -> status.setText("点击次数 " + ++count));
            column.addView(button);
        }
        setContentView(column);
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("fixture", "测试", NotificationManager.IMPORTANCE_LOW));
        manager.notify(1, new Notification.Builder(this, "fixture")
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("验收通知").setContentText("周三开会").build());
    }
}
