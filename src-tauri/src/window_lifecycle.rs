use tauri::{
    AppHandle, Manager, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

pub fn report_host_error(message: &str) {
    log::error!("桌面宿主失败，具体原因已显示在宿主错误对话框。");
    if let Err(error) = write_early_host_error(message) {
        eprintln!("Moon: {message}\n早期日志未能保存：{error}");
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};
        let title: Vec<u16> = "Moon".encode_utf16().chain(Some(0)).collect();
        let text: Vec<u16> = message
            .replace('\0', "")
            .encode_utf16()
            .chain(Some(0))
            .collect();
        // The UTF-16 buffers are terminated and remain alive for the synchronous dialog.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
    #[cfg(not(windows))]
    eprintln!("Moon: {message}");
}

fn write_early_host_error(message: &str) -> Result<(), String> {
    use std::{fs, path::PathBuf};
    let base = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .ok_or("开发项目目录无效。")?
            .join(".dev/moon")
    } else {
        std::env::current_exe()
            .map_err(|_| "程序路径不可读。")?
            .parent()
            .ok_or("程序目录无效。")?
            .to_path_buf()
    };
    let directory = base.join(".moon-control/startup/logs");
    crate::storage::reject_links(&directory)?;
    fs::create_dir_all(&directory).map_err(|_| "控制日志目录不可写。")?;
    crate::storage::reject_links(&directory)?;
    let canonical_base = dunce::canonicalize(&base).map_err(|_| "日志根目录不可读。")?;
    let canonical_directory = dunce::canonicalize(&directory).map_err(|_| "日志目录不可读。")?;
    if canonical_directory != canonical_base.join(".moon-control/startup/logs") {
        return Err("日志目录超出当前控制目录。".into());
    }
    crate::diagnostics::write_early(&directory, message)
        .map_err(|_| "早期诊断日志未能落盘。".into())
}

pub fn startup_background_color() -> tauri::window::Color {
    #[cfg(not(windows))]
    let dark = false;
    #[cfg(windows)]
    let dark = {
        use windows_core::w;
        use windows_sys::Win32::{
            Foundation::ERROR_SUCCESS,
            System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW},
        };
        let mut light_theme = 1u32;
        let mut bytes = size_of::<u32>() as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize").as_ptr(),
                w!("AppsUseLightTheme").as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&mut light_theme as *mut u32).cast(),
                &mut bytes,
            )
        };
        status == ERROR_SUCCESS && light_theme == 0
    };
    if dark {
        tauri::window::Color(0x12, 0x15, 0x1d, 0xff)
    } else {
        tauri::window::Color(0xf8, 0xf9, 0xfb, 0xff)
    }
}

pub fn show_main(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Moon 主窗口不存在。")?;
    window
        .unminimize()
        .map_err(|error| format!("无法恢复 Moon：{error}"))?;
    window
        .show()
        .map_err(|error| format!("无法显示 Moon：{error}"))?;
    window
        .set_focus()
        .map_err(|error| format!("无法聚焦 Moon：{error}"))?;
    Ok(())
}

pub fn setup_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if app.tray_by_id("moon-tray").is_some() {
        return Ok(());
    }
    let open = MenuItem::with_id(app, "open", "打开 Moon", true, None::<&str>)?;
    let pet_overlay = MenuItem::with_id(
        app,
        "pet_overlay",
        "启用/停用桌面浮窗插件",
        true,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "退出 Moon", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &pet_overlay, &quit])?;
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or("Moon 应用图标缺失。")?;
    // Create the recovery entry before intercepting CloseRequested.
    TrayIconBuilder::with_id("moon-tray")
        .tooltip("Moon")
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => {
                if let Err(error) = show_main(app) {
                    report_host_error(&error);
                }
            }
            "pet_overlay" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = crate::pet_overlay::configure_plugin(app, None).await {
                        report_host_error(&error);
                    }
                });
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                if let Err(error) = show_main(tray.app_handle()) {
                    report_host_error(&error);
                }
            }
        })
        .build(app)?;
    Ok(())
}

/// 启动期关闭真正退出，只有实际ready后才隐藏到托盘；不能注册两套互相冲突的关闭回调。
pub fn setup_boot(app: &AppHandle) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or("Moon 主窗口不存在。")?;
    let close_window = window.clone();
    let app = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            if app
                .try_state::<std::sync::Arc<crate::boot::BootRuntime>>()
                .is_some_and(|boot| boot.ready())
            {
                if close_window.hide().is_err() {
                    report_host_error("无法隐藏Moon到托盘，请通过菜单退出。");
                }
            } else {
                app.exit(0);
            }
        }
    });
    Ok(())
}
