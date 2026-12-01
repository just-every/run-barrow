// Run related cases in one test while keeping each case's fixtures isolated.
export async function runScenarios(testContext, scenarios) {
 const failures = [];
 for (const [name, run] of scenarios) {
  const cleanups = [];
  const context = {
   after(cleanup) { cleanups.push(cleanup); },
   diagnostic(message) { testContext.diagnostic(message); },
  };
  try {
   await run(context);
  } catch (cause) {
   testContext.diagnostic(name + ': ' + (cause instanceof Error ? cause.message : String(cause)));
   failures.push(new Error(name, { cause }));
  }
  for (const cleanup of cleanups) {
   try {
    await cleanup();
   } catch (cause) {
    testContext.diagnostic('Fixture cleanup after ' + name + ': ' + (cause instanceof Error ? cause.message : String(cause)));
    failures.push(new Error('Fixture cleanup after ' + name, { cause }));
   }
  }
 }
 if (failures.length) throw new AggregateError(failures, failures.map(failure => failure.message).join('\n'));
}
