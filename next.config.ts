import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Exclude PDF rendering packages from the server bundle — pdfjs-dist
  // resolves its worker (pdf.worker.mjs) relative to its own module path,
  // which breaks when bundled into .next chunks
  serverExternalPackages: ["canvas", "pdf-to-img", "pdfjs-dist", "@napi-rs/canvas", "heic-convert", "libheif-js"],
};

export default nextConfig;
