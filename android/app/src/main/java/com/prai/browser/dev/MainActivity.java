package com.prai.browser.dev;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.Context;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.ColorMatrix;
import android.graphics.ColorMatrixColorFilter;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.text.Editable;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.util.Log;
import android.util.TypedValue;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.BaseInputConnection;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.OverScroller;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@SuppressWarnings("deprecation")
public final class MainActivity extends Activity {
    private static final String LOG_TAG = "PrAIBrowser";
    private static final int RENDER_HEIGHT = 1080;
    private static final int MAX_COMMAND_QUEUE = 12;
    private static final int MAX_URL_LENGTH = 4096;
    private static final int POLL_MILLIS = 400;
    private static final int BUSY_POLL_MILLIS = 80;
    private static final long MENU_TAP_DELAY_MILLIS = 400;
    private static final String PAGE_TURN_BUTTONS_PREF = "page_turn_buttons";
    private static final int PAPER = 0xfff4f3ef;
    private static final int INK = 0xff1b2421;
    private static final int KINDLE_INK = 0xff111111;
    private static final int WHITE = 0xffffffff;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final ArrayDeque<String> commands = new ArrayDeque<String>();
    private final Runnable poll = () -> enqueue("poll");
    private final Runnable submitFind = () -> searchFindBar();
    private volatile RendererProcess renderer;
    private volatile boolean destroyed;
    private boolean visible;
    private boolean failed;
    private boolean busy;
    private boolean loading;
    private boolean cancelling;
    private int rendererWidth;
    private boolean canGoBack;
    private FrameLayout content;
    private RenderSurface surface;
    private LinearLayout pageTurnButtons;
    private LinearLayout findBar;
    private EditText findField;
    private TextView findCount;
    private Button previousMatch;
    private Button nextMatch;
    private String pageUrl = "";
    private boolean darkMode;
    private ImageButton previousScreen;
    private ImageButton nextScreen;
    private boolean pageTurnButtonsEnabled;
    private RendererProcess.PageTurns pageTurns;
    private LinearLayout status;
    private TextView statusText;
    private Button retry;
    private String pendingExternalUrl;
    private float pendingScroll;
    private boolean showImages;
    private boolean readerMode;
    private boolean pageMarked;
    private Typeface menuTypeface;
    private Dialog controlsDialog;
    /** When the browser menu opened: the tap that opened it must not also press a tile under the finger. */
    private long menuOpenedAt;
    private int textSize = 100;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state == null) {
            openExternalUrl(getIntent());
        }
        createLayout();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        openExternalUrl(intent);
    }

    private void openExternalUrl(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return;
        }
        String url = intent.getDataString();
        if (url == null || url.length() > MAX_URL_LENGTH || !BrowserAddress.isWebUrl(url)) {
            return;
        }
        if (rendererWidth == 0 || failed) {
            pendingExternalUrl = url;
        } else {
            surface.stopScrolling();
            enqueue("address " + url);
        }
    }

    private void createLayout() {
        darkMode = getPreferences(MODE_PRIVATE).getBoolean("dark_mode", false);
        content = new FrameLayout(this);
        content.setBackgroundColor(themeColor(PAPER));
        content.setFocusableInTouchMode(true);
        surface = new RenderSurface(this);
        content.addView(surface, new FrameLayout.LayoutParams(-1, -1));
        surface.setGrayscale(getPreferences(MODE_PRIVATE).getBoolean("grayscale", false));
        pageTurnButtonsEnabled = getPreferences(MODE_PRIVATE).getBoolean(PAGE_TURN_BUTTONS_PREF, true);
        addPageTurnButtons();
        addFindBar();

        status = new LinearLayout(this);
        status.setOrientation(LinearLayout.VERTICAL);
        status.setGravity(Gravity.CENTER);
        status.setPadding(dp(24), dp(16), dp(24), dp(16));
        status.setBackgroundColor(themeColor(PAPER));
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.app_icon);
        status.addView(logo, new LinearLayout.LayoutParams(dp(72), dp(72)));
        statusText = new TextView(this);
        statusText.setText("Starting the browser…");
        statusText.setTextSize(16);
        statusText.setTextColor(themeColor(INK));
        statusText.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams statusSize = new LinearLayout.LayoutParams(-1, -2);
        statusSize.topMargin = dp(12);
        status.addView(statusText, statusSize);
        retry = new Button(this);
        retry.setText("Try again");
        retry.setOnClickListener(view -> restart());
        status.addView(retry, new LinearLayout.LayoutParams(-2, dp(48)));
        retry.setVisibility(View.GONE);
        content.addView(status, new FrameLayout.LayoutParams(-1, -1));
        setContentView(content);
    }

    private void addPageTurnButtons() {
        pageTurnButtons = new LinearLayout(this);
        pageTurnButtons.setOrientation(LinearLayout.VERTICAL);
        previousScreen = pageTurnButton(R.drawable.kindle_up, "Previous screen", -1);
        nextScreen = pageTurnButton(R.drawable.kindle_down, "Next screen", 1);
        LinearLayout.LayoutParams nextParams = new LinearLayout.LayoutParams(dp(48), dp(48));
        nextParams.topMargin = dp(6);
        pageTurnButtons.addView(previousScreen, new LinearLayout.LayoutParams(dp(48), dp(48)));
        pageTurnButtons.addView(nextScreen, nextParams);
        pageTurnButtons.setVisibility(View.GONE);
        content.addView(pageTurnButtons, new FrameLayout.LayoutParams(-2, -2, Gravity.RIGHT | Gravity.BOTTOM));
    }

    private ImageButton pageTurnButton(int icon, String label, int direction) {
        ImageButton button = new ImageButton(this);
        button.setScaleType(ImageView.ScaleType.FIT_CENTER);
        stylePageTurnButton(button, icon);
        button.setContentDescription(label);
        button.setOnClickListener(view -> requestPageTurn(direction));
        return button;
    }

    private void stylePageTurnButton(ImageButton button, int icon) {
        button.setImageDrawable(menuIcon(icon, false));
        StateListDrawable background = new StateListDrawable();
        background.addState(new int[] {android.R.attr.state_pressed}, pageTurnCircle(0xcc111111));
        background.addState(new int[] {android.R.attr.state_focused}, pageTurnCircle(0xcc111111));
        background.addState(new int[0], pageTurnCircle(0x80ffffff));
        button.setBackgroundDrawable(background);
        button.setPadding(dp(13), dp(13), dp(13), dp(13));
    }

    private GradientDrawable pageTurnCircle(int fill) {
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(themeColor(fill));
        circle.setStroke(Math.max(1, dp(1)), themeColor(0x80111111));
        return circle;
    }

    private void updatePageTurnButtons() {
        boolean show = pageTurnButtonsEnabled && pageTurns != null && !loading && !failed
            && controlsDialog == null && findBar.getVisibility() != View.VISIBLE
            && surface.bitmap != null && surface.bitmap.getWidth() == rendererWidth;
        pageTurnButtons.setVisibility(show ? View.VISIBLE : View.GONE);
        if (!show) return;
        previousScreen.setEnabled(pageTurns.previous);
        previousScreen.setAlpha(pageTurns.previous ? 1f : 0.45f);
        nextScreen.setEnabled(pageTurns.next);
        nextScreen.setAlpha(pageTurns.next ? 1f : 0.45f);
        FrameLayout.LayoutParams params = (FrameLayout.LayoutParams) pageTurnButtons.getLayoutParams();
        int right = dp(12) + Math.round(surface.getWidth() - surface.destination.right);
        int bottom = dp(12) + Math.round(surface.getHeight() - surface.destination.bottom
            + pageTurns.toolbarHeight * surface.scale);
        if (params.rightMargin != right || params.bottomMargin != bottom) {
            params.rightMargin = right;
            params.bottomMargin = bottom;
            pageTurnButtons.setLayoutParams(params);
        }
    }

    private void requestPageTurn(int direction) {
        if (!loading && !failed) {
            surface.stopScrolling();
            enqueue("page " + direction);
        }
    }

    private void addFindBar() {
        findBar = new LinearLayout(this);
        findBar.setGravity(Gravity.CENTER_VERTICAL);
        findBar.setPadding(dp(8), 0, dp(4), 0);
        findField = new EditText(this);
        findField.setHint("Find in page");
        findField.setContentDescription("Find in page");
        findField.setSingleLine(true);
        findField.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        findField.setFilters(new android.text.InputFilter[] {new android.text.InputFilter.LengthFilter(256)});
        findField.setTextSize(14);
        findField.setOnEditorActionListener((view, id, event) -> {
            boolean enter = event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER;
            if (id != EditorInfo.IME_ACTION_SEARCH && !enter) return false;
            if (enter && event.getAction() != KeyEvent.ACTION_UP) return true;
            searchFindBar();
            hideFindKeyboard();
            return true;
        });
        findField.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                updateFindCount("", 0, 0);
                main.removeCallbacks(submitFind);
                main.postDelayed(submitFind, 250);
            }
            @Override public void afterTextChanged(Editable value) {}
        });
        findBar.addView(findField, new LinearLayout.LayoutParams(0, dp(48), 1));
        findCount = menuText("", 12, KINDLE_INK);
        findCount.setGravity(Gravity.CENTER);
        findBar.addView(findCount, new LinearLayout.LayoutParams(dp(54), dp(48)));
        previousMatch = addFindButton("↑", "Previous match", () -> stepFind(-1));
        nextMatch = addFindButton("↓", "Next match", () -> stepFind(1));
        addFindButton("×", "Close find", this::closeFindBar);
        styleFindBar();
        findBar.setVisibility(View.GONE);
        content.addView(findBar, new FrameLayout.LayoutParams(-1, dp(48), Gravity.BOTTOM));
    }

    private Button addFindButton(String glyph, String label, Runnable action) {
        Button button = new Button(this);
        button.setText(glyph);
        button.setTextSize(20);
        button.setContentDescription(label);
        button.setOnClickListener(view -> action.run());
        findBar.addView(button, new LinearLayout.LayoutParams(dp(48), dp(48)));
        return button;
    }

    private void styleFindBar() {
        findBar.setBackgroundColor(themeColor(WHITE));
        findField.setTextColor(themeColor(KINDLE_INK));
        findField.setHintTextColor(themeColor(0xff777777));
        findCount.setTextColor(themeColor(KINDLE_INK));
        for (int index = 2; index < findBar.getChildCount(); index++) {
            Button button = (Button) findBar.getChildAt(index);
            button.setBackgroundDrawable(menuOutline(false, dp(6)));
            button.setTextColor(menuInk(false, KINDLE_INK, WHITE));
            button.setPadding(0, 0, 0, 0);
        }
    }

    private void showFindBar() {
        surface.stopScrolling();
        findField.setText("");
        findBar.setVisibility(View.VISIBLE);
        fitFindBar();
        updateFindCount("", 0, 0);
        updatePageTurnButtons();
        findField.requestFocus();
        findField.postDelayed(() -> {
            if (findBar.getVisibility() == View.VISIBLE && findField.hasFocus()) {
                inputMethod().showSoftInput(findField, InputMethodManager.SHOW_IMPLICIT);
            }
        }, 120);
    }

    private void closeFindBar() {
        if (findBar.getVisibility() != View.VISIBLE) return;
        main.removeCallbacks(submitFind);
        hideFindKeyboard();
        findBar.setVisibility(View.GONE);
        updatePageTurnButtons();
    }

    private void hideFindKeyboard() {
        inputMethod().hideSoftInputFromWindow(findField.getWindowToken(), 0);
        findField.clearFocus();
    }

    private void fitFindBar() {
        if (findBar.getVisibility() != View.VISIBLE) return;
        int height = dp(48);
        for (RendererProcess.Control control : surface.controls) {
            if (control.name.equals("menu")) {
                height = Math.max(height, Math.round(RenderSurface.BOTTOM_BAR_HEIGHT * surface.scale));
                break;
            }
        }
        FrameLayout.LayoutParams params = (FrameLayout.LayoutParams) findBar.getLayoutParams();
        int margin = Math.max(0, Math.round(surface.getHeight() - surface.destination.bottom));
        if (params.height != height || params.bottomMargin != margin) {
            params.height = height;
            params.bottomMargin = margin;
            findBar.setLayoutParams(params);
        }
    }

    private void searchFindBar() {
        main.removeCallbacks(submitFind);
        if (findBar.getVisibility() == View.VISIBLE) {
            enqueue("find " + JSONObject.quote(findField.getText().toString().trim()));
        }
    }

    private void stepFind(int direction) {
        surface.stopScrolling();
        hideFindKeyboard();
        enqueue("findstep " + direction);
    }

    private void updateFindCount(String query, int index, int count) {
        boolean current = !query.isEmpty() && query.equals(findField.getText().toString().trim());
        String label = current ? index + "/" + count : "";
        if (!TextUtils.equals(findCount.getText(), label)) findCount.setText(label);
        previousMatch.setEnabled(current && count > 1);
        nextMatch.setEnabled(current && count > 1);
        previousMatch.setAlpha(previousMatch.isEnabled() ? 1f : 0.45f);
        nextMatch.setAlpha(nextMatch.isEnabled() ? 1f : 0.45f);
    }

    private void updateTyping(boolean typing) {
        if (surface.typing != typing) surface.setTyping(typing);
    }

    private void updateViewport(int width, int height) {
        if (width == 0 || height == 0) {
            return;
        }
        int calculated = Math.round((float) width * RENDER_HEIGHT / height);
        int requested = Math.max(480, Math.min(1600, calculated)) & ~7;
        if (requested != rendererWidth) {
            rendererWidth = requested;
            updatePageTurnButtons();
            enqueue("size " + rendererWidth + " " + RENDER_HEIGHT);
            if (pendingExternalUrl != null) {
                enqueue("address " + pendingExternalUrl);
                pendingExternalUrl = null;
            }
        }
    }

    private void enqueue(String command) {
        if (destroyed || failed) {
            return;
        }
        if (commands.size() >= MAX_COMMAND_QUEUE && !command.startsWith("size ")
            && !command.startsWith("input ") && !command.equals("cancel_input")) {
            return;
        }
        main.removeCallbacks(poll);
        commands.add(command);
        drain();
    }

    private void scrollBy(float pixels) {
        if (destroyed || failed || loading) {
            return;
        }
        pendingScroll += pixels;
        main.removeCallbacks(poll);
        drain();
    }

    private void drain() {
        if (destroyed || busy) {
            return;
        }
        int pixels = Math.round(pendingScroll);
        final String command;
        if (!commands.isEmpty()) {
            command = commands.remove();
        } else if (pixels != 0) {
            int step = Math.max(-RENDER_HEIGHT, Math.min(RENDER_HEIGHT, pixels));
            pendingScroll -= step;
            command = "scroll " + step;
        } else {
            return;
        }
        busy = true;
        final Context context = getApplicationContext();
        worker.execute(() -> {
            RendererProcess process = renderer;
            try {
                if (process == null) {
                    process = new RendererProcess(context);
                    renderer = process;
                }
                if (destroyed) {
                    process.destroy();
                    return;
                }
                RendererProcess.Frame frame = process.command(command);
                main.post(() -> receive(frame));
            } catch (IOException | RuntimeException error) {
                Log.e(LOG_TAG, "Renderer could not complete its command", error);
                if (process != null) {
                    process.destroy();
                }
                renderer = null;
                main.post(() -> showFailure());
            }
        });
    }

    private boolean cancelLoad() {
        final RendererProcess active = renderer;
        if (!loading || active == null) {
            return false;
        }
        if (!cancelling) {
            cancelling = true;
            final int command = active.activeCommand();
            if (command == 0) {
                return true;
            }
            new Thread(() -> {
                try {
                    active.cancelLoading(command);
                } catch (IOException error) {
                    Log.d(LOG_TAG, "Renderer closed before cancellation", error);
                }
            }, "PrAI cancel load").start();
        }
        return true;
    }

    private void receive(RendererProcess.Frame frame) {
        if (destroyed) {
            return;
        }
        busy = false;
        loading = frame.progress >= 0;
        cancelling = false;
        if (frame.exit) {
            finish();
            return;
        }
        if (frame.bitmap != null) {
            surface.setBitmap(frame.bitmap);
            surface.setControls(frame.controls);
            status.setVisibility(View.GONE);
        }
        showImages = frame.images;
        textSize = frame.textSize;
        readerMode = frame.reader;
        pageMarked = frame.marked;
        if (!frame.title.isEmpty()) {
            surface.setContentDescription(frame.title);
        }
        if (!frame.error.isEmpty()) {
            Toast.makeText(this, frame.error, Toast.LENGTH_SHORT).show();
        }
        canGoBack = frame.canGoBack;
        pageTurns = frame.pageTurns;
        if (!frame.url.equals(pageUrl)) {
            pageUrl = frame.url;
            closeFindBar();
        }
        if (findBar.getVisibility() == View.VISIBLE) {
            updateFindCount(frame.findQuery, frame.findIndex, frame.findCount);
            fitFindBar();
        }
        updateTyping(frame.typing);
        updatePageTurnButtons();
        drain();
        schedulePoll();
        if (frame.busy && visible) {
            main.removeCallbacks(poll);
            main.postDelayed(poll, BUSY_POLL_MILLIS);
        }
    }

    private void showBrowserMenu() {
        menuOpenedAt = SystemClock.uptimeMillis();
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(0, 0, 0, dp(8));
        panel.setBackgroundColor(themeColor(WHITE));
        Dialog menu = browserSheet(panel);
        addMenuHeader(panel, menu);

        LinearLayout page = tileGroup(panel, "PAGE");
        addTile(page, "Page turns", pageTurnButtonsEnabled ? "On" : "Off",
            R.drawable.kindle_down, pageTurnButtonsEnabled, () -> {
                pageTurnButtonsEnabled = !pageTurnButtonsEnabled;
                getPreferences(MODE_PRIVATE).edit()
                    .putBoolean(PAGE_TURN_BUTTONS_PREF, pageTurnButtonsEnabled).apply();
                menu.dismiss();
            });
        addMenuAction(page, menu, readerMode ? "Normal view" : "Reading view", readerMode ? "On" : "Off",
            R.drawable.kindle_read, readerMode, "reader");
        addTile(page, "Display", (surface.grayscale ? "Gray" : "Color") + ", " + textSize + "%",
            R.drawable.kindle_text, false, () -> {
            menu.dismiss();
            showDisplay();
        });
        addMenuAction(page, menu, "Images", showImages ? "On" : "Off",
            R.drawable.kindle_image, showImages, "images");

        LinearLayout library = tileGroup(panel, "SAVE");
        addMenuAction(library, menu, pageMarked ? "Bookmarked" : "Bookmark",
            pageMarked ? "Tap to remove" : "This page",
            pageMarked ? R.drawable.kindle_star_on : R.drawable.kindle_star, pageMarked, "mark");
        addMenuAction(library, menu, "Save offline", "Keep a copy", R.drawable.kindle_save, false, "save");
        addMenuAction(library, menu, "Bookmarks", "Manage list", R.drawable.kindle_bookmarks, false, "marks");
        addMenuAction(library, menu, "Saved pages", "Offline copies", R.drawable.kindle_saved, false, "saved");

        LinearLayout browser = tileGroup(panel, "BROWSER");
        addMenuAction(browser, menu, "Home", "Start page", R.drawable.kindle_home, false, "home");
        addTile(browser, "Find", "In this page", R.drawable.kindle_find, false, () -> {
            menu.dismiss();
            showFindBar();
        });
        addMenuAction(browser, menu, "Clear cache", "", R.drawable.kindle_trash, false, "clearcache");
        addMenuAction(browser, menu, "Clear history", "", R.drawable.kindle_trash, false, "clearhistory");
        showSheet(menu);
    }

    private void addMenuAction(LinearLayout row, Dialog menu, String label, String caption,
        int icon, boolean active, String action) {
        addTile(row, label, caption, icon, active, () -> runMenuAction(menu, action));
    }

    private void runMenuAction(Dialog menu, String action) {
        if (SystemClock.uptimeMillis() - menuOpenedAt < MENU_TAP_DELAY_MILLIS) return;
        menu.dismiss();
        cancelLoad();
        enqueue("action " + action);
    }

    /** The version from the manifest, shown on the menu the way the Kindle build shows it. */
    private String appVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception error) {
            return "";
        }
    }

    private void addMenuHeader(LinearLayout panel, Dialog menu) {
        View rule = new View(this);
        rule.setBackgroundColor(themeColor(KINDLE_INK));
        panel.addView(rule, new LinearLayout.LayoutParams(-1, Math.max(1, dp(1))));
        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(8), dp(4), dp(8), dp(3));
        TextView title = menuText("Menu  v" + appVersion(), 13, 0xff666666);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        addHeaderButton(header, "Exit", true, () -> runMenuAction(menu, "exit"));
        panel.addView(header, new LinearLayout.LayoutParams(-1, -2));
    }

    private void addHeaderButton(LinearLayout header, String title, boolean active, Runnable action) {
        TextView button = menuText(title, 12, KINDLE_INK);
        button.setGravity(Gravity.CENTER);
        button.setFocusable(true);
        button.setTextColor(menuInk(active, KINDLE_INK, WHITE));
        button.setBackgroundDrawable(menuOutline(active, dp(6)));
        button.setOnClickListener(view -> action.run());
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(dp(50), dp(40));
        params.leftMargin = dp(7);
        header.addView(button, params);
    }

    private TextView menuText(String label, float size, int color) {
        if (menuTypeface == null) {
            menuTypeface = Typeface.createFromAsset(getAssets(), "fonts/NotoSans-Regular.ttf");
        }
        TextView text = new TextView(this);
        text.setText(label);
        text.setTextSize(size);
        text.setTextColor(themeColor(color));
        text.setTypeface(menuTypeface);
        text.setIncludeFontPadding(false);
        return text;
    }

    private Dialog browserSheet(LinearLayout panel) {
        ScrollView scroll = new ScrollView(this);
        scroll.addView(panel, new ScrollView.LayoutParams(-1, -2));
        return browserDialog(scroll);
    }

    private Dialog browserDialog(View body) {
        Dialog dialog = new Dialog(this);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setContentView(body);
        dialog.setCanceledOnTouchOutside(true);
        return dialog;
    }

    private void showSheet(Dialog dialog) {
        controlsDialog = dialog;
        updatePageTurnButtons();
        dialog.setOnDismissListener(closed -> {
            if (controlsDialog == dialog) controlsDialog = null;
            updatePageTurnButtons();
        });
        Window window = dialog.getWindow();
        if (window != null) {
            window.setGravity(Gravity.BOTTOM);
            window.setBackgroundDrawable(new ColorDrawable(0x00000000));
            window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        }
        dialog.show();
        if (window != null) window.setLayout(-1, -2);
    }

    private LinearLayout tileGroup(LinearLayout panel, String title) {
        TextView heading = menuText(title, 10, 0xff777777);
        heading.setPadding(dp(8), dp(8), 0, dp(4));
        panel.addView(heading);
        LinearLayout row = new LinearLayout(this);
        row.setBaselineAligned(false);
        row.setPadding(dp(5), 0, dp(5), 0);
        panel.addView(row, new LinearLayout.LayoutParams(-1, -2));
        return row;
    }

    private void addTile(LinearLayout row, String title, String caption, int icon, boolean active,
        Runnable action) {
        boolean compact = getResources().getConfiguration().screenWidthDp < 345;
        LinearLayout tile = new LinearLayout(this);
        tile.setOrientation(LinearLayout.VERTICAL);
        tile.setPadding(dp(6), dp(7), dp(6), dp(6));
        tile.setBackgroundDrawable(menuOutline(active, dp(7)));
        tile.setFocusable(true);
        tile.setContentDescription(caption.isEmpty() ? title : title + ", " + caption);
        tile.setOnClickListener(view -> action.run());

        ImageView glyph = new ImageView(this);
        glyph.setDuplicateParentStateEnabled(true);
        glyph.setImageDrawable(menuIcon(icon, active));
        tile.addView(glyph, new LinearLayout.LayoutParams(dp(18), dp(18)));
        tile.addView(new View(this), new LinearLayout.LayoutParams(0, 0, 1));

        TextView label = menuText(title, compact ? 10.5f : 11.5f, KINDLE_INK);
        label.setMaxLines(2);
        label.setEllipsize(TextUtils.TruncateAt.END);
        label.setDuplicateParentStateEnabled(true);
        label.setTextColor(menuInk(active, KINDLE_INK, WHITE));
        tile.addView(label);

        TextView secondary = menuText(caption, compact ? 8.75f : 9.5f, 0xff777777);
        secondary.setMinHeight(dp(13));
        secondary.setSingleLine(true);
        secondary.setEllipsize(TextUtils.TruncateAt.END);
        secondary.setDuplicateParentStateEnabled(true);
        secondary.setTextColor(menuInk(active, 0xff777777, 0xffdddddd));
        LinearLayout.LayoutParams captionParams = new LinearLayout.LayoutParams(-1, -2);
        captionParams.topMargin = dp(2);
        tile.addView(secondary, captionParams);

        int textHeight = label.getLineHeight() * 2 + Math.max(dp(13), secondary.getLineHeight());
        int tileHeight = Math.max(dp(72), tile.getPaddingTop() + dp(18) + textHeight
            + captionParams.topMargin + tile.getPaddingBottom());
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, tileHeight, 1);
        params.setMargins(dp(3), 0, dp(3), 0);
        row.addView(tile, params);
    }

    private Drawable tintedIcon(int resource, int color) {
        Drawable icon = getResources().getDrawable(resource).mutate();
        icon.setColorFilter(themeColor(color), PorterDuff.Mode.SRC_IN);
        return icon;
    }

    private StateListDrawable menuIcon(int resource, boolean active) {
        StateListDrawable icons = new StateListDrawable();
        int pressed = active ? KINDLE_INK : WHITE;
        icons.addState(new int[] {android.R.attr.state_pressed}, tintedIcon(resource, pressed));
        icons.addState(new int[] {android.R.attr.state_focused}, tintedIcon(resource, pressed));
        icons.addState(new int[0], tintedIcon(resource, active ? WHITE : KINDLE_INK));
        return icons;
    }

    private ColorStateList menuInk(boolean active, int light, int dark) {
        int normal = active ? dark : light;
        int pressed = active ? light : dark;
        return new ColorStateList(new int[][] {
            {android.R.attr.state_pressed}, {android.R.attr.state_focused}, {}
        }, new int[] {themeColor(pressed), themeColor(pressed), themeColor(normal)});
    }

    private StateListDrawable menuOutline(boolean active, float radius) {
        return controlOutline(active, radius, 0xffe1e1e1);
    }

    private StateListDrawable controlOutline(boolean active, float radius, int lightOutline) {
        int normal = active ? KINDLE_INK : WHITE;
        int pressed = active ? WHITE : KINDLE_INK;
        StateListDrawable background = new StateListDrawable();
        background.addState(new int[] {android.R.attr.state_pressed}, outlinedTile(pressed, radius, lightOutline));
        background.addState(new int[] {android.R.attr.state_focused}, outlinedTile(pressed, radius, lightOutline));
        background.addState(new int[0], outlinedTile(normal, radius, lightOutline));
        return background;
    }

    private GradientDrawable outlinedTile(int fill, float radius, int lightOutline) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(themeColor(fill));
        shape.setCornerRadius(radius);
        shape.setStroke(Math.max(1, dp(1)), themeColor(fill == WHITE ? lightOutline : KINDLE_INK));
        return shape;
    }

    private void showDisplay() {
        LinearLayout sheet = new LinearLayout(this);
        sheet.setOrientation(LinearLayout.VERTICAL);
        sheet.setBackgroundColor(themeColor(WHITE));
        View rule = new View(this);
        rule.setBackgroundColor(themeColor(KINDLE_INK));
        sheet.addView(rule, new LinearLayout.LayoutParams(-1, dp(1)));
        TextView title = menuText("Display", 14, 0xff666666);
        title.setGravity(Gravity.CENTER_VERTICAL);
        title.setPadding(dp(12), 0, dp(12), 0);
        sheet.addView(title, new LinearLayout.LayoutParams(-1, dp(40)));

        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(dp(12), 0, dp(12), dp(14));
        addTextSizeStepper(panel);
        addThemeMode(panel);
        addColorMode(panel);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(panel, new ScrollView.LayoutParams(-1, -2));
        sheet.addView(scroll, new LinearLayout.LayoutParams(-1, -2));
        showSheet(browserDialog(sheet));
    }

    private void addDisplayLabel(LinearLayout panel, String title) {
        TextView label = menuText(title, 11, 0xff777777);
        label.setPadding(0, dp(12), 0, dp(4));
        panel.addView(label);
    }

    private void addTextSizeStepper(LinearLayout panel) {
        addDisplayLabel(panel, "TEXT SIZE");
        int[] sizes = {80, 90, 100, 110, 125, 150, 175, 200};
        int[] selected = {2};
        for (int i = 0; i < sizes.length; i++) {
            if (sizes[i] == textSize) selected[0] = i;
        }
        LinearLayout sizeRow = new LinearLayout(this);
        sizeRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView value = menuText(sizes[selected[0]] + "%", 20, KINDLE_INK);
        value.setGravity(Gravity.CENTER);
        Button minus = displayButton("A−", 18, true);
        minus.setContentDescription("Smaller text");
        Button plus = displayButton("A+", 18, true);
        plus.setContentDescription("Larger text");
        minus.setOnClickListener(button -> stepTextSize(sizes, selected, value, -1));
        plus.setOnClickListener(button -> stepTextSize(sizes, selected, value, 1));
        sizeRow.addView(minus, new LinearLayout.LayoutParams(dp(66), dp(48)));
        sizeRow.addView(value, new LinearLayout.LayoutParams(0, -2, 1));
        sizeRow.addView(plus, new LinearLayout.LayoutParams(dp(66), dp(48)));
        panel.addView(sizeRow);
    }

    private void addColorMode(LinearLayout panel) {
        addDisplayChoice(panel, "COLOR MODE", "Full color", "Grayscale", surface.grayscale, grayscale -> {
            surface.setGrayscale(grayscale);
            getPreferences(MODE_PRIVATE).edit().putBoolean("grayscale", grayscale).apply();
        });
    }

    private void addThemeMode(LinearLayout panel) {
        addDisplayChoice(panel, "THEME", "Light", "Dark", darkMode, enabled -> {
            setDarkMode(enabled);
            controlsDialog.dismiss();
            showDisplay();
        });
    }

    private interface DisplayChoice {
        void changed(boolean secondSelected);
    }

    private void addDisplayChoice(LinearLayout panel, String title, String firstLabel, String secondLabel,
        boolean secondSelected, DisplayChoice change) {
        addDisplayLabel(panel, title);
        LinearLayout row = new LinearLayout(this);
        Button first = displayButton(firstLabel, 15, false);
        Button second = displayButton(secondLabel, 15, false);
        styleDisplayButton(first, !secondSelected);
        styleDisplayButton(second, secondSelected);
        View.OnClickListener choose = button -> {
            if (button.isSelected()) return;
            boolean selectedSecond = button == second;
            styleDisplayButton(first, !selectedSecond);
            styleDisplayButton(second, selectedSecond);
            change.changed(selectedSecond);
        };
        first.setOnClickListener(choose);
        second.setOnClickListener(choose);
        row.addView(first, new LinearLayout.LayoutParams(0, dp(48), 1));
        LinearLayout.LayoutParams secondParams = new LinearLayout.LayoutParams(0, dp(48), 1);
        secondParams.leftMargin = dp(6);
        row.addView(second, secondParams);
        panel.addView(row);
    }

    private int themeColor(int color) {
        return darkMode ? color ^ 0x00ffffff : color;
    }

    private void setDarkMode(boolean enabled) {
        darkMode = enabled;
        getPreferences(MODE_PRIVATE).edit().putBoolean("dark_mode", enabled).apply();
        content.setBackgroundColor(themeColor(PAPER));
        status.setBackgroundColor(themeColor(PAPER));
        statusText.setTextColor(themeColor(INK));
        surface.updateColorFilter();
        stylePageTurnButton(previousScreen, R.drawable.kindle_up);
        stylePageTurnButton(nextScreen, R.drawable.kindle_down);
        styleFindBar();
    }

    private Button displayButton(String text, float size, boolean bold) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setTextSize(size);
        button.setTypeface(menuTypeface, bold ? Typeface.BOLD : Typeface.NORMAL);
        button.setIncludeFontPadding(false);
        button.setPadding(dp(8), 0, dp(8), 0);
        styleDisplayButton(button, false);
        return button;
    }

    private void styleDisplayButton(Button button, boolean selected) {
        button.setSelected(selected);
        button.setTextColor(menuInk(selected, KINDLE_INK, WHITE));
        button.setBackgroundDrawable(controlOutline(selected, dp(8), KINDLE_INK));
    }

    private void stepTextSize(int[] sizes, int[] selected, TextView value, int step) {
        int next = selected[0] + step;
        if (next >= 0 && next < sizes.length) {
            selected[0] = next;
            value.setText(sizes[next] + "%");
            cancelLoad();
            enqueue("textsize " + sizes[next]);
        }
    }

    private InputMethodManager inputMethod() {
        return (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
    }

    private void schedulePoll() {
        if (visible && !destroyed && !failed && rendererWidth != 0 && !busy && commands.isEmpty()) {
            main.removeCallbacks(poll);
            main.postDelayed(poll, POLL_MILLIS);
        }
    }

    private void showFailure() {
        if (destroyed) {
            return;
        }
        failed = true;
        busy = false;
        loading = false;
        cancelling = false;
        commands.clear();
        surface.stopScrolling();
        canGoBack = false;
        statusText.setText("The browser renderer could not start or has stopped.");
        status.setVisibility(View.VISIBLE);
        retry.setVisibility(View.VISIBLE);
        updatePageTurnButtons();
    }

    private void restart() {
        failed = false;
        rendererWidth = 0;
        retry.setVisibility(View.GONE);
        statusText.setText("Starting the browser…");
        updateViewport(surface.getWidth(), surface.getHeight());
    }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        schedulePoll();
    }

    @Override
    protected void onPause() {
        visible = false;
        surface.stopScrolling();
        main.removeCallbacks(poll);
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        if (surface.typing) {
            enqueue("cancel_input");
            return;
        }
        if (findBar.getVisibility() == View.VISIBLE) {
            closeFindBar();
        } else if (cancelLoad()) {
            return;
        } else if (canGoBack) {
            enqueue("back");
        } else {
            super.onBackPressed();
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (!loading
            && (keyCode == KeyEvent.KEYCODE_PAGE_UP || keyCode == KeyEvent.KEYCODE_PAGE_DOWN)) {
            if (event.getRepeatCount() == 0) {
                requestPageTurn(keyCode == KeyEvent.KEYCODE_PAGE_UP ? -1 : 1);
            }
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        visible = false;
        if (controlsDialog != null) controlsDialog.dismiss();
        main.removeCallbacksAndMessages(null);
        commands.clear();
        final RendererProcess active = renderer;
        if (active != null) {
            worker.execute(() -> {
                try {
                    active.command("quit");
                } catch (IOException ignored) {
                    // The renderer may already have exited from its own menu.
                } finally {
                    active.destroy();
                }
            });
            new Handler(Looper.getMainLooper()).postDelayed(() -> {
                Thread cleanup = new Thread(() -> active.destroy(), "renderer-cleanup");
                cleanup.setDaemon(true);
                cleanup.start();
            }, 1000);
        }
        worker.shutdown();
        super.onDestroy();
    }

    private int dp(int pixels) {
        return Math.round(pixels * getResources().getDisplayMetrics().density);
    }

    private final class RenderSurface extends View {
        private static final float ADDRESS_BAR_HEIGHT = 96;
        private static final float BOTTOM_BAR_HEIGHT = 104;
        private static final int UNDECIDED = 0;
        private static final int VERTICAL = 1;
        private static final int HORIZONTAL = 2;

        private final Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
        private final Paint pressPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF destination = new RectF();
        private final GestureDetector detector;
        private final OverScroller scroller;
        private final int flingVelocity;
        private final Runnable flingStep = this::advanceFling;
        private final Runnable endPress = this::clearPress;
        private List<RendererProcess.Control> controls = Collections.emptyList();
        private RectF pressed;
        private boolean grayscale;
        private Bitmap bitmap;
        private float scale = 1;
        private float startX;
        private float startY;
        private int direction;
        private int lastFlingY;
        private boolean trackingTouch;
        private boolean interruptedFling;

        /** The address field is being edited: the host's keyboard types into it. */
        private boolean typing;

        void setTyping(boolean next) {
            typing = next;
            InputMethodManager manager = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
            if (manager == null) return;
            if (next) {
                requestFocus();
                manager.restartInput(this);
                manager.showSoftInput(this, 0);
            } else {
                manager.hideSoftInputFromWindow(getWindowToken(), 0);
            }
        }

        @Override
        public InputConnection onCreateInputConnection(EditorInfo attributes) {
            if (!typing) return null;
            attributes.inputType = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI;
            attributes.imeOptions = EditorInfo.IME_ACTION_GO | EditorInfo.IME_FLAG_NO_EXTRACT_UI;
            return new BaseInputConnection(this, true) {
                @Override
                public boolean commitText(CharSequence text, int newCursorPosition) {
                    if (text.length() > 0) enqueue("text " + JSONObject.quote(text.toString()));
                    return true;
                }

                @Override
                public boolean setComposingText(CharSequence text, int newCursorPosition) {
                    // Composition is shown by the keyboard; the text is sent when it is committed.
                    return true;
                }

                @Override
                public boolean deleteSurroundingText(int beforeLength, int afterLength) {
                    for (int i = 0; i < Math.min(beforeLength, 16); i++) enqueue("delete");
                    return true;
                }

                @Override
                public boolean sendKeyEvent(KeyEvent event) {
                    if (event.getAction() == KeyEvent.ACTION_DOWN && event.getKeyCode() == KeyEvent.KEYCODE_DEL) {
                        enqueue("delete");
                        return true;
                    }
                    if (event.getAction() == KeyEvent.ACTION_DOWN
                            && (event.getKeyCode() == KeyEvent.KEYCODE_ENTER || event.getKeyCode() == KeyEvent.KEYCODE_NUMPAD_ENTER)) {
                        enqueue("go");
                        return true;
                    }
                    return super.sendKeyEvent(event);
                }

                @Override
                public boolean performEditorAction(int actionCode) {
                    enqueue("go");
                    return true;
                }
            };
        }

        RenderSurface(Context context) {
            super(context);
            setFocusable(true);
            setFocusableInTouchMode(true);
            setContentDescription("Browser page");
            pressPaint.setColor(0x644b8acb);
            scroller = new OverScroller(context);
            flingVelocity = ViewConfiguration.get(context).getScaledMinimumFlingVelocity() * 4;
            detector = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
                @Override
                public boolean onDown(MotionEvent event) {
                    return true;
                }

                @Override
                public boolean onSingleTapUp(MotionEvent event) {
                    if (!interruptedFling && destination.contains(event.getX(), event.getY())) {
                        performClick();
                        RendererProcess.Control control = controlAt(event.getX(), event.getY());
                        String name = control == null ? "" : control.name;
                        if (name.equals("menu")) {
                            showBrowserMenu();
                        } else if (loading && name.equals("back")) {
                            cancelLoad();
                        } else if (loading && (name.equals("address") || name.equals("reload"))) {
                            cancelLoad();
                            enqueue(name.equals("address") ? "action addr" : "reload");
                        } else {
                            // Taps during a load go to the renderer, which answers them on its own threads.
                            sendPoint("tap", event);
                        }
                    }
                    return true;
                }

                @Override
                public void onLongPress(MotionEvent event) {
                    if (!interruptedFling && !loading && direction == UNDECIDED) {
                        sendPoint("longpress", event);
                    }
                }

                @Override
                public boolean onScroll(MotionEvent down, MotionEvent event, float dx, float dy) {
                    if (direction == UNDECIDED) {
                        clearPress();
                        float x = Math.abs(event.getX() - startX);
                        float y = Math.abs(event.getY() - startY);
                        direction = x > y * 1.5f ? HORIZONTAL : VERTICAL;
                    }
                    if (direction == VERTICAL) {
                        MainActivity.this.scrollBy(dy / scale);
                    }
                    return true;
                }

                @Override
                public boolean onFling(MotionEvent down, MotionEvent up, float vx, float vy) {
                    if (direction == VERTICAL && Math.abs(vy) >= flingVelocity) {
                        int limit = getHeight() * 2;
                        lastFlingY = 0;
                        scroller.fling(0, 0, 0, Math.round(-vy), 0, 0, -limit, limit);
                        post(flingStep);
                    }
                    return true;
                }
            });
        }

        void setBitmap(Bitmap next) {
            bitmap = next;
            fitBitmap();
            invalidate();
        }

        void setControls(List<RendererProcess.Control> next) {
            controls = next == null ? Collections.<RendererProcess.Control>emptyList() : next;
        }

        void setGrayscale(boolean enabled) {
            grayscale = enabled;
            updateColorFilter();
        }

        void updateColorFilter() {
            if (grayscale || darkMode) {
                ColorMatrix matrix = new ColorMatrix();
                matrix.setSaturation(grayscale ? 0 : 1);
                if (darkMode) {
                    // Reverse luminance while keeping the differences between the color channels.
                    matrix.postConcat(new ColorMatrix(new float[] {
                         0.402f, -1.174f, -0.228f, 0, 255,
                        -0.598f, -0.174f, -0.228f, 0, 255,
                        -0.598f, -1.174f,  0.772f, 0, 255,
                         0,       0,       0,      1,   0
                    }));
                }
                paint.setColorFilter(new ColorMatrixColorFilter(matrix));
            } else {
                paint.setColorFilter(null);
            }
            invalidate();
        }

        @Override
        protected void onSizeChanged(int width, int height, int oldWidth, int oldHeight) {
            super.onSizeChanged(width, height, oldWidth, oldHeight);
            fitBitmap();
            updateViewport(width, height);
            updatePageTurnButtons();
            fitFindBar();
        }

        private void fitBitmap() {
            if (bitmap != null && getWidth() > 0 && getHeight() > 0) {
                scale = Math.min((float) getWidth() / bitmap.getWidth(), (float) getHeight() / bitmap.getHeight());
                float width = bitmap.getWidth() * scale;
                float height = bitmap.getHeight() * scale;
                float left = (getWidth() - width) / 2;
                float top = (getHeight() - height) / 2;
                destination.set(left, top, left + width, top + height);
            }
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            if (bitmap != null) {
                canvas.drawBitmap(bitmap, null, destination, paint);
            }
            if (pressed != null) {
                float radius = Math.min(dp(14), pressed.height() / 2);
                canvas.drawRoundRect(pressed, radius, radius, pressPaint);
            }
        }

        @Override
        public boolean onTouchEvent(MotionEvent event) {
            int action = event.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                interruptedFling = !scroller.isFinished();
                stopScrolling();
                trackingTouch = bitmap != null && bitmap.getWidth() == rendererWidth
                    && destination.contains(event.getX(), event.getY());
                if (!trackingTouch) {
                    return false;
                }
                if (!interruptedFling) {
                    showPress(event.getX(), event.getY());
                }
                startX = event.getX();
                startY = event.getY();
                direction = UNDECIDED;
            }
            if (!trackingTouch) {
                return true;
            }
            if (action == MotionEvent.ACTION_POINTER_DOWN) {
                MotionEvent cancel = MotionEvent.obtain(event);
                cancel.setAction(MotionEvent.ACTION_CANCEL);
                detector.onTouchEvent(cancel);
                cancel.recycle();
                clearPress();
                trackingTouch = false;
                return true;
            }
            detector.onTouchEvent(event);
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                trackingTouch = false;
                if (action == MotionEvent.ACTION_UP && direction == UNDECIDED) {
                    postDelayed(endPress, 90);
                } else {
                    clearPress();
                }
                if (action == MotionEvent.ACTION_UP && direction == HORIZONTAL) {
                    finishHorizontalSwipe(event);
                }
            }
            return true;
        }

        @Override
        public boolean performClick() {
            super.performClick();
            return true;
        }

        private void finishHorizontalSwipe(MotionEvent event) {
            float dx = event.getX() - startX;
            float dy = event.getY() - startY;
            if (Math.abs(dx) <= Math.abs(dy) * 1.5f) {
                return;
            }
            boolean longSwipe = Math.abs(dx) >= Math.max(dp(48), destination.width() * 0.14f);
            if (controlAt(startX, startY) != null && (startY - destination.top) / scale < ADDRESS_BAR_HEIGHT) {
                if (longSwipe) enqueue(dx > 0 ? "tabstep -1" : "tabstep 1");
            } else {
                enqueue("swipe " + ((startX - destination.left) / scale) + " "
                    + ((startY - destination.top) / scale) + " " + (dx / scale)
                    + (longSwipe ? " history" : ""));
            }
        }

        private void advanceFling() {
            if (scroller.computeScrollOffset()) {
                int y = scroller.getCurrY();
                MainActivity.this.scrollBy((y - lastFlingY) / scale);
                lastFlingY = y;
                postDelayed(flingStep, 16);
            }
        }

        private RendererProcess.Control controlAt(float x, float y) {
            float px = (x - destination.left) / scale;
            float py = (y - destination.top) / scale;
            for (RendererProcess.Control control : controls) {
                if (control.bounds.contains(px, py)) return control;
            }
            return null;
        }

        private void showPress(float x, float y) {
            removeCallbacks(endPress);
            RendererProcess.Control control = controlAt(x, y);
            float radius = dp(14);
            pressed = control == null ? new RectF(x - radius, y - radius, x + radius, y + radius)
                : mapFromBitmap(control.bounds);
            invalidate();
        }

        private void clearPress() {
            removeCallbacks(endPress);
            if (pressed != null) {
                pressed = null;
                invalidate();
            }
        }

        private void stopScrolling() {
            removeCallbacks(flingStep);
            scroller.forceFinished(true);
            pendingScroll = 0;
        }

        private void sendPoint(String command, MotionEvent event) {
            int x = (int) ((event.getX() - destination.left) / scale);
            int y = (int) ((event.getY() - destination.top) / scale);
            enqueue(command + " " + x + " " + y);
        }

        private RectF mapFromBitmap(RectF box) {
            return new RectF(
                destination.left + box.left * scale, destination.top + box.top * scale,
                destination.left + box.right * scale, destination.top + box.bottom * scale);
        }
    }
}
