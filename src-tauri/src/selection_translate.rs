#![deny(unreachable_patterns)]
use crate::translation_text::{self, wide};
use std::{
    ffi::c_void,
    ptr::{copy_nonoverlapping, null, null_mut},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
};
use tauri::{AppHandle, Manager};
use windows::Win32::System::Ole::{OleInitialize, OleUninitialize};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{
        Dwm::{
            DWMWA_BORDER_COLOR, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND, DwmSetWindowAttribute,
        },
        Gdi::*,
    },
    System::{
        DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData},
        LibraryLoader::GetModuleHandleW,
        Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock},
        Threading::GetCurrentThreadId,
    },
    UI::{Controls::WM_MOUSELEAVE, Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

const RESULT: u32 = WM_APP + 70;
const TRIGGER: u32 = WM_APP + 71;
const SCREENSHOT_TRIGGER: u32 = WM_APP + 72;
const COPY_DONE_TIMER: usize = 1;
const CF_UNICODETEXT_ID: u32 = 13;

#[derive(Default)]
pub struct Listener {
    worker: Option<(
        u32,
        thread::JoinHandle<()>,
        mpsc::Sender<(u64, Result<String, String>)>,
    )>,
}
impl Listener {
    pub fn trigger(&self) {
        if let Some((id, _, _)) = self.worker.as_ref() {
            unsafe { PostThreadMessageW(*id, TRIGGER, 0, 0) };
        }
    }

    pub fn trigger_screenshot(&self) {
        if let Some((id, _, _)) = self.worker.as_ref() {
            unsafe { PostThreadMessageW(*id, SCREENSHOT_TRIGGER, 0, 0) };
        }
    }

    pub fn deliver_result(&self, id: u64, result: Result<String, String>) {
        if let Some((thread_id, _, results)) = self.worker.as_ref()
            && results.send((id, result)).is_ok()
        {
            unsafe { PostThreadMessageW(*thread_id, RESULT, 0, 0) };
        }
    }

    pub fn configure(&mut self, enabled: bool, app: Option<AppHandle>) -> Result<(), String> {
        if enabled && self.worker.is_none() {
            let app = app.ok_or_else(|| "桌面宿主未就绪。".to_string())?;
            let (tx, rx) = mpsc::sync_channel(1);
            let (results, updates) = mpsc::channel::<(u64, Result<String, String>)>();
            let worker_results = results.clone();
            let worker = thread::Builder::new()
                .name("moon-selection".into())
                .spawn(move || run(tx, app, worker_results, updates))
                .map_err(|_| "无法创建快捷键线程。")?;
            let id = rx.recv().map_err(|_| "划词窗口初始化失败。")??;
            self.worker = Some((id, worker, results));
        } else if !enabled && let Some((id, worker, _)) = self.worker.take() {
            unsafe {
                PostThreadMessageW(id, WM_QUIT, 0, 0);
            }
            worker.join().map_err(|_| "快捷键线程退出异常。")?;
        }
        Ok(())
    }
}
impl Drop for Listener {
    fn drop(&mut self) {
        let _ = self.configure(false, None);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum HoverTarget {
    None,
    Copy,
    Close,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BodyTone {
    Normal,
    Muted,
    Error,
}

struct PopupState {
    edit: HWND,
    bg_brush: HBRUSH,
    title_font: HFONT,
    source_font: HFONT,
    body_font: HFONT,
    lang_label: String,
    source_text: String,
    body_text: String,
    body_tone: BodyTone,
    can_copy: bool,
    copied: bool,
    hover: HoverTarget,
    tracking: bool,
}

impl PopupState {
    fn header_height(hwnd: HWND) -> i32 {
        dpi_scale(hwnd, 38)
    }

    fn copy_rect(&self, hwnd: HWND, width: i32) -> RECT {
        let pad = dpi_scale(hwnd, 10);
        let size = dpi_scale(hwnd, 26);
        let top = (Self::header_height(hwnd) - size) / 2;
        let close_left = width - pad - size;
        let gap = dpi_scale(hwnd, 4);
        let left = close_left - gap - size;
        RECT {
            left,
            top,
            right: left + size,
            bottom: top + size,
        }
    }

    fn close_rect(&self, hwnd: HWND, width: i32) -> RECT {
        let pad = dpi_scale(hwnd, 10);
        let size = dpi_scale(hwnd, 26);
        let top = (Self::header_height(hwnd) - size) / 2;
        let left = width - pad - size;
        RECT {
            left,
            top,
            right: left + size,
            bottom: top + size,
        }
    }

    fn source_rect(&self, hwnd: HWND, width: i32) -> RECT {
        if self.source_text.is_empty() {
            return RECT::default();
        }
        let pad_x = dpi_scale(hwnd, 16);
        let pad_top = dpi_scale(hwnd, 10);
        let header_h = Self::header_height(hwnd);
        let max_h = dpi_scale(hwnd, 38);
        let mut r = RECT {
            left: pad_x,
            top: header_h + pad_top,
            right: (width - pad_x).max(pad_x + 1),
            bottom: header_h + pad_top + max_h,
        };
        unsafe {
            let hdc = GetDC(hwnd);
            if !hdc.is_null() {
                let prev = SelectObject(hdc, self.source_font as _);
                let mut calc = RECT {
                    left: 0,
                    top: 0,
                    right: r.right - r.left,
                    bottom: 0,
                };
                let wtext = wide(&self.source_text);
                DrawTextW(
                    hdc,
                    wtext.as_ptr(),
                    (wtext.len().saturating_sub(1)) as i32,
                    &mut calc,
                    DT_CALCRECT | DT_WORDBREAK | DT_NOPREFIX,
                );
                SelectObject(hdc, prev);
                ReleaseDC(hwnd, hdc);
                r.bottom = r.top + calc.bottom.clamp(dpi_scale(hwnd, 18), max_h);
            }
        }
        r
    }
}

fn pt_in_rect(r: &RECT, x: i32, y: i32) -> bool {
    x >= r.left && x < r.right && y >= r.top && y < r.bottom
}

fn rgb(r: u8, g: u8, b: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

fn copy_text_to_clipboard(owner: HWND, text: &str) -> bool {
    if text.is_empty() {
        return false;
    }
    let utf16 = wide(text);
    let bytes = utf16.len() * std::mem::size_of::<u16>();
    unsafe {
        if OpenClipboard(owner) == 0 {
            return false;
        }
        let ok = (|| {
            let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes);
            if hmem.is_null() {
                return false;
            }
            let ptr = GlobalLock(hmem) as *mut u16;
            if ptr.is_null() {
                GlobalFree(hmem);
                return false;
            }
            copy_nonoverlapping(utf16.as_ptr(), ptr, utf16.len());
            GlobalUnlock(hmem);
            if EmptyClipboard() == 0 || SetClipboardData(CF_UNICODETEXT_ID, hmem as _).is_null() {
                GlobalFree(hmem);
                return false;
            }
            true
        })();
        CloseClipboard();
        ok
    }
}

fn state_ref<'a>(hwnd: HWND) -> Option<&'a Mutex<PopupState>> {
    unsafe {
        let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Mutex<PopupState>;
        if ptr.is_null() { None } else { Some(&*ptr) }
    }
}

unsafe extern "system" fn popup_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_CLOSE => {
            unsafe { ShowWindow(hwnd, SW_HIDE) };
            0
        }
        WM_ACTIVATE => {
            if (w & 0xffff) as u32 == WA_INACTIVE {
                unsafe { ShowWindow(hwnd, SW_HIDE) };
            }
            0
        }
        WM_NCHITTEST => {
            let Some(mutex) = state_ref(hwnd) else {
                return unsafe { DefWindowProcW(hwnd, msg, w, l) };
            };
            let mut pt = POINT {
                x: (l as i16) as i32,
                y: ((l >> 16) as i16) as i32,
            };
            unsafe { ScreenToClient(hwnd, &mut pt) };
            let mut client = RECT::default();
            unsafe { GetClientRect(hwnd, &mut client) };
            let state = mutex.lock().unwrap();
            let header_h = PopupState::header_height(hwnd);
            if pt.y >= 0
                && pt.y < header_h
                && !pt_in_rect(&state.copy_rect(hwnd, client.right), pt.x, pt.y)
                && !pt_in_rect(&state.close_rect(hwnd, client.right), pt.x, pt.y)
            {
                return HTCAPTION as isize;
            }
            unsafe { DefWindowProcW(hwnd, msg, w, l) }
        }
        WM_MOUSEMOVE => {
            if let Some(mutex) = state_ref(hwnd) {
                let x = (l as i16) as i32;
                let y = ((l >> 16) as i16) as i32;
                let mut client = RECT::default();
                unsafe { GetClientRect(hwnd, &mut client) };
                let mut state = mutex.lock().unwrap();
                if !state.tracking {
                    let mut tme = TRACKMOUSEEVENT {
                        cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    unsafe { TrackMouseEvent(&mut tme) };
                    state.tracking = true;
                }
                let next =
                    if state.can_copy && pt_in_rect(&state.copy_rect(hwnd, client.right), x, y) {
                        HoverTarget::Copy
                    } else if pt_in_rect(&state.close_rect(hwnd, client.right), x, y) {
                        HoverTarget::Close
                    } else {
                        HoverTarget::None
                    };
                if state.hover != next {
                    state.hover = next;
                    unsafe { InvalidateRect(hwnd, null(), 0) };
                }
            }
            0
        }
        WM_MOUSELEAVE => {
            if let Some(mutex) = state_ref(hwnd) {
                let mut state = mutex.lock().unwrap();
                state.tracking = false;
                if state.hover != HoverTarget::None {
                    state.hover = HoverTarget::None;
                    unsafe { InvalidateRect(hwnd, null(), 0) };
                }
            }
            0
        }
        WM_LBUTTONUP => {
            if let Some(mutex) = state_ref(hwnd) {
                let x = (l as i16) as i32;
                let y = ((l >> 16) as i16) as i32;
                let mut client = RECT::default();
                unsafe { GetClientRect(hwnd, &mut client) };
                let (copy_text, hit_close) = {
                    let state = mutex.lock().unwrap();
                    if state.can_copy && pt_in_rect(&state.copy_rect(hwnd, client.right), x, y) {
                        (Some(state.body_text.clone()), false)
                    } else if pt_in_rect(&state.close_rect(hwnd, client.right), x, y) {
                        (None, true)
                    } else {
                        (None, false)
                    }
                };
                if hit_close {
                    unsafe { ShowWindow(hwnd, SW_HIDE) };
                } else if let Some(text) = copy_text
                    && copy_text_to_clipboard(hwnd, &text)
                {
                    let mut state = mutex.lock().unwrap();
                    state.copied = true;
                    unsafe {
                        KillTimer(hwnd, COPY_DONE_TIMER);
                        SetTimer(hwnd, COPY_DONE_TIMER, 1200, None);
                        InvalidateRect(hwnd, null(), 0);
                    }
                }
            }
            0
        }
        WM_TIMER if w == COPY_DONE_TIMER => {
            unsafe { KillTimer(hwnd, COPY_DONE_TIMER) };
            if let Some(mutex) = state_ref(hwnd) {
                let mut state = mutex.lock().unwrap();
                state.copied = false;
                unsafe { InvalidateRect(hwnd, null(), 0) };
            }
            0
        }
        WM_CTLCOLORSTATIC => {
            if let Some(mutex) = state_ref(hwnd) {
                let hdc = w as HDC;
                let state = mutex.lock().unwrap();
                unsafe {
                    SetBkColor(hdc, rgb(255, 255, 255));
                    let color = match state.body_tone {
                        BodyTone::Normal => rgb(17, 24, 39),
                        BodyTone::Muted => rgb(100, 116, 139),
                        BodyTone::Error => rgb(220, 38, 38),
                    };
                    SetTextColor(hdc, color);
                    return state.bg_brush as isize;
                }
            }
            unsafe { DefWindowProcW(hwnd, msg, w, l) }
        }
        WM_PAINT => {
            let Some(mutex) = state_ref(hwnd) else {
                return unsafe { DefWindowProcW(hwnd, msg, w, l) };
            };
            unsafe {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                let mut client = RECT::default();
                GetClientRect(hwnd, &mut client);
                let w_px = client.right - client.left;
                let h_px = client.bottom - client.top;
                let state = mutex.lock().unwrap();

                let mem_dc = CreateCompatibleDC(hdc);
                let bmp = CreateCompatibleBitmap(hdc, w_px.max(1), h_px.max(1));
                let old_bmp = SelectObject(mem_dc, bmp);

                // Card background
                FillRect(mem_dc, &client, state.bg_brush);

                // Header band
                let header_h = PopupState::header_height(hwnd);
                let header_rect = RECT {
                    left: 0,
                    top: 0,
                    right: w_px,
                    bottom: header_h,
                };
                let header_brush = CreateSolidBrush(rgb(248, 250, 252));
                FillRect(mem_dc, &header_rect, header_brush);
                DeleteObject(header_brush);

                // Header bottom divider
                let div_pen = CreatePen(PS_SOLID as i32, 1, rgb(238, 241, 246));
                let old_pen = SelectObject(mem_dc, div_pen);
                MoveToEx(mem_dc, 0, header_h - 1, null_mut());
                LineTo(mem_dc, w_px, header_h - 1);

                // Language direction title
                SetBkMode(mem_dc, TRANSPARENT as i32);
                let old_font = SelectObject(mem_dc, state.title_font as _);
                SetTextColor(mem_dc, rgb(100, 116, 139));
                let pad_x = dpi_scale(hwnd, 16);
                let copy_r = state.copy_rect(hwnd, w_px);
                let close_r = state.close_rect(hwnd, w_px);
                let mut title_r = RECT {
                    left: pad_x,
                    top: 0,
                    right: copy_r.left - dpi_scale(hwnd, 8),
                    bottom: header_h,
                };
                let title_text = if state.copied {
                    "已复制译文"
                } else {
                    &state.lang_label
                };
                if state.copied {
                    SetTextColor(mem_dc, rgb(22, 163, 74));
                }
                let wtitle = wide(title_text);
                DrawTextW(
                    mem_dc,
                    wtitle.as_ptr(),
                    (wtitle.len().saturating_sub(1)) as i32,
                    &mut title_r,
                    DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
                );

                // Copy button
                if state.can_copy {
                    if state.hover == HoverTarget::Copy || state.copied {
                        let fill = if state.copied {
                            rgb(220, 252, 231)
                        } else {
                            rgb(232, 237, 245)
                        };
                        let hb = CreateSolidBrush(fill);
                        let hp = CreatePen(PS_SOLID as i32, 1, fill);
                        let ob = SelectObject(mem_dc, hb);
                        let op = SelectObject(mem_dc, hp);
                        let rad = dpi_scale(hwnd, 6);
                        RoundRect(
                            mem_dc,
                            copy_r.left,
                            copy_r.top,
                            copy_r.right,
                            copy_r.bottom,
                            rad,
                            rad,
                        );
                        SelectObject(mem_dc, ob);
                        SelectObject(mem_dc, op);
                        DeleteObject(hb);
                        DeleteObject(hp);
                    }
                    let icon_color = if state.copied {
                        rgb(22, 163, 74)
                    } else if state.hover == HoverTarget::Copy {
                        rgb(17, 24, 39)
                    } else {
                        rgb(100, 116, 139)
                    };
                    let ip = CreatePen(PS_SOLID as i32, dpi_scale(hwnd, 2).max(1), icon_color);
                    SelectObject(mem_dc, ip);
                    let cx = (copy_r.left + copy_r.right) / 2;
                    let cy = (copy_r.top + copy_r.bottom) / 2;
                    if state.copied {
                        let d1 = dpi_scale(hwnd, 4);
                        let d2 = dpi_scale(hwnd, 2);
                        let d3 = dpi_scale(hwnd, 5);
                        MoveToEx(mem_dc, cx - d1, cy, null_mut());
                        LineTo(mem_dc, cx - d2 / 2, cy + d2 + 1);
                        LineTo(mem_dc, cx + d3, cy - d1);
                    } else {
                        let s = dpi_scale(hwnd, 4);
                        let off = dpi_scale(hwnd, 2);
                        let hollow = GetStockObject(NULL_BRUSH as i32);
                        let ob = SelectObject(mem_dc, hollow);
                        Rectangle(
                            mem_dc,
                            cx - s - off / 2,
                            cy - s + off,
                            cx + s - off / 2,
                            cy + s + off,
                        );
                        MoveToEx(mem_dc, cx - s + off, cy - s - off / 2, null_mut());
                        LineTo(mem_dc, cx + s + off, cy - s - off / 2);
                        LineTo(mem_dc, cx + s + off, cy + s - off / 2);
                        SelectObject(mem_dc, ob);
                    }
                    DeleteObject(ip);
                }

                // Close button
                if state.hover == HoverTarget::Close {
                    let hb = CreateSolidBrush(rgb(254, 226, 226));
                    let hp = CreatePen(PS_SOLID as i32, 1, rgb(254, 226, 226));
                    let ob = SelectObject(mem_dc, hb);
                    let op = SelectObject(mem_dc, hp);
                    let rad = dpi_scale(hwnd, 6);
                    RoundRect(
                        mem_dc,
                        close_r.left,
                        close_r.top,
                        close_r.right,
                        close_r.bottom,
                        rad,
                        rad,
                    );
                    SelectObject(mem_dc, ob);
                    SelectObject(mem_dc, op);
                    DeleteObject(hb);
                    DeleteObject(hp);
                }
                let close_color = if state.hover == HoverTarget::Close {
                    rgb(220, 38, 38)
                } else {
                    rgb(100, 116, 139)
                };
                let cp = CreatePen(PS_SOLID as i32, dpi_scale(hwnd, 2).max(1), close_color);
                SelectObject(mem_dc, cp);
                let cx = (close_r.left + close_r.right) / 2;
                let cy = (close_r.top + close_r.bottom) / 2;
                let arm = dpi_scale(hwnd, 4);
                MoveToEx(mem_dc, cx - arm, cy - arm, null_mut());
                LineTo(mem_dc, cx + arm + 1, cy + arm + 1);
                MoveToEx(mem_dc, cx + arm, cy - arm, null_mut());
                LineTo(mem_dc, cx - arm - 1, cy + arm + 1);
                DeleteObject(cp);

                // Source preview + subtle divider
                if !state.source_text.is_empty() {
                    let mut src_r = state.source_rect(hwnd, w_px);
                    SelectObject(mem_dc, state.source_font as _);
                    SetTextColor(mem_dc, rgb(100, 116, 139));
                    let wsrc = wide(&state.source_text);
                    DrawTextW(
                        mem_dc,
                        wsrc.as_ptr(),
                        (wsrc.len().saturating_sub(1)) as i32,
                        &mut src_r,
                        DT_LEFT | DT_WORDBREAK | DT_END_ELLIPSIS | DT_NOPREFIX,
                    );
                    let div_y = src_r.bottom + dpi_scale(hwnd, 8);
                    let sp = CreatePen(PS_SOLID as i32, 1, rgb(241, 245, 249));
                    SelectObject(mem_dc, sp);
                    MoveToEx(mem_dc, pad_x, div_y, null_mut());
                    LineTo(mem_dc, w_px - pad_x, div_y);
                    DeleteObject(sp);
                }

                // Soft outer hairline border for Win10 compatibility
                let border_pen = CreatePen(PS_SOLID as i32, 1, rgb(228, 231, 236));
                SelectObject(mem_dc, border_pen);
                let hollow = GetStockObject(NULL_BRUSH as i32);
                let ob = SelectObject(mem_dc, hollow);
                Rectangle(mem_dc, 0, 0, w_px, h_px);
                SelectObject(mem_dc, ob);
                DeleteObject(border_pen);

                SelectObject(mem_dc, old_font);
                SelectObject(mem_dc, old_pen);
                DeleteObject(div_pen);

                BitBlt(hdc, 0, 0, w_px, h_px, mem_dc, 0, 0, SRCCOPY);
                SelectObject(mem_dc, old_bmp);
                DeleteObject(bmp);
                DeleteDC(mem_dc);
                EndPaint(hwnd, &ps);
            }
            0
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, w, l) },
    }
}

fn dpi_scale(hwnd: HWND, value: i32) -> i32 {
    unsafe {
        let hdc = GetDC(hwnd);
        let dpi = if hdc.is_null() {
            96
        } else {
            let d = GetDeviceCaps(hdc, LOGPIXELSX as i32);
            ReleaseDC(hwnd, hdc);
            if d > 0 { d } else { 96 }
        };
        (value * dpi + 48) / 96
    }
}

fn detect_lang_pair(text: &str) -> &'static str {
    let chinese = text.chars().any(
        |c| matches!(c,'\u{3400}'..='\u{9fff}'|'\u{f900}'..='\u{faff}'|'\u{20000}'..='\u{323af}'),
    );
    if chinese {
        "中文 → English"
    } else {
        "英文 → 简体中文"
    }
}

struct Popup {
    window: HWND,
    state: *mut Mutex<PopupState>,
}

impl Popup {
    fn new() -> Result<Self, String> {
        unsafe {
            let class = wide("MoonSelectionTranslation");
            let instance = GetModuleHandleW(null());
            let wc = WNDCLASSW {
                lpfnWndProc: Some(popup_proc),
                hInstance: instance,
                lpszClassName: class.as_ptr(),
                hCursor: LoadCursorW(null_mut(), IDC_ARROW),
                hbrBackground: null_mut(),
                ..Default::default()
            };
            if RegisterClassW(&wc) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return Err("无法注册译文窗口。".into());
            }
            let window = CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
                class.as_ptr(),
                wide("Moon · 划词翻译").as_ptr(),
                WS_POPUP,
                0,
                0,
                380,
                140,
                null_mut(),
                null_mut(),
                instance,
                null(),
            );
            if window.is_null() {
                return Err("无法创建译文窗口。".into());
            }

            let round = DWMWCP_ROUND as u32;
            let _ = DwmSetWindowAttribute(
                window,
                DWMWA_WINDOW_CORNER_PREFERENCE as u32,
                (&round as *const u32).cast::<c_void>(),
                size_of::<u32>() as u32,
            );
            let border = rgb(226, 232, 240);
            let _ = DwmSetWindowAttribute(
                window,
                DWMWA_BORDER_COLOR as u32,
                (&border as *const u32).cast::<c_void>(),
                size_of::<u32>() as u32,
            );

            let edit = CreateWindowExW(
                0,
                wide("EDIT").as_ptr(),
                null(),
                WS_CHILD
                    | WS_VISIBLE
                    | ES_MULTILINE as u32
                    | ES_READONLY as u32
                    | ES_AUTOVSCROLL as u32,
                16,
                48,
                348,
                76,
                window,
                null_mut(),
                instance,
                null(),
            );
            if edit.is_null() {
                DestroyWindow(window);
                return Err("无法创建译文文本框。".into());
            }
            let make_font = |px: i32, weight: i32| {
                CreateFontW(
                    -dpi_scale(window, px),
                    0,
                    0,
                    0,
                    weight,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET as u32,
                    0,
                    0,
                    CLEARTYPE_QUALITY as u32,
                    0,
                    wide("Microsoft YaHei UI").as_ptr(),
                )
            };
            let title_font = make_font(12, FW_SEMIBOLD as i32);
            let source_font = make_font(12, FW_NORMAL as i32);
            let body_font = make_font(15, FW_NORMAL as i32);
            SendMessageW(edit, WM_SETFONT, body_font as usize, 1);

            let bg_brush = CreateSolidBrush(rgb(255, 255, 255));
            let state = Box::into_raw(Box::new(Mutex::new(PopupState {
                edit,
                bg_brush,
                title_font,
                source_font,
                body_font,
                lang_label: "划词翻译".into(),
                source_text: String::new(),
                body_text: String::new(),
                body_tone: BodyTone::Normal,
                can_copy: false,
                copied: false,
                hover: HoverTarget::None,
                tracking: false,
            })));
            SetWindowLongPtrW(window, GWLP_USERDATA, state as isize);
            Ok(Self { window, state })
        }
    }

    fn layout(&self, activate: bool) {
        unsafe {
            let mut cursor = POINT::default();
            GetCursorPos(&mut cursor);
            let monitor = MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            GetMonitorInfoW(monitor, &mut info);
            let rect = info.rcWork;
            let w = dpi_scale(self.window, 390).min((rect.right - rect.left).max(1));
            let pad_x = dpi_scale(self.window, 16);
            let pad_bottom = dpi_scale(self.window, 14);
            let header_h = PopupState::header_height(self.window);
            let max_h = dpi_scale(self.window, 360).min((rect.bottom - rect.top).max(1));

            let (edit, src_bottom, body_h) = {
                let state = (*self.state).lock().unwrap();
                let src_bottom = if state.source_text.is_empty() {
                    header_h + dpi_scale(self.window, 10)
                } else {
                    let sr = state.source_rect(self.window, w);
                    sr.bottom + dpi_scale(self.window, 17)
                };
                let hdc = GetDC(self.window);
                let mut calc = RECT {
                    left: 0,
                    top: 0,
                    right: (w - pad_x * 2).max(1),
                    bottom: 0,
                };
                if !hdc.is_null() {
                    let prev = SelectObject(hdc, state.body_font as _);
                    let wbody = wide(&state.body_text);
                    DrawTextW(
                        hdc,
                        wbody.as_ptr(),
                        (wbody.len().saturating_sub(1)) as i32,
                        &mut calc,
                        DT_CALCRECT | DT_WORDBREAK | DT_EDITCONTROL | DT_NOPREFIX,
                    );
                    SelectObject(hdc, prev);
                    ReleaseDC(self.window, hdc);
                }
                let body_h = calc.bottom.max(dpi_scale(self.window, 24));
                (state.edit, src_bottom, body_h)
            };

            let desired_h = (src_bottom + body_h + pad_bottom)
                .clamp(dpi_scale(self.window, 104).min(max_h), max_h);
            let avail_body_h =
                (desired_h - src_bottom - pad_bottom).max(dpi_scale(self.window, 24));
            let need_scroll = body_h > avail_body_h;

            let edit_style = GetWindowLongW(edit, GWL_STYLE) as u32;
            let next_edit_style = if need_scroll {
                edit_style | WS_VSCROLL
            } else {
                edit_style & !WS_VSCROLL
            };
            if edit_style != next_edit_style {
                SetWindowLongW(edit, GWL_STYLE, next_edit_style as i32);
                SetWindowPos(
                    edit,
                    null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED,
                );
            }

            let mut win_rect = RECT::default();
            GetWindowRect(self.window, &mut win_rect);
            let visible = IsWindowVisible(self.window) != 0;
            let (x, y) = if !activate && visible {
                (
                    win_rect
                        .left
                        .clamp(rect.left, rect.right.max(rect.left + w) - w),
                    win_rect
                        .top
                        .clamp(rect.top, rect.bottom.max(rect.top + desired_h) - desired_h),
                )
            } else {
                let offset_x = dpi_scale(self.window, 12);
                let offset_y = dpi_scale(self.window, 18);
                (
                    (cursor.x + offset_x).clamp(rect.left, rect.right.max(rect.left + w) - w),
                    (cursor.y + offset_y)
                        .clamp(rect.top, rect.bottom.max(rect.top + desired_h) - desired_h),
                )
            };

            let mut flags = SWP_SHOWWINDOW;
            if !activate {
                flags |= SWP_NOACTIVATE;
            }
            SetWindowPos(self.window, HWND_TOPMOST, x, y, w, desired_h, flags);
            if activate {
                SetForegroundWindow(self.window);
            }
            MoveWindow(
                edit,
                pad_x,
                src_bottom,
                (w - pad_x * 2).max(1),
                avail_body_h,
                1,
            );
            InvalidateRect(self.window, null(), 0);
        }
    }

    fn show_loading(&self, source: &str) {
        {
            let mut state = unsafe { (*self.state).lock().unwrap() };
            state.lang_label = detect_lang_pair(source).into();
            state.source_text = source.trim().replace(['\r', '\n'], " ");
        }
        self.update_body("正在翻译…", BodyTone::Muted, true);
    }

    fn show_error(&self, error: &str) {
        {
            let mut state = unsafe { (*self.state).lock().unwrap() };
            state.lang_label = "划词翻译".into();
            state.source_text.clear();
        }
        self.update_body(error, BodyTone::Error, true);
    }

    fn set_result(&self, text: &str, is_error: bool) {
        self.update_body(
            text,
            if is_error {
                BodyTone::Error
            } else {
                BodyTone::Normal
            },
            false,
        );
    }

    fn update_body(&self, text: &str, tone: BodyTone, activate: bool) {
        let edit = {
            let mut state = unsafe { (*self.state).lock().unwrap() };
            state.can_copy = matches!(tone, BodyTone::Normal) && !text.trim().is_empty();
            state.body_tone = tone;
            state.body_text = text.into();
            state.copied = false;
            state.edit
        };
        // Setting a child control's text can synchronously re-enter its parent's window procedure.
        unsafe {
            KillTimer(self.window, COPY_DONE_TIMER);
            SetWindowTextW(
                edit,
                wide(&text.replace("\r\n", "\n").replace('\n', "\r\n")).as_ptr(),
            );
        }
        self.layout(activate);
    }
}

impl Drop for Popup {
    fn drop(&mut self) {
        unsafe {
            SetWindowLongPtrW(self.window, GWLP_USERDATA, 0);
            DestroyWindow(self.window);
            let boxed = Box::from_raw(self.state);
            let state = boxed.lock().unwrap();
            DeleteObject(state.bg_brush as _);
            DeleteObject(state.title_font as _);
            DeleteObject(state.source_font as _);
            DeleteObject(state.body_font as _);
        }
    }
}

fn run(
    ready: mpsc::SyncSender<Result<u32, String>>,
    app: AppHandle,
    results: mpsc::Sender<(u64, Result<String, String>)>,
    updates: mpsc::Receiver<(u64, Result<String, String>)>,
) {
    if unsafe { OleInitialize(None) }.is_err() {
        let _ = ready.send(Err("无法初始化系统取词接口。".into()));
        return;
    }
    let result = event_loop(&ready, app, results, updates);
    if let Err(error) = result {
        let _ = ready.send(Err(error));
    }
    unsafe {
        OleUninitialize();
    }
}

fn dispatch_translation(
    app: &AppHandle,
    thread_id: u32,
    results: &mpsc::Sender<(u64, Result<String, String>)>,
    id: u64,
    text: String,
) {
    let payload = serde_json::json!({
        "operation": "$translationRequest",
        "id": id,
        "text": text,
    });
    let app = app.clone();
    let results = results.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = app
            .state::<crate::models::ModelBackend>()
            .send_host_notification(&payload)
            && results
                .send((id, Err(format!("无法调用翻译插件：{error}"))))
                .is_ok()
        {
            unsafe { PostThreadMessageW(thread_id, RESULT, 0, 0) };
        }
    });
}

fn event_loop(
    ready: &mpsc::SyncSender<Result<u32, String>>,
    app: AppHandle,
    results: mpsc::Sender<(u64, Result<String, String>)>,
    updates: mpsc::Receiver<(u64, Result<String, String>)>,
) -> Result<(), String> {
    let popup = Popup::new()?;
    let thread_id = unsafe { GetCurrentThreadId() };
    let current = Arc::new(AtomicU64::new(0));
    if ready.send(Ok(thread_id)).is_ok() {
        let mut msg = MSG::default();
        while unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } > 0 {
            match msg.message {
                TRIGGER => {
                    let id = current.fetch_add(1, Ordering::AcqRel) + 1;
                    match translation_text::selection(popup.window) {
                        Ok(text) => {
                            popup.show_loading(&text);
                            dispatch_translation(&app, thread_id, &results, id, text);
                        }
                        Err(error) => popup.show_error(&error),
                    }
                }
                SCREENSHOT_TRIGGER => {
                    let id = current.fetch_add(1, Ordering::AcqRel) + 1;
                    match crate::screenshot_ocr::capture_and_ocr() {
                        Ok(Some(text)) => {
                            popup.show_loading(&text);
                            dispatch_translation(&app, thread_id, &results, id, text);
                        }
                        Ok(None) => {}
                        Err(error) => popup.show_error(&error),
                    }
                }
                RESULT => {
                    for (id, answer) in updates.try_iter() {
                        if id == current.load(Ordering::Acquire) {
                            match answer {
                                Ok(text) => popup.set_result(&text, false),
                                Err(err) => popup.set_result(&err, true),
                            }
                        }
                    }
                }
                WM_KEYDOWN if msg.wParam == VK_ESCAPE as usize => unsafe {
                    ShowWindow(popup.window, SW_HIDE);
                },
                _ => unsafe {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                },
            }
        }
    }
    current.fetch_add(1, Ordering::AcqRel);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::Popup;

    #[test]
    fn translation_popup_accepts_native_window_creation() {
        let _popup = Popup::new().expect("translation popup must handle WM_NCCREATE");
    }
}
