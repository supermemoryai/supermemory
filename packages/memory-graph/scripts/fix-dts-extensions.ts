import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"

/**
 * Appends explicit `.js` extensions to relative import/export/import() specifiers
 * in emitted `.d.ts` declaration files.
 *
 * This resolves TS2834 and enables seamless resolution for consumers using
 * `moduleResolution: "node16"` or `moduleResolution: "nodenext"` in ESM projects.
 */
function fixSpecifier(specifier: string, fileDir: string): string {
	if (!specifier.startsWith(".") && !specifier.startsWith("..")) {
		return specifier
	}

	// If it already has an extension, leave it untouched
	if (/\.(js|cjs|mjs|json|d\.ts)$/.test(specifier)) {
		return specifier
	}

	const resolvedFile = resolve(fileDir, `${specifier}.d.ts`)
	if (existsSync(resolvedFile)) {
		return `${specifier}.js`
	}

	const resolvedDirIndex = resolve(fileDir, specifier, "index.d.ts")
	if (existsSync(resolvedDirIndex)) {
		return `${specifier}/index.js`
	}

	// Fallback: append .js for relative specifiers
	return `${specifier}.js`
}

export function fixDtsExtensions(distDir: string): void {
	if (!existsSync(distDir)) {
		console.warn(`dist directory not found at ${distDir}`)
		return
	}

	function walkDir(dir: string): void {
		for (const entry of readdirSync(dir)) {
			const fullPath = join(dir, entry)
			const stat = statSync(fullPath)
			if (stat.isDirectory()) {
				walkDir(fullPath)
			} else if (entry.endsWith(".d.ts")) {
				processDtsFile(fullPath)
			}
		}
	}

	function processDtsFile(filePath: string): void {
		const fileDir = dirname(filePath)
		const content = readFileSync(filePath, "utf-8")

		let updated = content

		// from "..." or from '...'
		updated = updated.replace(
			/\bfrom\s*(["'])(\.\.?\/[^"']+)\1/g,
			(_, quote, specifier) =>
				`from ${quote}${fixSpecifier(specifier, fileDir)}${quote}`,
		)

		// import "..." or import '...'
		updated = updated.replace(
			/\bimport\s*(["'])(\.\.?\/[^"']+)\1/g,
			(_, quote, specifier) =>
				`import ${quote}${fixSpecifier(specifier, fileDir)}${quote}`,
		)

		// import("...") or import('...')
		updated = updated.replace(
			/\bimport\s*\(\s*(["'])(\.\.?\/[^"']+)\1\s*\)/g,
			(_, quote, specifier) =>
				`import(${quote}${fixSpecifier(specifier, fileDir)}${quote})`,
		)

		if (updated !== content) {
			writeFileSync(filePath, updated, "utf-8")
		}
	}

	walkDir(distDir)
	console.log(
		"Updated relative import specifiers in dist/*.d.ts with .js extensions for NodeNext compatibility.",
	)
}

const distDir = resolve(import.meta.dirname, "..", "dist")
fixDtsExtensions(distDir)
