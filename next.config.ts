import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async headers() {
    return [{
      source: '/document-notifications.js',
      headers: [
        { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
        { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
        { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'" },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
      ],
    }];
  },
  outputFileTracingIncludes: {
    '/api/windows-installer': ['./release/DPHS-Documents-Setup.exe'],
  },
};

export default nextConfig;
