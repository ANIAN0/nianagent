use serde_json::{Value, json};
use std::{
    io::Write,
    process::ChildStdin,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

pub type Picker = Arc<Mutex<Option<(String, &'static str, bool)>>>;
fn release(busy: &Picker, id: &str) -> bool {
    let mut guard = busy.lock().unwrap_or_else(|e| e.into_inner());
    if guard.as_ref().is_some_and(|(current, _, _)| current == id) {
        return guard.take().is_some_and(|(_, _, cancelled)| !cancelled);
    }
    false
}

// Tauri does not return a dialog handle. Never close an unrelated modal window.
#[cfg(windows)]
fn attention(app: &AppHandle, title: &str, cancel: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    let Some(main) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = main.hwnd() else { return };
    unsafe {
        let parent = hwnd.0.cast();
        let popup = GetLastActivePopup(parent);
        if popup.is_null() || popup == parent || GetWindow(popup, GW_OWNER) != parent {
            return;
        }
        let mut name = [0u16; 128];
        let mut class = [0u16; 32];
        let n = GetWindowTextW(popup, name.as_mut_ptr(), 128) as usize;
        let c = GetClassNameW(popup, class.as_mut_ptr(), 32) as usize;
        if String::from_utf16_lossy(&name[..n]) != title
            || String::from_utf16_lossy(&class[..c]) != "#32770"
        {
            return;
        }
        if !cancel || PostMessageW(popup, WM_CLOSE, 0, 0) == 0 {
            SetForegroundWindow(popup);
        }
    }
}
#[cfg(not(windows))]
fn attention(_: &AppHandle, _: &str, _: bool) {}

pub type SharedInput = Arc<Mutex<Option<ChildStdin>>>;

pub fn write_message(input: &SharedInput, value: &Value) -> Result<(), String> {
    let mut guard = input.lock().map_err(|_| "宿主输入通道锁异常。")?;
    let pipe = guard.as_mut().ok_or("宿主输入通道已关闭。")?;
    writeln!(pipe, "{value}").map_err(|_| "宿主请求发送失败。".into())
}

// 仅开放目录/附件选择这一条反向 RPC；Web 与原生共用后端身份与取消边界。
pub fn handle_request(app: Option<&AppHandle>, input: &SharedInput, busy: &Picker, value: &Value) {
    let Some(id) = value["id"].as_str().filter(|id| id.len() <= 128) else {
        return;
    };
    let reply_error = |message: &str| {
        let _ = write_message(
            input,
            &json!({"id":id,"operation":"$hostReply","error":message}),
        );
    };
    if value["capability"] == "cancelPicker" {
        let mut guard = busy.lock().unwrap_or_else(|e| e.into_inner());
        if let (Some(app), Some((current, title, cancelled))) = (app, guard.as_mut()) {
            if current.as_str() == id {
                *cancelled = true;
                attention(app, title, true);
            }
        }
        return;
    }
    let task_file = value["capability"] == "pickTaskFile";
    let task_folder = value["capability"] == "pickTaskFolder";
    let files = value["capability"] == "pickFiles";
    if !files && !task_file && !task_folder && value["capability"] != "pickDirectory" {
        reply_error("未知宿主能力。");
        return;
    }
    let Some(app) = app else {
        reply_error("系统文件或目录选择器需要桌面宿主。");
        return;
    };
    let title = if task_file {
        "选择任务文件"
    } else if task_folder {
        "选择任务目录"
    } else if files {
        "添加附件"
    } else {
        "添加工作区"
    };
    {
        let mut guard = busy.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, previous, _)) = guard.as_ref() {
            attention(app, previous, false);
            drop(guard);
            reply_error("已有文件或目录选择窗口，请先完成或取消。");
            return;
        }
        *guard = Some((id.to_owned(), title, false));
    }
    let id = id.to_owned();
    let input = input.clone();
    let busy = busy.clone();
    let mut dialog = app.dialog().file().set_title(title);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    if files {
        dialog.pick_files(move |result| {
            let value = match result {
                None => json!({"id":id,"operation":"$hostReply","result":null}),
                Some(paths) => {
                    let paths: Result<Vec<String>, _> = paths
                        .into_iter()
                        .map(|path| {
                            path.into_path()
                                .map(|path| path.to_string_lossy().into_owned())
                        })
                        .collect();
                    match paths {
                        Ok(paths) => json!({"id":id,"operation":"$hostReply","result":paths}),
                        Err(_) => {
                            json!({"id":id,"operation":"$hostReply","error":"文件路径无法读取。"})
                        }
                    }
                }
            };
            if !release(&busy, &id) {
                return;
            }
            let _ = write_message(&input, &value);
        });
        return;
    }
    let selected = move |result: Option<tauri_plugin_dialog::FilePath>| {
        let value = match result {
            None => json!({"id":id,"operation":"$hostReply","result":null}),
            Some(path) => match path.into_path() {
                Ok(path) => {
                    json!({"id":id,"operation":"$hostReply","result":path.to_string_lossy()})
                }
                Err(_) => {
                    json!({"id":id,"operation":"$hostReply","error": if task_file { "文件路径无法读取。" } else { "目录路径无法读取。" }})
                }
            },
        };
        // Clear before replying, so a subsequent explicit action may open again.
        if !release(&busy, &id) {
            return;
        }
        let _ = write_message(&input, &value);
    };
    if task_file {
        dialog.pick_file(selected);
    } else {
        dialog.pick_folder(selected);
    }
}
