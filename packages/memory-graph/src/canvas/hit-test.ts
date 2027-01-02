import type { GraphNode } from "../types.js"

export class SpatialIndex {
	private grid = new Map<string, GraphNode[]>()
	private cellSize = 200
	private lastHash = 0

	rebuild(nodes: GraphNode[]): boolean {
		const hash = this.computeHash(nodes)
		if (hash === this.lastHash) return false
		this.lastHash = hash
		this.grid.clear()

		for (const node of nodes) {
			const key = `${Math.floor(node.x / this.cellSize)},${Math.floor(node.y / this.cellSize)}`
			let cell = this.grid.get(key)
			if (!cell) {
				cell = []
				this.grid.set(key, cell)
			}
			cell.push(node)
		}
		return true
	}

	// Ties go to the later node, which is drawn on top when two overlap.
	queryPoint(worldX: number, worldY: number, slack = 0): GraphNode | null {
		const cx = Math.floor(worldX / this.cellSize)
		const cy = Math.floor(worldY / this.cellSize)
		const cells = 1 + Math.ceil(slack / this.cellSize)
		let nearest: GraphNode | null = null
		let nearestGap = Number.POSITIVE_INFINITY

		for (let dx = -cells; dx <= cells; dx++) {
			for (let dy = -cells; dy <= cells; dy++) {
				const cell = this.grid.get(`${cx + dx},${cy + dy}`)
				if (!cell) continue

				for (const node of cell) {
					const gap = gapToNode(node, worldX, worldY)
					if (gap > slack || gap > nearestGap) continue
					nearest = node
					nearestGap = gap
				}
			}
		}
		return nearest
	}

	private computeHash(nodes: GraphNode[]): number {
		let hash = nodes.length
		for (const n of nodes) {
			// Use finer granularity (10x) to detect sub-pixel movements
			// and incorporate a simple string hash of the ID to avoid
			// false matches when nodes swap positions
			let idHash = 0
			for (let i = 0; i < n.id.length; i++) {
				idHash = ((idHash << 5) - idHash + n.id.charCodeAt(i)) | 0
			}
			hash = (hash * 31 + idHash) | 0
			hash = (hash * 31 + (Math.round(n.x * 10) | 0)) | 0
			hash = (hash * 31 + (Math.round(n.y * 10) | 0)) | 0
		}
		return hash
	}
}

// 0 anywhere inside the drawn shape: documents are squares, memories are round.
function gapToNode(node: GraphNode, wx: number, wy: number): number {
	const halfSize = node.size * 0.5
	const dx = Math.abs(wx - node.x)
	const dy = Math.abs(wy - node.y)
	if (node.type === "document")
		return Math.hypot(Math.max(0, dx - halfSize), Math.max(0, dy - halfSize))
	return Math.max(0, Math.hypot(dx, dy) - halfSize)
}
