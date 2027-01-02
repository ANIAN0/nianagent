use std::{
    collections::BTreeMap,
    path::PathBuf,
    ptr::null_mut,
    sync::mpsc::{self, Sender, SyncSender},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use windows_sys::Win32::{
    Foundation::GetLastError,
    System::Threading::GetCurrentThreadId,
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

const CHANGE: u32 = WM_APP + 80;

#[derive(Clone, Deserialize)]
struct Spec {
    id: String,
    label: String,
    default: Option<String>,
    input: Option<String>,
    owner: String,
    group: String,
    #[serde(skip)]
    generation: u64,
}

fn core_shortcuts() -> BTreeMap<usize, Spec> {
    [
        ("tasks.launcher", "快捷启动"),
        ("main.toggle", "显示 / 隐藏 Moon"),
    ]
    .into_iter()
    .enumerate()
    .map(|(index, (id, label))| {
        (
            index,
            Spec {
                id: id.into(),
                label: label.into(),
                group: "Moon".into(),
                default: None,
                input: None,
                owner: String::new(),
                generation: 0,
            },
        )
    })
    .collect()
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Chord(u32, u32);

impl Chord {
    fn parse(value: &str) -> Result<Self, String> {
        let mut parts: Vec<_> = value.split('+').collect();
        let key = parts.pop().unwrap_or_default();
        let mut modifiers = 0;
        for part in parts {
            let flag = match part {
                "Alt" => MOD_ALT,
                "Ctrl" => MOD_CONTROL,
                "Shift" => MOD_SHIFT,
                "Win" => MOD_WIN,
                _ => return Err("快捷键修饰键无效。".into()),
            };
            if modifiers & flag != 0 {
                return Err("快捷键修饰键重复。".into());
            }
            modifiers |= flag;
        }
        let function = key
            .strip_prefix('F')
            .and_then(|key| key.parse::<u32>().ok())
            .filter(|n| (1..=24).contains(n) && *n != 12);
        let vk = if let Some(n) = function {
            u32::from(VK_F1) + n - 1
        } else if modifiers == 0 {
            return Err("普通按键需搭配 Alt、Ctrl、Shift 或 Win。".into());
        } else {
            match key {
                "Space" => u32::from(VK_SPACE),
                "Enter" => u32::from(VK_RETURN),
                "Tab" => u32::from(VK_TAB),
                "Escape" => u32::from(VK_ESCAPE),
                "Backspace" => u32::from(VK_BACK),
                "Delete" => u32::from(VK_DELETE),
                "Up" => u32::from(VK_UP),
                "Down" => u32::from(VK_DOWN),
                "Left" => u32::from(VK_LEFT),
                "Right" => u32::from(VK_RIGHT),
                _ if key.len() == 1
                    && (key.as_bytes()[0].is_ascii_uppercase()
                        || key.as_bytes()[0].is_ascii_digit()) =>
                {
                    u32::from(key.as_bytes()[0])
                }
                _ => return Err("此按键不能设为全局快捷键。".into()),
            }
        };
        Ok(Self(modifiers, vk))
    }
}

#[derive(Default, Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Preferences {
    bindings: BTreeMap<String, Option<String>>,
}

impl Preferences {
    fn binding<'a>(&'a self, spec: &'a Spec) -> Option<&'a str> {
        self.bindings
            .get(&spec.id)
            .map_or(spec.default.as_deref(), |value| value.as_deref())
    }

    fn validate(&self, specs: &BTreeMap<usize, Spec>) -> Result<(), String> {
        let mut used = BTreeMap::new();
        for spec in specs.values() {
            if let Some(value) = self.binding(spec) {
                if let Some(other) = used.insert(Chord::parse(value)?, &spec.label) {
                    return Err(format!(
                        "「{other}」和「{}」不能同时使用 {value}，请更换快捷键。",
                        spec.label
                    ));
                }
            }
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shortcut {
    id: String,
    label: String,
    group: String,
    binding: Option<String>,
    default_binding: Option<String>,
    issue: Option<String>,
}

struct Registry {
    file: PathBuf,
    preferences: Preferences,
    load_issue: Option<String>,
    specs: BTreeMap<usize, Spec>,
    input_owner: Option<u64>,
    registered: BTreeMap<usize, Chord>,
    problems: BTreeMap<usize, String>,
    recording: Option<usize>,
    translation: crate::selection_translate::Listener,
    deliveries: BTreeMap<String, tauri::async_runtime::JoinHandle<()>>,
    app: AppHandle,
}

impl Registry {
    fn new(file: PathBuf, app: AppHandle) -> Self {
        let specs = core_shortcuts();
        let loaded: Result<Preferences, String> = match std::fs::read(&file) {
            Ok(bytes) => serde_json::from_slice::<Preferences>(&bytes)
                .map_err(|_| "快捷键配置无法读取。".into())
                .and_then(|value| {
                    value.validate(&specs)?;
                    Ok(value)
                }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(Preferences::default())
            }
            Err(_) => Err("快捷键配置无法读取。".into()),
        };
        let (preferences, load_issue) = match loaded {
            Ok(value) => (value, None),
            Err(issue) => {
                // Keep independently valid bindings, including deliberately disabled ones.
                let mut recovered = Preferences::default();
                let mut seen = BTreeMap::new();
                let raw = std::fs::read(&file)
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
                for spec in specs.values() {
                    if let Some(value) = raw
                        .as_ref()
                        .and_then(|v| v["bindings"].get(spec.id.as_str()))
                    {
                        if value.is_null() {
                            recovered.bindings.insert(spec.id.clone(), None);
                        } else if let Some(name) = value.as_str() {
                            if let Ok(chord) = Chord::parse(name) {
                                if seen.insert(chord, ()).is_none() {
                                    recovered
                                        .bindings
                                        .insert(spec.id.clone(), Some(name.into()));
                                } else {
                                    recovered.bindings.insert(spec.id.clone(), None);
                                }
                            }
                        }
                    }
                }
                for spec in specs.values() {
                    if !recovered.bindings.contains_key(&spec.id)
                        && spec
                            .default
                            .as_deref()
                            .and_then(|n| Chord::parse(n).ok())
                            .is_some_and(|chord| seen.insert(chord, ()).is_some())
                    {
                        recovered.bindings.insert(spec.id.clone(), None);
                    }
                }
                (
                    recovered,
                    Some(format!("{issue} 已尝试恢复有效设置，保存前将备份原文件。")),
                )
            }
        };
        let mut registry = Self {
            file,
            preferences,
            load_issue,
            app,
            specs,
            input_owner: None,
            registered: BTreeMap::new(),
            problems: BTreeMap::new(),
            recording: None,
            translation: crate::selection_translate::Listener::default(),
            deliveries: BTreeMap::new(),
        };
        registry.reconcile();
        registry
    }

    fn register(i: usize, chord: Chord, name: &str) -> Result<(), String> {
        if unsafe { RegisterHotKey(null_mut(), (i + 1) as i32, chord.0 | MOD_NOREPEAT, chord.1) }
            != 0
        {
            return Ok(());
        }
        let code = unsafe { GetLastError() };
        Err(if code == 1409 {
            format!("{name} 已被 Windows 或其他应用占用。")
        } else {
            format!("无法注册 {name}（Windows 错误 {code}）。")
        })
    }

    fn unregister(&mut self, i: usize) {
        if self.registered.remove(&i).is_some() {
            unsafe { UnregisterHotKey(null_mut(), (i + 1) as i32) };
        }
    }

    fn reconcile(&mut self) {
        for i in self.specs.keys().copied().collect::<Vec<_>>() {
            let spec = &self.specs[&i];
            let desired = self
                .recording
                .is_none()
                .then(|| self.preferences.binding(spec))
                .flatten();
            let parsed = desired.and_then(|value| Chord::parse(value).ok());
            let desired = desired.map(str::to_owned);
            if desired.is_none() {
                self.problems.remove(&i);
            }
            if self.registered.get(&i).copied() == parsed {
                continue;
            }
            self.unregister(i);
            if let Some((chord, name)) = parsed.zip(desired) {
                match Self::register(i, chord, &name) {
                    Ok(()) => {
                        self.problems.remove(&i);
                        self.registered.insert(i, chord);
                    }
                    Err(error) => {
                        if self.problems.get(&i) != Some(&error) {
                            crate::desktop_inbox::shortcut_issue(&self.app);
                        }
                        self.problems.insert(i, error);
                    }
                }
            }
        }
    }

    fn configure(
        &mut self,
        owner: String,
        specs: Vec<Spec>,
        generation: u64,
    ) -> Result<(), String> {
        if self
            .specs
            .values()
            .any(|spec| spec.owner == owner && spec.generation > generation)
        {
            return Ok(());
        }
        for spec in &specs {
            if self
                .specs
                .values()
                .any(|s| s.id == spec.id && s.owner != owner)
            {
                return Err(format!("快捷键标识已占用：{}", spec.id));
            }
            if let Some(value) = self.preferences.binding(spec) {
                Chord::parse(value)?;
            }
        }
        let removed: Vec<_> = self
            .specs
            .iter()
            .filter(|(_, s)| s.owner == owner)
            .map(|(&i, _)| i)
            .collect();
        for index in removed {
            self.unregister(index);
            self.problems.remove(&index);
            self.specs.remove(&index);
        }
        if specs.is_empty() {
            self.deliveries.remove(&owner);
        }
        let mut index = 2;
        for mut spec in specs {
            while self.specs.contains_key(&index) {
                index += 1;
            }
            spec.generation = generation;
            self.specs.insert(index, spec);
        }
        self.reconcile();
        Ok(())
    }

    fn input(&mut self, enabled: bool, generation: u64) -> Result<(), String> {
        if self.input_owner.is_some_and(|current| current > generation) {
            return Ok(());
        }
        self.translation
            .configure(enabled, enabled.then(|| self.app.clone()))?;
        self.input_owner = enabled.then_some(generation);
        Ok(())
    }

    fn stop_owner(&mut self, generation: u64) {
        let owners: std::collections::BTreeSet<_> = self
            .specs
            .values()
            .filter(|s| s.generation == generation && !s.owner.is_empty())
            .map(|s| s.owner.clone())
            .collect();
        for owner in owners {
            let _ = self.configure(owner, Vec::new(), generation);
        }
        if self.input_owner == Some(generation) {
            let _ = self.input(false, generation);
        }
    }

    fn recording(&mut self, enabled: bool) -> Result<(), String> {
        if let Some(timer) = self.recording.take() {
            unsafe { KillTimer(null_mut(), timer) };
        }
        if enabled {
            let timer = unsafe { SetTimer(null_mut(), 0, 12_000, None) };
            if timer == 0 {
                self.reconcile();
                return Err("无法开始快捷键录制。".into());
            }
            self.recording = Some(timer);
        }
        self.reconcile();
        Ok(())
    }

    fn update(&mut self, id: String, binding: Option<String>, reset: bool) -> Result<(), String> {
        let (&i, spec) = self
            .specs
            .iter()
            .find(|(_, spec)| spec.id == id)
            .ok_or("快捷键功能不存在。")?;
        let spec = spec.clone();
        let mut next = self.preferences.clone();
        if reset {
            next.bindings.remove(&id);
        } else {
            next.bindings.insert(id, binding);
        }
        next.validate(&self.specs)?;
        self.recording(false)?;
        let previous = self.preferences.binding(&spec);
        let proposed = next.binding(&spec);
        if previous != proposed || self.load_issue.is_some() {
            if self.load_issue.is_some() {
                if std::fs::read(&self.file)
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<Preferences>(&bytes).ok())
                    .is_some_and(|loaded| loaded.validate(&self.specs).is_ok())
                {
                    return Err(
                        "原配置现在可以读取，请重新打开 Moon 后再修改，避免覆盖有效快捷键。".into(),
                    );
                }
                let backup = self
                    .file
                    .with_extension(format!("{}.backup", uuid::Uuid::new_v4()));
                std::fs::copy(&self.file, backup)
                    .map_err(|_| "原快捷键文件无法备份，未覆盖。请检查文件权限后重新打开 Moon。")?;
            }
            self.unregister(i);
            let checked = if let Some(name) = proposed {
                let chord = Chord::parse(name)?;
                Self::register(i, chord, name).map(|()| self.registered.insert(i, chord))
            } else {
                Ok(None)
            };
            if let Err(error) = checked {
                self.reconcile();
                return Err(error);
            }
            if let Err(error) = crate::storage::atomic_json(&self.file, &next) {
                self.unregister(i);
                self.reconcile();
                return Err(error);
            }
            self.preferences = next;
            self.load_issue = None;
        }
        self.problems.remove(&i);
        self.reconcile();
        if let Some(error) = self.problems.get(&i) {
            return Err(error.clone());
        }
        Ok(())
    }

    fn list(&self) -> Vec<Shortcut> {
        self.specs
            .iter()
            .map(|(&i, spec)| Shortcut {
                id: spec.id.clone(),
                label: spec.label.clone(),
                group: spec.group.clone(),
                binding: self.preferences.binding(spec).map(str::to_owned),
                default_binding: spec.default.clone(),
                issue: self
                    .problems
                    .get(&i)
                    .cloned()
                    .or_else(|| self.load_issue.clone()),
            })
            .collect()
    }

    fn trigger(&mut self, i: usize, chord: Chord) {
        if self.registered.get(&i) != Some(&chord) {
            return;
        }
        let spec = self.specs[&i].clone();
        match spec.input.as_deref() {
            _ if spec.owner.is_empty() => {
                let app = self.app.clone();
                if let Err(error) = self.app.run_on_main_thread(move || {
                    if spec.id == "tasks.launcher" {
                        if let Err(e) = crate::desktop_inbox::navigate(
                            &app,
                            "launcher",
                            serde_json::Value::Null,
                        ) {
                            report_delivery(&app, e);
                        }
                        return;
                    }
                    let focused = app
                        .get_webview_window("main")
                        .is_some_and(|win| win.is_focused().unwrap_or(false));
                    if focused {
                        if let Some(win) = app.get_webview_window("main") {
                            if let Err(err) = win.hide() {
                                report_delivery(&app, err.to_string());
                            }
                        }
                    } else {
                        if let Err(err) = crate::window_lifecycle::show_main(&app) {
                            report_delivery(&app, err);
                        }
                    }
                }) {
                    report_delivery(&self.app, error.to_string());
                }
            }
            Some("capture") => self.translation.trigger_screenshot(),
            Some("selection") => self.translation.trigger(),
            _ => {
                let app = self.app.clone();
                let group = spec.owner.clone();
                let generation = spec.generation;
                let previous = self.deliveries.remove(&group);
                let next = tauri::async_runtime::spawn(async move {
                    if let Some(task) = previous {
                        let _ = task.await;
                    }
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        let payload = serde_json::json!({
                            "operation": "$desktopHotkey", "owner": spec.owner, "id": spec.id
                        });
                        if let Err(err) = app
                            .state::<crate::models::ModelBackend>()
                            .send_hotkey(generation, &payload)
                        {
                            report_delivery(&app, err);
                        }
                    })
                    .await;
                });
                self.deliveries.insert(group, next);
            }
        }
    }
}

fn report_delivery(app: &AppHandle, error: String) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    static LAST: std::sync::Mutex<Option<(String, std::time::Instant)>> =
        std::sync::Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if last
        .as_ref()
        .is_some_and(|(msg, at)| msg == &error && at.elapsed() < Duration::from_secs(4))
    {
        return;
    }
    *last = Some((error.clone(), std::time::Instant::now()));
    drop(last);
    app.dialog()
        .message(error)
        .title("Moon · 快捷键投递失败")
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}

impl Drop for Registry {
    fn drop(&mut self) {
        for i in self.registered.keys().copied().collect::<Vec<_>>() {
            self.unregister(i);
        }
    }
}

type Job = Box<dyn FnOnce(&mut Registry) + Send>;

pub struct Hotkeys {
    thread: u32,
    jobs: Sender<Job>,
}

impl Hotkeys {
    pub fn new(file: PathBuf, app: AppHandle) -> Result<Self, String> {
        let (jobs, queue) = mpsc::channel::<Job>();
        let (ready, wait) = mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("moon-global-hotkeys".into())
            .spawn(move || {
                let mut msg = MSG::default();
                unsafe { PeekMessageW(&mut msg, null_mut(), WM_USER, WM_USER, PM_NOREMOVE) };
                let mut registry = Registry::new(file, app);
                let _ = ready.send(unsafe { GetCurrentThreadId() });
                while unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } > 0 {
                    match msg.message {
                        CHANGE => {
                            for apply in queue.try_iter() {
                                apply(&mut registry);
                            }
                        }
                        WM_HOTKEY if msg.wParam > 0 => {
                            let value = msg.lParam as u32;
                            registry.trigger(
                                msg.wParam - 1,
                                Chord(
                                    value & (MOD_ALT | MOD_CONTROL | MOD_SHIFT | MOD_WIN),
                                    value >> 16,
                                ),
                            );
                        }
                        WM_TIMER if registry.recording == Some(msg.wParam) => {
                            let _ = registry.recording(false);
                        }
                        _ => {}
                    }
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            thread: wait.recv().map_err(|_| "快捷键中心未启动。")?,
            jobs,
        })
    }

    fn run<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Registry) -> T + Send + 'static,
    ) -> Result<T, String> {
        let (send, reply): (SyncSender<T>, _) = mpsc::sync_channel(1);
        use std::sync::{
            Arc,
            atomic::{AtomicU8, Ordering},
        };
        // The ticket belongs to this exact request. Never drain an expired write.
        let ticket = Arc::new(AtomicU8::new(0));
        let queued = ticket.clone();
        let deadline = std::time::Instant::now() + Duration::from_secs(4);
        self.jobs
            .send(Box::new(move |registry| {
                if std::time::Instant::now() >= deadline
                    || queued
                        .compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire)
                        .is_err()
                {
                    return;
                }
                let _ = send.send(f(registry));
            }))
            .map_err(|_| "快捷键中心已退出。")?;
        if unsafe { PostThreadMessageW(self.thread, CHANGE, 0, 0) } == 0 {
            if ticket
                .compare_exchange(0, 2, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                return Err("快捷键中心无法接收请求。".into());
            }
        }
        reply.recv_timeout(Duration::from_secs(4)).map_err(|_| {
            if ticket
                .compare_exchange(0, 2, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                "快捷键请求已失效，未执行。".to_owned()
            } else {
                "快捷键处理结果未确认，请重新读取。".to_owned()
            }
        })
    }

    pub fn configure(&self, value: &serde_json::Value, generation: u64) -> Result<(), String> {
        let owner = value["owner"]
            .as_str()
            .ok_or("缺少快捷键所属插件。")?
            .to_owned();
        let specs =
            serde_json::from_value(value["shortcuts"].clone()).map_err(|e| e.to_string())?;
        self.run(move |registry| registry.configure(owner, specs, generation))?
    }

    pub fn input(&self, enabled: bool, generation: u64) -> Result<(), String> {
        self.run(move |registry| registry.input(enabled, generation))?
    }

    pub fn deliver_translation_result(
        &self,
        id: u64,
        result: Result<crate::selection_translate::TranslationAnswer, String>,
    ) {
        let _ = self.run(move |registry| registry.translation.deliver_result(id, result));
    }

    pub fn stop_owner(&self, generation: u64) {
        if let Err(error) = self.run(move |registry| registry.stop_owner(generation)) {
            log::warn!("快捷键注销未确认：{error}");
        }
    }

    pub fn shutdown(&self) {
        unsafe { PostThreadMessageW(self.thread, WM_QUIT, 0, 0) };
    }
}

#[tauri::command]
pub async fn hotkeys_list(app: AppHandle) -> Result<Vec<Shortcut>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Hotkeys>().run(|r| {
            r.reconcile();
            r.list()
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn hotkeys_record(app: AppHandle, enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Hotkeys>().run(move |r| r.recording(enabled))?
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn hotkeys_set(
    app: AppHandle,
    id: String,
    binding: Option<String>,
    reset: bool,
) -> Result<Vec<Shortcut>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Hotkeys>().run(move |r| {
            r.update(id, binding, reset)?;
            Ok(r.list())
        })?
    })
    .await
    .map_err(|error| error.to_string())?
}
