// Finds and presses things by their name on a Mac, through macOS's accessibility, natively (its scripting can't see inside web
// pages, and is slow): a command a line, an answer a line, the same as the other helpers. Built into the app by prepare.cjs
import Cocoa
import ApplicationServices

setbuf(stdout, nil)
var found: [AXUIElement] = []
var woken = Set<pid_t>()
func attr(_ e: AXUIElement, _ n: String) -> CFTypeRef? { var v: CFTypeRef?; return AXUIElementCopyAttributeValue(e, n as CFString, &v) == .success ? v : nil }
func str(_ e: AXUIElement, _ n: String) -> String { return (attr(e, n) as? String) ?? "" }
func kids(_ e: AXUIElement) -> [AXUIElement] { return (attr(e, kAXChildrenAttribute as String) as? [AXUIElement]) ?? [] }
func box(_ e: AXUIElement) -> CGRect? {
	guard let p = attr(e, kAXPositionAttribute as String), let s = attr(e, kAXSizeAttribute as String), CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
	var a = CGPoint.zero, b = CGSize.zero
	AXValueGetValue(p as! AXValue, .cgPoint, &a); AXValueGetValue(s as! AXValue, .cgSize, &b)
	return CGRect(origin: a, size: b)
}
func name(_ e: AXUIElement) -> String {
	for k in [kAXTitleAttribute as String, kAXDescriptionAttribute as String, "AXPlaceholderValue", kAXValueAttribute as String, kAXHelpAttribute as String] { let s = str(e, k).trimmingCharacters(in: .whitespacesAndNewlines); if !s.isEmpty { return s.replacingOccurrences(of: "\t", with: " ").replacingOccurrences(of: "\n", with: " ") } }
	return ""
}
func role(_ e: AXUIElement) -> String { return str(e, kAXRoleAttribute as String).replacingOccurrences(of: "AX", with: "") }
// the app in front, asked fresh each time (the system's own list of windows, front to back)
func front() -> AXUIElement? {
	let l = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
	for w in l where (w[kCGWindowLayer as String] as? Int) == 0 {
		guard let p = w[kCGWindowOwnerPID as String] as? Int32 else { continue }
		let a = AXUIElementCreateApplication(p)
		AXUIElementSetMessagingTimeout(a, 1.5)
		// (browsers and apps made of one say what's on their pages only when asked to)
		if !woken.contains(p) { woken.insert(p); AXUIElementSetAttributeValue(a, "AXManualAccessibility" as CFString, kCFBooleanTrue); AXUIElementSetAttributeValue(a, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue); usleep(500_000) }
		return a
	}
	return nil
}
func find(_ q: String, _ max: Int) -> String {
	found = []
	guard let a = front() else { return "" }
	let want = q.lowercased(), end = Date().addingTimeInterval(2.5)
	var todo = kids(a), i = 0, hits: [(Int, AXUIElement, String, String, CGRect)] = []
	while i < todo.count && i < 12000 && Date() < end {
		let e = todo[i]; i += 1
		let n = name(e), l = n.lowercased()
		if !n.isEmpty, l.contains(want), let b = box(e), b.width > 1, b.height > 1 {
			let r = role(e), press = ["Button", "Link", "MenuItem", "MenuBarItem", "CheckBox", "RadioButton", "PopUpButton", "TextField", "TextArea", "Tab", "ComboBox", "Cell", "Row"].contains(r)
			hits.append(((l == want ? 8 : l.hasPrefix(want) ? 4 : 0) + (press ? 2 : 0), e, n, r, b))
		}
		todo.append(contentsOf: kids(e))
	}
	hits.sort { $0.0 > $1.0 }
	var out: [String] = []
	for h in hits.prefix(max) { out.append("\(found.count)\t\(h.2.prefix(120))\t\(h.3)\t\(Int(h.4.minX)) \(Int(h.4.minY)) \(Int(h.4.width)) \(Int(h.4.height))\tshown"); found.append(h.1) }
	return out.joined(separator: "\n")
}
func at(_ x: Float, _ y: Float) -> String {
	var e: AXUIElement?
	guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), x, y, &e) == .success, var c = e else { return "" }
	for _ in 0..<5 { let n = name(c); if !n.isEmpty { return n + "\t" + role(c) }; guard let p = attr(c, kAXParentAttribute as String), CFGetTypeID(p) == AXUIElementGetTypeID() else { break }; c = p as! AXUIElement }
	return ""
}
func en(_ s: String) -> String { return Data(s.utf8).base64EncodedString() }
func de(_ s: String) -> String { return String(data: Data(base64Encoded: s) ?? Data(), encoding: .utf8) ?? "" }
print("READY")
while let line = readLine() {
	let a = line.split(separator: " ").map(String.init)
	switch a.first ?? "" {
	case "find": print("OK " + en(find(de(a[1]), Int(a.count > 2 ? a[2] : "8") ?? 8)))
	case "at": print("OK " + en(at(Float(a[1]) ?? 0, Float(a[2]) ?? 0)))
	case "spot":
		if let i = Int(a[1]), i < found.count, let b = box(found[i]) { print("OK \(Int(b.midX)) \(Int(b.midY))") } else { print("ERR It moved or closed: look again.") }
	case "hit":
		if let i = Int(a[1]), i < found.count, AXUIElementPerformAction(found[i], kAXPressAction as CFString) == .success { print("OK pressed") } else { print("OK no") }
	case "trusted": print("OK " + (AXIsProcessTrusted() ? "1" : "0"))
	default: print("ERR no")
	}
}
