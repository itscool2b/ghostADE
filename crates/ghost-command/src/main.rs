//! `ghost` in a terminal, as a program of its own (Windows: `bin\ghost.exe` in Ghost's folder). It
//! holds no right and no data: everything it does, the running Ghost checks and does.

fn main() {
    let app = std::env::current_exe().map_or(ghost_command::App::Unknown, |program| {
        ghost_command::App::beside(&program)
    });
    std::process::exit(ghost_command::run(std::env::args_os().skip(1), app));
}
