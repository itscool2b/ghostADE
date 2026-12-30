//! What an agent asks, put to the program's own person: a permission as the protocol asks for one,
//! a question as a form. Only a link that may answer gets here; for any other the person answers in
//! Ghost.

use ghost_drivers::jsonrpc::RpcError;
use ghost_protocol::{
    PermissionOptionKind, PermissionRequest, UiAnswer, UiPrompt, UiQuestion, UiQuestionAnswer,
    UiRequest,
    forms::{UiField, UiFieldKind, UiFieldValue, UiTextFormat, UiValue, check_form},
};
use serde_json::{Map, Value, json};

use super::updates::{contents, locations};
use crate::render::Waiting;

/// Something an agent waits on.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Request {
    Permission(PermissionRequest),
    Question(UiRequest),
}

impl From<Waiting> for Request {
    fn from(waiting: Waiting) -> Self {
        match waiting {
            Waiting::Permission(request) => Self::Permission(request),
            Waiting::Question(request) => Self::Question(request),
        }
    }
}

impl Request {
    pub(super) fn id(&self) -> &str {
        match self {
            Self::Permission(request) => &request.request_id,
            Self::Question(request) => &request.request_id,
        }
    }

    /// What it is about, for somebody who has to answer it elsewhere.
    pub(super) fn words(&self) -> String {
        match self {
            Self::Permission(request) => request.title.clone(),
            Self::Question(request) => crate::render::question(&request.prompt),
        }
    }

    /// The question as the program is asked it: a method and its params. None where the protocol
    /// or this program cannot ask it. `forms`: the program shows forms.
    pub(super) fn put(
        &self,
        chat: &str,
        folder: &str,
        forms: bool,
    ) -> Option<(&'static str, Value)> {
        match self {
            Self::Permission(request) => Some((
                "session/request_permission",
                permission(chat, folder, request)?,
            )),
            Self::Question(request) if forms => {
                let (message, properties, required) = form(&request.prompt)?;
                Some((
                    "elicitation/create",
                    json!({
                        "sessionId": chat,
                        "mode": "form",
                        "message": message,
                        "requestedSchema": {
                            "type": "object",
                            "properties": properties,
                            "required": required,
                        },
                    }),
                ))
            }
            Self::Question(_) => None,
        }
    }

    /// What the program's person said.
    pub(super) fn read(&self, result: Result<Value, RpcError>) -> Said {
        // A program that cannot show it, or fell over: it still waits, in Ghost.
        let Ok(result) = result else {
            return Said::Nothing;
        };
        match self {
            Self::Permission(request) => match result["outcome"]["outcome"].as_str() {
                Some("cancelled") => Said::No,
                Some("selected") => {
                    let chosen = result["outcome"]["optionId"].as_str();
                    // Only what it was offered is an answer; anything else allows nothing.
                    offered(request)
                        .map(|option| option.option_id.as_str())
                        .find(|id| Some(*id) == chosen)
                        .map_or(Said::Nothing, |id| Said::Allow(id.to_owned()))
                }
                _ => Said::Nothing,
            },
            Self::Question(request) => match result["action"].as_str() {
                Some("accept") => {
                    answer(&request.prompt, &result["content"]).map_or(Said::Nothing, Said::Answer)
                }
                Some("decline" | "cancel") => Said::No,
                _ => Said::Nothing,
            },
        }
    }
}

#[derive(Debug, PartialEq)]
pub(super) enum Said {
    /// This option of the permission.
    Allow(String),
    Answer(UiAnswer),
    /// Declined, or closed without an answer.
    No,
    /// Nothing that answers it.
    Nothing,
}

/// The options the protocol has a kind for. A program may choose by the kind alone, so one of
/// another kind is left out and never passed off as one of these.
fn offered(request: &PermissionRequest) -> impl Iterator<Item = &ghost_protocol::PermissionOption> {
    request
        .options
        .iter()
        .filter(|option| option.kind != PermissionOptionKind::Other)
}

fn permission(chat: &str, folder: &str, request: &PermissionRequest) -> Option<Value> {
    let options: Vec<Value> = offered(request)
        .map(|option| {
            json!({ "optionId": option.option_id, "name": option.label, "kind": option.kind })
        })
        .collect();
    if options.is_empty() {
        return None;
    }
    let mut call = json!({
        // One of its own where the agent's request is about no step the program was told of.
        "toolCallId": (request.tool_call_id.as_ref()).unwrap_or(&request.request_id),
        "title": request.title,
        "status": "pending",
    });
    if let Some(kind) = request.kind {
        call["kind"] = json!(kind);
    }
    if let Some(input) = &request.raw_input {
        call["rawInput"] = input.clone();
    }
    // What the step showed before is not taken away by a request that shows nothing.
    if !request.content.is_empty() {
        call["content"] = json!(contents(&request.content, folder));
    }
    if !request.locations.is_empty() {
        call["locations"] = json!(locations(&request.locations, folder));
    }
    Some(json!({ "sessionId": chat, "toolCall": call, "options": options }))
}

const ANSWER: &str = "answer";

type Form = (String, Map<String, Value>, Vec<String>);

/// A question as a form: what is asked, its fields and which of them must be filled in.
fn form(prompt: &UiPrompt) -> Option<Form> {
    let mut fields = Map::new();
    let mut required = Vec::new();
    let message = match prompt {
        UiPrompt::Confirm { message } => {
            // Two words to choose from, not a box to tick: one that was never touched says no.
            fields.insert(
                ANSWER.into(),
                json!({ "type": "string", "enum": ["Yes", "No"] }),
            );
            required.push(ANSWER.into());
            message.clone()
        }
        UiPrompt::Select { message, options } => {
            fields.insert(
                ANSWER.into(),
                json!({ "type": "string", "oneOf": numbered(options.iter().map(|one| (one.as_str(), ""))) }),
            );
            required.push(ANSWER.into());
            message.clone()
        }
        UiPrompt::Input {
            message,
            placeholder,
        } => {
            let mut field = json!({ "type": "string" });
            if let Some(hint) = placeholder {
                field["description"] = json!(hint);
            }
            fields.insert(ANSWER.into(), field);
            required.push(ANSWER.into());
            message.clone()
        }
        UiPrompt::Questions { message, questions } => {
            for (index, question) in questions.iter().enumerate() {
                asked(&mut fields, index, question);
            }
            message.clone()
        }
        UiPrompt::Form {
            message,
            source,
            fields: asked,
        } => {
            for field in asked {
                fields.insert(field.id.clone(), property(field));
                if field.required {
                    required.push(field.id.clone());
                }
            }
            match source {
                Some(source) => format!("{source} asks: {message}"),
                None => message.clone(),
            }
        }
        // A page to open is its person's own, and a remark asks nothing.
        UiPrompt::Link { .. } | UiPrompt::Notify { .. } => return None,
    };
    Some((message, fields, required))
}

/// Choices by their number, so that two of one name are still two.
fn numbered<'a>(choices: impl Iterator<Item = (&'a str, &'a str)>) -> Vec<Value> {
    choices
        .enumerate()
        .map(|(index, (label, description))| {
            let title = if description.is_empty() {
                label.to_owned()
            } else {
                format!("{label}: {description}")
            };
            json!({ "const": index.to_string(), "title": title })
        })
        .collect()
}

/// One question of several: what there is to choose from, and room for words of one's own.
fn asked(fields: &mut Map<String, Value>, index: usize, question: &UiQuestion) {
    let choices = numbered(
        (question.options.iter()).map(|one| (one.label.as_str(), one.description.as_str())),
    );
    let mut field = if choices.is_empty() {
        json!({ "type": "string" })
    } else if question.multi_select {
        json!({ "type": "array", "items": { "anyOf": choices } })
    } else {
        json!({ "type": "string", "oneOf": choices })
    };
    field["title"] = json!(question.question);
    if !question.header.is_empty() {
        field["description"] = json!(question.header);
    }
    fields.insert(chosen_in(index), field);
    if question.allow_free_text && !question.options.is_empty() {
        fields.insert(
            written_in(index),
            json!({ "type": "string", "title": "Or in your own words" }),
        );
    }
}

fn chosen_in(index: usize) -> String {
    format!("question_{}", index + 1)
}

fn written_in(index: usize) -> String {
    format!("question_{}_words", index + 1)
}

fn property(field: &UiField) -> Value {
    let mut property = match &field.kind {
        UiFieldKind::Text {
            format,
            min_length,
            max_length,
            default,
        } => json!({
            "type": "string",
            "format": format.map(|format| match format {
                UiTextFormat::Email => "email",
                UiTextFormat::Uri => "uri",
                UiTextFormat::Date => "date",
                UiTextFormat::DateTime => "date-time",
            }),
            "minLength": min_length,
            "maxLength": max_length,
            "default": default,
        }),
        UiFieldKind::Number {
            integer,
            minimum,
            maximum,
            default,
        } => {
            // A whole number is written as one: `1.0` is none to every reader.
            let written = |number: &Option<f64>| {
                number.map(|number| {
                    if *integer {
                        json!(number as i64)
                    } else {
                        json!(number)
                    }
                })
            };
            json!({
                "type": if *integer { "integer" } else { "number" },
                "minimum": written(minimum),
                "maximum": written(maximum),
                "default": written(default),
            })
        }
        UiFieldKind::Boolean { default } => json!({ "type": "boolean", "default": default }),
        UiFieldKind::Choice {
            options,
            multiple: false,
            default,
            ..
        } => json!({
            "type": "string",
            "oneOf": numbered(options.iter().map(|one| (one.as_str(), ""))),
            "default": default.first().map(u32::to_string),
        }),
        UiFieldKind::Choice {
            options,
            min_items,
            max_items,
            default,
            ..
        } => {
            let default: Vec<String> = default.iter().map(u32::to_string).collect();
            json!({
                "type": "array",
                "items": { "anyOf": numbered(options.iter().map(|one| (one.as_str(), ""))) },
                "minItems": min_items,
                "maxItems": max_items,
                "default": (!default.is_empty()).then_some(default),
            })
        }
    };
    property["title"] = json!(field.label);
    property["description"] = json!(field.description);
    if let Some(property) = property.as_object_mut() {
        property.retain(|_, value| !value.is_null());
    }
    property
}

/// The number of a choice, one of `count`.
fn index(value: &Value, count: usize) -> Option<u32> {
    let index: u32 = value.as_str()?.parse().ok()?;
    ((index as usize) < count).then_some(index)
}

fn indices(value: &Value, count: usize) -> Option<Vec<u32>> {
    let mut chosen: Vec<u32> = value
        .as_array()?
        .iter()
        .map(|value| index(value, count))
        .collect::<Option<_>>()?;
    chosen.sort_unstable();
    chosen.dedup();
    Some(chosen)
}

/// The answer a filled in form comes to, when it is one: a program may send anything.
fn answer(prompt: &UiPrompt, content: &Value) -> Option<UiAnswer> {
    let given = &content[ANSWER];
    match prompt {
        UiPrompt::Confirm { .. } => match given.as_str()? {
            "Yes" => Some(UiAnswer::Confirm { yes: true }),
            "No" => Some(UiAnswer::Confirm { yes: false }),
            _ => None,
        },
        UiPrompt::Select { options, .. } => {
            index(given, options.len()).map(|index| UiAnswer::Select { index })
        }
        UiPrompt::Input { .. } => given
            .as_str()
            .map(|text| UiAnswer::Input { text: text.into() }),
        UiPrompt::Questions { questions, .. } => {
            let answers = questions
                .iter()
                .enumerate()
                .map(|(at, question)| {
                    let given = &content[chosen_in(at)];
                    let count = question.options.len();
                    let own = if count == 0 {
                        given
                    } else {
                        &content[written_in(at)]
                    };
                    let text = (own.as_str().map(str::trim))
                        .filter(|text| !text.is_empty() && question.allow_free_text);
                    let selected = match given {
                        Value::Null => Vec::new(),
                        _ if count == 0 => Vec::new(),
                        given if question.multi_select => indices(given, count)?,
                        // Their own words stand in for a choice, not beside one.
                        _ if text.is_some() => Vec::new(),
                        given => vec![index(given, count)?],
                    };
                    // Half an answer is none: the agent would go on with a gap it cannot see.
                    (!selected.is_empty() || text.is_some()).then(|| UiQuestionAnswer {
                        question_id: question.id.clone(),
                        selected,
                        text: text.map(str::to_owned),
                    })
                })
                .collect::<Option<Vec<_>>>()?;
            Some(UiAnswer::Questions { answers })
        }
        UiPrompt::Form { fields, .. } => {
            let mut values = Vec::new();
            for field in fields {
                let given = &content[&field.id];
                if given.is_null() {
                    continue;
                }
                let value = match &field.kind {
                    UiFieldKind::Text { .. } => UiValue::Text {
                        text: given.as_str()?.to_owned(),
                    },
                    UiFieldKind::Number { .. } => UiValue::Number {
                        number: given.as_f64()?,
                    },
                    UiFieldKind::Boolean { .. } => UiValue::Boolean {
                        value: given.as_bool()?,
                    },
                    UiFieldKind::Choice {
                        options, multiple, ..
                    } => UiValue::Choices {
                        selected: if *multiple {
                            indices(given, options.len())?
                        } else {
                            vec![index(given, options.len())?]
                        },
                    },
                };
                values.push(UiFieldValue {
                    id: field.id.clone(),
                    value,
                });
            }
            check_form(fields, true, &values).ok()?;
            Some(UiAnswer::Form {
                accept: true,
                values,
            })
        }
        UiPrompt::Link { .. } | UiPrompt::Notify { .. } => None,
    }
}

#[cfg(test)]
mod tests {
    use agent_client_protocol_schema::v1 as acp;
    use ghost_protocol::{PermissionOption, ToolContent, ToolKind, UiQuestionOption};

    use super::super::tests::whole;
    use super::*;

    fn wants(options: &[(&str, PermissionOptionKind)]) -> PermissionRequest {
        PermissionRequest {
            request_id: "r1".into(),
            tool_call_id: None,
            title: "Run npm test".into(),
            kind: Some(ToolKind::Execute),
            raw_input: Some(json!({ "command": "npm test" })),
            content: vec![],
            locations: vec![],
            options: options
                .iter()
                .map(|(id, kind)| PermissionOption {
                    option_id: (*id).into(),
                    label: id.to_uppercase(),
                    kind: *kind,
                })
                .collect(),
            truncated: None,
        }
    }

    fn asks(prompt: UiPrompt) -> Request {
        Request::Question(UiRequest {
            request_id: "q1".into(),
            prompt,
        })
    }

    #[test]
    fn a_permission_is_put_with_the_options_the_protocol_knows() {
        use PermissionOptionKind::{AllowAlways, AllowOnce, Other, RejectOnce};
        let mut request = wants(&[
            ("yes", AllowOnce),
            ("always", AllowAlways),
            ("until-friday", Other),
            ("no", RejectOnce),
        ]);
        let ask = Request::Permission(request.clone());
        let (method, params) = ask.put("c1", "/web", false).expect("asked");
        assert_eq!(method, "session/request_permission");
        whole::<acp::RequestPermissionRequest>(&params);
        assert_eq!(
            params["toolCall"]["toolCallId"], "r1",
            "it is about no step"
        );
        assert!(
            params["toolCall"]["content"].is_null(),
            "what a step showed stays"
        );
        let ids: Vec<&Value> = (params["options"].as_array().expect("options").iter())
            .map(|option| &option["optionId"])
            .collect();
        assert_eq!(ids, ["yes", "always", "no"]);

        // One the program was not offered is no answer, though the agent would take it.
        let selected =
            |id: &str| Ok(json!({ "outcome": { "outcome": "selected", "optionId": id } }));
        assert_eq!(ask.read(selected("always")), Said::Allow("always".into()));
        assert_eq!(ask.read(selected("until-friday")), Said::Nothing);
        for result in [
            json!({ "outcome": { "outcome": "selected" } }),
            json!({ "outcome": { "outcome": "selected", "optionId": 0 } }),
            json!({ "outcome": "selected", "optionId": "yes" }),
            json!([]),
            Value::Null,
        ] {
            assert_eq!(ask.read(Ok(result.clone())), Said::Nothing, "{result}");
        }
        assert_eq!(
            ask.read(Err(super::super::wire::error(-32603, "No window."))),
            Said::Nothing
        );
        assert_eq!(
            ask.read(Ok(json!({ "outcome": { "outcome": "cancelled" } }))),
            Said::No
        );

        // With a step and what it shows.
        request.tool_call_id = Some("t1".into());
        request.content = vec![ToolContent::Text {
            text: "Two files".into(),
            truncated: None,
        }];
        let (_, params) = Request::Permission(request)
            .put("c1", "/web", false)
            .expect("asked");
        whole::<acp::RequestPermissionRequest>(&params);
        assert_eq!(params["toolCall"]["toolCallId"], "t1");
        assert_eq!(
            params["toolCall"]["content"][0]["content"]["text"],
            "Two files"
        );

        // Nothing the protocol has a word for: it is answered in Ghost.
        let ask = Request::Permission(wants(&[("until-friday", Other)]));
        assert_eq!(ask.put("c1", "/web", true), None);
    }

    fn question(
        id: &str,
        options: &[&str],
        multi_select: bool,
        allow_free_text: bool,
    ) -> UiQuestion {
        UiQuestion {
            id: id.into(),
            header: String::new(),
            question: format!("{id}?"),
            options: options
                .iter()
                .map(|label| UiQuestionOption {
                    label: (*label).into(),
                    description: String::new(),
                })
                .collect(),
            multi_select,
            allow_free_text,
        }
    }

    fn field(id: &str, required: bool, kind: UiFieldKind) -> UiField {
        UiField {
            id: id.into(),
            label: id.to_uppercase(),
            description: Some(format!("The {id}")),
            required,
            kind,
        }
    }

    /// Puts `prompt` as a form, which the protocol's schema has to take whole.
    fn put(prompt: &UiPrompt) -> Value {
        let (method, params) = asks(prompt.clone())
            .put("c1", "/web", true)
            .expect("a form");
        assert_eq!(method, "elicitation/create");
        whole::<acp::CreateElicitationRequest>(&params);
        params["requestedSchema"].clone()
    }

    fn said(prompt: &UiPrompt, content: Value) -> Said {
        asks(prompt.clone()).read(Ok(json!({ "action": "accept", "content": content })))
    }

    #[test]
    fn short_questions_are_forms_of_one_field() {
        let confirm = UiPrompt::Confirm {
            message: "Go on?".into(),
        };
        let schema = put(&confirm);
        assert_eq!(schema["required"], json!(["answer"]));
        for (given, answer) in [
            (
                json!({ "answer": "Yes" }),
                Said::Answer(UiAnswer::Confirm { yes: true }),
            ),
            (
                json!({ "answer": "No" }),
                Said::Answer(UiAnswer::Confirm { yes: false }),
            ),
            // Neither a tick nor another word is a yes.
            (json!({ "answer": true }), Said::Nothing),
            (json!({ "answer": "yes please" }), Said::Nothing),
            (json!({}), Said::Nothing),
            (Value::Null, Said::Nothing),
        ] {
            assert_eq!(said(&confirm, given.clone()), answer, "{given}");
        }

        let select = UiPrompt::Select {
            message: "Which?".into(),
            options: vec!["Same".into(), "Same".into()],
        };
        let schema = put(&select);
        assert_eq!(
            schema["properties"]["answer"]["oneOf"],
            json!([{ "const": "0", "title": "Same" }, { "const": "1", "title": "Same" }])
        );
        for (given, answer) in [
            (json!("1"), Said::Answer(UiAnswer::Select { index: 1 })),
            (json!("2"), Said::Nothing),
            (json!("-1"), Said::Nothing),
            (json!(1), Said::Nothing),
            (json!("Same"), Said::Nothing),
        ] {
            assert_eq!(said(&select, json!({ "answer": given })), answer, "{given}");
        }

        let input = UiPrompt::Input {
            message: "Name it.".into(),
            placeholder: Some("A name".into()),
        };
        assert_eq!(put(&input)["properties"]["answer"]["description"], "A name");
        let named = UiAnswer::Input { text: "Web".into() };
        assert_eq!(
            said(&input, json!({ "answer": "Web" })),
            Said::Answer(named)
        );
        assert_eq!(said(&input, json!({ "answer": 3 })), Said::Nothing);
    }

    #[test]
    fn several_questions_are_answered_whole_or_not_at_all() {
        let prompt = UiPrompt::Questions {
            message: "Before I start".into(),
            questions: vec![
                question("color", &["Red", "Blue"], false, true),
                question("parts", &["App", "Site", "Docs"], true, false),
                question("why", &[], false, true),
            ],
        };
        let schema = put(&prompt);
        let fields = schema["properties"].as_object().expect("fields");
        let mut names: Vec<&str> = fields.keys().map(String::as_str).collect();
        names.sort_unstable();
        assert_eq!(
            names,
            ["question_1", "question_1_words", "question_2", "question_3"],
            "room for one's own words only where they are taken"
        );
        let answers = |color: (Vec<u32>, Option<&str>), parts: Vec<u32>| {
            let one = |id: &str, selected, text: Option<&str>| UiQuestionAnswer {
                question_id: id.into(),
                selected,
                text: text.map(str::to_owned),
            };
            Said::Answer(UiAnswer::Questions {
                answers: vec![
                    one("color", color.0, color.1),
                    one("parts", parts, None),
                    one("why", vec![], Some("Because")),
                ],
            })
        };
        let because = "  Because ";
        for (given, answer) in [
            (
                json!({ "question_1": "1", "question_2": ["2", "0", "2"], "question_3": because }),
                answers((vec![1], None), vec![0, 2]),
            ),
            // Their own words stand in for a choice.
            (
                json!({
                    "question_1": "1", "question_1_words": "Green",
                    "question_2": ["0"], "question_3": because,
                }),
                answers((vec![], Some("Green")), vec![0]),
            ),
            // Half an answer is none.
            (
                json!({ "question_1": "1", "question_2": ["0"] }),
                Said::Nothing,
            ),
            (
                json!({ "question_1": "1", "question_2": [], "question_3": because }),
                Said::Nothing,
            ),
            (
                json!({ "question_1": "7", "question_2": ["0"], "question_3": because }),
                Said::Nothing,
            ),
            (
                json!({ "question_1": "1", "question_2": ["9"], "question_3": because }),
                Said::Nothing,
            ),
            // Words where none are taken are none.
            (
                json!({ "question_1": "1", "question_2_words": "All", "question_3": because }),
                Said::Nothing,
            ),
        ] {
            assert_eq!(said(&prompt, given.clone()), answer, "{given}");
        }
    }

    #[test]
    fn a_servers_form_keeps_its_bounds() {
        let text = |format| UiFieldKind::Text {
            format,
            min_length: Some(2),
            max_length: Some(20),
            default: None,
        };
        let prompt = UiPrompt::Form {
            message: "Sign up".into(),
            source: Some("shop".into()),
            fields: vec![
                field("mail", true, text(Some(UiTextFormat::Email))),
                field(
                    "count",
                    false,
                    UiFieldKind::Number {
                        integer: true,
                        minimum: Some(1.0),
                        maximum: Some(9.0),
                        default: Some(2.0),
                    },
                ),
                field(
                    "news",
                    false,
                    UiFieldKind::Boolean {
                        default: Some(false),
                    },
                ),
                field(
                    "size",
                    false,
                    UiFieldKind::Choice {
                        options: vec!["S".into(), "M".into()],
                        multiple: false,
                        min_items: None,
                        max_items: None,
                        default: vec![1],
                    },
                ),
                field(
                    "tags",
                    false,
                    UiFieldKind::Choice {
                        options: vec!["a".into(), "b".into(), "c".into()],
                        multiple: true,
                        min_items: Some(1),
                        max_items: Some(2),
                        default: vec![],
                    },
                ),
            ],
        };
        let (_, params) = asks(prompt.clone())
            .put("c1", "/web", true)
            .expect("a form");
        assert_eq!(params["message"], "shop asks: Sign up");
        let schema = put(&prompt);
        assert_eq!(schema["required"], json!(["mail"]));
        assert_eq!(schema["properties"]["mail"]["format"], "email");
        assert_eq!(schema["properties"]["count"]["default"].to_string(), "2");
        assert_eq!(schema["properties"]["size"]["default"], "1");
        let value = |id: &str, value| UiFieldValue {
            id: id.into(),
            value,
        };
        let mail = || {
            value(
                "mail",
                UiValue::Text {
                    text: "a@example.com".into(),
                },
            )
        };
        let given = json!({
            "mail": "a@example.com", "count": 3, "news": true, "size": "0", "tags": ["2", "1"],
            "something": "else",
        });
        let all = vec![
            mail(),
            value("count", UiValue::Number { number: 3.0 }),
            value("news", UiValue::Boolean { value: true }),
            value("size", UiValue::Choices { selected: vec![0] }),
            value(
                "tags",
                UiValue::Choices {
                    selected: vec![1, 2],
                },
            ),
        ];
        let form = |values| {
            Said::Answer(UiAnswer::Form {
                accept: true,
                values,
            })
        };
        assert_eq!(said(&prompt, given), form(all));
        assert_eq!(
            said(&prompt, json!({ "mail": "a@example.com" })),
            form(vec![mail()])
        );
        for given in [
            json!({ "count": 3 }),
            json!({ "mail": "nobody" }),
            json!({ "mail": 7 }),
            json!({ "mail": "a@example.com", "count": 10 }),
            json!({ "mail": "a@example.com", "count": 2.5 }),
            json!({ "mail": "a@example.com", "news": "yes" }),
            json!({ "mail": "a@example.com", "size": "2" }),
            json!({ "mail": "a@example.com", "tags": ["0", "1", "2"] }),
        ] {
            assert_eq!(said(&prompt, given.clone()), Said::Nothing, "{given}");
        }
    }

    #[test]
    fn what_no_form_can_ask_is_answered_in_ghost() {
        let confirm = asks(UiPrompt::Confirm {
            message: "Go on?".into(),
        });
        assert_eq!(
            confirm.put("c1", "/web", false),
            None,
            "the program shows no forms"
        );
        for prompt in [
            UiPrompt::Link {
                message: "Sign in".into(),
                source: None,
                url: "https://example.com".into(),
            },
            UiPrompt::Notify {
                message: "Done".into(),
            },
        ] {
            let ask = asks(prompt.clone());
            assert_eq!(ask.put("c1", "/web", true), None);
            assert!(!ask.words().is_empty());
            assert_eq!(said(&prompt, json!({ "answer": "Yes" })), Said::Nothing);
        }
        for action in ["decline", "cancel"] {
            assert_eq!(confirm.read(Ok(json!({ "action": action }))), Said::No);
        }
        for result in [json!({ "action": "later" }), json!({}), Value::Null] {
            assert_eq!(confirm.read(Ok(result)), Said::Nothing);
        }
    }
}
