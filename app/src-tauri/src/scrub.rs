use std::sync::LazyLock;

use regex::Regex;
use serde::Deserialize;
use serde_json::{Map, Value};

/// Folders of the person's own that become `~` and `<modelhum-home>`, and the relay whose
/// addresses may leave with their origin and path. As `Places` in client/src/scrub.ts.
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Places {
    pub user_home: Option<String>,
    pub modelhum_home: Option<String>,
    pub relay: Option<String>,
}

const DELETED: [&str; 9] = ["breadcrumbs", "server_name", "user", "user_agent.original", "server.address", "client.address", "query_string", "url.query", "http.query"];
const REQUEST_DELETED: [&str; 4] = ["headers", "cookies", "data", "env"];
const VALUE_CHARS: usize = 300;

// The patterns of client/src/scrub.ts, which JavaScript reads without its `u` flag. There `\b` and
// `\w` are ASCII, `i` folds only ASCII letters, and `\s` is the set below, which differs from Rust's
// `\s` in U+0085 and U+FEFF: https://tc39.es/ecma262/#sec-compiletocharset
const SPACE: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

fn pattern(text: &str) -> Regex {
    Regex::new(&text.replace("SPACE", SPACE)).expect("the scrub's patterns are valid")
}

static WEB_ADDRESS: LazyLock<Regex> = LazyLock::new(|| pattern(r#"(?-u:\b)(?i-u:https?|wss?)://[^SPACE"'<>`]+"#));
static HOME: LazyLock<Regex> = LazyLock::new(|| pattern(r#"(?:(?i-u:/users/|/home/)|(?-u:\b)(?i-u:[a-z]:[\\/]users[\\/]))[^\\/SPACE"'<>:]+"#));
static BEARER: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?-u:\b)(Bearer[SPACE]+)[^SPACE]+"));
static SECRET: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?-u:\b)(?i-u:h[kli]_)[A-Za-z0-9_.-]{16,}|(?-u:\b)(?i-u:eyj)[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*|(?-u:\b)(?i-u:[0-9a-f]{64})(?-u:\b)"));
static ACCOUNT: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?-u:\b)acc_[0-9A-Za-z]{26}(?-u:\b)"));
static EMAIL: LazyLock<Regex> = LazyLock::new(|| pattern(r"[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}"));

/// The rules of client/src/scrub.ts, which test/scrub-cases.json holds for both, and one rule of
/// the app's own: a debug image leaves with its file's name and not its path.
pub struct Scrub {
    named: Vec<(String, &'static str)>,
    relay: Option<String>,
}

impl Scrub {
    pub fn new(places: &Places) -> Scrub {
        let long = |place: &Option<String>| place.clone().filter(|place| place.encode_utf16().count() > 1);
        let named = [(long(&places.modelhum_home), "<modelhum-home>"), (long(&places.user_home), "~")].into_iter().filter_map(|(place, to)| Some((place?, to))).collect();
        let relay = places.relay.as_deref().and_then(|relay| url::Url::parse(relay).ok()).map(|url| url.origin().ascii_serialization());
        Scrub { named, relay }
    }

    fn text(&self, text: &str) -> String {
        let mut text = text.to_string();
        for (place, to) in &self.named {
            text = replace_place(&text, place, to);
        }
        let text = WEB_ADDRESS.replace_all(&text, |found: &regex::Captures| self.address(&found[0]));
        let text = HOME.replace_all(&text, "~");
        let text = BEARER.replace_all(&text, "${1}<secret>");
        let text = SECRET.replace_all(&text, "<secret>");
        let text = ACCOUNT.replace_all(&text, "<account>");
        replace_emails(&text)
    }

    fn address(&self, found: &str) -> String {
        match url::Url::parse(found) {
            Ok(url) if Some(url.origin().ascii_serialization()) == self.relay => format!("{}{}", url.origin().ascii_serialization(), url.path()),
            _ => "<url>".into(),
        }
    }

    fn walk(&self, value: Value, key: Option<&str>) -> Value {
        match value {
            Value::String(text) => Value::String(self.text(&text)),
            Value::Array(values) => Value::Array(values.into_iter().map(|value| self.walk(value, None)).collect()),
            Value::Object(fields) => Value::Object(
                fields
                    .into_iter()
                    .filter(|(name, _)| !deleted(name, key))
                    .map(|(name, inner)| {
                        let walked = self.walk(inner, Some(&name));
                        (name, walked)
                    })
                    .collect(),
            ),
            other => other,
        }
    }

    /// The envelope as it may leave. None means that nothing may leave. An item whose payload is
    /// not JSON is left out.
    pub fn envelope(&self, bytes: &[u8]) -> Option<Vec<u8>> {
        let mut at = 0;
        let top = object(line(bytes, &mut at))?;
        let mut clean_top = self.walk(Value::Object(top.clone()), None);
        // Sentry reads the envelope header's dsn to route an envelope that comes through a tunnel:
        // https://develop.sentry.dev/sdk/data-model/envelopes/
        if let Some(dsn @ Value::String(_)) = top.get("dsn") {
            clean_top["dsn"] = dsn.clone();
        }
        let mut lines = vec![serde_json::to_vec(&clean_top).ok()?];
        while at < bytes.len() {
            let item = object(line(bytes, &mut at))?;
            let payload = match item.get("length") {
                Some(length) => {
                    let left = bytes.len().checked_sub(at)?;
                    let length = whole(length).filter(|length| *length <= left)?;
                    let payload = &bytes[at..at + length];
                    at += length;
                    if bytes.get(at) == Some(&b'\n') {
                        at += 1;
                    }
                    payload
                }
                None => line(bytes, &mut at),
            };
            let Some(parsed) = json(payload) else { continue };
            let mut cleaned = self.walk(parsed, None);
            shorten_exceptions(&mut cleaned);
            cut_image_paths(&mut cleaned);
            let text = serde_json::to_vec(&cleaned).ok()?;
            let mut head = self.walk(Value::Object(item.clone()), None);
            if item.contains_key("length") {
                head["length"] = text.len().into();
            }
            lines.push(serde_json::to_vec(&head).ok()?);
            lines.push(text);
        }
        let mut out = lines.join(&b'\n');
        out.push(b'\n');
        Some(out)
    }
}

fn deleted(name: &str, key: Option<&str>) -> bool {
    DELETED.contains(&name)
        || name.starts_with("user.")
        || name.starts_with("culture.")
        || (key == Some("request") && REQUEST_DELETED.contains(&name))
        || (key == Some("contexts") && name == "culture")
}

fn line<'a>(bytes: &'a [u8], at: &mut usize) -> &'a [u8] {
    let start = (*at).min(bytes.len());
    let end = bytes[start..].iter().position(|byte| *byte == b'\n').map_or(bytes.len(), |found| start + found);
    *at = end + 1;
    &bytes[start..end]
}

// scrub.ts decodes with a TextDecoder, which drops a byte order mark before JSON.parse reads
// the text: https://encoding.spec.whatwg.org/#utf-8-decode
fn json(part: &[u8]) -> Option<Value> {
    serde_json::from_slice(part.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(part)).ok()
}

fn object(part: &[u8]) -> Option<Map<String, Value>> {
    match json(part)? {
        Value::Object(fields) => Some(fields),
        _ => None,
    }
}

// A length as JavaScript's Number.isInteger takes it, so 5.0 is one.
fn whole(length: &Value) -> Option<usize> {
    let length = length.as_f64()?;
    (length >= 0.0 && length.fract() == 0.0 && length < usize::MAX as f64).then_some(length as usize)
}

// Each `place` that no letter, digit, dot, underscore or hyphen follows. scrub.ts says this with
// a lookahead, which the regex crate does not have: https://docs.rs/regex/latest/regex/#syntax
fn replace_place(text: &str, place: &str, to: &str) -> String {
    let mut out = String::new();
    let (mut kept, mut from) = (0, 0);
    while let Some(found) = text[from..].find(place) {
        let start = from + found;
        let end = start + place.len();
        if text[end..].chars().next().is_some_and(|next| next.is_ascii_alphanumeric() || matches!(next, '.' | '_' | '-')) {
            from = start + text[start..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        out.push_str(&text[kept..start]);
        out.push_str(to);
        (kept, from) = (end, end);
    }
    out.push_str(&text[kept..]);
    out
}

fn replace_emails(text: &str) -> String {
    let mut out = String::new();
    let mut kept = 0;
    while let Some(found) = EMAIL.find_at(text, kept) {
        out.push_str(&text[kept..found.start()]);
        out.push_str("<email>");
        kept = (0..2).try_fold(found.end(), |end, _| name_after(text, end).ok_or(end)).unwrap_or_else(|end| end);
    }
    out.push_str(&text[kept..]);
    out
}

// NAME in scrub.ts, which uses a lookahead that the regex crate does not have: a slash, then a
// device's or an agent's name that is the whole run of [a-z0-9-] after it, 1 to 24 long, with no
// hyphen at either end, and not before [A-Z_] (the run took the rest of [A-Za-z0-9_-]) or a dot
// and a letter or digit.
fn name_after(text: &str, end: usize) -> Option<usize> {
    let rest = text[end..].strip_prefix('/')?;
    let run = rest.bytes().take_while(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-').count();
    let name = &rest.as_bytes()[..run];
    let ends = |byte: Option<&u8>| byte.is_some_and(|byte| *byte != b'-');
    let after = &rest.as_bytes()[run..];
    let follows = match after {
        [next, ..] if next.is_ascii_uppercase() || *next == b'_' => true,
        [b'.', next, ..] => next.is_ascii_alphanumeric(),
        _ => false,
    };
    (run <= 24 && ends(name.first()) && ends(name.last()) && !follows).then_some(end + 1 + run)
}

fn shorten_exceptions(payload: &mut Value) {
    let Some(values) = payload.pointer_mut("/exception/values").and_then(Value::as_array_mut) else { return };
    for exception in values.iter_mut().filter_map(Value::as_object_mut) {
        let Some(Value::String(value)) = exception.get("value") else { continue };
        // V8 and JavaScriptCore put the text that JSON.parse could not read in a SyntaxError's message.
        let shorter = if exception.get("type").and_then(Value::as_str) == Some("SyntaxError") {
            "(removed)".to_string()
        } else if value.chars().count() > VALUE_CHARS {
            format!("{}…", value.chars().take(VALUE_CHARS - 1).collect::<String>())
        } else {
            continue;
        };
        exception.insert("value".into(), shorter.into());
    }
}

// The Rust SDK names each loaded program and library by its path, which can hold the person's
// folders: https://develop.sentry.dev/sdk/data-model/event-payloads/debugmeta/
fn cut_image_paths(payload: &mut Value) {
    let Some(images) = payload.pointer_mut("/debug_meta/images").and_then(Value::as_array_mut) else { return };
    for image in images.iter_mut().filter_map(Value::as_object_mut) {
        for key in ["name", "code_file", "debug_file"] {
            if let Some(Value::String(path)) = image.get_mut(key) {
                *path = path.rsplit(['/', '\\']).next().unwrap_or_default().to_string();
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::{Places, Scrub};
    use regex::Regex;
    use serde::Deserialize;
    use serde_json::{json, Value};

    #[derive(Deserialize)]
    struct Cases {
        never: Vec<String>,
        cases: Vec<Case>,
    }

    #[derive(Deserialize)]
    struct Case {
        name: String,
        #[serde(default)]
        places: Places,
        #[serde(rename = "in")]
        input: Option<Vec<Value>>,
        raw: Option<String>,
        out: Option<Vec<Value>>,
    }

    fn cases() -> Cases {
        serde_json::from_str(include_str!("../../../test/scrub-cases.json")).expect("test/scrub-cases.json is valid")
    }

    /// The patterns of `never`, which test/scrub.test.ts reads with JavaScript's ASCII `\b`.
    pub fn never() -> Vec<Regex> {
        cases().never.iter().map(|pattern| Regex::new(&pattern.replace(r"\b", r"(?-u:\b)")).expect("a never pattern reads as a Rust pattern")).collect()
    }

    /// An envelope of these lines, each item's length set as test/scrub.test.ts sets it.
    fn envelope_text(lines: &[Value]) -> Vec<u8> {
        let mut parts: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
        for at in (1..lines.len()).step_by(2) {
            if lines[at].get("length").is_some() {
                let mut header = lines[at].clone();
                header["length"] = parts[at + 1].len().into();
                parts[at] = header.to_string();
            }
        }
        format!("{}\n", parts.join("\n")).into_bytes()
    }

    /// The header and the items, read as test/ingest.ts reads them, and each length checked.
    pub fn parse(bytes: &[u8]) -> (Value, Vec<(Value, Value)>) {
        let text = std::str::from_utf8(bytes).expect("what leaves is UTF-8");
        let (header, mut rest) = text.split_once('\n').expect("an envelope header");
        let mut items = Vec::new();
        while !rest.is_empty() {
            let (head, after) = rest.split_once('\n').expect("an item header");
            let head: Value = serde_json::from_str(head).expect("an item header is JSON");
            let (payload, after) = match head.get("length").and_then(Value::as_u64) {
                Some(length) => {
                    let (payload, after) = after.split_at(length as usize);
                    (payload, after.strip_prefix('\n').unwrap_or(after))
                }
                None => after.split_once('\n').unwrap_or((after, "")),
            };
            items.push((head, serde_json::from_str(payload).expect("a payload of its length is JSON")));
            rest = after;
        }
        (serde_json::from_str(header).expect("the envelope header is JSON"), items)
    }

    fn without_length(mut header: Value) -> Value {
        if let Some(fields) = header.as_object_mut() {
            fields.remove("length");
        }
        header
    }

    #[test]
    fn the_shared_cases_leave_as_client_src_scrub_ts_leaves_them() {
        let Cases { cases, .. } = cases();
        let never = never();
        assert!(cases.len() >= 25 && never.len() >= 11, "{} cases, {} never patterns", cases.len(), never.len());
        for case in &cases {
            let input = match (&case.raw, &case.input) {
                (Some(raw), _) => raw.clone().into_bytes(),
                (None, Some(lines)) => envelope_text(lines),
                (None, None) => panic!("{}: no input", case.name),
            };
            let scrub = Scrub::new(&case.places);
            let left = scrub.envelope(&input);
            let Some(wanted) = &case.out else {
                assert_eq!(left, None, "{}", case.name);
                continue;
            };
            let left = left.unwrap_or_else(|| panic!("{}: nothing left", case.name));
            let (header, items) = parse(&left);
            assert_eq!(header, wanted[0], "{}: envelope header", case.name);
            let wanted_items: Vec<(Value, Value)> = wanted[1..].chunks(2).map(|pair| (pair[0].clone(), pair[1].clone())).collect();
            assert_eq!(items.len(), wanted_items.len(), "{}: items", case.name);
            for ((head, payload), (wanted_head, wanted_payload)) in items.iter().zip(&wanted_items) {
                assert_eq!(head.get("length").is_some(), wanted_head.get("length").is_some(), "{}: an item keeps or lacks a length as it came", case.name);
                assert_eq!(without_length(head.clone()), without_length(wanted_head.clone()), "{}: item header", case.name);
                assert_eq!(payload, wanted_payload, "{}: payload", case.name);
            }
            let text = String::from_utf8(left.clone()).expect("UTF-8");
            let (first, rest) = text.split_once('\n').expect("a header line");
            let checked = format!("{}\n{rest}", Regex::new(r#""dsn":"[^"]*""#).expect("valid").replace(first, ""));
            for pattern in &never {
                assert!(!pattern.is_match(&checked), "{}: what leaves matches {pattern}:\n{checked}", case.name);
            }
            assert_eq!(scrub.envelope(&left).as_deref(), Some(left.as_slice()), "{}: a second scrub changes nothing", case.name);
        }
    }

    #[test]
    fn an_address_leaves_whole_with_a_device_and_an_agent() {
        let scrub = Scrub::new(&Places::default());
        for device in ["anas-macbook-pro", "desktop-7q2k9lm", "x", "a23456789012345678901234"] {
            for agent in ["claude", "codex-2", "a"] {
                let message = format!("Sent to ana@acme.test/{device}/{agent}. Then ana@acme.test/{device}, and ana@acme.test/{device}/{agent}/read");
                let left = scrub.envelope(format!("{{}}\n{{\"type\":\"event\"}}\n{}\n", json!({ "message": message })).as_bytes()).expect("it leaves");
                assert_eq!(parse(&left).1[0].1, json!({ "message": "Sent to <email>. Then <email>, and <email>/read" }), "{device}/{agent}");
            }
        }
    }

    #[test]
    fn a_debug_image_leaves_with_its_file_name_and_not_its_path() {
        let event = json!({ "debug_meta": { "images": [
            { "type": "macho", "name": "/Users/ana/Applications/Modelhum.app/Contents/MacOS/Modelhum", "debug_file": "/Users/ana/x/Modelhum.dSYM" },
            { "type": "pe", "code_file": "C:\\Users\\ana\\.modelhum\\Modelhum.exe" },
            { "type": "elf", "name": "/usr/lib/libc.so.6" }
        ] } });
        let left = Scrub::new(&Places::default()).envelope(format!("{{}}\n{{\"type\":\"event\"}}\n{event}\n").as_bytes()).expect("it leaves");
        assert_eq!(
            parse(&left).1[0].1["debug_meta"]["images"],
            json!([
                { "type": "macho", "name": "Modelhum", "debug_file": "Modelhum.dSYM" },
                { "type": "pe", "code_file": "Modelhum.exe" },
                { "type": "elf", "name": "libc.so.6" }
            ])
        );
    }
}
