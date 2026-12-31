package app.coro.festa;

import android.content.Intent;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

/** Collega la pagina al server della festa. */
@CapacitorPlugin(name = "Lan")
public class LanPlugin extends Plugin implements LanServer.Host {

    private LanServer server;

    private File dir() {
        File d = new File(getContext().getCacheDir(), "festa");
        d.mkdirs();
        return d;
    }

    private void clean() {
        File[] all = dir().listFiles();
        if (all != null) for (File f : all) f.delete();
    }

    @PluginMethod
    public void start(PluginCall call) {
        String ip = LanServer.localIp();
        if (ip == null) {
            call.reject("noip");
            return;
        }
        if (server != null) server.stop();
        clean();
        server = new LanServer(this);
        try {
            server.start(LanServer.PORT);
        } catch (IOException e) {
            server = null;
            call.reject("port");
            return;
        }
        JSObject r = new JSObject();
        r.put("ip", ip);
        call.resolve(r);
    }

    // Tiene sveglia l'app per tutta la festa, anche a schermo spento.
    @PluginMethod
    public void hold(PluginCall call) {
        Intent i = new Intent(getContext(), PartyService.class);
        if (call.getBoolean("on", false)) ContextCompat.startForegroundService(getContext(), i);
        else getContext().stopService(i);
        call.resolve();
    }

    @PluginMethod
    public void setCode(PluginCall call) {
        if (server != null) server.setCode(call.getString("code"));
        call.resolve();
    }

    @PluginMethod
    public void now(PluginCall call) {
        JSObject r = new JSObject();
        r.put("t", LanServer.now());
        call.resolve(r);
    }

    @PluginMethod
    public void send(PluginCall call) {
        if (server != null) server.send(call.getInt("cid", 0), call.getString("text", ""));
        call.resolve();
    }

    @PluginMethod
    public void broadcast(PluginCall call) {
        if (server != null) server.broadcast(call.getString("text", ""));
        call.resolve();
    }

    @PluginMethod
    public void kick(PluginCall call) {
        if (server != null) server.kick(call.getInt("cid", 0));
        call.resolve();
    }

    // Il brano arriva a pezzi e diventa visibile agli altri solo quando è intero.
    @PluginMethod
    public void put(PluginCall call) {
        String id = call.getString("id", "");
        if (!id.matches("[a-f0-9]{8,32}")) {
            call.reject("id");
            return;
        }
        File part = new File(dir(), id + ".part");
        try (FileOutputStream out = new FileOutputStream(part, !call.getBoolean("first", false))) {
            out.write(Base64.decode(call.getString("d", ""), Base64.DEFAULT));
        } catch (IOException e) {
            part.delete();
            call.reject("space");
            return;
        }
        if (call.getBoolean("last", false) && !part.renameTo(new File(dir(), id))) call.reject("space");
        else call.resolve();
    }

    @PluginMethod
    public void drop(PluginCall call) {
        File f = track(call.getString("id", ""));
        if (f != null) f.delete();
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (server != null) server.stop();
        server = null;
        clean();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        getContext().stopService(new Intent(getContext(), PartyService.class));
        if (server != null) server.stop();
        server = null;
    }

    @Override
    public InputStream asset(String path) throws IOException {
        return getContext().getAssets().open("public/" + path);
    }

    @Override
    public File track(String id) {
        return id.matches("[a-f0-9]{8,32}") ? new File(dir(), id) : null;
    }

    @Override
    public void onOpen(int cid, String query) {
        JSObject o = new JSObject();
        o.put("cid", cid);
        o.put("q", query);
        notifyListeners("open", o);
    }

    @Override
    public void onText(int cid, String text) {
        JSObject o = new JSObject();
        o.put("cid", cid);
        o.put("s", text);
        notifyListeners("text", o);
    }

    @Override
    public void onClose(int cid) {
        JSObject o = new JSObject();
        o.put("cid", cid);
        notifyListeners("close", o);
    }
}
