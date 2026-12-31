//! Native Claude Code driver and protocol mapping.

mod asker;
mod rules;
mod session;
mod tasks;
pub mod translate;
pub mod wire;

#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::{
    asker::{a_tool_is_a_no, silence_is_a_no},
    setup as test_setup,
};

pub(crate) use session::{native_controls, offered_speed};

use crate::driver::{AgentDriver, DriverContext, DriverExit};
use futures::{FutureExt, future::BoxFuture};

#[derive(Debug, Default)]
pub struct ClaudeDriver;

impl ClaudeDriver {
    pub fn new() -> Self {
        Self
    }
}

impl AgentDriver for ClaudeDriver {
    fn run(self: Box<Self>, ctx: DriverContext) -> BoxFuture<'static, DriverExit> {
        session::run(ctx).boxed()
    }
}
