import { defineConfig, loadEnv } from 'vite';
import { createDashboardApi } from './server/dashboard-api.js';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['ITICK_', 'ZONES_', 'TELEGRAM_', 'SIGNAL_']);
  function configure(server) {
    const api = createDashboardApi(env);
    server.middlewares.use(api);
    server.httpServer?.once('close', api.close);
  }
  return {
    server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.data/**', '**/zones.json', '**/zones-*.tmp', '**/signal-history.json', '**/signal-history-*.tmp'] } },
    plugins: [{
      name: 'market-data-api',
      configureServer: configure,
      configurePreviewServer: configure,
    }],
  };
});
