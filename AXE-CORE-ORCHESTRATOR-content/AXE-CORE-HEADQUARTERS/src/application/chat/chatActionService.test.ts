import { describe, expect, it } from 'vitest';
import { detectChatAction } from './chatActionService';

describe('chat workspace navigation', () => {
  it('opens the NorthSea desk from a natural show command', async () => {
    await expect(detectChatAction('show me the NorthSea desk')).resolves.toEqual({
      kind: 'navigate',
      path: '/northsea',
      label: 'NorthSea',
    });
  });

  it('opens NorthSea for deal language too', async () => {
    await expect(detectChatAction('show me the deals')).resolves.toEqual({
      kind: 'navigate',
      path: '/northsea',
      label: 'NorthSea',
    });
  });

  it('opens Personal Computer Use without involving an LLM', async () => {
    await expect(detectChatAction('show me my computer')).resolves.toEqual({
      kind: 'navigate',
      path: '/computer-use',
      label: 'Computer Use',
    });
  });

  it('opens Browser Use from the same command surface', async () => {
    await expect(detectChatAction('open browser use')).resolves.toEqual({
      kind: 'navigate',
      path: '/browser',
      label: 'Browser',
    });
  });

  it('does not steal map projection language such as New York', async () => {
    await expect(detectChatAction('show me New York')).resolves.toBeNull();
  });

  it('opens a website in the AXE browser instead of a curl task', async () => {
    await expect(detectChatAction('open de upcomers website')).resolves.toEqual({
      kind: 'open_url',
      url: 'https://duckduckgo.com/?q=!ducky%20upcomers',
    });
    await expect(detectChatAction('ga naar github.com')).resolves.toEqual({ kind: 'open_url', url: 'https://github.com' });
  });
});
