/** @type {import('next').NextConfig} */
const apiProxyTarget = process.env.API_PROXY_TARGET?.replace(/\/$/, '');

const nextConfig = {
  transpilePackages: ['@mirro/shared'],
  reactStrictMode: true,
  eslint: {
    ignoreDuringBuilds: true,
  },
  ...(apiProxyTarget
    ? {
        async rewrites() {
          return [
            {
              source: '/api/:path*',
              destination: `${apiProxyTarget}/api/:path*`,
            },
          ];
        },
      }
    : {}),
};

export default nextConfig;
