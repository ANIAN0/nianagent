//! 截图贴图全局快捷键的 Rust 原生监听（遵循铁律二：OS 常驻收归 Rust）。
//! 仅在用户实际按下快捷键时向 Node 宿主派发动作，空闲期零 PowerShell/.NET 常驻。
use std::{
    sync::{Arc, mpsc},
    thread,
};
use windows_sys::Win32::{
    Foundation::GetLastError,
    System::Threading::GetCurrentThreadId,
    UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*},
};

const ERROR_HOTKEY_ALREADY_REGISTERED: u32 = 1409;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct HotkeySpec {
    id: i32,
    name: &'static str,
    mods: u32,
    vk: u32,
}

const HOTKEYS: [HotkeySpec; 4] = [
    HotkeySpec {
        id: 1,
        name: "F1",
        mods: MOD_NOREPEAT,
        vk: VK_F1 as u32,
    },
    HotkeySpec {
        id: 2,
        name: "F3",
        mods: MOD_NOREPEAT,
        vk: VK_F3 as u32,
    },
    HotkeySpec {
        id: 3,
        name: "Shift+F3",
        mods: MOD_NOREPEAT | MOD_SHIFT,
        vk: VK_F3 as u32,
    },
    HotkeySpec {
        id: 4,
        name: "Ctrl+Alt+F3",
        mods: MOD_NOREPEAT | MOD_CONTROL | MOD_ALT,
        vk: VK_F3 as u32,
    },
];

type TriggerCallback = Arc<dyn Fn(i32) + Send + Sync>;
type ControlJob = (bool, Box<dyn FnOnce(Result<(), String>) + Send>);

pub struct Controller {
    tx: Option<mpsc::Sender<ControlJob>>,
}

impl Controller {
    pub fn new(on_trigger: impl Fn(i32) + Send + Sync + 'static) -> Self {
        let on_trigger: TriggerCallback = Arc::new(on_trigger);
        let (tx, rx) = mpsc::channel::<ControlJob>();
        let _ = thread::Builder::new()
            .name("moon-screen-pin-ctl".into())
            .spawn(move || {
                let mut listener = Listener::new(on_trigger);
                while let Ok((enabled, reply)) = rx.recv() {
                    reply(listener.configure(enabled));
                }
            });
        Self { tx: Some(tx) }
    }

    pub fn configure(
        &self,
        enabled: bool,
        reply: impl FnOnce(Result<(), String>) + Send + 'static,
    ) {
        if let Some(tx) = &self.tx {
            if let Err(err) = tx.send((enabled, Box::new(reply))) {
                (err.0.1)(Err("截图快捷键控制线程已退出。".into()));
            }
        } else {
            reply(Err("截图快捷键控制线程未就绪。".into()));
        }
    }
}

impl Drop for Controller {
    fn drop(&mut self) {
        self.tx.take();
    }
}

pub struct Listener {
    on_trigger: TriggerCallback,
    worker: Option<(u32, thread::JoinHandle<()>)>,
}

impl Listener {
    pub fn new(on_trigger: TriggerCallback) -> Self {
        Self {
            on_trigger,
            worker: None,
        }
    }

    pub fn configure(&mut self, enabled: bool) -> Result<(), String> {
        if enabled && self.worker.is_none() {
            let (tx, rx) = mpsc::sync_channel(1);
            let on_trigger = self.on_trigger.clone();
            let worker = thread::Builder::new()
                .name("moon-screen-pin".into())
                .spawn(move || run(tx, on_trigger))
                .map_err(|_| "无法创建截图快捷键线程。")?;
            let id = rx.recv().map_err(|_| "截图快捷键监听初始化失败。")??;
            self.worker = Some((id, worker));
        } else if !enabled
            && let Some((id, worker)) = self.worker.take()
        {
            unsafe {
                PostThreadMessageW(id, WM_QUIT, 0, 0);
            }
            worker.join().map_err(|_| "截图快捷键线程退出异常。")?;
        }
        Ok(())
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        let _ = self.configure(false);
    }
}

fn format_register_error(name: &str, last_error: u32) -> String {
    if last_error == ERROR_HOTKEY_ALREADY_REGISTERED {
        format!("{name} 已被占用，请释放快捷键后重新启用。")
    } else {
        "无法注册桌面截图快捷键。".into()
    }
}

fn run(ready: mpsc::SyncSender<Result<u32, String>>, on_trigger: TriggerCallback) {
    unsafe {
        // 确保线程消息队列已创建，以便 PostThreadMessageW(WM_QUIT) 立即可达。
        let mut msg: MSG = std::mem::zeroed();
        PeekMessageW(&mut msg, std::ptr::null_mut(), WM_USER, WM_USER, PM_NOREMOVE);

        let mut registered: Vec<i32> = Vec::with_capacity(HOTKEYS.len());
        for spec in HOTKEYS {
            if RegisterHotKey(std::ptr::null_mut(), spec.id, spec.mods, spec.vk) == 0 {
                let err = GetLastError();
                for id in registered {
                    UnregisterHotKey(std::ptr::null_mut(), id);
                }
                let _ = ready.send(Err(format_register_error(spec.name, err)));
                return;
            }
            registered.push(spec.id);
        }

        let thread_id = GetCurrentThreadId();
        let _ = ready.send(Ok(thread_id));

        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            if msg.message == WM_HOTKEY {
                let action = msg.wParam as i32;
                if (1..=4).contains(&action) {
                    on_trigger(action);
                }
            }
        }

        for id in registered {
            UnregisterHotKey(std::ptr::null_mut(), id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hotkeys_match_contract() {
        assert_eq!(HOTKEYS.len(), 4);
        assert_eq!(HOTKEYS[0].id, 1);
        assert_eq!(HOTKEYS[0].name, "F1");
        assert_eq!(HOTKEYS[1].id, 2);
        assert_eq!(HOTKEYS[1].name, "F3");
        assert_eq!(HOTKEYS[2].id, 3);
        assert_eq!(HOTKEYS[2].name, "Shift+F3");
        assert_eq!(HOTKEYS[3].id, 4);
        assert_eq!(HOTKEYS[3].name, "Ctrl+Alt+F3");
    }

    #[test]
    fn busy_error_mentions_hotkey_name() {
        assert_eq!(
            format_register_error("F1", ERROR_HOTKEY_ALREADY_REGISTERED),
            "F1 已被占用，请释放快捷键后重新启用。"
        );
        assert_eq!(
            format_register_error("F1", 5),
            "无法注册桌面截图快捷键。"
        );
    }
}
