//! Adopting audio files that are already on this machine.
//!
//! The other two sources *produce* files — the generator renders them, the
//! importer downloads them — and both write into the library directory. This
//! one only takes note of what is already there. Nothing is copied and nothing
//! is moved: a row points at the file where the user keeps it, and deleting the
//! row leaves the file untouched.
//!
//! That is the whole reason the media server resolves paths through the
//! database rather than serving a directory. A row here can point anywhere on
//! the filesystem, and it plays exactly like a generated one.

use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::library::{find_by_path, insert_local, update_local_meta, Library, LocalTrack};

/// Emitted as the scan works through what it found.
pub const EV_PROGRESS: &str = "local:progress";

/// What counts as audio.
///
/// Every one of these decodes through GStreamer and has a content type the
/// media server knows, so anything matched here really is playable rather than
/// merely recognised.
const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "m4a", "mp4", "aac", "ogg", "oga", "opus", "wav", "wave", "aiff", "aif", "wma",
    "alac", "ape", "mpc", "webm",
];

/// How deep a folder tree is followed.
///
/// Music collections nest a few levels — artist, album, disc — and stopping at
/// eight covers that with room to spare while putting a hard bound on a scan
/// pointed at a filesystem root.
const MAX_DEPTH: usize = 8;

/// Ceiling on one scan.
///
/// A folder chosen by mistake — a home directory, or `/` — should come back
/// with a clear answer rather than probing tens of thousands of files. The
/// report says when this was hit, so a truncated scan never looks complete.
const MAX_FILES: usize = 20_000;

/// How long one `ffprobe` run may take before the file is given up on.
///
/// A probe reads a file's headers, which takes milliseconds locally and a
/// second or two off a slow share. A probe still going after this long is a
/// share that has stopped answering, and without a bound one such file holds
/// the whole scan — and the panel's "Searching…" — forever.
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    pub added: usize,
    /// Files already in the library, by path.
    pub skipped: usize,
    /// Rows already held whose title was repaired from the file's own tags.
    /// See [`needs_retitle`].
    pub updated: usize,
    /// Files that looked like audio but could not be read as any.
    pub failed: usize,
    /// True when [`MAX_FILES`] stopped the walk before it ran out of folders.
    pub truncated: bool,
    /// First few failures, for a message the user can act on.
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub done: usize,
    pub total: usize,
    /// Name of the file being probed, for something to show while it works.
    pub current: String,
}

/// Walk `paths` — files, folders, or a mix — and adopt every audio file found.
#[tauri::command(async)]
pub fn scan_local(
    app: AppHandle,
    lib: State<'_, Library>,
    paths: Vec<String>,
) -> Result<ScanReport, String> {
    // Checked once, up front. Without it a missing `ffprobe` fails every file
    // individually, and a folder of perfectly good MP3s comes back as "500
    // could not be read" — pointing the user at their files rather than at the
    // one tool they need to install.
    ffprobe_available()?;

    let (files, truncated) = collect(&paths);
    let total = files.len();
    let conn = lib.connect()?;

    // Committed in batches rather than per row. SQLite gives every unwrapped
    // INSERT its own transaction, and therefore its own fsync: adopting a real
    // music collection of several thousand files that way takes minutes of
    // pure disk sync. An interrupted scan keeps everything up to the last
    // commit rather than nothing.
    //
    // Each batch is probed first and written second. Holding a transaction
    // across the probes would keep the write lock through up to BATCH ffprobe
    // runs — seconds locally, far longer off a share — and every other writer
    // (a play count, a rating, a finished download, the generator) would time
    // out behind it. A deferred `BEGIN` would be worse still: its first read
    // pins a snapshot, so any commit from elsewhere before its first insert
    // fails the rest of the batch outright with "database is locked". The
    // writes go in under `BEGIN IMMEDIATE`, which takes the lock up front and
    // waits its turn for it like everyone else.
    const BATCH: usize = 200;

    let mut report = ScanReport {
        added: 0,
        skipped: 0,
        updated: 0,
        failed: 0,
        truncated,
        errors: Vec::new(),
    };
    let fail = |report: &mut ScanReport, err: String| {
        report.failed += 1;
        if report.errors.len() < 5 {
            report.errors.push(err);
        }
    };

    enum Write {
        Insert(LocalTrack),
        Update(i64, LocalTrack),
    }

    for (batch_no, batch) in files.chunks(BATCH).enumerate() {
        let mut writes = Vec::new();
        for (offset, found) in batch.iter().enumerate() {
            let file = &found.path;
            let _ = app.emit(
                EV_PROGRESS,
                ScanProgress {
                    done: batch_no * BATCH + offset,
                    total,
                    current: file_label(file),
                },
            );

            // The row stores the path as text, and a name that is not UTF-8
            // would be stored lossily — a row whose path names no file, which
            // never plays and which the next Refresh prunes again.
            let Some(path) = file.to_str() else {
                fail(&mut report, format!("{}: file name is not UTF-8", file_label(file)));
                continue;
            };
            match held(&conn, path, found.walked.to_str())? {
                Some((id, title)) if needs_retitle(file, &title) => match probe(file) {
                    // Leave the row exactly as it is. A file that would not
                    // probe this time is a network share gone quiet, not a
                    // reason to throw away the only title the row has.
                    Err(_) => report.skipped += 1,
                    Ok(found) => writes.push(Write::Update(id, found)),
                },
                Some(_) => report.skipped += 1,
                // A ready row pointing at a file named `.mp3` that holds no
                // audio stalls a deck, so anything `probe` refuses stays out.
                None => match probe(file) {
                    Err(why) => fail(&mut report, why.describe(file)),
                    Ok(found) => writes.push(Write::Insert(found)),
                },
            }
        }

        if writes.is_empty() {
            continue;
        }
        conn.execute_batch("BEGIN IMMEDIATE").map_err(|e| e.to_string())?;
        for write in &writes {
            match write {
                Write::Insert(found) => match insert_local(&conn, found) {
                    Ok(_) => report.added += 1,
                    Err(err) => fail(&mut report, err),
                },
                Write::Update(id, found) => match update_local_meta(&conn, *id, found) {
                    Ok(()) => report.updated += 1,
                    Err(err) => fail(&mut report, err),
                },
            }
        }
        conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
    }

    let _ = app.emit(
        EV_PROGRESS,
        ScanProgress {
            done: total,
            total,
            current: String::new(),
        },
    );
    Ok(report)
}

/// The row already holding this file, if any: by the canonical path the scanner
/// stores, else by the path as it was walked.
///
/// The second lookup is for rows the scanner did not write. The importer
/// records the path `yt-dlp` printed, which is spelled through whatever the
/// user typed as the destination — `~/Music`, even when that is a link to
/// `/mnt/nas/Music`. Walking the same `~/Music` reaches the file under that
/// same spelling, and without this every download in it would be adopted a
/// second time as a `local` row.
fn held(
    conn: &rusqlite::Connection,
    canonical: &str,
    walked: Option<&str>,
) -> Result<Option<(i64, String)>, String> {
    if let Some(row) = find_by_path(conn, canonical)? {
        return Ok(Some(row));
    }
    match walked {
        Some(walked) if walked != canonical => find_by_path(conn, walked),
        _ => Ok(None),
    }
}

/// Whether a row already in the library is worth probing a second time.
///
/// Re-scanning a folder is meant to be cheap: a path already held is a database
/// lookup and nothing else, which is what lets a twenty-thousand-file collection
/// be re-scanned without twenty thousand `ffprobe` runs. This is the one
/// exception, and it is drawn as narrowly as it can be — the stored title has to
/// be *verbatim* the filename, and that filename has to carry a video ID.
///
/// That is exactly the shape left behind by the scanner reading only container
/// tags: every `.opus` yt-dlp wrote was adopted under its own filename, ID and
/// all. Nothing a user has renamed and nothing tagged matches, and the repair
/// does not repeat — once the title is the real one it no longer equals the
/// stem, so the next scan skips the row for good.
fn needs_retitle(file: &Path, stored: &str) -> bool {
    let raw = stem(file);
    stored == raw && strip_video_id(&raw).is_some()
}

// ---------------------------------------------------------------------------
// Walking
// ---------------------------------------------------------------------------

/// One audio file the walk turned up.
#[derive(Debug)]
struct Found {
    /// Canonical: what the row stores, and what deduplicates the walk.
    path: PathBuf,
    /// The same file as it was reached from the folder the user picked, which
    /// differs from `path` wherever a symlink sits along the way. See [`held`].
    walked: PathBuf,
}

/// Every audio file under `roots`, deduplicated, plus whether the walk was cut
/// short by [`MAX_FILES`].
fn collect(roots: &[String]) -> (Vec<Found>, bool) {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let mut truncated = false;

    for root in roots {
        let path = PathBuf::from(root);
        walk(&path, 0, &mut found, &mut seen, &mut truncated);
    }

    // Alphabetical, so a scan of an album folder adds its tracks in the order
    // they appear on disk rather than whatever order the filesystem hands back.
    found.sort_by(|a, b| a.path.cmp(&b.path));
    (found, truncated)
}

fn walk(
    path: &Path,
    depth: usize,
    found: &mut Vec<Found>,
    seen: &mut HashSet<PathBuf>,
    truncated: &mut bool,
) {
    if found.len() >= MAX_FILES {
        *truncated = true;
        return;
    }

    // `symlink_metadata` rather than `metadata`: a symlink pointing back up its
    // own tree would otherwise be followed until the depth cap, adding every
    // file under it again on the way.
    //
    // The folder the user actually picked is the exception: `~/Music` is often
    // itself a link to a share, and skipping it would scan nothing and say so
    // only as "added 0".
    let meta = if depth == 0 {
        std::fs::metadata(path)
    } else {
        std::fs::symlink_metadata(path)
    };
    let Ok(meta) = meta else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }

    if meta.is_file() {
        if !is_audio(path) {
            return;
        }
        // Canonical, so the same file reached through two different folder
        // arguments is adopted once.
        let key = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        if seen.insert(key.clone()) {
            found.push(Found {
                path: key,
                walked: path.to_path_buf(),
            });
        }
        return;
    }

    if !meta.is_dir() || depth >= MAX_DEPTH {
        return;
    }
    // A dot-directory in a music folder is cache or metadata, never music.
    if depth > 0 && file_label(path).starts_with('.') {
        return;
    }
    let Ok(entries) = std::fs::read_dir(path) else {
        return;
    };
    for entry in entries.flatten() {
        walk(&entry.path(), depth + 1, found, seen, truncated);
    }
}

fn is_audio(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let ext = ext.to_ascii_lowercase();
    AUDIO_EXTENSIONS.contains(&ext.as_str())
}

fn file_label(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

/// Why a file did not become a track.
#[derive(Debug, PartialEq)]
enum ProbeError {
    /// ffprobe ran and found no audio stream, or none with a duration.
    NoAudio,
    /// ffprobe was still going after [`PROBE_TIMEOUT`].
    TimedOut,
    /// ffprobe could not be started at all.
    NoProbe(String),
}

impl ProbeError {
    fn describe(&self, file: &Path) -> String {
        let name = file_label(file);
        match self {
            Self::NoAudio => format!("no audio in {name}"),
            Self::TimedOut => format!("timed out reading {name}"),
            Self::NoProbe(err) => format!("could not run ffprobe on {name}: {err}"),
        }
    }
}

/// Fails, with a message naming the fix, when `ffprobe` cannot be run.
fn ffprobe_available() -> Result<(), String> {
    let mut cmd = crate::proc::external("ffprobe");
    cmd.arg("-version");
    match run_bounded(cmd, PROBE_TIMEOUT) {
        Err(ProbeError::NoProbe(_)) => Err(
            "ffprobe is not installed (it comes with ffmpeg); install ffmpeg \
             (`sudo pacman -S ffmpeg`) to add local files"
                .to_string(),
        ),
        // Anything else — even a `-version` that somehow hangs — is left for
        // the per-file probes to report; the tool is at least there.
        _ => Ok(()),
    }
}

/// Run `cmd` to completion and return its stdout, or give up after `limit`.
///
/// `Command::output` has no deadline, and a read stuck on a dead mount never
/// returns. Stdout is drained on its own thread so the child cannot block on a
/// full pipe while it is being waited for, and so the wait can be bounded.
///
/// On a timeout the child is killed and *not* waited for here. A process stuck
/// in uninterruptible sleep on a dead share does not die even from SIGKILL, and
/// joining it would hang the scan exactly as before; a detached thread reaps it
/// whenever it does go, so it never lingers as a zombie.
fn run_bounded(mut cmd: Command, limit: Duration) -> Result<Vec<u8>, ProbeError> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| ProbeError::NoProbe(e.to_string()))?;

    let mut stdout = child.stdout.take().expect("stdout is piped");
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        let _ = tx.send(buf);
    });

    let deadline = Instant::now() + limit;
    let give_up = |mut child: std::process::Child| {
        let _ = child.kill();
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Err(ProbeError::TimedOut)
    };

    let Ok(out) = rx.recv_timeout(limit) else {
        return give_up(child);
    };
    // Stdout is closed, so the child is on its way out; still bounded, because
    // a closed pipe is not proof of an exit.
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(out),
            Ok(Some(_)) => return Err(ProbeError::NoAudio),
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(5))
            }
            Ok(None) => return give_up(child),
            Err(e) => return Err(ProbeError::NoProbe(e.to_string())),
        }
    }
}

/// Duration and tags in one pass, or why this is not a track.
///
/// The duration is what the crossfade schedules itself against, so it is
/// measured rather than guessed; a file with no readable duration is refused
/// outright instead of becoming a row that stalls a deck at the handover.
///
/// So is a file with no audio stream, whatever its duration says. That
/// duration is the *container's*, and `-select_streams a:0` filters only the
/// stream list: a silent screen recording saved as `.mp4` or `.webm` reports
/// two minutes in `format.duration` and an empty `streams`. Adopted, it plays
/// two minutes of nothing with the visualiser flat, which reads as a broken
/// player rather than a pointless file. `codec_type` is asked for so the
/// stream entry is there to see even when it carries no tags.
///
/// Tags are asked for on the *stream* as well as the container, because where
/// they live depends on the format. MP3 keeps ID3 in the container, so ffprobe
/// reports it under `format.tags`; Ogg, Opus and FLAC carry Vorbis comments on
/// the audio stream, and for those `format.tags` is empty. Reading only the
/// container is why every `.opus` fell through to its filename — which, for
/// anything yt-dlp wrote, means an eleven-character video ID on screen.
fn probe(file: &Path) -> Result<LocalTrack, ProbeError> {
    const WANTED: &str = "title,artist,album_artist,genre";

    let mut cmd = crate::proc::external("ffprobe");
    cmd.args([
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        &format!("format=duration:format_tags={WANTED}:stream=codec_type:stream_tags={WANTED}"),
        "-of",
        "json",
    ])
    .arg(file);
    let out = run_bounded(cmd, PROBE_TIMEOUT)?;
    parse_probe(&out, file).ok_or(ProbeError::NoAudio)
}

/// The track in ffprobe's JSON, or `None` if it describes no audio. Split out
/// of [`probe`] so the decision can be tested without fixtures.
fn parse_probe(json: &[u8], file: &Path) -> Option<LocalTrack> {
    let parsed: serde_json::Value = serde_json::from_slice(json).ok()?;
    let format = parsed.get("format")?;
    let duration: Option<f64> = format
        .get("duration")
        .and_then(|d| d.as_str())
        .and_then(|d| d.parse().ok())
        .filter(|d: &f64| d.is_finite() && *d > 0.0);
    duration?;

    let stream = parsed
        .get("streams")
        .and_then(|streams| streams.get(0))
        .filter(|stream| {
            stream
                .get("codec_type")
                .and_then(|t| t.as_str())
                .map_or(true, |t| t == "audio")
        })?;

    // Container first, then the stream: a file carrying both is being explicit
    // about the container copy, and only one of the two is ever populated in
    // practice anyway.
    let sources = [format.get("tags"), stream.get("tags")];
    let tag = |name: &str| -> Option<String> {
        sources.iter().flatten().find_map(|tags| lookup(tags, name))
    };

    Some(LocalTrack {
        // An untagged file still has a name, and a filename is very often the
        // only title a downloaded or ripped track ever had.
        title: tag("title").unwrap_or_else(|| title_from_name(file)),
        artist: tag("artist").or_else(|| tag("album_artist")),
        genre: tag("genre"),
        duration,
        path: file.to_string_lossy().into_owned(),
    })
}

/// One tag out of an ffprobe `tags` object, ignoring case.
///
/// The same tag comes back spelled differently per format — `title` out of an
/// Ogg comment, `TITLE` out of a FLAC one — and a case-sensitive lookup silently
/// finds nothing for half of them.
fn lookup(tags: &serde_json::Value, name: &str) -> Option<String> {
    tags.as_object()?
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .and_then(|(_, value)| value.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn stem(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| file_label(path))
}

/// The filename as a title, with the marks of the downloader taken back out.
///
/// A file with no tags gets its name shown, and two things about a name written
/// by `yt-dlp` are not part of anyone's title: the video ID it puts in front,
/// and the lookalike characters it substitutes for the ones a filesystem will
/// not take. Both are undone here rather than in the scanner so that every
/// route to a filename-derived title gets the same treatment.
fn title_from_name(path: &Path) -> String {
    let raw = stem(path);
    restore_reserved(strip_video_id(&raw).unwrap_or(&raw))
}

/// A YouTube video ID is eleven characters of URL-safe base64, and `yt-dlp`'s
/// output template puts one in front of the title: `dQw4w9WgXcQ-Some Title`.
const ID_LEN: usize = 11;

/// The title out of `<id>-<title>`, if the name really is in that shape.
///
/// Deliberately strict — exactly eleven characters from the ID alphabet, a
/// hyphen, and something left over — so that an ordinary `Artist-Track` name is
/// not mistaken for one. A track genuinely called `Eleven char-…` loses nothing
/// it will miss, and the alternative is leaving an ID on screen for every file
/// in a downloaded folder.
fn strip_video_id(stem: &str) -> Option<&str> {
    if !stem.is_char_boundary(ID_LEN) {
        return None;
    }
    let (id, rest) = stem.split_at(ID_LEN);
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    rest.strip_prefix('-').filter(|title| !title.is_empty())
}

/// The characters a filesystem reserves, and the lookalikes `yt-dlp` writes in
/// their place, so `AC/DC | Live` reaches the disk as `AC⧸DC ｜ Live`.
///
/// Both directions of this table live here on purpose. [`crate::youtube`] mints
/// names with [`filename_safe`] and this module reads them back with
/// [`restore_reserved`]; they are one table read two ways, and two tables would
/// drift. The mapping is `yt-dlp`'s rather than one of our own so that a folder
/// the user filled with their *own* `yt-dlp` reads back just as well.
const RESERVED: &[(char, char)] = &[
    ('/', '⧸'),
    ('\\', '⧹'),
    ('|', '｜'),
    (':', '：'),
    ('?', '？'),
    ('*', '＊'),
    ('<', '＜'),
    ('>', '＞'),
    ('"', '＂'),
];

/// A filename read back as the title it was made from. Shown verbatim the
/// lookalikes are mojibake; put back, the line is the one YouTube had.
fn restore_reserved(name: &str) -> String {
    name.chars()
        .map(|c| {
            RESERVED
                .iter()
                .find(|(_, stand_in)| *stand_in == c)
                .map_or(c, |(reserved, _)| *reserved)
        })
        .collect()
}

/// A title turned into one filename component, or `None` if nothing usable
/// survives — a title of nothing but dots and slashes leaves no name at all,
/// and the caller keeps whatever it already had.
///
/// `max_bytes` bounds the result the way `yt-dlp`'s own `.80B` conversion does,
/// on a character boundary so the name stays valid UTF-8.
///
/// What is taken out, beyond the reserved characters: control characters, which
/// no filename should carry; and leading dots, which would hide the file from
/// the user and from the scanner's own idea of what a dot-name means.
pub fn filename_safe(title: &str, max_bytes: usize) -> Option<String> {
    let swapped: String = title
        .chars()
        .map(|c| {
            if c.is_control() {
                ' '
            } else {
                RESERVED
                    .iter()
                    .find(|(reserved, _)| *reserved == c)
                    .map_or(c, |(_, stand_in)| *stand_in)
            }
        })
        .collect();

    // Trimmed after the cut, so a truncation landing mid-word cannot leave a
    // trailing space behind, and never before it, so the cut cannot re-introduce
    // one at the end.
    let cut = truncate_bytes(&swapped, max_bytes);
    let trimmed = cut.trim_matches(|c: char| c == '.' || c.is_whitespace());
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// The longest prefix of `s` that fits in `max` bytes without splitting a
/// character.
fn truncate_bytes(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut end = max;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempTree(PathBuf);

    impl Drop for TempTree {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn tree(tag: &str) -> TempTree {
        let root = std::env::temp_dir().join(format!(
            "music-ai-local-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("create");
        TempTree(root)
    }

    fn touch(path: &Path) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("mkdir");
        }
        std::fs::write(path, b"not audio, just bytes").expect("write");
    }

    #[test]
    fn finds_audio_and_ignores_everything_else() {
        let t = tree("walk");
        touch(&t.0.join("a.mp3"));
        touch(&t.0.join("b.FLAC"));
        touch(&t.0.join("Album/c.opus"));
        touch(&t.0.join("Album/cover.jpg"));
        touch(&t.0.join("notes.txt"));
        touch(&t.0.join(".cache/d.mp3"));

        let (files, truncated) = collect(&[t.0.to_string_lossy().into_owned()]);
        let names: Vec<String> = files.iter().map(|f| file_label(&f.path)).collect();

        assert!(names.contains(&"a.mp3".to_string()));
        assert!(names.contains(&"b.FLAC".to_string()), "extension match is case-insensitive");
        assert!(names.contains(&"c.opus".to_string()), "nested folders are walked");
        assert!(!names.contains(&"cover.jpg".to_string()));
        assert!(!names.contains(&"notes.txt".to_string()));
        assert!(!names.contains(&"d.mp3".to_string()), "dot-directories are cache, not music");
        assert!(!truncated);
    }

    #[test]
    fn the_same_file_reached_twice_is_collected_once() {
        let t = tree("dedup");
        touch(&t.0.join("Album/a.mp3"));
        let root = t.0.to_string_lossy().into_owned();
        let album = t.0.join("Album").to_string_lossy().into_owned();

        // The folder and one of its children, both passed at once — which is
        // exactly what a multi-select drop produces.
        let (files, _) = collect(&[root, album]);
        assert_eq!(files.len(), 1, "got {files:?}");
    }

    #[test]
    fn a_file_passed_directly_is_taken() {
        let t = tree("direct");
        let file = t.0.join("one.mp3");
        touch(&file);
        let (files, _) = collect(&[file.to_string_lossy().into_owned()]);
        assert_eq!(files.len(), 1);
    }

    /// Named like audio, but with no audio in it. `probe` is what keeps these
    /// out, and it has to, because a `ready` row that cannot decode stalls a
    /// deck instead of being skipped.
    #[test]
    fn a_file_that_is_not_really_audio_is_refused() {
        let t = tree("fake");
        let file = t.0.join("lying.mp3");
        touch(&file);
        assert_eq!(probe(&file).err(), Some(ProbeError::NoAudio));
    }

    /// What ffprobe really prints for a video-only `.mp4`: a container
    /// duration, and no audio stream at all.
    #[test]
    fn a_container_duration_without_an_audio_stream_is_refused() {
        let file = Path::new("/m/screen recording.mp4");
        let silent = br#"{"programs":[],"streams":[],"format":{"duration":"2.000000"}}"#;
        assert!(parse_probe(silent, file).is_none());

        let audio = br#"{"streams":[{"codec_type":"audio","tags":{"TITLE":"Real"}}],
                         "format":{"duration":"2.000000"}}"#;
        let found = parse_probe(audio, file).expect("audio is audio");
        assert_eq!(found.title, "Real");
        assert_eq!(found.duration, Some(2.0));
    }

    #[test]
    fn a_missing_tool_is_told_apart_from_a_file_with_no_audio() {
        let cmd = Command::new("/nonexistent/ffprobe-nowhere");
        assert!(matches!(
            run_bounded(cmd, PROBE_TIMEOUT),
            Err(ProbeError::NoProbe(_))
        ));
    }

    /// A probe stuck on a dead share has to come back, or the whole scan
    /// does not.
    #[cfg(unix)]
    #[test]
    fn a_probe_that_never_finishes_is_given_up_on() {
        let mut cmd = Command::new("sleep");
        cmd.arg("30");
        let started = Instant::now();
        assert_eq!(
            run_bounded(cmd, Duration::from_millis(200)).err(),
            Some(ProbeError::TimedOut)
        );
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    /// A row the importer wrote through a symlinked folder is found by the
    /// path the walk reached it by, not only the canonical one.
    #[cfg(unix)]
    #[test]
    fn a_file_reached_through_a_link_remembers_how_it_was_reached() {
        let t = tree("link");
        touch(&t.0.join("real/a.opus"));
        let link = t.0.join("Music");
        std::os::unix::fs::symlink(t.0.join("real"), &link).expect("symlink");

        let (files, _) = collect(&[link.to_string_lossy().into_owned()]);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].walked, link.join("a.opus"));
        assert_eq!(
            files[0].path,
            std::fs::canonicalize(t.0.join("real/a.opus")).expect("canonical")
        );
    }

    #[test]
    fn a_missing_path_is_not_an_error() {
        let (files, truncated) = collect(&["/nonexistent/nowhere".into()]);
        assert!(files.is_empty());
        assert!(!truncated);
    }

    #[test]
    fn a_downloaded_name_loses_its_video_id() {
        assert_eq!(
            title_from_name(Path::new("/m/NmrSeXD6LVI-Showtek - The F Track.opus")),
            "Showtek - The F Track"
        );
        // Hyphens and underscores are in the ID alphabet, so an ID may contain
        // them and the split still has to land on the eleventh character.
        assert_eq!(
            title_from_name(Path::new("/m/pG2aljzW-T8-No One Came To Mourn Me.opus")),
            "No One Came To Mourn Me"
        );
    }

    #[test]
    fn an_ordinary_name_keeps_every_character_of_itself() {
        for name in [
            "Nine Inch Nails - Closer.mp3",
            // Eleven characters, but no hyphen after them.
            "Elevenchars Track.flac",
            // A hyphen in the right place, but the run before it is not an ID.
            "Some Title -Remix.mp3",
            // Nothing left over once the ID and hyphen are taken.
            "dQw4w9WgXcQ-.opus",
            // Too short to hold one at all.
            "short-a.mp3",
        ] {
            let expected = name.rsplit_once('.').expect("has an extension").0;
            assert_eq!(title_from_name(Path::new(name)), expected, "{name}");
        }
    }

    /// The two halves of [`RESERVED`] have to stay inverses of each other: the
    /// importer names a file with one and the scanner reads it back with the
    /// other, and a title that does not survive the trip is a title shown wrong.
    #[test]
    fn a_title_survives_being_made_into_a_filename_and_read_back() {
        for title in [
            "AC/DC | Live: 1978?",
            "Where? * When < Then > Now",
            "Say \"hello\" \\ goodbye",
            "Nothing reserved in here at all",
            "Показать кириллицу тоже",
        ] {
            let name = filename_safe(title, 80).expect("a usable name");
            let path = PathBuf::from(format!("/m/{name}.opus"));
            assert_eq!(title_from_name(&path), title, "{title}");
        }
    }

    /// The one place the round trip does not close, recorded rather than
    /// pretended away: a title that already contains a stand-in character comes
    /// back as the reserved one it stands for. `yt-dlp` reads its own names the
    /// same way, there is nothing in the name to tell the two apart, and a title
    /// genuinely containing U+29F8 is a price worth paying for reading every
    /// ordinary one correctly.
    #[test]
    fn a_title_already_holding_a_stand_in_is_read_as_the_character_it_stands_for() {
        assert_eq!(title_from_name(Path::new("/m/A ⧸ B.opus")), "A / B");
    }

    #[test]
    fn a_title_that_is_no_filename_at_all_yields_none() {
        assert_eq!(filename_safe("...", 80), None);
        assert_eq!(filename_safe("   ", 80), None);
        assert_eq!(filename_safe("", 80), None);
        // A leading dot would hide the file; the rest of the name still stands.
        assert_eq!(filename_safe(".hidden", 80).as_deref(), Some("hidden"));
    }

    #[test]
    fn the_characters_a_filesystem_refused_come_back() {
        assert_eq!(
            title_from_name(Path::new("/m/zMbwjGa7UJs-Hardstyle ｜ Euphoric ⧸ Melodic.opus")),
            "Hardstyle | Euphoric / Melodic"
        );
    }

    /// The regression this module's tag handling exists for.
    ///
    /// An Ogg container keeps its comments on the audio stream, so a probe that
    /// reads only `format.tags` finds nothing in one and titles the track from
    /// its filename instead. That is what put a video ID on screen for every
    /// `.opus` the importer had written. Built with the real ffmpeg, because the
    /// point of the test is where a real encoder puts the tags.
    ///
    /// `#[ignore]`d so the normal suite does not depend on ffmpeg being
    /// installed; ffprobe alone is enough for the rest. Run it deliberately:
    /// `cargo test --bin music-ai-player -- --ignored --nocapture`
    #[test]
    #[ignore = "needs a real ffmpeg to build the fixture"]
    fn tags_are_read_out_of_an_ogg_stream_not_just_the_container() {
        let t = tree("opus-tags");
        let file = t.0.join("dQw4w9WgXcQ-a name nobody should see.opus");
        let built = crate::proc::external("ffmpeg")
            .args(["-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=1"])
            .args(["-metadata", "title=The Real Title"])
            .args(["-metadata", "artist=The Real Artist"])
            .args(["-metadata", "genre=Hardstyle", "-y"])
            .arg(&file)
            .stdin(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(built, "could not build the fixture");

        let found = probe(&file).expect("a real opus file probes");
        assert_eq!(found.title, "The Real Title");
        assert_eq!(found.artist.as_deref(), Some("The Real Artist"));
        assert_eq!(found.genre.as_deref(), Some("Hardstyle"));
    }

    /// The repair pass is the one thing that makes a re-scan cost anything, so
    /// it has to stay pinned to the rows it was written for.
    #[test]
    fn only_a_title_that_is_still_a_downloaded_filename_is_reprobed() {
        let file = Path::new("/m/NmrSeXD6LVI-Showtek - The F Track.opus");
        assert!(needs_retitle(file, "NmrSeXD6LVI-Showtek - The F Track"));
        // Already repaired — and this is what stops it repeating every scan.
        assert!(!needs_retitle(file, "Showtek - The F Track"));
        // A title the user typed, or one that came off a tag, is not ours.
        assert!(!needs_retitle(file, "The F Track"));
        // Same shape of title, but the file it points at never had an ID.
        let plain = Path::new("/m/Showtek - The F Track.opus");
        assert!(!needs_retitle(plain, "Showtek - The F Track"));
    }
}
