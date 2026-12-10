import type { NextConfig } from "next";

const config: NextConfig = {
  // pdfkit ve prisma sunucu tarafında kalmalı (bundle'lanmasın)
  // PDF yazı tipleri çalışma anında dosyadan okunur; standalone çıktıya dahil et
  outputFileTracingIncludes: { "/**": ["./node_modules/@expo-google-fonts/**/*.ttf"] },
  serverExternalPackages: ["pdfkit", "@prisma/client", "bullmq", "iconv-lite"],
};
export default config;
