// Global-id decoding for the hops of an include plan that no adapter decodes.
//
// An adapter's `replaceIdInInclude` (and `replaceIdInArgs`, for an `include`
// argument) decodes the relations it holds itself. A cross-adapter relation is
// not one of them: ormize wires it, and its target's models live on another
// adapter, so the adapter leaves that hop exactly as it came (Sequelize and
// MikroORM both do). Such a hop is still in the plan whenever it is `required`,
// as a filter only, and the engine reads its `where` to find the parents that
// qualify (`ormize/src/engine/required-filter.ts`) — so its ids have to be
// decoded somewhere, and gqlize is the layer that knows every model's keys.
//
// Everything beneath a cross-adapter hop was left alone as well, since the
// adapter stopped at that hop, so it is decoded here too. Hops the adapter did
// decode are never touched again: decoding twice would read an already-raw key
// as a global id.

import type { Association, GlobalKeyTargets, IdCodec, IncludeMap } from "@azerothian/utilize/types/index";
import replaceIdDeep from "../../utils/replace-id-deep";

/** What the walk reads: the model graph, and which adapter holds each model. */
export interface ForeignIncludeIdHost {
  getAssociations(defName: string): {[relName: string]: Association};
  getModelAdapter(defName: string): unknown;
  getGlobalKeys(defName: string): string[];
  globalKeyTargetsFor(defName: string): GlobalKeyTargets | undefined;
  idCodec: IdCodec;
}

/**
 * `include` with the ids decoded in every cross-adapter hop, and in every hop
 * beneath one. Anything that is not a plan in list form is returned as is:
 * this runs after the adapter, which has already put its own argument shape
 * into the engine's.
 */
export function replaceIdInForeignHops<T>(host: ForeignIncludeIdHost, defName: string, include: T, variableValues: unknown, untouched = false): T {
  if (!Array.isArray(include)) {
    return include;
  }
  let associations: {[relName: string]: Association};
  let adapter: unknown;
  try {
    associations = host.getAssociations(defName);
    adapter = host.getModelAdapter(defName);
  } catch {
    // An unknown model fails later, where the plan is read, with a better error.
    return include;
  }
  return (include as IncludeMap[]).map((level) => {
    const out: IncludeMap = {};
    for (const [relName, node] of Object.entries(level)) {
      const association = associations[relName];
      if (!association || !node) {
        out[relName] = node;
        continue;
      }
      const target = association.target;
      let foreign: boolean;
      try {
        foreign = untouched || host.getModelAdapter(target) !== adapter;
      } catch {
        foreign = untouched;
      }
      const next = {...node};
      if (foreign && node.where) {
        next.where = replaceIdDeep(node.where, host.getGlobalKeys(target), variableValues, {
          codec: host.idCodec,
          targets: host.globalKeyTargetsFor(target),
          defName: target,
        });
      }
      if (node.include) {
        next.include = replaceIdInForeignHops(host, target, node.include, variableValues, foreign);
      }
      out[relName] = next;
    }
    return out;
  }) as T;
}
