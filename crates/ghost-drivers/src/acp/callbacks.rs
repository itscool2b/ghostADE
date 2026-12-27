//! Deferred Cursor callbacks and OMP's form elicitation (18.12.6 and later). These are user input,
//! never permissions: Full auto cannot answer them. Unsupported schemas fail explicitly.

use std::collections::HashSet;

use ghost_protocol::forms::UiFieldKind;
use ghost_protocol::{CHOICE_CHARS, UiAnswer, UiPrompt, UiQuestion, UiQuestionOption};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::dialect::DialectReply;
use crate::elicitation::Elicitation;
use crate::jsonrpc::codes;

const MAX_CALLBACK_BYTES: usize = 64 * 1024;
const MAX_QUESTIONS: usize = 32;
const MAX_OPTIONS: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub struct UiCall {
    pub prompt: UiPrompt,
    /// Full vendor plan text, and what else a card has no room for, rendered as transcript deltas
    /// before the card, so that its size limit cannot turn an answer into one to words nobody saw.
    pub context: Option<String>,
    response: Response,
}

#[derive(Debug, Clone, PartialEq)]
enum Response {
    CursorQuestions(Vec<(String, Vec<String>)>),
    CursorPlan,
    Form(Vec<Field>),
    /// A form shown whole, its groups of choices that Ghost gave an "Other" to with their field for
    /// it, and the cards of its deck.
    Fields {
        form: Elicitation,
        others: Vec<(String, String)>,
        cards: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq)]
struct Field {
    key: String,
    kind: FieldKind,
}

#[derive(Debug, Clone, PartialEq)]
enum FieldKind {
    Text,
    Boolean,
    Choices {
        values: Vec<String>,
        options: Vec<UiQuestionOption>,
        multiple: bool,
        other_key: Option<String>,
    },
}

impl UiCall {
    pub fn cancelled(&self) -> Value {
        match self.response {
            Response::Form(_) | Response::Fields { .. } => json!({"action": "cancel"}),
            _ => json!({"outcome": {"outcome": "cancelled"}}),
        }
    }

    /// `None` is an invalid answer; retain the request so a stale or malformed answer cannot
    /// silently become approval or consume the real user's pending dialog.
    pub fn answer(&self, answer: &UiAnswer) -> Option<Value> {
        match (&self.response, &self.prompt, answer) {
            (Response::CursorPlan, _, UiAnswer::Confirm { yes }) => Some(json!({
                "outcome": {"outcome": if *yes { "accepted" } else { "rejected" }}
            })),
            (
                Response::CursorQuestions(ids),
                UiPrompt::Questions { questions, .. },
                UiAnswer::Questions { answers },
            ) => {
                if !valid_answers(questions, answers) {
                    return None;
                }
                let answers: Vec<Value> = ids
                    .iter()
                    .map(|(id, options)| {
                        let answer = answers.iter().find(|answer| answer.question_id == *id)?;
                        Some(
                            json!({"questionId": id, "selectedOptionIds": answer.selected.iter()
                        .map(|index| &options[*index as usize]).collect::<Vec<_>>()}),
                        )
                    })
                    .collect::<Option<_>>()?;
                Some(json!({"outcome": {"outcome": "answered", "answers": answers}}))
            }
            (Response::Form(fields), UiPrompt::Input { .. }, UiAnswer::Input { text }) => {
                let content =
                    Map::from_iter([(fields.first()?.key.clone(), Value::String(text.clone()))]);
                Some(json!({"action": "accept", "content": content}))
            }
            (
                Response::Form(fields),
                UiPrompt::Questions { questions, .. },
                UiAnswer::Questions { answers },
            ) => {
                if !valid_answers(questions, answers) {
                    return None;
                }
                let mut content = Map::new();
                for field in fields {
                    let answer = answers
                        .iter()
                        .find(|answer| answer.question_id == field.key)?;
                    let value = match &field.kind {
                        FieldKind::Text => Value::String(answer.text.clone()?),
                        FieldKind::Boolean => match *answer.selected.first()? {
                            0 => Value::Bool(true),
                            1 => Value::Bool(false),
                            _ => continue,
                        },
                        FieldKind::Choices {
                            values,
                            multiple,
                            other_key,
                            ..
                        } => {
                            if let Some(text) = &answer.text {
                                content.insert(other_key.clone()?, Value::String(text.clone()));
                            }
                            if *multiple {
                                // "None of these" has no value: what is left then is nothing.
                                json!(
                                    answer
                                        .selected
                                        .iter()
                                        .filter_map(|index| values.get(*index as usize))
                                        .collect::<Vec<_>>()
                                )
                            } else if let Some(index) = answer.selected.first() {
                                Value::String(values[*index as usize].clone())
                            } else {
                                continue;
                            }
                        }
                    };
                    content.insert(field.key.clone(), value);
                }
                Some(json!({"action": "accept", "content": content}))
            }
            (
                Response::Fields {
                    form,
                    others,
                    cards,
                },
                _,
                answer,
            ) => {
                let mut result = form.result(Some(answer))?;
                if let Some(content) = result.get_mut("content").and_then(Value::as_object_mut) {
                    for (group, other) in others {
                        with_other(content, group, other);
                    }
                    for card in cards {
                        // A card that is skipped is left out.
                        if let Some(side) = content.remove(card)
                            && side != SKIP.0
                        {
                            content.insert(card.clone(), json!(side == YES.0));
                        }
                    }
                }
                Some(result)
            }
            _ => None,
        }
    }
}

fn valid_answers(questions: &[UiQuestion], answers: &[ghost_protocol::UiQuestionAnswer]) -> bool {
    questions.len() == answers.len()
        && questions.iter().all(|question| {
            let mut matches = answers
                .iter()
                .filter(|answer| answer.question_id == question.id);
            let Some(answer) = matches.next() else {
                return false;
            };
            let choices = answer.selected.len() + usize::from(answer.text.is_some());
            matches.next().is_none()
                && choices > 0
                && (question.multi_select || choices == 1)
                && answer
                    .text
                    .as_ref()
                    .is_none_or(|text| question.allow_free_text && !text.trim().is_empty())
                && answer.selected.iter().enumerate().all(|(at, index)| {
                    (*index as usize) < question.options.len()
                        && !answer.selected[..at].contains(index)
                })
        })
}

pub fn request(method: &str, params: &Value, cursor: bool) -> DialectReply {
    let parsed = if params.to_string().len() > MAX_CALLBACK_BYTES {
        Err("This user input request exceeds Ghost's 64 KiB limit.".into())
    } else if cursor {
        match method {
            "cursor/ask_question" => cursor_questions(params),
            "cursor/create_plan" => cursor_plan(params),
            _ => return DialectReply::NotMine,
        }
        .map_err(str::to_owned)
    } else if method == "elicitation/create" {
        form(params)
    } else {
        return DialectReply::NotMine;
    };
    match parsed {
        Ok(call) if fits_display(&call.prompt) => DialectReply::Deferred(Box::new(call)),
        Ok(_) => DialectReply::Error {
            code: codes::INVALID_PARAMS,
            message: TOO_LONG.into(),
        },
        Err(message) => DialectReply::Error {
            code: codes::INVALID_PARAMS,
            message,
        },
    }
}

/// Whether a name is shown whole.
fn named(text: &str) -> bool {
    text.chars().count() <= CHOICE_CHARS
}

/// Whether words are shown whole.
fn escaped_fits(text: &str) -> bool {
    serde_json::to_string(text).is_ok_and(|value| value.len() <= 2048)
}

fn fits_display(prompt: &UiPrompt) -> bool {
    if !serde_json::to_vec(prompt).is_ok_and(|value| value.len() <= 6000) {
        return false;
    }
    match prompt {
        UiPrompt::Confirm { message } => escaped_fits(message),
        UiPrompt::Input {
            message,
            placeholder,
        } => escaped_fits(message) && placeholder.as_deref().is_none_or(named),
        UiPrompt::Questions { message, questions } => {
            escaped_fits(message)
                && questions.iter().all(|question| {
                    escaped_fits(&question.question)
                        && question
                            .options
                            .iter()
                            .all(|option| named(&option.label) && escaped_fits(&option.description))
                })
        }
        UiPrompt::Form {
            message, fields, ..
        } => {
            escaped_fits(message)
                && fields.iter().all(|field| {
                    named(&field.label)
                        && field.description.as_deref().is_none_or(escaped_fits)
                        && match &field.kind {
                            UiFieldKind::Choice { options, .. } => {
                                options.iter().all(|option| named(option))
                            }
                            _ => true,
                        }
                })
        }
        _ => false,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CursorQuestions {
    tool_call_id: String,
    title: Option<String>,
    questions: Vec<CursorQuestion>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CursorQuestion {
    id: String,
    prompt: String,
    options: Vec<CursorOption>,
    #[serde(default)]
    allow_multiple: bool,
}
#[derive(Deserialize)]
struct CursorOption {
    id: String,
    label: String,
}

fn cursor_questions(params: &Value) -> Result<UiCall, &'static str> {
    let raw: CursorQuestions =
        serde_json::from_value(params.clone()).map_err(|_| "Invalid Cursor question request.")?;
    if raw.tool_call_id.is_empty()
        || raw.questions.is_empty()
        || raw.questions.len() > MAX_QUESTIONS
    {
        return Err("Invalid Cursor question count or tool call id.");
    }
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    let mut questions: Vec<UiQuestion> = Vec::new();
    for question in raw.questions {
        let mut choices = HashSet::new();
        if question.id.is_empty()
            || question.id.len() > 256
            || !seen.insert(question.id.clone())
            || question.options.is_empty()
            || question.options.len() > MAX_OPTIONS
            || question
                .options
                .iter()
                .any(|option| option.id.is_empty() || !choices.insert(option.id.clone()))
        {
            return Err("Invalid or duplicate Cursor question or option ids.");
        }
        ids.push((
            question.id.clone(),
            question
                .options
                .iter()
                .map(|option| option.id.clone())
                .collect(),
        ));
        questions.push(UiQuestion {
            id: question.id,
            header: String::new(),
            question: question.prompt,
            options: question
                .options
                .into_iter()
                .map(|option| UiQuestionOption {
                    label: option.label,
                    description: String::new(),
                })
                .collect(),
            multi_select: question.allow_multiple,
            allow_free_text: false,
        });
    }
    // It sends an empty title as readily as none, or one of its questions, which says nothing more.
    let again = |title: &str| questions.iter().any(|one| one.question == title);
    let message = raw
        .title
        .filter(|title| !title.trim().is_empty() && !again(title))
        .unwrap_or_else(|| "Cursor needs your input".into());
    Ok(UiCall {
        prompt: UiPrompt::Questions { message, questions },
        context: None,
        response: Response::CursorQuestions(ids),
    })
}

fn cursor_plan(params: &Value) -> Result<UiCall, &'static str> {
    let plan = params
        .get("plan")
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
        .ok_or("Cursor did not provide a plan to approve.")?;
    if params
        .get("toolCallId")
        .and_then(Value::as_str)
        .is_none_or(str::is_empty)
    {
        return Err("Cursor did not provide a plan tool call id.");
    }
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Cursor plan");
    let overview = params.get("overview").and_then(Value::as_str).unwrap_or("");
    let mut context = format!("{name}\n\n{overview}\n\n{plan}");
    if let Some(todos) = params.get("todos") {
        append_plan_todos(&mut context, todos)?;
    }
    if let Some(phases) = params.get("phases") {
        for phase in phases.as_array().ok_or("Invalid plan phases.")? {
            let name = phase
                .get("name")
                .and_then(Value::as_str)
                .ok_or("Invalid plan phase name.")?;
            context.push_str(&format!("\n\nPhase: {name}"));
            append_plan_todos(
                &mut context,
                phase.get("todos").ok_or("Missing phase tasks.")?,
            )?;
        }
    }
    Ok(UiCall {
        prompt: UiPrompt::Confirm {
            message: format!(
                "Approve {name} and start implementation? Review the full plan above before approving."
            ),
        },
        context: Some(context),
        response: Response::CursorPlan,
    })
}

fn append_plan_todos(context: &mut String, value: &Value) -> Result<(), &'static str> {
    for todo in value.as_array().ok_or("Invalid plan tasks.")? {
        let content = todo
            .get("content")
            .and_then(Value::as_str)
            .ok_or("Invalid plan task text.")?;
        let status = todo
            .get("status")
            .and_then(Value::as_str)
            .ok_or("Invalid plan task status.")?;
        if !matches!(
            status,
            "pending" | "in_progress" | "completed" | "cancelled"
        ) {
            return Err("Unsupported plan task status.");
        }
        context.push_str(&format!("\n\n- {content} ({status})"));
    }
    Ok(())
}

/// What OMP says over a form that has no words of its own.
const NOTHING_SAID: &str = "Fill in the form";
/// What its ask dialog calls the field for another answer.
const OWN_ANSWER: &str = "Other (type your own)";
/// How it ends the title of that field in a form (parted from the question by a long dash).
const OTHER_ENDS: &str = " \u{2014} Other";
/// Over questions that nothing else is said of.
const UNTITLED: &str = "Oh My Pi needs your input";
/// The answer to several choices of which none has to be made.
const NONE: &str = "None of these";
/// What a card of its deck can be told: the value here, and the word a person reads.
const YES: (&str, &str) = ("yes", "Yes");
const NO: (&str, &str) = ("no", "No");
const SKIP: (&str, &str) = ("skip", "Skip");
const TOO_LONG: &str = "This dialog exceeds the display limits; no answer was submitted.";

/// How one of its requests is shown, under these words.
type Card<'a> = &'a dyn Fn(&str) -> Result<UiCall, String>;

/// OMP asks in three ways (`acp-agent.ts`): a dialog of an extension or a plan's approval is one
/// field called `value` under its words; its ask dialog has a field for each question, and one for
/// another answer; and the form its `ask` tool sends since 19.0 has one for every control.
///
/// What asks to be chosen goes one question at a time, as Claude's does. A form with fields of
/// other kinds is shown whole, and so is one that is too much for questions.
fn form(params: &Value) -> Result<UiCall, String> {
    if params
        .get("sessionId")
        .and_then(Value::as_str)
        .is_none_or(str::is_empty)
    {
        return Err("Form session id is missing.".into());
    }
    if params.get("mode").and_then(Value::as_str) != Some("form") {
        return Err("Only form elicitation is supported; URL elicitation is unavailable.".into());
    }
    let message = params
        .get("message")
        .and_then(Value::as_str)
        .ok_or("Form message is missing.")?;
    let message = if message.trim().is_empty() || message == NOTHING_SAID {
        ""
    } else {
        message
    };
    let mut schema = params
        .get("requestedSchema")
        .and_then(Value::as_object)
        .cloned()
        .ok_or("Form schema is missing.")?;
    name_blanks(&mut schema);
    let schema = &schema;
    if schema.get("type").and_then(Value::as_str) != Some("object")
        || schema
            .keys()
            .any(|key| !["type", "properties", "required", "$schema"].contains(&key.as_str()))
    {
        return Err("Unsupported form object schema.".into());
    }
    let properties = schema
        .get("properties")
        .and_then(Value::as_object)
        .ok_or("Form properties are missing.")?;
    if properties.is_empty() || properties.len() > MAX_QUESTIONS * 2 {
        return Err("Unsupported form property count.".into());
    }
    let mut required = HashSet::new();
    if let Some(names) = schema.get("required") {
        for name in names
            .as_array()
            .ok_or("Invalid required form properties.")?
        {
            let name = name
                .as_str()
                .filter(|name| properties.contains_key(*name))
                .ok_or("Invalid required form properties.")?;
            if !required.insert(name) {
                return Err("Invalid required form properties.".into());
            }
        }
    }
    let asked = Asked {
        properties,
        others: others(properties, &required),
        required,
    };
    let value = properties.len() == 1 && properties.contains_key("value");
    // Words too long for a card are read in the chat, right above it. A dialog's first line is
    // what it asks; a form's words lead up to its fields, which say themselves what they ask.
    let aside = if value {
        message
            .split_once("\n\n")
            .map(|(title, more)| (title, more.to_owned()))
    } else {
        (!message.is_empty()).then(|| ("", readable(message)))
    };
    let questions = |over: &str| asked.questions(over).map_err(str::to_owned);
    let fields = |over: &str| asked.fields(over, schema, false);
    // Where what is said of its fields is too much together, all of it is read in the chat.
    let bare = |over: &str| asked.fields(over, schema, true);
    let cards: &[Card] = if asked.dialog() || asked.one_by_one() {
        &[&questions, &fields, &bare]
    } else {
        &[&fields, &bare]
    };
    let mut refused = TOO_LONG.to_owned();
    for card in cards {
        let whole = (message, None);
        let above = aside.clone().map(|(over, context)| (over, Some(context)));
        for (over, context) in std::iter::once(whole).chain(above) {
            match card(over) {
                Ok(call) if fits_display(&call.prompt) => {
                    let read: Vec<_> = context.into_iter().chain(call.context).collect();
                    let context = (!read.is_empty()).then(|| read.join("\n\n"));
                    return Ok(UiCall { context, ..call });
                }
                Ok(_) => TOO_LONG.clone_into(&mut refused),
                Err(error) => refused = error,
            }
        }
    }
    Err(refused)
}

/// A list may begin with an entry that has neither words nor a value: it is the choice of none.
fn name_blanks(schema: &mut Map<String, Value>) {
    let blank = |entry: &Map<String, Value>, name: &str| {
        let words = entry.get(name).and_then(Value::as_str);
        words.is_none_or(|words| words.trim().is_empty())
    };
    let properties = schema.get_mut("properties").and_then(Value::as_object_mut);
    for property in properties.into_iter().flat_map(Map::values_mut) {
        for choices in ["/oneOf", "/items/anyOf"] {
            let entries = property.pointer_mut(choices).and_then(Value::as_array_mut);
            for entry in entries.into_iter().flatten() {
                if let Some(entry) = entry.as_object_mut()
                    && blank(entry, "title")
                    && blank(entry, "const")
                {
                    entry.insert("title".into(), json!(NONE));
                }
            }
        }
    }
}

/// The words over a form as a message of the chat. OMP writes them as plain text: a paragraph is
/// a line, a list has its marks, and other blocks of several lines (a diff, a table, a draft) keep
/// theirs. Only such a one begins with room, and it can have empty lines within it.
fn readable(message: &str) -> String {
    let marked = |line: &str| {
        let line = line.trim_start_matches(|first: char| first.is_ascii_digit());
        line.starts_with("- ") || line.starts_with(". ")
    };
    // Each block, and whether it keeps its lines.
    let mut blocks: Vec<(String, bool)> = Vec::new();
    for block in message.split("\n\n") {
        let goes_on = block.is_empty() || block.starts_with([' ', '\t', '\n']);
        if goes_on && let Some((kept, true)) = blocks.last_mut() {
            kept.extend(["\n\n", block]);
            continue;
        }
        let block = block.trim_start_matches('\n');
        let several = block.lines().count() > 1 && !block.lines().all(marked);
        blocks.push((block.into(), several || block.starts_with([' ', '\t'])));
    }
    let read = blocks.iter().map(|(block, kept)| {
        if !kept {
            return block
                .split('\n')
                .map(literal)
                .collect::<Vec<_>>()
                .join("\n");
        }
        let mut fence = "```".to_owned();
        while block.contains(&fence) {
            fence.push('`');
        }
        format!("{fence}\n{}\n{fence}", block.trim_end())
    });
    read.collect::<Vec<_>>().join("\n\n")
}

/// A line of plain text as a message shows it to the letter. The chat reads Markdown (`markdown.ts`),
/// which would take the marks out of `src/__tests__` and `*.ts, *.js`: such a word is code there.
/// What the agent has put between backticks is code already.
fn literal(line: &str) -> String {
    let mut pairs = pairs(line);
    // The backtick before a `$` lets it end a formula that begins at another one of the line.
    let coded = |word: &str| word.contains('$') && is_marked(word, &pairs, false);
    if line.split_whitespace().any(coded) {
        pairs.push('$');
    }
    let mut text = String::new();
    let (mut word, mut at) = (0, 0);
    while let Some(letter) = line[at..].chars().next() {
        let left = &line[at..];
        let ticks = left.len() - left.trim_start_matches('`').len();
        let own = left[ticks..].find(&left[..ticks]).filter(|_| ticks > 0);
        let end = match own {
            Some(length) => at + ticks + length + ticks,
            None if letter.is_whitespace() => at + letter.len_utf8(),
            None => {
                at += ticks.max(letter.len_utf8());
                continue;
            }
        };
        push_word(&mut text, &line[word..at], &pairs);
        text.push_str(&line[at..end]);
        (word, at) = (end, end);
    }
    push_word(&mut text, &line[word..], &pairs);
    text
}

/// The next word of a line, as code where the chat would take a mark of it for its own.
fn push_word(text: &mut String, word: &str, pairs: &[char]) {
    if !is_marked(word, pairs, text.trim().is_empty()) {
        text.push_str(word);
        return;
    }
    // The bracket it stands in and the comma after it are none of it.
    let code = word.trim_start_matches('(');
    let (before, code) = word.split_at(word.len() - code.len());
    let opens = code.contains('(');
    let kept = code.trim_end_matches(|end| ",.;:!?".contains(end) || (end == ')' && !opens));
    let (code, after) = code.split_at(kept.len());
    let mut ticks = "`".to_owned();
    while code.contains(&ticks) {
        ticks.push('`');
    }
    let room = if ticks.len() > 1 { " " } else { "" };
    text.extend([before, &ticks, room, code, room, &ticks, after]);
}

/// The marks around an emphasis and a formula that count in a line: one alone is none.
fn pairs(line: &str) -> Vec<char> {
    let twice = |mark: &char| {
        let marks = line.split(|letter| letter != *mark);
        marks.filter(|marks| !marks.is_empty()).count() > 1
    };
    // A formula ends right after something and not before a digit: "$5 and $10" are amounts.
    let ends = |(at, _): (usize, &str)| {
        let last = line[..at].chars().next_back();
        let next = line[at + 1..].chars().next();
        last.is_some_and(|last| !last.is_whitespace())
            && !next.is_some_and(|next| next.is_ascii_digit())
    };
    let formula = line.match_indices('$').any(ends);
    let marks = ['*', '_', '$'].into_iter().filter(twice);
    marks.filter(|mark| *mark != '$' || formula).collect()
}

/// Whether the chat would take a mark of a word for Markdown's or for that of a formula.
fn is_marked(word: &str, pairs: &[char], first: bool) -> bool {
    let mut last = None;
    let mut letters = word.chars().peekable();
    while let Some(letter) = letters.next() {
        let next = letters.peek().copied();
        let counts = match letter {
            '`' => true,
            '\\' => next.is_some_and(|next| "$([".contains(next)),
            '*' => next.is_some() && pairs.contains(&letter),
            // Within a name it is a part of it, but for two.
            '_' => next.is_some_and(|next| {
                let within = last.is_some_and(char::is_alphanumeric) && next != letter;
                !within && pairs.contains(&letter)
            }),
            '$' => pairs.contains(&letter),
            _ => false,
        };
        if counts {
            return true;
        }
        last = Some(letter);
    }
    // At its line's start a word can begin a heading, a quote, a list or a block of code.
    let begins = || {
        word.starts_with('>')
            || word.starts_with("~~~")
            || ["*", "+"].contains(&word)
            || (!word.is_empty() && word.bytes().all(|mark| mark == b'#'))
    };
    // A link shows its words, but `handlers[0](event)` is none.
    let called = word.split_once("](").is_some_and(|(label, target)| {
        label.contains('[') && !label.starts_with(['[', '(']) && !target.starts_with("http")
    });
    (first && begins()) || called
}

/// The field for another answer that OMP adds to a group of choices: `<group>__other`, with more
/// underscores where the form has a field of that name. Its title tells it from a field that only
/// goes by such a name, wherever it stands: names that are numbers come before all the others.
fn others(properties: &Map<String, Value>, required: &HashSet<&str>) -> Vec<(String, String)> {
    let is_other = |group: &str, name: &str, property: &Value| {
        let underscores = name
            .strip_prefix(group)
            .and_then(|rest| rest.strip_prefix("__other"));
        let title = property.get("title").and_then(Value::as_str);
        underscores.is_some_and(|rest| rest.bytes().all(|more| more == b'_'))
            && title.is_some_and(|title| title == OWN_ANSWER || title.ends_with(OTHER_ENDS))
            && !required.contains(name)
    };
    let groups = properties.iter().filter(|(_, property)| chooses(property));
    groups
        .filter_map(|(group, _)| {
            let mut fields = properties.iter();
            let (other, _) = fields.find(|(name, property)| is_other(group, name, property))?;
            Some((group.clone(), other.clone()))
        })
        .collect()
}

/// Whether a field is one choice or several among some.
fn chooses(property: &Value) -> bool {
    ["enum", "oneOf", "items"]
        .iter()
        .any(|choices| property.get(choices).is_some())
}

/// What one of OMP's requests asks for.
struct Asked<'a> {
    properties: &'a Map<String, Value>,
    required: HashSet<&'a str>,
    /// Each group of choices with its field for another answer.
    others: Vec<(String, String)>,
}

impl Asked<'_> {
    fn is_other(&self, key: &str) -> bool {
        self.others.iter().any(|(_, other)| other == key)
    }

    /// Its ask dialog, which only has questions.
    fn dialog(&self) -> bool {
        self.properties
            .values()
            .any(|property| property.get("title").and_then(Value::as_str) == Some(OWN_ANSWER))
    }

    fn single(&self) -> bool {
        self.properties
            .keys()
            .filter(|key| !self.is_other(key))
            .count()
            == 1
    }

    /// Whether every field is a question that wants an answer. A lone checkbox has its state, and
    /// of several texts each may be left empty.
    fn one_by_one(&self) -> bool {
        let single = self.single();
        let mut fields = (self.properties.iter()).filter(|(key, _)| !self.is_other(key));
        fields.all(|(_, property)| {
            let card = || property.as_object().is_some_and(is_card);
            chooses(property) || card() || (single && property.get("default").is_none())
        })
    }

    /// The questions one at a time, or the one field to write in.
    fn questions(&self, message: &str) -> Result<UiCall, &'static str> {
        let single = self.single();
        // One thing is asked as a message over one field, which has no title or that message for
        // one. The message is the question then: what the field goes by ("value") is no word to
        // read.
        let alone = single && !message.is_empty();
        let mut said = message.is_empty();
        let mut placeholder = None;
        let mut written = false;
        let mut questions = Vec::new();
        let mut fields = Vec::new();
        for (key, value) in self.properties {
            if self.is_other(key) {
                continue;
            }
            if key.is_empty() || key.len() > 256 {
                return Err("Invalid form property id.");
            }
            let property = value.as_object().ok_or("Invalid form property.")?;
            // What a dialog's one field holds may be nothing, a form's only where it says so.
            let required = key != "value" && self.required.contains(key.as_str());
            let option = |label: &str| UiQuestionOption {
                label: label.into(),
                description: String::new(),
            };
            let mut kind = property_kind(property)?;
            let (options, multi_select, allow_free_text) = match &mut kind {
                FieldKind::Text => (Vec::new(), false, true),
                FieldKind::Boolean => {
                    let mut options = vec![YES.1, NO.1];
                    // A card of its deck may be left without an answer.
                    if key != "value" && !required {
                        options.push(SKIP.1);
                    }
                    (options.into_iter().map(option).collect(), false, false)
                }
                FieldKind::Choices {
                    values,
                    options,
                    multiple,
                    other_key,
                } => {
                    *other_key = (self.others.iter())
                        .find(|(group, _)| group == key)
                        .map(|(_, other)| other.clone());
                    // A list (`<select>`) starts with its first entry by itself, which is no advice.
                    let by_itself = |default: &&Value| {
                        other_key.is_none()
                            && default.as_str() == values.first().map(String::as_str)
                    };
                    let default = property.get("default").filter(|one| !by_itself(one));
                    recommend(default, values, options);
                    let mut options = options.clone();
                    let none = options.iter().any(|one| says_none(&one.label));
                    // Several may all be left alone unless one is required: that is an answer too.
                    if *multiple && !required && !self.dialog() && !none {
                        options.push(option(NONE));
                    }
                    (options, *multiple, other_key.is_some())
                }
            };
            let words = |name: &str| {
                property
                    .get(name)
                    .and_then(Value::as_str)
                    .filter(|words| !words.trim().is_empty())
            };
            // A dialog without choices is one field for "Other (type your own)", other than nothing.
            let title = words("title")
                .filter(|title| !alone || (title != key && !key.ends_with("__other")));
            let asked = title.unwrap_or(if alone { message } else { key });
            said |= alone && asked == message;
            let short =
                |words: &str| words.chars().count() <= CHOICE_CHARS && !words.contains('\n');
            let mut header = String::new();
            let question = match words("description") {
                None => asked.to_owned(),
                // An ask dialog's short name for its question, where Claude's goes too.
                Some(name) if !options.is_empty() && allow_free_text && short(name) => {
                    name.clone_into(&mut header);
                    asked.to_owned()
                }
                // An input's example: OMP has no other place for it.
                Some(example) if single && kind == FieldKind::Text && short(example) => {
                    placeholder = (!required).then(|| example.to_owned());
                    if required {
                        format!("{asked}\n\nFor example: {example}")
                    } else {
                        asked.to_owned()
                    }
                }
                Some(more) => format!("{asked}\n\n{more}"),
            };
            questions.push(UiQuestion {
                id: key.clone(),
                header,
                question,
                options,
                multi_select,
                allow_free_text,
            });
            // The one field to write in, unless it has to have an answer: a question sees to that.
            written |= single && kind == FieldKind::Text && !required;
            fields.push(Field {
                key: key.clone(),
                kind,
            });
        }
        if questions.len() > MAX_QUESTIONS {
            return Err("Too many form questions.");
        }
        let prompt = if written {
            let question = questions.remove(0).question;
            UiPrompt::Input {
                message: if said {
                    question
                } else {
                    format!("{message}\n\n{question}")
                },
                placeholder,
            }
        } else {
            // Of several it says only how many they are.
            let counted = message == format!("Answer {} questions", questions.len());
            UiPrompt::Questions {
                message: if said || counted { UNTITLED } else { message }.to_owned(),
                questions,
            }
        };
        Ok(UiCall {
            prompt,
            context: None,
            response: Response::Form(fields),
        })
    }

    /// The whole form at once, as an MCP server's is shown. A group with a field for another
    /// answer gets one more choice, to say that the field has it, and a card of its deck its three:
    /// left alone, a checkbox would not tell a no from a card that was skipped. What a field has no
    /// room for is read above the form; with `bare` everything that is said of the fields is.
    fn fields(
        &self,
        message: &str,
        schema: &Map<String, Value>,
        bare: bool,
    ) -> Result<UiCall, String> {
        let mut schema = schema.clone();
        let mut cards = Vec::new();
        let mut others = Vec::new();
        let mut read = Vec::new();
        if let Some(properties) = schema.get_mut("properties").and_then(Value::as_object_mut) {
            for (key, property) in properties.iter_mut() {
                let Some(property) = property.as_object_mut() else {
                    continue;
                };
                if self.is_other(key) {
                    property.insert("title".into(), json!("Other answer"));
                    if bare {
                        property.remove("description");
                    }
                    continue;
                }
                let required = self.required.contains(key.as_str());
                if required && property.get("type").is_some_and(|kind| kind == "array") {
                    property.entry("minItems").or_insert_with(|| json!(1));
                }
                if key == "value" {
                    let title = || json!("Your answer");
                    property.entry("title").or_insert_with(title);
                }
                read.extend(tell(property, bare));
                if is_card(property) {
                    let sides = [YES, NO, SKIP];
                    let sides = sides[..if required { 2 } else { 3 }].iter();
                    let side =
                        |(value, word): &(&str, &str)| json!({"const": value, "title": word});
                    property.insert("oneOf".into(), sides.map(side).collect());
                    property.insert("type".into(), json!("string"));
                    cards.push(key.clone());
                }
            }
            for (group, other) in &self.others {
                let choices = properties.get_mut(group).and_then(Value::as_object_mut);
                let choices = choices.and_then(|group| {
                    let choices = if group.contains_key("items") {
                        group.get_mut("items")?.get_mut("anyOf")
                    } else {
                        group.get_mut("oneOf")
                    };
                    choices?.as_array_mut()
                });
                let Some(choices) = choices else { continue };
                let is_named = |choice: &Value| {
                    let title = choice.get("title").and_then(Value::as_str);
                    title.is_some_and(|title| title.eq_ignore_ascii_case(OTHER))
                };
                // One that the agent has itself goes back as its own, with the field beside it.
                if !choices.iter().any(is_named) {
                    choices.push(json!({"const": other, "title": OTHER}));
                    others.push((group.clone(), other.clone()));
                }
            }
            // Each field for another answer stands under its group, as in OMP's form: names that
            // are numbers came before every other.
            let mut given = std::mem::take(properties);
            for key in self.properties.keys().filter(|key| !self.is_other(key)) {
                let other = self.others.iter().find(|(group, _)| group == key);
                for key in std::iter::once(key).chain(other.map(|(_, other)| other)) {
                    if let Some(property) = given.remove(key) {
                        properties.insert(key.clone(), property);
                    }
                }
            }
        }
        let message = if message.is_empty() {
            UNTITLED
        } else {
            message
        };
        let (prompt, form) = crate::elicitation::form(message, None, &Value::Object(schema), None)?;
        Ok(UiCall {
            prompt,
            context: (!read.is_empty()).then(|| read.join("\n\n")),
            response: Response::Fields {
                form,
                others,
                cards,
            },
        })
    }
}

/// A card of its deck: a yes or no with nothing chosen for it. A checkbox always has its state.
fn is_card(property: &Map<String, Value>) -> bool {
    property.get("type").and_then(Value::as_str) == Some("boolean")
        && !property.contains_key("default")
}

/// What a field of a whole form has no room for, to be read above it: a long name, much said of it,
/// a long choice and what one means, each whole. The field keeps the beginning of a name. With
/// `bare` it keeps nothing that is said of it.
fn tell(property: &mut Map<String, Value>, bare: bool) -> Option<String> {
    let short = |name: &str| {
        let kept: String = name.chars().take(CHOICE_CHARS - 1).collect();
        json!(format!("{}…", kept.trim_end()))
    };
    let words = |from: &Map<String, Value>, name: &str| {
        let words = from.get(name).and_then(Value::as_str);
        words
            .filter(|words| !words.trim().is_empty())
            .map(str::to_owned)
    };
    let title = words(property, "title").unwrap_or_default();
    let mut told = Vec::new();
    if let Some(more) = words(property, "description").filter(|more| bare || !escaped_fits(more)) {
        told.push(readable(&more));
        property.remove("description");
    }
    let list = if property.contains_key("items") {
        property.get_mut("items").and_then(Value::as_object_mut)
    } else {
        Some(&mut *property)
    };
    let mut choices = Vec::new();
    if let Some(list) = list {
        // A plain list of values has no names to shorten: the values stand for them.
        if let Some(values) = list.get("enum").cloned() {
            list.entry("enumNames").or_insert(values);
        }
        let key = ["enumNames", "oneOf", "anyOf"]
            .into_iter()
            .find(|key| list.contains_key(*key));
        let named_ones = key
            .and_then(|key| list.get_mut(key))
            .and_then(Value::as_array_mut);
        for one in named_ones.into_iter().flatten() {
            let more = one.as_object().and_then(|one| words(one, "description"));
            let name = match one.as_object() {
                Some(one) => words(one, "title").or_else(|| words(one, "const")),
                None => one.as_str().map(str::to_owned),
            };
            let Some(name) = name else { continue };
            if named(&name) && more.is_none() {
                continue;
            }
            let line = more.map_or_else(|| name.clone(), |more| format!("{name}: {more}"));
            choices.push(literal(&format!("- {}", line.replace('\n', " "))));
            if !named(&name) {
                match one.as_object_mut() {
                    Some(one) => one.insert("title".into(), short(&name)),
                    None => Some(std::mem::replace(one, short(&name))),
                };
            }
        }
    }
    if !choices.is_empty() {
        told.push(choices.join("\n"));
    }
    if !named(&title) {
        property.insert("title".into(), short(&title));
    } else if told.is_empty() {
        return None;
    }
    told.insert(0, readable(&title));
    Some(told.join("\n\n"))
}

const OTHER: &str = "Other";

/// "Other" among the choices is Ghost's own. What is written beside it is the answer, and where
/// nothing is, that word. Words count before the one choice that was made, as OMP takes them: the
/// form leaves none once another choice is, and what an agent chose for a start is nobody's answer.
fn with_other(content: &mut Map<String, Value>, group: &str, other: &str) {
    let written = content.contains_key(other);
    let chosen = match content.get_mut(group) {
        Some(Value::String(value)) => {
            let own = value == other;
            if own || written {
                content.remove(group);
            }
            own
        }
        Some(Value::Array(values)) => {
            let all = values.len();
            values.retain(|value| value != other);
            values.len() < all
        }
        _ => false,
    };
    if chosen && !written {
        content.insert(other.to_owned(), json!(OTHER));
    }
}

/// Whether a choice says that none of the others is meant, by all that it says: "none-ls" is one
/// like any other. The window knows it by the same words (`questions.ts`).
fn says_none(label: &str) -> bool {
    const MORE: [&str; 7] = [
        "",
        " at all",
        " for now",
        " of these",
        " of those",
        " of them",
        " of the above",
    ];
    let label = label.trim().to_lowercase();
    let label = label.strip_suffix(" (recommended)").unwrap_or(&label);
    let label = label.strip_suffix('.').unwrap_or(label);
    let more = ["none", "neither"]
        .iter()
        .find_map(|none| label.strip_prefix(none));
    more.is_some_and(|more| MORE.contains(&more))
}

/// What the agent chose for a start is what it recommends, and says so as Claude's choices do.
fn recommend(default: Option<&Value>, values: &[String], options: &mut [UiQuestionOption]) {
    const MARK: &str = " (Recommended)";
    let chosen = |value: &String| match default {
        Some(Value::String(one)) => one == value,
        Some(Value::Array(several)) => several.iter().any(|one| one == value),
        _ => false,
    };
    for (value, option) in values.iter().zip(options) {
        let label = &mut option.label;
        if chosen(value)
            && !label.to_lowercase().contains("(recommended)")
            && label.chars().count() + MARK.len() <= CHOICE_CHARS
        {
            label.push_str(MARK);
        }
    }
}

fn property_kind(property: &Map<String, Value>) -> Result<FieldKind, &'static str> {
    if property.keys().any(|key| {
        ![
            "type",
            "title",
            "description",
            "default",
            "enum",
            "enumNames",
            "oneOf",
            "items",
        ]
        .contains(&key.as_str())
    }) {
        return Err("Unsupported form constraint; no answer was submitted.");
    }
    match property.get("type").and_then(Value::as_str) {
        Some("boolean")
            if property
                .keys()
                .all(|key| ["type", "title", "description", "default"].contains(&key.as_str())) =>
        {
            Ok(FieldKind::Boolean)
        }
        Some("string") if !property.contains_key("items") => {
            if property.contains_key("enumNames") && !property.contains_key("enum") {
                return Err("enumNames requires enum values.");
            }
            if property.contains_key("enum") || property.contains_key("oneOf") {
                let (values, options) = choices(property)?;
                Ok(FieldKind::Choices {
                    values,
                    options,
                    multiple: false,
                    other_key: None,
                })
            } else {
                Ok(FieldKind::Text)
            }
        }
        Some("array") if !property.contains_key("enum") && !property.contains_key("oneOf") => {
            let items = property
                .get("items")
                .and_then(Value::as_object)
                .ok_or("Array form choices are missing.")?;
            if items
                .keys()
                .any(|key| !["type", "enum", "anyOf"].contains(&key.as_str()))
                || items.get("type").is_some_and(|value| value != "string")
            {
                return Err("Unsupported array item constraints.");
            }
            let (values, options) = choices(items)?;
            Ok(FieldKind::Choices {
                values,
                options,
                multiple: true,
                other_key: None,
            })
        }
        _ => Err("Unsupported form field type; no answer was submitted."),
    }
}

fn choices(
    property: &Map<String, Value>,
) -> Result<(Vec<String>, Vec<UiQuestionOption>), &'static str> {
    if property.contains_key("enum")
        && (property.contains_key("oneOf") || property.contains_key("anyOf"))
    {
        return Err("Ambiguous form choices.");
    }
    let values: Vec<String> =
        if let Some(values) = property.get("enum").and_then(Value::as_array) {
            values
                .iter()
                .map(|value| value.as_str().map(str::to_owned))
                .collect::<Option<_>>()
        } else {
            property
                .get("oneOf")
                .or_else(|| property.get("anyOf"))
                .and_then(Value::as_array)
                .and_then(|values| {
                    values
                        .iter()
                        .map(|value| {
                            let value = value.as_object()?;
                            if value.keys().any(|key| {
                                !["const", "title", "description"].contains(&key.as_str())
                            }) {
                                return None;
                            }
                            value
                                .get("const")
                                .and_then(Value::as_str)
                                .map(str::to_owned)
                        })
                        .collect::<Option<_>>()
                })
        }
        .ok_or("Unsupported form choice schema.")?;
    let unique: HashSet<&str> = values.iter().map(String::as_str).collect();
    if values.is_empty() || values.len() > MAX_OPTIONS || unique.len() != values.len() {
        return Err("Invalid or duplicate form choices.");
    }
    let options = if let Some(names) = property.get("enumNames") {
        if !property.contains_key("enum") {
            return Err("enumNames requires enum values.");
        }
        let names = names.as_array().ok_or("Invalid choice labels.")?;
        if names.len() != values.len() {
            return Err("Choice labels do not match their values.");
        }
        names
            .iter()
            .map(|name| {
                Some(UiQuestionOption {
                    label: name.as_str()?.into(),
                    description: String::new(),
                })
            })
            .collect::<Option<Vec<_>>>()
            .ok_or("Invalid choice labels.")?
    } else if let Some(rows) = property
        .get("oneOf")
        .or_else(|| property.get("anyOf"))
        .and_then(Value::as_array)
    {
        rows.iter()
            .zip(&values)
            .map(|(row, value)| {
                let label = match row.get("title") {
                    None => Some(value.as_str()),
                    Some(title) => title.as_str(),
                }?;
                let description = match row.get("description") {
                    None => Some(""),
                    Some(text) => text.as_str(),
                }?;
                Some(UiQuestionOption {
                    label: label.into(),
                    description: description.into(),
                })
            })
            .collect::<Option<Vec<_>>>()
            .ok_or("Invalid choice labels.")?
    } else {
        values
            .iter()
            .map(|value| UiQuestionOption {
                label: value.clone(),
                description: String::new(),
            })
            .collect()
    };
    if options.iter().any(|option| option.label.is_empty()) {
        return Err("Empty choice label.");
    }
    Ok((values, options))
}
