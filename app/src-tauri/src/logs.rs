// What the app keeps for whoever looks into a problem later, in ~/.modelhum/logs (or
// $MODELHUM_HOME/logs). `modelhum logs` prints it with the client's own log, and Settings exports it.
//
//   app.log          a line at launch, and one for each client command that failed
//   app-state.json   what the app last knew: the section on show, sign-in, setup, the last
//                    problem of each section and when, and the last refresh
//
// Nothing a message says goes in, and nothing secret: no title, no text, no token, no key.

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::place;

/// The client runs on other threads, so lines are written one at a time.
static WRITING: Mutex<()> = Mutex::new(());

fn folder() -> PathBuf {
    place::home().join("logs")
}

/// The time now as 2026-11-18T21:04:05Z. The date is worked out from the days since 1970.
pub fn now() -> String {
    let seconds = SystemTime::now().duration_since(UNIX_EPOCH).map(|since| since.as_secs()).unwrap_or(0);
    let (days, of_day) = (seconds / 86_400, seconds % 86_400);
    // The civil calendar from a count of days, as in Howard Hinnant's "days_from_civil" paper.
    let shifted = days as i64 + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 { month_index + 3 } else { month_index - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", of_day / 3_600, of_day % 3_600 / 60, of_day % 60)
}

pub fn write(line: &str) {
    let text = format!("{} {}\n", now(), line.split(['\n', '\r']).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" "));
    let _one_at_a_time = WRITING.lock();
    let file = folder().join("app.log");
    let _ = fs::create_dir_all(folder());
    // Past about 1 MB the log moves to app.log.1, so that the two together stay small.
    if fs::metadata(&file).map(|facts| facts.len() > 1_000_000).unwrap_or(false) {
        let older = folder().join("app.log.1");
        let _ = fs::remove_file(&older);
        let _ = fs::rename(&file, older);
    }
    if let Ok(mut log) = fs::OpenOptions::new().create(true).append(true).open(&file) {
        let _ = log.write_all(text.as_bytes());
    }
}

/// Writes app-state.json, with this app's process next to what the window knows.
pub fn save_state(mut state: serde_json::Value) {
    if let Some(fields) = state.as_object_mut() {
        fields.insert("pid".into(), std::process::id().into());
    }
    let Ok(text) = serde_json::to_string_pretty(&state) else { return };
    let _one_at_a_time = WRITING.lock();
    let _ = fs::create_dir_all(folder());
    // Written beside the file and moved over it, so that a reader never sees half of it.
    let beside = folder().join("app-state.json.new");
    if fs::write(&beside, text).is_ok() {
        let _ = fs::rename(beside, folder().join("app-state.json"));
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_time_is_written_as_a_date() {
        let now = super::now();
        assert_eq!(now.len(), 20, "{now}");
        assert!(now.starts_with("20") && now.ends_with('Z') && &now[10..11] == "T", "{now}");
    }
}
