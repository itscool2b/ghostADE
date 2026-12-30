//! The desktop helper asks the running desktop's door. The Linux server supplies its own root.
pub fn run() {
    let data = ghost_core::paths::DataRoot::resolve()
        .ok()
        .map(|root| root.root().to_path_buf());
    ghost_host::bot_helper::run(data);
}
