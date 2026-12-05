use crate::desktop_contract_generated::{
    PetOverlayActionInput, PetOverlayAvoidFullscreenInput, PetOverlayPerfSnapshot,
    PetOverlayPowerState, PetOverlayProcessMetric, PetOverlayRegionInput,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub const OVERLAY_LABEL: &str = "pet-overlay";
const INITIAL_WIDTH: f64 = 180.0;
const INITIAL_HEIGHT: f64 = 216.0;
const FULLSCREEN_POLL_MS: u64 = 500;

struct CpuSample {
    kernel_plus_user_100ns: u64,
    captured_at: Instant,
}

#[derive(Default)]
struct FullscreenHysteresis {
    hits: u8,
    clears: u8,
    hidden: bool,
    clear_since: Option<Instant>,
    restored_at: Option<Instant>,
}

enum FullscreenDecision {
    None,
    Hide,
    Restore,
}

impl FullscreenHysteresis {
    fn step(&mut self, active: bool, now: Instant) -> FullscreenDecision {
        const CONFIRM_TICKS: u8 = 2;
        const CLEAR_TICKS: u8 = 1;
        const RESTORE_DELAY: Duration = Duration::from_millis(400);
        const REHIDE_DELAY: Duration = Duration::from_secs(4);

        if active {
            self.clears = 0;
            self.clear_since = None;
            if self.hidden {
                self.hits = CONFIRM_TICKS;
                return FullscreenDecision::None;
            }
            self.hits = self.hits.saturating_add(1);
            if self.hits < CONFIRM_TICKS {
                return FullscreenDecision::None;
            }
            if self
                .restored_at
                .is_some_and(|at| now.saturating_duration_since(at) < REHIDE_DELAY)
            {
                return FullscreenDecision::None;
            }
            self.hits = CONFIRM_TICKS;
            return FullscreenDecision::Hide;
        }

        self.hits = 0;
        if !self.hidden {
            return FullscreenDecision::None;
        }
        self.clears = self.clears.saturating_add(1);
        let since = *self.clear_since.get_or_insert(now);
        if self.clears < CLEAR_TICKS || now.saturating_duration_since(since) < RESTORE_DELAY {
            return FullscreenDecision::None;
        }
        FullscreenDecision::Restore
    }

    fn commit_hide(&mut self) {
        self.hidden = true;
        self.hits = 2;
        self.clears = 0;
        self.clear_since = None;
    }

    fn commit_restore(&mut self, now: Instant) {
        self.hidden = false;
        self.clears = 0;
        self.clear_since = None;
        self.restored_at = Some(now);
    }
}

enum OverlayEvent {
    Ready,
    AvoidFullscreen(bool),
    Destroyed,
}

fn watch_visibility(
    window: tauri::WebviewWindow,
    events: Receiver<OverlayEvent>,
    mut avoid: bool,
    self_pid: u32,
) {
    let deadline = Instant::now() + Duration::from_millis(2500);
    let mut ready = false;
    let mut visibility = FullscreenHysteresis::default();
    loop {
        let event = if !ready {
            events.recv_timeout(deadline.saturating_duration_since(Instant::now()))
        } else if avoid && cfg!(windows) {
            events.recv_timeout(Duration::from_millis(FULLSCREEN_POLL_MS))
        } else {
            events.recv().map_err(|_| RecvTimeoutError::Disconnected)
        };
        match event {
            Ok(OverlayEvent::Destroyed) | Err(RecvTimeoutError::Disconnected) => break,
            Ok(OverlayEvent::AvoidFullscreen(enabled)) => {
                avoid = enabled;
                if !avoid {
                    if visibility.hidden {
                        show_window_no_activate(&window);
                    }
                    visibility = FullscreenHysteresis::default();
                }
            }
            Ok(OverlayEvent::Ready) | Err(RecvTimeoutError::Timeout) if !ready => {
                ready = true;
                if avoid && is_other_app_fullscreen(self_pid) {
                    visibility.commit_hide();
                } else {
                    show_window_no_activate(&window);
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                let now = Instant::now();
                match visibility.step(is_other_app_fullscreen(self_pid), now) {
                    FullscreenDecision::Hide => {
                        if window.hide().is_ok() {
                            visibility.commit_hide();
                        }
                    }
                    FullscreenDecision::Restore => {
                        show_window_no_activate(&window);
                        clear_win10_aero_blur(&window);
                        visibility.commit_restore(now);
                    }
                    FullscreenDecision::None => {}
                }
            }
            Ok(OverlayEvent::Ready) => {}
        }
    }
}

pub struct OverlayRuntime {
    webview_dir: PathBuf,
    root_pid: u32,
    samples: Mutex<HashMap<u32, CpuSample>>,
    last_perf_log: Mutex<Option<Instant>>,
    avoid_fullscreen: AtomicBool,
    visibility_events: Mutex<Option<Sender<OverlayEvent>>>,
    owner_generation: Mutex<u64>,
}

impl OverlayRuntime {
    pub fn new(webview_dir: PathBuf) -> Self {
        Self {
            webview_dir,
            root_pid: std::process::id(),
            samples: Mutex::new(HashMap::new()),
            last_perf_log: Mutex::new(None),
            avoid_fullscreen: AtomicBool::new(true),
            visibility_events: Mutex::new(None),
            owner_generation: Mutex::new(0),
        }
    }

    fn send_visibility_event(&self, event: OverlayEvent) {
        if let Some(sender) = self
            .visibility_events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            let _ = sender.send(event);
        }
    }

    fn teardown_watcher(&self) {
        if let Some(sender) = self
            .visibility_events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = sender.send(OverlayEvent::Destroyed);
        }
        self.samples
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        *self
            .last_perf_log
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = None;
    }

    fn watch_fullscreen(&self, window: tauri::WebviewWindow) -> Result<(), String> {
        let (sender, events) = mpsc::channel();
        let mut current = self
            .visibility_events
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(previous) = current.take() {
            let _ = previous.send(OverlayEvent::Destroyed);
        }
        let stop = sender.clone();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                let _ = stop.send(OverlayEvent::Destroyed);
            }
        });
        let avoid = self.avoid_fullscreen.load(Ordering::Relaxed);
        let pid = self.root_pid;
        std::thread::Builder::new()
            .name("moon-pet-fs-watch".into())
            .spawn(move || watch_visibility(window, events, avoid, pid))
            .map_err(|error| format!("无法启动全屏监听：{error}"))?;
        *current = Some(sender);
        Ok(())
    }

    pub fn collect_perf(&self) -> PetOverlayPerfSnapshot {
        #[cfg(windows)]
        {
            self.collect_perf_windows()
        }
        #[cfg(not(windows))]
        {
            PetOverlayPerfSnapshot {
                total_cpu_tenths: 0,
                total_memory_bytes: 0,
                process_count: 0,
                processes: Vec::new(),
            }
        }
    }

    #[cfg(windows)]
    fn collect_perf_windows(&self) -> PetOverlayPerfSnapshot {
        use std::collections::{HashSet, VecDeque};
        use windows_sys::Win32::{
            Foundation::{CloseHandle, FILETIME, HANDLE, INVALID_HANDLE_VALUE},
            System::{
                Diagnostics::ToolHelp::{
                    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
                    TH32CS_SNAPPROCESS,
                },
                Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
            },
        };

        #[repr(C)]
        #[allow(non_snake_case)]
        struct ProcessMemoryCounters {
            cb: u32,
            PageFaultCount: u32,
            PeakWorkingSetSize: usize,
            WorkingSetSize: usize,
            QuotaPeakPagedPoolUsage: usize,
            QuotaPagedPoolUsage: usize,
            QuotaPeakNonPagedPoolUsage: usize,
            QuotaNonPagedPoolUsage: usize,
            PagefileUsage: usize,
            PeakPagefileUsage: usize,
        }

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn K32GetProcessMemoryInfo(
                process: HANDLE,
                ppsmemcounters: *mut ProcessMemoryCounters,
                cb: u32,
            ) -> i32;
        }

        fn filetime_to_u64(ft: FILETIME) -> u64 {
            ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
        }

        let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
        let mut names: HashMap<u32, String> = HashMap::new();

        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap != INVALID_HANDLE_VALUE && !snap.is_null() {
                let mut entry: PROCESSENTRY32W = std::mem::zeroed();
                entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
                if Process32FirstW(snap, &mut entry) != 0 {
                    loop {
                        let pid = entry.th32ProcessID;
                        let parent = entry.th32ParentProcessID;
                        let end = entry
                            .szExeFile
                            .iter()
                            .position(|&c| c == 0)
                            .unwrap_or(entry.szExeFile.len());
                        let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
                        names.insert(pid, name);
                        children_map.entry(parent).or_default().push(pid);
                        if Process32NextW(snap, &mut entry) == 0 {
                            break;
                        }
                    }
                }
                CloseHandle(snap);
            }
        }

        let mut tree = HashSet::new();
        let mut queue = VecDeque::new();
        tree.insert(self.root_pid);
        queue.push_back(self.root_pid);
        while let Some(pid) = queue.pop_front() {
            if let Some(kids) = children_map.get(&pid) {
                for &kid in kids {
                    if tree.insert(kid) {
                        queue.push_back(kid);
                    }
                }
            }
        }

        let now = Instant::now();
        let cores = std::thread::available_parallelism()
            .map(|n| n.get() as f64)
            .unwrap_or(1.0)
            .max(1.0);
        let mut prev = self
            .samples
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let mut next_samples = HashMap::with_capacity(tree.len());
        let mut processes = Vec::with_capacity(tree.len());
        let mut total_cpu_tenths: u64 = 0;
        let mut total_memory_bytes: u64 = 0;

        for &pid in &tree {
            let mut mem_bytes: u64 = 0;
            let mut cpu_tenths: u64 = 0;

            unsafe {
                let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if !handle.is_null() {
                    let mut counters: ProcessMemoryCounters = std::mem::zeroed();
                    counters.cb = std::mem::size_of::<ProcessMemoryCounters>() as u32;
                    if K32GetProcessMemoryInfo(handle, &mut counters, counters.cb) != 0 {
                        mem_bytes = counters.WorkingSetSize as u64;
                    }

                    let mut creation: FILETIME = std::mem::zeroed();
                    let mut exit: FILETIME = std::mem::zeroed();
                    let mut kernel: FILETIME = std::mem::zeroed();
                    let mut user: FILETIME = std::mem::zeroed();
                    if GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user)
                        != 0
                    {
                        let total_100ns =
                            filetime_to_u64(kernel).saturating_add(filetime_to_u64(user));
                        if let Some(old) = prev.get(&pid) {
                            let elapsed_secs =
                                now.saturating_duration_since(old.captured_at).as_secs_f64();
                            if elapsed_secs > 0.05 && total_100ns >= old.kernel_plus_user_100ns {
                                let cpu_secs = (total_100ns - old.kernel_plus_user_100ns) as f64
                                    / 10_000_000.0;
                                let pct =
                                    (cpu_secs / (elapsed_secs * cores) * 100.0).clamp(0.0, 100.0);
                                cpu_tenths = (pct * 10.0).round() as u64;
                            }
                        }
                        next_samples.insert(
                            pid,
                            CpuSample {
                                kernel_plus_user_100ns: total_100ns,
                                captured_at: now,
                            },
                        );
                    }
                    CloseHandle(handle);
                }
            }

            total_cpu_tenths = total_cpu_tenths.saturating_add(cpu_tenths);
            total_memory_bytes = total_memory_bytes.saturating_add(mem_bytes);
            processes.push(PetOverlayProcessMetric {
                pid: pid as u64,
                name: names
                    .get(&pid)
                    .cloned()
                    .unwrap_or_else(|| format!("pid-{pid}")),
                cpu_tenths,
                memory_bytes: mem_bytes,
            });
        }

        *prev = next_samples;
        processes.sort_by(|a, b| b.memory_bytes.cmp(&a.memory_bytes));
        let process_count = processes.len() as u64;
        PetOverlayPerfSnapshot {
            total_cpu_tenths: total_cpu_tenths.min(1000),
            total_memory_bytes,
            process_count,
            processes,
        }
    }
}

fn overlay_url(app: &AppHandle) -> WebviewUrl {
    if cfg!(debug_assertions) {
        if let Some(dev_url) = app.config().build.dev_url.as_ref() {
            if let Ok(joined) = dev_url.join("overlay.html") {
                return WebviewUrl::External(joined);
            }
        }
    }
    WebviewUrl::App(PathBuf::from("overlay.html"))
}

pub fn set_enabled_for_generation(
    app: &AppHandle,
    enabled: bool,
    generation: u64,
) -> Result<(), String> {
    let runtime = app
        .try_state::<OverlayRuntime>()
        .ok_or("桌面浮窗运行时未就绪。")?;
    let mut owner = runtime
        .owner_generation
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if generation < *owner {
        return Ok(());
    }
    *owner = generation;
    set_enabled_locked(app, &runtime, enabled)
}

pub fn disable_if_owner(app: &AppHandle, generation: u64) -> Result<(), String> {
    let Some(runtime) = app.try_state::<OverlayRuntime>() else {
        return Ok(());
    };
    let owner = runtime
        .owner_generation
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if *owner != generation {
        return Ok(());
    }
    set_enabled_locked(app, &runtime, false)
}

fn set_enabled_locked(
    app: &AppHandle,
    runtime: &OverlayRuntime,
    enabled: bool,
) -> Result<(), String> {
    if !enabled {
        if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
            window
                .destroy()
                .map_err(|error| format!("无法关闭桌面浮窗：{error}"))?;
        }
        runtime.teardown_watcher();
        let _ = app.emit(
            "moon://pet-overlay-state",
            serde_json::json!({ "open": false }),
        );
        return Ok(());
    }

    if app.get_webview_window(OVERLAY_LABEL).is_some() {
        let _ = app.emit(
            "moon://pet-overlay-state",
            serde_json::json!({ "open": true }),
        );
        return Ok(());
    }

    let mut builder = WebviewWindowBuilder::new(app, OVERLAY_LABEL, overlay_url(app))
        .title("Moon 桌面浮窗")
        .inner_size(INITIAL_WIDTH, INITIAL_HEIGHT)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .data_directory(runtime.webview_dir.clone());

    if let Ok(Some(monitor)) = app.primary_monitor() {
        let scale = monitor.scale_factor();
        let work = monitor.work_area();
        let work_right = (work.position.x + work.size.width as i32) as f64 / scale;
        let work_top = work.position.y as f64 / scale;
        let x = (work_right - INITIAL_WIDTH - 20.0).max(0.0);
        let y = (work_top + 72.0).max(0.0);
        builder = builder.position(x, y);
    }

    let window = builder
        .build()
        .map_err(|error| format!("无法创建桌面浮窗：{error}"))?;

    prepare_overlay_window(&window);
    if let Err(error) = runtime.watch_fullscreen(window.clone()) {
        let _ = window.destroy();
        return Err(error);
    }

    let app_handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            let _ = app_handle.emit(
                "moon://pet-overlay-state",
                serde_json::json!({ "open": false }),
            );
        }
    });

    let _ = app.emit(
        "moon://pet-overlay-state",
        serde_json::json!({ "open": true }),
    );
    Ok(())
}

pub async fn configure_plugin(app: AppHandle, enabled: Option<bool>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let backend = app.state::<crate::models::ModelBackend>();
        let timeout = Duration::from_secs(60);
        let plugins = backend.internal("pluginList", serde_json::json!({}), timeout)?;
        let plugin = plugins
            .as_array()
            .and_then(|items| items.iter().find(|item| item["id"] == "resource-monitor"))
            .ok_or("找不到桌面浮窗插件。")?;
        let current = plugin["enabled"]
            .as_bool()
            .ok_or("无法确认桌面浮窗插件状态。")?;
        let target = enabled.unwrap_or(!current);
        if current == target {
            return Ok(());
        }
        let result = backend.internal(
            "pluginConfigure",
            serde_json::json!({
                "id": "resource-monitor", "revision": plugin["revision"],
                "configuration": plugin["configuration"], "enabled": target,
            }),
            timeout,
        )?;
        if target && result["state"] != "active" {
            return Err(result["error"]
                .as_str()
                .unwrap_or("浮窗插件未就绪。")
                .to_owned());
        }
        Ok(())
    })
    .await
    .map_err(|_| "浮窗插件配置任务中断。")?
}

#[tauri::command]
pub async fn pet_overlay_get_perf(
    runtime: tauri::State<'_, OverlayRuntime>,
) -> Result<PetOverlayPerfSnapshot, String> {
    let snapshot = runtime.collect_perf();
    let mut last = runtime
        .last_perf_log
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if last.is_none_or(|at| at.elapsed() >= Duration::from_secs(15)) {
        *last = Some(Instant::now());
        drop(last);
        crate::diagnostics::log_overlay_perf(&snapshot);
    }
    Ok(snapshot)
}

#[tauri::command]
pub fn pet_overlay_action(
    backend: tauri::State<'_, crate::models::ModelBackend>,
    input: PetOverlayActionInput,
) -> Result<(), String> {
    let payload = serde_json::json!({
        "operation": "$petOverlayAction",
        "action": input.action,
        "source": input.source,
        "copyMode": input.copy_mode,
        "sessionId": input.session_id,
    });
    backend.send_host_notification(&payload)
}

#[tauri::command]
pub fn pet_overlay_show_main(app: AppHandle) -> Result<(), String> {
    crate::window_lifecycle::show_main(&app)
}

#[tauri::command]
pub async fn pet_overlay_close(app: AppHandle) -> Result<(), String> {
    configure_plugin(app, Some(false)).await
}

#[tauri::command]
pub fn pet_overlay_set_region(
    window: tauri::WebviewWindow,
    input: PetOverlayRegionInput,
) -> Result<(), String> {
    let full = input.full.unwrap_or(false);
    if !full && (input.rectangles.is_empty() || input.rectangles.len() > 16) {
        return Err("浮窗区域数量无效".into());
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::Graphics::Gdi::{
            CombineRgn, CreateRectRgn, DeleteObject, RGN_OR, SetWindowRgn,
        };
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
        unsafe {
            if full {
                if SetWindowRgn(hwnd, std::ptr::null_mut(), 1) == 0 {
                    return Err("无法重置浮窗区域".into());
                }
            } else {
                let region = CreateRectRgn(0, 0, 0, 0);
                if region.is_null() {
                    return Err("无法创建浮窗区域".into());
                }
                for r in input.rectangles {
                    let valid = r.left < r.right
                        && r.top < r.bottom
                        && [r.left, r.top, r.right, r.bottom]
                            .iter()
                            .all(|v| *v <= 65536);
                    if !valid {
                        DeleteObject(region);
                        return Err("浮窗区域坐标无效".into());
                    }
                    let part =
                        CreateRectRgn(r.left as i32, r.top as i32, r.right as i32, r.bottom as i32);
                    if part.is_null() {
                        DeleteObject(region);
                        return Err("无法创建浮窗区域".into());
                    }
                    let merged = CombineRgn(region, region, part, RGN_OR);
                    DeleteObject(part);
                    if merged == 0 {
                        DeleteObject(region);
                        return Err("无法合并浮窗区域".into());
                    }
                }
                // Windows owns region after a successful call.
                if SetWindowRgn(hwnd, region, 1) == 0 {
                    DeleteObject(region);
                    return Err("无法更新浮窗区域".into());
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = window;

    Ok(())
}

#[tauri::command]
pub fn pet_overlay_set_avoid_fullscreen(
    runtime: tauri::State<'_, OverlayRuntime>,
    input: PetOverlayAvoidFullscreenInput,
) -> Result<(), String> {
    runtime
        .avoid_fullscreen
        .store(input.enabled, Ordering::Relaxed);
    runtime.send_visibility_event(OverlayEvent::AvoidFullscreen(input.enabled));
    Ok(())
}

#[tauri::command]
pub fn pet_overlay_ready(runtime: tauri::State<'_, OverlayRuntime>) -> Result<(), String> {
    runtime.send_visibility_event(OverlayEvent::Ready);
    Ok(())
}

#[tauri::command]
pub fn pet_overlay_get_power_state() -> Result<PetOverlayPowerState, String> {
    #[cfg(windows)]
    {
        #[repr(C)]
        #[allow(non_snake_case)]
        struct SystemPowerStatus {
            ACLineStatus: u8,
            BatteryFlag: u8,
            BatteryLifePercent: u8,
            SystemStatusFlag: u8,
            BatteryLifeTime: u32,
            BatteryFullLifeTime: u32,
        }
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetSystemPowerStatus(lpSystemPowerStatus: *mut SystemPowerStatus) -> i32;
        }
        unsafe {
            let mut status: SystemPowerStatus = std::mem::zeroed();
            if GetSystemPowerStatus(&mut status) == 0 {
                return Ok(PetOverlayPowerState {
                    on_ac: true,
                    known: false,
                });
            }
            let (on_ac, known) = match status.ACLineStatus {
                0 => (false, true),
                1 => (true, true),
                _ => (true, false),
            };
            Ok(PetOverlayPowerState { on_ac, known })
        }
    }
    #[cfg(not(windows))]
    {
        Ok(PetOverlayPowerState {
            on_ac: true,
            known: false,
        })
    }
}

#[cfg(windows)]
fn prepare_overlay_window(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::{
        Graphics::Gdi::{CreateRectRgn, DeleteObject, SetWindowRgn},
        UI::WindowsAndMessaging::{
            GWL_EXSTYLE, GetWindowLongPtrW, SetWindowLongPtrW, WS_EX_APPWINDOW, WS_EX_NOACTIVATE,
            WS_EX_TOOLWINDOW,
        },
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0;
    unsafe {
        let mut ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as usize;
        ex &= !(WS_EX_APPWINDOW as usize);
        ex |= (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) as usize;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex as isize);

        // 首帧前收紧 Region 为 1x1，避免 WebView 出画前整窗黑底闪屏
        let rgn = CreateRectRgn(0, 0, 1, 1);
        if !rgn.is_null() && SetWindowRgn(hwnd, rgn, 1) == 0 {
            DeleteObject(rgn);
        }
    }
    clear_win10_aero_blur(window);
}

#[cfg(not(windows))]
fn prepare_overlay_window(_window: &tauri::WebviewWindow) {}

#[cfg(windows)]
fn show_window_no_activate(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SW_SHOWNOACTIVATE, ShowWindow};
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            ShowWindow(hwnd.0, SW_SHOWNOACTIVATE);
        }
    } else {
        let _ = window.show();
    }
}

#[cfg(not(windows))]
fn show_window_no_activate(window: &tauri::WebviewWindow) {
    let _ = window.show();
}

#[cfg(windows)]
fn clear_win10_aero_blur(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::Foundation::HWND;

    #[repr(C)]
    struct OsVersionInfoW {
        dw_os_version_info_size: u32,
        dw_major_version: u32,
        dw_minor_version: u32,
        dw_build_number: u32,
        dw_platform_id: u32,
        sz_csd_version: [u16; 128],
    }

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }

    #[repr(C)]
    struct WindowCompositionAttribData {
        attrib: u32,
        pv_data: *mut core::ffi::c_void,
        cb_data: usize,
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn RtlGetVersion(lpVersionInformation: *mut OsVersionInfoW) -> i32;
    }

    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
    type SetComposition = unsafe extern "system" fn(HWND, *mut WindowCompositionAttribData) -> i32;

    let Ok(hwnd) = window.hwnd() else { return };
    unsafe {
        let mut info: OsVersionInfoW = std::mem::zeroed();
        info.dw_os_version_info_size = std::mem::size_of::<OsVersionInfoW>() as u32;
        if RtlGetVersion(&mut info) == 0 && info.dw_build_number >= 22621 {
            return;
        }
        let mut policy = AccentPolicy {
            accent_state: 0, // ACCENT_DISABLED
            accent_flags: 0,
            gradient_color: 0,
            animation_id: 0,
        };
        let mut data = WindowCompositionAttribData {
            attrib: 19, // WCA_ACCENT_POLICY
            pv_data: (&mut policy as *mut AccentPolicy).cast(),
            cb_data: std::mem::size_of::<AccentPolicy>(),
        };
        let user32 = GetModuleHandleA(c"user32.dll".as_ptr().cast());
        if !user32.is_null() {
            if let Some(proc) =
                GetProcAddress(user32, c"SetWindowCompositionAttribute".as_ptr().cast())
            {
                let set_composition: SetComposition = std::mem::transmute(proc);
                set_composition(hwnd.0, &mut data);
            }
        }
    }
}

#[cfg(not(windows))]
fn clear_win10_aero_blur(_window: &tauri::WebviewWindow) {}

#[cfg(windows)]
fn is_other_app_fullscreen(self_pid: u32) -> bool {
    use windows_sys::Win32::{
        Foundation::{HWND, RECT},
        Graphics::Gdi::{
            GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
        },
        UI::WindowsAndMessaging::{
            GWL_STYLE, GetClassNameW, GetDesktopWindow, GetForegroundWindow, GetShellWindow,
            GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
            WS_CAPTION,
        },
    };

    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: HWND,
            dwAttribute: u32,
            pvAttribute: *mut core::ffi::c_void,
            cbAttribute: u32,
        ) -> i32;
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHQueryUserNotificationState(pquns: *mut i32) -> i32;
    }

    const SHELL_CLASSES: &[&str] = &[
        "Progman",
        "WorkerW",
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
        "Windows.UI.Core.CoreWindow",
        "MultitaskingViewFrame",
        "ForegroundStaging",
        "XamlExplorerHostIslandWindow",
        "CabinetWClass",
        "ExploreWClass",
    ];

    unsafe {
        let mut quns: i32 = 0;
        let has_quns = SHQueryUserNotificationState(&mut quns) == 0;
        // 3 = QUNS_RUNNING_D3D_FULL_SCREEN, 4 = QUNS_PRESENTATION_MODE
        if has_quns && (quns == 3 || quns == 4) {
            return true;
        }

        let fg = GetForegroundWindow();
        if fg.is_null() || fg == GetDesktopWindow() || fg == GetShellWindow() {
            return false;
        }
        if IsWindowVisible(fg) == 0 || IsIconic(fg) != 0 {
            return false;
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(fg, &mut pid);
        if pid == 0 || pid == self_pid {
            return false;
        }

        let mut cloaked: u32 = 0;
        if DwmGetWindowAttribute(
            fg,
            14, // DWMWA_CLOAKED
            (&mut cloaked as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
        ) == 0
            && cloaked != 0
        {
            return false;
        }

        let mut cls_buf = [0u16; 128];
        let cls_len = GetClassNameW(fg, cls_buf.as_mut_ptr(), cls_buf.len() as i32);
        if cls_len > 0 {
            let cls = String::from_utf16_lossy(&cls_buf[..cls_len as usize]);
            if SHELL_CLASSES.contains(&cls.as_str()) {
                return false;
            }
        }

        let mut rect: RECT = std::mem::zeroed();
        if GetWindowRect(fg, &mut rect) == 0 {
            return false;
        }
        let mon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
        if mon.is_null() {
            return false;
        }
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(mon, &mut info) == 0 {
            return false;
        }
        let m = info.rcMonitor;
        let covers = rect.left <= m.left
            && rect.top <= m.top
            && rect.right >= m.right
            && rect.bottom >= m.bottom;
        if !covers {
            return false;
        }
        // 2 = QUNS_BUSY；无标题栏且铺满屏幕的窗口也视为全屏应用
        let style = GetWindowLongPtrW(fg, GWL_STYLE) as u32;
        let borderless = (style & WS_CAPTION) == 0;
        (has_quns && quns == 2) || borderless
    }
}

#[cfg(not(windows))]
fn is_other_app_fullscreen(_self_pid: u32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn teardown_watcher_notifies_and_clears_cached_samples() {
        let runtime = OverlayRuntime::new(PathBuf::from("webview-test"));
        let (tx, rx) = mpsc::channel();
        *runtime.visibility_events.lock().unwrap() = Some(tx);
        runtime.samples.lock().unwrap().insert(
            42,
            CpuSample {
                kernel_plus_user_100ns: 100,
                captured_at: Instant::now(),
            },
        );
        *runtime.last_perf_log.lock().unwrap() = Some(Instant::now());

        runtime.teardown_watcher();

        assert!(matches!(rx.try_recv(), Ok(OverlayEvent::Destroyed)));
        assert!(runtime.visibility_events.lock().unwrap().is_none());
        assert!(runtime.samples.lock().unwrap().is_empty());
        assert!(runtime.last_perf_log.lock().unwrap().is_none());
    }

    #[test]
    fn fullscreen_hysteresis_requires_confirmation_and_restores_after_delay() {
        let mut h = FullscreenHysteresis::default();
        let t0 = Instant::now();
        assert!(matches!(h.step(true, t0), FullscreenDecision::None));
        assert!(matches!(
            h.step(true, t0 + Duration::from_millis(500)),
            FullscreenDecision::Hide
        ));
        h.commit_hide();
        assert!(matches!(
            h.step(false, t0 + Duration::from_millis(600)),
            FullscreenDecision::None
        ));
        assert!(matches!(
            h.step(false, t0 + Duration::from_millis(1100)),
            FullscreenDecision::Restore
        ));
    }
}
