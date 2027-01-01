// What failed, said where anyone can read it (GitHub shows a job's log only to people signed in, its notes to everyone)
import { readdirSync, readFileSync } from "node:fs";
const dir = process.argv[2] || "out"; let n = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith(".txt"))) {
	const t = readFileSync(dir + "/" + f, "utf8").trim(), bad = t.split(/\n(?=FAIL|ok )/).filter((x) => x.startsWith("FAIL"));
	const all = bad.length ? bad : /PASSED|DONE/.test(t) && !/log/.test(f) ? [] : [t.slice(-1500) || "(nothing was written)"];
	for (const b of all.slice(0, 5)) if (n++ < 9) console.log("::error title=" + f + "::" + b.slice(0, 1400).replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A"));
}
if (!n) console.log("nothing failed");
