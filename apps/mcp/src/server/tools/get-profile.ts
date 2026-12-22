import { z } from "zod"
import { jsonPrefixEnd } from "../format"
import { optionalNamespaceSchema } from "../namespace"
import {
	legacyNamespaceInput,
	namespaceArg,
	withLegacyNamespace,
} from "./compat"
import { formatFactSection } from "../space-presentation"
import { READ_ONLY_TOOL_ANNOTATIONS } from "./annotations"
import { getProfileOutputSchema, type GetProfileOutput } from "./output-schemas"
import {
	capResult,
	jsonByteLength,
	MAX_STRUCTURED_BYTES,
	textContent,
	type ToolDeps,
} from "./types"

const bucketName = z
	.string()
	.max(64)
	.regex(/^[a-z0-9][a-z0-9_-]*$/)
	.refine(
		(name) => name !== "static" && name !== "dynamic",
		"Reserved bucket name",
	)

const buckets = z
	.union([
		z
			.array(bucketName)
			.min(1)
			.max(50)
			.refine(
				(names) => new Set(names).size === names.length,
				"Bucket names must be unique",
			),
		z.literal("all"),
	])
	.optional()
	.describe(
		'Pass 1–50 unique names, e.g. ["preferences", "goals"], or the string "all" to discover names and read their facts. Omit for stable and recent context only. Names are 1–64 lowercase letters, digits, hyphens or underscores, starting with a letter or digit. static and dynamic are reserved.',
	)

function limitProfile(output: GetProfileOutput) {
	const size = jsonByteLength(output)
	if (size <= MAX_STRUCTURED_BYTES) return false

	const { profile } = output
	const sections = [
		profile.static,
		profile.dynamic,
		...Object.values(profile.buckets ?? {}),
	]
		.map((facts) => ({ facts, bytes: jsonByteLength(facts) - 2 }))
		.sort((a, b) => a.bytes - b.bytes)
	const overhead =
		size - sections.reduce((sum, section) => sum + section.bytes, 0)
	let remaining = MAX_STRUCTURED_BYTES - overhead
	const suffix = " ... [truncated]"
	for (const [i, { facts, bytes }] of sections.entries()) {
		let budget = Math.floor(remaining / (sections.length - i))
		remaining -= Math.min(bytes, budget)
		if (bytes <= budget) continue
		for (const [j, fact] of facts.entries()) {
			const cost = jsonByteLength(fact) + (j === 0 ? 0 : 1)
			if (cost + suffix.length + 3 > budget) {
				const end = jsonPrefixEnd(fact, 0, budget - suffix.length - 3)
				facts[j] = fact.slice(0, end).toWellFormed() + suffix
				facts.length = j + 1
				break
			}
			budget -= cost
		}
	}
	return true
}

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
				'Get stable and recent profile facts for one space. search_memory does not include this context. Pass buckets to also read facts by topic, or buckets: "all" to discover bucket names and facts in this profile. Long sections are truncated to fit a 24,000-byte structured result; request fewer buckets for more detail. Resolve a named space with list_spaces and pass namespace; otherwise use the active space. Use who_am_i for account identity and access.',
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
				const truncated = limitProfile(structuredContent)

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

				if (profile.buckets) {
					const entries = Object.entries(profile.buckets)
					if (!entries.length)
						parts.push("No buckets returned for this request.")
					for (const [name, facts] of entries) {
						const title = `Bucket: ${name}`
						parts.push(
							...(facts.length
								? formatFactSection(title, facts, facts.length)
								: [`## ${title}`, "No facts returned."]),
						)
					}
				} else if (parts.length === 0) {
					parts.push(
						"No profile facts are available in stable or recent context.",
					)
				}
				if (truncated) {
					parts.push("Long profile sections were truncated.")
				}
				return capResult(
					{ content: [textContent(parts.join("\n"))], structuredContent },
					"Profile too large. Request fewer buckets by name.",
				)
			} catch (error) {
				return deps.errorResult(error)
			}
		},
	)
}
