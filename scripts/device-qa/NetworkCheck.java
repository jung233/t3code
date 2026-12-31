package io.github.jung233.t3code.devicecheck;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import go.Seq;
import java.io.File;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.security.SecureRandom;
import mesh.Mesh;
import org.json.JSONObject;

/** A headless test of the installed application's own JNI binding on an ARM64 device. */
public final class NetworkCheck extends Instrumentation {
    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        start();
    }

    private static JSONObject status() throws Exception {
        return new JSONObject(Mesh.status());
    }

    private void report(String stage) {
        Bundle notice = new Bundle();
        notice.putString("stage", stage);
        sendStatus(1, notice);
    }

    private void check() throws Exception {
        Context app = getTargetContext();
        PackageInfo info = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
        if (!"com.t3tools.t3code".equals(info.packageName) || !"2.6.2-233".equals(info.versionName)
            || info.versionCode != 2 || !android.os.Build.SUPPORTED_ABIS[0].equals("arm64-v8a")) {
            throw new IllegalStateException("Unexpected target");
        }
        report("ARM64 target confirmed");
        Seq.setContext(app.getApplicationContext());
        if (!"off".equals(status().getString("phase"))) {
            throw new IllegalStateException("The application already has an active node");
        }
        report("Loaded installed JNI library");
        Class<?> route = Class.forName("io.github.jung233.meshdesk.network.MeshRoute", true, app.getClassLoader());
        Field singleton = route.getDeclaredField("INSTANCE");
        singleton.setAccessible(true);
        Method refresh = route.getDeclaredMethod("interfaces");
        refresh.setAccessible(true);
        refresh.invoke(singleton.get(null));
        report("Loaded app network interfaces");

        File tmp = Files.createTempDirectory(app.getCacheDir().toPath(), "t3-node-check-").toFile();
        try {
            byte[] key = new byte[32];
            new SecureRandom().nextBytes(key);
            Mesh.start(tmp.getAbsolutePath(), "[]", Base64.encodeToString(key, Base64.NO_WRAP));
            report("Started a disposable private node");
            long end = SystemClock.elapsedRealtime() + 90000;
            do {
                JSONObject snapshot = status();
                String phase = snapshot.getString("phase");
                if ("login".equals(phase) && snapshot.optString("loginUrl").startsWith("https://login.tailscale.com/")) {
                    report("Tailscale sign-in ready");
                    Mesh.logout();
                    if (!"off".equals(status().getString("phase"))) throw new IllegalStateException("Unexpected final state");
                    report("Verified sign-out and shutdown");
                    return;
                }
                if ("error".equals(phase) || "online".equals(phase)) throw new IllegalStateException("Unexpected login state");
                SystemClock.sleep(500);
            } while (SystemClock.elapsedRealtime() < end);
            throw new java.util.concurrent.TimeoutException();
        } finally {
            Mesh.stop();
            removeFixture(tmp);
        }
    }

    private static void removeFixture(File file) {
        File[] entries = file.listFiles();
        if (entries != null) for (File child : entries) removeFixture(child);
        if (!file.delete() && file.exists()) throw new IllegalStateException("Test directory cleanup failed");
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            check();
            result.putString("network", "passed");
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("network", "failed");
            result.putString("error", error.getClass().getName());
            if (error.getCause() != null) result.putString("cause", error.getCause().getClass().getName());
            if (error.getStackTrace().length > 0) result.putString("location", error.getStackTrace()[0].toString());
            finish(Activity.RESULT_CANCELED, result);
        }
    }
}
