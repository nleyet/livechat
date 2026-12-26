//! Porte de test, absente des versions publiées : une page HTTP locale qui
//! exécute du JavaScript dans les fenêtres et décrit leur état.

use std::sync::Mutex;

use serde_json::{Value, json};
use tauri::{AppHandle, Manager, PhysicalPosition};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::mpsc,
    time::{Duration, timeout},
};

pub static CURSOR: Mutex<Option<PhysicalPosition<f64>>> = Mutex::new(None);

pub fn start(app: AppHandle) {
    let Some(port) = std::env::var("LIVECHAT_TEST_PORT").ok().and_then(|p| p.parse::<u16>().ok()) else { return };
    tauri::async_runtime::spawn(async move {
        let listener = TcpListener::bind(("127.0.0.1", port)).await.expect("port de test libre");
        while let Ok((stream, _)) = listener.accept().await {
            tauri::async_runtime::spawn(serve(app.clone(), stream));
        }
    });
}

async fn serve(app: AppHandle, mut stream: TcpStream) -> Option<()> {
    let mut data = Vec::new();
    let body = loop {
        let mut chunk = [0; 4096];
        let read = stream.read(&mut chunk).await.ok().filter(|n| *n > 0)?;
        data.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&data);
        let Some((head, _)) = text.split_once("\r\n\r\n") else { continue };
        let length = head.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length:")?.trim().parse::<usize>().ok());
        let start = head.len() + 4;
        if data.len() >= start + length.unwrap_or(0) {
            break data.split_off(start);
        }
    };
    let answer = answer(&app, &serde_json::from_slice(&body).ok()?).await.to_string();
    let head = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", answer.len());
    stream.write_all((head + &answer).as_bytes()).await.ok()
}

async fn answer(app: &AppHandle, request: &Value) -> Value {
    match request["do"].as_str().unwrap_or_default() {
        "windows" => app
            .webview_windows()
            .into_iter()
            .map(|(label, window)| {
                let (at, size) = (window.outer_position().unwrap_or_default(), window.inner_size().unwrap_or_default());
                let state = json!({
                    "visible": window.is_visible().unwrap_or(false), "x": at.x, "y": at.y,
                    "width": size.width, "height": size.height, "scale": window.scale_factor().unwrap_or(1.0),
                });
                (label, state)
            })
            .collect::<serde_json::Map<_, _>>()
            .into(),
        "area" => {
            let area = app.primary_monitor().ok().flatten().map(|m| *m.work_area());
            area.map_or(Value::Null, |a| json!({ "x": a.position.x, "y": a.position.y }))
        }
        "eval" => {
            let Some(window) = app.get_webview_window(request["window"].as_str().unwrap_or_default()) else { return Value::Null };
            let (sender, mut result) = mpsc::unbounded_channel();
            let script = request["script"].as_str().unwrap_or_default().to_owned();
            if window.eval_with_callback(script, move |text| drop(sender.send(text))).is_err() {
                return Value::Null;
            }
            let text = timeout(Duration::from_secs(3), result.recv()).await.ok().flatten().unwrap_or_default();
            serde_json::from_str(&text).unwrap_or(Value::Null)
        }
        "cursor" => {
            let point = request["x"].as_f64().zip(request["y"].as_f64());
            *CURSOR.lock().unwrap() = point.map(|(x, y)| PhysicalPosition::new(x, y));
            Value::Null
        }
        "close" => {
            if let Some(window) = app.get_webview_window(request["window"].as_str().unwrap_or_default()) {
                let _ = window.close();
            }
            Value::Null
        }
        "quit" => {
            app.exit(0);
            Value::Null
        }
        _ => Value::Null,
    }
}
