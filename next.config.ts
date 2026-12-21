import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Vinext also parses API multipart POSTs through its progressive-action
  // guard. Keep the framework ceiling aligned with the Worker request limit.
  // Agent gallery uploads separately cap display and preview at 5 and 1 MiB.
  experimental: {
    serverActions: { bodySizeLimit: "21mb" },
  },
};

export default nextConfig;
