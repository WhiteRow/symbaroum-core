const MODULES = []

Hooks.on('init', () => {
    MODULES.forEach((cl) => {
      cl.register();
    });
  });