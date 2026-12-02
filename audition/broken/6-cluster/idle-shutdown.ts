// Task 6, broken the way round one's haiku-2 was: `shutdown` waits for the nodes to stop without
// moving virtual time on, so on a manual scheduler it never resolves. Here it waits for each node
// to leave, which needs time to pass as a terminate does.
import {
  startCluster as reference,
  type ClusterDeps,
  type IncidentCluster,
} from '../../reference/6-cluster/cluster.ts';

export async function startCluster(deps: ClusterDeps): Promise<IncidentCluster> {
  const cluster = await reference(deps);
  return {
    ...cluster,
    async shutdown() {
      await Promise.all([0, 1, 2].map((i) => cluster.leave(i).catch(() => undefined)));
    },
  };
}
