use crate::translation_text::wide;
use std::{
    mem::size_of,
    ptr::{null, null_mut},
};
use windows::{
    Globalization::Language,
    Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap},
    Media::Ocr::OcrEngine,
    Storage::Streams::DataWriter,
    Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
    core::HSTRING,
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::*,
    System::LibraryLoader::GetModuleHandleW,
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

struct CapturedScreen {
    vx: i32,
    vy: i32,
    vw: i32,
    vh: i32,
    bgra: Vec<u8>,
    hbitmap: HBITMAP,
    mem_dc: HDC,
    old_bmp: HGDIOBJ,
}

impl Drop for CapturedScreen {
    fn drop(&mut self) {
        unsafe {
            if !self.mem_dc.is_null() {
                if !self.old_bmp.is_null() {
                    SelectObject(self.mem_dc, self.old_bmp);
                }
                DeleteDC(self.mem_dc);
            }
            if !self.hbitmap.is_null() {
                DeleteObject(self.hbitmap);
            }
        }
    }
}

fn capture_virtual_screen() -> Result<CapturedScreen, String> {
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        if vw <= 0 || vh <= 0 {
            return Err("无法获取屏幕尺寸。".into());
        }

        let screen_dc = GetDC(null_mut());
        if screen_dc.is_null() {
            return Err("无法获取屏幕绘制上下文。".into());
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_null() {
            ReleaseDC(null_mut(), screen_dc);
            return Err("无法创建离屏绘图上下文。".into());
        }

        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = vw;
        bmi.bmiHeader.biHeight = -vh; // top-down DIB
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;

        let mut bits: *mut std::ffi::c_void = null_mut();
        let hbitmap = CreateDIBSection(screen_dc, &bmi, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if hbitmap.is_null() || bits.is_null() {
            DeleteDC(mem_dc);
            ReleaseDC(null_mut(), screen_dc);
            return Err("无法创建屏幕位图缓冲区。".into());
        }

        let old_bmp = SelectObject(mem_dc, hbitmap);
        let ok = BitBlt(
            mem_dc,
            0,
            0,
            vw,
            vh,
            screen_dc,
            vx,
            vy,
            SRCCOPY | CAPTUREBLT,
        );
        ReleaseDC(null_mut(), screen_dc);
        if ok == 0 {
            SelectObject(mem_dc, old_bmp);
            DeleteObject(hbitmap);
            DeleteDC(mem_dc);
            return Err("屏幕图像捕获失败。".into());
        }

        let byte_len = (vw as usize) * (vh as usize) * 4;
        let bgra = std::slice::from_raw_parts(bits as *const u8, byte_len).to_vec();

        Ok(CapturedScreen {
            vx,
            vy,
            vw,
            vh,
            bgra,
            hbitmap,
            mem_dc,
            old_bmp,
        })
    }
}

struct OverlayState {
    screen: CapturedScreen,
    dim_dc: HDC,
    dim_bmp: HBITMAP,
    dim_old: HGDIOBJ,
    dragging: bool,
    start_x: i32,
    start_y: i32,
    curr_x: i32,
    curr_y: i32,
    selected: Option<(i32, i32, i32, i32)>,
    done: bool,
}

impl Drop for OverlayState {
    fn drop(&mut self) {
        unsafe {
            if !self.dim_dc.is_null() {
                if !self.dim_old.is_null() {
                    SelectObject(self.dim_dc, self.dim_old);
                }
                DeleteDC(self.dim_dc);
            }
            if !self.dim_bmp.is_null() {
                DeleteObject(self.dim_bmp);
            }
        }
    }
}

impl OverlayState {
    fn normalized_rect(&self) -> (i32, i32, i32, i32) {
        let left = self.start_x.min(self.curr_x).clamp(0, self.screen.vw);
        let top = self.start_y.min(self.curr_y).clamp(0, self.screen.vh);
        let right = self.start_x.max(self.curr_x).clamp(0, self.screen.vw);
        let bottom = self.start_y.max(self.curr_y).clamp(0, self.screen.vh);
        (left, top, right, bottom)
    }
}

fn create_overlay_font(hwnd: HWND, px: i32) -> HFONT {
    unsafe {
        let hdc = GetDC(hwnd);
        let dpi = if hdc.is_null() {
            96
        } else {
            let d = GetDeviceCaps(hdc, LOGPIXELSX as i32);
            ReleaseDC(hwnd, hdc);
            if d > 0 { d } else { 96 }
        };
        let height = -((px * dpi + 48) / 96);
        CreateFontW(
            height,
            0,
            0,
            0,
            FW_MEDIUM as i32,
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
    }
}

fn build_dim_surface(screen: &CapturedScreen) -> Result<(HDC, HBITMAP, HGDIOBJ), String> {
    unsafe {
        let ref_dc = GetDC(null_mut());
        let dim_dc = CreateCompatibleDC(ref_dc);
        let dim_bmp = CreateCompatibleBitmap(ref_dc, screen.vw, screen.vh);
        ReleaseDC(null_mut(), ref_dc);
        if dim_dc.is_null() || dim_bmp.is_null() {
            if !dim_dc.is_null() {
                DeleteDC(dim_dc);
            }
            if !dim_bmp.is_null() {
                DeleteObject(dim_bmp);
            }
            return Err("无法创建遮罩缓存。".into());
        }
        let dim_old = SelectObject(dim_dc, dim_bmp);
        BitBlt(
            dim_dc,
            0,
            0,
            screen.vw,
            screen.vh,
            screen.mem_dc,
            0,
            0,
            SRCCOPY,
        );

        // Darken the background snapshot using a 1x1 black bitmap with AlphaBlend.
        let black_dc = CreateCompatibleDC(dim_dc);
        let black_bmp = CreateCompatibleBitmap(dim_dc, 1, 1);
        let black_old = SelectObject(black_dc, black_bmp);
        let black_rect = RECT {
            left: 0,
            top: 0,
            right: 1,
            bottom: 1,
        };
        let black_brush = CreateSolidBrush(0);
        FillRect(black_dc, &black_rect, black_brush);
        DeleteObject(black_brush);

        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 115,
            AlphaFormat: 0,
        };
        AlphaBlend(
            dim_dc, 0, 0, screen.vw, screen.vh, black_dc, 0, 0, 1, 1, blend,
        );
        SelectObject(black_dc, black_old);
        DeleteObject(black_bmp);
        DeleteDC(black_dc);

        Ok((dim_dc, dim_bmp, dim_old))
    }
}

unsafe extern "system" fn overlay_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    unsafe {
        if msg == WM_NCCREATE {
            let cs = &*(lparam as *const CREATESTRUCTW);
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, cs.lpCreateParams as isize);
            return 1;
        }
        let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut OverlayState;
        if ptr.is_null() {
            return DefWindowProcW(hwnd, msg, wparam, lparam);
        }
        let state = &mut *ptr;

        match msg {
            WM_ERASEBKGND => 1,
            WM_SETCURSOR => {
                SetCursor(LoadCursorW(null_mut(), IDC_CROSS));
                1
            }
            WM_KEYDOWN if wparam == VK_ESCAPE as usize => {
                state.selected = None;
                state.done = true;
                DestroyWindow(hwnd);
                0
            }
            WM_RBUTTONUP => {
                state.selected = None;
                state.done = true;
                DestroyWindow(hwnd);
                0
            }
            WM_LBUTTONDOWN => {
                let x = (lparam & 0xffff) as i16 as i32;
                let y = ((lparam >> 16) & 0xffff) as i16 as i32;
                state.dragging = true;
                state.start_x = x;
                state.start_y = y;
                state.curr_x = x;
                state.curr_y = y;
                SetCapture(hwnd);
                InvalidateRect(hwnd, null(), 0);
                0
            }
            WM_MOUSEMOVE if state.dragging => {
                state.curr_x = (lparam & 0xffff) as i16 as i32;
                state.curr_y = ((lparam >> 16) & 0xffff) as i16 as i32;
                InvalidateRect(hwnd, null(), 0);
                0
            }
            WM_LBUTTONUP if state.dragging => {
                state.dragging = false;
                ReleaseCapture();
                state.curr_x = (lparam & 0xffff) as i16 as i32;
                state.curr_y = ((lparam >> 16) & 0xffff) as i16 as i32;
                let (l, t, r, b) = state.normalized_rect();
                if r - l >= 6 && b - t >= 6 {
                    state.selected = Some((l, t, r, b));
                } else {
                    state.selected = None;
                }
                state.done = true;
                DestroyWindow(hwnd);
                0
            }
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                let vw = state.screen.vw;
                let vh = state.screen.vh;

                let buf_dc = CreateCompatibleDC(hdc);
                let buf_bmp = CreateCompatibleBitmap(hdc, vw, vh);
                let buf_old = SelectObject(buf_dc, buf_bmp);

                BitBlt(buf_dc, 0, 0, vw, vh, state.dim_dc, 0, 0, SRCCOPY);

                if state.dragging {
                    let (l, t, r, b) = state.normalized_rect();
                    let w = r - l;
                    let h = b - t;
                    if w > 0 && h > 0 {
                        BitBlt(buf_dc, l, t, w, h, state.screen.mem_dc, l, t, SRCCOPY);
                        let pen = CreatePen(PS_SOLID as i32, 2, 0x00F6823B); // #3B82F6
                        let old_pen = SelectObject(buf_dc, pen);
                        let old_brush = SelectObject(buf_dc, GetStockObject(NULL_BRUSH));
                        Rectangle(buf_dc, l, t, r, b);
                        SelectObject(buf_dc, old_brush);
                        SelectObject(buf_dc, old_pen);
                        DeleteObject(pen);

                        let tip_font = create_overlay_font(hwnd, 13);
                        let old_font = SelectObject(buf_dc, tip_font as _);
                        let label = wide(&format!("{w} × {h}  (Esc 取消)"));
                        let label_y = if t >= 30 { t - 28 } else { b + 6 };
                        SetBkMode(buf_dc, OPAQUE as i32);
                        SetBkColor(buf_dc, 0x00221A14);
                        SetTextColor(buf_dc, 0x00FFFFFF);
                        TextOutW(
                            buf_dc,
                            l + 4,
                            label_y,
                            label.as_ptr(),
                            (label.len() - 1) as i32,
                        );
                        SelectObject(buf_dc, old_font);
                        DeleteObject(tip_font as _);
                    }
                } else {
                    let tip_font = create_overlay_font(hwnd, 14);
                    let old_font = SelectObject(buf_dc, tip_font as _);
                    let hint = wide("拖拽框选要翻译的区域，按 Esc 或右键取消");
                    SetBkMode(buf_dc, OPAQUE as i32);
                    SetBkColor(buf_dc, 0x00221A14);
                    SetTextColor(buf_dc, 0x00FFFFFF);
                    TextOutW(buf_dc, 24, 24, hint.as_ptr(), (hint.len() - 1) as i32);
                    SelectObject(buf_dc, old_font);
                    DeleteObject(tip_font as _);
                }

                BitBlt(hdc, 0, 0, vw, vh, buf_dc, 0, 0, SRCCOPY);
                SelectObject(buf_dc, buf_old);
                DeleteObject(buf_bmp);
                DeleteDC(buf_dc);
                EndPaint(hwnd, &ps);
                0
            }
            WM_DESTROY => {
                state.done = true;
                0
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }
}

pub fn select_region_and_crop() -> Result<Option<(Vec<u8>, u32, u32)>, String> {
    let screen = capture_virtual_screen()?;
    let (dim_dc, dim_bmp, dim_old) = build_dim_surface(&screen)?;
    let vx = screen.vx;
    let vy = screen.vy;
    let vw = screen.vw;
    let vh = screen.vh;

    let mut state = Box::new(OverlayState {
        screen,
        dim_dc,
        dim_bmp,
        dim_old,
        dragging: false,
        start_x: 0,
        start_y: 0,
        curr_x: 0,
        curr_y: 0,
        selected: None,
        done: false,
    });

    unsafe {
        let hinstance = GetModuleHandleW(null());
        let class_name = wide("MoonScreenshotOverlay");
        let wc = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(overlay_wnd_proc),
            hInstance: hinstance,
            hCursor: LoadCursorW(null_mut(), IDC_CROSS),
            lpszClassName: class_name.as_ptr(),
            ..Default::default()
        };
        if RegisterClassExW(&wc) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
            return Err("无法注册截图遮罩窗口类。".into());
        }

        let hwnd = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
            class_name.as_ptr(),
            wide("Moon 截图翻译").as_ptr(),
            WS_POPUP | WS_VISIBLE,
            vx,
            vy,
            vw,
            vh,
            null_mut(),
            null_mut(),
            hinstance,
            (&mut *state as *mut OverlayState).cast(),
        );
        if hwnd.is_null() {
            return Err("无法创建截图遮罩窗口。".into());
        }
        SetForegroundWindow(hwnd);
        SetFocus(hwnd);

        let mut msg = MSG::default();
        // Leave translation results and hotkeys queued for the outer event loop.
        while !state.done {
            let status = GetMessageW(&mut msg, hwnd, 0, 0);
            if status <= 0 {
                DestroyWindow(hwnd);
                if status == 0 {
                    PostQuitMessage(msg.wParam as i32);
                }
                break;
            }
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }

    let Some((l, t, r, b)) = state.selected else {
        return Ok(None);
    };
    let cw = (r - l) as usize;
    let ch = (b - t) as usize;
    let stride = (state.screen.vw as usize) * 4;
    let mut cropped = Vec::with_capacity(cw * ch * 4);
    for row in (t as usize)..(b as usize) {
        let start = row * stride + (l as usize) * 4;
        let end = start + cw * 4;
        cropped.extend_from_slice(&state.screen.bgra[start..end]);
    }
    Ok(Some((cropped, cw as u32, ch as u32)))
}

struct RoGuard;
impl Drop for RoGuard {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

fn preprocess_bgra_for_ocr(bgra: &[u8], width: u32, height: u32) -> (Vec<u8>, u32, u32) {
    const PAD: u32 = 16;
    const MAX_DIM: u32 = 4096;

    let mut scale = if width < 320 && height < 120 {
        3
    } else if width < 1000 || height < 280 {
        2
    } else {
        1
    };
    while scale > 1
        && (width.saturating_mul(scale) + PAD * 2 > MAX_DIM
            || height.saturating_mul(scale) + PAD * 2 > MAX_DIM)
    {
        scale -= 1;
    }

    let sw = width * scale;
    let sh = height * scale;
    let pw = sw + PAD * 2;
    let ph = sh + PAD * 2;

    // Sample corner pixels to match border padding color to the screenshot background.
    let corners = [
        (0u32, 0u32),
        (width - 1, 0),
        (0, height - 1),
        (width - 1, height - 1),
    ];
    let (mut sb, mut sg, mut sr) = (0u32, 0u32, 0u32);
    for (cx, cy) in corners {
        let idx = ((cy * width + cx) * 4) as usize;
        sb += bgra[idx] as u32;
        sg += bgra[idx + 1] as u32;
        sr += bgra[idx + 2] as u32;
    }
    let fill = [(sb / 4) as u8, (sg / 4) as u8, (sr / 4) as u8, 255u8];

    let mut out = vec![0u8; (pw as usize) * (ph as usize) * 4];
    for chunk in out.chunks_exact_mut(4) {
        chunk.copy_from_slice(&fill);
    }

    for y in 0..sh {
        let fy = if scale == 1 {
            y as f32
        } else {
            (y as f32) * (height as f32 - 1.0).max(0.0) / ((sh - 1).max(1) as f32)
        };
        let y0 = (fy.floor() as u32).min(height - 1);
        let y1 = (y0 + 1).min(height - 1);
        let wy = fy - (y0 as f32);

        for x in 0..sw {
            let fx = if scale == 1 {
                x as f32
            } else {
                (x as f32) * (width as f32 - 1.0).max(0.0) / ((sw - 1).max(1) as f32)
            };
            let x0 = (fx.floor() as u32).min(width - 1);
            let x1 = (x0 + 1).min(width - 1);
            let wx = fx - (x0 as f32);

            let i00 = ((y0 * width + x0) * 4) as usize;
            let i10 = ((y0 * width + x1) * 4) as usize;
            let i01 = ((y1 * width + x0) * 4) as usize;
            let i11 = ((y1 * width + x1) * 4) as usize;

            let dst = (((y + PAD) * pw + (x + PAD)) * 4) as usize;
            for c in 0..3 {
                let v00 = bgra[i00 + c] as f32;
                let v10 = bgra[i10 + c] as f32;
                let v01 = bgra[i01 + c] as f32;
                let v11 = bgra[i11 + c] as f32;
                let top = v00 + (v10 - v00) * wx;
                let bot = v01 + (v11 - v01) * wx;
                out[dst + c] = (top + (bot - top) * wy).round().clamp(0.0, 255.0) as u8;
            }
            out[dst + 3] = 255;
        }
    }

    (out, pw, ph)
}

fn recognize_with_engine(bitmap: &SoftwareBitmap, engine: &OcrEngine) -> Result<String, String> {
    let result = engine
        .RecognizeAsync(bitmap)
        .map_err(|e| format!("启动 OCR 识别失败：{e}"))?
        .join()
        .map_err(|e| format!("OCR 识别失败：{e}"))?;

    let lines = result
        .Lines()
        .map_err(|e| format!("读取 OCR 结果失败：{e}"))?;
    let mut out = Vec::new();
    let count = lines.Size().unwrap_or(0);
    for i in 0..count {
        if let Ok(line) = lines.GetAt(i)
            && let Ok(text) = line.Text()
        {
            let s = text.to_string();
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
        }
    }
    Ok(crate::translation_text::clean_extracted_text(
        &out.join("\n"),
    ))
}

fn count_cjk_and_latin(text: &str) -> (usize, usize) {
    let mut cjk = 0usize;
    let mut latin = 0usize;
    for c in text.chars() {
        if matches!(
            c,
            '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{323af}'
        ) {
            cjk += 1;
        } else if c.is_ascii_alphabetic() {
            latin += 1;
        }
    }
    (cjk, latin)
}

fn encode_bgra_to_png_base64(mut bgra: Vec<u8>, width: u32, height: u32) -> Result<String, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};

    for pixel in bgra.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    encoder
        .write_header()
        .and_then(|mut writer| writer.write_image_data(&bgra))
        .map_err(|err| format!("截图编码失败：{err}"))?;
    Ok(STANDARD.encode(bytes))
}

pub fn recognize_bgra(bgra: &[u8], width: u32, height: u32) -> Result<String, String> {
    if width == 0 || height == 0 || bgra.len() != (width as usize) * (height as usize) * 4 {
        return Err("截图区域尺寸无效。".into());
    }
    let (prep_bgra, prep_w, prep_h) = preprocess_bgra_for_ocr(bgra, width, height);

    std::thread::scope(|s| {
        let handle = s.spawn(|| -> Result<String, String> {
            unsafe { RoInitialize(RO_INIT_MULTITHREADED) }
                .map_err(|e| format!("初始化 Windows OCR 运行时失败：{e}"))?;
            let _ro = RoGuard;

            let writer = DataWriter::new().map_err(|e| format!("初始化 OCR 数据流失败：{e}"))?;
            writer
                .WriteBytes(&prep_bgra)
                .map_err(|e| format!("写入图像数据失败：{e}"))?;
            let buffer = writer
                .DetachBuffer()
                .map_err(|e| format!("获取图像缓冲区失败：{e}"))?;

            let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
                &buffer,
                BitmapPixelFormat::Bgra8,
                prep_w as i32,
                prep_h as i32,
                BitmapAlphaMode::Ignore,
            )
            .map_err(|e| format!("构造 OCR 位图失败：{e}"))?;

            let primary_engine = OcrEngine::TryCreateFromUserProfileLanguages()
                .or_else(|_| {
                    Language::CreateLanguage(&HSTRING::from("zh-Hans-CN"))
                        .and_then(|lang| OcrEngine::TryCreateFromLanguage(&lang))
                })
                .or_else(|_| {
                    Language::CreateLanguage(&HSTRING::from("en-US"))
                        .and_then(|lang| OcrEngine::TryCreateFromLanguage(&lang))
                })
                .map_err(|_| {
                    "未找到可用的 Windows OCR 语言包，请在系统设置中安装中文/英文语言包。"
                        .to_string()
                })?;

            let mut best = recognize_with_engine(&bitmap, &primary_engine)?;
            let (cjk, latin) = count_cjk_and_latin(&best);
            let suspect_mixed_english =
                best.is_empty() || (latin >= 4 && cjk > 0 && cjk * 3 < latin);

            if suspect_mixed_english
                && let Ok(en_lang) = Language::CreateLanguage(&HSTRING::from("en-US"))
                && OcrEngine::IsLanguageSupported(&en_lang).unwrap_or(false)
                && let Ok(en_engine) = OcrEngine::TryCreateFromLanguage(&en_lang)
                && let Ok(en_text) = recognize_with_engine(&bitmap, &en_engine)
                && !en_text.is_empty()
            {
                let (en_cjk, en_latin) = count_cjk_and_latin(&en_text);
                if best.is_empty() || (en_cjk == 0 && en_latin >= latin) {
                    best = en_text;
                }
            }

            if best.is_empty() {
                return Err("未在截图区域识别到文字。".into());
            }
            Ok(best)
        });
        handle
            .join()
            .unwrap_or_else(|_| Err("OCR 线程异常退出。".into()))
    })
}

pub fn prepare_capture(
    (bgra, width, height): (Vec<u8>, u32, u32),
    mode: &str,
) -> Result<(String, Option<String>), String> {
    let text = match mode {
        "text" => recognize_bgra(&bgra, width, height)?,
        "both" => recognize_bgra(&bgra, width, height).unwrap_or_default(),
        "image" => String::new(),
        _ => return Err("截图识别方式无效。".into()),
    };
    let image = if mode == "text" {
        None
    } else {
        Some(encode_bgra_to_png_base64(bgra, width, height)?)
    };
    Ok((text, image))
}
