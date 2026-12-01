/**
 * `replaceIdInForeignHops`: which hops of an include plan gqlize decodes after
 * the adapter has decoded the rest. Exactly the cross-adapter hops and
 * everything beneath them, never a hop the adapter already did (decoding twice
 * reads a raw key as a global id).
 */
import {describe, it, expect} from "@jest/globals";
import type {Association} from "@azerothian/utilize/types/index";
import {replaceIdInForeignHops, type ForeignIncludeIdHost} from "../../src/graphql/utils/foreign-include-ids";
import {prefixIdCodec} from "../../src";

// A (adapter 1) → B (adapter 1) → C (adapter 2) → D (adapter 2); A → C directly.
const adapters: {[defName: string]: string} = {A: "one", B: "one", C: "two", D: "two"};
const rel = (source: string, target: string): Association => ({source, target, associationType: "hasMany"} as Association);
const associations: {[defName: string]: {[relName: string]: Association}} = {
  A: {bs: rel("A", "B"), cs: rel("A", "C")},
  B: {cs: rel("B", "C")},
  C: {ds: rel("C", "D")},
  D: {},
};
const host: ForeignIncludeIdHost = {
  getAssociations: (d) => associations[d],
  getModelAdapter: (d) => adapters[d],
  getGlobalKeys: () => ["id"],
  globalKeyTargetsFor: (d) => ({id: d}),
  idCodec: prefixIdCodec({prefixes: {A: "a_", B: "b_", C: "c_", D: "d_"}}),
};

describe("replaceIdInForeignHops", () => {
  it("decodes a cross-adapter hop and leaves a same-adapter one as the adapter left it", () => {
    const out = replaceIdInForeignHops(host, "A", [{
      bs: {where: {id: "7"}},
      cs: {required: true, where: {id: "c_3"}},
    }], undefined);
    expect(out).toEqual([{bs: {where: {id: "7"}}, cs: {required: true, where: {id: "3"}}}]);
  });

  it("decodes a cross-adapter hop below a same-adapter one", () => {
    const out = replaceIdInForeignHops(host, "A", [{bs: {where: {id: "7"}, include: [{cs: {where: {id: "c_3"}}}]}}], undefined);
    expect(out).toEqual([{bs: {where: {id: "7"}, include: [{cs: {where: {id: "3"}}}]}}]);
  });

  it("decodes every hop beneath a cross-adapter one, same-adapter or not, since the adapter stopped there", () => {
    const out = replaceIdInForeignHops(host, "A", [{cs: {where: {id: "c_3"}, include: [{ds: {where: {id: "d_4"}}}]}}], undefined);
    expect(out).toEqual([{cs: {where: {id: "3"}, include: [{ds: {where: {id: "4"}}}]}}]);
  });

  it("types each hop against its own target", () => {
    expect(() => replaceIdInForeignHops(host, "A", [{cs: {where: {id: "d_4"}}}], undefined)).toThrow(/expects a "C" id/);
  });

  it("returns anything that is not a list plan untouched, and an unknown relation as it came", () => {
    const single = {cs: {where: {id: "c_3"}}};
    expect(replaceIdInForeignHops(host, "A", single, undefined)).toBe(single);
    expect(replaceIdInForeignHops(host, "A", undefined, undefined)).toBeUndefined();
    expect(replaceIdInForeignHops(host, "A", [{nope: {where: {id: "c_3"}}}], undefined)).toEqual([{nope: {where: {id: "c_3"}}}]);
  });
});
