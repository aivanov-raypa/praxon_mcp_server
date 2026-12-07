import { configDefaults, defineConfig } from 'vitest/config';

// The interface (admin-ui/) has its own project and tests: `npm run admin-ui:test`.
export default defineConfig({ test: { exclude: [...configDefaults.exclude, 'admin-ui/**'] } });
