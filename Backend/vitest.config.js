import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['tests/**/*.test.js'],
          exclude: [...configDefaults.exclude, 'tests/db/**'],
        },
      },
      {
        test: {
          name: 'db',
          include: ['tests/db/**/*.test.js'],
          fileParallelism: false,
        },
      },
    ],
  },
});
