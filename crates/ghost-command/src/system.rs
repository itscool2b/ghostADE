//! The few things a terminal program has to ask the system for itself.

/// Whether the terminal behind standard output (`false`) or standard error (`true`) shows colour
/// once asked to. Windows' own console prints the codes as they are until a program turns them on.
pub fn shows_colour(error: bool) -> bool {
    #[cfg(windows)]
    return windows::shows_colour(error);
    #[cfg(not(windows))]
    {
        let _ = error;
        true
    }
}

/// Keeps this program's own ends out of what it starts next. On Windows a started program holds
/// every handle that may be passed on, so a script that reads this command's output
/// (`$(ghost inbox)`) would wait for the end of a Ghost it started.
pub fn keep_ends() {
    #[cfg(windows)]
    windows::keep_ends();
}

/// Lets Ghost's window come to the front: Windows gives that right only to the program the person
/// just used, which is this one, and lets it pass the right on.
pub fn let_ghost_forward() {
    #[cfg(windows)]
    windows::let_ghost_forward();
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod windows {
    use windows_sys::Win32::Foundation::{
        HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, SetHandleInformation,
    };
    use windows_sys::Win32::System::Console::{
        ENABLE_VIRTUAL_TERMINAL_PROCESSING, GetConsoleMode, GetStdHandle, STD_ERROR_HANDLE,
        STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, SetConsoleMode,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};

    pub fn shows_colour(error: bool) -> bool {
        let which = if error {
            STD_ERROR_HANDLE
        } else {
            STD_OUTPUT_HANDLE
        };
        // SAFETY: plain calls on this process's own standard handle, with a local for the mode.
        unsafe {
            let handle = GetStdHandle(which);
            let mut mode = 0;
            if GetConsoleMode(handle, &mut mode) == 0 {
                // A terminal that is no Windows console (Git Bash's): it reads the codes itself.
                return true;
            }
            mode & ENABLE_VIRTUAL_TERMINAL_PROCESSING != 0
                || SetConsoleMode(handle, mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING) != 0
        }
    }

    pub fn keep_ends() {
        for which in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            // SAFETY: a flag of this process's own standard handle. A handle that is not there
            // is left alone.
            unsafe {
                let handle = GetStdHandle(which);
                if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
                    SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
                }
            }
        }
    }

    pub fn let_ghost_forward() {
        // SAFETY: a call without pointers. It fails when this program has no such right itself.
        unsafe {
            AllowSetForegroundWindow(ASFW_ANY);
        }
    }
}
