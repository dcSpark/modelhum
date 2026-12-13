// The browser's way back to the app after Google or GitHub. A browser shows nothing for the app's
// own address, so its tab stayed on the service's page. The app listens on its flavor's port on
// this computer only, and the tab ends on the app's own page: RFC 8252, section 7.3, the loopback
// redirect for native apps. Clerk takes only the addresses that its allowlist has, so the port is
// fixed per flavor (flavors.json, signInReturn).

use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use crate::{flavor, logs, place};

/// How long the app listens after the person last chose a service.
const WAIT: Duration = Duration::from_secs(600);

/// Until when the app listens. None when it does not.
static UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

const PAGE: &str = r#"<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Modelhum</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f5f1; color: #1c1b19; }
  @media (prefers-color-scheme: dark) { body { background: #1c1b19; color: #f6f5f1; } }
  main { text-align: center; padding: 24px; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  p { margin: 0; opacity: 0.7; }
</style>
<main>
  <h1>Go back to Modelhum</h1>
  <p>You can close this tab.</p>
</main>
</html>
"#;

/// The address that Clerk sends the browser back to. None when the port is not free: then the
/// app's own address does it, and the tab stays on the service's page.
pub fn start(app: &AppHandle) -> Option<String> {
    let mut until = UNTIL.lock().ok()?;
    if until.is_none() {
        let listener = match listen() {
            Ok(listener) => listener,
            Err(problem) => {
                logs::write(&format!("could not listen at {} for the way back from a sign-in service: {problem}", flavor::SIGN_IN_RETURN));
                return None;
            }
        };
        let app = app.clone();
        std::thread::spawn(move || serve(&app, &listener));
    }
    *until = Some(Instant::now() + WAIT);
    Some(flavor::SIGN_IN_RETURN.to_string())
}

fn listen() -> std::io::Result<TcpListener> {
    let address = url::Url::parse(flavor::SIGN_IN_RETURN)
        .ok()
        .and_then(|url| Some(SocketAddr::new(url.host_str()?.parse().ok()?, url.port()?)))
        .ok_or_else(|| std::io::Error::other("signInReturn in flavors.json is not an address with an IP and a port"))?;
    let listener = TcpListener::bind(address)?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

fn serve(app: &AppHandle, listener: &TcpListener) {
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                if let Some(query) = answer(stream) {
                    stop();
                    crate::came(app, &format!("{}://callback?{query}", place::SCHEME));
                    return;
                }
            }
            Err(problem) if problem.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(200));
                let Ok(mut until) = UNTIL.lock() else { return };
                if until.is_none_or(|until| Instant::now() >= until) {
                    *until = None;
                    return;
                }
            }
            Err(problem) => {
                logs::write(&format!("stopped listening for the way back from a sign-in service: {problem}"));
                stop();
                return;
            }
        }
    }
}

fn stop() {
    if let Ok(mut until) = UNTIL.lock() {
        *until = None;
    }
}

/// Answers one request. Gives the query of a request for the way back, which carries what Clerk
/// added to the address.
fn answer(stream: TcpStream) -> Option<String> {
    // On macOS an accepted connection keeps the listener's nonblocking mode.
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut reader = BufReader::new(stream);
    let mut first = String::new();
    reader.read_line(&mut first).ok()?;
    let mut header = String::new();
    while reader.read_line(&mut header).is_ok_and(|read| read > 2) {
        header.clear();
    }
    let target = first.strip_prefix("GET ").and_then(|rest| rest.split(' ').next()).unwrap_or("");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut stream = reader.into_inner();
    if path != "/callback" {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return None;
    }
    let page = PAGE.replace("Modelhum", flavor::APP);
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\n\r\n",
        page.len()
    );
    let _ = stream.write_all(head.as_bytes()).and_then(|()| stream.write_all(page.as_bytes()));
    Some(query.to_string())
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};

    fn asked(request: &str) -> (Option<String>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut browser = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        browser.write_all(request.as_bytes()).unwrap();
        let (stream, _) = listener.accept().unwrap();
        let query = super::answer(stream);
        let mut page = String::new();
        browser.read_to_string(&mut page).unwrap();
        (query, page)
    }

    #[test]
    fn the_way_back_gives_clerks_query_and_a_page_that_says_to_close_the_tab() {
        let (query, page) = asked("GET /callback?rotating_token_nonce=n1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        assert_eq!(query.as_deref(), Some("rotating_token_nonce=n1"));
        assert!(page.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(page.contains(&format!("Go back to {}", crate::flavor::APP)));
        assert!(page.contains("You can close this tab."));
    }

    #[test]
    fn another_path_finishes_nothing() {
        let (query, page) = asked("GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        assert_eq!(query, None);
        assert!(page.starts_with("HTTP/1.1 404"));
    }

    #[test]
    fn each_flavor_returns_to_this_computer_only() {
        let url = url::Url::parse(crate::flavor::SIGN_IN_RETURN).unwrap();
        assert_eq!((url.scheme(), url.host_str(), url.path()), ("http", Some("127.0.0.1"), "/callback"));
        assert!(url.port().is_some());
    }
}
