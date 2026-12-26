//! Deferred Cursor callbacks and OMP's form elicitation (18.12.6 and later). These are user input,
//! never permissions: Full auto cannot answer them. Unsupported schemas fail explicitly.

use std::collections::HashSet;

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
    /// Full vendor plan text, rendered as transcript deltas before the approval card so the
    /// card's normal size limit cannot turn approval into approval of an unseen truncated plan.
    pub context: Option<String>,
    response: Response,
}

#[derive(Debug, Clone, PartialEq)]
enum Response {
    CursorQuestions(Vec<(String, Vec<String>)>),
    CursorPlan,
    Form(Vec<Field>),
    /// A form shown whole, and its groups of choices with their field for another answer.
    Fields {
        form: Elicitation,
        others: Vec<(String, String)>,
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
                                json!(
                                    answer
                                        .selected
                                        .iter()
                                        .map(|index| &values[*index as usize])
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
            (Response::Fields { form, others }, _, answer) => {
                let mut result = form.result(Some(answer))?;
                if let Some(content) = result.get_mut("content").and_then(Value::as_object_mut) {
                    for (group, other) in others {
                        with_other(content, group, other);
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

fn fits_display(prompt: &UiPrompt) -> bool {
    let named = |text: &str| text.chars().count() <= CHOICE_CHARS;
    let escaped_fits =
        |text: &str| serde_json::to_string(text).is_ok_and(|value| value.len() <= 2048);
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
                        && named(&question.header)
                        && question
                            .options
                            .iter()
                            .all(|option| named(&option.label) && escaped_fits(&option.description))
                })
        }
        // The rest of a form is held to its size as it is read.
        UiPrompt::Form { message, .. } => escaped_fits(message),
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
/// Over questions that nothing else is said of.
const UNTITLED: &str = "Oh My Pi needs your input";
const TOO_LONG: &str = "This dialog exceeds the display limits; no answer was submitted.";

/// How one of its requests is shown, under these words.
type Card<'a> = &'a dyn Fn(&str) -> Result<UiCall, String>;

/// OMP asks in three ways (`acp-agent.ts`): a dialog of an extension or a plan's approval is one
/// field called `value` under its words; its ask dialog has a field for each question, and one for
/// another answer; and the form its `ask` tool sends since 19.0 has one for every control.
///
/// What asks to be chosen goes one question at a time, as Claude's does. A form with fields of
/// other kinds, or with some that may be left out, is shown whole.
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
    let schema = params
        .get("requestedSchema")
        .and_then(Value::as_object)
        .ok_or("Form schema is missing.")?;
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
    let fields = |over: &str| asked.fields(over, schema);
    let cards: &[Card] = if asked.dialog() {
        &[&questions]
    } else if asked.one_by_one() {
        &[&questions, &fields]
    } else {
        &[&fields]
    };
    let mut refused = TOO_LONG.to_owned();
    for card in cards {
        let whole = (message, None);
        let above = aside.clone().map(|(over, context)| (over, Some(context)));
        for (over, context) in std::iter::once(whole).chain(above) {
            match card(over) {
                Ok(call) if fits_display(&call.prompt) => return Ok(UiCall { context, ..call }),
                Ok(_) => TOO_LONG.clone_into(&mut refused),
                Err(error) => refused = error,
            }
        }
    }
    Err(refused)
}

/// The words over a form as a message of the chat. OMP writes them as plain text: a paragraph is
/// a line, a list has its marks, and other blocks of several lines (a diff, a table, a draft) keep
/// theirs.
fn readable(message: &str) -> String {
    let marked = |line: &str| {
        let line = line.trim_start_matches(|first: char| first.is_ascii_digit());
        line.starts_with("- ") || line.starts_with(". ")
    };
    message
        .split("\n\n")
        .map(|block| {
            if block.lines().count() < 2 || block.lines().all(marked) {
                return block.to_owned();
            }
            let mut fence = "```".to_owned();
            while block.contains(&fence) {
                fence.push('`');
            }
            format!("{fence}\n{block}\n{fence}")
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The field for another answer that OMP puts after a group of choices: `<group>__other`, with more
/// underscores where the form has a field of that name.
fn others(properties: &Map<String, Value>, required: &HashSet<&str>) -> Vec<(String, String)> {
    let next = properties.keys().skip(1);
    properties
        .iter()
        .zip(next)
        .filter(|((group, property), other)| {
            chooses(property)
                && !required.contains(other.as_str())
                && other
                    .strip_prefix(group.as_str())
                    .and_then(|rest| rest.strip_prefix("__other"))
                    .is_some_and(|rest| rest.bytes().all(|more| more == b'_'))
        })
        .map(|((group, _), other)| (group.clone(), other.clone()))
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

    /// Whether every field is a question that wants an answer. Several choices may all be left
    /// alone unless one is required, a lone checkbox has its state, and of several texts each may
    /// be left empty.
    fn one_by_one(&self) -> bool {
        let single = self.single();
        self.properties
            .iter()
            .filter(|(key, _)| !self.is_other(key))
            .all(
                |(key, property)| match property.get("type").and_then(Value::as_str) {
                    Some("array") => self.required.contains(key.as_str()),
                    Some("string") if chooses(property) => true,
                    _ => property.get("default").is_none() && (single || is_card(property)),
                },
            )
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
            let mut kind = property_kind(property)?;
            let (options, multi_select, allow_free_text) = match &mut kind {
                FieldKind::Text => (Vec::new(), false, true),
                FieldKind::Boolean => {
                    let mut options = vec!["Yes", "No"];
                    // A card of its deck may be left without an answer.
                    if key != "value" && !self.required.contains(key.as_str()) {
                        options.push("Skip");
                    }
                    let option = |label: &str| UiQuestionOption {
                        label: label.into(),
                        description: String::new(),
                    };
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
                    recommend(property.get("default"), values, options);
                    (options.clone(), *multiple, other_key.is_some())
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
                    placeholder = Some(example.to_owned());
                    asked.to_owned()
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
            fields.push(Field {
                key: key.clone(),
                kind,
            });
        }
        if questions.len() > MAX_QUESTIONS {
            return Err("Too many form questions.");
        }
        let prompt = if fields.len() == 1 && fields[0].kind == FieldKind::Text {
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
    /// answer gets one more choice, to say that the field has it.
    fn fields(&self, message: &str, schema: &Map<String, Value>) -> Result<UiCall, String> {
        let mut schema = schema.clone();
        if let Some(properties) = schema.get_mut("properties").and_then(Value::as_object_mut) {
            for (group, other) in &self.others {
                let choices = properties
                    .get_mut(group)
                    .and_then(|group| {
                        if group.get("items").is_some() {
                            group["items"].get_mut("anyOf")
                        } else {
                            group.get_mut("oneOf")
                        }
                    })
                    .and_then(Value::as_array_mut);
                let Some(choices) = choices else { continue };
                let named = |choice: &Value| {
                    let title = choice.get("title").and_then(Value::as_str);
                    title.is_some_and(|title| title.eq_ignore_ascii_case(OTHER))
                };
                if !choices.iter().any(named) {
                    choices.push(json!({"const": other, "title": OTHER}));
                }
                properties[other]["title"] = json!("Other answer");
            }
            if let Some(value) = properties.get_mut("value").and_then(Value::as_object_mut) {
                value.entry("title").or_insert_with(|| json!("Your answer"));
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
            context: None,
            response: Response::Fields {
                form,
                others: self.others.clone(),
            },
        })
    }
}

/// A card of its deck: a yes or no that may be skipped, with nothing chosen for it.
fn is_card(property: &Value) -> bool {
    property.get("type").and_then(Value::as_str) == Some("boolean")
}

const OTHER: &str = "Other";

/// "Other" among the choices is Ghost's own. What is written beside it is the answer, and where
/// nothing is, that word.
fn with_other(content: &mut Map<String, Value>, group: &str, other: &str) {
    let chosen = match content.get_mut(group) {
        Some(Value::String(value)) if value == other => {
            content.remove(group);
            true
        }
        Some(Value::Array(values)) => {
            let all = values.len();
            values.retain(|value| value != other);
            values.len() < all
        }
        _ => false,
    };
    if chosen {
        content.entry(other).or_insert_with(|| json!(OTHER));
    }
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
