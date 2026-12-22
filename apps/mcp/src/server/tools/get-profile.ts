import { z } from "zod"
import { optionalNamespaceSchema } from "../namespace"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { formatFactSection } from "../space-presentation"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import { getProfileOutputSchema } from "./output-schemas"
import { capResult, textContent, type ToolDeps } from "./types"

const bucketName = z
	.string()
	.max(64)
	.regex(/^[a-z0-9][a-z0-9_-]*$/)
	.refine(
		(name) => name !== "static" && name !== "dynamic",
		"Reserved bucket name",
	)

const buckets = z
	.array(bucketName)
	.min(1)
	.max(50)
	.refine(
		(names) => new Set(names).size === names.length,
		"Bucket names must be unique",
	)
	.optional()
	.describe(
		'Omit to discover all profile buckets and their facts. Pass 1–50 distinct names, e.g. ["preferences", "goals"], to narrow only the bucket section. Names cannot be static or dynamic.',
	)

export function register(
	deps: Pick<
		ToolDeps,
		"server" | "getClient" | "resolveNamespace" | "errorResult"
	>,
) {
	const inputSchema = z.object({
		namespace: optionalNamespaceSchema,
		...legacyNamespaceInput,
		buckets,
	})

	deps.server.registerTool(
		"get_profile",
		{
			title: "Get Profile",
			description:
				"Get stable and recent context plus all topic buckets for one space. Each bucket lists facts with IDs. IDs starting with aggregated_ are summaries, not individual memories for forget_memory. search_memory does not include the profile. Resolve a named space with list_spaces and pass namespace; otherwise use the active space. Use who_am_i for account identity and access.",
			inputSchema,
			outputSchema: getProfileOutputSchema,
			annotations: READ_ONLY_TOOL_ANNOTATIONS,
		},
		async (args) => {
			try {
				const namespace = await deps.resolveNamespace(namespaceArg(args))
				const { profile } = await deps
					.getClient(namespace)
					.getProfile(args.buckets)
				const structuredContent = withLegacyNamespace({ namespace, profile })

				const parts = [
					...formatFactSection(
						"Stable Context",
						profile.static,
						profile.static.length,
					),
					...formatFactSection(
						"Recent Context",
						profile.dynamic,
						profile.dynamic.length,
					),
				]

				for (const [name, facts] of Object.entries(profile.buckets)) {
					parts.push(`## Bucket: ${name}`)
					if (!facts.length) parts.push("No facts returned.")
					for (const { id, memory } of facts) {
						parts.push(`- [${id}] ${memory}`)
					}
				}

				if (!parts.length) {
					parts.push(
						args.buckets
							? "No profile facts returned for this selection."
							: "No profile facts are available for this space yet.",
					)
				}

				return capResult(
					{ content: [textContent(parts.join("\n"))], structuredContent },
					"Profile too large to return in full. Request fewer buckets by name or use search_memory for a specific fact.",
				)
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
