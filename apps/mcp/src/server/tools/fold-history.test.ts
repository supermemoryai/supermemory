import { describe, expect, it } from "vitest"
import {
	foldHistory,
	type FoldHistoryInputItem,
	resolveEventDate,
} from "./fold-history"

describe("foldHistory", () => {
	it("folds contradiction/reversal chains chronologically with SUPERSEDED and CURRENT tags", () => {
		const results: FoldHistoryInputItem[] = [
			{
				id: "m3",
				memory: "Rolled auth sessions back to Postgres due to eviction bugs",
				isLatest: true,
				system: { updatedAt: "2025-05-18T12:00:00Z" },
				included: {
					document: {
						id: "d3",
						metadata: { sessionDate: "2025-05-18" },
					},
					related: {
						parents: [
							{
								id: "m1",
								relation: "updates",
								version: 1,
								memory: "Team chose Postgres for auth sessions",
								metadata: { sessionDate: "2025-01-12" },
								system: { updatedAt: "2025-01-12T10:00:00Z" },
							},
							{
								id: "m2",
								relation: "updates",
								version: 2,
								memory: "Switched auth sessions to Redis for speed",
								metadata: { sessionDate: "2025-03-04" },
								system: { updatedAt: "2025-03-04T10:00:00Z" },
							},
						],
						children: [],
						siblings: [],
					},
				},
			},
		]

		const folded = foldHistory(results)
		expect(folded.supersededCount).toBe(2)
		expect(folded.hitResultCap).toBe(false)
		expect(folded.truncated).toBe(false)
		expect(folded.body).toBe(
			[
				"[2025-01-12 | SUPERSEDED] Team chose Postgres for auth sessions",
				"  -> [2025-03-04 | SUPERSEDED] Switched auth sessions to Redis for speed",
				"  -> [2025-05-18 | CURRENT] Rolled auth sessions back to Postgres due to eviction bugs",
			].join("\n"),
		)
		expect(folded.footer).toBe("2 superseded version(s) shown")
		expect(folded.text).toBe(`${folded.body}\n\n${folded.footer}`)
	})

	it("preserves historical before state when a forgotten memory is returned", () => {
		const results: FoldHistoryInputItem[] = [
			{
				id: "s2",
				memory: "Moved old sneakers to the garage rack",
				isLatest: true,
				metadata: { sessionDate: "2025-04-02" },
				system: { updatedAt: "2025-04-02T09:00:00Z" },
				included: {
					related: {
						parents: [
							{
								id: "s1",
								relation: "updates",
								version: 1,
								memory: "Kept old sneakers in the hallway closet",
								metadata: { sessionDate: "2025-01-10" },
								system: { updatedAt: "2025-01-10T09:00:00Z" },
							},
						],
						children: [],
						siblings: [],
					},
				},
			},
		]

		const folded = foldHistory(results)
		expect(folded.body).toContain(
			"[2025-01-10 | SUPERSEDED] Kept old sneakers in the hallway closet",
		)
		expect(folded.body).toContain(
			"-> [2025-04-02 | CURRENT] Moved old sneakers to the garage rack",
		)
		expect(folded.supersededCount).toBe(1)
	})

	it("deduplicates multi-hop EXTENDS/DERIVES and never repeats top-level hits", () => {
		const results: FoldHistoryInputItem[] = [
			{
				id: "m1",
				memory: "Uses TypeScript for backend services",
				isLatest: true,
				metadata: { sessionDate: "2025-02-01" },
				included: {
					related: {
						parents: [],
						children: [
							{
								id: "m2",
								relation: "extends",
								memory: "Prefers strict tsconfig settings",
								metadata: { sessionDate: "2025-02-05" },
								system: { updatedAt: "2025-02-05T00:00:00Z" },
								included: {
									related: {
										children: [
											{
												id: "m3",
												relation: "derives",
												memory: "Avoids explicit any in reviews",
												metadata: { sessionDate: "2025-02-06" },
												system: { updatedAt: "2025-02-06T00:00:00Z" },
											},
											{
												id: "m_top",
												relation: "extends",
												memory: "Already a top-level hit",
												metadata: { sessionDate: "2025-02-07" },
												system: { updatedAt: "2025-02-07T00:00:00Z" },
											},
										],
									},
								},
							},
						],
						siblings: [
							{
								id: "m2",
								relation: "extends",
								memory: "Prefers strict tsconfig settings",
								metadata: { sessionDate: "2025-02-05" },
								system: { updatedAt: "2025-02-05T00:00:00Z" },
							},
						],
					},
				},
			},
			{
				id: "m_top",
				memory: "Already a top-level hit",
				isLatest: true,
				metadata: { sessionDate: "2025-02-07" },
			},
		]

		const folded = foldHistory(results)
		expect(folded.body.match(/Prefers strict tsconfig settings/g)?.length).toBe(
			1,
		)
		expect(folded.body.match(/Avoids explicit any in reviews/g)?.length).toBe(1)
		expect(folded.body.match(/Already a top-level hit/g)?.length).toBe(1)
		expect(folded.body).toContain(
			"  + [2025-02-05 | EXTENDS] Prefers strict tsconfig settings",
		)
		expect(folded.body).toContain(
			"  + [2025-02-06 | DERIVES] Avoids explicit any in reviews",
		)
	})

	it("terminates cleanly on flat mutual and nested cyclic related references", () => {
		const a: FoldHistoryInputItem = {
			id: "a",
			memory: "Fact A",
			isLatest: false,
			metadata: { sessionDate: "2025-01-01" },
			included: {
				related: {
					parents: [],
					children: [
						{
							id: "b",
							relation: "updates",
							memory: "Fact B",
							metadata: { sessionDate: "2025-01-02" },
							system: { updatedAt: "2025-01-02T00:00:00Z" },
							included: {
								related: {
									parents: [
										{
											id: "a",
											relation: "updates",
											memory: "Fact A",
											metadata: { sessionDate: "2025-01-01" },
											system: { updatedAt: "2025-01-01T00:00:00Z" },
										},
									],
								},
							},
						},
					],
					siblings: [],
				},
			},
		}

		const folded = foldHistory([a])
		expect(folded.body).toBe(
			"[2025-01-01 | SUPERSEDED] Fact A\n  -> [2025-01-02 | CURRENT] Fact B",
		)
	})

	it("follows event-date priority over ingestion createdAt", () => {
		const item: FoldHistoryInputItem = {
			id: "d1",
			memory: "Event date test",
			system: {
				createdAt: "2026-01-01T00:00:00Z",
				updatedAt: "2026-01-02T00:00:00Z",
			},
			metadata: {
				sessionDate: "2025-06-10",
				date: "2025-06-11",
			},
			included: {
				document: {
					metadata: {
						sessionDate: "2025-06-01",
						date: "2025-06-02",
					},
					system: {
						createdAt: "2026-01-03T00:00:00Z",
					},
				},
			},
		}

		expect(resolveEventDate(item)).toBe("2025-06-01")
		expect(
			resolveEventDate({
				...item,
				included: {
					document: {
						metadata: { date: "2025-06-02" },
						system: { createdAt: "2026-01-03T00:00:00Z" },
					},
				},
			}),
		).toBe("2025-06-02")
		expect(
			resolveEventDate({
				memory: "fallback",
				metadata: { temporalContext: { documentDate: "2025-07-15T12:00:00Z" } },
				system: { createdAt: "2026-01-01T00:00:00Z" },
			}),
		).toBe("2025-07-15")
	})

	it("enforces hard maxChars budget keeping CURRENT intact first and computes supersededCount from rendered nodes", () => {
		const results: FoldHistoryInputItem[] = [
			{
				id: "c3",
				memory: "Current choice is Postgres",
				isLatest: true,
				metadata: { sessionDate: "2025-05-18" },
				included: {
					related: {
						parents: [
							{
								id: "c1",
								relation: "updates",
								version: 1,
								memory: "First choice was SQLite with a long explanation",
								metadata: { sessionDate: "2025-01-01" },
								system: { updatedAt: "2025-01-01T00:00:00Z" },
							},
							{
								id: "c2",
								relation: "updates",
								version: 2,
								memory: "Second choice was Redis with a long explanation",
								metadata: { sessionDate: "2025-03-01" },
								system: { updatedAt: "2025-03-01T00:00:00Z" },
							},
						],
						children: [
							{
								id: "e1",
								relation: "extends",
								memory: "Extra detail that should be dropped first",
								metadata: { sessionDate: "2025-05-19" },
								system: { updatedAt: "2025-05-19T00:00:00Z" },
							},
						],
						siblings: [],
					},
				},
			},
		]

		const maxChars = 150
		const folded = foldHistory(results, { maxChars })
		expect(folded.truncated).toBe(true)
		expect(folded.text.length).toBeLessThanOrEqual(maxChars)
		expect(folded.body).toContain("Current choice is Postgres")
		expect(folded.body).not.toContain(
			"Extra detail that should be dropped first",
		)
		// Rendered superseded count must match what is actually in the body
		const renderedSuperseded = (folded.body.match(/\| SUPERSEDED\]/g) ?? [])
			.length
		expect(folded.supersededCount).toBe(renderedSuperseded)
	})

	it("sets hitResultCap and compact footer when results reach limit", () => {
		const results: FoldHistoryInputItem[] = [
			{
				id: "1",
				memory: "One",
				isLatest: true,
				metadata: { sessionDate: "2025-01-01" },
			},
			{
				id: "2",
				memory: "Two",
				isLatest: false,
				metadata: { sessionDate: "2025-01-02" },
			},
		]

		const folded = foldHistory(results, { limit: 2 })
		expect(folded.hitResultCap).toBe(true)
		expect(folded.supersededCount).toBe(1)
		expect(folded.footer).toBe("1 superseded version(s) shown · result cap hit")
	})
})
