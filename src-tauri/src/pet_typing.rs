use std::{
    ptr::null_mut,
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
    thread::{self, JoinHandle},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use windows::Win32::{
    System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
        CoUninitialize,
    },
    UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationTextPattern, TextPatternRangeEndpoint_Start,
        TextUnit_Line, UIA_TextPatternId,
    },
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, LPARAM, LRESULT, WPARAM},
    System::Threading::{
        GetCurrentThreadId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    },
    UI::{
        Input::KeyboardAndMouse::*,
        WindowsAndMessaging::{
            CallNextHookEx, GetMessageW, HHOOK, KBDLLHOOKSTRUCT, MSG, PostThreadMessageW,
            SetWindowsHookExW, UnhookWindowsHookEx, WH_KEYBOARD_LL, WM_KEYDOWN, WM_QUIT,
            WM_SYSKEYDOWN,
        },
    },
};

const MAX_SENTENCE_CHARS: usize = 96;
const SENSITIVE_PROCESSES: &[&str] = &[
    "keepass.exe",
    "keepassxc.exe",
    "1password.exe",
    "bitwarden.exe",
    "enpass.exe",
    "dashlane.exe",
    "lastpass.exe",
];

static ENABLED: AtomicBool = AtomicBool::new(false);
static KEY_SEQ: AtomicU64 = AtomicU64::new(0);
static LAST_WAS_ENTER: AtomicBool = AtomicBool::new(false);
static HOOK_THREAD_ID: AtomicU32 = AtomicU32::new(0);

struct TypingHandles {
    hook_thread: Option<JoinHandle<()>>,
    reader_thread: Option<JoinHandle<()>>,
}

static HANDLES: OnceLock<Mutex<TypingHandles>> = OnceLock::new();

fn handles() -> &'static Mutex<TypingHandles> {
    HANDLES.get_or_init(|| {
        Mutex::new(TypingHandles {
            hook_thread: None,
            reader_thread: None,
        })
    })
}

fn is_ignored_vk(vk: u32) -> bool {
    matches!(
        vk as u16,
        VK_SHIFT
            | VK_LSHIFT
            | VK_RSHIFT
            | VK_CONTROL
            | VK_LCONTROL
            | VK_RCONTROL
            | VK_MENU
            | VK_LMENU
            | VK_RMENU
            | VK_LWIN
            | VK_RWIN
            | VK_CAPITAL
            | VK_NUMLOCK
            | VK_SCROLL
            | VK_ESCAPE
            | VK_TAB
            | VK_PRINT
            | VK_SNAPSHOT
            | VK_PAUSE
            | VK_INSERT
            | VK_HOME
            | VK_END
            | VK_PRIOR
            | VK_NEXT
            | VK_LEFT
            | VK_RIGHT
            | VK_UP
            | VK_DOWN
            | VK_F1..=VK_F24
    )
}

unsafe extern "system" fn low_level_keyboard_proc(
    code: i32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if code >= 0 && ENABLED.load(Ordering::Relaxed) {
        let msg = wparam as u32;
        if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
            let kb = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
            if !is_ignored_vk(kb.vkCode) {
                LAST_WAS_ENTER.store(kb.vkCode as u16 == VK_RETURN, Ordering::Relaxed);
                KEY_SEQ.fetch_add(1, Ordering::Release);
            }
        }
    }
    unsafe { CallNextHookEx(null_mut(), code, wparam, lparam) }
}

pub fn set_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let mut guard = handles().lock().unwrap_or_else(|e| e.into_inner());
    if enabled {
        if ENABLED.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        let app_handle = app.clone();
        let hook_thread = thread::Builder::new()
            .name("moon-pet-typing-hook".into())
            .spawn(move || run_hook_loop())
            .map_err(|error| error.to_string())?;
        let reader_thread = thread::Builder::new()
            .name("moon-pet-typing-uia".into())
            .spawn(move || run_uia_loop(app_handle))
            .map_err(|error| error.to_string())?;
        guard.hook_thread = Some(hook_thread);
        guard.reader_thread = Some(reader_thread);
        Ok(())
    } else {
        ENABLED.store(false, Ordering::Release);
        let tid = HOOK_THREAD_ID.swap(0, Ordering::AcqRel);
        if tid != 0 {
            unsafe {
                PostThreadMessageW(tid, WM_QUIT, 0, 0);
            }
        }
        if let Some(h) = guard.hook_thread.take() {
            let _ = h.join();
        }
        if let Some(h) = guard.reader_thread.take() {
            let _ = h.join();
        }
        Ok(())
    }
}

pub fn stop() {
    let mut guard = handles().lock().unwrap_or_else(|e| e.into_inner());
    ENABLED.store(false, Ordering::Release);
    let tid = HOOK_THREAD_ID.swap(0, Ordering::AcqRel);
    if tid != 0 {
        unsafe {
            PostThreadMessageW(tid, WM_QUIT, 0, 0);
        }
    }
    if let Some(h) = guard.hook_thread.take() {
        let _ = h.join();
    }
    if let Some(h) = guard.reader_thread.take() {
        let _ = h.join();
    }
}

fn run_hook_loop() {
    unsafe {
        HOOK_THREAD_ID.store(GetCurrentThreadId(), Ordering::Release);
        let hook: HHOOK =
            SetWindowsHookExW(WH_KEYBOARD_LL, Some(low_level_keyboard_proc), null_mut(), 0);
        if hook.is_null() {
            HOOK_THREAD_ID.store(0, Ordering::Release);
            return;
        }
        let mut msg: MSG = std::mem::zeroed();
        while ENABLED.load(Ordering::Acquire) && GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {}
        UnhookWindowsHookEx(hook);
        HOOK_THREAD_ID.store(0, Ordering::Release);
    }
}

fn process_name_for_pid(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buffer = [0u16; 520];
        let mut len = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut len) != 0;
        CloseHandle(handle);
        if !ok || len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buffer[..len as usize]);
        full.rsplit(['\\', '/'])
            .next()
            .map(|s| s.to_ascii_lowercase())
    }
}

fn extract_current_sentence(raw: &str) -> String {
    let trimmed = raw.trim_end_matches(['\r', '\n']);
    if trimmed.trim().is_empty() {
        return String::new();
    }
    let last_line = trimmed
        .rsplit(['\n', '\r'])
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .trim();
    if last_line.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = last_line.chars().collect();
    if chars.len() <= MAX_SENTENCE_CHARS {
        return last_line.to_string();
    }
    // Prefer the latest sentence boundary if available
    let tail_start = chars.len().saturating_sub(MAX_SENTENCE_CHARS);
    for idx in (tail_start..chars.len().saturating_sub(4)).rev() {
        if matches!(chars[idx], '。' | '！' | '？' | '.' | '!' | '?') {
            let candidate: String = chars[idx + 1..].iter().collect();
            let candidate = candidate.trim();
            if !candidate.is_empty() {
                return candidate.to_string();
            }
        }
    }
    let tail: String = chars[tail_start..].iter().collect();
    format!("…{}", tail.trim_start())
}

fn read_focused_sentence(automation: &IUIAutomation) -> Option<String> {
    unsafe {
        let element = automation.GetFocusedElement().ok()?;
        if element.CurrentIsPassword().ok()?.as_bool() {
            return None;
        }
        let process = process_name_for_pid(element.CurrentProcessId().ok()? as u32)?;
        if SENSITIVE_PROCESSES.contains(&process.as_str()) {
            return None;
        }
        // Strategy 1: UIA TextPattern (Chromium, VS Code, Electron, Edge, RichEdit, etc.)
        if let Ok(pattern) =
            element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
        {
            if let Ok(ranges) = pattern.GetSelection() {
                if ranges.Length().unwrap_or(0) > 0 {
                    if let Ok(range) = ranges.GetElement(0) {
                        if let Ok(cloned) = range.Clone() {
                            let _ = cloned.MoveEndpointByUnit(
                                TextPatternRangeEndpoint_Start,
                                TextUnit_Line,
                                -1,
                            );
                            if let Ok(bstr) = cloned.GetText(512) {
                                let sentence = extract_current_sentence(&bstr.to_string());
                                if !sentence.is_empty() {
                                    return Some(sentence);
                                }
                            }
                        }
                    }
                }
            }
        }
        None
    }
}

fn run_uia_loop(app: AppHandle) {
    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return;
        }
    }
    let automation: Option<IUIAutomation> =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok() };
    let Some(automation) = automation else {
        unsafe { CoUninitialize() };
        return;
    };

    let mut seen_seq = KEY_SEQ.load(Ordering::Acquire);
    let runtime = app.state::<crate::pet_overlay::OverlayRuntime>();

    while ENABLED.load(Ordering::Acquire) {
        thread::sleep(Duration::from_millis(45));
        let seq = KEY_SEQ.load(Ordering::Acquire);
        if seq == seen_seq {
            continue;
        }
        // Brief debounce so IME composition commits cleanly
        thread::sleep(Duration::from_millis(65));
        seen_seq = KEY_SEQ.load(Ordering::Acquire);
        let committed = LAST_WAS_ENTER.swap(false, Ordering::Relaxed);

        let sentence = read_focused_sentence(&automation);
        if !ENABLED.load(Ordering::Acquire) {
            break;
        }
        let visible = sentence.is_some();
        *runtime
            .typing_sentence
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = sentence.map(|text| (seen_seq, text));
        let backend = app.state::<crate::models::ModelBackend>();
        let _ = backend.send_host_notification(&serde_json::json!({
            "operation": "$petOverlayTyping",
            "revision": seen_seq,
            "visible": visible,
            "committed": committed,
        }));
    }

    *runtime
        .typing_sentence
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
    unsafe {
        CoUninitialize();
    }
}
