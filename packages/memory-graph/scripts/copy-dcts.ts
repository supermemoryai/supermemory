import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const dist = join(import.meta.dirname, "..", "dist")

function walk(dir: string) {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name)
		const st = statSync(p)
		if (st.isDirectory()) walk(p)
		else if (name.endsWith(".d.ts")) {
			writeFileSync(p.slice(0, -5) + ".d.cts", readFileSync(p))
		}
	}
}

walk(dist)
console.log("Copied .d.ts declarations to .d.cts")
