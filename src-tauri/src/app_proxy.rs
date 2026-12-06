use crate::{
    desktop_contract_generated::{IssueCode, ProxyMode, ProxyPreferences, RecoveryAction},
    desktop_runtime::{DesktopResult, issue},
    storage,
};
use std::{io::ErrorKind, path::Path, process::Command, sync::OnceLock};
use tauri::Url;

static ACTIVE: OnceLock<ProxyPreferences> = OnceLock::new();
const PROXY_ENV: [&str; 6] = [
    "http_proxy",
    "HTTP_PROXY",
    "https_proxy",
    "HTTPS_PROXY",
    "all_proxy",
    "ALL_PROXY",
];
const LOOPBACK: &str = "localhost,127.0.0.1,[::1]";

fn system_default() -> ProxyPreferences {
    ProxyPreferences {
        mode: ProxyMode::System,
        url: String::new(),
    }
}

pub fn initialize(directory: &Path) {
    let _ = ACTIVE.set(read(directory).unwrap_or_else(|_| system_default()));
}

pub fn active() -> &'static ProxyPreferences {
    ACTIVE.get_or_init(system_default)
}

pub fn read(directory: &Path) -> DesktopResult<ProxyPreferences> {
    match std::fs::read(directory.join("network-proxy.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| {
                issue(
                    IssueCode::Validation,
                    "代理设置文件格式有误。",
                    RecoveryAction::Retry,
                )
            })
            .and_then(normalize),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(system_default()),
        Err(_) => Err(issue(
            IssueCode::Permission,
            "无法读取代理设置。",
            RecoveryAction::Retry,
        )),
    }
}

fn normalize(mut input: ProxyPreferences) -> DesktopResult<ProxyPreferences> {
    if input.mode == ProxyMode::Manual {
        let value = input.url.trim();
        let proxy = Url::parse(value).ok().filter(|url| {
            url.scheme() == "http"
                && url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/"
                && url.query().is_none()
                && url.fragment().is_none()
        });
        let Some(proxy) = proxy else {
            return Err(issue(
                IssueCode::Validation,
                "请输入 HTTP 代理地址，例如 http://127.0.0.1:7890。",
                RecoveryAction::Retry,
            ));
        };
        input.url = proxy.to_string();
    } else {
        input.url.clear();
    }
    Ok(input)
}

pub fn save(directory: &Path, input: ProxyPreferences) -> DesktopResult<ProxyPreferences> {
    let input = normalize(input)?;
    storage::atomic_json(&directory.join("network-proxy.json"), &input).map_err(|_| {
        issue(
            IssueCode::Permission,
            "无法保存代理设置。",
            RecoveryAction::Retry,
        )
    })?;
    Ok(input)
}

pub fn configure_node(command: &mut Command) {
    let settings = active();
    if settings.mode != ProxyMode::System {
        for key in PROXY_ENV {
            command.env_remove(key);
        }
    }
    let mut bypass = std::env::var("no_proxy")
        .or_else(|_| std::env::var("NO_PROXY"))
        .unwrap_or_default();
    match settings.mode {
        ProxyMode::Direct => bypass = "*".into(),
        ProxyMode::Manual => {
            bypass.clear();
            command.env("HTTP_PROXY", &settings.url);
            command.env("HTTPS_PROXY", &settings.url);
        }
        ProxyMode::System => {
            #[cfg(windows)]
            if !PROXY_ENV[..4]
                .iter()
                .any(|key| std::env::var_os(key).is_some_and(|value| !value.is_empty()))
                && let Some((http, https, exceptions)) = windows_system_proxy()
            {
                if let Some(url) = http {
                    command.env("HTTP_PROXY", url);
                }
                if let Some(url) = https {
                    command.env("HTTPS_PROXY", url);
                }
                bypass = format!("{bypass},{exceptions}");
            }
        }
    }
    let bypass = if settings.mode == ProxyMode::Direct {
        command.env_remove("NODE_USE_ENV_PROXY");
        bypass
    } else {
        command.env("NODE_USE_ENV_PROXY", "1");
        if bypass.split(',').any(|entry| entry.trim() == "*") {
            "*".into()
        } else {
            format!("{LOOPBACK},{bypass}")
        }
    };
    command.env("NO_PROXY", &bypass).env("no_proxy", bypass);
}

#[cfg(windows)]
fn windows_system_proxy() -> Option<(Option<String>, Option<String>, String)> {
    use windows_core::PWSTR;
    use windows_sys::Win32::{
        Foundation::GlobalFree,
        Networking::WinHttp::{
            WINHTTP_CURRENT_USER_IE_PROXY_CONFIG, WinHttpGetIEProxyConfigForCurrentUser,
        },
    };

    fn take_string(pointer: *mut u16) -> String {
        if pointer.is_null() {
            return String::new();
        }
        // WinHTTP returns a NUL-terminated string allocated with GlobalAlloc.
        unsafe {
            let value = PWSTR(pointer).to_string().unwrap_or_default();
            GlobalFree(pointer.cast());
            value
        }
    }

    fn proxy_url(server: &str) -> Option<String> {
        let server = server.trim();
        if server.is_empty() {
            return None;
        }
        let uri = if server.contains("://") {
            server.to_owned()
        } else {
            format!("http://{server}")
        };
        Url::parse(&uri)
            .ok()
            .filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
            .map(|url| url.to_string())
    }

    let mut configuration = WINHTTP_CURRENT_USER_IE_PROXY_CONFIG::default();
    if unsafe { WinHttpGetIEProxyConfigForCurrentUser(&mut configuration) } == 0 {
        return None;
    }
    drop(take_string(configuration.lpszAutoConfigUrl));
    let proxies = take_string(configuration.lpszProxy);
    let bypass = take_string(configuration.lpszProxyBypass);
    if proxies.is_empty() {
        return None;
    }
    let (http, https) = if proxies.contains('=') {
        let for_protocol = |scheme: &str| {
            proxies
                .split(';')
                .filter_map(|item| item.split_once('='))
                .find(|(key, _)| key.trim().eq_ignore_ascii_case(scheme))
                .and_then(|(_, value)| proxy_url(value))
        };
        (for_protocol("http"), for_protocol("https"))
    } else {
        let url = proxy_url(&proxies);
        (url.clone(), url)
    };
    Some((http, https, bypass.replace(';', ",")))
}
