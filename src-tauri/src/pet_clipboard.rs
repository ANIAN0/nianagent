use serde::Serialize;
use std::{
    ffi::c_void,
    ptr,
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::{Emitter, Manager, WebviewWindow};
use windows::{
    ApplicationModel::DataTransfer::{
        Clipboard, ClipboardHistoryItemsResultStatus, StandardDataFormats,
    },
    Foundation::EventHandler,
    Win32::System::WinRT::{RO_INIT_SINGLETHREADED, RoInitialize, RoUninitialize},
};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HWND, LPARAM, LRESULT, WPARAM},
    System::{DataExchange::*, Memory::*},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{WM_CLIPBOARDUPDATE, WM_NCDESTROY},
    },
};

const EVENT: &str = "moon://clipboard-invalidated";
const TEXT: u32 = 13;
const MAX_TEXT: usize = 16_384;
const EXCLUDE: &str = "ExcludeClipboardContentFromMonitorProcessing";
const ALLOW_HISTORY: &str = "CanIncludeInClipboardHistory";
const SUBCLASS: usize = 1;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    id: String,
    text: String,
}

enum Listener {
    System { changed: i64, enabled: i64 },
    Local,
}

#[derive(Default)]
struct State {
    listener: Option<Listener>,
    sequence: u32,
    epoch: u64,
}

static STATE: Mutex<State> = Mutex::new(State {
    listener: None,
    sequence: 0,
    epoch: 0,
});
static ACTIVE: AtomicU64 = AtomicU64::new(0);
static TRANSLATION_COPY: Mutex<()> = Mutex::new(());

fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

struct Runtime;
impl Runtime {
    fn open() -> Result<Self, String> {
        unsafe { RoInitialize(RO_INIT_SINGLETHREADED) }.map_err(|error| error.to_string())?;
        Ok(Self)
    }
}
impl Drop for Runtime {
    fn drop(&mut self) {
        unsafe { RoUninitialize() }
    }
}

// Synthetic Ctrl+C cannot attach an exclusion marker to a different app's
// write. Use it only when neither history provider can observe the write.
pub fn translation_copy() -> Result<MutexGuard<'static, ()>, String> {
    let guard = TRANSLATION_COPY.lock().unwrap_or_else(|e| e.into_inner());
    if ACTIVE.load(Ordering::Acquire) != 0 || !matches!(Clipboard::IsHistoryEnabled(), Ok(false)) {
        return Err("此应用未提供可直接读取的选区。为避免写入剪贴板历史，请在支持读取选区的应用中使用划词翻译。".into());
    }
    Ok(guard)
}

fn register(name: &str) -> u32 {
    let wide: Vec<u16> = name.encode_utf16().chain(Some(0)).collect();
    unsafe { RegisterClipboardFormatW(wide.as_ptr()) }
}

struct OpenClipboardGuard;
impl OpenClipboardGuard {
    fn open(hwnd: HWND) -> Option<Self> {
        (unsafe { OpenClipboard(hwnd) } != 0).then(|| Self)
    }
}
impl Drop for OpenClipboardGuard {
    fn drop(&mut self) {
        unsafe { CloseClipboard() };
    }
}

fn read_block<T: Copy>(
    format: u32,
    maximum: usize,
    read: impl FnOnce(&[T]) -> Option<String>,
) -> Option<String> {
    let handle = unsafe { GetClipboardData(format) };
    if handle.is_null() {
        return None;
    }
    let length = unsafe { GlobalSize(handle) } / size_of::<T>();
    let raw = unsafe { GlobalLock(handle) }.cast::<T>();
    if raw.is_null() {
        return None;
    }
    let result = read(unsafe { std::slice::from_raw_parts(raw, length.min(maximum)) });
    unsafe {
        GlobalUnlock(handle);
    }
    result
}

fn excluded() -> bool {
    let exclude = register(EXCLUDE);
    let allow = register(ALLOW_HISTORY);
    if exclude == 0 || allow == 0 || unsafe { IsClipboardFormatAvailable(exclude) } != 0 {
        return true;
    }
    if unsafe { IsClipboardFormatAvailable(allow) } == 0 {
        return false;
    }
    read_block::<u32>(allow, 1, |data| {
        (data.first() == Some(&1)).then(String::new)
    })
    .is_none()
}

fn capture(window: &WebviewWindow, hwnd: HWND) {
    if ACTIVE.load(Ordering::Acquire) == 0 {
        return;
    }
    let Ok(_translation) = TRANSLATION_COPY.try_lock() else {
        return;
    };
    let Some(_clipboard) = OpenClipboardGuard::open(hwnd) else {
        return;
    };
    let sequence = unsafe { GetClipboardSequenceNumber() };
    {
        let mut state = state();
        if !matches!(state.listener, Some(Listener::Local)) || sequence == state.sequence {
            return;
        }
        state.sequence = sequence;
    }
    if excluded() || unsafe { IsClipboardFormatAvailable(TEXT) } == 0 {
        return;
    }
    let text = read_block::<u16>(TEXT, MAX_TEXT + 1, |data| {
        let end = data.iter().position(|&value| value == 0)?;
        String::from_utf16(&data[..end]).ok()
    });
    drop(_clipboard);
    let Some(text) = text.filter(|text| !text.trim().is_empty()) else {
        return;
    };
    if !is_watching() {
        return;
    }
    let backend = window.state::<crate::models::ModelBackend>();
    let _ = backend.send_host_notification(&serde_json::json!({
        "operation": "$petOverlayClipboard", "text": text,
    }));
}

unsafe extern "system" fn window_messages(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    context: usize,
) -> LRESULT {
    if message == WM_CLIPBOARDUPDATE {
        capture(unsafe { &*(context as *const WebviewWindow) }, hwnd);
    } else if message == WM_NCDESTROY {
        let window = unsafe { Box::from_raw(context as *mut WebviewWindow) };
        stop_on_ui(&window, Some(hwnd));
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

// The boxed window is owned by the installed subclass till unregister or WM_NCDESTROY.
unsafe fn detach_local(hwnd: HWND) {
    unsafe {
        RemoveClipboardFormatListener(hwnd);
        let mut context = 0;
        if windows_sys::Win32::UI::Shell::GetWindowSubclass(
            hwnd,
            Some(window_messages),
            SUBCLASS,
            &mut context,
        ) != 0
            && RemoveWindowSubclass(hwnd, Some(window_messages), SUBCLASS) != 0
        {
            drop(Box::from_raw(context as *mut WebviewWindow));
        }
    }
}

fn stop_on_ui(window: &WebviewWindow, destroying: Option<HWND>) {
    ACTIVE.store(0, Ordering::Release);
    let listener = state().listener.take();
    match listener {
        Some(Listener::System { changed, enabled }) => {
            let _ = Clipboard::RemoveHistoryChanged(changed);
            let _ = Clipboard::RemoveHistoryEnabledChanged(enabled);
        }
        Some(Listener::Local) => {
            if let Some(hwnd) = destroying {
                // WM_NCDESTROY owns the context itself.
                unsafe {
                    RemoveClipboardFormatListener(hwnd);
                    RemoveWindowSubclass(hwnd, Some(window_messages), SUBCLASS);
                }
            } else if let Ok(hwnd) = window.hwnd() {
                unsafe { detach_local(hwnd.0.cast()) };
            }
        }
        None => (),
    }
}

pub fn is_watching() -> bool {
    ACTIVE.load(Ordering::Acquire) != 0
}

pub fn stop(window: &WebviewWindow) {
    ACTIVE.store(0, Ordering::Release);
    let panel = window.clone();
    let _ = window.run_on_main_thread(move || {
        stop_on_ui(&panel, None);
    });
}

fn local_listener(window: &WebviewWindow) -> Result<Listener, String> {
    let hwnd = window.hwnd().map_err(|error| error.to_string())?.0.cast();
    let context = Box::into_raw(Box::new(window.clone()));
    if unsafe { SetWindowSubclass(hwnd, Some(window_messages), SUBCLASS, context as usize) } == 0 {
        unsafe {
            drop(Box::from_raw(context));
        }
        return Err("无法初始化本地剪贴板窗口。".into());
    }
    if unsafe { AddClipboardFormatListener(hwnd) } == 0 {
        unsafe {
            detach_local(hwnd);
        }
        return Err("无法启用本地剪贴板监听。".into());
    }
    state().sequence = unsafe { GetClipboardSequenceNumber() };
    Ok(Listener::Local)
}

fn system_listener(window: &WebviewWindow, epoch: u64) -> windows::core::Result<Listener> {
    let panel = window.clone();
    let changed = Clipboard::HistoryChanged(&EventHandler::new(move |_, _| {
        if ACTIVE.load(Ordering::Acquire) == epoch {
            let _ = panel.emit_to(panel.label(), EVENT, ());
        }
        Ok(())
    }))?;
    let panel = window.clone();
    match Clipboard::HistoryEnabledChanged(&EventHandler::new(move |_, _| {
        if ACTIVE.load(Ordering::Acquire) == epoch {
            let _ = panel.emit_to(panel.label(), EVENT, ());
        }
        Ok(())
    })) {
        Ok(enabled) => Ok(Listener::System { changed, enabled }),
        Err(error) => {
            let _ = Clipboard::RemoveHistoryChanged(changed);
            Err(error)
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    source: &'static str,
    history_enabled: Option<bool>,
    epoch: u64,
}

#[tauri::command]
pub async fn pet_clipboard_watch(
    window: WebviewWindow,
    source: Option<String>,
) -> Result<Status, String> {
    let panel = window.clone();
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let result = (|| {
                stop_on_ui(&panel, None);
                let Some(source) = source else {
                    return Ok(Status {
                        source: "off",
                        history_enabled: None,
                        epoch: 0,
                    });
                };
                if !panel.is_visible().unwrap_or(false) {
                    return Err("浮窗面板已隐藏。".into());
                }
                let _translation = TRANSLATION_COPY
                    .try_lock()
                    .map_err(|_| "划词操作正在完成，请重试。")?;
                let epoch = {
                    let mut state = state();
                    state.epoch += 1;
                    state.epoch
                };
                let history_enabled = Clipboard::IsHistoryEnabled().ok();
                let system = if source == "system" && history_enabled == Some(true) {
                    system_listener(&panel, epoch).ok()
                } else {
                    None
                };
                let (source, listener) = match system {
                    Some(listener) => ("system", listener),
                    None => ("local", local_listener(&panel)?),
                };
                state().listener = Some(listener);
                ACTIVE.store(epoch, Ordering::Release);
                Ok(Status {
                    source,
                    history_enabled,
                    epoch,
                })
            })();
            let _ = send.send(result);
        })
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || receive.recv())
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?
}

// WinRT Clipboard requires a single-threaded apartment. Tauri's blocking
// pool may already belong to the MTA, so each on-demand request owns its STA.
async fn on_clipboard_sta<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let thread = std::thread::Builder::new()
        .name("moon-clipboard-sta".into())
        .spawn(move || {
            let _apartment = Runtime::open()?;
            task()
        })
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        thread.join().map_err(|_| "剪贴板任务中断。".to_owned())?
    })
    .await
    .map_err(|error| error.to_string())?
}

fn require_watch(epoch: u64) -> Result<(), String> {
    if epoch == 0 || ACTIVE.load(Ordering::Acquire) != epoch {
        return Err("剪贴板页签已关闭。".into());
    }
    Ok(())
}

fn system_list(epoch: u64, limit: usize) -> Result<Vec<Entry>, String> {
    require_watch(epoch)?;
    let to_error = |error: windows::core::Error| error.to_string();
    let history = Clipboard::GetHistoryItemsAsync()
        .map_err(to_error)?
        .join()
        .map_err(to_error)?;
    if history.Status().map_err(to_error)? != ClipboardHistoryItemsResultStatus::Success {
        return Err("Windows 剪贴板历史已关闭或拒绝访问。".into());
    }
    let format = StandardDataFormats::Text().map_err(to_error)?;
    let mut items: Vec<Entry> = Vec::new();
    for item in history.Items().map_err(to_error)? {
        require_watch(epoch)?;
        let Ok(content) = item.Content() else {
            continue;
        };
        if !content.Contains(&format).unwrap_or(false) {
            continue;
        }
        let Ok(operation) = content.GetTextAsync() else {
            continue;
        };
        let Ok(text) = operation.join() else {
            continue;
        };
        if text.len() > MAX_TEXT {
            continue;
        }
        let text = text.to_string();
        if !text.trim().is_empty()
            && !text.contains('\0')
            && !items.iter().any(|item| item.text == text)
        {
            items.push(Entry {
                id: item.Id().map_err(to_error)?.to_string(),
                text,
            });
            if items.len() >= limit {
                break;
            }
        }
    }
    require_watch(epoch)?;
    Ok(items)
}

#[tauri::command]
pub async fn pet_clipboard_list(epoch: u64) -> Result<Vec<Entry>, String> {
    require_watch(epoch)?;
    if !matches!(state().listener, Some(Listener::System { .. })) {
        return Err("系统剪贴板历史当前未启用。".into());
    }
    on_clipboard_sta(move || system_list(epoch, 25)).await
}

#[tauri::command]
pub async fn pet_clipboard_clear(window: WebviewWindow, epoch: u64) -> Result<(), String> {
    require_watch(epoch)?;
    if !matches!(state().listener, Some(Listener::System { .. })) {
        return Err("请先切换到系统剪贴板历史。".into());
    }
    on_clipboard_sta(move || {
        require_watch(epoch)?;
        if Clipboard::ClearHistory().map_err(|error| error.to_string())? {
            Ok(())
        } else {
            Err("Windows 未允许清空系统剪贴板历史。".into())
        }
    })
    .await?;
    let _ = window.emit_to(window.label(), EVENT, ());
    Ok(())
}

struct ClipboardBlock(*mut c_void);
impl ClipboardBlock {
    fn new<T: Copy>(data: &[T]) -> Result<Self, String> {
        let block = Self(unsafe { GlobalAlloc(GMEM_MOVEABLE, std::mem::size_of_val(data)) });
        if block.0.is_null() {
            return Err("无法分配剪贴板内存。".into());
        }
        let destination = unsafe { GlobalLock(block.0) }.cast::<T>();
        if destination.is_null() {
            return Err("无法写入剪贴板内存。".into());
        }
        unsafe {
            ptr::copy_nonoverlapping(data.as_ptr(), destination, data.len());
            GlobalUnlock(block.0);
        }
        Ok(block)
    }
    fn write(self, format: u32) -> Result<(), String> {
        if unsafe { SetClipboardData(format, self.0) }.is_null() {
            return Err("无法写入剪贴板格式。".into());
        }
        std::mem::forget(self);
        Ok(())
    }
}
impl Drop for ClipboardBlock {
    fn drop(&mut self) {
        unsafe {
            GlobalFree(self.0);
        }
    }
}

#[tauri::command]
pub fn pet_clipboard_copy(window: WebviewWindow, text: String) -> Result<(), String> {
    if window.label() != "main" && !window.is_visible().unwrap_or(false) {
        return Err("浮窗面板已隐藏。".into());
    }
    let _translation = TRANSLATION_COPY
        .try_lock()
        .map_err(|_| "划词操作正在完成，请重试。")?;
    if text.trim().is_empty() || text.contains('\0') || text.encode_utf16().count() > MAX_TEXT {
        return Err("文本为空或超出剪贴板长度限制。".into());
    }
    let exclude = register(EXCLUDE);
    let allow = register(ALLOW_HISTORY);
    if exclude == 0 || allow == 0 {
        return Err("无法设置剪贴板排除标记。".into());
    }
    let text = ClipboardBlock::new(&text.encode_utf16().chain(Some(0)).collect::<Vec<_>>())?;
    let excluded = ClipboardBlock::new(&[1_u32])?;
    let no_history = ClipboardBlock::new(&[0_u32])?;
    let hwnd = window.hwnd().map_err(|error| error.to_string())?.0.cast();
    let _clipboard = OpenClipboardGuard::open(hwnd).ok_or("剪贴板正忙，请重试。")?;
    if unsafe { EmptyClipboard() } == 0 {
        return Err("无法更新剪贴板。".into());
    }
    // Publish markers before text. If a marker fails the text is never published.
    excluded.write(exclude)?;
    no_history.write(allow)?;
    text.write(TEXT)
}
