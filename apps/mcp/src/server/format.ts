import {
	DREAMING_STATUSES,
	type DreamingStatus,
	type KnownDreamingStatus,
} from "../shared/types"
import type {
	DocumentDetails,
	DocumentsListResponse,
	MemoryEntriesResponse,
} from "./client"

const MAX_LIST_FIELD_CHARS = 500

export function compactText(
	value: string,
	maxChars = MAX_LIST_FIELD_CHARS,
): string {
	const text = value.replace(/\s+/g, " ").trim()
	return text.length > maxChars
		? `${text.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/, "")} ... [truncated]`
		: text
}

const TRUNCATED = " ... [truncated]"

// UTF-8 bytes a code point takes once JSON.stringify escapes it; a lone surrogate is costed as the U+FFFD it is sent as.
function jsonBytes(code: number): number {
	if (
		code === 0x22 ||
		code === 0x5c ||
		(code >= 0x08 && code <= 0x0d && code !== 0x0b)
	) {
		return 2
	}
	if (code < 0x20) return 6
	if (code < 0x80) return 1
	if (code < 0x800) return 2
	return code < 0x10000 ? 3 : 4
}

export function jsonPrefixEnd(
	text: string,
	start: number,
	maxBytes: number,
): number {
	let end = start
	let bytes = 0
	while (end < text.length) {
		const code = text.codePointAt(end) ?? 0
		bytes += jsonBytes(code)
		if (bytes > maxBytes) break
		end += code > 0xffff ? 2 : 1
	}
	return end
}

export function clipText(value: string, maxBytes: number): string {
	const text = value.toWellFormed()
	return jsonPrefixEnd(text, 0, maxBytes) === text.length
		? text
		: `${text.slice(0, jsonPrefixEnd(text, 0, maxBytes - TRUNCATED.length))}${TRUNCATED}`
}

function day(value: string | null | undefined): string {
	return value?.slice(0, 10) ?? ""
}

const MEMORY_EXTRACTION_LABELS: Record<KnownDreamingStatus, string> = {
	dreaming: "in progress",
	done: "done",
	failed: "failed",
}

function memoryExtractionLabel(status: DreamingStatus): string {
	const known = DREAMING_STATUSES.find((value) => value === status)
	return known ? MEMORY_EXTRACTION_LABELS[known] : status
}

function paginationSummary(
	currentPage: number,
	totalPages: number,
	totalItems: number,
	singularItemName: string,
	pluralItemName: string,
): string {
	const itemName = totalItems === 1 ? singularItemName : pluralItemName
	return `page ${currentPage} of ${totalPages}, ${totalItems} ${itemName} total`
}

export function formatDocumentsList(response: DocumentsListResponse): string {
	const { documents, pagination } = response

	if (documents.length === 0) {
		return pagination.currentPage > 1
			? `No documents on page ${pagination.currentPage} (${pagination.totalPages} page${pagination.totalPages === 1 ? "" : "s"} total).`
			: "No documents stored yet."
	}

	const blocks = documents.map((document) => {
		const title = document.title?.trim() || "(untitled)"
		const lines = [
			`- [${document.id}] "${title}" (${document.type}, ${document.status}, ${day(document.createdAt)})`,
		]
		if (document.dreamingStatus) {
			lines.push(
				`  Memory extraction: ${memoryExtractionLabel(document.dreamingStatus)}`,
			)
		}
		if (document.summary?.trim()) {
			lines.push(`  Summary: ${compactText(document.summary)}`)
		}
		return lines.join("\n")
	})

	const parts = [
		`${documents.length} document${documents.length === 1 ? "" : "s"} (${paginationSummary(
			pagination.currentPage,
			pagination.totalPages,
			pagination.totalItems,
			"document",
			"documents",
		)}), newest first.`,
		"",
		blocks.join("\n\n"),
		"",
		"Use get_document with a document ID to read its content.",
	]

	if (pagination.currentPage < pagination.totalPages) {
		parts.push(
			`More available - call list_documents with page: ${pagination.currentPage + 1}.`,
		)
	}

	return parts.join("\n")
}

export function formatMemoryEntriesList(
	response: MemoryEntriesResponse,
): string {
	const { memoryEntries, pagination } = response
	const activeEntries = memoryEntries.filter(
		(entry) => entry.isForgotten !== true && entry.isLatest !== false,
	)

	if (activeEntries.length === 0) {
		return pagination.currentPage > 1
			? `No active memories on page ${pagination.currentPage} (${pagination.totalPages} page${pagination.totalPages === 1 ? "" : "s"} total).`
			: "No active memories stored yet."
	}

	const blocks = activeEntries.map((entry) => {
		const lines = [`- [${entry.id}] ${compactText(entry.memory)}`]
		const details = [
			`version ${entry.version}`,
			`updated ${day(entry.updatedAt)}`,
		]
		if (entry.history && entry.history.length > 0) {
			details.push(
				`${entry.history.length} previous ${
					entry.history.length === 1 ? "version" : "versions"
				}`,
			)
		}
		lines.push(`  ${details.join(" | ")}`)
		if (entry.documentIds && entry.documentIds.length > 0) {
			lines.push(`  Source documents: ${entry.documentIds.join(", ")}`)
		}
		return lines.join("\n")
	})

	const parts = [
		`${activeEntries.length} active memor${activeEntries.length === 1 ? "y" : "ies"} (${paginationSummary(
			pagination.currentPage,
			pagination.totalPages,
			pagination.totalItems,
			"memory entry",
			"memory entries",
		)}), newest first.`,
		"",
		blocks.join("\n\n"),
	]

	if (pagination.currentPage < pagination.totalPages) {
		parts.push(
			"",
			`More available - call list_memories with page: ${pagination.currentPage + 1}.`,
		)
	}

	return parts.join("\n")
}

export interface DocumentSlice {
	content: string | null
	offset: number
	contentLength: number
	nextOffset: number | null
}

export function formatDocument(
	document: DocumentDetails,
	slice: DocumentSlice,
): string {
	const title = document.title?.trim() || "(untitled)"
	const parts = [
		`# ${title}`,
		`Document ID: ${document.id}`,
		`Type: ${document.type}`,
		`Status: ${document.system.status}`,
		...(document.system.dreamingStatus
			? [
					`Memory extraction: ${memoryExtractionLabel(document.system.dreamingStatus)}`,
				]
			: []),
		`Created: ${document.system.createdAt}`,
		`Updated: ${document.system.updatedAt}`,
	]

	if (document.summary?.trim()) {
		parts.push("", "## Summary", compactText(document.summary, 4_000))
	}

	const { content, offset, contentLength, nextOffset } = slice
	if (content) {
		parts.push("", "## Content", content)
		if (offset > 0 || nextOffset !== null) {
			parts.push(
				"",
				`[Characters ${offset}-${offset + content.length} of ${contentLength}. ${
					nextOffset === null
						? "End of document."
						: `More available - call get_document with offset: ${nextOffset}.`
				}]`,
			)
		}
	} else {
		parts.push("", "No document content is available.")
	}

	return parts.join("\n")
}
