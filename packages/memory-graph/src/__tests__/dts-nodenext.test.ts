import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"

describe("d.ts NodeNext moduleResolution compatibility", () => {
	const distDir = resolve(__dirname, "../../dist")

	it("dist directory exists after build", () => {
		expect(existsSync(distDir)).toBe(true)
	})

	it("all relative import/export specifiers in dist/*.d.ts have explicit .js extensions", () => {
		if (!existsSync(distDir)) return

		const invalidSpecifiers: { file: string; specifier: string }[] = []

		function checkFile(filePath: string) {
			const content = readFileSync(filePath, "utf-8")
			const relativeMatches = [
				...content.matchAll(/\bfrom\s*["'](\.\.?\/[^"']+)["']/g),
				...content.matchAll(/\bimport\s*["'](\.\.?\/[^"']+)["']/g),
				...content.matchAll(/\bimport\s*\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g),
			]

			for (const match of relativeMatches) {
				const specifier = match[1]
				if (!specifier.endsWith(".js") && !specifier.endsWith(".json")) {
					invalidSpecifiers.push({ file: filePath, specifier })
				}
			}
		}

		function scanDir(dir: string) {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const fullPath = join(dir, entry.name)
				if (entry.isDirectory()) {
					scanDir(fullPath)
				} else if (entry.name.endsWith(".d.ts")) {
					checkFile(fullPath)
				}
			}
		}

		scanDir(distDir)
		expect(invalidSpecifiers).toEqual([])
	})

	it("root exports dist/index.d.ts, dist/mock-data.d.ts, and dist/server.d.ts use .js extensions", () => {
		if (!existsSync(distDir)) return

		const filesToCheck = [
			resolve(distDir, "index.d.ts"),
			resolve(distDir, "mock-data.d.ts"),
			resolve(distDir, "server.d.ts"),
		]

		for (const file of filesToCheck) {
			expect(existsSync(file)).toBe(true)
			const content = readFileSync(file, "utf-8")
			const matches = [
				...content.matchAll(/\bfrom\s*["'](\.\.?\/[^"']+)["']/g),
				...content.matchAll(/\bimport\s*["'](\.\.?\/[^"']+)["']/g),
				...content.matchAll(/\bimport\s*\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g),
			]
			for (const match of matches) {
				expect(match[1].endsWith(".js") || match[1].endsWith(".json")).toBe(
					true,
				)
			}
		}
	})
})
