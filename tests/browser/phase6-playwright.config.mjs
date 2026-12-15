import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: ['phase6-online-forms.spec.mjs', 'phase6-crossword-recovery.spec.mjs', 'phase6-mandible-game.spec.mjs', 'phase6-cutover.spec.mjs', 'phase6-attendance.spec.mjs', 'phase6-gradebook.spec.mjs', 'phase6-exams-omr.spec.mjs', 'phase6-deletion.spec.mjs', 'phase6-bank.spec.mjs', 'phase6-workspace.spec.mjs', 'phase6-joint-attendance.spec.mjs', 'phase6-student-join.spec.mjs', 'phase6-student-experience.spec.mjs', 'phase6-classroom31-projection.spec.mjs', 'phase6-classroom-live-dock.spec.mjs', 'phase6-groups-compact.spec.mjs', 'phase6-justifications.spec.mjs'],
  timeout: 45_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['line'], ['json', { outputFile: 'test-results/phase6-results.json' }]],
  use: {
    baseURL: 'http://127.0.0.1:4174',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'iphone-webkit', use: { ...devices['iPhone 15 Pro'] } },
  ],
  webServer: {
    command: 'node tests/browser/phase6-server.mjs',
    cwd: '../..',
    port: 4174,
    reuseExistingServer: !process.env.CI,
    timeout: 15_000,
  },
});
