package com.takosumi.fixture.webhome;

import java.util.ArrayList;
import java.util.List;

/** Existing-JDK control of the exact matcher compiled into the Android driver. */
public final class ConnectionLabelTest {
    private static int checks;

    private static void check(boolean expected, String label, String name, String origin) {
        checks++;
        if (ConnectionLabel.matches(label, name, origin) != expected) {
            throw new AssertionError("Saved connection label control " + checks);
        }
    }

    public static void main(String[] args) {
        String origin = "https://127.0.0.1:41963";
        check(true, "Work " + origin + " 前の画面へ戻る", "Work", origin);
        check(true, "Work " + origin + " 続ける", "Work", origin);
        check(true, "Work " + origin + " 開く", "Work", origin);
        check(true, "Work\n" + origin + "\n前の画面へ戻る", "Work", origin);
        check(true, "Work " + origin, "Work", origin);
        check(true, "Personal " + origin + " 開く", "Personal", origin);
        check(true, "Team [A]+ " + origin + " 開く", "Team [A]+", origin);
        for (String label : new String[] {
            "", "Work", "Workを接続先から外す", "保存データを消去…",
            "Work " + origin + " 開く →", "Work2 " + origin + " 開く", "Personal " + origin + " 開く",
            "Work " + origin + "0 開く", "Work " + origin + "/other 開く",
            "Work https://127.0.0.2:41963 開く", "Work https://127x0x0x1:41963 開く",
            "Work " + origin + " 削除",
            "prefix Work " + origin + " 開く", "Work " + origin + " 開く suffix"
        }) check(false, label, "Work", origin);
        check(false, null, "Work", origin);
        check(false, "Work " + origin, "", origin);
        check(false, "Work " + origin, "Work", "");
        check(false, "Team AAAAA " + origin, "Team [A]+", origin);
        rowControls();
        System.out.println("PASS: saved connection label checks=" + checks);
    }

    private static final String PKG = "com.takosumi.fixture.android";
    private static final String ORIGIN = "https://127.0.0.1:39161";
    private static AccessibleName.Candidate value(String pkg, String text, String description,
            boolean enabled, boolean clickable, boolean visible, int l, int t, int r, int b) {
        return new AccessibleName.Candidate(pkg, text, description, enabled, clickable, visible,
            AccessibleName.MISSING, l, t, r, b);
    }
    private static ConnectionLabel.Node node(Object id, Object parent, String type, String text,
            boolean clickable, int l, int t, int r, int b) {
        return new ConnectionLabel.Node(id, parent, type, value(PKG, text, "", true, clickable, true, l, t, r, b));
    }
    private static List<ConnectionLabel.Node> rows() {
        Object root = new Object(), work = new Object(), workSettings = new Object();
        Object personal = new Object(), personalSettings = new Object();
        List<ConnectionLabel.Node> n = new ArrayList<>();
        n.add(node(root, null, "android.webkit.WebView", "", false, 0, 0, 1080, 2400));
        n.add(node(work, root, "android.view.View", "", false, 63, 955, 1021, 1460));
        n.add(node(new Object(), work, "android.widget.Button", "Work " + ORIGIN + " 前の画面へ戻る", true, 63, 955, 1021, 1190));
        n.add(node(workSettings, work, "android.view.View", "", false, 63, 1191, 1021, 1460));
        n.add(node(new Object(), workSettings, "android.view.View", "Workの設定", true, 63, 1191, 1021, 1260));
        n.add(node(new Object(), workSettings, "android.widget.Button", "Workを接続先から外す", true, 63, 1261, 359, 1360));
        n.add(node(new Object(), workSettings, "android.widget.Button", ConnectionLabel.CLEAR, true, 406, 1261, 790, 1360));
        n.add(node(new Object(), workSettings, "android.view.View", "接続先を外してもログインは残ります。", false, 63, 1361, 1021, 1460));
        n.add(node(personal, root, "android.view.View", "", false, 63, 1467, 1021, 1970));
        n.add(node(new Object(), personal, "android.widget.Button", "Personal " + ORIGIN + " 開く", true, 63, 1467, 1021, 1702));
        n.add(node(personalSettings, personal, "android.view.View", "", false, 63, 1703, 1021, 1970));
        n.add(node(new Object(), personalSettings, "android.view.View", "Personalの設定", true, 63, 1703, 1021, 1772));
        n.add(node(new Object(), personalSettings, "android.widget.Button", "Personalを接続先から外す", true, 63, 1773, 359, 1872));
        n.add(node(new Object(), personalSettings, "android.widget.Button", ConnectionLabel.CLEAR, true, 406, 1773, 790, 1872));
        n.add(node(new Object(), personalSettings, "android.view.View", "接続先を外してもログインは残ります。", false, 63, 1873, 1021, 1970));
        return n;
    }
    private static ConnectionLabel.Node changedValue(ConnectionLabel.Node n, AccessibleName.Candidate v) {
        return new ConnectionLabel.Node(n.identity, n.parent, n.className, v);
    }
    private static List<ConnectionLabel.Node> replace(List<ConnectionLabel.Node> source, int i, ConnectionLabel.Node n) {
        List<ConnectionLabel.Node> copy = new ArrayList<>(source); copy.set(i, n); return copy;
    }
    private static void require(boolean condition) {
        checks++; if (!condition) throw new AssertionError("Profile-bound clear control " + checks);
    }
    private static void refuse(List<ConnectionLabel.Node> n) {
        require(ConnectionLabel.selectClear(n, PKG, "Work", ORIGIN) == null);
    }
    private static void rowControls() {
        List<ConnectionLabel.Node> n = rows();
        ConnectionLabel.Selection work = ConnectionLabel.selectClear(n, PKG, "Work", ORIGIN);
        ConnectionLabel.Selection personal = ConnectionLabel.selectClear(n, PKG, "Personal", ORIGIN);
        require(work != null && work.clear.identity == n.get(6).identity);
        require(personal != null && personal.clear.identity == n.get(13).identity);
        require(work.clear.identity != personal.clear.identity);
        List<AccessibleName.Candidate> generic = new ArrayList<>();
        for (ConnectionLabel.Node entry : n) generic.add(entry.value);
        require(AccessibleName.unique(generic, PKG, ConnectionLabel.CLEAR) == AccessibleName.AMBIGUOUS);
        require(ConnectionLabel.rebind(work, new ArrayList<>(n), PKG, "Work", ORIGIN) != null);
        require(ConnectionLabel.rebind(work, n, PKG, "Personal", ORIGIN) == null);
        require(ConnectionLabel.rebind(work, n, PKG, "Work", ORIGIN + "/other") == null);
        require(ConnectionLabel.selectClear(n, PKG, "Other", ORIGIN) == null);
        require(ConnectionLabel.selectClear(n, "foreign", "Work", ORIGIN) == null);
        require(ConnectionLabel.selectClear(n, PKG, "Work", "https://127.0.0.2:39161") == null);
        for (int i : new int[] {0, 1, 2, 3, 4, 5, 6}) {
            ConnectionLabel.Node x = n.get(i); AccessibleName.Candidate v = x.value;
            refuse(replace(n, i, changedValue(x, value("foreign", v.text, v.description, true, v.clickable, true, v.left, v.top, v.right, v.bottom))));
            refuse(replace(n, i, changedValue(x, value(PKG, v.text, v.description, false, v.clickable, true, v.left, v.top, v.right, v.bottom))));
            refuse(replace(n, i, changedValue(x, value(PKG, v.text, v.description, true, v.clickable, true, v.left, v.top, v.left, v.bottom))));
        }
        for (int i : new int[] {2, 4, 5, 6}) {
            ConnectionLabel.Node x = n.get(i); AccessibleName.Candidate v = x.value;
            refuse(replace(n, i, changedValue(x, value(PKG, v.text, v.description, true, false, true, v.left, v.top, v.right, v.bottom))));
        }
        for (int i : new int[] {1, 2, 3, 4, 5, 6}) {
            ConnectionLabel.Node x = n.get(i);
            refuse(replace(n, i, new ConnectionLabel.Node(x.identity, null, x.className, x.value)));
            require(ConnectionLabel.rebind(work, replace(n, i, new ConnectionLabel.Node(new Object(), x.parent, x.className, x.value)), PKG, "Work", ORIGIN) == null);
        }
        ConnectionLabel.Node card = n.get(2), clear = n.get(6), row = n.get(1), root = n.get(0);
        ConnectionLabel.Node settings = n.get(3), summary = n.get(4), remove = n.get(5);
        refuse(replace(n, 2, changedValue(card, value(PKG, card.value.text, "Personal " + ORIGIN, true, true, true, 63, 955, 1021, 1190))));
        refuse(replace(n, 6, changedValue(clear, value(PKG, ConnectionLabel.CLEAR, "different action", true, true, true, 406, 1261, 790, 1360))));
        refuse(replace(n, 6, changedValue(clear, value(PKG, ConnectionLabel.CLEAR, "", true, true, true, 406, 1261, 1100, 1360))));
        refuse(replace(n, 5, changedValue(remove, value(PKG, remove.value.text, "", true, true, true, 63, 1261, 500, 1360))));
        refuse(replace(n, 4, changedValue(summary, value(PKG, "Personalの設定", "", true, true, true, 63, 1191, 1021, 1260))));
        refuse(replace(n, 4, changedValue(summary, value(PKG, "設定", "Personalの設定", true, true, true, 63, 1191, 1021, 1260))));
        require(ConnectionLabel.selectClear(replace(n, 4, changedValue(summary,
            value(PKG, "設定", "Workの設定", true, true, true, 63, 1191, 1021, 1260))), PKG, "Work", ORIGIN) != null);
        ConnectionLabel.Node note = n.get(7);
        require(ConnectionLabel.selectClear(replace(n, 7,
            new ConnectionLabel.Node(note.identity, note.parent, "android.widget.TextView", note.value)),
            PKG, "Work", ORIGIN) != null);
        refuse(replace(n, 7, changedValue(note, value(PKG, note.value.text, "unexpected", true, false, true, 63, 1361, 1021, 1460))));
        List<ConnectionLabel.Node> duplicateNote = new ArrayList<>(n);
        duplicateNote.add(new ConnectionLabel.Node(new Object(), note.parent, note.className, note.value));
        refuse(duplicateNote);
        require(ConnectionLabel.settingsName(summary, PKG, "Work"));
        require(!ConnectionLabel.settingsName(summary, PKG, "Personal"));
        List<ConnectionLabel.Node> duplicate = new ArrayList<>(n);
        duplicate.add(new ConnectionLabel.Node(new Object(), clear.parent, clear.className, clear.value)); refuse(duplicate);
        duplicate = new ArrayList<>(n); duplicate.add(new ConnectionLabel.Node(new Object(), card.parent, card.className, card.value)); refuse(duplicate);
        duplicate = new ArrayList<>(n); duplicate.add(new ConnectionLabel.Node(new Object(), summary.parent, summary.className, summary.value)); refuse(duplicate);
        duplicate = new ArrayList<>(n); duplicate.add(new ConnectionLabel.Node(row.identity, row.parent, row.className, row.value)); refuse(duplicate);
        List<ConnectionLabel.Node> shared = new ArrayList<>(n);
        for (int i : new int[] {2, 3, 4, 5, 6, 9, 10, 11, 12, 13}) {
            ConnectionLabel.Node x = n.get(i); shared.set(i, new ConnectionLabel.Node(x.identity, root.identity, x.className, x.value));
        }
        refuse(shared);
        refuse(replace(n, 13, new ConnectionLabel.Node(n.get(13).identity, settings.identity, n.get(13).className, n.get(13).value)));
        refuse(replace(n, 0, new ConnectionLabel.Node(root.identity, row.identity, root.className, root.value)));
        require(ConnectionLabel.rebind(work, replace(n, 6, new ConnectionLabel.Node(clear.identity, n.get(10).identity, clear.className, clear.value)), PKG, "Work", ORIGIN) == null);
        ConnectionLabel.Node altered = changedValue(clear, value(PKG, "保存データを消去", "", true, true, true, 406, 1261, 790, 1360));
        require(ConnectionLabel.rebind(work, replace(n, 6, altered), PKG, "Work", ORIGIN) == null);
    }
}
