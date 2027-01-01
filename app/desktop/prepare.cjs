// the helper and the icons, put beside the app before it's built
const fs = require("fs"), path = require("path"), A = path.join(__dirname, "..", ".."), H = path.join(__dirname, "hands");
fs.mkdirSync(path.join(H, "tools"), { recursive: true }); fs.mkdirSync(path.join(H, "icons"), { recursive: true });
for (const f of ["tools/connector.mjs", "tools/hands-unix.mjs", "icons/icon-192.png", "icons/icon-512.png"]) fs.copyFileSync(path.join(A, f), path.join(H, f));
fs.copyFileSync(path.join(A, "icons/icon-512.png"), path.join(__dirname, "icon.png"));
// (a Mac's own finder of names, for both kinds of Mac)
if (process.platform === "darwin") {
	const { execFileSync } = require("child_process"), out = path.join(H, "tools", "hands-mac"), made = ["arm64", "x86_64"].map((a) => { const o = out + "-" + a; execFileSync("swiftc", ["-O", "-target", a + "-apple-macos12.0", path.join(__dirname, "mac-hands.swift"), "-o", o], { stdio: "inherit" }); return o; });
	execFileSync("lipo", ["-create", ...made, "-output", out]); for (const m of made) fs.unlinkSync(m);
	fs.chmodSync(out, 0o755);
}
