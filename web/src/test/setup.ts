import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// findBy*/waitFor default to 1 s, which full parallel runs exceed on slower machines.
configure({ asyncUtilTimeout: 3000 });
