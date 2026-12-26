import { getLocalRepairPlan, prepareDispatch, type TaskPriority, type TaskNode } from '../algorithms/scheduler.ts';

export interface ExecutableTask extends TaskNode {
  run(results: ReadonlyMap<string, unknown>): Promise<unknown> | unknown;
}

export interface TaskExecutionEvent {
  kind: 'dispatch' | 'completed' | 'repair';
  taskIds: string[];
  /** Successful results still available immediately after a local repair. */
  preservedTaskIds?: string[];
  detail: string;
}

export interface TaskExecutionResult {
  results: Map<string, unknown>;
  events: TaskExecutionEvent[];
  repairRounds: number;
}

export interface TaskExecutionOptions {
  maxParallel: number;
  dispatch?: 'batch' | 'refill';
  priority?: TaskPriority;
  signal?: AbortSignal;
  maxRepairRounds?: number;
  /** Return false for failures that must not be retried, such as a timed-out call whose adapter may still be running. */
  shouldRetryFailure?(error: unknown, taskId: string): boolean;
  /** After all nodes finish, name failed nodes whose result did not pass validation. */
  verdict?(results: ReadonlyMap<string, unknown>): Promise<string[]> | string[];
  onEvent?(event: TaskExecutionEvent): void;
}

/**
 * Execute a DAG and repair only a failed node and its transitive consumers.
 * Independent upstream results are retained. A bounded repair count prevents
 * repeated bad data or a permanently failing tool from looping forever.
 */
export async function executeTaskGraph(
  tasks: readonly ExecutableTask[],
  options: TaskExecutionOptions,
): Promise<TaskExecutionResult> {
  if (tasks.length === 0) throw new Error('Task graph must contain at least one node');
  if (!Number.isInteger(options.maxParallel) || options.maxParallel < 1) {
    throw new Error('maxParallel must be a positive integer');
  }
  const maxRepairRounds = options.maxRepairRounds ?? 1;
  if (!Number.isInteger(maxRepairRounds) || maxRepairRounds < 0 || maxRepairRounds > 10) {
    throw new Error('maxRepairRounds must be between 0 and 10');
  }
  const dispatch = options.dispatch ?? 'refill';
  if (dispatch !== 'refill' && dispatch !== 'batch') throw Error('Unknown dispatch strategy');
  const nodeSpecs: TaskNode[] = tasks.map(({ id, dependsOn, anomalySeverity, estimatedCost }) =>
    ({ id, dependsOn, anomalySeverity, estimatedCost }));
  const readyTasks=prepareDispatch(nodeSpecs,options.priority);
  const byId = new Map(tasks.map(task => [task.id, task]));
  const results = new Map<string, unknown>();
  const events: TaskExecutionEvent[] = [];
  let repairRounds = 0;
  const emit = (event: TaskExecutionEvent) => {
    events.push(event);
    options.onEvent?.(event);
  };
  const scheduleRepair = (failedIds: string[], reason: string) => {
    const plan = getLocalRepairPlan(nodeSpecs, failedIds);
    for (const id of plan.rerunIds) results.delete(id);
    const preservedTaskIds = plan.preserveIds.filter(id => results.has(id));
    repairRounds += 1;
    emit({ kind: 'repair', taskIds: plan.rerunIds, preservedTaskIds,
      detail: `${reason} ${repairRounds}: rerun ${plan.rerunIds.join(', ')}; preserve ${preservedTaskIds.join(', ')}` });
  };

  type Outcome = { id:string; ok:true; value:unknown } | { id:string; ok:false; error:unknown };
  const pending = new Map<string,Promise<Outcome>>();

  function launch(ready: TaskNode[]) {
    if (!ready.length) return;
    const taskIds = ready.map(node=>node.id);
    emit({ kind:'dispatch',taskIds,detail:'Dispatch: '+taskIds.join(', ') });
    for (const {id} of ready) {
      // Preserve a stable upstream view even while unrelated nodes complete.
      const snapshot = new Map(results);
      const run = Promise.resolve().then(() => {
        options.signal?.throwIfAborted();
        return byId.get(id)!.run(snapshot);
      });
      pending.set(id,run.then<Outcome,Outcome>(
        value=>({id,ok:true,value}),error=>({id,ok:false,error})));
    }
  }

  try {
    while (true) {
      while (results.size < tasks.length) {
        options.signal?.throwIfAborted();
        launch(readyTasks(new Set(results.keys()),new Set(pending.keys()),options.maxParallel));
        if (!pending.size) throw Error('Task graph made no progress');
        let settled = dispatch === 'batch'
          ? await Promise.all(pending.values()) : [await Promise.race(pending.values())];
        if (settled.some(o=>!o.ok)) {
          // No new work after a failure until the already issued reads have drained.
          // This groups simultaneous faults and preserves independent successes.
          settled = await Promise.all(pending.values());
        }
        options.signal?.throwIfAborted();
        const failures: string[] = [];
        const reasons: string[] = [];
        const blocked: string[] = [];
        for (const outcome of settled) {
          const {id} = outcome;
          pending.delete(id);
          if (outcome.ok) {
            results.set(id,outcome.value);
            emit({kind:'completed',taskIds:[id],detail:'Completed: '+id});
          } else {
            const reason = id+': '+String(outcome.error);
            failures.push(id);
            reasons.push(reason);
            if (options.shouldRetryFailure?.(outcome.error,id) === false) blocked.push(reason);
          }
        }
        if (blocked.length) throw Error('Non-retryable task failure for: '+blocked.join('; '));
        if (failures.length) {
          if (repairRounds>=maxRepairRounds) throw Error('Repair budget exhausted for: '+reasons.join('; '));
          scheduleRepair(failures,'Repair');
        }
      }
      const failedIds = await options.verdict?.(new Map(results)) ?? [];
      options.signal?.throwIfAborted();
      if (!failedIds.length) return { results, events, repairRounds };
      if (repairRounds>=maxRepairRounds) throw Error('Repair budget exhausted after verdict for: '+failedIds.join(', '));
      scheduleRepair(failedIds,'Verdict repair');
    }
  } finally {
    if (pending.size) await Promise.all(pending.values());
  }
}
