using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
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
    Dictionary<uint,CpuSample> previous = new Dictionary<uint,CpuSample>();
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly uint root;
    readonly int helperPid = Process.GetCurrentProcess().Id;
    readonly Label handle = new Label(), frontend = new Label(), caption = new Label();
    readonly ListView list = new ListView();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 2000 };
    readonly Size small = new Size(98, 36);
    bool expanded, pressed, dragged;
    Point origin, anchor;
    double lastFrontend = -100;

    ResourceMonitor(int rootPid) {
        root = (uint)rootPid;
        AutoScaleMode = AutoScaleMode.None;
        Text = "Moon 资源监视器";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.FromArgb(245,246,248);
        Font = new Font("Microsoft YaHei UI", 9);
        Size = small;
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        Location = new Point(area.Right - Width - 24, area.Top + 64);
        handle.SetBounds(0,0,Width,36);
        handle.Text = "◉  Moon";
        handle.AccessibleName = "展开或收起资源监视器";
        handle.TextAlign = ContentAlignment.MiddleCenter;
        handle.ForeColor = Color.White;
        handle.BackColor = Color.FromArgb(42,46,52);
        handle.Cursor = Cursors.Hand;
        handle.MouseDown += (s,e) => {
            if (e.Button != MouseButtons.Left) return;
            pressed = true; dragged = false; origin = Cursor.Position; anchor = Location; handle.Capture = true;
        };
        handle.MouseMove += (s,e) => {
            if (!pressed) return;
            Point p = Cursor.Position;
            int x = p.X-origin.X, y = p.Y-origin.Y;
            if (!dragged && Math.Abs(x)<4 && Math.Abs(y)<4) return;
            dragged = true;
            Place(new Point(anchor.X+x,anchor.Y+y), Screen.FromPoint(p).WorkingArea);
        };
        handle.MouseUp += (s,e) => {
            if (!pressed || e.Button != MouseButtons.Left) return;
            pressed = false; handle.Capture = false;
            if (!dragged) Toggle();
        };
        caption.AutoEllipsis = true;
        list.View = View.Details;
        list.FullRowSelect = true;
        list.HeaderStyle = ColumnHeaderStyle.Nonclickable;
        list.Columns.Add("进程",155); list.Columns.Add("PID",64);
        list.Columns.Add("CPU",66); list.Columns.Add("内存 MiB",83);
        Controls.AddRange(new Control[] {handle,caption,list,frontend});
        caption.Visible = list.Visible = frontend.Visible = false;
        timer.Tick += (s,e) => RefreshSample();
        KeyPreview = true;
        KeyDown += (s,e) => { if (e.KeyCode == Keys.Escape && expanded) Toggle(); };
        FormClosed += (s,e) => timer.Dispose();
    }
    void Place(Point p, Rectangle area) {
        Location = new Point(Math.Max(area.Left,Math.Min(p.X,area.Right-Width)),Math.Max(area.Top,Math.Min(p.Y,area.Bottom-Height)));
    }
    void Toggle() {
        var area = Screen.FromControl(this).WorkingArea;
        expanded = !expanded;
        Size = expanded ? new Size(Math.Min(424,area.Width),Math.Min(386,area.Height)) : small;
        Place(Location,area);
        handle.Width = Width;
        handle.Text = expanded ? "Moon  资源监视器     ▴" : "◉  Moon";
        caption.SetBounds(12,46,Width-24,24);
        list.SetBounds(12,72,Width-24,Height-148);
        frontend.SetBounds(12,Height-67,Width-24,60);
        caption.Visible = list.Visible = frontend.Visible = expanded;
        if (expanded) {
            frontend.Text = "主窗口性能\n等待采样…";
            lastFrontend = clock.Elapsed.TotalSeconds;
            RefreshSample(); timer.Start();
        } else { timer.Stop(); previous.Clear(); }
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
                if (!children.TryGetValue(item.parent,out group)) children[item.parent] = group = new List<Entry>();
                group.Add(item);
            } while (Process32NextW(snapshot,ref item));
        } finally { CloseHandle(snapshot); }
        return children;
    }
    void RefreshSample() {
        Console.WriteLine("SAMPLE");
        if (clock.Elapsed.TotalSeconds-lastFrontend > 5) frontend.Text = "主窗口性能\n等待主窗口响应…";
        list.BeginUpdate();
        try {
            var children = Children();
            var next = new Dictionary<uint,CpuSample>();
            var pending = new Queue<Entry>();
            var visited = new HashSet<uint>();
            pending.Enqueue(new Entry { pid=root, name="Moon 宿主" });
            var rows = new List<ListViewItem>();
            while (pending.Count > 0) {
                var p = pending.Dequeue();
                if (!visited.Add(p.pid)) continue;
                List<Entry> descendants;
                if (children.TryGetValue(p.pid,out descendants)) foreach (var d in descendants) pending.Enqueue(d);
                string cpu="—", memory="—";
                try {
                    using (var proc = Process.GetProcessById((int)p.pid)) {
                        memory = (proc.WorkingSet64 / 1048576.0).ToString("N1");
                        var sample = new CpuSample { Start=proc.StartTime.ToFileTimeUtc(), Cpu=proc.TotalProcessorTime.TotalSeconds, Time=clock.Elapsed.TotalSeconds };
                        CpuSample old;
                        if (previous.TryGetValue(p.pid,out old) && old.Start==sample.Start && sample.Time>old.Time)
                            cpu = Math.Min(100,100*(sample.Cpu-old.Cpu)/(sample.Time-old.Time)/Environment.ProcessorCount).ToString("F1")+"%";
                        next[p.pid]=sample;
                    }
                } catch (ArgumentException) { continue; }
                  catch (InvalidOperationException) { continue; }
                  catch (System.ComponentModel.Win32Exception) { }
                string name = p.pid == helperPid ? p.name + " · 浮窗" : p.name;
                rows.Add(new ListViewItem(new string[] { name,p.pid.ToString(),cpu,memory }));
            }
            previous=next;
            int top=list.TopItem==null ? 0 : list.TopItem.Index;
            list.Items.Clear(); list.Items.AddRange(rows.ToArray());
            if (rows.Count>0) list.TopItem=rows[Math.Min(top,rows.Count-1)];
            caption.Text=String.Format("当前实例 · {0} 个进程     CPU 按整机计 · 内存为工作集",rows.Count);
        } catch (InvalidOperationException) { list.Items.Clear(); caption.Text="采集失败，2 秒后重试"; }
        finally { list.EndUpdate(); }
    }
    void ShowFrontend(string line) {
        if (!expanded) return;
        string[] fields = line.Split(' ');
        long fps,heap,count;
        if (fields.Length!=3 || !long.TryParse(fields[0],out fps) || !long.TryParse(fields[1],out heap) || !long.TryParse(fields[2],out count)) return;
        lastFrontend=clock.Elapsed.TotalSeconds;
        frontend.Text=String.Format("主窗口性能\n帧率 {0}    JS 堆 {1}    资源记录 {2}",fps<0?"不可用":fps+" FPS",heap<0?"不可用":(heap/1048576.0).ToString("F1")+" MiB",count);
    }
    public static void Run(int rootPid) {
        SetThreadDpiAwarenessContext(new IntPtr(-2));
        Application.EnableVisualStyles();
        using(var window=new ResourceMonitor(rootPid)) {
            window.Shown += delegate {
                window.Size = window.small;
                window.handle.Width = window.ClientSize.Width;
                window.Place(window.Location, Screen.FromControl(window).WorkingArea);
                Console.WriteLine("READY");
                var reader=new Thread(delegate() {
                    try {
                        string line;
                        while ((line=Console.ReadLine())!=null) {
                            string message=line;
                            window.BeginInvoke((Action)(()=>window.ShowFrontend(message)));
                        }
                        window.BeginInvoke((Action)window.Close);
                    } catch (InvalidOperationException) { }
                });
                reader.IsBackground=true; reader.Start();
            };
            Application.Run(window);
        }
    }
}
