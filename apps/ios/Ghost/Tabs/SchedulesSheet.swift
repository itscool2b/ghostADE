import LocalAuthentication
import GhostClient
import GhostMarks
import GhostTranscript
import GhostWire
import SwiftUI

struct ScheduleButton: View {
    @Environment(\.style) private var style
    let computer: ComputerStore
    let project: ProjectSummary
    let open: (ChatRoute) -> Void
    @State private var showing = false
    @State private var destination: ChatRoute?

    var body: some View {
        Button("Schedules", systemImage: "calendar") { showing = true }
            .disabled(computer.phase != .ready)
            .sheet(isPresented: $showing, onDismiss: {
                if let route = destination {
                    destination = nil
                    open(route)
                }
            }) {
                SchedulesSheet(computer: computer, project: project) { route in
                    destination = route
                    showing = false
                }
                .ghostLook(style)
            }
    }
}

private struct SchedulesSheet: View {
    @Environment(\.style) private var style
    @Environment(\.dismiss) private var dismiss
    let computer: ComputerStore
    let project: ProjectSummary
    let started: (ChatRoute) -> Void
    @State private var schedules: [PhoneSchedule]?
    @State private var failure: String?
    @State private var confirm: PhoneSchedule?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            List {
                Section(project.loose == true ? "No folder" : project.name) {
                    if let failure {
                        Text(failure).ghostFont(.meta).foregroundStyle(style.red)
                        Button("Refresh") { Task { await read() } }
                    }
                    if let schedules {
                        if schedules.isEmpty {
                            Text("No schedules here yet.").foregroundStyle(style.fg3)
                        }
                        ForEach(schedules) { item in
                            row(item)
                        }
                    } else if failure == nil {
                        ProgressView("Reading schedules")
                    }
                }
                .listRowBackground(style.row)
                .listRowSeparatorTint(style.line)
            }
            .disabled(busy || computer.phase != .ready)
            .interactiveDismissDisabled(busy)
            .ghostFont(.ui(16))
            .scrollContentBackground(.hidden)
            .background(style.pane.ignoresSafeArea())
            .navigationTitle("Schedules")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.disabled(busy)
                }
            }
            .task(id: computer.phase) {
                if computer.phase == .ready { await read() }
                else { schedules = nil; confirm = nil }
            }
            .refreshable { await read() }
            .confirmationDialog(
                "Run \(seen(confirm?.name ?? "this schedule")) now?",
                isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }),
                titleVisibility: .visible
            ) {
                if let item = confirm {
                    Button("Run now") { Task { await change(item, run: true) } }
                }
            } message: {
                Text("This uses \(access(confirm?.access)) and leaves its next time unchanged.")
            }
        }
    }

    private func access(_ mode: String?) -> String {
        switch mode {
        case "full_auto": "full access"
        case "auto_edit": "automatic edits"
        case "ask": "approval for changes"
        default: "the access set on the computer"
        }
    }

    private func row(_ item: PhoneSchedule) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(seen(item.name)).ghostFont(.rowTitle).foregroundStyle(style.fg1)
            if item.enabled, let time = item.nextAt {
                let next = Date(timeIntervalSince1970: Double(time) / 1000)
                Text("Next · \(next.formatted(date: .abbreviated, time: .shortened))")
                    .ghostFont(.meta).foregroundStyle(style.fg2)
            } else {
                Text(item.enabled ? "On" : "Off").ghostFont(.meta).foregroundStyle(style.fg2)
            }
            if let last = item.last {
                Text("Last run · \(seen(last.replacingOccurrences(of: "_", with: " ")))")
                    .ghostFont(.meta).foregroundStyle(style.fg3)
            }
            Beside(stackedSpacing: 8) {
                AnswerButton(title: "Run now", acts: false) { confirm = item }
                    .disabled(!["ask", "auto_edit", "full_auto"].contains(item.access))
                if item.enabled {
                    AnswerButton(title: "Turn off", acts: false) { Task { await change(item, run: false) } }
                }
            }
        }
    }

    private func read() async {
        do {
            let all = try await computer.connection.send(.schedules, as: PhoneSchedules.self)
            guard !Task.isCancelled else { return }
            schedules = all.schedules.filter { project.loose == true ? $0.projectId == nil : $0.projectId == project.id }
            failure = nil
        } catch {
            failure = (error as? LocalizedError)?.errorDescription ?? "Couldn’t read schedules."
        }
    }

    private func change(_ item: PhoneSchedule, run: Bool) async {
        guard !busy, computer.phase == .ready else { return }
        busy = true
        defer { busy = false }
        do {
            if run {
                let context = LAContext()
                guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil),
                      (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Run a schedule in Ghost")) == true
                else {
                    failure = "Unlock to start this schedule, or run it on the computer."
                    return
                }
                let result = try await computer.connection.send(.schedule(item, run: true), as: PhoneStarted.self, timeout: .act)
                await computer.refresh()
                started(ChatRoute(hostId: computer.hostId, chatId: result.chatId))
            } else {
                try await computer.connection.perform(.schedule(item, run: false), timeout: .act)
                await read()
            }
        } catch {
            failure = (error as? LocalizedError)?.errorDescription ?? "The computer did not confirm the change."
        }
    }
}
