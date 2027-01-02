import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { SpatialIndex } from "../canvas/hit-test.js"
import { InputHandler } from "../canvas/input-handler.js"
import { ViewportState } from "../canvas/viewport.js"
import type { GraphNode } from "../types.js"

function makeNode(id: string, x: number, y: number): GraphNode {
	return {
		id,
		type: "document",
		x,
		y,
		data: {
			id,
			title: id,
			summary: null,
			type: "text",
			createdAt: "2026-01-01",
			updatedAt: "2026-01-01",
			memories: [],
		},
		size: 40,
		borderColor: "#fff",
		isHovered: false,
		isDragging: false,
	}
}

let canvas: HTMLCanvasElement
let viewport: ViewportState
let handler: InputHandler
let clicks: Array<string | null>
let hovers: Array<string | null>
let drags: string[]

const mouse = (type: string, clientX: number, clientY: number) =>
	canvas.dispatchEvent(
		new MouseEvent(type, { clientX, clientY, button: 0, bubbles: true }),
	)

const click = (x: number, y: number, releaseX = x, releaseY = y) => {
	mouse("mousedown", x, y)
	if (releaseX !== x || releaseY !== y) mouse("mousemove", releaseX, releaseY)
	mouse("mouseup", releaseX, releaseY)
	mouse("click", releaseX, releaseY)
}

const wheel = (init: WheelEventInit) => {
	const before = viewport.zoom
	const event = new WheelEvent("wheel", { cancelable: true, ...init })
	Object.defineProperty(event, "ctrlKey", { value: init.ctrlKey ?? false })
	canvas.dispatchEvent(event)
	return viewport.zoom / before
}

beforeEach(() => {
	canvas = document.createElement("canvas")
	document.body.appendChild(canvas)
	viewport = new ViewportState(0, 0, 0.1)
	clicks = []
	hovers = []
	drags = []
	const index = new SpatialIndex()
	index.rebuild([makeNode("a", 1000, 1000), makeNode("b", 1100, 1000)])
	handler = new InputHandler(canvas, viewport, index, {
		onNodeHover: (id) => hovers.push(id),
		onNodeClick: (id) => clicks.push(id),
		onNodeDragStart: (id) => drags.push(id),
		onNodeDragEnd: () => {},
		onRequestRender: () => {},
	})
})

afterEach(() => {
	handler.destroy()
	canvas.remove()
})

describe("InputHandler click target, with 4 px nodes at (100, 100) and (110, 100)", () => {
	it("selects a node from up to 6 px beyond its edge", () => {
		click(93, 100)
		click(91, 100)
		expect(clicks).toEqual(["a", null])
	})

	it("selects the nearest node when two are in reach", () => {
		click(104, 100)
		click(106, 100)
		expect(clicks).toEqual(["a", "b"])
	})

	it("keeps the reach in screen pixels when zoomed in", () => {
		viewport.zoomImmediate(10, 0, 0)
		click(975, 1000)
		click(973, 1000)
		expect(clicks).toEqual(["a", null])
	})

	it("shows a grab cursor in reach but hovers only the node itself", () => {
		mouse("mousemove", 94, 100)
		expect(canvas.style.cursor).toBe("grab")
		expect(hovers).toEqual([])
		mouse("mousemove", 100, 100)
		mouse("mousemove", 50, 50)
		expect(canvas.style.cursor).toBe("default")
		expect(hovers).toEqual(["a", null])
	})

	it("still selects when the pointer shakes during a near click", () => {
		click(95, 100, 93, 101)
		expect(clicks).toEqual(["a"])
		expect(drags).toEqual([])
	})

	it("pans instead of dragging when the press only comes near a node", () => {
		click(95, 100, 135, 120)
		expect(drags).toEqual([])
		expect(clicks).toEqual([])
		expect(viewport.panX).toBe(40)
		expect(viewport.panY).toBe(20)
	})

	it("drags a node when the press lands on it", () => {
		click(100, 100, 140, 120)
		expect(drags).toEqual(["a"])
		expect(clicks).toEqual([])
		expect(viewport.panX).toBe(0)
	})
})

describe("InputHandler wheel zoom", () => {
	it("zooms by the distance scrolled, however the browser splits it", () => {
		const whole = wheel({ deltaY: -60 })
		viewport.zoomImmediate(1 / whole, 0, 0)
		let split = 1
		for (let i = 0; i < 6; i++) split *= wheel({ deltaY: -10 })
		expect(whole).toBeGreaterThan(1)
		expect(split).toBeCloseTo(whole, 10)
	})

	it("returns to the same zoom after scrolling back", () => {
		viewport.zoomImmediate(5, 0, 0)
		wheel({ deltaY: -120 })
		wheel({ deltaY: 120 })
		expect(viewport.zoom).toBeCloseTo(0.5, 10)
	})

	it("zooms one mouse notch by about a third, in pixels or lines", () => {
		const pixels = wheel({ deltaY: -100 })
		const lines = wheel({ deltaY: -3, deltaMode: 1 })
		expect(pixels).toBeCloseTo(1.35, 2)
		expect(lines).toBeCloseTo(pixels, 1)
	})

	it("follows the fingers during a trackpad pinch", () => {
		const spread = 1.2
		const factor = wheel({ deltaY: -100 * Math.log(spread), ctrlKey: true })
		expect(factor).toBeCloseTo(spread, 10)
	})

	it("does not leap when ctrl is held with a mouse wheel", () => {
		const plain = wheel({ deltaY: -100 })
		const ctrl = wheel({ deltaY: -100, ctrlKey: true })
		expect(ctrl).toBeCloseTo(plain, 10)
	})

	it("stays inside the zoom limits", () => {
		wheel({ deltaY: -100_000 })
		expect(viewport.zoom).toBe(5)
		wheel({ deltaY: 100_000 })
		expect(viewport.zoom).toBe(0.1)
	})

	it("pans on a mostly horizontal scroll", () => {
		const factor = wheel({ deltaX: 30, deltaY: 10 })
		expect(factor).toBe(1)
		expect(viewport.panX).toBe(-30)
	})
})
