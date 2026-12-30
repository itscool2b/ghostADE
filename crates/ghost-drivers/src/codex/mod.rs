//! Native Codex app-server over an owned stdio process.

mod asker;
pub(crate) mod options;
mod requests;
mod session;
pub(crate) mod speed;
mod translate;
pub mod wire;

#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::asker::{a_tool_is_a_no, silence_is_a_no};

use crate::driver::{AgentDriver, DriverContext, DriverExit};
use futures::{FutureExt, future::BoxFuture};

#[derive(Debug, Default)]
pub struct CodexDriver;

impl CodexDriver {
    pub fn new() -> Self {
        Self
    }
}

impl AgentDriver for CodexDriver {
    fn run(self: Box<Self>, ctx: DriverContext) -> BoxFuture<'static, DriverExit> {
        session::run(ctx).boxed()
    }
}
