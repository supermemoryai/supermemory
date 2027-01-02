import * as d3 from "d3-force"
import type { DocumentNodeData, GraphEdge, GraphNode } from "../types.js"
import { FORCE_CONFIG } from "../constants.js"

export const DENSE_GRAPH_STATIC_THRESHOLD = 6000

export class ForceSimulation {
	private sim: d3.Simulation<GraphNode, GraphEdge> | null = null
	private holdingHeat = false
	viewZoom = 1

	init(nodes: GraphNode[], edges: GraphEdge[]): void {
		this.destroy()

		try {
			const structuralEdges = edges.filter((e) => e.edgeType !== "extends")

			this.sim = d3
				.forceSimulation<GraphNode>(nodes)
				.alphaDecay(FORCE_CONFIG.alphaDecay)
				.alphaMin(FORCE_CONFIG.alphaMin)
				.velocityDecay(FORCE_CONFIG.velocityDecay)

			this.sim.force(
				"link",
				d3
					.forceLink<GraphNode, GraphEdge>(structuralEdges)
					.id((d) => d.id)
					.distance((link) =>
						link.edgeType === "document"
							? getDocMemoryDistance(link)
							: FORCE_CONFIG.linkDistance,
					)
					.strength((link) => {
						if (link.edgeType === "document")
							return FORCE_CONFIG.linkStrength.docMemory
						if (link.edgeType === "updates")
							return FORCE_CONFIG.linkStrength.version
						return FORCE_CONFIG.linkStrength.fallback
					}),
			)

			this.sim.force(
				"charge",
				d3
					.forceManyBody<GraphNode>()
					.strength(FORCE_CONFIG.chargeStrength)
					.theta(FORCE_CONFIG.chargeTheta),
			)

			this.sim.force(
				"collide",
				d3
					.forceCollide<GraphNode>()
					.radius((d) =>
						d.type === "document"
							? FORCE_CONFIG.collisionRadius.document
							: FORCE_CONFIG.collisionRadius.memory,
					)
					.strength(FORCE_CONFIG.collisionStrength),
			)

			this.sim.force("x", d3.forceX().strength(FORCE_CONFIG.centeringStrength))
			this.sim.force("y", d3.forceY().strength(FORCE_CONFIG.centeringStrength))

			this.sim.stop()
			this.sim.alpha(1)
			const preSettleTicks =
				nodes.length > DENSE_GRAPH_STATIC_THRESHOLD
					? FORCE_CONFIG.densePreSettleTicks
					: FORCE_CONFIG.preSettleTicks
			for (let i = 0; i < preSettleTicks; i++) this.sim.tick()

			if (nodes.length > DENSE_GRAPH_STATIC_THRESHOLD) {
				this.stop()
			} else {
				this.settle()
			}
		} catch (e) {
			console.error("ForceSimulation.init failed:", e)
			this.destroy()
		}
	}

	update(nodes: GraphNode[], edges: GraphEdge[]): void {
		if (!this.sim) return
		this.sim.nodes(nodes)
		const linkForce = this.sim.force<d3.ForceLink<GraphNode, GraphEdge>>("link")
		if (linkForce)
			linkForce.links(edges.filter((e) => e.edgeType !== "extends"))
	}

	reheat(): void {
		this.holdingHeat = true
		this.sim?.on("tick.settle", null)
		this.sim?.alphaTarget(FORCE_CONFIG.alphaTarget).restart()
	}

	settle(): void {
		const sim = this.sim
		if (!sim || this.holdingHeat) return
		let ticks = 0
		let stableTicks = 0
		sim
			.alphaTarget(FORCE_CONFIG.alphaTarget)
			.on("tick.settle", () => {
				const { meanSquare, maxSquare } = measureVelocity(sim.nodes())
				const settled =
					sim.alpha() >= FORCE_CONFIG.alphaTarget * 0.9 &&
					meanSquare <= FORCE_CONFIG.settleMeanVelocity ** 2 &&
					maxSquare <= FORCE_CONFIG.settleMaxVelocity ** 2
				stableTicks = settled ? stableTicks + 1 : 0
				if (
					++ticks >= FORCE_CONFIG.settleMaxTicks ||
					stableTicks >= FORCE_CONFIG.settleStableTicks
				) {
					this.coolDown()
				}
			})
			.restart()
	}

	// Cooling lasts about 230 ticks, and the last ones move nodes too little to see.
	coolDown(): void {
		this.holdingHeat = false
		const sim = this.sim
		if (!sim) return
		let stillTicks = 0
		sim.alphaTarget(0).on("tick.settle", () => {
			const { maxSquare } = measureVelocity(sim.nodes())
			const still =
				Math.sqrt(maxSquare) * this.viewZoom <= FORCE_CONFIG.stillPixelsPerTick
			stillTicks = still ? stillTicks + 1 : 0
			if (stillTicks >= FORCE_CONFIG.settleStableTicks) this.stop()
		})
	}

	stop(): void {
		this.holdingHeat = false
		this.sim?.alphaTarget(0).alpha(0).on("tick.settle", null).stop()
	}

	isActive(): boolean {
		return (
			Math.max(this.sim?.alpha() ?? 0, this.sim?.alphaTarget() ?? 0) >
			FORCE_CONFIG.alphaMin
		)
	}

	destroy(): void {
		this.holdingHeat = false
		if (this.sim) {
			this.sim.stop()
			this.sim = null
		}
	}
}

function measureVelocity(nodes: GraphNode[]): {
	meanSquare: number
	maxSquare: number
} {
	let sum = 0
	let maxSquare = 0
	for (const node of nodes) {
		const square = (node.vx ?? 0) ** 2 + (node.vy ?? 0) ** 2
		sum += square
		maxSquare = Math.max(maxSquare, square)
	}
	return { meanSquare: sum / Math.max(1, nodes.length), maxSquare }
}

function getDocMemoryDistance(link: GraphEdge): number {
	const source = resolveNode(link.source)
	const target = resolveNode(link.target)
	const docNode =
		source?.type === "document"
			? source
			: target?.type === "document"
				? target
				: null
	const memoryCount =
		docNode != null ? (docNode.data as DocumentNodeData).memories.length : 1
	const distance =
		FORCE_CONFIG.docMemoryDistance +
		Math.sqrt(Math.max(1, memoryCount)) * FORCE_CONFIG.docMemoryDistanceScale
	return Math.min(FORCE_CONFIG.docMemoryDistanceMax, distance)
}

function resolveNode(endpoint: string | GraphNode): GraphNode | null {
	return typeof endpoint === "string" ? null : endpoint
}
