use crate::desktop_contract_generated::{
    PetOverlayActionInput, PetOverlayPerfSnapshot, PetOverlayProcessMetric,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub const PANEL_LABEL: &str = "pet-overlay-panel";
pub const BUBBLE_LABEL: &str = "pet-overlay-bubble";
const PANEL_WIDTH: f64 = 384.0;
const PANEL_HEIGHT: f64 = 420.0;
const BUBBLE_WIDTH: f64 = 304.0;
const BUBBLE_HEIGHT: f64 = 126.0;

struct CpuSample {
    kernel_plus_user_100ns: u64,
    captured_at: Instant,
}

pub struct OverlayRuntime {
    webview_dir: PathBuf,
    root_pid: u32,
    samples: Mutex<HashMap<u32, CpuSample>>,
    last_perf_log: Mutex<Option<Instant>>,
    panel_focused: AtomicBool,
    owner_generation: Mutex<u64>,
    hide_sequence: AtomicU64,
    bubble_sequence: AtomicU64,
    last_bubble: Mutex<Option<serde_json::Value>>,
    pub(crate) typing_sentence: Mutex<Option<(u64, String)>>,
}

impl OverlayRuntime {
    pub fn new(webview_dir: PathBuf) -> Self {
        Self {
            webview_dir,
            root_pid: std::process::id(),
            samples: Mutex::new(HashMap::new()),
            last_perf_log: Mutex::new(None),
            panel_focused: AtomicBool::new(false),
            owner_generation: Mutex::new(0),
            hide_sequence: AtomicU64::new(0),
            bubble_sequence: AtomicU64::new(0),
            last_bubble: Mutex::new(None),
            typing_sentence: Mutex::new(None),
        }
    }

    fn reset_perf(&self) {
        self.samples
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        *self.last_perf_log.lock().unwrap_or_else(|e| e.into_inner()) = None;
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
        struct ProcessMemoryCountersEx {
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
            PrivateUsage: usize,
        }

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn K32GetProcessMemoryInfo(
                process: HANDLE,
                ppsmemcounters: *mut ProcessMemoryCountersEx,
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
                    let mut counters: ProcessMemoryCountersEx = std::mem::zeroed();
                    counters.cb = std::mem::size_of::<ProcessMemoryCountersEx>() as u32;
                    if K32GetProcessMemoryInfo(handle, &mut counters, counters.cb) != 0 {
                        mem_bytes = counters.PrivateUsage as u64;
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
    destroy_panel(app, &runtime)
}

fn destroy_panel(app: &AppHandle, runtime: &OverlayRuntime) -> Result<(), String> {
    runtime.hide_sequence.fetch_add(1, Ordering::AcqRel);
    runtime.bubble_sequence.fetch_add(1, Ordering::AcqRel);
    *runtime
        .last_bubble
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    #[cfg(windows)]
    crate::pet_typing::stop();
    let mut errors = Vec::new();
    if let Some(bubble) = app.get_webview_window(BUBBLE_LABEL) {
        if let Err(error) = bubble.destroy() {
            errors.push(format!("气泡关闭失败：{error}"));
        }
    }
    if let Err(error) = release_panel_view(app, runtime) {
        errors.push(error);
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("。"))
    }
}

fn release_panel_view(app: &AppHandle, runtime: &OverlayRuntime) -> Result<(), String> {
    if let Some(panel) = app.get_webview_window(PANEL_LABEL) {
        #[cfg(windows)]
        crate::pet_clipboard::stop(&panel);
        panel.destroy().map_err(|error| error.to_string())?;
    }
    runtime.reset_perf();
    Ok(())
}

pub fn control_panel(
    app: &AppHandle,
    command: &serde_json::Value,
    generation: u64,
) -> Result<(), String> {
    let runtime = app.state::<OverlayRuntime>();
    let mut owner = runtime
        .owner_generation
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if generation < *owner {
        return Err("桌面浮窗代次已经过期。".into());
    }
    if *owner != generation {
        if *owner != 0 {
            destroy_panel(app, &runtime)?;
        }
        *owner = generation;
    }
    let params = &command["params"];
    match command["action"].as_str() {
        Some("destroy") => destroy_panel(app, &runtime),
        #[cfg(windows)]
        Some("hotkeys.enable" | "hotkeys.disable") => {
            app.state::<crate::hotkeys::Hotkeys>().configure(
                crate::hotkeys::Group::Overlay,
                command["action"] == "hotkeys.enable",
                generation,
            )
        }
        Some("approvals.open") => {
            crate::desktop_inbox::navigate(app, "approvals", serde_json::Value::Null)
        }
        Some("browser.open") => {
            let url = params["url"].as_str().ok_or("缺少本机会话地址。")?;
            crate::models::open_local_url(url.to_owned())
        }
        Some("main.open") => {
            let route = params["route"].as_str().ok_or("缺少主窗口路由。")?;
            if !matches!(
                route,
                "pet-settings" | "pet-characters" | "main" | "plugin-page"
            ) {
                return Err("不支持此主窗口路由。".into());
            }
            if route == "main" {
                return crate::window_lifecycle::show_main(app);
            }
            let target = if route == "plugin-page" {
                params.clone()
            } else {
                serde_json::json!({"alias":route})
            };
            crate::desktop_inbox::navigate(app, "plugin", target)
        }
        Some("toggle") => toggle_panel(app, &runtime, params, generation),
        Some("bubble.update") => {
            runtime.bubble_sequence.fetch_add(1, Ordering::AcqRel);
            update_bubble(app, &runtime, params)
        }
        Some("bubble.hide") => hide_bubble(app, &runtime),
        #[cfg(windows)]
        Some("typing.enable") => crate::pet_typing::set_enabled(app, true),
        #[cfg(windows)]
        Some("typing.disable") => crate::pet_typing::set_enabled(app, false),
        #[cfg(not(windows))]
        Some("typing.enable" | "typing.disable") => Ok(()),
        _ => Err("未知的桌面浮窗操作。".into()),
    }
}

fn toggle_panel(
    app: &AppHandle,
    runtime: &OverlayRuntime,
    anchor: &serde_json::Value,
    generation: u64,
) -> Result<(), String> {
    let coordinate = |key| {
        anchor[key]
            .as_i64()
            .and_then(|value| i32::try_from(value).ok())
            .ok_or("面板锚点坐标无效。")
    };
    let x = coordinate("anchorX")?;
    let y = coordinate("anchorY")?;
    let side = anchor["dockSide"]
        .as_str()
        .filter(|side| matches!(*side, "left" | "right"))
        .ok_or("面板停靠方向无效。")?;
    let scale = anchor["monitorScale"]
        .as_f64()
        .filter(|scale| (0.5..=8.0).contains(scale))
        .ok_or("面板缩放比例无效。")?;
    if let Some(panel) = app.get_webview_window(PANEL_LABEL) {
        if panel.is_visible().unwrap_or(false) {
            return hide_panel(&panel, generation);
        }
    }
    let monitors = app
        .available_monitors()
        .map_err(|error| error.to_string())?;
    let monitor = monitors
        .iter()
        .find(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            x >= position.x
                && x < position.x.saturating_add(size.width as i32)
                && y >= position.y
                && y < position.y.saturating_add(size.height as i32)
        })
        .ok_or("面板锚点所在的显示器不可用。")?;
    let work = monitor.work_area();
    let width = ((PANEL_WIDTH * scale).round() as i32).min(work.size.width as i32);
    let height = ((PANEL_HEIGHT * scale).round() as i32).min(work.size.height as i32);
    let gap = (8.0 * scale).round() as i32;
    let left = if side == "left" {
        x + gap
    } else {
        x - gap - width
    };
    let left = left.clamp(
        work.position.x,
        work.position.x + work.size.width as i32 - width,
    );
    let top = (y - height / 2).clamp(
        work.position.y,
        work.position.y + work.size.height as i32 - height,
    );
    let panel = if let Some(panel) = app.get_webview_window(PANEL_LABEL) {
        panel
    } else {
        let panel = WebviewWindowBuilder::new(app, PANEL_LABEL, overlay_url(app))
            .title("Moon 桌面浮窗面板")
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .focused(false)
            .visible(false)
            .data_directory(runtime.webview_dir.clone())
            .build()
            .map_err(|error| error.to_string())?;
        #[cfg(target_os = "windows")]
        if let Ok(hwnd) = panel.hwnd() {
            use windows_sys::Win32::Graphics::Dwm::{
                DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute,
            };
            unsafe {
                DwmSetWindowAttribute(
                    hwnd.0.cast(),
                    DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                    (&DWMWCP_ROUND as *const i32).cast(),
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }
        let observed = panel.clone();
        panel.on_window_event(move |event| {
            if let WindowEvent::Focused(focused) = event {
                let runtime = observed.state::<OverlayRuntime>();
                let was_focused = runtime.panel_focused.swap(*focused, Ordering::AcqRel);
                #[cfg(windows)]
                if !focused && crate::pet_clipboard::is_watching() {
                    return;
                }
                if !focused && was_focused {
                    if let Err(error) = hide_panel(&observed, generation) {
                        log::warn!("面板自动隐藏失败：{error}");
                    }
                }
            }
        });
        panel
    };
    panel
        .set_position(tauri::PhysicalPosition::new(left, top))
        .map_err(|error| error.to_string())?;
    panel
        .set_size(tauri::PhysicalSize::new(width as u32, height as u32))
        .map_err(|error| error.to_string())?;
    runtime.hide_sequence.fetch_add(1, Ordering::AcqRel);
    runtime.panel_focused.store(false, Ordering::Release);
    panel.show().map_err(|error| error.to_string())?;
    panel.set_focus().map_err(|error| error.to_string())?;
    if panel.is_visible().unwrap_or(false) {
        panel
            .emit("moon://pet-panel-visible", true)
            .map_err(|error| error.to_string())?;
        let backend = app.state::<crate::models::ModelBackend>();
        backend.send_host_notification(&serde_json::json!({
            "operation": "$petOverlayAction", "action": "panelShown",
        }))?;
    }
    Ok(())
}

fn hide_panel(panel: &tauri::WebviewWindow, generation: u64) -> Result<(), String> {
    if !panel.is_visible().unwrap_or(false) {
        return Ok(());
    }
    #[cfg(windows)]
    crate::pet_clipboard::stop(panel);
    panel.hide().map_err(|error| error.to_string())?;
    let runtime = panel.state::<OverlayRuntime>();
    let sequence = runtime.hide_sequence.fetch_add(1, Ordering::AcqRel) + 1;
    let app = panel.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(120)).await;
        let runtime = app.state::<OverlayRuntime>();
        // control_panel serializes reopen, replacement and destruction under this lock.
        let owner = runtime
            .owner_generation
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if idle_panel_matches(
            generation,
            sequence,
            *owner,
            runtime.hide_sequence.load(Ordering::Acquire),
        ) && app
            .get_webview_window(PANEL_LABEL)
            .is_some_and(|panel| matches!(panel.is_visible(), Ok(false)))
        {
            if let Err(error) = release_panel_view(&app, &runtime) {
                log::warn!("闲置浮窗面板销毁失败：{error}");
            }
        }
    });
    if let Err(error) = panel.emit("moon://pet-panel-visible", false) {
        log::warn!("面板隐藏通知失败：{error}");
    }
    let backend = panel.state::<crate::models::ModelBackend>();
    backend.send_host_notification(&serde_json::json!({
        "operation": "$petOverlayAction", "action": "panelHidden",
    }))
}

fn idle_panel_matches(owner: u64, hide: u64, current_owner: u64, current_hide: u64) -> bool {
    owner == current_owner && hide == current_hide
}

#[cfg(test)]
mod panel_idle_tests {
    use super::idle_panel_matches;

    #[test]
    fn only_the_latest_hide_of_the_current_owner_expires() {
        assert!(!idle_panel_matches(3, 1, 3, 2)); // reopened
        assert!(!idle_panel_matches(3, 1, 3, 3)); // hidden again
        assert!(!idle_panel_matches(3, 3, 4, 3)); // new owner
        assert!(idle_panel_matches(4, 5, 4, 5));
    }
}

#[tauri::command]
pub async fn pet_panel_hide(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != PANEL_LABEL {
        return Err("该窗口不是桌面浮窗面板。".into());
    }
    let runtime = window.state::<OverlayRuntime>();
    let owner = runtime
        .owner_generation
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    hide_panel(&window, *owner)
}

// Match the frontend's findPluginByCapability selection order.
fn overlay_provider(plugins: &serde_json::Value) -> Option<&serde_json::Value> {
    let mut providers = plugins["plugins"].as_array()?.iter().filter(|plugin| {
        plugin["capabilities"]["backend"]
            .as_array()
            .is_some_and(|names| names.iter().any(|name| name == "desktop.petOverlay"))
    });
    providers
        .clone()
        .find(|plugin| plugin["state"] == "active")
        .or_else(|| providers.next())
}

#[tauri::command]
pub async fn pet_panel_library(
    window: tauri::WebviewWindow,
    operation: String,
    input: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if window.label() != PANEL_LABEL || !window.is_visible().unwrap_or(false) {
        return Err("浮窗面板已隐藏。".into());
    }
    if !matches!(
        operation.as_str(),
        "provider"
            | "prefsGet"
            | "clipboardLocalList"
            | "clipboardLocalClear"
            | "snippetList"
            | "snippetSave"
    ) {
        return Err("当前面板无法执行此操作。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let backend = window.state::<crate::models::ModelBackend>();
        let timeout = Duration::from_secs(10);
        let plugins = backend.internal("pluginList", serde_json::json!({}), timeout)?;
        let plugin = overlay_provider(&plugins)
            .filter(|item| item["state"] == "active")
            .ok_or("请先启用桌面浮窗插件。")?;
        if operation == "provider" {
            return Ok(serde_json::json!({
                "id": plugin["id"], "generation": plugin["generation"],
            }));
        }
        let result = backend.internal(
            "pluginCall",
            serde_json::json!({
                "id": plugin["id"], "operation": operation, "payload": input.to_string(),
                "generation": plugin["generation"], "webGeneration": plugin["webGeneration"],
            }),
            timeout,
        )?;
        let payload = result["payload"].as_str().ok_or("本地文本服务响应无效。")?;
        serde_json::from_str(payload).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

pub async fn configure_plugin(app: AppHandle, enabled: Option<bool>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let backend = app.state::<crate::models::ModelBackend>();
        let timeout = Duration::from_secs(60);
        let plugins = backend.internal("pluginList", serde_json::json!({}), timeout)?;
        let plugin = overlay_provider(&plugins).ok_or("找不到桌面浮窗插件。")?;
        let current = plugin["enabled"]
            .as_bool()
            .ok_or("无法确认桌面浮窗插件状态。")?;
        let target = enabled.unwrap_or(!current);
        if current == target {
            return Ok(());
        }
        let mut result = backend.internal(
            "pluginConfigure",
            serde_json::json!({
                "id": plugin["id"], "revision": plugin["revision"],
                "configuration": plugin["configuration"], "enabled": target,
            }),
            timeout,
        )?;
        if let Some(task_id) = result["taskId"].as_str().map(str::to_owned) {
            loop {
                std::thread::sleep(Duration::from_millis(750));
                let task = backend.internal(
                    "pluginPackageStatus",
                    serde_json::json!({ "id": plugin["id"] }),
                    timeout,
                )?;
                if task["taskId"] != task_id.as_str() {
                    return Err("浮窗构建任务已变化，请重新读取插件状态。".to_owned());
                }
                match task["phase"].as_str() {
                    Some("running" | "applying" | "cancelling") => continue,
                    Some("done") => {
                        result = task["plugin"].clone();
                        break;
                    }
                    _ => {
                        return Err(task["error"]
                            .as_str()
                            .unwrap_or("浮窗构建失败。")
                            .to_owned());
                    }
                }
            }
        }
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
    window: tauri::WebviewWindow,
    runtime: tauri::State<'_, OverlayRuntime>,
) -> Result<PetOverlayPerfSnapshot, String> {
    if window.label() == PANEL_LABEL && !window.is_visible().unwrap_or(false) {
        return Err("浮窗面板已隐藏。".into());
    }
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
    window: tauri::WebviewWindow,
    backend: tauri::State<'_, crate::models::ModelBackend>,
    input: PetOverlayActionInput,
) -> Result<(), String> {
    if window.label() == PANEL_LABEL && !window.is_visible().unwrap_or(false) {
        return Err("浮窗面板已隐藏。".into());
    }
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

#[cfg(windows)]
fn native_pet_bounds() -> Option<(i32, i32, i32, i32)> {
    use windows_sys::Win32::{
        Foundation::RECT,
        UI::WindowsAndMessaging::{FindWindowW, GetWindowRect},
    };
    let mut rect = RECT::default();
    unsafe {
        let hwnd = FindWindowW(
            windows_sys::core::w!("MoonPetOverlayV1"),
            windows_sys::core::w!("Moon 桌面浮窗"),
        );
        if hwnd.is_null()
            || GetWindowRect(hwnd, &mut rect) == 0
            || rect.right <= rect.left
            || rect.bottom <= rect.top
        {
            return None;
        }
    }
    Some((rect.left, rect.top, rect.right, rect.bottom))
}

fn update_bubble(
    app: &AppHandle,
    runtime: &OverlayRuntime,
    params: &serde_json::Value,
) -> Result<(), String> {
    let mut bubble_payload = params
        .get("bubble")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    if bubble_payload["kind"] == "typing" {
        let current = runtime
            .typing_sentence
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some((revision, text)) = current.as_ref() else {
            return hide_bubble(app, runtime);
        };
        if bubble_payload["revision"].as_u64() != Some(*revision) {
            return Ok(());
        }
        bubble_payload["text"] = text.clone().into();
    }
    if bubble_payload.is_null() {
        return hide_bubble(app, runtime);
    }
    let anchor = &params["anchor"];
    let x = anchor["anchorX"]
        .as_i64()
        .and_then(|value| i32::try_from(value).ok())
        .unwrap_or(0);
    let y = anchor["anchorY"]
        .as_i64()
        .and_then(|value| i32::try_from(value).ok())
        .unwrap_or(0);
    let height_hint = anchor["petHeight"]
        .as_i64()
        .and_then(|v| i32::try_from(v).ok());
    // Saved anchors can predate a drag, a DPI change, or the pet's initial placement.
    #[cfg(windows)]
    let bounds = native_pet_bounds();
    #[cfg(not(windows))]
    let bounds: Option<(i32, i32, i32, i32)> = None;
    let (x, y) = bounds.map_or((x, y), |(l, t, r, b)| (l + (r - l) / 2, t + (b - t) / 2));

    let monitors = app
        .available_monitors()
        .map_err(|error| error.to_string())?;
    let monitor = monitors
        .iter()
        .find(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            x >= position.x
                && x < position.x.saturating_add(size.width as i32)
                && y >= position.y
                && y < position.y.saturating_add(size.height as i32)
        })
        .or_else(|| monitors.first())
        .ok_or("气泡锚点所在的显示器不可用。")?;
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let width = ((BUBBLE_WIDTH * scale).round() as i32).min(work.size.width as i32);
    let height = ((BUBBLE_HEIGHT * scale).round() as i32).min(work.size.height as i32);
    let gap = (6.0 * scale).round() as i32;
    let left = (x - width / 2).clamp(
        work.position.x,
        work.position.x + work.size.width as i32 - width,
    );
    let half = height_hint.unwrap_or((110.0 * scale).round() as i32) / 2;
    let (_, pet_top, _, pet_bottom) = bounds.unwrap_or((x, y - half, x, y + half));
    let work_bottom = work.position.y + work.size.height as i32;
    let above_space = pet_top - work.position.y;
    let below_space = work_bottom - pet_bottom;
    let above = above_space >= height + gap || above_space >= below_space;
    let top = (if above {
        pet_top - height - gap
    } else {
        pet_bottom + gap
    })
    .clamp(work.position.y, work_bottom - height);
    bubble_payload["placement"] = (if above { "above" } else { "below" }).into();
    bubble_payload["anchorOffset"] = (f64::from(x - left) / scale).into();
    *runtime
        .last_bubble
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(bubble_payload.clone());

    let bubble = if let Some(existing) = app.get_webview_window(BUBBLE_LABEL) {
        existing
    } else {
        let created = WebviewWindowBuilder::new(app, BUBBLE_LABEL, overlay_url(app))
            .title("Moon 桌面浮窗气泡")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .focused(false)
            .visible(false)
            .data_directory(runtime.webview_dir.clone())
            .build()
            .map_err(|error| error.to_string())?;
        #[cfg(target_os = "windows")]
        if let Ok(hwnd) = created.hwnd() {
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                GWL_EXSTYLE, GetWindowLongPtrW, SetWindowLongPtrW, WS_EX_NOACTIVATE,
                WS_EX_TOOLWINDOW,
            };
            unsafe {
                let raw = hwnd.0.cast();
                let style = GetWindowLongPtrW(raw, GWL_EXSTYLE);
                SetWindowLongPtrW(
                    raw,
                    GWL_EXSTYLE,
                    style | (WS_EX_NOACTIVATE as isize) | (WS_EX_TOOLWINDOW as isize),
                );
            }
        }
        created
    };

    bubble
        .set_position(tauri::PhysicalPosition::new(left, top))
        .map_err(|error| error.to_string())?;
    bubble
        .set_size(tauri::PhysicalSize::new(width as u32, height as u32))
        .map_err(|error| error.to_string())?;
    bubble
        .emit_to(BUBBLE_LABEL, "moon://pet-bubble-update", &bubble_payload)
        .map_err(|e| e.to_string())?;

    #[cfg(target_os = "windows")]
    {
        if !bubble.is_visible().unwrap_or(false) {
            if let Ok(hwnd) = bubble.hwnd() {
                use windows_sys::Win32::UI::WindowsAndMessaging::{SW_SHOWNOACTIVATE, ShowWindow};
                unsafe {
                    ShowWindow(hwnd.0.cast(), SW_SHOWNOACTIVATE);
                }
            } else {
                bubble.show().map_err(|error| error.to_string())?;
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        if !bubble.is_visible().unwrap_or(false) {
            bubble.show().map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn hide_bubble(app: &AppHandle, runtime: &OverlayRuntime) -> Result<(), String> {
    *runtime
        .last_bubble
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    if let Some(bubble) = app.get_webview_window(BUBBLE_LABEL) {
        if let Err(error) = bubble.emit_to(
            BUBBLE_LABEL,
            "moon://pet-bubble-update",
            serde_json::Value::Null,
        ) {
            log::warn!("气泡状态通知失败：{error}");
        }
        if bubble.is_visible().unwrap_or(false) {
            bubble.hide().map_err(|error| error.to_string())?;
            let sequence = runtime.bubble_sequence.fetch_add(1, Ordering::AcqRel) + 1;
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(120)).await;
                let runtime = app.state::<OverlayRuntime>();
                let _owner = runtime
                    .owner_generation
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if runtime.bubble_sequence.load(Ordering::Acquire) == sequence {
                    if let Some(view) = app.get_webview_window(BUBBLE_LABEL) {
                        if matches!(view.is_visible(), Ok(false)) {
                            if let Err(error) = view.destroy() {
                                log::warn!("闲置气泡销毁失败：{error}");
                            }
                        }
                    }
                }
            });
        }
    }
    Ok(())
}

#[tauri::command]
pub fn pet_bubble_state(runtime: tauri::State<'_, OverlayRuntime>) -> Option<serde_json::Value> {
    runtime
        .last_bubble
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

#[tauri::command]
pub fn pet_bubble_action(
    window: tauri::WebviewWindow,
    backend: tauri::State<'_, crate::models::ModelBackend>,
    payload: serde_json::Value,
) -> Result<(), String> {
    if window.label() != BUBBLE_LABEL {
        return Err("该窗口不是桌面浮窗气泡。".into());
    }
    let mut body = match payload {
        serde_json::Value::Object(map) => map,
        _ => serde_json::Map::new(),
    };
    body.insert(
        "operation".into(),
        serde_json::Value::String("$petOverlayAction".into()),
    );
    backend.send_host_notification(&serde_json::Value::Object(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closing_the_panel_clears_cached_samples() {
        let runtime = OverlayRuntime::new(PathBuf::from("webview-test"));
        runtime.samples.lock().unwrap().insert(
            42,
            CpuSample {
                kernel_plus_user_100ns: 100,
                captured_at: Instant::now(),
            },
        );
        *runtime.last_perf_log.lock().unwrap() = Some(Instant::now());

        runtime.reset_perf();

        assert!(runtime.samples.lock().unwrap().is_empty());
        assert!(runtime.last_perf_log.lock().unwrap().is_none());
    }
}
