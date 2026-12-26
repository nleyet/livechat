//! Ce qui dépend du système.

use tauri::{AppHandle, PhysicalPosition, WebviewWindow};

/// Les médias démarrent seuls, avec le son.
const BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion";

/// Donner des options à WebView2 lui fait ignorer celles de sa variable
/// d'environnement, dont le test de mise à jour a besoin : on les remet.
pub fn browser_args() -> String {
    let extra = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
    format!("{BROWSER_ARGS} {extra}").trim_end().to_owned()
}

#[cfg(not(feature = "test-port"))]
pub fn cursor_position(app: &AppHandle) -> Option<PhysicalPosition<f64>> {
    app.cursor_position().ok()
}

/// Les tests peuvent poser une fausse souris.
#[cfg(feature = "test-port")]
pub fn cursor_position(app: &AppHandle) -> Option<PhysicalPosition<f64>> {
    let fake = *crate::test_port::CURSOR.lock().unwrap();
    fake.or_else(|| app.cursor_position().ok())
}

#[cfg(windows)]
pub use windows_only::*;

#[cfg(windows)]
mod windows_only {
    use super::WebviewWindow;
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, WebResourceRequestedEventHandler,
    };
    use windows::{
        Win32::UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON},
            WindowsAndMessaging::{
                GWL_EXSTYLE, GetSystemMetrics, GetWindowLongPtrW, HWND_TOPMOST, SM_SWAPBUTTON, SW_HIDE, SWP_NOACTIVATE,
                SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowLongPtrW, SetWindowPos, ShowWindow, WS_EX_LAYERED,
                WS_EX_TRANSPARENT,
            },
        },
        core::{HSTRING, w},
    };

    // Tauri ne sait pas montrer une fenêtre sans lui donner le clavier. Et comme il ne
    // sait pas que nous l'avons montrée, `hide` ne ferait rien et
    // `set_ignore_cursor_events` la cacherait : tout passe donc par Windows.

    /// Montre la fenêtre sans prendre le clavier au jeu ou à l'appli en cours.
    pub fn show_on_top(window: &WebviewWindow) {
        if let Ok(hwnd) = window.hwnd() {
            let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW;
            unsafe {
                let _ = SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags);
            }
        }
    }

    pub fn hide(window: &WebviewWindow) {
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
        }
    }

    pub fn is_mouse_pressed() -> bool {
        unsafe {
            let main = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { VK_RBUTTON } else { VK_LBUTTON };
            GetAsyncKeyState(main.0.into()) != 0
        }
    }

    pub fn set_click_through(window: &WebviewWindow, enabled: bool) {
        if let Ok(hwnd) = window.hwnd() {
            let through = (WS_EX_TRANSPARENT | WS_EX_LAYERED).0 as isize;
            unsafe {
                let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                let style = if enabled { style | through } else { style & !through };
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style);
            }
        }
    }

    /// YouTube (erreur 153) et TikTok (erreur 2005) refusent les lecteurs intégrés
    /// qui ne s'identifient pas. Une appli de bureau doit donner son identifiant
    /// dans l'en-tête Referer.
    pub fn identify_to_players(window: &WebviewWindow) {
        let identified = window.with_webview(|webview| unsafe {
            let add = || -> windows::core::Result<()> {
                let view = webview.controller().CoreWebView2()?;
                for url in ["https://www.youtube-nocookie.com/embed/*", "https://www.tiktok.com/player/*"] {
                    view.AddWebResourceRequestedFilter(&HSTRING::from(url), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
                }
                let handler = WebResourceRequestedEventHandler::create(Box::new(|_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let request = args.Request()?;
                    let mut uri = windows::core::PWSTR::null();
                    request.Uri(&mut uri)?;
                    let uri = webview2_com::take_pwstr(uri);
                    if uri.contains("/embed/") || uri.contains("/player/") {
                        request.Headers()?.SetHeader(w!("Referer"), w!("https://fr.lenyet.livechat/"))?;
                    }
                    Ok(())
                }));
                let mut token = 0;
                view.add_WebResourceRequested(&handler, &mut token)
            };
            if let Err(error) = add() {
                eprintln!("Identification auprès des lecteurs : {error}");
            }
        });
        if let Err(error) = identified {
            eprintln!("Identification auprès des lecteurs : {error}");
        }
    }
}

#[cfg(not(windows))]
pub fn show_on_top(window: &WebviewWindow) {
    let _ = window.show();
    let _ = window.set_always_on_top(true);
}

#[cfg(not(windows))]
pub fn hide(window: &WebviewWindow) {
    let _ = window.hide();
}

/// La fonction de Tauri laisse la fenêtre insensible quand on veut la rendre
/// de nouveau cliquable.
#[cfg(not(windows))]
pub fn set_click_through(window: &WebviewWindow, enabled: bool) {
    use gtk::{cairo::{RectangleInt, Region}, prelude::*};
    let shown = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Some(surface) = shown.gtk_window().ok().and_then(|w| w.window()) else { return };
        let area = if enabled {
            Region::create()
        } else {
            Region::create_rectangle(&RectangleInt::new(0, 0, surface.width(), surface.height()))
        };
        surface.input_shape_combine_region(&area, 0, 0);
    });
}

/// Sous Linux, le clic arrive toujours à la page : elle s'en occupe.
#[cfg(not(windows))]
pub fn is_mouse_pressed() -> bool {
    false
}

#[cfg(not(windows))]
pub fn identify_to_players(_window: &WebviewWindow) {}
