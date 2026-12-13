'use strict';

window.__fdLayoutSignature = (pages, activePageId) =>
  JSON.stringify({
    activePageId,
    pages: pages.map((page) => ({
      ...page,
      controls: page.controls.map((control) =>
        Object.fromEntries(
          Object.entries(control).filter(([key]) => key !== 'value' && key !== 'active'),
        ),
      ),
    })),
  });
