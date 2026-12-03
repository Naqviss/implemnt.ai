/** @type {import('next').NextConfig} */
const nextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },

  async rewrites() {
    const backendUrl = process.env.NEXT_PUBLIC_BASE44_APP_BASE_URL;
    if (!backendUrl) return [];

    const { origin } = new URL(backendUrl);
    return {
      beforeFiles: [
        { source: '/api/apps/:path*', destination: `${origin}/api/apps/:path*` },
        { source: '/api/app-logs/:path*', destination: `${origin}/api/app-logs/:path*` },
      ],
    };
  },
};

export default nextConfig;
