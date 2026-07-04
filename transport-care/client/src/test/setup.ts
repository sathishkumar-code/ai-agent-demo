import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// Unmount React trees after each test so DOM state does not leak between tests.
afterEach(() => {
  cleanup();
});
