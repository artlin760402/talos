//! Vault fill into the native sidebar — the Rust half of the key button.
//!
//! Security contract: the saved password NEVER enters dashboard JS.
//! The dashboard only lists vault metadata (labels/identifiers/origins)
//! and hands this module an opaque handle plus a one-shot gateway WS
//! auth URL. Rust opens its own WebSocket to the gateway, sends
//! `vault.preview.fill`, and answers the backend's `preview.act`
//! evaluate requests by running the backend-built script in the
//! sidebar child webview via `eval_with_callback`. The secret-bearing
//! script exists only in Rust memory and in the sidebar page; it is
//! never logged, stored, or returned to the dashboard (the result
//! carries counts/origin only, exactly like Desktop).
//!
//! Pinning: before every evaluate, the sidebar's CURRENT url origin
//! must equal the origin the user picked the login for (exact
//! scheme/host/port). A navigation away refuses the evaluate instead
//! of filling another site. The backend additionally re-asserts the
//! origin inside the page and nonce-binds the fields.
//!
//! Transport: a minimal RFC 6455 client over TcpStream, `ws://` only
//! (the loopback dashboard). A `wss://` dashboard is refused rather
//! than silently downgraded; no TLS stack is linked for this path.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::SIDEBAR_LABEL;

const FILL_REQUEST_ID: &str = "talos-vault-fill";
const OVERALL_TIMEOUT: Duration = Duration::from_secs(60);
const EVAL_TIMEOUT: Duration = Duration::from_secs(15);
/// Refuse absurd frames; a fill script is a few KB.
const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;

/// Exact origin (`scheme://host[:port]`) of an http(s) URL, else None.
/// Default ports normalize away, matching the browser `URL.origin`
/// the dashboard and the vault's saved origins use.
pub fn http_origin(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw).ok()?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return None;
    }
    let host = url.host_str()?;
    match url.port() {
        Some(port) => Some(format!("{}://{}:{}", url.scheme(), host, port)),
        None => Some(format!("{}://{}", url.scheme(), host)),
    }
}

/// Validate the gateway WS URL the dashboard built: `ws://`, path
/// ending `/api/ws`, and the same host:port as the dashboard this
/// shell loaded — Rust must never be pointed at an arbitrary server.
pub fn validate_ws_url(ws_url: &str, dashboard_url: &str) -> Result<url::Url, String> {
    let ws = url::Url::parse(ws_url).map_err(|_| "bad gateway url".to_string())?;
    if ws.scheme() == "wss" {
        return Err(
            "vault fill needs the loopback (ws://) dashboard; wss:// is not supported".into(),
        );
    }
    if ws.scheme() != "ws" {
        return Err("bad gateway url".into());
    }
    if !ws.path().ends_with("/api/ws") {
        return Err("bad gateway url".into());
    }
    let dash = url::Url::parse(dashboard_url).map_err(|_| "bad dashboard url".to_string())?;
    let same_host = ws.host_str() == dash.host_str();
    let same_port = ws.port_or_known_default() == dash.port_or_known_default();
    if !same_host || !same_port {
        return Err("gateway url does not match the dashboard".into());
    }
    Ok(ws)
}

/// One inbound `preview.act` vault operation, narrowed.
#[derive(Debug, PartialEq)]
pub enum PreviewVaultOp {
    Evaluate {
        id: String,
        expression: String,
    },
    Close {
        id: String,
    },
    /// Anything else: answer with a fixed failure, never echo input.
    Refuse {
        id: String,
    },
}

/// Narrow a server frame to a preview vault op for OUR target.
/// Returns None for frames that are not `preview.act` requests
/// (events, the fill response is handled by the caller).
pub fn parse_preview_vault_op(frame: &Value, target: &str) -> Option<PreviewVaultOp> {
    if frame.get("method").and_then(Value::as_str) != Some("preview.act") {
        return None;
    }
    let id = frame.get("id").and_then(Value::as_str)?.to_string();
    let vault = frame.get("params").and_then(|p| p.get("vault"));
    let operation = vault
        .and_then(|v| v.get("operation"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let frame_target = vault
        .and_then(|v| v.get("target"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if frame_target != target {
        return Some(PreviewVaultOp::Refuse { id });
    }
    match operation {
        "evaluate" => {
            let expression = vault
                .and_then(|v| v.get("expression"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if expression.is_empty() {
                Some(PreviewVaultOp::Refuse { id })
            } else {
                Some(PreviewVaultOp::Evaluate { id, expression })
            }
        }
        "close" => Some(PreviewVaultOp::Close { id }),
        _ => Some(PreviewVaultOp::Refuse { id }),
    }
}

/// The JSON-RPC response frame answering a `preview.act` request:
/// `{ value: JSON.stringify(result) }`, exactly Desktop's shape.
pub fn preview_act_response(id: &str, result: &Value) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": { "value": result.to_string() },
    })
    .to_string()
}

fn fixed_failure() -> Value {
    json!({ "success": false, "error": "The sidebar page could not complete the vault action." })
}

// ── Minimal RFC 6455 client (text frames, client masking) ──────────

struct WsClient {
    stream: TcpStream,
    buf: Vec<u8>,
}

impl WsClient {
    fn connect(url: &url::Url) -> Result<Self, String> {
        let host = url.host_str().ok_or("bad gateway url")?;
        let port = url.port_or_known_default().unwrap_or(80);
        let addr = format!("{host}:{port}");
        let mut stream = TcpStream::connect(&addr)
            .map_err(|_| "could not connect to the gateway".to_string())?;
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .map_err(|_| "gateway socket error".to_string())?;
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .map_err(|_| "gateway socket error".to_string())?;

        // Sec-WebSocket-Key: 16 random bytes, base64. Randomness only
        // needs to be unpredictable enough for the handshake nonce;
        // derive it from time+pid+address without a rand dependency.
        let nonce = {
            let seed = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
                ^ ((std::process::id() as u128) << 64);
            let mut bytes = [0u8; 16];
            let mut x = seed | 1;
            for b in &mut bytes {
                // xorshift128-ish scramble; handshake nonce only.
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                *b = (x >> 64) as u8;
            }
            base64_encode(&bytes)
        };
        let path = match url.query() {
            Some(q) => format!("{}?{}", url.path(), q),
            None => url.path().to_string(),
        };
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: {addr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {nonce}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        stream
            .write_all(request.as_bytes())
            .map_err(|_| "gateway handshake failed".to_string())?;

        // Read headers up to the blank line; keep any frame bytes that
        // arrived in the same packet.
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        let header_end = loop {
            if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
                break pos + 4;
            }
            if buf.len() > 64 * 1024 {
                return Err("gateway handshake failed".into());
            }
            let n = stream
                .read(&mut chunk)
                .map_err(|_| "gateway handshake failed".to_string())?;
            if n == 0 {
                return Err("gateway handshake failed".into());
            }
            buf.extend_from_slice(&chunk[..n]);
        };
        let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
        if !head.starts_with("HTTP/1.1 101") {
            return Err("gateway refused the vault connection (auth?)".into());
        }
        let rest = buf.split_off(header_end);
        Ok(Self { stream, buf: rest })
    }

    fn send_text(&mut self, text: &str) -> Result<(), String> {
        self.stream
            .write_all(&encode_client_frame(0x1, text.as_bytes()))
            .map_err(|_| "gateway socket error".to_string())
    }

    fn send_pong(&mut self, payload: &[u8]) -> Result<(), String> {
        self.stream
            .write_all(&encode_client_frame(0xA, payload))
            .map_err(|_| "gateway socket error".to_string())
    }

    /// Next complete text message, answering pings along the way.
    /// Err on close/timeout/oversize — callers treat all as failure.
    fn recv_text(&mut self, deadline: Instant) -> Result<String, String> {
        let mut message: Vec<u8> = Vec::new();
        loop {
            if Instant::now() >= deadline {
                return Err("vault fill timed out".into());
            }
            let (fin, opcode, payload) = self.read_frame(deadline)?;
            match opcode {
                0x1 | 0x2 | 0x0 => {
                    message.extend_from_slice(&payload);
                    if message.len() > MAX_FRAME_BYTES {
                        return Err("gateway frame too large".into());
                    }
                    if fin {
                        return String::from_utf8(message)
                            .map_err(|_| "bad gateway frame".to_string());
                    }
                }
                0x9 => self.send_pong(&payload)?,
                0x8 => return Err("gateway closed the vault connection".into()),
                _ => {}
            }
        }
    }

    fn read_frame(&mut self, deadline: Instant) -> Result<(bool, u8, Vec<u8>), String> {
        loop {
            if let Some(frame) = decode_server_frame(&mut self.buf)? {
                return Ok(frame);
            }
            if Instant::now() >= deadline {
                return Err("vault fill timed out".into());
            }
            let mut chunk = [0u8; 16384];
            match self.stream.read(&mut chunk) {
                Ok(0) => return Err("gateway closed the vault connection".into()),
                Ok(n) => self.buf.extend_from_slice(&chunk[..n]),
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock
                        || e.kind() == std::io::ErrorKind::TimedOut =>
                {
                    continue;
                }
                Err(_) => return Err("gateway socket error".into()),
            }
        }
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        out.push(TABLE[(b[0] >> 2) as usize] as char);
        out.push(TABLE[(((b[0] & 3) << 4) | (b[1] >> 4)) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(((b[1] & 15) << 2) | (b[2] >> 6)) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(b[2] & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

/// Encode one masked client frame. The mask key only needs to differ
/// per frame; derive it from the payload length + a counter-free
/// time scramble (masking is framing hygiene, not secrecy).
pub fn encode_client_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let seed = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u32)
        .unwrap_or(0x5a5a5a5a)
        ^ (payload.len() as u32).wrapping_mul(0x9e3779b9);
    let mask = seed.to_be_bytes();
    let mut frame = Vec::with_capacity(payload.len() + 14);
    frame.push(0x80 | opcode);
    if payload.len() < 126 {
        frame.push(0x80 | payload.len() as u8);
    } else if payload.len() <= u16::MAX as usize {
        frame.push(0x80 | 126);
        frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    } else {
        frame.push(0x80 | 127);
        frame.extend_from_slice(&(payload.len() as u64).to_be_bytes());
    }
    frame.extend_from_slice(&mask);
    frame.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
    frame
}

/// Decode one unmasked server frame from the front of `buf`, consuming
/// it. Ok(None) when more bytes are needed.
pub fn decode_server_frame(buf: &mut Vec<u8>) -> Result<Option<(bool, u8, Vec<u8>)>, String> {
    if buf.len() < 2 {
        return Ok(None);
    }
    let fin = buf[0] & 0x80 != 0;
    let opcode = buf[0] & 0x0f;
    let masked = buf[1] & 0x80 != 0;
    let mut len = (buf[1] & 0x7f) as usize;
    let mut offset = 2;
    if len == 126 {
        if buf.len() < offset + 2 {
            return Ok(None);
        }
        len = u16::from_be_bytes([buf[offset], buf[offset + 1]]) as usize;
        offset += 2;
    } else if len == 127 {
        if buf.len() < offset + 8 {
            return Ok(None);
        }
        let wide = u64::from_be_bytes(buf[offset..offset + 8].try_into().unwrap());
        if wide > MAX_FRAME_BYTES as u64 {
            return Err("gateway frame too large".into());
        }
        len = wide as usize;
        offset += 8;
    }
    if len > MAX_FRAME_BYTES {
        return Err("gateway frame too large".into());
    }
    let mask = if masked {
        if buf.len() < offset + 4 {
            return Ok(None);
        }
        let m: [u8; 4] = buf[offset..offset + 4].try_into().unwrap();
        offset += 4;
        Some(m)
    } else {
        None
    };
    if buf.len() < offset + len {
        return Ok(None);
    }
    let mut payload: Vec<u8> = buf.drain(..offset + len).skip(offset).collect();
    if let Some(mask) = mask {
        for (i, b) in payload.iter_mut().enumerate() {
            *b ^= mask[i % 4];
        }
    }
    Ok(Some((fin, opcode, payload)))
}

// ── Fill orchestration ──────────────────────────────────────────────

fn sidebar_origin(app: &AppHandle) -> Result<String, String> {
    let sidebar = app
        .get_webview(SIDEBAR_LABEL)
        .ok_or_else(|| "sidebar not open".to_string())?;
    let current = sidebar
        .url()
        .map_err(|_| "sidebar url unavailable".to_string())?;
    http_origin(current.as_str()).ok_or_else(|| "sidebar page has no http(s) origin".to_string())
}

/// Run one backend script in the sidebar and return its JSON value.
/// Errors are fixed strings: page exceptions can echo the script
/// (and the credential in it), so they are discarded, like Desktop.
fn eval_in_sidebar(app: &AppHandle, expression: &str) -> Result<Value, String> {
    let sidebar = app
        .get_webview(SIDEBAR_LABEL)
        .ok_or_else(|| "sidebar not open".to_string())?;
    let (tx, rx) = mpsc::channel::<String>();
    sidebar
        .eval_with_callback(expression.to_string(), move |result| {
            let _ = tx.send(result);
        })
        .map_err(|_| "sidebar page could not complete the vault action".to_string())?;
    let raw = rx
        .recv_timeout(EVAL_TIMEOUT)
        .map_err(|_| "sidebar page could not complete the vault action".to_string())?;
    // Callback payload is the JSON-serialized completion value.
    Ok(serde_json::from_str(&raw).unwrap_or(Value::Null))
}

/// Blocking fill: WS RPC + preview.act loop. Runs on a blocking
/// thread (see the Tauri command in lib.rs).
pub fn fill_sidebar_blocking(
    app: &AppHandle,
    handle: &str,
    origin: &str,
    ws_url: &str,
    dashboard_url: &str,
    profile: Option<&str>,
) -> Result<Value, String> {
    if handle.is_empty() {
        return Err("no saved login selected".into());
    }
    // Pin BEFORE any secret is resolved: the page showing now must be
    // the origin the login was picked for.
    if sidebar_origin(app)? != origin {
        return Err("sidebar page origin does not match the saved login".into());
    }
    let ws = validate_ws_url(ws_url, dashboard_url)?;
    // Opaque binding target, minted here (never shown to the page).
    let target = format!(
        "talos-{:x}-{:x}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let mut params = json!({ "handle": handle, "target": target });
    if let Some(profile) = profile.filter(|p| !p.is_empty()) {
        params["profile"] = json!(profile);
    }
    let mut client = WsClient::connect(&ws)?;
    client.send_text(
        &json!({
            "jsonrpc": "2.0",
            "id": FILL_REQUEST_ID,
            "method": "vault.preview.fill",
            "params": params,
        })
        .to_string(),
    )?;

    let deadline = Instant::now() + OVERALL_TIMEOUT;
    loop {
        let text = client.recv_text(deadline)?;
        let frame: Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => continue,
        };
        // The fill RPC response: counts/origin only, safe to return.
        if frame.get("id").and_then(Value::as_str) == Some(FILL_REQUEST_ID)
            && frame.get("method").is_none()
        {
            if let Some(result) = frame.get("result") {
                return Ok(result.clone());
            }
            let message = frame
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("vault fill failed");
            return Err(message.to_string());
        }
        match parse_preview_vault_op(&frame, &target) {
            Some(PreviewVaultOp::Evaluate { id, expression }) => {
                // Re-pin on EVERY evaluate: a navigation between the
                // origin check and the write refuses the fill.
                let result = if sidebar_origin(app).as_deref() == Ok(origin) {
                    match eval_in_sidebar(app, &expression) {
                        Ok(value) => json!({ "success": true, "result": value }),
                        Err(_) => fixed_failure(),
                    }
                } else {
                    fixed_failure()
                };
                client.send_text(&preview_act_response(&id, &result))?;
            }
            Some(PreviewVaultOp::Close { id }) => {
                client.send_text(&preview_act_response(&id, &json!({ "success": true })))?;
            }
            Some(PreviewVaultOp::Refuse { id }) => {
                client.send_text(&preview_act_response(&id, &fixed_failure()))?;
            }
            None => {} // events and unrelated frames: ignore
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_normalizes_default_port() {
        assert_eq!(
            http_origin("https://Example.com:443/login").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            http_origin("http://127.0.0.1:9119/x").as_deref(),
            Some("http://127.0.0.1:9119")
        );
        assert_eq!(http_origin("file:///etc/passwd"), None);
        assert_eq!(http_origin("not a url"), None);
    }

    #[test]
    fn ws_url_must_match_dashboard() {
        assert!(validate_ws_url(
            "ws://127.0.0.1:9119/api/ws?token=abc",
            "http://127.0.0.1:9119"
        )
        .is_ok());
        assert!(validate_ws_url("ws://evil.example/api/ws", "http://127.0.0.1:9119").is_err());
        assert!(validate_ws_url("wss://127.0.0.1:9119/api/ws", "https://127.0.0.1:9119").is_err());
        assert!(validate_ws_url("ws://127.0.0.1:9119/other", "http://127.0.0.1:9119").is_err());
    }

    #[test]
    fn preview_op_narrowing() {
        let frame = json!({
            "id": "r1", "method": "preview.act",
            "params": { "action": "vault", "vault": {
                "operation": "evaluate", "target": "t1", "expression": "1+1" } }
        });
        assert_eq!(
            parse_preview_vault_op(&frame, "t1"),
            Some(PreviewVaultOp::Evaluate {
                id: "r1".into(),
                expression: "1+1".into()
            })
        );
        // Wrong target refuses, never evaluates.
        assert_eq!(
            parse_preview_vault_op(&frame, "other"),
            Some(PreviewVaultOp::Refuse { id: "r1".into() })
        );
        let event = json!({ "method": "event", "params": {} });
        assert_eq!(parse_preview_vault_op(&event, "t1"), None);
    }

    #[test]
    fn response_shape_matches_desktop() {
        let frame: Value =
            serde_json::from_str(&preview_act_response("r1", &json!({"success": true}))).unwrap();
        assert_eq!(frame["id"], "r1");
        assert_eq!(frame["result"]["value"], "{\"success\":true}");
    }

    #[test]
    fn client_frame_is_masked_and_roundtrips() {
        let frame = encode_client_frame(0x1, b"hello");
        assert_eq!(frame[0], 0x81);
        assert_ne!(frame[1] & 0x80, 0);
        let mut buf = frame;
        let (fin, opcode, payload) = decode_server_frame(&mut buf).unwrap().unwrap();
        assert!(fin);
        assert_eq!(opcode, 0x1);
        assert_eq!(payload, b"hello");
    }

    #[test]
    fn server_frame_extended_length() {
        let payload = vec![b'x'; 300];
        let mut frame = vec![0x81, 126];
        frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        frame.extend_from_slice(&payload);
        let mut buf = frame;
        let (_, _, decoded) = decode_server_frame(&mut buf).unwrap().unwrap();
        assert_eq!(decoded, payload);
        // Incomplete frame waits for more bytes.
        let mut partial = vec![0x81, 126, 0x01];
        assert!(decode_server_frame(&mut partial).unwrap().is_none());
    }
}
