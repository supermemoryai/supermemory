import { z } from "zod"
import type { DocumentDetails } from "../client"
import { compactText, type DocumentSlice, formatDocument } from "../format"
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
	capResults,
	MAX_RESULT_CHARS,
	resultFits,
	textContent,
	type ToolDeps,
} from "./types"

const METADATA_LIMITS = [
	{ title: Number.POSITIVE_INFINITY, summary: 4_000 },
	{ title: 500, summary: 500 },
]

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
		capResults(
			deps,
			"This document's details are too large to return. Use search_memory to find the passage you need.",
			async (args: z.infer<typeof inputSchema>) => {
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const client = deps.getClient(namespace)
				const document = await client.getDocument(args.documentId)
				return documentResults(
					document,
					namespace,
					args.offset ?? 0,
					args.offset !== undefined,
				)
			},
		),
	)
}

// Yields the longest slice from offset that fits the cap with full metadata, then with trimmed metadata.
function* documentResults(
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

	for (const limits of METADATA_LIMITS) {
		const shown: DocumentDetails = {
			...document,
			title:
				document.title && document.title.length > limits.title
					? compactText(document.title, limits.title)
					: document.title,
			summary:
				document.summary == null
					? document.summary
					: compactText(document.summary, limits.summary),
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
					id: shown.id,
					title: shown.title,
					type: shown.type,
					status: shown.system.status,
					dreamingStatus: shown.system.dreamingStatus,
					createdAt: shown.system.createdAt,
					updatedAt: shown.system.updatedAt,
					summary: shown.summary,
					content: slice.content,
					contentTruncated: slice.nextOffset !== null,
					...(paged && {
						contentLength: slice.contentLength,
						nextOffset: slice.nextOffset,
					}),
				},
			})
			return {
				content: [textContent(formatDocument(shown, slice))],
				structuredContent,
			}
		}
		const fits = (end: number) => resultFits(resultFor(end))

		if (
			!full ||
			(full.length - offset <= MAX_RESULT_CHARS / 2 && fits(full.length))
		) {
			yield resultFor(full?.length ?? 0)
			continue
		}
		const boundary = (end: number) =>
			isHighSurrogate(full, end - 1) && isLowSurrogate(full, end)
				? end - 1
				: end
		let low = offset
		let high = Math.min(full.length - 1, offset + MAX_RESULT_CHARS)
		while (low < high) {
			const middle = Math.ceil((low + high) / 2)
			if (fits(boundary(middle))) low = middle
			else high = middle - 1
		}
		const end = boundary(low)
		if (end > offset) yield resultFor(end)
	}
}
