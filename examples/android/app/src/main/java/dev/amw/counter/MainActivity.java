package dev.amw.counter;

import android.app.Activity;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

public final class MainActivity extends Activity {
    private Counter counter;

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        counter = new Counter(state == null ? 0 : state.getInt("count"));
        ScrollView viewport = new ScrollView(this);
        viewport.setFillViewport(true);
        viewport.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] {0xff112944, 0xff0a1528}));
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            viewport.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets safe = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return insets;
            });
        }
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER);

        TextView title = new TextView(this);
        title.setText("AMW   /   COUNTER");
        title.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        title.setTextColor(0xff82e3ca);
        title.setGravity(Gravity.CENTER);
        title.setLetterSpacing(0.12f);
        title.setTextSize(13);
        column.addView(title);

        TextView label = new TextView(this);
        label.setTextColor(0xfff6faff);
        label.setGravity(Gravity.CENTER);
        label.setTypeface(Typeface.DEFAULT_BOLD);
        label.setTextSize(52);
        boolean compact = getResources().getConfiguration().screenHeightDp <= 320;
        label.setPadding(0, dp(compact ? 4 : 16), 0, dp(compact ? 4 : 34));
        label.setText(counter.label());
        column.addView(label);

        Button button = new Button(this);
        button.setText("Add one");
        button.setAllCaps(false);
        button.setTextSize(17);
        button.setTextColor(0xff102743);
        button.setBackgroundTintList(android.content.res.ColorStateList.valueOf(0xff82e3ca));
        button.setOnClickListener(v -> {
            counter.increment();
            label.setText(counter.label());
        });
        column.addView(button, dp(208), dp(64));
        viewport.addView(column);
        setContentView(viewport);
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putInt("count", counter.value());
        super.onSaveInstanceState(state);
    }
}
