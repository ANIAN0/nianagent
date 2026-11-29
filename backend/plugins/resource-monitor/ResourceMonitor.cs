using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public sealed class ResourceMonitor : Form
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry {
        public uint size, usage, pid;
        public UIntPtr heap;
        public uint module, threads, parent;
        public int priority;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string name;
    }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32FirstW(IntPtr handle, ref Entry entry);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32NextW(IntPtr handle, ref Entry entry);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    class CpuSample { public long Start; public double Cpu, Time; }
    class SessionItem {
        public string SessionId = "";
        public string ShortId = "";
        public string Source = "";
        public string Title = "未命名会话";
        public string Project = "";
        public string UpdatedAt = "";
    }

    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    Dictionary<uint,CpuSample> previous = new Dictionary<uint,CpuSample>();
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly uint root;
    readonly int helperPid = Process.GetCurrentProcess().Id;

    readonly Label handle = new Label();
    readonly Button tabSessionsBtn = new Button();
    readonly Button tabPerfBtn = new Button();

    // Tab 1: Sessions
    readonly Panel sessionsPanel = new Panel();
    readonly Button filterAllBtn = new Button();
    readonly Button filterMoonBtn = new Button();
    readonly Button filterCodexBtn = new Button();
    readonly Button filterAgyBtn = new Button();
    readonly Button refreshSessionsBtn = new Button();
    readonly Label sessionStatusLbl = new Label();
    readonly ListView sessionList = new ListView();
    readonly ContextMenuStrip sessionMenu = new ContextMenuStrip();
    readonly ToolStripMenuItem menuCopyModeItem = new ToolStripMenuItem();
    readonly List<SessionItem> currentSessions = new List<SessionItem>();
    int recentRequestId;
    string currentSourceFilter = "all";
    string copyMode = "id";

    // Tab 2: Perf
    readonly Panel perfPanel = new Panel();
    readonly Label frontend = new Label();
    readonly Label caption = new Label();
    readonly ListView list = new ListView();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 2000 };

    readonly Size small = new Size(98, 36);
    bool expanded, pressed, dragged;
    int activeTab = 0; // 0 = Sessions, 1 = Perf
    Point origin, anchor;
    double lastFrontend = -100;

    ResourceMonitor(int rootPid) {
        root = (uint)rootPid;
        AutoScaleMode = AutoScaleMode.None;
        Text = "Moon 桌面浮窗";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(245, 246, 248);
        Font = new Font("Microsoft YaHei UI", 9);
        Size = small;
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        Location = new Point(area.Right - Width - 24, area.Top + 64);

        handle.SetBounds(0, 0, Width, 36);
        handle.Text = "◉  Moon";
        handle.AccessibleName = "展开或收起 Moon 桌面浮窗";
        handle.TextAlign = ContentAlignment.MiddleCenter;
        handle.ForeColor = Color.White;
        handle.BackColor = Color.FromArgb(42, 46, 52);
        handle.Cursor = Cursors.Hand;
        handle.MouseDown += (s, e) => {
            if (e.Button != MouseButtons.Left) return;
            pressed = true; dragged = false; origin = Cursor.Position; anchor = Location; handle.Capture = true;
        };
        handle.MouseMove += (s, e) => {
            if (!pressed) return;
            Point p = Cursor.Position;
            int x = p.X - origin.X, y = p.Y - origin.Y;
            if (!dragged && Math.Abs(x) < 4 && Math.Abs(y) < 4) return;
            dragged = true;
            Place(new Point(anchor.X + x, anchor.Y + y), Screen.FromPoint(p).WorkingArea);
        };
        handle.MouseUp += (s, e) => {
            if (!pressed || e.Button != MouseButtons.Left) return;
            pressed = false; handle.Capture = false;
            if (!dragged) Toggle();
        };

        SetupTabButton(tabSessionsBtn, "最近会话", 0);
        SetupTabButton(tabPerfBtn, "性能监控", 1);

        // Sessions Panel
        SetupFilterButton(filterAllBtn, "全部", "all", 0);
        SetupFilterButton(filterMoonBtn, "Moon", "moon", 52);
        SetupFilterButton(filterCodexBtn, "Codex", "codex", 110);
        SetupFilterButton(filterAgyBtn, "AGY", "antigravity", 172);
        refreshSessionsBtn.Text = "刷新";
        refreshSessionsBtn.FlatStyle = FlatStyle.Flat;
        refreshSessionsBtn.Font = new Font("Microsoft YaHei UI", 8);
        refreshSessionsBtn.SetBounds(362, 2, 54, 24);
        refreshSessionsBtn.Click += (s, e) => RequestRecentSessions();

        sessionStatusLbl.Font = new Font("Microsoft YaHei UI", 8);
        sessionStatusLbl.ForeColor = Color.FromArgb(90, 96, 108);
        sessionStatusLbl.AutoEllipsis = true;
        sessionStatusLbl.SetBounds(0, 30, 416, 18);
        sessionStatusLbl.Text = "左键复制会话 ID，右键查看更多操作";

        sessionList.View = View.Details;
        sessionList.FullRowSelect = true;
        sessionList.HeaderStyle = ColumnHeaderStyle.None;
        sessionList.MultiSelect = false;
        sessionList.Columns.Add("来源", 56);
        sessionList.Columns.Add("标题", 210);
        sessionList.Columns.Add("项目/时间", 142);
        sessionList.SetBounds(0, 52, 416, 260);
        sessionList.MouseClick += (s, e) => {
            var hit = sessionList.HitTest(e.Location);
            if (hit.Item == null) return;
            int idx = hit.Item.Index;
            if (idx < 0 || idx >= currentSessions.Count) return;
            var item = currentSessions[idx];
            if (e.Button == MouseButtons.Left) {
                CopySession(item, copyMode == "prompt");
            } else if (e.Button == MouseButtons.Right) {
                hit.Item.Selected = true;
                UpdateCopyModeMenuText();
                sessionMenu.Show(sessionList, e.Location);
            }
        };

        var copyIdItem = new ToolStripMenuItem("复制规范会话 ID");
        copyIdItem.Click += (s, e) => {
            var item = SelectedSession();
            if (item != null) CopySession(item, false);
        };
        var copyPromptItem = new ToolStripMenuItem("复制交接指引短句");
        copyPromptItem.Click += (s, e) => {
            var item = SelectedSession();
            if (item != null) CopySession(item, true);
        };
        var openItem = new ToolStripMenuItem("在工作台打开详情");
        openItem.Click += (s, e) => {
            var item = SelectedSession();
            if (item != null) {
                SendHostMessage(new Dictionary<string, object> {
                    { "type", "open_session" },
                    { "sessionId", item.SessionId }
                });
            }
        };
        menuCopyModeItem.Click += (s, e) => {
            string nextMode = copyMode == "prompt" ? "id" : "prompt";
            SendHostMessage(new Dictionary<string, object> {
                { "type", "set_copy_mode" },
                { "copyMode", nextMode }
            });
        };
        sessionMenu.Items.AddRange(new ToolStripItem[] {
            copyIdItem, copyPromptItem, new ToolStripSeparator(), openItem, menuCopyModeItem
        });

        sessionsPanel.Controls.AddRange(new Control[] {
            filterAllBtn, filterMoonBtn, filterCodexBtn, filterAgyBtn,
            refreshSessionsBtn, sessionStatusLbl, sessionList
        });

        // Perf Panel
        caption.AutoEllipsis = true;
        list.View = View.Details;
        list.FullRowSelect = true;
        list.HeaderStyle = ColumnHeaderStyle.Nonclickable;
        list.Columns.Add("进程", 155); list.Columns.Add("PID", 64);
        list.Columns.Add("CPU", 66); list.Columns.Add("内存 MiB", 83);
        perfPanel.Controls.AddRange(new Control[] { caption, list, frontend });

        Controls.AddRange(new Control[] { handle, tabSessionsBtn, tabPerfBtn, sessionsPanel, perfPanel });
        tabSessionsBtn.Visible = tabPerfBtn.Visible = sessionsPanel.Visible = perfPanel.Visible = false;

        timer.Tick += (s, e) => RefreshSample();
        KeyPreview = true;
        KeyDown += (s, e) => { if (e.KeyCode == Keys.Escape && expanded) Toggle(); };
        FormClosed += (s, e) => timer.Dispose();
    }

    void SetupTabButton(Button btn, string text, int tabIndex) {
        btn.Text = text;
        btn.FlatStyle = FlatStyle.Flat;
        btn.Font = new Font("Microsoft YaHei UI", 8.5f);
        btn.Click += (s, e) => SwitchTab(tabIndex);
    }

    void SetupFilterButton(Button btn, string text, string src, int x) {
        btn.Text = text;
        btn.FlatStyle = FlatStyle.Flat;
        btn.Font = new Font("Microsoft YaHei UI", 8);
        btn.SetBounds(x, 2, 48, 24);
        btn.Click += (s, e) => {
            currentSourceFilter = src;
            RequestRecentSessions();
        };
    }

    SessionItem SelectedSession() {
        if (sessionList.SelectedIndices.Count == 0) return null;
        int idx = sessionList.SelectedIndices[0];
        if (idx < 0 || idx >= currentSessions.Count) return null;
        return currentSessions[idx];
    }

    void UpdateCopyModeMenuText() {
        menuCopyModeItem.Text = copyMode == "prompt"
            ? "切换左键默认：当前 [指引短句] -> 纯 ID"
            : "切换左键默认：当前 [纯 ID] -> 指引短句";
    }

    void CopySession(SessionItem item, bool asPrompt) {
        string text = asPrompt
            ? "请通过 session-workbench 读取会话 " + item.SessionId + " 的大纲与结论"
            : item.SessionId;
        try {
            Clipboard.SetText(text);
            sessionStatusLbl.Text = (asPrompt ? "已复制指引短句: " : "已复制 ID: ") + item.ShortId;
        } catch {
            sessionStatusLbl.Text = "剪贴板写入失败，请重试";
        }
    }

    void SendHostMessage(Dictionary<string, object> payload) {
        try {
            Console.WriteLine(json.Serialize(payload));
        } catch { }
    }

    void ClearRecentSessions() {
        sessionMenu.Close();
        sessionList.Items.Clear();
        currentSessions.Clear();
    }

    void StopRecentSessions() {
        recentRequestId++;
        ClearRecentSessions();
        SendHostMessage(new Dictionary<string, object> { { "type", "stop_recent_sessions" } });
    }

    void RequestRecentSessions() {
        ClearRecentSessions();
        recentRequestId++;
        sessionStatusLbl.Text = "正在加载最近会话…";
        SendHostMessage(new Dictionary<string, object> {
            { "type", "request_recent_sessions" },
            { "source", currentSourceFilter },
            { "requestId", recentRequestId }
        });
    }

    void SwitchTab(int tab) {
        activeTab = tab;
        tabSessionsBtn.BackColor = activeTab == 0 ? Color.White : Color.FromArgb(228, 232, 238);
        tabPerfBtn.BackColor = activeTab == 1 ? Color.White : Color.FromArgb(228, 232, 238);
        sessionsPanel.Visible = expanded && activeTab == 0;
        perfPanel.Visible = expanded && activeTab == 1;
        if (expanded && activeTab == 0) {
            timer.Stop();
            RequestRecentSessions();
        } else if (expanded && activeTab == 1) {
            StopRecentSessions();
            frontend.Text = "主窗口性能\n等待采样…";
            lastFrontend = clock.Elapsed.TotalSeconds;
            RefreshSample();
            timer.Start();
        }
    }

    void Place(Point p, Rectangle area) {
        Location = new Point(Math.Max(area.Left, Math.Min(p.X, area.Right - Width)), Math.Max(area.Top, Math.Min(p.Y, area.Bottom - Height)));
    }

    void Toggle() {
        var area = Screen.FromControl(this).WorkingArea;
        expanded = !expanded;
        Size = expanded ? new Size(Math.Min(440, area.Width), Math.Min(400, area.Height)) : small;
        Place(Location, area);
        handle.Width = Width;
        handle.Text = expanded ? "Moon  桌面浮窗     ▴" : "◉  Moon";

        tabSessionsBtn.SetBounds(12, 42, 96, 26);
        tabPerfBtn.SetBounds(112, 42, 96, 26);
        sessionsPanel.SetBounds(12, 74, Width - 24, Height - 84);
        sessionList.SetBounds(0, 52, Width - 24, Height - 140);
        perfPanel.SetBounds(12, 74, Width - 24, Height - 84);
        caption.SetBounds(0, 4, Width - 24, 22);
        list.SetBounds(0, 28, Width - 24, Height - 170);
        frontend.SetBounds(0, Height - 138, Width - 24, 52);

        tabSessionsBtn.Visible = tabPerfBtn.Visible = expanded;
        if (expanded) {
            SwitchTab(activeTab);
        } else {
            StopRecentSessions();
            sessionsPanel.Visible = perfPanel.Visible = false;
            timer.Stop();
            previous.Clear();
        }
    }

    static string FormatRelative(string iso) {
        DateTime dt;
        if (!DateTime.TryParse(iso, out dt)) return "";
        var span = DateTime.UtcNow - dt.ToUniversalTime();
        if (span.TotalSeconds < 60) return "刚刚";
        if (span.TotalMinutes < 60) return ((int)span.TotalMinutes) + "m";
        if (span.TotalHours < 24) return ((int)span.TotalHours) + "h";
        return ((int)span.TotalDays) + "d";
    }

    static Dictionary<uint,List<Entry>> Children() {
        var children = new Dictionary<uint,List<Entry>>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2,0);
        if (snapshot == new IntPtr(-1)) throw new InvalidOperationException();
        try {
            var item = new Entry { size = (uint)Marshal.SizeOf(typeof(Entry)) };
            if (!Process32FirstW(snapshot, ref item)) throw new InvalidOperationException();
            do {
                List<Entry> group;
                if (!children.TryGetValue(item.parent, out group)) children[item.parent] = group = new List<Entry>();
                group.Add(item);
            } while (Process32NextW(snapshot, ref item));
        } finally { CloseHandle(snapshot); }
        return children;
    }

    void RefreshSample() {
        if (!expanded || activeTab != 1) return;
        SendHostMessage(new Dictionary<string, object> { { "type", "request_perf_sample" } });
        if (clock.Elapsed.TotalSeconds - lastFrontend > 5) frontend.Text = "主窗口性能\n等待主窗口响应…";
        list.BeginUpdate();
        try {
            var children = Children();
            var next = new Dictionary<uint,CpuSample>();
            var pending = new Queue<Entry>();
            var visited = new HashSet<uint>();
            pending.Enqueue(new Entry { pid = root, name = "Moon 宿主" });
            var rows = new List<ListViewItem>();
            while (pending.Count > 0) {
                var p = pending.Dequeue();
                if (!visited.Add(p.pid)) continue;
                List<Entry> descendants;
                if (children.TryGetValue(p.pid, out descendants)) foreach (var d in descendants) pending.Enqueue(d);
                string cpu = "—", memory = "—";
                try {
                    using (var proc = Process.GetProcessById((int)p.pid)) {
                        memory = (proc.WorkingSet64 / 1048576.0).ToString("N1");
                        var sample = new CpuSample { Start = proc.StartTime.ToFileTimeUtc(), Cpu = proc.TotalProcessorTime.TotalSeconds, Time = clock.Elapsed.TotalSeconds };
                        CpuSample old;
                        if (previous.TryGetValue(p.pid, out old) && old.Start == sample.Start && sample.Time > old.Time)
                            cpu = Math.Min(100, 100 * (sample.Cpu - old.Cpu) / (sample.Time - old.Time) / Environment.ProcessorCount).ToString("F1") + "%";
                        next[p.pid] = sample;
                    }
                } catch (ArgumentException) { continue; }
                  catch (InvalidOperationException) { continue; }
                  catch (System.ComponentModel.Win32Exception) { }
                string name = p.pid == helperPid ? p.name + " · 浮窗" : p.name;
                rows.Add(new ListViewItem(new string[] { name, p.pid.ToString(), cpu, memory }));
            }
            previous = next;
            int top = list.TopItem == null ? 0 : list.TopItem.Index;
            list.Items.Clear(); list.Items.AddRange(rows.ToArray());
            if (rows.Count > 0) list.TopItem = rows[Math.Min(top, rows.Count - 1)];
            caption.Text = String.Format("当前实例 · {0} 个进程     CPU 按整机计 · 内存为工作集", rows.Count);
        } catch (InvalidOperationException) { list.Items.Clear(); caption.Text = "采集失败，2 秒后重试"; }
        finally { list.EndUpdate(); }
    }

    void HandleHostLine(string line) {
        if (string.IsNullOrEmpty(line)) return;
        try {
            var dict = json.Deserialize<Dictionary<string, object>>(line);
            if (dict == null || !dict.ContainsKey("type")) return;
            string type = Convert.ToString(dict["type"]);
            if (type == "frontend_perf") {
                if (!expanded || activeTab != 1) return;
                long fps = dict.ContainsKey("fps") ? Convert.ToInt64(dict["fps"]) : -1;
                long heap = dict.ContainsKey("heap") ? Convert.ToInt64(dict["heap"]) : -1;
                long count = dict.ContainsKey("resources") ? Convert.ToInt64(dict["resources"]) : 0;
                lastFrontend = clock.Elapsed.TotalSeconds;
                frontend.Text = String.Format("主窗口性能\n帧率 {0}    JS 堆 {1}    资源记录 {2}",
                    fps < 0 ? "不可用" : fps + " FPS",
                    heap < 0 ? "不可用" : (heap / 1048576.0).ToString("F1") + " MiB",
                    count);
            } else if (type == "config") {
                if (dict.ContainsKey("copyMode")) {
                    copyMode = Convert.ToString(dict["copyMode"]) == "prompt" ? "prompt" : "id";
                    sessionStatusLbl.Text = "左键默认模式已切换为：" + (copyMode == "prompt" ? "交接指引短句" : "纯规范 ID");
                }
            } else if (type == "config_error") {
                sessionStatusLbl.Text = "复制模式保存失败，请重试";
            } else if (type == "recent_sessions") {
                if (!expanded || activeTab != 0 || Convert.ToInt32(dict["requestId"]) != recentRequestId) return;
                sessionMenu.Close();
                if (dict.ContainsKey("copyMode")) {
                    copyMode = Convert.ToString(dict["copyMode"]) == "prompt" ? "prompt" : "id";
                }
                bool available = dict.ContainsKey("available") && Convert.ToBoolean(dict["available"]);
                sessionList.BeginUpdate();
                try {
                    sessionList.Items.Clear();
                    currentSessions.Clear();
                    if (!available) {
                        string reason = dict.ContainsKey("reason") ? Convert.ToString(dict["reason"]) : "会话服务不可用";
                        sessionStatusLbl.Text = reason;
                        return;
                    }
                    var rawItems = dict.ContainsKey("items") ? dict["items"] as ArrayList : null;
                    if (rawItems != null) {
                        foreach (object obj in rawItems) {
                            var row = obj as Dictionary<string, object>;
                            if (row == null) continue;
                            var item = new SessionItem {
                                SessionId = row.ContainsKey("session_id") ? Convert.ToString(row["session_id"]) : "",
                                ShortId = row.ContainsKey("short_id") ? Convert.ToString(row["short_id"]) : "",
                                Source = row.ContainsKey("source") ? Convert.ToString(row["source"]) : "",
                                Title = row.ContainsKey("title") ? Convert.ToString(row["title"]) : "未命名会话",
                                Project = row.ContainsKey("project") ? Convert.ToString(row["project"]) : "",
                                UpdatedAt = row.ContainsKey("updated_at") ? Convert.ToString(row["updated_at"]) : "",
                            };
                            currentSessions.Add(item);
                            string srcTag = item.Source == "antigravity" ? "AGY" : (item.Source == "codex" ? "Codex" : "Moon");
                            string meta = (string.IsNullOrEmpty(item.Project) ? "-" : item.Project) + " · " + FormatRelative(item.UpdatedAt);
                            sessionList.Items.Add(new ListViewItem(new string[] { srcTag, item.Title, meta }));
                        }
                    }
                    sessionStatusLbl.Text = currentSessions.Count == 0
                        ? "暂无活跃会话（性能监控页签可正常使用）"
                        : "左键复制（" + (copyMode == "prompt" ? "指引短句" : "纯 ID") + "），右键更多操作";
                } finally {
                    sessionList.EndUpdate();
                }
            }
        } catch { }
    }

    public static void Run(int rootPid) {
        SetThreadDpiAwarenessContext(new IntPtr(-2));
        Application.EnableVisualStyles();
        using (var window = new ResourceMonitor(rootPid)) {
            window.Shown += delegate {
                window.Size = window.small;
                window.handle.Width = window.ClientSize.Width;
                window.Place(window.Location, Screen.FromControl(window).WorkingArea);
                window.SendHostMessage(new Dictionary<string, object> { { "type", "ready" } });
                var reader = new Thread(delegate () {
                    try {
                        string line;
                        while ((line = Console.ReadLine()) != null) {
                            string message = line;
                            window.BeginInvoke((Action)(() => window.HandleHostLine(message)));
                        }
                        window.BeginInvoke((Action)window.Close);
                    } catch (InvalidOperationException) { }
                });
                reader.IsBackground = true;
                reader.Start();
            };
            Application.Run(window);
        }
    }
}
