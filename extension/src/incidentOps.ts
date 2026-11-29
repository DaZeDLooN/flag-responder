// The kill switch and its restore, end to end, with no VS Code in it: the extension, the unit
// tests and the live end-to-end script (demo-app/e2e.mjs) all run this same code.
import { Environment, Experiment, FlagsmithClient, KillResult, errorText, idOf } from './api';

const TEST_SEGMENT = /^experiment-(\d+)-rollout$/;

/**
 * Turns a flag off for everyone in one environment: the default, every segment and identity
 * override, and any A/B test serving it (paused, so the broken period stays out of its results,
 * and its traffic taken away through the experiment's rollout).
 *
 * Users first: the overrides go off before the test is touched, and a refused step does not stop
 * the others. What failed comes back in `problems`. It only throws when Flagsmith could not be
 * read at all, and then it has changed nothing.
 */
export async function killEverywhere(client: FlagsmithClient, env: Environment, featureId: number): Promise<KillResult> {
  const raw = await client.turnOffEverywhere(env, featureId);
  const problems = [...(raw.problems ?? [])];

  // Which tests serve this flag: the ones whose system segment was still on (found from the
  // flag's own overrides, so a test started a moment ago is not missed), plus any running test.
  const ids = new Set<number>();
  for (const name of raw.testSegments ?? []) {
    const m = TEST_SEGMENT.exec(name);
    if (m) {
      ids.add(Number(m[1]));
    }
  }
  try {
    for (const x of await client.listExperiments(env)) {
      if (idOf(x.feature) === featureId && x.status === 'running') {
        ids.add(x.id);
      }
    }
  } catch {
    // Experimentation is switched off on this instance: there is no test to pause.
  }

  let pausedExperiment: KillResult['pausedExperiment'];
  for (const id of ids) {
    let x: Experiment;
    try {
      x = await client.getExperiment(env, id);
    } catch (err) {
      problems.push(`A/B test ${id}: ${errorText(err)}`);
      continue;
    }
    let paused = false;
    let trafficOff = false;
    if (x.experiment_rollout?.enabled) {
      try {
        await client.setExperimentTraffic(env, x, false);
        trafficOff = true;
      } catch (err) {
        problems.push(`taking traffic from A/B test "${x.name}": ${errorText(err)}`);
      }
    }
    if (x.status === 'running') {
      try {
        await client.pauseExperiment(env, x.id);
        paused = true;
      } catch (err) {
        problems.push(`pausing A/B test "${x.name}": ${errorText(err)}`);
      }
    }
    if ((paused || trafficOff) && !pausedExperiment) {
      pausedExperiment = { id: x.id, name: x.name, paused, trafficOff };
    }
  }
  return { ...raw, problems, pausedExperiment };
}

export interface RestoreOutcome extends KillResult {
  /** True when a write failed for a reason that may pass (worth keeping the plan to try again). */
  retry: boolean;
}

/**
 * Turns back on exactly what the kill switch turned off, and nothing else. Overrides deleted since
 * are skipped. An A/B test is resumed only if it is still paused (someone may have resumed it
 * already) and gets its traffic back only if it is still off; a test that was completed or deleted
 * since is left as it is and reported.
 */
export async function restoreEverywhere(
  client: FlagsmithClient,
  env: Environment,
  featureId: number,
  plan: KillResult,
): Promise<RestoreOutcome> {
  const raw = await client.restore(env, featureId, plan);
  const problems = [...(raw.problems ?? [])];
  let retry = problems.length > 0;
  let resumed: KillResult['pausedExperiment'];
  const test = plan.pausedExperiment;
  if (test) {
    let x: Experiment | undefined;
    try {
      x = await client.getExperiment(env, test.id);
    } catch (err) {
      problems.push(`A/B test "${test.name}" could not be read, so it was left as it is: ${errorText(err)}`);
      retry ||= !/ 404\b/.test(` ${errorText(err)}`);
    }
    if (x?.status === 'completed') {
      problems.push(`A/B test "${x.name}" was completed after the kill switch paused it, so it was left as it is`);
    } else if (x) {
      let trafficOn = false;
      let started = false;
      if (test.trafficOff && x.experiment_rollout && !x.experiment_rollout.enabled) {
        try {
          await client.setExperimentTraffic(env, x, true);
          trafficOn = true;
        } catch (err) {
          problems.push(`giving A/B test "${x.name}" its traffic back: ${errorText(err)}`);
          retry = true;
        }
      }
      if (test.paused && x.status === 'paused') {
        try {
          await client.startExperiment(env, x.id);
          started = true;
        } catch (err) {
          problems.push(`resuming A/B test "${x.name}": ${errorText(err)}`);
          retry = true;
        }
      }
      if (trafficOn || started) {
        resumed = { id: x.id, name: x.name, paused: started, trafficOff: trafficOn };
      }
    }
  }
  return { ...raw, problems, pausedExperiment: resumed, retry };
}
