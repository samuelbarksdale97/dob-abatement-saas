import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    '/api/parse': ['./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'],
    '/api/inngest': ['./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'],
    '/api/parse/duplicate': ['./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'],
  },
  // Exclude canvas (optional pdfjs-dist dep) from server bundle
  serverExternalPackages: ["canvas", "pdfjs-dist"],
};

export default nextConfig;
