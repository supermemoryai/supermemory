/**
 * tsc (moduleResolution: bundler) emits extensionless relative specifiers in
 * .d.ts files, which resolve to `any` for consumers on node16/nodenext.
 * Rewrites them to explicit `.js` / `/index.js` paths after the build.
 *
 * Usage: bun run scripts/fix-dts-extensions.ts [distDir]
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(["'])(\.{1,2}\/[^"']*)\2/g

export function rewriteSpecifiers(source: string, file: string): string {
	return source.replace(SPECIFIER, (match, prefix, quote, spec) => {
		if (/\.(c|m)?js$|\.json$|\.css$/.test(spec)) return match
		const target = resolve(dirname(file), spec)
		if (existsSync(`${target}.d.ts`)) return `${prefix}${quote}${spec}.js${quote}`
		if (existsSync(join(target, "index.d.ts"))) {
			return `${prefix}${quote}${spec.replace(/\/$/, "")}/index.js${quote}`
		}
		return match
	})
}

function walk(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const full = join(dir, name)
		return statSync(full).isDirectory() ? walk(full) : full.endsWith(".d.ts") ? [full] : []
	})
}

if (import.meta.main) {
	const dist = resolve(process.argv[2] ?? join(import.meta.dirname, "..", "dist"))
	for (const file of walk(dist)) {
		const before = readFileSync(file, "utf-8")
		const after = rewriteSpecifiers(before, file)
		if (after !== before) writeFileSync(file, after)
	}
}
