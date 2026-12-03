export type HistoryRelation = "updates" | "extends" | "derives" | (string & {})

export interface FoldHistoryRelatedItem {
	id?: string
	relation?: HistoryRelation
	version?: number | null
	memory?: string
	eventDate?: string
	metadata?: Record<string, unknown>
	updatedAt?: string
	createdAt?: string
	system?: {
		updatedAt?: string
		createdAt?: string
	}
	included?: {
		related?: {
			parents?: FoldHistoryRelatedItem[]
			children?: FoldHistoryRelatedItem[]
			siblings?: FoldHistoryRelatedItem[]
		}
	}
}

export interface FoldHistoryInputItem {
	id?: string
	memory?: string
	chunk?: string
	text?: string
	similarity?: number
	isLatest?: boolean
	isInference?: boolean
	eventDate?: string
	createdAt?: string
	updatedAt?: string
	metadata?: Record<string, unknown>
	system?: {
		createdAt?: string
		updatedAt?: string
	}
	related?: {
		parents?: FoldHistoryRelatedItem[]
		children?: FoldHistoryRelatedItem[]
		siblings?: FoldHistoryRelatedItem[]
	}
	included?: {
		document?: {
			id?: string
			title?: string | null
			type?: string | null
			metadata?: Record<string, unknown>
			summary?: string | null
			system?: {
				createdAt?: string
				updatedAt?: string
			}
		}
		related?: {
			parents?: FoldHistoryRelatedItem[]
			children?: FoldHistoryRelatedItem[]
			siblings?: FoldHistoryRelatedItem[]
		}
	}
}

export interface FoldHistoryOptions {
	maxChars?: number
	limit?: number
}

export interface FoldHistoryResult {
	text: string
	body: string
	footer: string
	supersededCount: number
	hitResultCap: boolean
	truncated: boolean
}

const DEFAULT_MAX_CHARS = 20_000
const ISO_DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/
const TIMEZONE_SUFFIX = /(?:Z|[+-]\d{2}:?\d{2})$/i

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined
}

function asString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim().length > 0
		? value.trim()
		: undefined
}

export function normalizeDate(value: unknown): string | undefined {
	const raw = asString(value)
	if (!raw) return undefined

	const isoMatch = ISO_DATE_PREFIX.exec(raw)
	if (isoMatch?.[1]) {
		return isoMatch[1]
	}

	const normalized = TIMEZONE_SUFFIX.test(raw) ? raw : `${raw} UTC`
	const parsed = new Date(normalized)
	if (!Number.isNaN(parsed.getTime())) {
		return parsed.toISOString().slice(0, 10)
	}

	const fallback = new Date(raw)
	if (!Number.isNaN(fallback.getTime())) {
		return fallback.toISOString().slice(0, 10)
	}

	return undefined
}

function extractMetadataDate(metadata: unknown): string | undefined {
	const md = asRecord(metadata)
	if (!md) return undefined

	const sessionDate = normalizeDate(md.sessionDate)
	if (sessionDate) return sessionDate

	const date = normalizeDate(md.date)
	if (date) return date

	const temporal = asRecord(md.temporalContext)
	if (temporal) {
		const docDate = normalizeDate(temporal.documentDate)
		if (docDate) return docDate
	}

	return undefined
}

export function resolveEventDate(
	item: FoldHistoryInputItem,
): string | undefined {
	const preResolved = normalizeDate(item.eventDate)
	if (preResolved) return preResolved

	const doc = item.included?.document
	const docMd = asRecord(doc?.metadata)
	if (docMd) {
		const docSessionDate = normalizeDate(docMd.sessionDate)
		if (docSessionDate) return docSessionDate
		const docDate = normalizeDate(docMd.date)
		if (docDate) return docDate
	}

	const itemMd = asRecord(item.metadata)
	if (itemMd) {
		const sessionDate = normalizeDate(itemMd.sessionDate)
		if (sessionDate) return sessionDate
		const date = normalizeDate(itemMd.date)
		if (date) return date
		const temporal = asRecord(itemMd.temporalContext)
		if (temporal) {
			const docDate = normalizeDate(temporal.documentDate)
			if (docDate) return docDate
		}
	}

	return (
		normalizeDate(doc?.system?.createdAt) ??
		normalizeDate(item.system?.updatedAt ?? item.updatedAt) ??
		normalizeDate(item.system?.createdAt ?? item.createdAt)
	)
}

export function resolveRelatedEventDate(
	item: FoldHistoryRelatedItem,
): string | undefined {
	return (
		normalizeDate(item.eventDate) ??
		extractMetadataDate(item.metadata) ??
		normalizeDate(item.system?.updatedAt ?? item.updatedAt) ??
		normalizeDate(item.system?.createdAt ?? item.createdAt)
	)
}

function normalizeMemoryKey(text: string): string {
	return text.trim().replace(/\s+/g, " ").toLowerCase()
}

function getItemText(item: FoldHistoryInputItem): string {
	return (item.memory ?? item.chunk ?? item.text ?? "").trim()
}

function getNodeKey(id: string | undefined, text: string): string {
	return id && id.trim().length > 0
		? `id:${id}`
		: `txt:${normalizeMemoryKey(text)}`
}

interface ChainNode {
	key: string
	text: string
	eventDate?: string
	version?: number | null
	isLatest?: boolean
	order: number
}

interface ExtraNode {
	key: string
	relation: "EXTENDS" | "DERIVES"
	text: string
	eventDate?: string
	order: number
}

interface Chain {
	rank: number
	updates: ChainNode[]
	extras: ExtraNode[]
}

function compareChainNodes(a: ChainNode, b: ChainNode): number {
	const dateA = a.eventDate ?? ""
	const dateB = b.eventDate ?? ""
	if (dateA !== dateB) {
		if (!dateA) return -1
		if (!dateB) return 1
		return dateA.localeCompare(dateB)
	}

	const verA = a.version ?? 0
	const verB = b.version ?? 0
	if (verA !== verB) {
		return verA - verB
	}

	if (a.isLatest !== b.isLatest) {
		if (a.isLatest === false) return -1
		if (b.isLatest === false) return 1
	}

	return a.order - b.order
}

function formatChain(chain: Chain): {
	text: string
	supersededCount: number
} {
	const sorted = [...chain.updates].sort(compareChainNodes)
	const lines: string[] = []
	let supersededCount = 0

	for (let i = 0; i < sorted.length; i++) {
		const node = sorted[i]
		if (!node) continue
		const dateLabel = node.eventDate ?? "unknown"
		const isSuperseded =
			node.isLatest === false || (i < sorted.length - 1 && sorted.length > 1)
		const tag = isSuperseded ? "SUPERSEDED" : "CURRENT"
		if (isSuperseded) {
			supersededCount++
		}
		const prefix = i === 0 ? "" : "  -> "
		lines.push(`${prefix}[${dateLabel} | ${tag}] ${node.text}`)
	}

	for (const extra of chain.extras) {
		const dateLabel = extra.eventDate ?? "unknown"
		lines.push(`  + [${dateLabel} | ${extra.relation}] ${extra.text}`)
	}

	return {
		text: lines.join("\n"),
		supersededCount,
	}
}

function buildFooter(supersededCount: number, hitResultCap: boolean): string {
	const parts: string[] = []
	if (supersededCount > 0) {
		parts.push(`${supersededCount} superseded version(s) shown`)
	}
	if (hitResultCap) {
		parts.push("result cap hit")
	}
	return parts.join(" · ")
}

function renderChains(
	chains: Chain[],
	hitResultCap: boolean,
): { body: string; footer: string; text: string; supersededCount: number } {
	let supersededCount = 0
	const renderedChains: string[] = []

	for (const chain of chains) {
		if (chain.updates.length === 0) continue
		const formatted = formatChain(chain)
		renderedChains.push(formatted.text)
		supersededCount += formatted.supersededCount
	}

	const body = renderedChains.join("\n\n")
	const footer = buildFooter(supersededCount, hitResultCap)
	const text = footer && body ? `${body}\n\n${footer}` : body || footer

	return { body, footer, text, supersededCount }
}

function isNodeCurrent(node: ChainNode, index: number, total: number): boolean {
	if (node.isLatest === false) return false
	if (index < total - 1 && total > 1) return false
	return true
}

function enforceBudget(
	chains: Chain[],
	maxChars: number,
	hitResultCap: boolean,
): {
	body: string
	footer: string
	text: string
	supersededCount: number
	truncated: boolean
} {
	let working = chains.map((chain) => ({
		...chain,
		updates: [...chain.updates].sort(compareChainNodes),
		extras: [...chain.extras],
	}))

	let rendered = renderChains(working, hitResultCap)
	if (rendered.text.length <= maxChars) {
		return { ...rendered, truncated: false }
	}

	const truncated = true

	// 1. Drop EXTENDS / DERIVES extras first (from lowest-ranked chains backwards)
	for (let c = working.length - 1; c >= 0; c--) {
		const chain = working[c]
		if (!chain) continue
		while (chain.extras.length > 0 && rendered.text.length > maxChars) {
			chain.extras.pop()
			rendered = renderChains(working, hitResultCap)
		}
		if (rendered.text.length <= maxChars) {
			return { ...rendered, truncated }
		}
	}

	// 2. Drop oldest [SUPERSEDED] nodes next, keeping [CURRENT] intact
	for (let c = working.length - 1; c >= 0; c--) {
		const chain = working[c]
		if (!chain) continue
		while (chain.updates.length > 1 && rendered.text.length > maxChars) {
			const idx = chain.updates.findIndex(
				(node, i) => !isNodeCurrent(node, i, chain.updates.length),
			)
			if (idx === -1) break
			chain.updates.splice(idx, 1)
			rendered = renderChains(working, hitResultCap)
		}
		if (rendered.text.length <= maxChars) {
			return { ...rendered, truncated }
		}
	}

	// 3. Drop lowest-ranked entire chains if still over budget
	while (working.length > 1 && rendered.text.length > maxChars) {
		working = working.slice(0, -1)
		rendered = renderChains(working, hitResultCap)
	}

	if (rendered.text.length <= maxChars) {
		return { ...rendered, truncated }
	}

	// 4. Hard-slice if even a single [CURRENT] item exceeds maxChars
	const footer = rendered.footer
	const footerReserve = footer ? footer.length + 2 : 0
	const bodyBudget = Math.max(0, maxChars - footerReserve)
	if (bodyBudget === 0) {
		const sliced = rendered.text.slice(0, maxChars)
		return {
			body: sliced,
			footer: "",
			text: sliced,
			supersededCount: 0,
			truncated,
		}
	}

	const slicedBody =
		bodyBudget > 3
			? `${rendered.body.slice(0, bodyBudget - 3)}...`
			: rendered.body.slice(0, bodyBudget)
	const text = footer ? `${slicedBody}\n\n${footer}` : slicedBody
	return {
		body: slicedBody,
		footer,
		text: text.slice(0, maxChars),
		supersededCount: rendered.supersededCount,
		truncated,
	}
}

export function foldHistory(
	results: FoldHistoryInputItem[],
	options?: FoldHistoryOptions,
): FoldHistoryResult {
	const maxChars = options?.maxChars ?? DEFAULT_MAX_CHARS
	const hitResultCap =
		options?.limit !== undefined && results.length >= options.limit

	if (results.length === 0) {
		const footer = buildFooter(0, hitResultCap)
		const text = footer.slice(0, maxChars)
		return {
			text,
			body: "",
			footer: text,
			supersededCount: 0,
			hitResultCap,
			truncated: footer.length > maxChars,
		}
	}

	// Track top-level keys so related nodes that also appear at top-level
	// are not duplicated as extras under another chain.
	const topLevelKeys = new Set<string>()
	const topLevelByKey = new Map<
		string,
		{ item: FoldHistoryInputItem; index: number }
	>()

	for (let i = 0; i < results.length; i++) {
		const item = results[i]
		if (!item) continue
		const text = getItemText(item)
		if (!text) continue
		const key = getNodeKey(item.id, text)
		if (!topLevelKeys.has(key)) {
			topLevelKeys.add(key)
			topLevelByKey.set(key, { item, index: i })
		}
	}

	const globalVisited = new Set<string>()
	const chains: Chain[] = []
	let orderCounter = 0

	for (let i = 0; i < results.length; i++) {
		const rootItem = results[i]
		if (!rootItem) continue
		const rootText = getItemText(rootItem)
		if (!rootText) continue

		const rootKey = getNodeKey(rootItem.id, rootText)
		if (globalVisited.has(rootKey)) continue

		const updatesMap = new Map<string, ChainNode>()
		const extrasMap = new Map<string, ExtraNode>()
		const localVisited = new Set<string>()

		const addUpdateNode = (
			key: string,
			text: string,
			eventDate: string | undefined,
			version: number | null | undefined,
			isLatest: boolean | undefined,
		) => {
			globalVisited.add(key)
			if (!updatesMap.has(key)) {
				updatesMap.set(key, {
					key,
					text,
					eventDate,
					version,
					isLatest,
					order: orderCounter++,
				})
			}
		}

		addUpdateNode(
			rootKey,
			rootText,
			resolveEventDate(rootItem),
			undefined,
			rootItem.isLatest,
		)

		const queue: Array<{
			related?: {
				parents?: FoldHistoryRelatedItem[]
				children?: FoldHistoryRelatedItem[]
				siblings?: FoldHistoryRelatedItem[]
			}
		}> = [{ related: rootItem.related ?? rootItem.included?.related }]

		while (queue.length > 0) {
			const current = queue.shift()
			const relGroup = current?.related
			if (!relGroup) continue

			const allRelated = [
				...(relGroup.parents ?? []),
				...(relGroup.children ?? []),
				...(relGroup.siblings ?? []),
			]

			for (const rel of allRelated) {
				const relText = (rel.memory ?? "").trim()
				if (!relText) continue
				const relKey = getNodeKey(rel.id, relText)

				if (localVisited.has(relKey)) continue
				localVisited.add(relKey)

				const relation = rel.relation ?? "updates"

				if (relation === "updates") {
					// If this related node is also a top-level hit, merge it into this chain
					// so both versions appear together once.
					if (globalVisited.has(relKey) && !updatesMap.has(relKey)) {
						continue
					}
					const topMatch = topLevelByKey.get(relKey)
					addUpdateNode(
						relKey,
						relText,
						topMatch
							? resolveEventDate(topMatch.item)
							: resolveRelatedEventDate(rel),
						rel.version,
						topMatch ? topMatch.item.isLatest : undefined,
					)
					if (topMatch) {
						queue.push({
							related: topMatch.item.related ?? topMatch.item.included?.related,
						})
					}
					if (rel.included?.related) {
						queue.push({ related: rel.included.related })
					}
				} else if (relation === "extends" || relation === "derives") {
					// Never repeat a top-level hit or already-placed node as an extra.
					if (
						topLevelKeys.has(relKey) ||
						globalVisited.has(relKey) ||
						extrasMap.has(relKey)
					) {
						continue
					}
					globalVisited.add(relKey)
					extrasMap.set(relKey, {
						key: relKey,
						relation: relation === "extends" ? "EXTENDS" : "DERIVES",
						text: relText,
						eventDate: resolveRelatedEventDate(rel),
						order: orderCounter++,
					})
					if (rel.included?.related) {
						queue.push({ related: rel.included.related })
					}
				}
			}
		}

		chains.push({
			rank: i,
			updates: Array.from(updatesMap.values()),
			extras: Array.from(extrasMap.values()),
		})
	}

	return {
		...enforceBudget(chains, maxChars, hitResultCap),
		hitResultCap,
	}
}
