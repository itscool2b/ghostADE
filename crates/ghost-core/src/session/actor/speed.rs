//! How fast a chat's agent answers, and who may make it faster.
//!
//! A faster speed costs more, so it is only ever on because the person pressed it for this chat or
//! saved it as their default for new ones. What Ghost sends by itself (the project's own work, a
//! schedule, a check's output, a pull request that needs something, a chat carried on after a usage
//! limit) goes at the agent's ordinary speed: before such a prompt leaves the queue its speed is
//! set, and the person's own choice is set aside until their next prompt, which gets it back.
use super::*;

impl ChatActor {
    /// What the agent said of the open turn's speed.
    pub(super) fn note_turn_speed(&mut self, turn_id: &str, speed: Option<String>) {
        let speed = speed
            .map(|speed| cap_chars(speed, 64))
            .filter(|speed| !speed.trim().is_empty());
        let Some(turn) = self.turn.as_mut().filter(|turn| turn.id == turn_id) else {
            return;
        };
        if turn.speed != speed {
            turn.speed = speed;
            self.info_dirty = true;
            self.schedule_flush();
        }
    }
}
