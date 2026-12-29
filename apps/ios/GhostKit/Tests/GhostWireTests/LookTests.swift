import Foundation
import GhostWire
import Testing

@Suite("The computer's look")
struct LookTests {
    private func read(_ json: String) throws -> Look {
        try JSONDecoder().decode(Look.self, from: Data(json.utf8))
    }

    @Test("reads light, dark and the system's, and passes over a theme")
    func reads() throws {
        #expect(try read(#"{"theme":"aura","appearance":"light"}"#).dark == false)
        #expect(try read(#"{"theme":"aura","appearance":"dark"}"#).dark == true)
        #expect(try read(#"{"theme":"aura","appearance":"system"}"#).dark == nil)
        // An older Ghost, or what this phone kept of one.
        #expect(try read(#"{"theme":"void","appearance":"dark"}"#) == Look(appearance: "dark"))
        #expect(try read(#"{"appearance":"dark"}"#) == Look(appearance: "dark"))
    }

    @Test("is white where nobody says otherwise")
    func white() throws {
        #expect(Look.fallback.dark == false)
        #expect(Look(appearance: "dim").dark == false)
    }

    @Test("keeps the computer's session when its look cannot be read")
    func unreadable() throws {
        let ready = try JSONDecoder().decode(
            Ready.self, from: Data(#"{"host_name":"Studio","paired":true,"features":[],"look":{"theme":"aura"}}"#.utf8))
        #expect(ready.paired)
        #expect(ready.look == nil)
    }
}
