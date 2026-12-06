import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Hyperlane's kit is used only by /api/solbridge and must not be bundled
  serverExternalPackages: ["@hyperlane-xyz/sdk", "@hyperlane-xyz/utils"],
  reactStrictMode: true,
  images: { unoptimized: true },
};

export default nextConfig;
