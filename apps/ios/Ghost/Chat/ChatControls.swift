import GhostClient
import GhostMarks
import GhostTranscript
import GhostWire
import SwiftUI

/// The ordinary send button keeps queuing. Sending into the current turn is always explicit.
struct ChatControls: View {
    @Environment(\.style) private var style
    let chat: ChatStore

    var body: some View {
        if let reset = chat.summary?.goesOnAt {
            let date = Date(timeIntervalSince1970: Double(reset) / 1000)
            VStack(alignment: .leading, spacing: 6) {
                Text(Calendar.current.isDateInToday(date)
                     ? "Goes on at \(date.formatted(date: .omitted, time: .shortened))"
                     : "Goes on \(date.formatted(date: .abbreviated, time: .shortened))")
                    .ghostFont(.meta).foregroundStyle(style.fg2)
                HStack {
                    Button("Go on now") { Task { await chat.answerLimit(reset, now: true) } }
                    Button("Do not") { Task { await chat.answerLimit(reset, now: false) } }
                }
                .buttonStyle(.glass)
                .disabled(!chat.ready || chat.changingLimit)
            }
            .padding(.horizontal, 12)
        } else if chat.running, !chat.draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            HStack(spacing: 8) {
                if let turn = chat.activeTurn, chat.draft.photos.isEmpty {
                    Text("The agent reads it at its next step.").ghostFont(.meta).foregroundStyle(style.fg3)
                    Button("Send now") { Task { _ = await chat.steer(turn) } }
                        .buttonStyle(.glass)
                        .disabled(chat.draft.sending)
                } else {
                    Text("The next message goes when this turn ends.").ghostFont(.meta).foregroundStyle(style.fg3)
                }
            }
            .padding(.horizontal, 12)
        }
    }
}

struct CheckStrip: View {
    @Environment(\.style) private var style
    let chat: ChatStore
    let check: PhoneCheck
    @State private var showing = false

    private var title: String {
        switch check.state {
        case "waiting": "Checks waiting"
        case "running": "Running checks"
        case "passed": "Checks passed"
        case "failed": "Checks failed"
        case "timed_out": "Checks timed out"
        case "stopped": "Checks stopped"
        default: "Checks"
        }
    }

    var body: some View {
        Button {
            showing = true
        } label: {
            WorkLine {
                Text(check.sent ? "\(title) · Sent to the agent" : title)
            } mark: {
                Image(systemName: check.state == "passed" ? "checkmark" : "list.bullet.clipboard")
            }
            .foregroundStyle(check.state == "failed" ? style.red : style.fg2)
        }
        .buttonStyle(.plain)
        .disabled(!chat.ready)
        .sheet(isPresented: $showing) {
            CheckOutputSheet(chat: chat, check: check, title: title)
                .ghostLook(style)
        }
    }
}

private struct CheckOutputSheet: View {
    @Environment(\.style) private var style
    @Environment(\.dismiss) private var dismiss
    let chat: ChatStore
    let check: PhoneCheck
    let title: String
    @State private var output: String?
    @State private var failure: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            List {
                Section("End of the output") {
                    if let output {
                        Text(output.isEmpty ? "No output." : output)
                            .ghostFont(.small).monospaced().textSelection(.enabled).foregroundStyle(style.fg1)
                    } else if failure == nil {
                        ProgressView("Reading checks")
                    }
                    if let failure {
                        Text(failure).ghostFont(.meta).foregroundStyle(style.red)
                        Button("Try again") { Task { await read() } }
                    }
                    if output != nil, !check.sent, check.id == chat.checks.first?.id,
                       check.state == "failed" || check.state == "timed_out" {
                        Button("Send to the agent") { Task { await send() } }
                            .disabled(busy || !chat.ready)
                    }
                }
                .listRowBackground(style.row)
                .listRowSeparatorTint(style.line)
            }
            .scrollContentBackground(.hidden)
            .background(style.pane.ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.disabled(busy)
                }
            }
            .task(id: check.id) { await read() }
        }
    }

    private func read() async {
        failure = nil
        do {
            let result = try await chat.computer.connection.send(
                .checkOutput(chat.chatId, run: check.id), as: PhoneCheckOutput.self)
            output = result.output
        } catch {
            failure = (error as? LocalizedError)?.errorDescription ?? "Couldn’t read the checks."
        }
    }

    private func send() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await chat.computer.connection.perform(.sendCheck(chat.chatId, run: check.id), timeout: .act)
            await chat.readChecks()
            dismiss()
        } catch {
            failure = (error as? LocalizedError)?.errorDescription ?? "Couldn’t send the failure."
            await chat.readChecks()
        }
    }
}
