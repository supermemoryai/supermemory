// Components
export { MemoryGraph } from "./components/memory-graph"
export { GraphCanvas } from "./components/graph-canvas"
export { Minimap } from "./components/minimap"

// Hooks
export { useGraphData } from "./hooks/use-graph-data"
export { useGraphTheme } from "./hooks/use-graph-theme"

// Engine classes (for advanced usage)
export { ForceSimulation } from "./canvas/simulation"
export { ViewportState } from "./canvas/viewport"
export { SpatialIndex } from "./canvas/hit-test"
export { VersionChainIndex } from "./canvas/version-chain"

export { graphPageToDocuments } from "./graph-page"

// Constants
export {
	DEFAULT_COLORS,
	DEFAULT_HOVER_POPOVER_Z_INDEX,
	DEFAULT_LABELS,
	FORCE_CONFIG,
	GRAPH_SETTINGS,
} from "./constants"

// Types
export type {
	MemoryGraphProps,
	MemoryGraphLabels,
	MemoryGraphLayering,
	GraphAppearance,
	ResolvedMemoryGraphLabels,
	GraphNode,
	GraphEdge,
	GraphEdgeType,
	GraphThemeColors,
	GraphCanvasProps,
	GraphApiDocument,
	GraphApiMemory,
	GraphApiEdge,
	DocumentNodeData,
	MemoryNodeData,
	ChainEntry,
} from "./types"

// API types
export type {
	DocumentWithMemories,
	MemoryEntry,
	GraphPage,
	GraphPageDocumentNode,
	GraphPageEdge,
	GraphPageMemoryNode,
	MemoryRelation,
} from "./api-types"
