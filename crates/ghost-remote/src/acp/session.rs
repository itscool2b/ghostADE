//! One chat a program follows and writes in. Everything about it happens in one task, in the order
//! it came: what the program asks for, what happens in the chat, and what changed about the link
//! the program came by.

use std::{ops::ControlFlow, sync::Arc, time::Duration};

use ghost_drivers::jsonrpc::RpcError;
use ghost_protocol::{
    EventBatch, GhostEvent, HoldCause, NoticeLevel, PromptState, QueueWait, SessionInfo,
    SessionStatus, StopReason,
    session::{ChatAttach, ChatStatusUpdate, HistoryItem, HistoryPage, PromptAck, QueuedPrompt},
    worktree_setup::WorktreeSetupState,
};
use serde_json::{Value, json};
use tokio::{sync::mpsc, time::Instant};

use super::{
    Fence, Shared,
    asks::{Request, Said},
    options, prompt,
    story::Story,
    updates::{notice, stop_reason},
    wire::{Reply, failed, gone, invalid, unavailable},
};
use crate::{
    backend::{Action, Backend, BackendError, ChatOptions, Outcome},
    render,
};

/// How many batches of events may wait for this task. One that falls further behind is let go by
/// the chat, and reads what it missed.
const FRAMES: usize = 4096;
/// How much of a chat's past a program is told when it opens it.
const PAST_ITEMS: usize = 4000;
const PAST_PAGES: usize = 24;
/// How long something stands still before the program is told so. Ghost may go on by itself: on
/// another account, or with an agent it starts again.
const LINGER: Duration = Duration::from_millis(1500);
/// How long a session that nobody uses follows its chat. An agent that nobody follows and that has
/// nothing to do may be stopped; the next message starts it again.
const QUIET: Duration = Duration::from_secs(5 * 60);

/// The key a note of Ghost's goes under where the protocol has no field for it.
pub(super) const NOTE: &str = "onghost.dev/note";
const CANCELLED: &str = "cancelled";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Opening {
    /// The chat was made for this session.
    New,
    /// The program is told what was said so far.
    Load,
    /// It knows that already.
    Resume,
}

pub(super) enum Message {
    Open {
        reply: Reply,
        how: Opening,
        /// What the program has to know about how it is opened.
        note: Option<&'static str>,
    },
    Prompt {
        reply: Reply,
        blocks: Value,
    },
    /// The program's prompts are to end.
    Cancel,
    /// The program does not want its request with this id answered any more.
    Withdrawn(Value),
    Set {
        reply: Reply,
        id: String,
        value: Value,
    },
    Close {
        reply: Reply,
    },
    /// The program answered what it was asked.
    Answered {
        ask: String,
        result: Result<Value, RpcError>,
    },
    /// What the link may do may have changed.
    Moved,
}

impl Message {
    /// Answers a request that nobody will carry out with why.
    pub(super) fn refuse(self, why: &RpcError) {
        match self {
            // What is not open is closed.
            Self::Close { reply } => reply.send(Ok(json!({}))),
            Self::Open { reply, .. } | Self::Prompt { reply, .. } | Self::Set { reply, .. } => {
                reply.send(Err(why.clone()));
            }
            Self::Cancel | Self::Withdrawn(_) | Self::Answered { .. } | Self::Moved => {}
        }
    }
}

/// A chat this connection made, until the program says something in it.
pub(super) struct Made {
    /// The fence the chat was made through. The first message goes through this one: the two are
    /// one start of the link's day, and a chat that never gets a message is none, and is put away.
    pub app: Arc<Fence>,
    /// The project's folder it works in, by its id.
    pub folder: String,
    /// What the first message says of where the program stands, when that is another folder.
    pub from: Option<String>,
}

/// Where one of the program's prompts is.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Stage {
    /// On its way to the agent.
    Going,
    /// In the chat's queue; `held` until somebody says so in Ghost.
    Waiting { held: bool },
    /// This turn is about it.
    Turn(String),
    /// Its turn ended with an error.
    Failed,
}

struct Prompt {
    reply: Reply,
    /// Ghost's id of it.
    id: String,
    stage: Stage,
    /// The program does not want it any more.
    cancelled: bool,
    /// What its last turn ended with.
    error: Option<String>,
    /// When the program is told that it does not go on, unless it does until then.
    tell_at: Option<Instant>,
}

/// Something an agent waits on.
struct Ask {
    request: Request,
    /// The program was asked, under this id.
    sent: Option<String>,
    /// The program was told that the answer is given in Ghost.
    told: bool,
    /// The program cannot ask it, or what it answered was no answer, or nobody but the person may
    /// answer: what a bot asked its person first is that.
    elsewhere: bool,
}

impl Ask {
    fn new(request: Request) -> Self {
        Self {
            sent: None,
            told: false,
            elsewhere: request.id().starts_with(ghost_protocol::BOT_REQUEST),
            request,
        }
    }
}

pub(super) struct Session {
    shared: Arc<Shared>,
    chat: String,
    /// Under what name this follows the chat, and under what name it only hears how it stands.
    owner: String,
    watcher: String,
    made: Option<Made>,
    /// This connection made the chat, and nobody has said anything in it.
    empty: bool,
    story: Story,
    /// What happens in the chat; none while the session rests.
    frames: Option<mpsc::Receiver<EventBatch>>,
    /// The chat does something again, for a session that rests.
    wake: (mpsc::Sender<()>, mpsc::Receiver<()>),
    /// The first event the program was not told yet.
    from: u32,
    /// The chat's newest page as it was opened, for the one who asks for it first.
    page: Option<HistoryPage>,
    info: SessionInfo,
    options: Vec<Value>,
    prompts: Vec<Prompt>,
    /// Prompts of the program's that failed and that Ghost still holds, for the person to go on
    /// with in the window. They give way to what the program says next.
    left: Vec<String>,
    asks: Vec<Ask>,
    /// When it rests, unless something happens until then.
    quiet_at: Instant,
}

/// Follows `chat` until the program closes it or is gone, or the link may not see it any more.
pub(super) async fn run(
    shared: Arc<Shared>,
    chat: String,
    number: u64,
    made: Option<Made>,
    mut inbox: mpsc::UnboundedReceiver<Message>,
) {
    let mut session = Session::new(&shared, &chat, number, made);
    let why = match session.open().await {
        Ok(()) => session.work(&mut inbox).await,
        Err(error) => session.fails(error),
    };
    // Whatever is said to this chat from here on opens it anew.
    shared.forget(&chat, number);
    for prompt in session.prompts.drain(..) {
        prompt.reply.send(Err(why.clone()));
    }
    inbox.close();
    while let Some(message) = inbox.recv().await {
        message.refuse(&why);
    }
    session.leave().await;
}

async fn until(at: Option<Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

async fn next(frames: &mut Option<mpsc::Receiver<EventBatch>>) -> Option<EventBatch> {
    match frames {
        Some(frames) => frames.recv().await,
        None => std::future::pending().await,
    }
}

impl Session {
    fn new(shared: &Arc<Shared>, chat: &str, number: u64, made: Option<Made>) -> Self {
        let owner = shared.owner(number);
        Self {
            shared: Arc::clone(shared),
            chat: chat.to_owned(),
            watcher: format!("{owner}:status"),
            owner,
            empty: made.is_some(),
            made,
            story: Story::new(shared.shows(), String::new()),
            frames: None,
            wake: mpsc::channel(1),
            from: 0,
            page: None,
            info: SessionInfo::default(),
            options: Vec::new(),
            prompts: Vec::new(),
            left: Vec::new(),
            asks: Vec::new(),
            quiet_at: Instant::now() + QUIET,
        }
    }

    /// The app as the link reaches it now.
    fn app(&self) -> Arc<Fence> {
        self.shared.link.app()
    }

    fn fails(&self, error: BackendError) -> RpcError {
        failed(error, Some(&self.chat))
    }

    fn update(&self, update: Value) {
        self.shared.out.notify(
            "session/update",
            json!({ "sessionId": self.chat, "update": update }),
        );
    }

    /// Keeps what the program did for the link's page.
    fn note(&self, tool: &str, args: Value, failed: Option<&BackendError>) {
        (self.shared.link).note(tool, &args, Some(&self.chat), failed);
    }

    async fn work(&mut self, inbox: &mut mpsc::UnboundedReceiver<Message>) -> RpcError {
        loop {
            let flow = tokio::select! {
                biased;
                message = inbox.recv() => match message {
                    Some(message) => {
                        self.quiet_at = Instant::now() + QUIET;
                        self.told(message).await
                    }
                    // The program is gone. What it asked for goes on in Ghost.
                    None => return gone(),
                },
                () = until(self.next_look()) => {
                    self.look().await;
                    ControlFlow::Continue(())
                }
                batch = next(&mut self.frames) => match batch {
                    Some(batch) => {
                        self.quiet_at = Instant::now() + QUIET;
                        self.heard(batch).await
                    }
                    None => self.again().await,
                },
                Some(()) = self.wake.1.recv() => match self.frames {
                    None => self.again().await,
                    Some(_) => ControlFlow::Continue(()),
                },
            };
            if let ControlFlow::Break(why) = flow {
                return why;
            }
        }
    }

    // ---- The chat --------------------------------------------------------------------------

    async fn attach(&mut self) -> Result<ChatAttach, BackendError> {
        let (sender, frames) = mpsc::channel(FRAMES);
        let attached = self
            .app()
            .attach(
                &self.chat,
                &self.owner,
                Arc::new(move |batch: &EventBatch| sender.try_send(batch.clone()).is_ok()),
            )
            .await?;
        self.frames = Some(frames);
        self.quiet_at = Instant::now() + QUIET;
        Ok(attached)
    }

    /// Opens the chat as it stands now.
    async fn open(&mut self) -> Result<(), BackendError> {
        let attached = self.attach().await?;
        self.story = Story::new(self.shared.shows(), attached.snapshot.chat.folder);
        self.info = attached.snapshot.session;
        self.from = attached.next_seq;
        self.asks = render::digest(&attached.history.items)
            .waiting
            .into_iter()
            .map(|request| Ask::new(request.into()))
            .collect();
        self.page = Some(attached.history);
        Ok(())
    }

    /// Follows the chat again, and tells the program what happened meanwhile.
    async fn again(&mut self) -> ControlFlow<RpcError> {
        self.app().release(&self.watcher);
        let missed = async {
            let attached = self.attach().await?;
            let (items, _) = self.back_to(attached.history, self.from).await?;
            Ok((attached.next_seq, attached.snapshot, items))
        };
        let (next, snapshot, items) = match missed.await {
            Ok(missed) => missed,
            Err(error) => return ControlFlow::Break(self.fails(error)),
        };
        for item in items {
            if item.seq >= self.from {
                self.happened(true, item.event).await?;
            }
        }
        self.from = self.from.max(next);
        self.stands(snapshot.session).await;
        self.queue_is(&snapshot.queue);
        ControlFlow::Continue(())
    }

    /// `page` with what was before it, back to `from` or as far as a program is told; and whether
    /// there is more.
    async fn back_to(
        &self,
        mut page: HistoryPage,
        from: u32,
    ) -> Result<(Vec<HistoryItem>, bool), BackendError> {
        let mut items = std::mem::take(&mut page.items);
        let mut pages = 1;
        while page.has_more && items.first().is_none_or(|first| first.seq > from) {
            let Some(before) = page.before_seq else { break };
            if items.len() >= PAST_ITEMS || pages >= PAST_PAGES {
                return Ok((items, true));
            }
            page = self.app().history(&self.chat, before).await?;
            pages += 1;
            let mut older = std::mem::take(&mut page.items);
            older.append(&mut items);
            items = older;
        }
        Ok((items, false))
    }

    /// Tells the program what was said before now.
    async fn replay(&mut self, page: Option<HistoryPage>) -> Result<(), BackendError> {
        let page = match page {
            Some(page) => page,
            None => self.app().history(&self.chat, u32::MAX).await?,
        };
        let (items, cut) = self.back_to(page, 0).await?;
        // What is still on its way here was said in what follows.
        if let Some(last) = items.last() {
            self.from = self.from.max(last.seq + 1);
        }
        let mut past = Story::new(self.shared.shows(), self.story.folder().to_owned());
        for update in past.replay(&items, cut) {
            self.update(update);
        }
        Ok(())
    }

    /// Whether the link still has this chat: it may have been paused or taken away, or the chat
    /// put into a project it does not see. A page of nothing costs nothing to read.
    async fn still(&self) -> Result<(), BackendError> {
        self.app().history(&self.chat, 0).await.map(|_| ())
    }

    async fn heard(&mut self, batch: EventBatch) -> ControlFlow<RpcError> {
        for (event, seq) in batch.events.into_iter().zip(batch.seq_start..) {
            self.happened(seq >= self.from, event).await?;
            self.from = self.from.max(seq + 1);
        }
        ControlFlow::Continue(())
    }

    /// `new`: the program was not told it as part of the chat's past.
    async fn happened(&mut self, new: bool, event: GhostEvent) -> ControlFlow<RpcError> {
        if let GhostEvent::TurnStarted {
            turn_id, prompt_id, ..
        } = &event
        {
            self.empty = false;
            if let Err(error) = self.still().await {
                return ControlFlow::Break(self.fails(error));
            }
            self.began(turn_id, prompt_id.as_deref()).await;
        }
        let told = self.story.tell(&event);
        if new {
            for update in told {
                self.update(update);
            }
        }
        match event {
            GhostEvent::TurnEnded {
                turn_id,
                stop_reason,
                ..
            } => self.ended(&turn_id, stop_reason),
            GhostEvent::PromptLifecycle {
                prompt_id,
                state,
                held,
                ..
            } => self.prompt_is(&prompt_id, state, held == Some(true)),
            GhostEvent::PermissionRequested(request) => self.asked(Request::Permission(request)),
            GhostEvent::UiRequest(request) => self.asked(Request::Question(request)),
            GhostEvent::PermissionResolved { request_id, .. }
            | GhostEvent::UiResolved { request_id, .. } => self.settled(&request_id),
            GhostEvent::SessionUpdated(info) => self.stands(info).await,
            // Nobody waits for an answer it could be: it is a remark.
            GhostEvent::Error { .. } if self.prompts.is_empty() => {
                if let Some(update) = self.story.shrugged() {
                    self.update(update);
                }
            }
            _ => {}
        }
        ControlFlow::Continue(())
    }

    async fn stands(&mut self, info: SessionInfo) {
        if info.title != self.info.title
            && let Some(title) = &info.title
        {
            self.update(json!({ "sessionUpdate": "session_info_update", "title": title }));
        }
        let changed = info.revision != self.info.revision;
        self.info = info;
        self.mark();
        if changed {
            let _ = self.offer(true).await;
        }
    }

    // ---- The program's prompts -------------------------------------------------------------

    async fn began(&mut self, turn: &str, prompt: Option<&str>) {
        let Some(prompt) = prompt else { return };
        self.left.retain(|left| left != prompt);
        let Some(mine) = self.prompts.iter_mut().find(|mine| mine.id == prompt) else {
            return;
        };
        mine.stage = Stage::Turn(turn.to_owned());
        mine.error = None;
        mine.tell_at = None;
        let cancelled = mine.cancelled;
        self.story.own(turn);
        if cancelled {
            self.interrupt().await;
        }
    }

    fn ended(&mut self, turn: &str, reason: StopReason) {
        let mine = |prompt: &Prompt| matches!(&prompt.stage, Stage::Turn(of) if of == turn);
        let mine = self.prompts.iter().position(mine);
        let cancelled = mine.is_some_and(|at| self.prompts[at].cancelled);
        let reason = stop_reason(reason);
        if let (Some(at), None, false) = (mine, reason, cancelled) {
            let why = self.story.trouble();
            let prompt = &mut self.prompts[at];
            prompt.stage = Stage::Failed;
            prompt.error =
                Some(why.unwrap_or_else(|| "The agent stopped with an error.".to_owned()));
            self.mark();
            return;
        }
        // Whatever went wrong on the way is no answer to anything: a remark, if somebody else's
        // turn ended with it, or the agent got to its end all the same.
        if let Some(update) = self.story.shrugged() {
            self.update(update);
        }
        if let Some(at) = mine {
            // The protocol's own word for a prompt its program cancelled, however it ended.
            let reason = match reason {
                Some(reason) if !cancelled => reason,
                _ => CANCELLED,
            };
            self.finish(at, reason);
        }
    }

    fn prompt_is(&mut self, id: &str, state: PromptState, held: bool) {
        if state == PromptState::Queued {
            self.empty = false;
        }
        let Some(at) = self.prompts.iter().position(|prompt| prompt.id == id) else {
            return;
        };
        let prompt = &mut self.prompts[at];
        match state {
            PromptState::Queued => prompt.stage = Stage::Waiting { held },
            PromptState::Sending if !matches!(prompt.stage, Stage::Turn(_)) => {
                prompt.stage = Stage::Going;
            }
            // Taken off the queue in Ghost before the agent had it.
            PromptState::Cancelled if !matches!(prompt.stage, Stage::Turn(_) | Stage::Failed) => {
                self.finish(at, CANCELLED);
            }
            _ => {}
        }
        self.mark();
    }

    /// Where the prompts are that nothing was heard of for a while.
    fn queue_is(&mut self, queue: &[QueuedPrompt]) {
        let sending = self.info.sending.as_ref().map(|sending| &sending.prompt_id);
        let mut gone = Vec::new();
        for (at, prompt) in self.prompts.iter_mut().enumerate() {
            if !matches!(prompt.stage, Stage::Going | Stage::Waiting { .. }) {
                continue;
            }
            prompt.stage = match queue.iter().find(|row| row.prompt_id == prompt.id) {
                Some(row) => Stage::Waiting { held: row.held },
                None if sending == Some(&prompt.id) => Stage::Going,
                None => {
                    gone.push(at);
                    continue;
                }
            };
        }
        for at in gone.into_iter().rev() {
            self.finish(at, CANCELLED);
        }
        self.mark();
    }

    fn finish(&mut self, at: usize, reason: &str) {
        let prompt = self.prompts.remove(at);
        prompt.reply.send(Ok(json!({ "stopReason": reason })));
    }

    /// Notes which prompts stand still, and since when.
    fn mark(&mut self) {
        let stuck = stuck(&self.info).is_some();
        let at = Instant::now() + LINGER;
        for prompt in &mut self.prompts {
            let stands = match prompt.stage {
                Stage::Going | Stage::Turn(_) => false,
                Stage::Waiting { held } => held || stuck,
                Stage::Failed => true,
            };
            prompt.tell_at = stands.then(|| prompt.tell_at.unwrap_or(at));
        }
    }

    fn next_look(&self) -> Option<Instant> {
        let told = self.prompts.iter().filter_map(|prompt| prompt.tell_at);
        told.chain(self.may_rest().then_some(self.quiet_at)).min()
    }

    async fn look(&mut self) {
        let now = Instant::now();
        while let Some(at) =
            (self.prompts.iter()).position(|prompt| prompt.tell_at.is_some_and(|at| at <= now))
        {
            self.give_up(at).await;
        }
        if self.may_rest() && self.quiet_at <= now {
            self.rest().await;
        }
    }

    /// The prompt does not go on by itself: the program is told why.
    async fn give_up(&mut self, at: usize) {
        let prompt = &self.prompts[at];
        let id = prompt.id.clone();
        let had = prompt.error.is_some();
        if matches!(prompt.stage, Stage::Waiting { .. }) {
            if had {
                // The agent has it already. The window offers to go on, on another account or
                // after a sign-in, until the program says something else.
                self.left.push(id);
            } else if let Err(error) = self.app().withdraw(&self.chat, &id).await
                && error.not_pending()
            {
                // It went after all.
                let prompt = &mut self.prompts[at];
                prompt.stage = Stage::Going;
                prompt.tell_at = None;
                return;
            }
        }
        let prompt = self.prompts.remove(at);
        let why = match prompt.error {
            Some(error) => error,
            None => {
                let (words, own) = stuck(&self.info).unwrap_or((NOT_SENT, false));
                let trouble = self.story.trouble().filter(|_| own);
                trouble.unwrap_or_else(|| words.to_owned())
            }
        };
        prompt.reply.send(Err(unavailable(why)));
    }

    async fn send(&self, message: prompt::Message) -> Result<PromptAck, BackendError> {
        let made = self.made.as_ref();
        let app = made.map_or_else(|| self.app(), |made| Arc::clone(&made.app));
        let mut text = message.text;
        if let Some(from) = made.and_then(|made| made.from.as_ref()) {
            text = format!("{text}\n\n{from}").trim_start().to_owned();
        }
        if message.images.is_empty() {
            return app.send(&self.chat, text).await;
        }
        // All of them are looked at before the first is put into the chat.
        let mut ready = Vec::new();
        for image in message.images {
            let one = app.prepare_image(image.bytes, &image.name, &image.mime);
            ready.push(one.await?);
        }
        let mut attached = Vec::new();
        for image in ready {
            let one = app.attach_image(&self.chat, image.bytes, &image.name, &image.mime);
            attached.push(one.await?);
        }
        app.send_input(&self.chat, text, attached).await
    }

    async fn prompt(&mut self, reply: Reply, blocks: &Value) {
        let message = match prompt::read(blocks) {
            Ok(message) => message,
            Err(why) => return reply.send(Err(invalid(why))),
        };
        for id in std::mem::take(&mut self.left) {
            // One that Ghost went on with meanwhile is not held any more, which is as good.
            let _ = self.app().withdraw(&self.chat, &id).await;
        }
        let sent = self.send(message).await;
        let what = match &self.made {
            Some(made) => json!({ "folder": made.folder }),
            None => json!({ "chat": self.chat }),
        };
        self.note("send", what, sent.as_ref().err());
        match sent {
            Ok(ack) => {
                self.made = None;
                self.empty = false;
                self.prompts.push(Prompt {
                    reply,
                    id: ack.prompt_id,
                    stage: if ack.queued {
                        Stage::Waiting { held: false }
                    } else {
                        Stage::Going
                    },
                    cancelled: false,
                    error: None,
                    tell_at: None,
                });
                self.mark();
            }
            Err(error) => reply.send(Err(self.fails(error))),
        }
    }

    async fn interrupt(&self) {
        let done = self.app().interrupt(&self.chat).await;
        self.note("stop", json!({ "chat": self.chat }), done.as_ref().err());
    }

    /// Ends one prompt the way it can be ended where it is. A running turn's answer comes with its
    /// end, after everything it still said.
    async fn cancel(&mut self, at: usize) {
        self.prompts[at].cancelled = true;
        match &self.prompts[at].stage {
            Stage::Turn(_) => self.interrupt().await,
            Stage::Failed => self.finish(at, CANCELLED),
            Stage::Going | Stage::Waiting { .. } => {
                let id = self.prompts[at].id.clone();
                // One that is on its way already is stopped as its turn begins.
                if self.app().withdraw(&self.chat, &id).await.is_ok() {
                    self.finish(at, CANCELLED);
                }
            }
        }
    }

    /// What waits goes first: nothing of it may begin when the running turn ends.
    async fn cancel_all(&mut self) {
        for at in (0..self.prompts.len()).rev() {
            self.cancel(at).await;
        }
    }

    // ---- What the program asks for ---------------------------------------------------------

    async fn told(&mut self, message: Message) -> ControlFlow<RpcError> {
        let page = self.page.take();
        if self.frames.is_none()
            && !matches!(message, Message::Moved)
            && let ControlFlow::Break(why) = self.again().await
        {
            message.refuse(&why);
            return ControlFlow::Break(why);
        }
        match message {
            Message::Open { reply, how, note } => {
                if how == Opening::Load
                    && let Err(error) = self.replay(page).await
                {
                    reply.send(Err(self.fails(error)));
                    return ControlFlow::Continue(());
                }
                let _ = self.offer(false).await;
                let mut answer = json!({});
                if how == Opening::New {
                    answer["sessionId"] = json!(self.chat);
                }
                if !self.options.is_empty() {
                    answer["configOptions"] = json!(self.options);
                }
                if let Some(note) = note {
                    answer["_meta"] = json!({ NOTE: note });
                }
                reply.send(Ok(answer));
                if let Some(note) = note.filter(|_| self.shared.shows().notices) {
                    self.update(notice(NoticeLevel::Info, note));
                }
                self.put_all();
            }
            Message::Prompt { reply, blocks } => {
                self.put_all();
                self.prompt(reply, &blocks).await;
            }
            Message::Cancel => self.cancel_all().await,
            Message::Withdrawn(id) => {
                if let Some(at) = self.prompts.iter().position(|mine| mine.reply.is(&id)) {
                    self.cancel(at).await;
                }
            }
            Message::Set { reply, id, value } => {
                let done = self.set(&id, &value).await;
                reply.send(done);
            }
            Message::Close { reply } => {
                self.cancel_all().await;
                for prompt in std::mem::take(&mut self.prompts) {
                    prompt.reply.send(Ok(json!({ "stopReason": CANCELLED })));
                }
                for id in std::mem::take(&mut self.left) {
                    let _ = self.app().withdraw(&self.chat, &id).await;
                }
                reply.send(Ok(json!({})));
                return ControlFlow::Break(gone());
            }
            Message::Answered { ask, result } => self.answered(&ask, result).await,
            Message::Moved => {
                if let Err(error) = self.still().await {
                    return ControlFlow::Break(self.fails(error));
                }
                let _ = self.offer(true).await;
                self.put_all();
            }
        }
        ControlFlow::Continue(())
    }

    /// Reads anew what there is to choose in the chat, and offers the program what its link may
    /// set of it. `tell`: it is told when that changed. Where it cannot be read, nothing is
    /// offered, and why is the answer.
    async fn offer(&mut self, tell: bool) -> Result<ChatOptions, BackendError> {
        let app = self.app();
        let chat_id = self.chat.clone();
        let read = match app.act(Action::Options { chat_id }).await {
            // How the link stands is asked last: the reading takes a while.
            Ok(Outcome::Options(options)) => app.stands().map(|now| (options, now.rights)),
            Ok(_) => Err(BackendError::new(
                "unavailable",
                "Ghost could not read this chat's options.",
            )),
            Err(error) => Err(error),
        };
        let offered = match &read {
            Ok((options, rights)) => options::offered(options, *rights),
            Err(_) => Vec::new(),
        };
        if offered != self.options {
            self.options = offered;
            if tell {
                self.update(json!({
                    "sessionUpdate": "config_option_update",
                    "configOptions": self.options,
                }));
            }
        }
        read.map(|(options, _)| options)
    }

    async fn set(&mut self, id: &str, value: &Value) -> Result<Value, RpcError> {
        let what = options::noted(&self.chat, id, value);
        // The reply itself carries the changed options. Do not first announce the old ones.
        let action = match self.offer(false).await {
            Ok(options) => options::change(&options, &self.chat, id, value)?,
            Err(error) => {
                self.note("set", what, Some(&error));
                return Err(self.fails(error));
            }
        };
        // Whether the link may set just this is decided here, and nowhere before.
        let done = self.app().act(action).await;
        self.note("set", what, done.as_ref().err());
        done.map_err(|error| self.fails(error))?;
        let _ = self.offer(false).await;
        Ok(json!({ "configOptions": self.options }))
    }

    // ---- What the agent asks ---------------------------------------------------------------

    fn asked(&mut self, request: Request) {
        // An agent may word a request anew; what was asked before it does not count any more.
        self.settled(request.id());
        self.asks.push(Ask::new(request));
        self.put(self.asks.len() - 1);
    }

    fn put_all(&mut self) {
        for at in 0..self.asks.len() {
            self.put(at);
        }
    }

    /// Whether to put to the program what the agent asks. The answer that comes back is let
    /// through or refused where it reaches the app.
    fn may_answer(&self) -> bool {
        let now = self.app().stands();
        now.is_ok_and(|now| now.may_answer(&self.chat).is_ok())
    }

    /// Has the program ask its person, where the link may answer and the program can; else tells
    /// it that the answer is given in Ghost.
    fn put(&mut self, at: usize) {
        let may = self.may_answer();
        let forms = self.shared.shows().forms;
        let Some(ask) = self.asks.get_mut(at) else {
            return;
        };
        let question = (may && !ask.elsewhere)
            .then(|| ask.request.put(&self.chat, self.story.folder(), forms))
            .flatten();
        match question {
            Some((method, params)) => {
                if ask.sent.is_none() {
                    let id = self.shared.ask(&self.chat);
                    self.shared.out.request(&id, method, params);
                    ask.sent = Some(id);
                }
            }
            None => {
                if let Some(sent) = ask.sent.take() {
                    self.shared.take_back(&sent);
                }
                if !std::mem::replace(&mut ask.told, true) {
                    let words = ask.request.words();
                    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
                    let update = self.story.aside(&format!(
                        "Waiting for an answer in Ghost: {}",
                        render::cut(&words, 300)
                    ));
                    self.update(update);
                }
            }
        }
    }

    /// Nobody waits for an answer any more.
    fn settled(&mut self, request: &str) {
        let Some(at) = (self.asks.iter()).position(|ask| ask.request.id() == request) else {
            return;
        };
        if let Some(sent) = self.asks.remove(at).sent {
            self.shared.take_back(&sent);
        }
    }

    async fn answered(&mut self, sent: &str, result: Result<Value, RpcError>) {
        let Some(at) = (self.asks.iter()).position(|ask| ask.sent.as_deref() == Some(sent)) else {
            return;
        };
        self.asks[at].sent = None;
        let ask = &self.asks[at].request;
        let request = ask.id().to_owned();
        let question = matches!(ask, Request::Question(_));
        let said = ask.read(result);
        let nothing = said == Said::Nothing;
        let app = self.app();
        let mut what = json!({ "chat": self.chat, "request": request });
        let done = match said {
            Said::Allow(option) => {
                what["option"] = json!(option);
                app.permission(&self.chat, &request, Some(option)).await
            }
            Said::Answer(answer) => {
                what["text"] = json!("");
                app.answer(&self.chat, &request, Some(answer)).await
            }
            // The program answers so for every question of a turn it cancels: they end with it.
            Said::No if self.prompts.iter().any(|prompt| prompt.cancelled) => return,
            Said::No if question => app.answer(&self.chat, &request, None).await,
            Said::No => app.permission(&self.chat, &request, None).await,
            Said::Nothing => Err(BackendError::new("invalid", "That is no answer.")),
        };
        // Somebody in Ghost was faster, or this is no answer at all: nothing was done here.
        let late = done.as_ref().is_err_and(BackendError::not_pending);
        if !late && !nothing {
            self.note("answer", what, done.as_ref().err());
        }
        if done.is_ok() || late {
            self.settled(&request);
        } else if let Some(at) = (self.asks.iter()).position(|ask| ask.request.id() == request) {
            // It still waits, for somebody in Ghost. Only a link that lost the right to answer
            // meanwhile is asked again, once it has it back.
            self.asks[at].elsewhere = nothing || self.may_answer();
            self.put(at);
        }
    }

    // ---- Resting and leaving ---------------------------------------------------------------

    /// Whether nothing is going on that the program would have to follow.
    fn may_rest(&self) -> bool {
        self.frames.is_some()
            && self.prompts.is_empty()
            && self.asks.is_empty()
            && !busy(self.info.status)
    }

    /// Lets go of the chat until it does something again or the program does. How it stands is
    /// heard all the same, which keeps no agent running.
    async fn rest(&mut self) {
        let (wake, chat) = (self.wake.0.clone(), self.chat.clone());
        let app = self.app();
        // A link that sees only some projects hears of the chats it looked at the same way.
        let watched = match app.history(&self.chat, 0).await {
            Ok(_) => app.watch(
                &self.watcher,
                Arc::new(move |now: &ChatStatusUpdate| {
                    if now.chat_id == chat && (now.needs_attention || busy(now.status)) {
                        // One that was not heard yet is as good as this one.
                        let _ = wake.try_send(());
                    }
                    !wake.is_closed()
                }),
            ),
            Err(error) => Err(error),
        };
        if watched.is_err() {
            self.quiet_at = Instant::now() + QUIET;
            return;
        }
        app.release(&self.owner);
        self.frames = None;
    }

    async fn leave(&mut self) {
        for ask in self.asks.drain(..) {
            if let Some(sent) = ask.sent {
                self.shared.take_back(&sent);
            }
        }
        let app = self.app();
        app.release(&self.owner);
        app.release(&self.watcher);
        if let Some(made) = self.made.take().filter(|_| self.empty) {
            made.app.put_back(&self.chat).await;
        }
    }
}

fn busy(status: SessionStatus) -> bool {
    !matches!(
        status,
        SessionStatus::Ready
            | SessionStatus::Stopped
            | SessionStatus::Failed
            | SessionStatus::AuthRequired
    )
}

const NOT_SENT: &str = "This message was not sent. The chat shows why, in Ghost.";

/// Why what waits in the chat's queue does not go by itself, and whether the chat's own last error
/// says it better; none when it does go.
fn stuck(info: &SessionInfo) -> Option<(&'static str, bool)> {
    Some(match info.queue_wait.as_ref()? {
        QueueWait::Held { after } => (
            match after {
                HoldCause::Unconfirmed => {
                    "Ghost could not confirm delivery. Check the message in Ghost first."
                }
                HoldCause::Bot => "The bot paused this queue. Resume it in Ghost first.",
                HoldCause::Restart => {
                    "This message was not sent: earlier ones wait in the chat since Ghost started again. Send or discard them in Ghost first."
                }
                HoldCause::Stop => {
                    "This message was not sent: earlier ones wait in the chat since it was stopped. Send or discard them in Ghost first."
                }
                HoldCause::Error => {
                    "This message was not sent: the turn before it ended with an error."
                }
                HoldCause::SignIn => "The agent needs its person to sign in, in Ghost.",
                HoldCause::UsageLimit => {
                    "The agent reached its usage limit. The chat offers how to go on, in Ghost."
                }
                HoldCause::WorkspaceRemoved => "The chat's project was removed from Ghost.",
            },
            false,
        ),
        QueueWait::SignIn => ("The agent needs its person to sign in, in Ghost.", true),
        QueueWait::StartFailed => (
            "The agent could not start. The chat shows why, in Ghost.",
            true,
        ),
        QueueWait::Stopped => (
            "The agent did not start. The chat shows why, in Ghost.",
            true,
        ),
        QueueWait::FolderMissing => ("The chat's folder is missing.", true),
        QueueWait::WorkspaceRemoved => ("The chat's project was removed from Ghost.", false),
        QueueWait::Setup {
            state: WorktreeSetupState::Failed | WorktreeSetupState::Interrupted,
            ..
        } => (
            "The chat's folder could not be set up. The chat shows why, in Ghost.",
            false,
        ),
        QueueWait::Setup { .. }
        | QueueWait::Starting { .. }
        | QueueWait::Working
        | QueueWait::FinishingTurn { .. }
        | QueueWait::NeedsAnswer { .. }
        | QueueWait::SavingCheckpoint
        | QueueWait::Stopping
        | QueueWait::ChatChanging => return None,
    })
}
