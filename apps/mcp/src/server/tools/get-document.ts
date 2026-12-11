import { z } from "zod"
import type { DocumentDetails } from "../client"
import {
	clipText,
	type DocumentSlice,
	formatDocument,
	jsonPrefixEnd,
} from "../format"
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
	capResult,
	jsonByteLength,
	MAX_STRUCTURED_BYTES,
	textContent,
	type ToolDeps,
} from "./types"

const TOO_LARGE =
	"This document's details are too large to return. Use search_memory in the same space to find the passage you need."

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
				"Character position to start reading from. Pass 0 on the first call, then nextOffset from the previous result.",
			),
		namespace: optionalNamespaceSchema,
		...legacyNamespaceInput,
	})

	deps.server.registerTool(
		"get_document",
		{
			title: "Get Document",
			description:
				"Read one stored document by ID from one space, including its summary, available content, and memory extraction status (dreamingStatus) when available. Long documents come back in parts of up to 24 KB: pass offset (0 on the first call) and, while nextOffset is not null, call again with offset set to nextOffset. To find one passage, use search_memory in the same space instead of reading every part. Get document IDs from list_documents or from the document shown on a search_memory result. When the document is in a named space, resolve it with list_spaces and pass namespace; otherwise use the active space.",
			inputSchema,
			outputSchema: getDocumentOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const client = deps.getClient(namespace)
				const document = await client.getDocument(args.documentId)
				return capResult(
					documentResult(document, namespace, args.offset),
					TOO_LARGE,
				)
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}

function documentResult(
	document: DocumentDetails,
	namespace: string,
	requestedOffset: number | undefined,
) {
	const full = document.content ? document.content.toWellFormed() : null
	let offset = requestedOffset ?? 0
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
		/[\uDC00-\uDFFF]/.test(full.charAt(offset)) &&
		/[\uD800-\uDBFF]/.test(full.charAt(offset - 1))
	) {
		offset -= 1
	}
	const shown: DocumentDetails = {
		...document,
		title: document.title && clipText(document.title, 500),
		summary: document.summary && clipText(document.summary, 4_000),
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
				...(requestedOffset !== undefined && {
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
	if (!full) return resultFor(0)
	const envelope = jsonByteLength(resultFor(offset).structuredContent)
	const end = jsonPrefixEnd(full, offset, MAX_STRUCTURED_BYTES - envelope - 20)
	if (end === offset) throw new Error(TOO_LARGE)
	return resultFor(end)
}
