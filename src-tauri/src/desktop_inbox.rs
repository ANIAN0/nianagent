use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

struct Item {
    id: String,
    kind: String,
    data: Value,
    created: Instant,
    notified: bool,
    #[cfg(windows)]
    toast: Option<windows::UI::Notifications::ToastNotification>,
}
impl Item {
    fn new(kind: &str, data: Value) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            kind: kind.into(),
            data,
            created: Instant::now(),
            notified: false,
            #[cfg(windows)]
            toast: None,
        }
    }
}
#[derive(Default)]
pub struct Inbox {
    items: Mutex<VecDeque<Item>>,
}

fn signal(app: &AppHandle) {
    if let Err(err) = app.emit_to("main", "moon://desktop-pending", ()) {
        log::warn!("桌面请求将等待主窗口恢复：{err}");
    }
}

pub fn shortcut_issue(app: &AppHandle) {
    let inbox = app.state::<Inbox>();
    let mut queue = inbox.items.lock().unwrap_or_else(|e| e.into_inner());
    if !queue.iter().any(|i| i.kind == "shortcut") {
        queue.push_back(Item::new("shortcut", Value::Null));
    }
    drop(queue);
    signal(app);
}

pub fn navigate(app: &AppHandle, kind: &str, data: Value) -> Result<(), String> {
    crate::window_lifecycle::show_main(app)?;
    let inbox = app.state::<Inbox>();
    let mut queue = inbox.items.lock().unwrap_or_else(|e| e.into_inner());
    // Only the latest unaccepted request for each view is useful.
    queue.retain(|i| i.kind != kind);
    let request = Item::new(kind, data);
    let id = request.id.clone();
    queue.push_back(request);
    drop(queue);
    signal(app);
    // Retry only the wake-up signal. Accepted navigation is never reinserted.
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        for delay in [350, 1200, 3000] {
            tokio::time::sleep(Duration::from_millis(delay)).await;
            if !handle
                .state::<Inbox>()
                .items
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .iter()
                .any(|i| i.id == id)
            {
                return;
            }
            signal(&handle);
        }
    });
    Ok(())
}

#[tauri::command]
pub fn pet_overlay_approvals(app: AppHandle) -> Result<(), String> {
    navigate(&app, "approvals", Value::Null)
}

pub fn notice(app: &AppHandle, event: &Value) -> bool {
    if event["type"] != "plugin-event" || event["event"] != "desktop.notification" {
        return false;
    }
    let data = &event["payload"];
    let inbox = app.state::<Inbox>();
    let mut queue = inbox.items.lock().unwrap_or_else(|e| e.into_inner());
    let mut removed = None;
    if let Some(pos) = queue.iter().position(|i| {
        i.kind == "notice"
            && i.data["pluginId"] == event["pluginId"]
            && i.data["payload"]["pageId"] == data["pageId"]
            && i.data["payload"]["target"] == data["target"]
    }) {
        let old = &queue[pos].data;
        if old["generation"] == event["generation"]
            && old["webGeneration"] == event["webGeneration"]
        {
            let prior = old["payload"]["revision"].as_u64();
            if prior > data["revision"].as_u64()
                || (prior == data["revision"].as_u64() && data["resolved"] != true)
            {
                return true;
            }
        }
        removed = queue.remove(pos);
    }
    let mut evicted = None;
    let mut notify = None;
    if removed.is_none() && data["resolved"] == true {
        return true;
    }
    if data["resolved"] != true && data["message"].as_str().is_some_and(|m| !m.is_empty()) {
        // Restored batches arrive newest first. Never displace a live reminder
        // with a backlog item, or count pending navigation against this limit.
        if queue.iter().filter(|i| i.kind == "notice").count() >= 128 {
            if data["restored"] == true {
                return true;
            }
            let victim = queue
                .iter()
                .rposition(|i| i.kind == "notice" && i.data["payload"]["restored"] == true)
                .or_else(|| queue.iter().position(|i| i.kind == "notice"));
            evicted = victim.and_then(|pos| queue.remove(pos));
            log::warn!("桌面提醒达到上限，请在工作台查看待处理记录");
        }
        let item = Item::new("notice", event.clone());
        if data["restored"] != true {
            notify = Some(item.id.clone());
        }
        if data["restored"] == true {
            queue.push_back(item);
        } else {
            // Fresh notifications should not wait behind a restored backlog.
            let pos = queue
                .iter()
                .position(|i| i.kind == "notice" && i.data["payload"]["restored"] == true)
                .unwrap_or(queue.len());
            queue.insert(pos, item);
        }
    }
    drop(queue);
    for item in [removed, evicted].into_iter().flatten() {
        withdraw(app, item);
    }
    signal(app);
    if let Some(id) = notify {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = desktop_notify(handle, id).await {
                log::warn!("系统通知不可用，已保留应用内提醒：{error}");
            }
        });
    }
    true
}

#[tauri::command]
pub fn desktop_pending(inbox: tauri::State<'_, Inbox>) -> Vec<Value> {
    let mut queue = inbox.items.lock().unwrap_or_else(|e| e.into_inner());
    queue.retain(|i| i.kind == "notice" || i.created.elapsed() < Duration::from_secs(60));
    queue
        .iter()
        .map(|i| json!({"id":i.id,"kind":i.kind,"data":i.data,"notified":i.notified}))
        .collect()
}

#[tauri::command]
pub fn desktop_received(app: AppHandle, id: String) {
    let inbox = app.state::<Inbox>();
    let mut queue = inbox.items.lock().unwrap_or_else(|e| e.into_inner());
    let removed = queue
        .iter()
        .position(|i| i.id == id)
        .and_then(|pos| queue.remove(pos));
    drop(queue);
    if let Some(item) = removed {
        withdraw(&app, item);
    }
}

#[cfg(windows)]
fn winrt<T>(action: impl FnOnce() -> windows::core::Result<T>) -> Result<T, String> {
    use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize};
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|e| e.to_string())?;
    let result = action().map_err(|e| e.to_string());
    unsafe { RoUninitialize() };
    result
}
#[cfg(windows)]
fn notifier(app: &AppHandle) -> windows::core::Result<windows::UI::Notifications::ToastNotifier> {
    windows::UI::Notifications::ToastNotificationManager::CreateToastNotifierWithId(
        &windows::core::HSTRING::from(app.config().identifier.as_str()),
    )
}
pub fn shutdown(app: &AppHandle) {
    if let Some(inbox) = app.try_state::<Inbox>() {
        let items = std::mem::take(&mut *inbox.items.lock().unwrap_or_else(|e| e.into_inner()));
        for item in items {
            withdraw(app, item);
        }
    }
}
fn withdraw(_app: &AppHandle, _item: Item) {
    #[cfg(windows)]
    if let Some(toast) = _item.toast {
        let app = _app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(err) = winrt(|| notifier(&app)?.Hide(&toast)) {
                log::warn!("撤下系统提醒失败：{err}");
            }
        });
    }
}

async fn desktop_notify(app: AppHandle, id: String) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (app, id);
        Ok(())
    }
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || show_windows_notice(app, id))
            .await
            .map_err(|e| e.to_string())?
    }
}

#[cfg(windows)]
fn show_windows_notice(app: AppHandle, id: String) -> Result<(), String> {
    use windows::{
        Data::Xml::Dom::XmlDocument,
        Foundation::TypedEventHandler,
        UI::Notifications::{NotificationSetting, ToastNotification},
        core::HSTRING,
    };
    let inbox = app.state::<Inbox>();
    let message = {
        let mut queue = inbox.items.lock().unwrap_or_else(|e| e.into_inner());
        let Some(item) = queue
            .iter_mut()
            .find(|i| i.id == id && i.kind == "notice" && !i.notified)
        else {
            return Ok(());
        };
        item.notified = true;
        item.data["payload"]["message"]
            .as_str()
            .unwrap_or_default()
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    if app.get_webview_window("main").is_some_and(|win| {
        win.is_visible().unwrap_or(false)
            && !win.is_minimized().unwrap_or(false)
            && win.is_focused().unwrap_or(false)
    }) {
        return Ok(());
    }
    winrt(|| {
        let service = notifier(&app)?;
        if service.Setting()? != NotificationSetting::Enabled {
            return Ok(());
        }
        let doc = XmlDocument::new()?;
        doc.LoadXml(&HSTRING::from(format!(r#"<toast><visual><binding template="ToastGeneric"><text>Moon</text><text>{message}</text></binding></visual></toast>"#)))?;
        let toast = ToastNotification::CreateToastNotification(&doc)?;
        let target = id.clone();
        let handle = app.clone();
        toast.Activated(&TypedEventHandler::<
            ToastNotification,
            windows::core::IInspectable,
        >::new(move |_, _| {
            let app = handle.clone();
            let id = target.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(e) = navigate(&app, "view", json!(id)) {
                    log::warn!("恢复提醒失败：{e}");
                }
            });
            Ok(())
        }))?;
        service.Show(&toast)?;
        let mut queue = inbox.items.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(item) = queue.iter_mut().find(|i| i.id == id) {
            item.toast = Some(toast);
        } else {
            drop(queue);
            service.Hide(&toast)?;
        }
        Ok(())
    })
}
