// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('~/routes/_index', () => ({
  default: function MockIndex() {
    return <div data-testid="bolt-index-route">Bolt Index</div>;
  },
}));

vi.mock('react-toastify', () => ({
  ToastContainer: () => null,
}));

vi.mock('@unocss/reset/tailwind-compat.css', () => ({}));
vi.mock('react-toastify/dist/ReactToastify.css', () => ({}));
vi.mock('~/styles/index.scss', () => ({}));
vi.mock('virtual:uno.css', () => ({}));

describe('BoltWorkbench Nimi web entry', () => {
  beforeEach(() => {
    vi.resetModules();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-color-theme');
    document.documentElement.style.removeProperty('--nimi-shell-tone');
    document.documentElement.style.removeProperty('--nimi-shell-surface-tone');
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState({}, '', '/');
  });

  it('renders Index without 404 when loaded at /index.html and sets --nimi-shell-tone', async () => {
    window.history.replaceState({}, '', '/index.html');

    const { default: BoltWorkbench } = await import('./workbench');
    const { getByTestId } = render(<BoltWorkbench />);

    await waitFor(() => {
      expect(getByTestId('bolt-index-route')).toBeTruthy();
    });

    const tone = document.documentElement.style.getPropertyValue('--nimi-shell-tone');
    expect(['dark', 'light']).toContain(tone);
    expect(document.documentElement.style.getPropertyValue('--nimi-shell-surface-tone')).toBe('');
  });
});
