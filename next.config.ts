import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // `npm run local` ayrı klasöre derler: testnet sürümüyle (npm run dev) yan yana çalışabilsin
  distDir: process.env.DROPT_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
