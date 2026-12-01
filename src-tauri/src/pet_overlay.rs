use crate::desktop_contract_generated::{
    PetOverlayActionInput, PetOverlayAvoidFullscreenInput, PetOverlayPerfSnapshot,
    PetOverlayProcessMetric,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub const OVERLAY_LABEL: &str = "pet-overlay";
const INITIAL_WIDTH: f64 = 180.0;
const INITIAL_HEIGHT: f64 = 216.0;

struct CpuSample {
    kernel_plus_user_100ns: u64,
    captured_at: Instant,
}

pub struct OverlayRuntime {
    webview_dir: PathBuf,
    root_pid: u32,
    samples: Mutex<HashMap<u32, CpuSample>>,
    avoid_fullscreen: Arc<AtomicBool>,
    hidden_by_fullscreen: Arc<AtomicBool>,
}

impl OverlayRuntime {
    pub fn new(webview_dir: PathBuf) -> Self {
        Self {
            webview_dir,
            root_pid: std::process::id(),
            samples: Mutex::new(HashMap::new()),
            avoid_fullscreen: Arc::new(AtomicBool::new(true)),
            hidden_by_fullscreen: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn set_avoid_fullscreen(&self, app: &AppHandle, enabled: bool) {
        self.avoid_fullscreen.store(enabled, Ordering::Relaxed);
        if !enabled && self.hidden_by_fullscreen.swap(false, Ordering::Relaxed) {
            if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
                let _ = window.show();
            }
        }
    }

    fn watch_fullscreen(&self, window: tauri::WebviewWindow) -> Result<(), String> {
        let (stop, stopped) = std::sync::mpsc::channel();
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Destroyed) {
                let _ = stop.send(());
            }
        });
        self.hidden_by_fullscreen.store(false, Ordering::Relaxed);
        let avoid = self.avoid_fullscreen.clone();
        let hidden = self.hidden_by_fullscreen.clone();
        let self_pid = self.root_pid;
        std::thread::Builder::new()
            .name("moon-pet-fs-watch".into())
            .spawn(move || {
                while matches!(
                    stopped.recv_timeout(Duration::from_secs(2)),
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                ) {
                    if !avoid.load(Ordering::Relaxed) {
                        if hidden.swap(false, Ordering::Relaxed) {
                            let _ = window.show();
                        }
                        continue;
                    }
                    let fullscreen = is_other_app_fullscreen(self_pid);
                    if fullscreen && !hidden.load(Ordering::Relaxed) {
                        hidden.store(true, Ordering::Relaxed);
                        let _ = window.hide();
                    } else if !fullscreen && hidden.swap(false, Ordering::Relaxed) {
                        let _ = window.show();
                    }
                }
            })
            .map_err(|error| format!("无法启动全屏监听：{error}"))?;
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

pub fn set_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    if !enabled {
        if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
            window
                .destroy()
                .map_err(|error| format!("无法关闭桌面浮窗：{error}"))?;
        }
        let _ = app.emit(
            "moon://pet-overlay-state",
            serde_json::json!({ "open": false }),
        );
        return Ok(());
    }

    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        window
            .show()
            .map_err(|error| format!("无法显示桌面浮窗：{error}"))?;
        let _ = app.emit(
            "moon://pet-overlay-state",
            serde_json::json!({ "open": true }),
        );
        return Ok(());
    }

    let runtime = app
        .try_state::<OverlayRuntime>()
        .ok_or("桌面浮窗运行时未就绪。")?;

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
        .visible(true)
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

    runtime.watch_fullscreen(window.clone())?;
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
pub fn pet_overlay_get_perf(
    runtime: tauri::State<'_, OverlayRuntime>,
) -> Result<PetOverlayPerfSnapshot, String> {
    Ok(runtime.collect_perf())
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
    input: crate::desktop_contract_generated::PetOverlayRegionInput,
) -> Result<(), String> {
    if input.rectangles.is_empty() || input.rectangles.len() > 12 {
        return Err("浮窗区域数量无效".into());
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Graphics::Gdi::{
            CombineRgn, CreateRectRgn, DeleteObject, RGN_OR, SetWindowRgn,
        };
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
        unsafe {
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
    #[cfg(not(windows))]
    let _ = window;
    Ok(())
}

#[tauri::command]
pub fn pet_overlay_set_avoid_fullscreen(
    app: AppHandle,
    runtime: tauri::State<'_, OverlayRuntime>,
    input: PetOverlayAvoidFullscreenInput,
) -> Result<(), String> {
    runtime.set_avoid_fullscreen(&app, input.enabled);
    Ok(())
}

#[cfg(windows)]
fn is_other_app_fullscreen(self_pid: u32) -> bool {
    use windows_sys::Win32::{
        Foundation::RECT,
        Graphics::Gdi::{
            GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
        },
        UI::WindowsAndMessaging::{
            GetDesktopWindow, GetForegroundWindow, GetShellWindow, GetWindowRect,
            GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        },
    };
    unsafe {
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
        rect.left <= m.left && rect.top <= m.top && rect.right >= m.right && rect.bottom >= m.bottom
    }
}

#[cfg(not(windows))]
fn is_other_app_fullscreen(_self_pid: u32) -> bool {
    false
}
