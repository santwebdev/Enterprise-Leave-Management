import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readConfig } from './server/config';

const config = readConfig();

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/client', emptyOutDir: true },
  server: {
    port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3000' },
    fs: { deny: [
      '.env', '.env.*', '*.{crt,pem,key}', '**/.git/**',
      '**/data/**', '**/backups/**', '**/certs/**', '**/*.sqlite*', '**/*.db*',
      config.databasePath.replaceAll('\\', '/') + '*', config.backupDir.replaceAll('\\', '/') + '/**',
    ] },
  },
});
