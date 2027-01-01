import { expect, it, vi } from "vitest"
import { SpatialIndex } from "../canvas/hit-test.js"
import { InputHandler } from "../canvas/input-handler.js"
import { ViewportState } from "../canvas/viewport.js"

it.each([
	{ moveAt: 16, pause: 8, continues: true },
	{ moveAt: 195, pause: 10, continues: true },
	{ moveAt: 200, pause: 0, continues: false },
	{ moveAt: 16, pause: 199, continues: true },
	{ moveAt: 16, pause: 200, continues: false },
	{ moveAt: 16, pause: 500, continues: false },
])("pan for $moveAt ms, pause for $pause ms: inertia is $continues", ({
	moveAt,
	pause,
	continues,
}) => {
	const canvas = document.createElement("canvas")
	const viewport = new ViewportState()
	const handler = new InputHandler(canvas, viewport, new SpatialIndex(), {
		onNodeHover: vi.fn(),
		onNodeClick: vi.fn(),
		onNodeDragStart: vi.fn(),
		onNodeDragEnd: vi.fn(),
		onRequestRender: vi.fn(),
	})
	const now = vi.spyOn(performance, "now").mockReturnValue(0)
	try {
		canvas.dispatchEvent(new MouseEvent("mousedown", { clientX: 10 }))
		now.mockReturnValue(moveAt)
		canvas.dispatchEvent(new MouseEvent("mousemove", { clientX: 90 }))
		now.mockReturnValue(moveAt + pause)
		window.dispatchEvent(new MouseEvent("mouseup", { clientX: 90 }))

		expect(viewport.panX).toBe(80)
		expect(viewport.tick()).toBe(continues)
		if (continues) expect(viewport.panX).toBeGreaterThan(80)
		else expect(viewport.panX).toBe(80)
	} finally {
		now.mockRestore()
		handler.destroy()
	}
})
