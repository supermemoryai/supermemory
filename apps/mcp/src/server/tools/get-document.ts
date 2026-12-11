import { z } from "zod"
import type { DocumentDetails } from "../client"
import { type DocumentSlice, documentSummary, formatDocument } from "../format"
import { optionalNamespaceSchema } from "../namespace"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import {
	getDocumentOutputSchema,
	type GetDocumentOutput,
} from "./output-schemas"
import {
	MAX_RESULT_CHARS,
	resultChars,
	textContent,
	type ToolDeps,
} from "./types"

const isHighSurrogate = (text: string, index: number) =>
	/[\uD800-\uDBFF]/.test(text.charAt(index))

const isLowSurrogate = (text: string, index: number) =>
	/[\uDC00-\uDFFF]/.test(text.charAt(index))

export function register(deps: ToolDeps) {
	const inputSchema = z.object({
		documentId: z
			.string()
			.min(1, "Document ID is required")
			.max(255, "Document ID exceeds maximum length")
			.describe(
				"Document ID from list_documents, or the document ID shown on a search_memory or list_memories result. Memory IDs are not document IDs.",
			),
		offset: z
			.number()
			.int()
			.min(0)
			.optional()
			.describe(
				"Where to start reading content, in UTF-16 code units (default 0). Long content comes back in slices; pass nextOffset from the previous call to read the rest. Passing offset also returns contentLength and nextOffset.",
			),
		namespace: optionalNamespaceSchema,
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"get_document",
		{
			title: "Get Document",
			description:
				"Read one stored document by ID from one space, including its summary, available content, and memory extraction status (dreamingStatus) when available. Long content comes back in slices that fit client tool result limits: when contentTruncated is true, call again with the offset named in the text. Get document IDs from list_documents or from the document shown on a search_memory result. When the document is in a named space, resolve it with list_spaces and pass namespace; otherwise use the active space.",
			inputSchema,
			outputSchema: getDocumentOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const client = deps.getClient(namespace)
				const document = await client.getDocument(args.documentId)
				return documentResult(
					document,
					namespace,
					args.offset ?? 0,
					args.offset !== undefined,
				)
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}

// Returns the longest slice from offset whose whole result, both content copies included, fits the client limit.
function documentResult(
	document: DocumentDetails,
	namespace: string,
	offset: number,
	paged: boolean,
) {
	const full = document.content || null
	if (!full && offset > 0) {
		throw new Error("This document has no content to page through.")
	}
	if (full && offset >= full.length) {
		throw new Error(
			`Offset ${offset} is past the end of this document's content (${full.length} characters).`,
		)
	}
	if (
		full &&
		isLowSurrogate(full, offset) &&
		isHighSurrogate(full, offset - 1)
	) {
		throw new Error(
			`Offset ${offset} is inside a character; use ${offset - 1} or the nextOffset from the previous call.`,
		)
	}

	const resultFor = (end: number) => {
		const slice: DocumentSlice = {
			content: full ? full.slice(offset, end) : null,
			offset,
			contentLength: full?.length ?? 0,
			nextOffset: full && end < full.length ? end : null,
		}
		const structuredContent: GetDocumentOutput = withLegacyNamespace({
			namespace,
			document: {
				id: document.id,
				title: document.title,
				type: document.type,
				status: document.system.status,
				dreamingStatus: document.system.dreamingStatus,
				createdAt: document.system.createdAt,
				updatedAt: document.system.updatedAt,
				summary: documentSummary(document),
				content: slice.content,
				contentTruncated: slice.nextOffset !== null,
				...(paged && {
					contentLength: slice.contentLength,
					nextOffset: slice.nextOffset,
				}),
			},
		})
		return {
			content: [textContent(formatDocument(document, slice))],
			structuredContent,
		}
	}
	const fits = (end: number) => resultChars(resultFor(end)) <= MAX_RESULT_CHARS

	if (!full) return resultFor(0)
	let low = offset
	let high = Math.min(full.length, offset + MAX_RESULT_CHARS)
	while (low < high) {
		const middle = Math.ceil((low + high) / 2)
		if (fits(middle)) low = middle
		else high = middle - 1
	}
	let end = low
	if (end < full.length && isHighSurrogate(full, end - 1)) {
		end = end - 1 > offset ? end - 1 : end + 1
	}
	if (end === offset || !fits(end)) {
		throw new Error(
			"This document's title and summary are too large to return its content.",
		)
	}
	return resultFor(end)
}
