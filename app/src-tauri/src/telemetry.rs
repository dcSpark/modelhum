use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use sentry::integrations::backtrace::ProcessStacktraceIntegration;
use sentry::integrations::contexts::ContextIntegration;
use sentry::integrations::debug_images::DebugImagesIntegration;
use sentry::integrations::panic::PanicIntegration;
use sentry::protocol::{Event, Exception, Frame, Level, Log, LogLevel, Mechanism, SpanStatus, Stacktrace};
use sentry::transports::DefaultTransportFactory;
use sentry::types::Dsn;
use sentry::{ClientInitGuard, ClientOptions, Envelope, TransactionContext, Transport, TransportFactory, TransportOptions};
use serde::Deserialize;

use crate::scrub::{Places, Scrub};
use crate::{client, logs, net, place};

const BUILT_IN: Option<&str> = option_env!("HANDOFF_APP_SENTRY_DSN");
const EXIT_FLUSH: Duration = Duration::from_millis(500);
const PANIC_FLUSH: Duration = Duration::from_secs(1);
const SAID_AGAIN_AFTER: Duration = Duration::from_secs(60 * 60);
const WINDOW_PROBLEMS: usize = 20;
const WINDOW_FRAMES: usize = 50;

const TRACE_RATE: f32 = 0.1;
const TRACE_RATES: [(&str, f32); 6] =
    [("handoff status", 0.0), ("handoff channels", 0.01), ("handoff agents", 0.01), ("relay GET /v1/person", 0.01), ("relay GET /v1/contacts", 0.01), ("clerk POST /client/sessions/:id/tokens", 0.01)];

// The client's commands, as `main` in client/src/handoff.ts has them.
const CLIENT_COMMANDS: &str = "agents analytics app channels close-channel connect-to-channel contacts create-channel-here default devices help inbox logs notice notices plugin read reset send setup status update version watch";
// The words of the relay's routes, as ROUTE_WORDS in client/src/telemetry.ts has them, and those that only the app asks.
const RELAY_WORDS: &str =
    "accept accounts agents answer approve cancel channels close config contacts decline default devices inbox invites joins keys links look me messages move person poll read remove rename sent";
// The words of the paths of Clerk's Frontend API that app/src/signin.ts asks.
const CLERK_WORDS: &str = "attempt_first_factor attempt_verification client environment prepare_first_factor prepare_verification remove sessions sign_ins sign_ups tokens touch";

/// Whether the person lets Handoff send analytics from this computer, by `<home>/analytics.json`:
/// on with no file and with `{"off": false}`, off with anything else, also a file that cannot be
/// read. client/src/telemetry.ts reads it the same way, and test/analytics-cases.json holds the
/// cases for both.
pub fn analytics_on(home: &Path) -> bool {
    match std::fs::read_to_string(home.join("analytics.json")) {
        Err(problem) => problem.kind() == std::io::ErrorKind::NotFound,
        Ok(text) => serde_json::from_str::<serde_json::Value>(&text).is_ok_and(|choice| choice.get("off") == Some(&serde_json::Value::Bool(false))),
    }
}

/// The app's Sentry address, whether analytics is on or off: HANDOFF_SENTRY_DSN in place of the
/// one the build put in. `off`, and any value that is not an address on 127.0.0.1 or localhost,
/// give none, so that the variable sends to no other server. test/sentry-dsn-cases.json holds the
/// cases, which client/src/telemetry.ts passes too.
pub fn address() -> Option<Dsn> {
    address_of(std::env::var_os("HANDOFF_SENTRY_DSN"), BUILT_IN)
}

fn address_of(variable: Option<OsString>, built_in: Option<&str>) -> Option<Dsn> {
    let chosen = match variable {
        None => built_in.filter(|dsn| !dsn.is_empty())?.to_string(),
        Some(value) => value.into_string().ok().filter(|value| local_ingest(value))?,
    };
    chosen.parse().ok()
}

fn local_ingest(dsn: &str) -> bool {
    let Ok(url) = url::Url::parse(dsn) else { return false };
    let project = url.path().rsplit('/').next().unwrap_or_default();
    matches!(url.scheme(), "http" | "https")
        && !url.username().is_empty()
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
        && !project.is_empty()
        && project.bytes().all(|byte| byte.is_ascii_digit())
}

/// Starts Sentry for this run of the app, also with analytics off: the transport reads the choice
/// for each envelope, so a change of it holds at once. A run with --do, which is a test's, and a
/// build or an environment with no address start nothing. Keep what this gives until the app ends.
pub fn start(mode: &str) -> Option<ClientInitGuard> {
    Some(sentry::init(chosen(mode, address())?))
}

fn chosen(mode: &str, address: Option<Dsn>) -> Option<ClientOptions> {
    if mode == "do" {
        return None;
    }
    let places = Places {
        user_home: Some(place::user_home().to_string_lossy().into_owned()),
        handoff_home: Some(place::home().to_string_lossy().into_owned()),
        relay: Some(place::built_in_relay().to_string()),
    };
    Some(options(address?, place::home(), places))
}

fn options(dsn: Dsn, home: PathBuf, places: Places) -> ClientOptions {
    let version = place::version();
    let released = version.split('.').count() == 3 && version.split('.').all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()));
    let mut options = ClientOptions::new()
        .release(format!("handoff-app@{version}"))
        .environment(if released { "production" } else { "development" })
        .server_name("handoff-app")
        .send_default_pii(false)
        .max_breadcrumbs(0)
        .traces_sampler(trace_rate)
        .shutdown_timeout(PANIC_FLUSH)
        .default_integrations(false)
        .add_integration(DebugImagesIntegration::new().filter(|event| event.platform != "javascript"))
        .add_integration(ContextIntegration::new())
        .add_integration(PanicIntegration::new())
        .add_integration(ProcessStacktraceIntegration)
        .transport(Gate { home, places });
    options.dsn = Some(dsn);
    options
}

fn trace_rate(context: &TransactionContext) -> f32 {
    TRACE_RATES.iter().find(|(name, _)| *name == context.name()).map_or(TRACE_RATE, |(_, rate)| *rate)
}

struct Gate {
    home: PathBuf,
    places: Places,
}

struct Gated {
    home: PathBuf,
    scrub: Scrub,
    sends: Arc<dyn Transport>,
}

impl TransportFactory for Gate {
    fn create_transport_with_options(&self, options: TransportOptions) -> Arc<dyn Transport> {
        Arc::new(Gated { home: self.home.clone(), scrub: Scrub::new(&self.places), sends: DefaultTransportFactory.create_transport_with_options(options) })
    }
}

impl Transport for Gated {
    fn send_envelope(&self, envelope: Envelope) {
        if !analytics_on(&self.home) {
            return;
        }
        let mut bytes = Vec::new();
        if envelope.to_writer(&mut bytes).is_err() {
            return;
        }
        if let Some(clean) = self.scrub.envelope(&bytes).and_then(|clean| Envelope::from_bytes_raw(clean).ok()) {
            self.sends.send_envelope(clean);
        }
    }

    fn flush(&self, timeout: Duration) -> bool {
        self.sends.flush(timeout)
    }

    fn shutdown(&self, timeout: Duration) -> bool {
        self.sends.shutdown(timeout)
    }
}

/// Sends what waits, for at most half a second, as the app ends.
pub fn flush() {
    if let Some(client) = sentry::Hub::main().client() {
        client.flush(Some(EXIT_FLUSH));
    }
}

fn not_said_this_hour(said: &str) -> bool {
    static SAID: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
    let Ok(mut said_at) = SAID.lock() else { return false };
    let now = Instant::now();
    if said_at.get(said).is_some_and(|at| now.duration_since(*at) < SAID_AGAIN_AFTER) {
        return false;
    }
    said_at.insert(said.to_string(), now);
    true
}

fn log(level: LogLevel, body: String) {
    if not_said_this_hour(&body) {
        sentry::Hub::current().capture_log(Log { level, body, trace_id: None, timestamp: SystemTime::now(), severity_number: None, attributes: Default::default() });
    }
}

/// The log line that a run of the app started.
pub fn launched(mode: &'static str) {
    log(LogLevel::Info, format!("launch {} {mode} {}", place::version(), place::platform()));
}

/// The log line that a client command failed. It names the command and its exit code, and not
/// its arguments or what it printed, which can hold names.
pub fn client_ended(args: &[String], code: i32) {
    log(LogLevel::Warn, format!("handoff {} ended with {code}", command(args)));
}

/// A log line for a failure of the desktop around the app, in words that the source holds.
pub fn warn(what: &'static str) {
    log(LogLevel::Warn, what.to_string());
}

/// An error where the app could not run the client, or the client gave no answer.
pub fn problem(what: &'static str, kind: std::io::ErrorKind) {
    let kind = format!("{kind:?}");
    if not_said_this_hour(&format!("{what} {kind}")) {
        sentry::capture_event(Event { level: Level::Error, message: Some(what.into()), tags: [("io.error".to_string(), kind)].into(), ..Default::default() });
    }
}

fn command(args: &[String]) -> &'static str {
    args.first().and_then(|first| CLIENT_COMMANDS.split(' ').find(|command| command == first)).unwrap_or("other")
}

fn route(path: &str, words: &str) -> String {
    let path = path.split(['?', '#']).next().unwrap_or_default();
    let part = |part: &str| {
        let version = part.strip_prefix('v').is_some_and(|number| !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()));
        if part.is_empty() || version || words.split(' ').any(|word| word == part) {
            part.to_string()
        } else {
            ":id".to_string()
        }
    };
    path.split('/').map(part).collect::<Vec<_>>().join("/")
}

fn method(method: &str) -> &'static str {
    match method {
        "GET" => "GET",
        "POST" => "POST",
        _ => "other",
    }
}

/// The time that one command of the window took, sent as a transaction whose name says what the
/// command does and none of its values.
pub struct Timed(sentry::Transaction);

impl Timed {
    fn start(name: &str, op: &str) -> Timed {
        Timed(sentry::start_transaction(TransactionContext::new(name, op)))
    }

    pub fn client(args: &[String]) -> Timed {
        Timed::start(&format!("handoff {}", command(args)), "app.client")
    }

    pub fn relay(request: &net::HttpRequest) -> Timed {
        let path = url::Url::parse(&request.url).map(|url| url.path().to_string()).unwrap_or_default();
        Timed::start(&format!("relay {} {}", method(&request.method), route(&path, RELAY_WORDS)), "http.client")
    }

    pub fn clerk(request: &net::ClerkRequest) -> Timed {
        Timed::start(&format!("clerk {} {}", method(&request.method), route(&request.path, CLERK_WORDS)), "http.client")
    }

    pub fn ran(self, output: &client::Output) {
        self.0.set_data("process.exit.code", output.code.into());
        self.end(match (output.launched, output.code) {
            (false, _) => SpanStatus::NotFound,
            (true, 0) => SpanStatus::Ok,
            (true, _) => SpanStatus::UnknownError,
        });
    }

    pub fn answered(self, answer: &Result<net::HttpAnswer, String>) {
        let status = match answer {
            Err(_) => SpanStatus::Unavailable,
            Ok(answer) => {
                self.0.set_data("http.response.status_code", answer.status.into());
                match answer.status {
                    ..400 => SpanStatus::Ok,
                    400..500 => SpanStatus::InvalidArgument,
                    _ => SpanStatus::InternalError,
                }
            }
        };
        self.end(status);
    }

    fn end(self, status: SpanStatus) {
        self.0.set_status(status);
        self.0.finish();
    }
}

/// A problem in the window that nothing there caught (WindowProblem in app/src/backend.ts).
#[derive(Deserialize)]
pub struct WindowProblem {
    kind: String,
    name: String,
    message: String,
    stack: String,
}

/// Writes the window's problem to app.log and sends it as an error, for at most 20 problems in one
/// run, so that a problem that comes again in a loop does not fill either.
pub fn window_problem(problem: WindowProblem) {
    static REPORTED: AtomicUsize = AtomicUsize::new(0);
    if REPORTED.fetch_add(1, Ordering::Relaxed) >= WINDOW_PROBLEMS {
        return;
    }
    logs::write(&problem.line());
    sentry::capture_event(problem.event());
}

impl WindowProblem {
    fn kind(&self) -> &'static str {
        if self.kind == "rejection" {
            "rejection"
        } else {
            "error"
        }
    }

    fn line(&self) -> String {
        format!("window {}: {}: {}", self.kind(), self.name, self.message).chars().take(500).collect()
    }

    fn event(&self) -> Event<'static> {
        let mechanism = if self.kind() == "rejection" { "onunhandledrejection" } else { "onerror" };
        let frames = frames(&self.stack);
        Event {
            level: Level::Error,
            platform: "javascript".into(),
            exception: vec![Exception {
                ty: self.name.chars().take(100).collect(),
                value: Some(self.message.clone()),
                stacktrace: (!frames.is_empty()).then(|| Stacktrace { frames, ..Default::default() }),
                mechanism: Some(Mechanism { ty: mechanism.into(), handled: Some(false), ..Default::default() }),
                ..Default::default()
            }]
            .into(),
            ..Default::default()
        }
    }
}

// The app's web views write a stack in two forms, and Sentry wants its frames oldest first.
// V8, in WebView2 on Windows, writes `    at name (address:line:column)`:
// https://v8.dev/docs/stack-trace-api. JavaScriptCore, in WKWebView on macOS and WebKitGTK on
// Linux, writes `name@address:line:column`:
// https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error/stack
fn frames(stack: &str) -> Vec<Frame> {
    let v8 = stack.lines().any(|line| line.trim_start().starts_with("at "));
    let mut frames: Vec<Frame> = stack
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            let (function, place) = if v8 {
                let rest = line.strip_prefix("at ")?;
                let rest = rest.strip_prefix("async ").unwrap_or(rest);
                match rest.strip_suffix(')').and_then(|rest| rest.rsplit_once(" (")) {
                    Some((function, place)) => (Some(function), place),
                    None => (None, rest),
                }
            } else {
                let (function, place) = line.split_once('@')?;
                (Some(function).filter(|function| !function.is_empty()), place)
            };
            let (place, column) = place.rsplit_once(':')?;
            let (address, line) = place.rsplit_once(':')?;
            let file = url::Url::parse(address).ok().map(|url| format!("app://{}", url.path()))?;
            Some(Frame {
                function: function.map(str::to_string),
                filename: Some(file.clone()),
                abs_path: Some(file),
                lineno: line.parse().ok(),
                colno: column.parse().ok(),
                in_app: Some(true),
                ..Default::default()
            })
        })
        .take(WINDOW_FRAMES)
        .collect();
    frames.reverse();
    frames
}

#[cfg(test)]
mod tests {
    use super::{address_of, analytics_on, chosen, frames, options, trace_rate, Timed, WindowProblem};
    use crate::scrub::tests::{never, parse};
    use crate::scrub::Places;
    use serde::Deserialize;
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    #[derive(Deserialize)]
    struct ChoiceCase {
        name: String,
        content: Option<String>,
        #[serde(default)]
        folder: bool,
        on: bool,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct AddressCase {
        name: String,
        variable: Option<String>,
        built_in: Option<String>,
        dsn: Option<String>,
    }

    /// A folder of the test's own, which it removes when it ends.
    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Scratch {
            let folder = std::env::temp_dir().join(format!("handoff-telemetry-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&folder);
            std::fs::create_dir_all(&folder).expect("a scratch folder");
            Scratch(folder)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn dsn(text: &str) -> sentry::types::Dsn {
        text.parse().expect("a DSN")
    }

    #[test]
    fn analytics_json_means_what_test_analytics_cases_json_says() {
        let cases: Vec<ChoiceCase> = serde_json::from_str(include_str!("../../../test/analytics-cases.json")).expect("valid cases");
        assert!(cases.len() >= 15, "{} cases", cases.len());
        let scratch = Scratch::new("choice");
        for (at, case) in cases.iter().enumerate() {
            let home = scratch.0.join(at.to_string());
            std::fs::create_dir_all(&home).expect("a home");
            if case.folder {
                std::fs::create_dir(home.join("analytics.json")).expect("a folder");
            } else if let Some(content) = &case.content {
                std::fs::write(home.join("analytics.json"), content).expect("the file");
            }
            assert_eq!(analytics_on(&home), case.on, "{}", case.name);
        }
        assert!(analytics_on(&scratch.0.join("not-made")), "a home folder that does not exist yet means on");
    }

    #[test]
    fn the_address_is_what_test_sentry_dsn_cases_json_says_whatever_the_runner_sets() {
        let cases: Vec<AddressCase> = serde_json::from_str(include_str!("../../../test/sentry-dsn-cases.json")).expect("valid cases");
        assert!(cases.len() >= 16, "{} cases", cases.len());
        for case in &cases {
            let got = address_of(case.variable.clone().map(Into::into), case.built_in.as_deref());
            assert_eq!(got, case.dsn.as_deref().map(dsn), "{}", case.name);
        }
    }

    #[test]
    fn a_run_with_do_and_a_run_with_no_address_start_no_client() {
        let local = dsn("http://public@127.0.0.1:9/1");
        assert!(chosen("do", Some(local.clone())).is_none(), "--do with an address");
        assert!(chosen("window", None).is_none(), "no address");
        assert!(chosen("background", None).is_none(), "no address");
        assert_eq!(chosen("window", Some(local.clone())).and_then(|options| options.dsn), Some(local.clone()));
        assert_eq!(chosen("background", Some(local.clone())).and_then(|options| options.dsn), Some(local));
    }

    #[test]
    fn handoff_status_is_never_traced() {
        let rate = |name: &str| trace_rate(&sentry::TransactionContext::new(name, "app.client"));
        assert_eq!(rate("handoff status"), 0.0);
        assert!(rate("handoff setup") > 0.0);
    }

    #[test]
    fn a_transaction_is_named_for_the_command_and_not_its_values() {
        let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
        assert_eq!(super::command(&args(&["contacts", "add", "ana@acme.test"])), "contacts");
        assert_eq!(super::command(&args(&["--as", "anas-macbook/claude", "agents", "remove"])), "other");
        assert_eq!(super::route("/v1/contacts/accept", super::RELAY_WORDS), "/v1/contacts/accept");
        assert_eq!(super::route("/v1/channels/ch_01J8ZZ/messages?after=ana%40acme.test", super::RELAY_WORDS), "/v1/channels/:id/messages");
        assert_eq!(super::route("/client/sessions/sess_2abc/tokens", super::CLERK_WORDS), "/client/sessions/:id/tokens");
    }

    #[test]
    fn a_stack_of_v8_and_one_of_javascriptcore_give_the_same_frames() {
        let v8 = "TypeError: Cannot read properties of undefined (reading 'atLogin')\n    at Settings (http://127.0.0.1:5173/index-abc.js:120:33)\n    at renderWithHooks (http://127.0.0.1:5173/index-abc.js:3000:10)\n    at async AppModel.refresh (http://127.0.0.1:5173/index-abc.js:200:5)\n    at http://127.0.0.1:5173/index-abc.js:1:2\n    at Array.map (<anonymous>)";
        let jsc = "Settings@tauri://localhost/index-abc.js:120:33\nrenderWithHooks@tauri://localhost/index-abc.js:3000:10\nAppModel.refresh@tauri://localhost/index-abc.js:200:5\n@tauri://localhost/index-abc.js:1:2\nmap@[native code]";
        let wanted = json!([
            { "abs_path": "app:///index-abc.js", "filename": "app:///index-abc.js", "lineno": 1, "colno": 2, "in_app": true },
            { "function": "AppModel.refresh", "abs_path": "app:///index-abc.js", "filename": "app:///index-abc.js", "lineno": 200, "colno": 5, "in_app": true },
            { "function": "renderWithHooks", "abs_path": "app:///index-abc.js", "filename": "app:///index-abc.js", "lineno": 3000, "colno": 10, "in_app": true },
            { "function": "Settings", "abs_path": "app:///index-abc.js", "filename": "app:///index-abc.js", "lineno": 120, "colno": 33, "in_app": true }
        ]);
        assert_eq!(serde_json::to_value(frames(v8)).expect("frames"), wanted, "V8");
        assert_eq!(serde_json::to_value(frames(jsc)).expect("frames"), wanted, "JavaScriptCore");
        assert!(frames("").is_empty() && frames("not a stack").is_empty());
    }

    /// A stand-in for Sentry's ingest on 127.0.0.1, which keeps the body of each request.
    struct Ingest {
        dsn: String,
        bodies: Arc<Mutex<Vec<Vec<u8>>>>,
    }

    impl Ingest {
        fn start() -> Ingest {
            let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
            let dsn = format!("http://public@127.0.0.1:{}/1", listener.local_addr().expect("an address").port());
            let bodies = Arc::new(Mutex::new(Vec::new()));
            let kept = bodies.clone();
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let kept = kept.clone();
                    std::thread::spawn(move || answer(stream, &kept));
                }
            });
            Ingest { dsn, bodies }
        }

        fn items(&self) -> Vec<(Value, Value)> {
            self.bodies.lock().expect("bodies").iter().flat_map(|body| parse(body).1).collect()
        }
    }

    fn answer(stream: TcpStream, kept: &Mutex<Vec<Vec<u8>>>) {
        let mut reader = BufReader::new(stream);
        loop {
            let mut length = None;
            let mut first = true;
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) == 0 {
                    return;
                }
                if first {
                    assert!(header.starts_with("POST /api/1/envelope/"), "{header}");
                    first = false;
                }
                if header == "\r\n" {
                    break;
                }
                if let Some((name, value)) = header.split_once(':') {
                    if name.eq_ignore_ascii_case("content-length") {
                        length = value.trim().parse::<usize>().ok();
                    }
                }
            }
            let mut body = vec![0; length.expect("a content-length")];
            reader.read_exact(&mut body).expect("the body");
            kept.lock().expect("bodies").push(body);
            let _ = reader.get_mut().write_all(b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{}");
        }
    }

    /// A client as the app makes it, for `home`, with the places of a person named Ana.
    fn client(ingest: &Ingest, home: &Path, with: impl FnOnce(sentry::ClientOptions) -> sentry::ClientOptions) -> Arc<sentry::Client> {
        let places = Places { user_home: Some("/Users/ana".into()), handoff_home: Some(home.to_string_lossy().into_owned()), relay: Some("https://relay.handoff.test".into()) };
        let options = with(options(dsn(&ingest.dsn), home.to_path_buf(), places));
        Arc::new(sentry::Client::from(sentry::apply_defaults(options)))
    }

    fn within(client: &Arc<sentry::Client>, run: impl FnOnce()) {
        let hub = Arc::new(sentry::Hub::new(Some(client.clone()), Arc::new(sentry::Scope::default())));
        sentry::Hub::run(hub, run);
        assert!(client.flush(Some(Duration::from_secs(10))), "the transport sent what it had");
    }

    fn sent_text(ingest: &Ingest) -> String {
        let bodies = ingest.bodies.lock().expect("bodies");
        let header_dsn = regex::Regex::new(r#""dsn":"[^"]*""#).expect("valid");
        bodies.iter().map(|body| header_dsn.replace(&String::from_utf8_lossy(body), "").into_owned()).collect::<Vec<_>>().join("\n")
    }

    #[test]
    fn an_event_a_transaction_and_a_log_line_arrive_without_an_email_a_home_folder_or_the_computers_name() {
        let ingest = Ingest::start();
        let scratch = Scratch::new("sends");
        let home = scratch.0.join(".handoff");
        std::fs::create_dir_all(&home).expect("a home");
        // Without server_name, the SDK names the computer in each event and each log line.
        let client = client(&ingest, &home, |mut options| {
            options.server_name = None;
            options.traces_sample_rate(1.0)
        });
        let computer = client.options().server_name.clone().expect("the SDK took the computer's name").into_owned();
        let message = format!("could not read /Users/ana/Documents/plan.md or {}/keys.json for ana@acme.test", home.display());
        within(&client, || {
            sentry::capture_event(
                WindowProblem { kind: "error".into(), name: "TypeError".into(), message: message.clone(), stack: "    at start (http://127.0.0.1:5173/index-abc.js:1:2)".into() }.event(),
            );
            Timed::client(&["contacts".to_string(), "add".to_string(), "ana@acme.test".to_string()]).ran(&crate::client::Output { code: 0, out: String::new(), err: String::new(), launched: true });
            super::client_ended(&["send".to_string(), "--to".to_string(), "ana@acme.test".to_string()], 2);
        });
        let items = ingest.items();
        let kinds: Vec<&str> = items.iter().filter_map(|(head, _)| head["type"].as_str()).collect();
        for kind in ["event", "transaction", "log"] {
            assert!(kinds.contains(&kind), "an item of type {kind} arrived: {kinds:?}");
        }
        let event = &items.iter().find(|(head, _)| head["type"] == "event").expect("an event").1;
        assert_eq!(event["exception"]["values"][0]["value"], json!("could not read ~/Documents/plan.md or <handoff-home>/keys.json for <email>"));
        assert!(event.get("server_name").is_none(), "{event}");
        let transaction = &items.iter().find(|(head, _)| head["type"] == "transaction").expect("a transaction").1;
        assert_eq!(transaction["transaction"], json!("handoff contacts"));
        let log = &items.iter().find(|(head, _)| head["type"] == "log").expect("a log").1["items"][0];
        assert_eq!(log["body"], json!("handoff send ended with 2"));
        assert!(log["attributes"].get("server.address").is_none(), "{log}");

        let sent = sent_text(&ingest);
        assert!(computer.len() < 3 || !sent.contains(&computer), "the computer's name, {computer}, left");
        assert!(!sent.contains(&*home.to_string_lossy()), "the Handoff folder left");
        for pattern in never() {
            assert!(!pattern.is_match(&sent), "what left matches {pattern}");
        }
        eprintln!("sent to the ingest:\n{sent}");
    }

    #[test]
    fn a_panic_arrives_and_its_program_leaves_as_a_file_name_and_not_a_path() {
        let ingest = Ingest::start();
        let scratch = Scratch::new("panic");
        let client = client(&ingest, &scratch.0, |options| options);
        within(&client, || {
            let _ = std::panic::catch_unwind(|| panic!("the app could not go on for ana@acme.test"));
        });
        let items = ingest.items();
        let event = &items.iter().find(|(head, _)| head["type"] == "event").expect("the panic").1;
        assert_eq!(event["exception"]["values"][0]["value"], json!("the app could not go on for <email>"));
        let images = event["debug_meta"]["images"].as_array().expect("the program's images");
        assert!(!images.is_empty());
        let program = std::env::current_exe().expect("this program");
        let sent = sent_text(&ingest);
        assert!(!sent.contains(&*program.to_string_lossy()), "the program's path left");
        assert!(!sent.contains(&*program.parent().expect("a folder").to_string_lossy()), "the program's folder left");
        let name = program.file_name().expect("a name").to_string_lossy().into_owned();
        assert!(images.iter().any(|image| image["code_file"] == json!(name) || image["name"] == json!(name)), "the program is named {name}");
        for pattern in never() {
            assert!(!pattern.is_match(&sent), "what left matches {pattern}");
        }
    }

    #[test]
    fn with_analytics_off_nothing_arrives_and_on_again_it_does_with_no_restart() {
        let ingest = Ingest::start();
        let scratch = Scratch::new("off");
        std::fs::write(scratch.0.join("analytics.json"), "{\"off\":true}\n").expect("the choice");
        let client = client(&ingest, &scratch.0, |options| options.traces_sample_rate(1.0));
        let send = || {
            within(&client, || {
                sentry::capture_message("a problem", sentry::Level::Error);
                Timed::client(&["setup".to_string()]).ran(&crate::client::Output { code: 1, out: String::new(), err: String::new(), launched: true });
                super::warn("the tray has no place for the app");
            });
        };
        send();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(ingest.bodies.lock().expect("bodies").len(), 0, "nothing arrives with analytics off");
        std::fs::write(scratch.0.join("analytics.json"), "{\"off\":false}\n").expect("the choice");
        send();
        assert!(!ingest.bodies.lock().expect("bodies").is_empty(), "with analytics on again, the same client sends");
    }
}
