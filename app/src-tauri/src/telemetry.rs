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
use crate::{client, flavor, logs, net, place};

const BUILT_IN: Option<&str> = option_env!("MODELHUM_APP_SENTRY_DSN");
const EXIT_FLUSH: Duration = Duration::from_millis(500);
const PANIC_FLUSH: Duration = Duration::from_secs(1);
const SAID_AGAIN_AFTER: Duration = Duration::from_secs(60 * 60);
const WINDOW_PROBLEMS: usize = 20;
const WINDOW_FRAMES: usize = 50;
// Sentry refuses a feedback message over 4,096 code points:
// https://develop.sentry.dev/sdk/telemetry/feedbacks/#server-limits
const FEEDBACK_CHARACTERS: usize = 4_000;

const TRACE_RATE: f32 = 0.1;
const TRACE_RATES: [(&str, f32); 6] =
    [("modelhum status", 0.0), ("modelhum channels", 0.01), ("modelhum agents", 0.01), ("relay GET /v1/person", 0.01), ("relay GET /v1/contacts", 0.01), ("clerk POST /client/sessions/:id/tokens", 0.01)];

// The client's commands, as `main` in client/src/modelhum.ts has them.
const CLIENT_COMMANDS: &str = "agents analytics app channels close-channel connect-to-channel contacts create-channel-here default devices help inbox logs notice notices plugin read reset send setup status update version watch";
// The words of the relay's routes, as ROUTE_WORDS in client/src/telemetry.ts has them, and those that only the app asks.
const RELAY_WORDS: &str =
    "accept accounts agents answer approve cancel channels close config contacts decline default delete devices inbox invites joins keys links look me messages move person poll read remove rename sent";
// The words of the paths of Clerk's Frontend API that app/src/signin.ts asks.
const CLERK_WORDS: &str = "attempt_first_factor attempt_verification client environment me passkeys prepare_first_factor prepare_verification remove sessions sign_ins sign_ups tokens touch";

/// Whether the person lets Modelhum send analytics from this computer, by `<home>/analytics.json`:
/// on with `{"off": false}`, off with no file and with anything else, also a file that cannot be
/// read. client/src/telemetry.ts reads it the same way, and test/analytics-cases.json holds the
/// cases for both.
pub fn analytics_on(home: &Path) -> bool {
    std::fs::read_to_string(home.join("analytics.json")).is_ok_and(|text| serde_json::from_str::<serde_json::Value>(&text).is_ok_and(|choice| choice.get("off") == Some(&serde_json::Value::Bool(false))))
}

/// The app's Sentry address, whether analytics is on or off: MODELHUM_SENTRY_DSN in place of the
/// one the build put in. `off`, and any value that is not an address on 127.0.0.1 or localhost,
/// give none, so that the variable sends to no other server. test/sentry-dsn-cases.json holds the
/// cases, which client/src/telemetry.ts passes too.
pub fn address() -> Option<Dsn> {
    address_of(std::env::var_os("MODELHUM_SENTRY_DSN"), BUILT_IN)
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
        modelhum_home: Some(place::home().to_string_lossy().into_owned()),
        relay: Some(place::built_in_relay().to_string()),
    };
    Some(options(address?, place::home(), places))
}

fn release() -> String {
    format!("{}-app@{}", flavor::COMMAND, place::version())
}

fn environment() -> &'static str {
    let version = place::version();
    let released = version.split('.').count() == 3 && version.split('.').all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()));
    if released {
        "production"
    } else {
        "development"
    }
}

fn options(dsn: Dsn, home: PathBuf, places: Places) -> ClientOptions {
    let mut options = ClientOptions::new()
        .release(release())
        .environment(environment())
        .server_name("modelhum-app")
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

pub fn flush() {
    if let Some(client) = sentry::Hub::main().client() {
        client.flush(Some(EXIT_FLUSH));
    }
}

/// Where the feedback form sends, whether analytics is on or off. A run with --do, which is a
/// test's, takes no address from the build, so it reaches only the local ingest that
/// MODELHUM_SENTRY_DSN names, or nothing.
pub fn feedback_address(one_action: bool) -> Option<Dsn> {
    feedback_address_of(std::env::var_os("MODELHUM_SENTRY_DSN"), BUILT_IN, one_action)
}

fn feedback_address_of(variable: Option<OsString>, built_in: Option<&str>, one_action: bool) -> Option<Dsn> {
    address_of(variable, if one_action { None } else { built_in })
}

/// Sends what the person wrote in the feedback form, also with analytics off, because each send is
/// their own act. It sends one envelope with Sentry's feedback item
/// (https://develop.sentry.dev/sdk/telemetry/feedbacks/), and not through the SDK, whose transport
/// the analytics choice closes. The envelope holds the message and the reply address as typed, the
/// app's version and the operating system, and nothing else.
pub async fn send_feedback(to: Option<Dsn>, message: &str, email: Option<&str>) -> Result<(), String> {
    let envelope = feedback_envelope(message, email, sentry::types::random_uuid(), SystemTime::now())?;
    let to = to.ok_or("This Modelhum app has no address to send feedback to. Send your message by email to contact@shinkai.com.")?;
    let sending = net::client()
        .post(to.envelope_api_url().as_str())
        .header("content-type", "application/x-sentry-envelope")
        .header("x-sentry-auth", to.to_auth(Some(&format!("modelhum-app/{}", place::version()))).to_string())
        .body(envelope);
    match sending.send().await {
        Err(_) => Err("Modelhum could not connect to Sentry. Make sure that this computer is connected to the internet, then send the message again.".into()),
        Ok(answer) if answer.status().is_success() => Ok(()),
        Ok(answer) => {
            let status = answer.status().as_u16();
            Err(if status == 429 {
                "Sentry takes no more messages from Modelhum at this time. Try again later.".into()
            } else {
                format!("Sentry did not accept the message (HTTP status {status}). Try again later, or send your message by email to contact@shinkai.com.")
            })
        }
    }
}

fn feedback_envelope(message: &str, email: Option<&str>, id: sentry::types::Uuid, at: SystemTime) -> Result<Vec<u8>, String> {
    if message.trim().is_empty() {
        return Err("The message is empty. Write a message, then send it.".into());
    }
    let characters = message.chars().count();
    if characters > FEEDBACK_CHARACTERS {
        return Err(format!("The message has {characters} characters, and the limit is {FEEDBACK_CHARACTERS}. Make the message shorter, then send it again."));
    }
    let id = id.simple().to_string();
    let mut feedback = serde_json::json!({ "message": message });
    if let Some(email) = email.map(str::trim).filter(|email| !email.is_empty()) {
        feedback["contact_email"] = email.into();
    }
    let payload = serde_json::json!({
        "event_id": id,
        "timestamp": at.duration_since(SystemTime::UNIX_EPOCH).map_or(0.0, |since| since.as_secs_f64()),
        "platform": "native",
        "type": "feedback",
        "level": "info",
        "release": release(),
        "environment": environment(),
        "contexts": { "feedback": feedback, "os": operating_system() },
    });
    let mut header = serde_json::to_value(sentry::protocol::EnvelopeHeaders::new().with_sent_at(at)).unwrap_or_default();
    header["event_id"] = id.into();
    Ok(format!("{header}\n{}\n{payload}", serde_json::json!({ "type": "feedback" })).into_bytes())
}

/// The name and version of the operating system, as the SDK's own context finds them, without its
/// build or kernel.
fn operating_system() -> serde_json::Value {
    let (name, version) = match sentry::integrations::contexts::utils::os_context() {
        Some(sentry::protocol::Context::Os(os)) => (os.name, os.version),
        _ => (None, None),
    };
    let mut os = serde_json::json!({ "name": name.unwrap_or_else(|| place::platform().into()) });
    if let Some(version) = version {
        os["version"] = version.into();
    }
    os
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

pub fn launched(mode: &'static str) {
    log(LogLevel::Info, format!("launch {} {mode} {}", place::version(), place::platform()));
}

/// The log line that a client command failed. It names the command and its exit code, and not
/// its arguments or what it printed, which can hold names.
pub fn client_ended(args: &[String], code: i32) {
    log(LogLevel::Warn, format!("modelhum {} ended with {code}", command(args)));
}

pub fn warn(what: &'static str) {
    log(LogLevel::Warn, what.to_string());
}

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
        "PATCH" => "PATCH",
        "DELETE" => "DELETE",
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
        Timed::start(&format!("modelhum {}", command(args)), "app.client")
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

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Scratch {
            let folder = std::env::temp_dir().join(format!("modelhum-telemetry-{name}-{}", std::process::id()));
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
        assert!(!analytics_on(&scratch.0.join("not-made")), "a home folder that does not exist yet means off");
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
    fn modelhum_status_is_never_traced() {
        let rate = |name: &str| trace_rate(&sentry::TransactionContext::new(name, "app.client"));
        assert_eq!(rate("modelhum status"), 0.0);
        assert!(rate("modelhum setup") > 0.0);
    }

    #[test]
    fn a_transaction_is_named_for_the_command_and_not_its_values() {
        let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
        assert_eq!(super::command(&args(&["contacts", "add", "ana@acme.test"])), "contacts");
        assert_eq!(super::command(&args(&["--as", "anas-macbook/claude", "agents", "remove"])), "other");
        assert_eq!(super::route("/v1/contacts/accept", super::RELAY_WORDS), "/v1/contacts/accept");
        assert_eq!(super::route("/v1/channels/ch_01J8ZZ/messages?after=ana%40acme.test", super::RELAY_WORDS), "/v1/channels/:id/messages");
        assert_eq!(super::route("/client/sessions/sess_2abc/tokens", super::CLERK_WORDS), "/client/sessions/:id/tokens");
        assert_eq!(super::route("/me", super::CLERK_WORDS), "/me");
        assert_eq!(super::route("/v1/accounts/delete", super::RELAY_WORDS), "/v1/accounts/delete");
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

    struct Ingest {
        dsn: String,
        bodies: Arc<Mutex<Vec<Vec<u8>>>>,
        heads: Arc<Mutex<Vec<String>>>,
    }

    impl Ingest {
        fn start() -> Ingest {
            let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
            let dsn = format!("http://public@127.0.0.1:{}/1", listener.local_addr().expect("an address").port());
            let bodies = Arc::new(Mutex::new(Vec::new()));
            let heads = Arc::new(Mutex::new(Vec::new()));
            let (kept, kept_heads) = (bodies.clone(), heads.clone());
            std::thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let (kept, kept_heads) = (kept.clone(), kept_heads.clone());
                    std::thread::spawn(move || answer(stream, &kept, &kept_heads));
                }
            });
            Ingest { dsn, bodies, heads }
        }

        fn items(&self) -> Vec<(Value, Value)> {
            self.bodies.lock().expect("bodies").iter().flat_map(|body| parse(body).1).collect()
        }
    }

    fn answer(stream: TcpStream, kept: &Mutex<Vec<Vec<u8>>>, kept_heads: &Mutex<Vec<String>>) {
        let mut reader = BufReader::new(stream);
        loop {
            let mut length = None;
            let mut first = true;
            let mut head = String::new();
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
                head.push_str(&header);
                if let Some((name, value)) = header.split_once(':') {
                    if name.eq_ignore_ascii_case("content-length") {
                        length = value.trim().parse::<usize>().ok();
                    }
                }
            }
            let mut body = vec![0; length.expect("a content-length")];
            reader.read_exact(&mut body).expect("the body");
            kept_heads.lock().expect("heads").push(head);
            kept.lock().expect("bodies").push(body);
            let _ = reader.get_mut().write_all(b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{}");
        }
    }

    fn client(ingest: &Ingest, home: &Path, with: impl FnOnce(sentry::ClientOptions) -> sentry::ClientOptions) -> Arc<sentry::Client> {
        let places = Places { user_home: Some("/Users/ana".into()), modelhum_home: Some(home.to_string_lossy().into_owned()), relay: Some("https://relay.modelhum.test".into()) };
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
        let home = scratch.0.join(".modelhum");
        std::fs::create_dir_all(&home).expect("a home");
        std::fs::write(home.join("analytics.json"), "{\"off\":false}\n").expect("the choice");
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
        assert_eq!(event["exception"]["values"][0]["value"], json!("could not read ~/Documents/plan.md or <modelhum-home>/keys.json for <email>"));
        assert!(event.get("server_name").is_none(), "{event}");
        let transaction = &items.iter().find(|(head, _)| head["type"] == "transaction").expect("a transaction").1;
        assert_eq!(transaction["transaction"], json!("modelhum contacts"));
        let log = &items.iter().find(|(head, _)| head["type"] == "log").expect("a log").1["items"][0];
        assert_eq!(log["body"], json!("modelhum send ended with 2"));
        assert!(log["attributes"].get("server.address").is_none(), "{log}");

        let sent = sent_text(&ingest);
        assert!(computer.len() < 3 || !sent.contains(&computer), "the computer's name, {computer}, left");
        assert!(!sent.contains(&*home.to_string_lossy()), "the Modelhum folder left");
        for pattern in never() {
            assert!(!pattern.is_match(&sent), "what left matches {pattern}");
        }
        eprintln!("sent to the ingest:\n{sent}");
    }

    #[test]
    fn a_panic_arrives_and_its_program_leaves_as_a_file_name_and_not_a_path() {
        let ingest = Ingest::start();
        let scratch = Scratch::new("panic");
        std::fs::write(scratch.0.join("analytics.json"), "{\"off\":false}\n").expect("the choice");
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

    fn feedback(to: &Ingest, message: &str, email: Option<&str>) -> Result<(), String> {
        tauri::async_runtime::block_on(super::send_feedback(Some(dsn(&to.dsn)), message, email))
    }

    fn lines(body: &[u8]) -> Vec<Value> {
        std::str::from_utf8(body).expect("UTF-8").split('\n').map(|line| serde_json::from_str(line).expect("each line is JSON")).collect()
    }

    fn keys(value: &Value) -> Vec<&str> {
        value.as_object().expect("an object").keys().map(String::as_str).collect()
    }

    #[test]
    fn feedback_is_one_envelope_of_sentrys_feedback_item_with_the_message_and_address_as_typed() {
        let ingest = Ingest::start();
        let message = "  The list is \"empty\" after sign-in.\nIt says: could not read /Users/ana/Documents/plan.md for ana@acme.test.\nCan you help? Ünïcödé ✓ \n";
        let before = std::time::SystemTime::now();
        feedback(&ingest, message, Some(" ana@acme.test ")).expect("sent");
        let after = std::time::SystemTime::now();

        let bodies = ingest.bodies.lock().expect("bodies");
        assert_eq!(bodies.len(), 1, "one request");
        let text = std::str::from_utf8(&bodies[0]).expect("UTF-8");
        assert_eq!(text.matches('\n').count(), 2, "three lines and no newline at the end: {text}");
        let lines = lines(&bodies[0]);
        let id = lines[0]["event_id"].as_str().expect("an event id").to_string();
        assert!(id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit()), "{id}");
        assert_eq!(keys(&lines[0]), ["event_id", "sent_at"], "the envelope's header");
        let sent_at = lines[0]["sent_at"].as_str().expect("RFC 3339");
        assert!(regex::Regex::new(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$").expect("valid").is_match(sent_at), "{sent_at}");
        assert_eq!(text.split('\n').nth(1), Some(r#"{"type":"feedback"}"#), "the item's header");

        let payload = &lines[2];
        assert_eq!(keys(payload), ["contexts", "environment", "event_id", "level", "platform", "release", "timestamp", "type"]);
        let events = options(dsn(&ingest.dsn), PathBuf::new(), Places::default());
        assert_eq!(
            [&payload["event_id"], &payload["type"], &payload["level"], &payload["platform"], &payload["release"], &payload["environment"]],
            [&json!(id), &json!("feedback"), &json!("info"), &json!("native"), &json!(events.release), &json!(events.environment)],
            "the release and the environment are those of the app's events"
        );
        let at = payload["timestamp"].as_f64().expect("seconds");
        let seconds = |time: std::time::SystemTime| time.duration_since(std::time::UNIX_EPOCH).expect("after 1970").as_secs_f64();
        assert!(seconds(before) <= at && at <= seconds(after), "{at}");
        assert_eq!(keys(&payload["contexts"]), ["feedback", "os"]);
        assert_eq!(payload["contexts"]["feedback"], json!({ "message": message, "contact_email": "ana@acme.test" }), "the message as typed, and the address without its spaces");
        let os = &payload["contexts"]["os"];
        assert!(keys(os).iter().all(|key| ["name", "version"].contains(key)), "{os}");
        assert!(os["name"].as_str().is_some_and(|name| !name.is_empty()), "{os}");

        let head = ingest.heads.lock().expect("heads")[0].to_ascii_lowercase();
        assert!(head.contains("content-type: application/x-sentry-envelope\r\n"), "{head}");
        assert!(head.contains("x-sentry-auth: sentry sentry_key=public, sentry_version=7"), "{head}");
        eprintln!("sent to the ingest:\n{text}");
    }

    #[test]
    fn feedback_with_no_reply_address_has_no_contact_email() {
        let ingest = Ingest::start();
        feedback(&ingest, "It works well.", None).expect("sent");
        feedback(&ingest, "It works well.", Some("  ")).expect("sent");
        let bodies = ingest.bodies.lock().expect("bodies");
        for body in bodies.iter() {
            assert_eq!(lines(body)[2]["contexts"]["feedback"], json!({ "message": "It works well." }));
        }
        assert_eq!(bodies.len(), 2);
    }

    #[test]
    fn feedback_carries_no_computer_name_or_home_folder_but_what_the_person_typed() {
        let ingest = Ingest::start();
        let program = std::env::current_exe().expect("this program");
        let places = [
            sentry::integrations::contexts::utils::server_name().expect("the computer's name"),
            crate::place::user_home().to_string_lossy().into_owned(),
            crate::place::home().to_string_lossy().into_owned(),
            program.parent().expect("a folder").to_string_lossy().into_owned(),
        ];
        let json_text = |text: &str| serde_json::to_string(text).expect("JSON").trim_matches('"').to_string();

        // What the person typed carries each place, so the search finds it there, and in no other part.
        let typed = format!("My computer is {} and my folders are {}.", places[0], places[1..].join(", "));
        feedback(&ingest, &typed, Some("ana@acme.test")).expect("sent");
        feedback(&ingest, "Thank you for Modelhum.", Some("ana@acme.test")).expect("sent");

        let bodies = ingest.bodies.lock().expect("bodies");
        let [with, without] = [&bodies[0], &bodies[1]].map(|body| String::from_utf8_lossy(body).into_owned());
        for place in places.iter().filter(|place| place.len() >= 3) {
            let place = json_text(place);
            let in_message = json_text(&typed).matches(&place).count();
            assert!(in_message >= 1);
            assert_eq!(with.matches(&place).count(), in_message, "{place} leaves only in the message that the person typed");
            assert!(!without.contains(&place), "{place} left without being typed");
        }
        let left = without.replace(&json_text("Thank you for Modelhum."), "").replace("ana@acme.test", "");
        for pattern in never() {
            assert!(!pattern.is_match(&left), "what left besides the message and the address matches {pattern}: {left}");
        }
    }

    #[test]
    fn feedback_leaves_with_analytics_off_while_the_sdk_sends_nothing() {
        let ingest = Ingest::start();
        let scratch = Scratch::new("feedback-off");
        std::fs::write(scratch.0.join("analytics.json"), "{\"off\":true}\n").expect("the choice");
        let client = client(&ingest, &scratch.0, |options| options.traces_sample_rate(1.0));
        within(&client, || {
            sentry::capture_message("a problem", sentry::Level::Error);
            super::warn("the tray has no place for the app");
            feedback(&ingest, "Sent with analytics off.", None).expect("sent");
        });
        std::thread::sleep(Duration::from_millis(300));
        let items = ingest.items();
        assert_eq!(items.len(), 1, "only the feedback arrives: {items:?}");
        assert_eq!(items[0].0, json!({ "type": "feedback" }));
        assert_eq!(items[0].1["contexts"]["feedback"]["message"], json!("Sent with analytics off."));
    }

    #[test]
    fn an_empty_message_and_one_over_4000_characters_are_refused_and_send_nothing() {
        let ingest = Ingest::start();
        for empty in ["", "  \n\t "] {
            assert_eq!(feedback(&ingest, empty, Some("ana@acme.test")), Err("The message is empty. Write a message, then send it.".to_string()), "{empty:?}");
        }
        let too_long = "ü".repeat(4_001);
        assert_eq!(feedback(&ingest, &too_long, None), Err("The message has 4001 characters, and the limit is 4000. Make the message shorter, then send it again.".to_string()));
        assert_eq!(ingest.bodies.lock().expect("bodies").len(), 0, "nothing was sent");

        // The limit counts characters, not bytes: 4,000 of them in 8,000 bytes is a message that is sent.
        let longest = "ü".repeat(4_000);
        feedback(&ingest, &longest, None).expect("4,000 characters are sent");
        assert_eq!(lines(&ingest.bodies.lock().expect("bodies")[0])[2]["contexts"]["feedback"]["message"], json!(longest));
    }

    #[test]
    fn with_no_address_feedback_sends_nothing_and_a_run_with_do_takes_no_address_from_the_build() {
        let ingest = Ingest::start();
        let local = ingest.dsn.as_str();
        let other = "https://public@o1.ingest.sentry.example/2";
        // The listener stands in for the build's address, so that a request to it would be seen.
        let cases: [(&str, Option<&str>, Option<&str>, bool, bool); 6] = [
            ("the build's address", None, Some(local), false, true),
            ("--do with the build's address", None, Some(local), true, false),
            ("--do with a local ingest named", Some(local), Some(other), true, true),
            ("--do with another address named", Some(other), Some(local), true, false),
            ("MODELHUM_SENTRY_DSN=off", Some("off"), Some(local), false, false),
            ("a build with no address", None, None, false, false),
        ];
        for (name, variable, built_in, one_action, sends) in cases {
            let address = super::feedback_address_of(variable.map(Into::into), built_in, one_action);
            assert_eq!(address.is_some(), sends, "{name}");
            let before = ingest.bodies.lock().expect("bodies").len();
            let sent = tauri::async_runtime::block_on(super::send_feedback(address, "Hello.", None));
            let arrived = ingest.bodies.lock().expect("bodies").len() - before;
            if sends {
                assert_eq!((sent, arrived), (Ok(()), 1), "{name}");
            } else {
                let refused = Err("This Modelhum app has no address to send feedback to. Send your message by email to contact@shinkai.com.".to_string());
                assert_eq!((sent, arrived), (refused, 0), "{name}");
            }
        }
    }

    #[test]
    fn feedback_that_sentry_refuses_or_cannot_be_reached_is_not_sent() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let port = listener.local_addr().expect("an address").port();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream);
                let mut length = 0;
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap_or(0) > 0 && line != "\r\n" {
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap_or(0);
                    }
                    line.clear();
                }
                let _ = reader.read_exact(&mut vec![0; length]);
                let _ = reader.get_mut().write_all(b"HTTP/1.1 429 Too Many Requests\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
            }
        });
        let limited = tauri::async_runtime::block_on(super::send_feedback(Some(dsn(&format!("http://public@127.0.0.1:{port}/1"))), "Hello.", None));
        assert_eq!(limited, Err("Sentry takes no more messages from Modelhum at this time. Try again later.".to_string()));

        let closed = TcpListener::bind("127.0.0.1:0").expect("a port");
        let gone = format!("http://public@127.0.0.1:{}/1", closed.local_addr().expect("an address").port());
        drop(closed);
        let unreachable = tauri::async_runtime::block_on(super::send_feedback(Some(dsn(&gone)), "Hello.", None));
        assert_eq!(unreachable, Err("Modelhum could not connect to Sentry. Make sure that this computer is connected to the internet, then send the message again.".to_string()));
    }
}
