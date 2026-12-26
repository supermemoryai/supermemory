import type { NextConfig } from "next"

const nextConfig: NextConfig = {
	reactCompiler: true,
	experimental: {
		extensionAlias: { ".js": [".ts", ".tsx", ".js"] },
	},
}

export default nextConfig
