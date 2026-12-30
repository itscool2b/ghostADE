//! Installed as ghost on a Linux server. The desktop executable stays independent.
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
mod update;

use std::process::ExitCode;

const USAGE: &str = "ghost serve                         Run until stopped
ghost serve --install [--auto-update]   Write the systemd user unit
ghost serve update                  Verify and install for the next restart
ghost serve --auto-update           Run and check daily for signed updates
ghost serve --uninstall             Remove the stopped unit
ghost serve status                  List paired devices and linked bots
ghost serve add <folder>            Register a project for new chats
ghost serve agents                  Show detected agents
ghost serve sign-in                 Sign in with a code by email
ghost serve sign-out                End this computer's sign-in
ghost serve pair                    Show a single-use pairing link
ghost serve unpair <device-id>      Remove a paired device
ghost serve link <kind>             Give a bot an address for sign-in
ghost serve approve <id> [--read-only]  Approve a matching sign-in request
ghost serve refuse <id>             Decline a sign-in request
ghost serve bot <name> [--read-only]  Create a chat-only bot link
ghost serve local-bot <name> [--read-only]  Save a private link file for a local client
ghost serve unlink <bot-id>         Remove a linked bot";

fn main() -> ExitCode {
    let mut words = std::env::args().skip(1).collect::<Vec<_>>();
    if words.first().is_some_and(|w| w == "serve") {
        words.remove(0);
    }
    if matches!(
        words.first().map(String::as_str),
        Some("--help" | "-h" | "help")
    ) {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    if words.first().is_some_and(|w| w == "--version") {
        println!("Ghost {}", include_str!("../../../VERSION").trim());
        return ExitCode::SUCCESS;
    }
    #[cfg(target_os = "linux")]
    {
        match linux::run(words) {
            Ok(()) => return ExitCode::SUCCESS,
            Err(reason) => eprintln!("{reason}"),
        }
    }
    #[cfg(not(target_os = "linux"))]
    eprintln!("Ghost for a server needs Linux.");
    ExitCode::FAILURE
}
