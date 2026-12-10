// Runs once when the Next.js server starts, before it serves a request (instrumentation.md, Next 16.4). The web app
// refuses to start on an invalid config, a database of another environment, or synthetic data in production.

export const register = async () => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { bootOrExit } = await import('./src/startup');
  const { setRuntime } = await import('./src/runtime');
  setRuntime(await bootOrExit('wfk-web'));
};
