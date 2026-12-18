import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { rewriteSpecifiers } from "../../scripts/fix-dts-extensions"

describe("rewriteSpecifiers", () => {
	let dir: string
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "dts-"))
		mkdirSync(join(dir, "a"))
		writeFileSync(join(dir, "a", "b.d.ts"), "")
		writeFileSync(join(dir, "a", "index.d.ts"), "")
	})
	afterEach(() => rmSync(dir, { recursive: true, force: true }))

	it("adds .js to file imports and /index.js to directory imports", () => {
		const file = join(dir, "index.d.ts")
		const src = [
			'import { X } from "./a/b"',
			'export * from "./a"',
			'export type Z = import("./a/b").X',
		].join("\n")
		expect(rewriteSpecifiers(src, file)).toBe(
			[
				'import { X } from "./a/b.js"',
				'export * from "./a/index.js"',
				'export type Z = import("./a/b.js").X',
			].join("\n"),
		)
	})

	it("leaves bare, already-suffixed and unresolvable specifiers alone", () => {
		const file = join(dir, "index.d.ts")
		const src = 'import "react"\nimport "./a/b.js"\nimport "./missing"'
		expect(rewriteSpecifiers(src, file)).toBe(src)
	})
})
