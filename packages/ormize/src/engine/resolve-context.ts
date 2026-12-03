// The options bag ormize hands an adapter call, carrying the request.
//
// Every adapter call the engine makes on a caller's behalf gets one, because
// that is the only way a userland hook (`beforeFind`, `beforeCreate`, …) and the
// scope-hook backstop (`../scope-hooks`) reach the request: through
// `options.getGraphQLArgs()`. A bag built by hand as `{where, transaction}`
// silently drops it, and an authorization hook then runs with no principal
// (#87). `resolution.ts` and `mutations.ts` build theirs with
// `createResolveContext`; the engine's side queries — join rows, the key
// lookups behind `required` — build theirs with `sideQueryOptions`, which also
// keeps the transaction right when the query lands on another adapter.

import type { AdapterQueryOptions, AdapterRow, RequestContext, Selection } from "@azerothian/utilize/types/index";
import type { ResolveOptions } from "../types/engine";

// Hooks read `options.getGraphQLArgs().info`; gqlize sets `selection.raw` to the
// real GraphQLResolveInfo so that behaviour is identical, while ormize itself
// stays graphql-free (it only forwards the opaque `raw`).
export function createResolveContext(context: RequestContext, selection: Selection | undefined, source: AdapterRow, options: AdapterQueryOptions = {}): ResolveOptions {
  const base: ResolveOptions = {
    getGraphQLArgs() {
      return {
        context,
        info: selection?.raw,
        source,
      };
    },
  };
  // Propagate an in-flight transaction (set by withTransaction) so every nested
  // Sequelize call — create/update/destroy/findAll and relationship accessors —
  // joins the same transaction and a multi-step mutation is atomic.
  if (context && context.transaction) {
    base.transaction = context.transaction;
  }
  return Object.assign(base, options);
}

/**
 * The options for one of the engine's own side queries: a join-row read, or a
 * key lookup on a relation's target.
 *
 * `routed` is what `optionsForAdapter` returned for the model the query runs
 * on. Only its transaction is taken: everything else in a caller's bag
 * describes a different query. And it is taken *as routed*, never from
 * `context`: across adapters the context's transaction belongs to the source's
 * datastore, and `optionsForAdapter` has already swapped in the target's own
 * handle, or dropped it when that adapter has none.
 */
export function sideQueryOptions(
  context: RequestContext, selection: Selection | undefined, source: AdapterRow,
  routed: AdapterQueryOptions | undefined, extra: AdapterQueryOptions = {},
): ResolveOptions {
  const options = createResolveContext(context, selection, source, extra);
  delete options.transaction;
  if (routed?.transaction !== undefined) {
    options.transaction = routed.transaction;
  }
  return options;
}
