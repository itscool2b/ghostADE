import Accessibility
import GhostMarks
import GhostTranscript
import GhostWire
import SwiftUI

/// What was filled in of a form that still waits. It outlives the form's card, which is drawn anew as the chat
/// opens again, and an answer that did not get through.
@Observable
final class FilledIn {
    let fields: [UiField]
    private(set) var drafts: OrderedMap<FieldDraft>
    /// An answer was tried: from then on a mistake stands at its field.
    var tried = false

    init(_ fields: [UiField]) {
        self.fields = fields
        drafts = initialDrafts(fields)
    }

    var answer: FormAnswer { formAnswer(fields, drafts) }

    func change(_ field: UiField, _ draft: FieldDraft) { drafts = changeField(fields, drafts, field.id, draft) }

    func text(_ field: UiField) -> String {
        if case .text(let text)? = drafts[field.id] { text } else { "" }
    }

    func chosen(_ field: UiField) -> [Int] {
        if case .choices(let chosen, _)? = drafts[field.id] { chosen } else { [] }
    }

    func isOn(_ field: UiField) -> Bool { drafts[field.id] == .flag(true) }
}

/// Where the fields of a card stand in the chat's list, by their ids.
final class FieldPlaces {
    private var places: [String: ChatList.Field] = [:]

    subscript(id: String) -> ChatList.Field {
        if let place = places[id] { return place }
        let place = ChatList.Field()
        places[id] = place
        return place
    }
}

/// A whole form, an MCP server's or an agent's own: each field as its kind is answered (`forms.ts`, and the
/// phone's page). Its mistakes stand at their fields once an answer was tried.
struct FormFields: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(ChatList.self) private var list: ChatList?
    let source: String?
    let filled: FilledIn
    let resting: Bool
    let focus: FocusState<String?>.Binding
    let places: FieldPlaces
    let send: (UiAnswer) -> Void
    /// The question VoiceOver goes to, where the keyboard has none.
    @AccessibilityFocusState private var heard: String?
    @State private var tries = 0

    var body: some View {
        let errors = filled.tried ? filled.answer.errors : OrderedMap()
        VStack(alignment: .leading, spacing: 20) {
            if let source {
                Text("From the \(source) MCP server.").ghostFont(.meta).foregroundStyle(style.fg3)
            }
            ForEach(filled.fields) { field in
                FormField(
                    field: field, filled: filled, error: errors[field.id], focus: focus, heard: $heard,
                    place: places[field.id], isLast: field.id == written.last, onReturn: { goOn(from: field) })
            }
            answers
        }
        .sensoryFeedback(.error, trigger: tries)
    }

    private var answers: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            AnswerButton(title: "Answer", acts: true, action: answer)
            AnswerButton(title: "Decline", acts: false) {
                focus.wrappedValue = nil
                send(.form(accept: false, values: .array([])))
            }
        }
        .disabled(resting)
    }

    private var written: [String] { filled.fields.filter(\.isWritten).map(\.id) }

    /// Return goes to what is written next, and answers after the last.
    private func goOn(from field: UiField) {
        guard let at = written.firstIndex(of: field.id), at + 1 < written.count else { return resting ? () : answer() }
        focus.wrappedValue = written[at + 1]
    }

    private func answer() {
        let now = filled.answer
        guard now.answer != nil else { return tell(now.errors) }
        focus.leave {
            let last = filled.answer
            if let answer = last.answer { send(answer) } else { tell(last.errors) }
        }
    }

    /// Every mistake is said, and the first of them is gone to.
    private func tell(_ errors: OrderedMap<String>) {
        filled.tried = true
        tries += 1
        var said = AttributedString(errors.map(\.value).joined(separator: " "))
        said.accessibilitySpeechAnnouncementPriority = .high
        AccessibilityNotification.Announcement(said).post()
        guard let first = filled.fields.first(where: { errors.contains($0.id) }) else { return }
        focus.wrappedValue = first.isWritten ? first.id : nil
        if !first.isWritten { heard = first.id }
        list?.bring(places[first.id])
    }
}

/// One field: its question, what it is answered with, what is said about it, and what is wrong with the answer.
private struct FormField: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(ChatList.self) private var list: ChatList?
    let field: UiField
    let filled: FilledIn
    let error: String?
    let focus: FocusState<String?>.Binding
    let heard: AccessibilityFocusState<String?>.Binding
    let place: ChatList.Field
    let isLast: Bool
    let onReturn: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            control
            if let note = field.description, !isFlag {
                Text(note).ghostFont(.meta).foregroundStyle(style.fg3)
            }
            if let error { Text(error).ghostFont(.meta).foregroundStyle(style.red) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .part(of: place)
    }

    @ViewBuilder private var control: some View {
        switch field.kind {
        case .boolean: flag
        case .choice(let options, let several, _, _, _):
            question.accessibilityFocused(heard, equals: field.id)
            choices(options, several: several)
        case .text(.date?, _, _, _), .text(.dateTime?, _, _, _):
            question.accessibilityHidden(isSaid)
            MomentField(
                field: field, text: filled.text(field), words: words, about: about, wrong: error != nil
            ) { filled.change(field, .text($0)) }
            .accessibilityFocused(heard, equals: field.id)
        case .text, .number:
            question.accessibilityHidden(isSaid)
            writes
        }
    }

    private var question: some View {
        AskedWords(words: field.label, font: .ui(15, weight: .medium), optional: !field.required)
    }

    /// What answers the question says all of it: VoiceOver need not hear it twice.
    private var isSaid: Bool { askedParts(field.label).rest == nil }

    private var isFlag: Bool { if case .boolean = field.kind { true } else { false } }

    /// What VoiceOver calls the field, and what it hears about it.
    private var words: String { inOneLine(askedParts(field.label).asked) + (field.required ? "" : " (optional)") }
    private var about: String { [field.description, error].compactMap(\.self).joined(separator: " ") }

    // MARK: Yes or no

    /// A box can always be left as it is, so it says nothing of being optional.
    private var flag: some View {
        let on = Binding(get: { filled.isOn(field) }, set: { filled.change(field, .flag($0)) })
        return AnswerChoice(several: true, chosen: on.wrappedValue, about: field.description ?? "") {
            on.wrappedValue.toggle()
        } words: {
            AskedWords(words: field.label, font: .chat, text: .chat)
        }
        .accessibilityRepresentation {
            Toggle(inOneLine(field.label), isOn: on).accessibilityHint(field.description ?? "")
        }
    }

    // MARK: Choices

    private func choices(_ options: [String], several: Bool) -> some View {
        let chosen = filled.chosen(field)
        return VStack(spacing: 8) {
            ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                AnswerChoice(several: several, chosen: chosen.contains(index)) {
                    // Its mistake may go, and what was pressed stays where it is.
                    if error != nil { list?.hold() }
                    filled.change(field, pickChoice(field, filled.drafts[field.id], index))
                } words: {
                    Text(option)
                }
            }
        }
    }

    // MARK: Words and numbers

    private var writes: some View {
        let text = Binding(get: { filled.text(field) }, set: { filled.change(field, .text($0)) })
        return Group {
            if field.hasLines {
                // As many as it takes, and it scrolls from there on: the answers under it stay in reach.
                TextField("", text: text, axis: .vertical)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2...4 : 3...8)
                    .growingField()
            } else {
                TextField("", text: text).submitLabel(isLast ? .send : .next).onSubmit(onReturn)
            }
        }
        .ghostFont(.chat)
        .keyboard(for: field.kind)
        .accessibilityLabel(words)
        .accessibilityHint(about)
        .writes(field.id, focus, place, wrong: error != nil)
    }
}

/// A day, or a day and a time: what was chosen, in a row that opens a calendar. Nothing is taken from there
/// before Done.
private struct MomentField: View {
    @Environment(\.style) private var style
    let field: UiField
    let text: String
    /// What VoiceOver says of it: its question, and what is said about it.
    let words, about: String
    let wrong: Bool
    let change: (String) -> Void
    @State private var choosing = false

    var body: some View {
        Button {
            choosing = true
        } label: {
            HStack(spacing: 10) {
                Text(shown).foregroundStyle(text.isEmpty ? style.fg3 : style.fg1).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: time ? "calendar.badge.clock" : "calendar").foregroundStyle(style.fg3)
            }
            .ghostFont(.chat)
            .answerField(wrong: wrong)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(words)
        .accessibilityValue(shown)
        .accessibilityHint(about)
        .sheet(isPresented: $choosing) {
            MomentSheet(
                field: field, time: time, moment: fieldMoment(text) ?? .now, clears: !field.required && !text.isEmpty,
                take: change)
                .ghostLook(style)
        }
    }

    private var time: Bool { if case .text(.dateTime?, _, _, _) = field.kind { true } else { false } }

    private var shown: String {
        if text.isEmpty { return time ? "Choose a date and time" : "Choose a date" }
        // What an agent wrote there that names no moment is shown as it came.
        return fieldMoment(text)?.formatted(date: .long, time: time ? .shortened : .omitted) ?? text
    }
}

private struct MomentSheet: View {
    @Environment(\.style) private var style
    @Environment(\.dismiss) private var dismiss
    let field: UiField
    let time: Bool
    @State var moment: Date
    /// There is something to take away again.
    let clears: Bool
    let take: (String) -> Void
    /// As tall as what it holds, with its bar over it.
    @State private var height: CGFloat = 460

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    AskedWords(words: field.label, font: .ui(15, weight: .medium))
                    calendar
                    if clears {
                        Button {
                            take("")
                            dismiss()
                        } label: {
                            Text("Leave it empty").ghostFont(.ui(14, weight: .medium)).onButton(filled: false)
                        }
                        .buttonStyle(.glass)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            }
            .background(style.pane.ignoresSafeArea())
            .navigationTitle(time ? "Date and time" : "Date")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        take(fieldText(moment, time: time))
                        dismiss()
                    } label: {
                        Text("Done").foregroundStyle(style.onPrimary)
                    }
                    .buttonStyle(.glassProminent)
                    .tint(style.primary)
                }
            }
        }
        .presentationDetents([.height(height + 72), .large])
    }

    private var calendar: some View {
        DatePicker(field.label, selection: $moment, displayedComponents: time ? [.date, .hourAndMinute] : .date)
            .datePickerStyle(.graphical)
            .labelsHidden()
            .tint(style.accent)
    }
}

// MARK: The keyboard

extension View {
    /// What the keyboard writes an answer into, on a card that says with `fillsIn` what it holds.
    func writes(
        _ id: String, _ focus: FocusState<String?>.Binding, _ place: ChatList.Field, wrong: Bool = false
    ) -> some View {
        focused(focus, equals: id)
            .answerField(wrong: wrong)
            // The words are as high as they are, and a finger hits all of the field.
            .onTapGesture { focus.wrappedValue = id }
            .box(of: place)
    }

    /// A card with something to fill in, `written` what the keyboard writes into in its order: the chat's list
    /// keeps that in view, and knows that the card is.
    func fillsIn(
        _ card: String, _ written: [String]?, _ focus: FocusState<String?>.Binding, _ places: FieldPlaces
    ) -> some View {
        modifier(FillsIn(card: card, written: written, focus: focus, places: places))
    }

    /// The keyboard that has what a field asks for. The number pads have no minus.
    @ViewBuilder fileprivate func keyboard(for kind: UiFieldKind) -> some View {
        switch kind {
        case .text(.email?, _, _, _):
            keyboardType(.emailAddress).textContentType(.emailAddress).asTyped()
        case .text(.uri?, _, _, _):
            keyboardType(.URL).textContentType(.URL).asTyped()
        case .number(let whole, let minimum, _, _):
            keyboardType((minimum ?? -1) < 0 ? .numbersAndPunctuation : whole ? .numberPad : .decimalPad).asTyped()
        default: self
        }
    }

    private func asTyped() -> some View { textInputAutocapitalization(.never).autocorrectionDisabled() }
}

extension FocusState.Binding where Value == String? {
    /// Takes the keyboard away, which may correct the last word yet, and goes on once it has.
    func leave(_ then: @escaping () -> Void) {
        guard wrappedValue != nil else { return then() }
        wrappedValue = nil
        Task {
            try? await Task.sleep(for: .milliseconds(80))
            then()
        }
    }
}

private struct FillsIn: ViewModifier {
    @Environment(ChatList.self) private var list: ChatList?
    let card: String
    let written: [String]?
    let focus: FocusState<String?>.Binding
    let places: FieldPlaces

    func body(content: Content) -> some View {
        content
            .onScrollVisibilityChange(threshold: 0.01) { list?.shows(card, $0 && written != nil) }
            .onChange(of: focus.wrappedValue) { _, id in tell(id) }
            .onDisappear {
                list?.shows(card, false)
                list?.written(in: card)
            }
    }

    private func tell(_ id: String?) {
        guard let written, let id, let at = written.firstIndex(of: id) else {
            // On the way from one field to the next there is none for a moment.
            Task {
                try? await Task.sleep(for: .milliseconds(50))
                if focus.wrappedValue == nil { list?.written(in: card) }
            }
            return
        }
        func to(_ next: Int) -> (() -> Void)? {
            written.indices.contains(next) ? { focus.wrappedValue = written[next] } : nil
        }
        list?.write(in: ChatList.Writing(
            card: card, several: written.count > 1, field: places[id], back: to(at - 1), on: to(at + 1),
            done: { focus.wrappedValue = nil }))
    }
}

/// Stands on the keyboard in the message box's place while a card is filled in: to the field before and after,
/// and out of it. A number pad has no key for any of them. Its ground is solid: what is written in stands right
/// over the button that answers, and glass over that is as dark as its own words.
struct WritingBar: View {
    @Environment(\.style) private var style
    let writing: ChatList.Writing

    var body: some View {
        GlassEffectContainer(spacing: 10) {
            HStack(spacing: 8) {
                if writing.several {
                    step("Previous field", "chevron.up", writing.back)
                    step("Next field", "chevron.down", writing.on)
                }
                Spacer(minLength: 0)
                Button(action: writing.done) {
                    Text("Done").ghostFont(.ui(15, weight: .medium)).onButton(filled: false).frame(minHeight: 30)
                }
                .buttonStyle(.glass)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background { style.pane.ignoresSafeArea(edges: .bottom) }
        .overlay(alignment: .top) { style.line.frame(height: 1) }
    }

    private func step(_ name: String, _ symbol: String, _ go: (() -> Void)?) -> some View {
        Button {
            go?()
        } label: {
            Image(systemName: symbol)
                .font(.subheadline.weight(.semibold))
                .onButton(filled: false)
                .frame(width: 30, height: 30)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .disabled(go == nil)
        .accessibilityLabel(name)
    }
}
