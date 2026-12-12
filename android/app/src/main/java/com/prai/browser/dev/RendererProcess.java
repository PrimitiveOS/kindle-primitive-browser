package com.prai.browser.dev;

import android.app.ActivityManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.RectF;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.Charset;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

final class RendererProcess {
    private static final String LOG_TAG = "PrAIRenderer";
    private static final Charset UTF_8 = Charset.forName("UTF-8");
    private static final int MAX_METADATA_BYTES = 128 * 1024;
    private static final int MAX_BITMAP_BYTES = 1600 * 2000 * 2;
    private static final int MAX_COMMAND_BYTES = 64 * 1024 - 1;
    private static final String[] FONTS = {
        "NotoSans-Regular.ttf", "NotoSans-Bold.ttf", "NotoSans-Italic.ttf",
        "NotoSerif-Regular.ttf", "NotoSerif-Bold.ttf", "NotoSansCJKsc-Regular.otf"
    };
    private static final String[] SYSTEM_SCRIPT_FONTS = {
        "/system/fonts/NotoNaskh-Regular.ttf", "/system/fonts/NotoNaskh-Bold.ttf",
        "/system/fonts/NotoNaskhUI-Regular.ttf", "/system/fonts/NotoNaskhUI-Bold.ttf",
        "/system/fonts/DroidSansArabic.ttf", "/system/fonts/DroidSansFallback.ttf"
    };

    static final class Frame {
        final Bitmap bitmap;
        final String title;
        final String url;
        final String findQuery;
        final int findIndex;
        final int findCount;
        final boolean canGoBack;
        final boolean exit;
        /** The address field is being edited: the host shows its keyboard and sends the text back. */
        final boolean typing;
        /** A tap is still being answered by the page: poll again soon. */
        final boolean busy;
        final String error;
        final EditorInput input;
        final boolean complete;
        final int progress;
        final List<Control> controls;
        final PageTurns pageTurns;
        final boolean images;
        final int textSize;
        final boolean reader;
        final boolean marked;

        Frame(Bitmap bitmap, JSONObject metadata) {
            this.bitmap = bitmap;
            title = metadata.optString("title", "");
            url = metadata.optString("url", "");
            findQuery = metadata.optString("findQuery", "");
            findIndex = metadata.optInt("findIndex");
            findCount = metadata.optInt("findCount");
            canGoBack = metadata.optBoolean("canGoBack");
            exit = metadata.optBoolean("exit");
            typing = metadata.optBoolean("typing");
            busy = metadata.optBoolean("busy");
            error = metadata.isNull("error") ? "" : metadata.optString("error", "");
            JSONObject editor = metadata.optJSONObject("input");
            input = editor == null ? null : new EditorInput(editor);
            complete = metadata.optBoolean("complete", true);
            progress = metadata.optInt("progress");
            JSONArray targets = metadata.optJSONArray("controls");
            controls = targets == null ? null : new ArrayList<Control>(targets.length());
            if (targets != null) {
                for (int i = 0; i < targets.length(); i++) {
                    JSONArray target = targets.optJSONArray(i);
                    if (target != null && target.optJSONArray(1) != null) {
                        controls.add(new Control(target.optString(0), bounds(target.optJSONArray(1))));
                    }
                }
            }
            JSONObject turns = metadata.optJSONObject("pageTurns");
            pageTurns = turns == null ? null : new PageTurns(turns);
            images = metadata.optBoolean("images");
            textSize = metadata.optInt("textSize", 100);
            reader = metadata.optBoolean("reader");
            marked = metadata.optBoolean("marked");
        }
    }

    static final class PageTurns {
        final boolean previous;
        final boolean next;
        final int toolbarHeight;

        PageTurns(JSONObject metadata) {
            previous = metadata.optBoolean("previous");
            next = metadata.optBoolean("next");
            toolbarHeight = metadata.optInt("toolbarHeight");
        }
    }

    static final class Control {
        final String name;
        final RectF bounds;

        Control(String name, RectF bounds) {
            this.name = name;
            this.bounds = bounds;
        }
    }

    private static RectF bounds(JSONArray box) {
        return new RectF((float) box.optDouble(0), (float) box.optDouble(1),
            (float) (box.optDouble(0) + box.optDouble(2)),
            (float) (box.optDouble(1) + box.optDouble(3)));
    }

    static final class EditorInput {
        final String text;
        final String kind;
        final boolean password;
        final boolean multiline;
        final RectF bounds;

        EditorInput(JSONObject metadata) {
            text = metadata.optString("text", "");
            kind = metadata.optString("kind", "form");
            password = metadata.optBoolean("password");
            multiline = metadata.optBoolean("multiline");
            JSONArray box = metadata.optJSONArray("bounds");
            bounds = box == null ? null : RendererProcess.bounds(box);
        }
    }

    static boolean fitsCommand(String command) {
        return command.getBytes(UTF_8).length <= MAX_COMMAND_BYTES - 12
            && command.indexOf('\r') < 0 && command.indexOf('\n') < 0;
    }

    private final Process process;
    private final AndroidDns dns;
    private final DataInputStream frames;
    private final OutputStream commands;
    private final Thread diagnostics;
    private final AtomicBoolean closed = new AtomicBoolean();
    private volatile String startupDiagnostic = "";
    private volatile boolean receivedFrame;
    private volatile int activeCommand;
    private int nextCommand;
    private byte[] bitmapBytes = new byte[0];

    interface Progress {
        void update(Frame frame);
    }

    RendererProcess(Context context) throws IOException {
        File executable = new File(context.getApplicationInfo().nativeLibraryDir, "libprai_renderer.so");
        if (!executable.isFile()) {
            throw new IOException("Renderer executable is missing");
        }
        ProcessBuilder builder = new ProcessBuilder(executable.getAbsolutePath());
        builder.directory(context.getFilesDir());
        builder.environment().put("KB_DATA", context.getDir("browser-data", Context.MODE_PRIVATE).getAbsolutePath());
        builder.environment().put("KB_FONTS", installFonts(context));
        builder.environment().put("TMPDIR", context.getCacheDir().getAbsolutePath());
        builder.environment().put("KB_INTERACTIVE_JS", "1");
        ActivityManager memory = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        if (memory != null) {
            builder.environment().put("KB_JS_HEAP_MIB", Integer.toString(memory.getMemoryClass()));
        }
        dns = new AndroidDns();
        try {
            dns.configure(builder);
            process = builder.start();
        } catch (IOException | RuntimeException error) {
            dns.close();
            throw error;
        }
        frames = new DataInputStream(new BufferedInputStream(process.getInputStream()));
        commands = new BufferedOutputStream(process.getOutputStream());
        diagnostics = new Thread(() -> readDiagnostics(process.getErrorStream()), "renderer-diagnostics");
        diagnostics.setDaemon(true);
        diagnostics.start();
    }

    Frame command(String command, Progress progress) throws IOException {
        int sequence = ++nextCommand;
        String line = sequence + " " + command;
        if (!fitsCommand(command)) {
            throw new IOException("Invalid renderer command");
        }
        try {
            activeCommand = sequence;
            long perfStart = System.nanoTime();
            writeCommand(line);
            while (true) {
                byte[] json = readPayload(MAX_METADATA_BYTES);
                long perfRead = System.nanoTime();
                JSONObject metadata = new JSONObject(new String(json, UTF_8));
                Frame frame = new Frame(readBitmap(metadata), metadata);
                Log.i("PrAIPerf", "cmd " + command.split(" ")[0] + " read=" + (perfRead - perfStart) / 1000000 + "ms bitmap=" + (System.nanoTime() - perfRead) / 1000000 + "ms frame=" + (frame.bitmap != null) + " bytes=" + json.length);
                receivedFrame |= frame.bitmap != null;
                if (frame.complete) {
                    return frame;
                }
                progress.update(frame);
            }
        } catch (JSONException error) {
            throw new IOException("Invalid renderer metadata", error);
        } catch (IOException error) {
            if (!receivedFrame) {
                try {
                    diagnostics.join(100);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
                if (!startupDiagnostic.isEmpty()) {
                    Log.w(LOG_TAG, startupDiagnostic);
                }
            }
            throw error;
        } finally {
            activeCommand = 0;
        }
    }

    int activeCommand() {
        return activeCommand;
    }

    void cancelLoading(int sequence) throws IOException {
        writeCommand("cancel " + sequence);
    }

    private synchronized void writeCommand(String command) throws IOException {
        commands.write(command.getBytes(UTF_8));
        commands.write('\n');
        commands.flush();
    }

    private Bitmap readBitmap(JSONObject metadata) throws IOException {
        int length = frames.readInt();
        if (length == 0) {
            return null;
        }
        int width = metadata.optInt("width");
        int height = metadata.optInt("height");
        if (width <= 0 || width > 1600 || height <= 0 || height > 2000
            || length != width * height * 2 || length > MAX_BITMAP_BYTES) {
            throw new IOException("Invalid renderer bitmap dimensions");
        }
        Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.RGB_565);
        int stride = bitmap.getRowBytes();
        int rowBytes = width * 2;
        int bitmapSize = stride * height;
        if (bitmapBytes.length < bitmapSize) {
            bitmapBytes = new byte[bitmapSize];
        }
        if (stride == rowBytes) {
            frames.readFully(bitmapBytes, 0, length);
        } else {
            for (int row = 0; row < height; row++) {
                frames.readFully(bitmapBytes, row * stride, rowBytes);
            }
        }
        bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(bitmapBytes, 0, bitmapSize));
        return bitmap;
    }

    private byte[] readPayload(int maxLength) throws IOException {
        int length = frames.readInt();
        if (length < 0 || length > maxLength) {
            throw new IOException("Invalid renderer frame length");
        }
        byte[] payload = new byte[length];
        frames.readFully(payload);
        return payload;
    }

    void destroy() {
        if (closed.compareAndSet(false, true)) {
            process.destroy();
            dns.close();
        }
    }

    private void readDiagnostics(InputStream input) {
        try {
            byte[] buffer = new byte[1024];
            StringBuilder line = new StringBuilder();
            int count;
            while ((count = input.read(buffer)) != -1) {
                String diagnostic = new String(buffer, 0, count, UTF_8);
                if (!receivedFrame && startupDiagnostic.length() < 1024) {
                    startupDiagnostic += diagnostic;
                }
                int start = 0;
                for (int end = diagnostic.indexOf('\n'); end >= 0;
                     end = diagnostic.indexOf('\n', start)) {
                    line.append(diagnostic, start, end);
                    if (line.indexOf("[js]") >= 0
                            || line.indexOf("[fetch]") >= 0) {
                        Log.i(LOG_TAG, line.toString().trim());
                    }
                    line.setLength(0);
                    start = end + 1;
                }
                if (start < diagnostic.length()) {
                    line.append(diagnostic, start, diagnostic.length());
                }
            }
            if (line.indexOf("[js]") >= 0
                    || line.indexOf("[fetch]") >= 0) {
                Log.i(LOG_TAG, line.toString().trim());
            }
        } catch (IOException ignored) {
            // Closing the renderer also closes its diagnostic stream.
        } finally {
            try {
                input.close();
            } catch (IOException ignored) {
                // There is no further consumer of diagnostics.
            }
        }
    }

    private static String installFonts(Context context) throws IOException {
        File fontDirectory = context.getDir("renderer-fonts-v1", Context.MODE_PRIVATE);
        StringBuilder installed = new StringBuilder();
        for (String name : FONTS) {
            File font = new File(fontDirectory, name);
            if (!font.isFile() || font.length() == 0) {
                File staging = File.createTempFile("font-", ".ttf", fontDirectory);
                try {
                    InputStream source = context.getAssets().open("fonts/" + name);
                    try {
                        OutputStream target = new FileOutputStream(staging);
                        try {
                            byte[] buffer = new byte[8192];
                            int count;
                            while ((count = source.read(buffer)) != -1) {
                                target.write(buffer, 0, count);
                            }
                        } finally {
                            target.close();
                        }
                    } finally {
                        source.close();
                    }
                    if (!staging.renameTo(font) && !font.isFile()) {
                        throw new IOException("Cannot install renderer font");
                    }
                } finally {
                    staging.delete();
                }
            }
            if (installed.length() != 0) {
                installed.append(',');
            }
            installed.append(font.getAbsolutePath());
        }
        // Load only the platform fonts that exist. This gives scripts outside the bundled
        // Latin Noto families a glyph fallback without copying system fonts into app storage.
        for (String path : SYSTEM_SCRIPT_FONTS) {
            File font = new File(path);
            if (!font.isFile() || !font.canRead()) continue;
            installed.append(',').append(font.getAbsolutePath());
        }
        return installed.toString();
    }
}
