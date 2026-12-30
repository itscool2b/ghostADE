//! Workspace adapters used by the desktop and by the headless service.

use ghost_core::session::{FrameSink, SinkGone, StatusSink};
use ghost_protocol::{EventBatch, session::ChatStatusUpdate};
use ghost_remote::{Frames, Statuses};

pub mod bot_helper;
pub mod bot_link_file;
pub mod bots;
pub mod headless;
pub mod server;

pub struct FrameAdapter {
    pub owner: String,
    pub frames: Frames,
}

impl FrameSink for FrameAdapter {
    fn send(&self, frame: &EventBatch) -> Result<(), SinkGone> {
        if (self.frames)(frame) {
            Ok(())
        } else {
            Err(SinkGone)
        }
    }

    fn owner(&self) -> &str {
        &self.owner
    }
}

pub struct StatusAdapter {
    pub owner: String,
    pub statuses: Statuses,
}

impl StatusSink for StatusAdapter {
    fn send(&self, update: &ChatStatusUpdate) -> Result<(), SinkGone> {
        if (self.statuses)(update) {
            Ok(())
        } else {
            Err(SinkGone)
        }
    }

    fn owner(&self) -> &str {
        &self.owner
    }
}
