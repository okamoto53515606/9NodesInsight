import type {NextConfig} from 'next';
import path from 'node:path';

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ['@google/genai'],
  // 親ディレクトリの lockfile を拾ってプロジェクトルートを誤検出するのを防ぐ
  turbopack: {
    root: path.resolve(process.cwd()),
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'placehold.co',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;
