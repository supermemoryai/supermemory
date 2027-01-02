import type { GraphThemeColors, ResolvedMemoryGraphLabels } from "./types.js"

export const DEFAULT_LABELS: ResolvedMemoryGraphLabels = {
	documentGroup: "Documents",
	documentTypeFallback: "document",
	documentSourceEdge: "Document source",
	documentToMemoryEdge: "Document to memory",
	memoryCount: (count: number) => `${count} memories`,
	documentIdLabel: "Document",
	viewDocument: "View document",
	goToDocument: "Go to document",
	nextDocument: "Next document",
	previousDocument: "Prev document",
	showMemory: "Go to memory",
	loadingMoreDocuments: (count: number) =>
		`Loading more documents... (${count})`,
	emptyGraph: "No memories yet",
}

export const DEFAULT_HOVER_POPOVER_Z_INDEX = 100

export const MEMORY_BORDER_KEYS = {
	forgotten: "memBorderForgotten",
	expiring: "memBorderExpiring",
	recent: "memBorderRecent",
	default: "memStrokeDefault",
} as const

export const FORCE_CONFIG = {
	linkStrength: {
		docMemory: 0.35,
		version: 0.6,
		docDocBase: 0.0,
		fallback: 0.05,
	},
	linkDistance: 300,
	docMemoryDistance: 240,
	docMemoryDistanceScale: 36,
	docMemoryDistanceMax: 560,
	chargeStrength: -2400,
	chargeTheta: 1.2,
	collisionRadius: { document: 80, memory: 48 },
	collisionStrength: 0.82,
	centeringStrength: 0.06,
	alphaDecay: 0.025,
	alphaMin: 0.001,
	velocityDecay: 0.45,
	alphaTarget: 0.3,
	settleMeanVelocity: 1,
	settleMaxVelocity: 3,
	settleStableTicks: 12,
	settleMaxTicks: 360,
	stillPixelsPerTick: 0.05,
	preSettleTicks: 150,
	densePreSettleTicks: 12,
}

export const WHEEL_ZOOM = {
	scrollRate: 0.003,
	pinchRate: 0.01,
	pinchMaxStep: 0.3,
	linePixels: 33,
	pagePixels: 800,
}

export const GRAPH_SETTINGS = {
	console: { initialZoom: 0.8, initialPanX: 0, initialPanY: 0 },
	consumer: { initialZoom: 0.5, initialPanX: 400, initialPanY: 300 },
}

export const ANIMATION = {
	dimDuration: 1500,
}

export const DEFAULT_COLORS: GraphThemeColors & { edgeDocument: string } = {
	bg: "#0f1419",
	docFill: "#1B1F24",
	docStroke: "#2A2F36",
	docInnerFill: "#13161A",
	memFill: "#0D2034",
	memFillHover: "#112840",
	memStrokeDefault: "#3B73B8",
	accent: "#3B73B8",
	textPrimary: "#ffffff",
	textSecondary: "#e2e8f0",
	textMuted: "#94a3b8",
	edgeDocument: "#64748B",
	edgeDerives: "#FBBF24",
	edgeUpdates: "#9B8AE6",
	edgeExtends: "#94A3B8",
	memBorderForgotten: "#EF4444",
	memBorderExpiring: "#F59E0B",
	memBorderRecent: "#10B981",
	glowColor: "#3B73B8",
	iconColor: "#3B73B8",
	popoverBg: "#1a1f29",
	popoverBorder: "#2A2F36",
	popoverTextPrimary: "#ffffff",
	popoverTextSecondary: "#e2e8f0",
	popoverTextMuted: "#94a3b8",
	controlBg: "#1a1f29",
	controlBorder: "#2A2F36",
}
