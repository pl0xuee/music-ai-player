//! Desktop shell: tray icon, tray menu, global media keys, close-to-tray.
//!
//! Everything here funnels into three transport events the frontend already
//! knows how to act on, so the tray menu and the media keys are the same code
//! path — there is exactly one place that decides what "next track" means.

use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;
use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutEvent, ShortcutState,
};

/// Toggle playback. Payload: none.
pub const EV_PLAY_PAUSE: &str = "transport:play-pause";
/// Advance to the next track. Payload: none.
pub const EV_NEXT: &str = "transport:next";
/// Restart the current track, or step back if it just started. Payload: none.
pub const EV_PREVIOUS: &str = "transport:previous";
/// Fired when the window is hidden or shown. Payload: `bool`, true for visible.
///
/// Emitted on tray show/hide and on close-to-tray. It is an offer, not a
/// contract: nothing in the backend changes behaviour with visibility and
/// nothing here requires a listener, so a UI that ignores it entirely is fully
/// functional. If a listener is ever added, this is the signal to hang
/// "pause the work that only matters while the window is on screen" off.
pub const EV_VISIBILITY: &str = "window:visibility";

const MAIN_WINDOW: &str = "main";

const MENU_PLAY: &str = "tray-play-pause";
const MENU_NEXT: &str = "tray-next";
const MENU_TOGGLE: &str = "tray-toggle-window";
const MENU_QUIT: &str = "tray-quit";

/// Set to true only by [`quit`], so the close handler can tell "user asked to
/// exit" apart from "user clicked the X".
static QUITTING: AtomicBool = AtomicBool::new(false);

/// Set once the tray icon has been built. Without it, hiding on close would
/// trap the app with no window and no menu to bring it back.
///
/// Necessary but not sufficient on Linux: libappindicator builds the indicator
/// happily with nothing on the bus to display it, so a successful build says
/// nothing about whether an icon is on screen. That is [`TRAY_HOST`]'s job.
static TRAY_READY: AtomicBool = AtomicBool::new(false);

/// Whether something is actually there to show the tray icon.
///
/// On Linux this tracks the StatusNotifier host, live — see
/// [`watch_tray_host`]. It starts false, so a close in the instant before the
/// first answer exits rather than hides: the wrong guess in that direction
/// costs a relaunch, the other one costs an invisible app holding the GPU.
/// Elsewhere the platform tray is always present once the icon is built.
static TRAY_HOST: AtomicBool = AtomicBool::new(!cfg!(target_os = "linux"));

// ---------------------------------------------------------------------------
// Window helpers
// ---------------------------------------------------------------------------

fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.get_webview_window(MAIN_WINDOW)
}

/// Bring the window back from hidden *or* minimized, and say so.
///
/// The one way every surface — tray, MPRIS `Raise`, a second launch — restores
/// the window, so none of them can forget the unminimize or the event.
pub(crate) fn reveal<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = main_window(app) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = app.emit(EV_VISIBILITY, true);
    }
}

fn conceal<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = main_window(app) {
        let _ = window.hide();
        let _ = app.emit(EV_VISIBILITY, false);
    }
}

fn toggle_window<R: Runtime>(app: &AppHandle<R>) {
    let visible = main_window(app)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    if visible {
        conceal(app);
    } else {
        reveal(app);
    }
}

/// Whether closing the window should hide it instead of ending the app.
///
/// False once Quit has been chosen, and false on a session with no tray, where
/// hiding would leave the user with nothing to click.
pub fn should_hide_on_close() -> bool {
    TRAY_READY.load(Ordering::SeqCst)
        && TRAY_HOST.load(Ordering::SeqCst)
        && !QUITTING.load(Ordering::SeqCst)
}

fn quit<R: Runtime>(app: &AppHandle<R>) {
    QUITTING.store(true, Ordering::SeqCst);
    // `exit` triggers RunEvent::ExitRequested, which is where the engine
    // children are killed — see main.rs. Do not call std::process::exit here.
    app.exit(0);
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------

pub fn build_tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let play = MenuItem::with_id(app, MENU_PLAY, "Play / Pause", true, None::<&str>)?;
    let next = MenuItem::with_id(app, MENU_NEXT, "Next track", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, MENU_TOGGLE, "Show / Hide window", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &play,
            &next,
            &PredefinedMenuItem::separator(app)?,
            &toggle,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Music AI Player")
        .menu(&menu)
        // The menu is the only interaction on the left button for GNOME-style
        // trays; keep the left click free for show/hide instead.
        .show_menu_on_left_click(false)
        .on_menu_event(on_menu_event)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    TRAY_READY.store(true, Ordering::SeqCst);
    #[cfg(target_os = "linux")]
    watch_tray_host(app);
    Ok(())
}

// ---------------------------------------------------------------------------
// Is anyone showing the tray? (Linux)
// ---------------------------------------------------------------------------

#[cfg(target_os = "linux")]
const SNI_WATCHER: &str = "org.kde.StatusNotifierWatcher";
#[cfg(target_os = "linux")]
const SNI_WATCHER_PATH: &str = "/StatusNotifierWatcher";

/// Keep [`TRAY_HOST`] in step with the session's StatusNotifier host.
///
/// Stock GNOME without the AppIndicator extension, and bare compositors, have
/// no `org.kde.StatusNotifierWatcher` at all; a watcher can also exist with no
/// host registered on it. In both cases the icon is built and never drawn, and
/// close-to-tray would make the window vanish for good. So the answer is read
/// from the bus, and re-read whenever the watcher comes or goes or a host
/// registers or unregisters — a panel restarting, or the extension being
/// switched on after launch, is noticed without a restart.
///
/// An XEmbed-only tray (libappindicator's fallback when there is no watcher)
/// reads as "no host" here. That errs the safe way: close exits, as it would
/// with no tray at all.
///
/// Served on Tauri's tokio runtime for the same reason as `mpris.rs`: zbus is
/// compiled for tokio here, and its futures only progress when tokio polls them.
#[cfg(target_os = "linux")]
fn watch_tray_host<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(err) = follow_tray_host(&app).await {
            // Without a session bus there is no StatusNotifier tray either, so
            // the flag stays false and close exits — the right outcome.
            eprintln!("tray host unknown, close will exit: {err}");
        }
    });
}

#[cfg(target_os = "linux")]
async fn follow_tray_host<R: Runtime>(app: &AppHandle<R>) -> zbus::Result<()> {
    use futures_util::StreamExt;
    use zbus::message::Type;
    use zbus::{MatchRule, MessageStream};

    let conn = zbus::Connection::session().await?;

    // Subscribe before the first look, so a change landing between the two is
    // still seen.
    let owner_rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .sender("org.freedesktop.DBus")?
        .interface("org.freedesktop.DBus")?
        .member("NameOwnerChanged")?
        .add_arg(SNI_WATCHER)?
        .build();
    let host_rule = MatchRule::builder()
        .msg_type(Type::Signal)
        .interface(SNI_WATCHER)?
        .path(SNI_WATCHER_PATH)?
        .build();
    let owner = MessageStream::for_match_rule(owner_rule, &conn, None).await?;
    let host = MessageStream::for_match_rule(host_rule, &conn, None).await?;
    let mut changes = futures_util::stream::select(owner, host);

    loop {
        let present = tray_host_present(&conn).await;
        let was = TRAY_HOST.swap(present, Ordering::SeqCst);
        if was && !present {
            // The tray went away under a hidden window — a panel crash, the
            // extension switched off. Nothing is left to click, so bring the
            // window back rather than leave it running invisibly.
            let hidden = main_window(app)
                .and_then(|w| w.is_visible().ok())
                .is_some_and(|visible| !visible);
            if hidden {
                reveal(app);
            }
        }
        if changes.next().await.is_none() {
            return Ok(());
        }
    }
}

#[cfg(target_os = "linux")]
async fn tray_host_present(conn: &zbus::Connection) -> bool {
    let Ok(dbus) = zbus::fdo::DBusProxy::new(conn).await else {
        return false;
    };
    let Ok(name) = zbus::names::BusName::try_from(SNI_WATCHER) else {
        return false;
    };
    if !dbus.name_has_owner(name).await.unwrap_or(false) {
        return false;
    }
    // A watcher with no host is a registry nobody reads. The property is part
    // of the spec; a watcher that cannot answer it is taken at its word that
    // it exists, since that is all the evidence there is.
    let registered = async {
        let proxy = zbus::Proxy::new(conn, SNI_WATCHER, SNI_WATCHER_PATH, SNI_WATCHER).await?;
        proxy.get_property::<bool>("IsStatusNotifierHostRegistered").await
    };
    registered.await.unwrap_or(true)
}

fn on_menu_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    match event.id().as_ref() {
        MENU_PLAY => {
            let _ = app.emit(EV_PLAY_PAUSE, ());
        }
        MENU_NEXT => {
            let _ = app.emit(EV_NEXT, ());
        }
        MENU_TOGGLE => toggle_window(app),
        MENU_QUIT => quit(app),
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Global media keys
// ---------------------------------------------------------------------------

/// Whether the OS-level media keys actually bound, so the UI can say so
/// instead of leaving the user pressing a dead key.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaKeys {
    /// Keys another application already owns.
    pub unclaimed: Vec<String>,
    /// True under a native Wayland session, where the grab is made through
    /// XWayland and therefore only fires while an X11 client has focus. The
    /// registration still succeeds, so this is the only way to warn.
    pub wayland: bool,
}

#[tauri::command]
pub fn media_key_status(keys: State<'_, MediaKeys>) -> MediaKeys {
    keys.inner().clone()
}

/// Register the three transport media keys.
///
/// Returns the shortcuts that could not be claimed rather than failing: on a
/// desktop where the session already owns `XF86AudioPlay` (GNOME's own media
/// handler, or another player registered first) the player must still start —
/// only the OS-level binding is lost, and the UI says so.
pub fn register_media_keys<R: Runtime>(app: &AppHandle<R>) -> MediaKeys {
    let bindings: [(&str, Code, &str); 3] = [
        ("MediaPlayPause", Code::MediaPlayPause, EV_PLAY_PAUSE),
        ("MediaTrackNext", Code::MediaTrackNext, EV_NEXT),
        ("MediaTrackPrevious", Code::MediaTrackPrevious, EV_PREVIOUS),
    ];

    let manager = app.global_shortcut();
    let mut failed = Vec::new();

    for (name, code, event) in bindings {
        // `Modifiers::empty()` and not `None`: a bare media key must not match
        // the same key with Shift or Super held.
        let shortcut = Shortcut::new(Some(Modifiers::empty()), code);
        let event = event.to_string();
        let handler = move |app: &AppHandle<R>, _shortcut: &Shortcut, fired: ShortcutEvent| {
            // Media keys autorepeat while held; act on the press edge only.
            if fired.state == ShortcutState::Pressed {
                let _ = app.emit(event.as_str(), ());
            }
        };
        if manager.on_shortcut(shortcut, handler).is_err() {
            failed.push(name.to_string());
        }
    }

    MediaKeys {
        unclaimed: failed,
        wayland: std::env::var_os("WAYLAND_DISPLAY").is_some(),
    }
}
