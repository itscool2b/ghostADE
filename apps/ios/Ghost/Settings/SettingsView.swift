import GhostMarks
import GhostPush
import GhostTheme
import GhostWire
import SwiftUI

/// The paired computers, how the app looks, what it guards with Face ID, and about.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.style) private var style
    @Environment(\.dismiss) private var dismiss
    @State private var forgetting: ComputerStore?
    /// What the ghost at the end of the page does when it is tapped.
    @State private var cue = GhostCue()

    var body: some View {
        @Bindable var settings = model.settings
        NavigationStack {
            Form {
                Group {
                    Section("Computers") {
                        ForEach(model.computers) { computer in
                            HStack(spacing: 12) {
                                RowIcon(systemImage: "desktopcomputer")
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(computer.hostName).ghostFont(.rowTitle)
                                    ConnectionLine(phase: computer.phase)
                                }
                                Spacer()
                                // The computer's theme, as the app wears it while that computer is in view.
                                let theme = ThemeID(lenient: computer.look.theme)
                                ThemeSpot(theme: theme, dark: computer.look.appearance != "light")
                                    .accessibilityLabel("Theme \(theme.name)")
                            }
                            .swipeActions {
                                Button("Forget", role: .destructive) { forgetting = computer }
                            }
                        }
                        Button {
                            dismiss()
                            model.scanning = true
                        } label: {
                            RowLabel(title: "Pair another computer", systemImage: "qrcode.viewfinder", ink: style.accent)
                        }
                    }
                    Section {
                        NavigationLink {
                            ThemeList()
                        } label: {
                            LabeledContent("Theme") {
                                HStack(spacing: 8) {
                                    if let own = settings.themeOverride {
                                        let theme = ThemeID(lenient: own)
                                        ThemeSpot(theme: theme, dark: style.dark).accessibilityHidden(true)
                                        Text(theme.name)
                                    } else {
                                        Text("From the computer")
                                    }
                                }
                            }
                        }
                        Picker("Appearance", selection: Binding(get: { settings.appearance ?? "" }, set: { settings.appearance = $0.isEmpty ? nil : $0 })) {
                            Text("From the computer").tag("")
                            Text("System").tag("system")
                            Text("Light").tag("light")
                            Text("Dark").tag("dark")
                        }
                    } header: {
                        Text("Look")
                    } footer: {
                        Text("Ghost wears the theme of the computer in view, as you set it in Ghost's Settings there.")
                    }
                    NotificationsSection()
                    Section {
                        Toggle("Face ID to allow what agents ask", isOn: $settings.faceIdToApprove)
                        Toggle("Lock Ghost with Face ID", isOn: $settings.lockWithFaceId)
                    } header: {
                        Text("Security")
                    }
                    .tint(style.switchOn)
                    Section("About") {
                        LabeledContent("Version", value: ThisDevice.appVersion)
                        Link("Terms of Service", destination: URL(string: "https://onghost.dev/terms")!)
                            .tint(style.accent)
                        Link("Privacy Policy", destination: URL(string: "https://onghost.dev/privacy")!)
                            .tint(style.accent)
                        NavigationLink("Acknowledgements") { Acknowledgements() }
                    }
                    #if GHOST_DEV_TOOLS
                        DeveloperSection()
                    #endif
                }
                .listRowBackground(style.row)
                .listRowSeparatorTint(style.line)
                Section {
                    VStack(spacing: 14) {
                        Wordmark(size: 20, stacked: true, cue: cue)
                            .contentShape(.rect)
                            .onTapGesture { cue.twirl() }
                        Text("Ghost ADE is a product of BASH.AI LLC.")
                            .ghostFont(.meta)
                            .foregroundStyle(style.fg3)
                            .multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    // Room over the ghost for the stars it throws off: a list's row cuts what leaves it.
                    .padding(.top, 28)
                    .padding(.bottom, 12)
                }
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
            }
            .ghostFont(.ui(16))
            .scrollContentBackground(.hidden)
            .background(style.pane.ignoresSafeArea())
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                }
            }
            .confirmationDialog(
                "Forget \(forgetting?.hostName ?? "this computer")?",
                isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
                titleVisibility: .visible
            ) {
                Button("Forget", role: .destructive) {
                    if let computer = forgetting { Task { await model.forget(computer) } }
                }
            } message: {
                Text("This iPhone's key is deleted here, and the computer stops accepting it. Pair again from Ghost's Settings to come back.")
            }
        }
    }
}

/// A theme as a spot of its colour on its own window, as the app would wear it.
private struct ThemeSpot: View {
    @Environment(\.style) private var style
    let theme: ThemeID
    let dark: Bool

    var body: some View {
        let palette = Palettes.palette(theme, dark: dark)
        Circle()
            .fill(Color(palette.window))
            .overlay(Circle().fill(Color(palette.accentLine)).padding(5))
            .overlay(Circle().strokeBorder(style.rimStrong, lineWidth: 1))
            .frame(width: 24, height: 24)
    }
}

/// Every theme with a spot of its colour: the computer's, Ghost's own looks, then the agents'. The app
/// wears a choice at once, so this is also where they are compared.
private struct ThemeList: View {
    @Environment(AppModel.self) private var model
    @Environment(\.style) private var style

    var body: some View {
        List {
            Group {
                Section {
                    row(nil)
                } footer: {
                    Text("The one you set in Ghost's Settings on the computer in view.")
                }
                Section {
                    ForEach(ThemeID.allCases.filter { $0.agent == nil }, id: \.self) { theme in row(theme) }
                }
                Section("Agents") {
                    ForEach(ThemeID.allCases.filter { $0.agent != nil }, id: \.self) { theme in row(theme) }
                }
            }
            .listRowBackground(style.row)
            .listRowSeparatorTint(style.line)
        }
        .ghostFont(.ui(16))
        .scrollContentBackground(.hidden)
        .background(style.pane.ignoresSafeArea())
        .navigationTitle("Theme")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// One theme, or the computer's own for none.
    private func row(_ theme: ThemeID?) -> some View {
        let chosen = model.settings.themeOverride.map { ThemeID(lenient: $0) } == theme
        return Button {
            model.settings.themeOverride = theme?.rawValue
        } label: {
            HStack(spacing: 12) {
                if let theme { ThemeSpot(theme: theme, dark: style.dark).accessibilityHidden(true) }
                Text(theme?.name ?? "From the computer").foregroundStyle(style.fg1)
                Spacer()
                if chosen {
                    Image(systemName: "checkmark").foregroundStyle(style.accentLine).accessibilityHidden(true)
                }
            }
        }
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

/// Notifications: on or off for the app, what each computer sends, and a test.
struct NotificationsSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.style) private var style
    @Environment(\.openURL) private var openURL

    var body: some View {
        @Bindable var push = model.push
        Section {
            switch push.status {
            case .notDetermined:
                Button {
                    Task { await model.push.turnOn() }
                } label: {
                    RowLabel(title: "Turn on notifications", systemImage: "bell.badge", ink: style.accent)
                }
            case .denied:
                Button {
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                } label: {
                    RowLabel(title: "Allow notifications in Settings", systemImage: "gear", ink: style.accent)
                }
            default:
                ForEach(model.computers) { computer in
                    NavigationLink {
                        ComputerNotifications(computer: computer)
                    } label: {
                        LabeledContent(computer.hostName, value: words(computer))
                    }
                }
                Toggle("Live Activity while agents work", isOn: $push.liveActivities)
                    .tint(style.switchOn)
            }
        } header: {
            Text("Notifications")
        } footer: {
            Text(footer)
        }
    }

    private func words(_ computer: ComputerStore) -> String {
        if !computer.offersPush { return "Update Ghost there" }
        if computer.relayPushes == false { return "Relay cannot send" }
        let prefs = model.push.prefs(computer.hostId)
        return [prefs.asking, prefs.finished, prefs.failed, prefs.tasks].contains(true) ? "On" : "Off"
    }

    private var footer: String {
        switch model.push.status {
        case .denied: "Notifications are off for Ghost in this iPhone's Settings."
        case .notDetermined:
            "Know when an agent needs you, finishes or fails. What a notification says is sealed on your computer for this iPhone: the relay and Apple carry it without reading it."
        default:
            model.push.failure.map { "This iPhone could not register for notifications: \($0)" }
                ?? "Sealed on your computer for this iPhone: the relay and Apple carry them without reading them."
        }
    }
}

/// What one computer sends this phone.
struct ComputerNotifications: View {
    @Environment(AppModel.self) private var model
    @Environment(\.style) private var style
    let computer: ComputerStore
    @State private var prefs = PushPrefs.all
    @State private var tested: String?

    var body: some View {
        Form {
            Group {
                if !computer.offersPush {
                    Text("The Ghost on \(computer.hostName) does not send notifications yet. Update Ghost there.")
                        .foregroundStyle(style.fg3)
                } else {
                    if computer.relayPushes == false {
                        Section {
                            Text("The relay \(computer.hostName) uses does not send notifications yet.")
                                .foregroundStyle(style.amber)
                        }
                    }
                    Section {
                        Toggle("Needs you", isOn: $prefs.asking)
                        Toggle("Finished", isOn: $prefs.finished)
                        Toggle("Failed", isOn: $prefs.failed)
                        Toggle("Tasks", isOn: $prefs.tasks)
                    } footer: {
                        Text("Tasks: a review is in, or work queued for tonight could not start.")
                    }
                    .tint(style.switchOn)
                    Section {
                        Picker("Chats", selection: $prefs.scope) {
                            Text("Every chat").tag("all")
                            Text("Chats from this iPhone").tag("mine")
                        }
                    } footer: {
                        Text("Chats from this iPhone: those you started, sent to or answered here.")
                    }
                    Section {
                        Button {
                            Task {
                                do {
                                    try await computer.connection.perform(.pushTest)
                                    tested = "Sent. It arrives in a few seconds."
                                } catch {
                                    tested = (error as? LocalizedError)?.errorDescription
                                }
                            }
                        } label: {
                            RowLabel(title: "Send a test notification", systemImage: "paperplane", ink: style.accent)
                        }
                    } footer: {
                        if let tested { Text(tested) }
                    }
                }
            }
            .listRowBackground(style.row)
            .listRowSeparatorTint(style.line)
        }
        .ghostFont(.ui(16))
        .scrollContentBackground(.hidden)
        .background(style.pane.ignoresSafeArea())
        .navigationTitle(computer.hostName)
        .onAppear { prefs = model.push.prefs(computer.hostId) }
        .onChange(of: prefs) { _, next in
            model.push.setPrefs(next, for: computer.hostId)
            Task { await computer.registerPush() }
        }
    }
}

/// What the app is built with, and their licences.
struct Acknowledgements: View {
    @Environment(\.style) private var style
    var body: some View {
        List {
            Section {
                Text("Timeless Sans, by Timeless. Timeless Free Font License 1.3.")
                Text("Geist Mono, by Vercel. SIL Open Font License 1.1.")
                Text("highlight.js, by Ivan Sagalaev and others. BSD 3-Clause License.")
            } footer: {
                Text("Agent logos belong to their makers and are used to name their agents.")
            }
            .listRowBackground(style.row)
            .listRowSeparatorTint(style.line)
        }
        .ghostFont(.ui(16))
        .scrollContentBackground(.hidden)
        .background(style.pane.ignoresSafeArea())
        .navigationTitle("Acknowledgements")
    }
}

#if GHOST_DEV_TOOLS
    /// A relay of the developer's own, for every computer (development builds only).
    struct DeveloperSection: View {
        @AppStorage("GhostRelay") private var relay = ""
        var body: some View {
            Section {
                TextField("ws://127.0.0.1:8799", text: $relay)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            } header: {
                Text("Developer")
            } footer: {
                Text("A relay for every computer, read when the app starts. Leave empty for each computer's own site.")
            }
        }
    }
#endif
