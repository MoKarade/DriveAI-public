import { coverageConfigDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// App DriveAI — SPA React 19 + Vite 8 reliée à Firebase Auth/Firestore (`driveai`) + relais Cloud Run `/api/**`.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    env: { TZ: 'America/Toronto' },
    coverage: {
      provider: 'v8',
      allowExternal: false,
      include: ['src/**/*.{ts,tsx}'],
      exclude: [...coverageConfigDefaults.exclude, 'src/mockData.ts'],
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: 'coverage',
    },
  },
});
