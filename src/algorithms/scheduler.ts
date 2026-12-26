/** A diagnosis step. Severity is a number from 0 to 1, not a probability. */
export interface TaskNode {
  id: string;
  dependsOn: readonly string[];
  anomalySeverity: number;
  /** Relative execution cost, such as an estimated number of tool calls. */
  estimatedCost: number;
}

export interface LocalRepairPlan {
  /** Failed nodes and every node that consumes their output. */
  rerunIds: string[];
  /** Independent or upstream results that remain valid. */
  preserveIds: string[];
}

interface TaskGraph {
  nodes: readonly TaskNode[];
  byId: Map<string, TaskNode>;
  dependents: Map<string, Set<string>>;
}

function buildTaskGraph(nodes: readonly TaskNode[]): TaskGraph {
  if (nodes.length === 0) throw new Error('Task graph must contain at least one node');
  const byId = new Map<string, TaskNode>();
  const dependents = new Map<string, Set<string>>();

  for (const node of nodes) {
    if (!node.id?.trim()) throw new Error('Task id must not be empty');
    if (byId.has(node.id)) throw new Error(`Duplicate task id: ${node.id}`);
    if (!Number.isFinite(node.anomalySeverity) || node.anomalySeverity < 0 || node.anomalySeverity > 1) {
      throw new Error(`Invalid anomaly severity for ${node.id}`);
    }
    if (!Number.isFinite(node.estimatedCost) || node.estimatedCost <= 0) {
      throw new Error(`Invalid estimated cost for ${node.id}`);
    }
    byId.set(node.id, node);
    dependents.set(node.id, new Set());
  }

  for (const node of nodes) {
    const seenDependencies = new Set<string>();
    for (const dependency of node.dependsOn) {
      if (!byId.has(dependency)) throw new Error(`Unknown dependency ${dependency} for ${node.id}`);
      if (seenDependencies.has(dependency)) throw new Error(`Duplicate dependency ${dependency} for ${node.id}`);
      seenDependencies.add(dependency);
      dependents.get(dependency)!.add(node.id);
    }
  }

  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string): void => {
    if (state.get(id) === 'visiting') throw new Error(`Dependency cycle includes ${id}`);
    if (state.get(id) === 'done') return;
    state.set(id, 'visiting');
    for (const dependency of byId.get(id)!.dependsOn) visit(dependency);
    state.set(id, 'done');
  };
  for (const node of nodes) visit(node.id);
  return { nodes, byId, dependents };
}

function countDownstream(graph: TaskGraph, id: string): number {
  const seen = new Set<string>();
  const queue = [...graph.dependents.get(id)!];
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!;
    if (seen.has(current)) continue;
    seen.add(current);
    queue.push(...graph.dependents.get(current)!);
  }
  return seen.size;
}

export type TaskPriority = 'severity' | 'fifo' | 'critical';

/** Compile ordering once. Readiness and available slots are decided at each completion. */
export function prepareDispatch(nodes: readonly TaskNode[], priority: TaskPriority = 'severity') {
  if (!['severity','fifo','critical'].includes(priority)) throw Error('Unknown task priority');
  const graph = buildTaskGraph(nodes);
  const width = new Map<string,number>();
  const remaining = new Map<string,number>();
  function pathCost(id: string): number {
    if (remaining.has(id)) return remaining.get(id)!;
    let tail = 0;
    for (const child of graph.dependents.get(id)!) tail = Math.max(tail,pathCost(child));
    const value = graph.byId.get(id)!.estimatedCost + tail;
    remaining.set(id,value);
    return value;
  }
  const ordered = [...nodes];
  if (priority !== 'fifo') {
    for (const node of nodes) width.set(node.id,countDownstream(graph,node.id));
    ordered.sort((a,b) =>
      (priority === 'critical' ? pathCost(b.id) - pathCost(a.id) : 0) ||
      b.anomalySeverity - a.anomalySeverity ||
      width.get(b.id)! - width.get(a.id)! ||
      a.estimatedCost - b.estimatedCost || a.id.localeCompare(b.id));
  }
  return (completed: ReadonlySet<string>, running: ReadonlySet<string>, slots: number) => {
    if (!Number.isInteger(slots) || slots < 1) throw Error('maxParallel must be a positive integer');
    for (const id of [...completed,...running]) {
      if (!graph.byId.has(id)) throw Error('Unknown task state id: '+id);
      if (completed.has(id) && running.has(id)) throw Error('Task cannot be both completed and running: '+id);
    }
    const ready:TaskNode[]=[];
    for(const node of ordered){
      if (running.size+ready.length >= slots) break;
      if (!completed.has(node.id) && !running.has(node.id) &&
          node.dependsOn.every(dep=>completed.has(dep))) ready.push(node);
    }
    return ready;
  };
}

export function getReadyTasks(
  nodes: readonly TaskNode[],
  completedIds: ReadonlySet<string>,
  runningIds: ReadonlySet<string>,
  maxParallel: number,
): TaskNode[] {
  return prepareDispatch(nodes)(completedIds,runningIds,maxParallel);
}

/**
 * Return the smallest dependency-closed set to reset after a failed verdict.
 * The caller resets these nodes to pending, then calls getReadyTasks again.
 */
export function getLocalRepairPlan(nodes: readonly TaskNode[], failedNodeIds: readonly string[]): LocalRepairPlan {
  const graph = buildTaskGraph(nodes);
  if (failedNodeIds.length === 0) throw new Error('At least one failed task id is required');
  for (const id of failedNodeIds) {
    if (!graph.byId.has(id)) throw new Error(`Unknown failed task id: ${id}`);
  }
  const affected = new Set<string>();
  const queue = [...failedNodeIds];
  for (let head = 0; head < queue.length; head += 1) {
    const id = queue[head]!;
    if (affected.has(id)) continue;
    affected.add(id);
    queue.push(...graph.dependents.get(id)!);
  }
  return {
    rerunIds: nodes.filter((node) => affected.has(node.id)).map((node) => node.id),
    preserveIds: nodes.filter((node) => !affected.has(node.id)).map((node) => node.id),
  };
}
