use std::{
    ffi::c_void,
    thread,
    time::{Duration, Instant},
};
use windows::Win32::{
    System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance},
    UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationTextPattern, UIA_TextPatternId,
    },
};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HWND},
    Graphics::Gdi::DeleteObject,
    System::{DataExchange::*, Memory::*},
    UI::{
        Input::KeyboardAndMouse::*,
        WindowsAndMessaging::{
            CopyImage, GetForegroundWindow, GetWindowThreadProcessId, IMAGE_BITMAP,
            LR_CREATEDIBSECTION,
        },
    },
};

pub fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

const LIMIT: usize = 5000;

/// 清洗从 PDF、终端或 OCR 获取的文本：保留空行分段，合并段落内孤立的硬回车，
/// 避免机器翻译因视觉折行而割裂句子。
pub fn clean_extracted_text(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.lines().collect();
    if lines.len() <= 1 {
        return normalized.trim().to_owned();
    }

    let mut out = String::with_capacity(normalized.len());
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !out.ends_with("\n\n") && !out.is_empty() {
                out.push_str("\n\n");
            }
            continue;
        }
        if out.is_empty() || out.ends_with('\n') {
            out.push_str(trimmed);
            continue;
        }
        let prev_trimmed = lines[idx - 1].trim();
        let prev_ends_sentence = prev_trimmed.chars().last().is_some_and(|c| {
            matches!(
                c,
                '.' | '!' | '?' | '。' | '！' | '？' | '；' | ';' | ':' | '：' | '…'
            )
        });
        let next_starts_list = trimmed.starts_with("- ")
            || trimmed.starts_with("* ")
            || trimmed.starts_with("• ")
            || (trimmed.chars().next().is_some_and(|c| c.is_ascii_digit())
                && trimmed.chars().nth(1).is_some_and(|c| c == '.' || c == ')'));
        if prev_ends_sentence || next_starts_list {
            out.push('\n');
            out.push_str(trimmed);
        } else {
            let prev_last = out.chars().last();
            let curr_first = trimmed.chars().next();
            let is_cjk = |c: char| {
                matches!(
                    c,
                    '\u{3040}'..='\u{30ff}'
                        | '\u{3400}'..='\u{9fff}'
                        | '\u{ac00}'..='\u{d7af}'
                        | '\u{f900}'..='\u{faff}'
                )
            };
            // 英文连字符断词直接拼接（如 "trans-\nlation" -> "translation"）
            if prev_last == Some('-')
                && curr_first.is_some_and(|c| c.is_ascii_alphabetic())
                && out
                    .chars()
                    .rev()
                    .nth(1)
                    .is_some_and(|c| c.is_ascii_alphabetic())
            {
                out.pop();
            } else if !(prev_last.is_some_and(is_cjk) && curr_first.is_some_and(is_cjk)) {
                out.push(' ');
            }
            out.push_str(trimmed);
        }
    }
    out.trim().to_owned()
}
fn accessible_selection() -> windows::core::Result<Option<String>> {
    unsafe {
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
        let element = automation.GetFocusedElement()?;
        if element.CurrentIsPassword()?.as_bool() {
            return Ok(None);
        }
        let pattern: IUIAutomationTextPattern = element.GetCurrentPatternAs(UIA_TextPatternId)?;
        let ranges = pattern.GetSelection()?;
        let mut text = String::new();
        for index in 0..ranges.Length()? {
            text.push_str(
                &ranges
                    .GetElement(index)?
                    .GetText((LIMIT * 2 + 1) as i32)?
                    .to_string(),
            );
            if text.chars().count() > LIMIT {
                break;
            }
        }
        Ok(Some(text))
    }
}

struct Clipboard;
impl Clipboard {
    fn open(owner: HWND) -> Result<Self, String> {
        for _ in 0..6 {
            if unsafe { OpenClipboard(owner) } != 0 {
                return Ok(Self);
            }
            thread::sleep(Duration::from_millis(10));
        }
        Err("剪贴板正忙，请重试。".into())
    }
}
impl Drop for Clipboard {
    fn drop(&mut self) {
        unsafe {
            CloseClipboard();
        }
    }
}

struct Block(*mut c_void, u32);
impl Drop for Block {
    fn drop(&mut self) {
        if self.0.is_null() {
            return;
        }
        unsafe {
            if self.1 == 2 {
                DeleteObject(self.0);
            } else {
                GlobalFree(self.0);
            }
        }
    }
}

// Duplicate supported formats before sending Ctrl+C, so a failed allocation never
// leaves the original clipboard empty. Non-text handles cannot be copied as bytes.
fn backup() -> Result<Vec<(u32, Block)>, String> {
    let mut saved = Vec::new();
    let mut format = 0;
    unsafe {
        loop {
            format = EnumClipboardFormats(format);
            if format == 0 {
                return Ok(saved);
            }
            let handle = GetClipboardData(format);
            if handle.is_null() {
                continue;
            }
            // CF_BITMAP is a GDI object. Registered formats (including HTML/RTF)
            // and the listed standard formats carry global memory handles.
            if format == 2 {
                let image = CopyImage(handle, IMAGE_BITMAP, 0, 0, LR_CREATEDIBSECTION);
                if image.is_null() {
                    return Err("无法暂存剪贴板图片。".into());
                }
                saved.push((format, Block(image, format)));
                continue;
            }
            if !matches!(format, 1 | 7 | 8 | 13 | 15 | 16 | 17 | 0xc000..=0xffff) {
                // 跳过无法按全局内存块直接拷贝的特殊/自定义句柄，避免直接拒译
                continue;
            }
            let size = GlobalSize(handle);
            if size == 0 || size > 32 * 1024 * 1024 {
                continue;
            }
            let raw_block = GlobalAlloc(GMEM_MOVEABLE, size);
            if raw_block.is_null() {
                return Err("剪贴板暂存失败。".into());
            }
            let block = Block(raw_block, format);
            let dst = GlobalLock(block.0);
            if dst.is_null() {
                return Err("剪贴板暂存失败。".into());
            }
            let src = GlobalLock(handle);
            if !src.is_null() {
                std::ptr::copy_nonoverlapping(src.cast::<u8>(), dst.cast::<u8>(), size);
                GlobalUnlock(handle);
            }
            GlobalUnlock(block.0);
            if src.is_null() {
                return Err("当前剪贴板内容无法读取。".into());
            }
            saved.push((format, block));
        }
    }
}
fn restore_clipboard(saved: Vec<(u32, Block)>) -> Result<(), String> {
    unsafe {
        if EmptyClipboard() == 0 {
            return Err("无法恢复原剪贴板。".into());
        }
        let mut failed = false;
        for (format, block) in saved {
            if SetClipboardData(format, block.0).is_null() {
                failed = true;
            } else {
                std::mem::forget(block);
            }
        }
        if failed {
            Err("部分剪贴板格式恢复失败。".into())
        } else {
            Ok(())
        }
    }
}
fn copied_text() -> String {
    unsafe {
        let h = GetClipboardData(13);
        if h.is_null() {
            return String::new();
        }
        let p = GlobalLock(h).cast::<u16>();
        if p.is_null() {
            return String::new();
        }
        let bytes = std::slice::from_raw_parts(p, (GlobalSize(h) / 2).min(2 * LIMIT + 2));
        let text = String::from_utf16_lossy(
            &bytes[..bytes.iter().position(|c| *c == 0).unwrap_or(bytes.len())],
        );
        GlobalUnlock(h);
        text
    }
}
fn any_modifier_down() -> bool {
    const MODIFIERS: [i32; 5] = [
        VK_MENU as i32,
        VK_CONTROL as i32,
        VK_SHIFT as i32,
        VK_LWIN as i32,
        VK_RWIN as i32,
    ];
    unsafe { MODIFIERS.iter().any(|&vk| GetAsyncKeyState(vk) < 0) }
}

fn copy_selection(owner: HWND, front: HWND) -> Result<String, String> {
    unsafe {
        let until = Instant::now() + Duration::from_millis(800);
        while any_modifier_down() && Instant::now() < until {
            thread::sleep(Duration::from_millis(12));
        }
        if GetForegroundWindow() != front {
            return Err("前台窗口已切换，请重新选词。".into());
        }
        if any_modifier_down() {
            return Err("请松开快捷键修饰键后重试。".into());
        }
        let (saved, before) = {
            let _open = Clipboard::open(owner)?;
            (backup()?, GetClipboardSequenceNumber())
        };
        let keys = [
            (VK_CONTROL, 0),
            (0x43, 0),
            (0x43, KEYEVENTF_KEYUP),
            (VK_CONTROL, KEYEVENTF_KEYUP),
        ]
        .map(|(key, flags)| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: key,
                    dwFlags: flags,
                    ..Default::default()
                },
            },
        });
        if SendInput(4, keys.as_ptr(), size_of::<INPUT>() as i32) != 4 {
            return Err("此应用未允许读取选区。".into());
        }
        let until = Instant::now() + Duration::from_millis(700);
        while GetClipboardSequenceNumber() == before {
            if Instant::now() >= until {
                return Err("请先选中文字，再按划词翻译快捷键。".into());
            }
            thread::sleep(Duration::from_millis(12));
        }
        let _open = Clipboard::open(owner)?;
        if GetForegroundWindow() != front {
            let _ = restore_clipboard(saved);
            return Err("前台应用已变化，请重新选词。".into());
        }
        let mut front_pid = 0;
        let mut clipboard_pid = 0;
        GetWindowThreadProcessId(front, &mut front_pid);
        let clip_owner = GetClipboardOwner();
        if !clip_owner.is_null() {
            GetWindowThreadProcessId(clip_owner, &mut clipboard_pid);
        }
        // 部分 Electron/UWP 或剪贴板工具会导致 owner 暂为空或非前台进程，仅在可读取文本为空时报错
        let text = copied_text();
        let _ = restore_clipboard(saved);
        if text.trim().is_empty() && clipboard_pid != 0 && clipboard_pid != front_pid {
            return Err("前台应用或剪贴板已变化，请重新选词。".into());
        }
        Ok(text)
    }
}

pub fn selection(owner: HWND) -> Result<String, String> {
    let front = unsafe { GetForegroundWindow() };
    let text = match accessible_selection() {
        Ok(None) => return Err("密码输入框不支持划词。".into()),
        Ok(Some(text)) if !text.trim().is_empty() => text,
        _ => {
            let _exclusive = crate::pet_clipboard::translation_copy()?;
            copy_selection(owner, front)?
        }
    };
    let text = clean_extracted_text(&text);
    if text.is_empty() {
        return Err("请先选中文字，再按划词翻译快捷键。".into());
    }
    if text.chars().count() > LIMIT {
        return Err(format!("一次最多翻译 {LIMIT} 个字符，请缩小选区。"));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::clean_extracted_text;

    #[test]
    fn clean_merges_soft_line_breaks_and_hyphenation() {
        let raw = "This is a long sen-\ntence split across\nmultiple lines.\n\nSecond paragraph.";
        assert_eq!(
            clean_extracted_text(raw),
            "This is a long sentence split across multiple lines.\n\nSecond paragraph."
        );
    }

    #[test]
    fn clean_joins_cjk_lines_without_extra_spaces() {
        let raw = "这是一段被折行的\n中文文本，应该直接\n拼接在一起。";
        assert_eq!(
            clean_extracted_text(raw),
            "这是一段被折行的中文文本，应该直接拼接在一起。"
        );
    }
}
