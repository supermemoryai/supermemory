import { afterEach, expect, it, vi } from "vitest"
import { saveViewCheckpoint } from "./viewCheckpoint"

afterEach(() => {
	vi.unstubAllGlobals()
})

it("tells the model a guided save returned a document ID", () => {
	const setWidgetState = vi.fn()
	vi.stubGlobal("window", { openai: { setWidgetState, widgetState: {} } })
	saveViewCheckpoint({
		view: "save-success",
		viewId: crypto.randomUUID(),
		id: "doc-1",
		namespace: "notes",
	})
	expect(setWidgetState).toHaveBeenCalledOnce()
	expect(setWidgetState.mock.calls[0]?.[0].modelContent).toBe(
		'A memory was saved to Supermemory space "notes" with document ID "doc-1".',
	)
})
