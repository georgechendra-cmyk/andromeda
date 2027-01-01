// the helper and the icons, put beside the app before it's built
const fs = require("fs"), path = require("path"), A = path.join(__dirname, "..", ".."), H = path.join(__dirname, "hands");
fs.mkdirSync(path.join(H, "tools"), { recursive: true }); fs.mkdirSync(path.join(H, "icons"), { recursive: true });
for (const f of ["tools/connector.mjs", "tools/hands-unix.mjs", "icons/icon-192.png", "icons/icon-512.png"]) fs.copyFileSync(path.join(A, f), path.join(H, f));
fs.copyFileSync(path.join(A, "icons/icon-512.png"), path.join(__dirname, "icon.png"));
