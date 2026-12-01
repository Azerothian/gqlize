/**
 * Writes through a registered join model carry the caller's request to the
 * join model's hooks, inside the mutation's transaction (#87), and a mutation
 * that selects the relationship it just wrote reads it back in the same
 * response. That round trip is how #87 was first seen: the write committed and
 * the read of `tags` in the response failed, so the client saw an error for a
 * row that existed.
 *
 * Fixtures: `helper/through-context-fixtures.ts`.
 */
import {describe, it, expect} from "@jest/globals";
import {HookLog, buildThrough, dataAs, nodes, runAs} from "./helper/through-context-fixtures";

type Edge = {through: {sortOrder: number | null; kind: string | null}; node: {name: string}};

/**
 * A post's links as [tag, sortOrder, kind], read straight off the join table.
 * Userland reads with no request, so what they log is dropped: the assertions
 * are about the calls the mutation made.
 */
async function links(log: HookLog, db: Awaited<ReturnType<typeof buildThrough>>["db"], title: string) {
  const before = log.calls.length;
  try {
    return await readLinks(db, title);
  } finally {
    log.calls.splice(before);
  }
}

async function readLinks(db: Awaited<ReturnType<typeof buildThrough>>["db"], title: string) {
  const {Post, Tag, PostTag} = db.models;
  const post = await Post.findOne({where: {title}}) as unknown as {get: (k: string) => unknown};
  const rows = await PostTag.findAll({where: {postId: post.get("id")}, order: [["tagId", "ASC"]]}) as unknown as {get: (k: string) => unknown}[];
  const out: [unknown, unknown, unknown][] = [];
  for (const row of rows) {
    const tag = await Tag.findByPk(row.get("tagId")) as unknown as {get: (k: string) => unknown};
    out.push([tag.get("name"), row.get("sortOrder"), row.get("kind")]);
  }
  return out;
}

const SELECTION = "title tags(throughOrderBy: sortOrderASC) { total edges { through { sortOrder kind } node { name } } }";

describe("through writes — the join model's hooks see the request", () => {
  it("add creates the join row with the caller's role, in the mutation's transaction", async () => {
    const log = new HookLog();
    const {db, schema} = await buildThrough(log);
    await dataAs(log, schema, "admin", `mutation { models {
      Post(update: {where: {title: {eq: "p3"}}, input: {tags: {add: [{where: {name: {eq: "t1"}}, through: {sortOrder: 7, kind: secondary}}]}}}) { id }
    } }`);
    expect(await links(log, db, "p3")).toEqual([["t1", 7, "secondary"]]);
    const creates = log.calls.filter((c) => c.model === "PostTag" && /Create$/.test(c.hook));
    expect(creates.length).toBeGreaterThan(0);
    expect(creates.every((c) => c.role === "admin" && c.transaction !== undefined)).toBe(true);
  });

  it("add over an existing link updates its join row with the caller's role", async () => {
    const log = new HookLog();
    const {db, schema} = await buildThrough(log);
    await dataAs(log, schema, "admin", `mutation { models {
      Post(update: {where: {title: {eq: "p2"}}, input: {tags: {add: [{where: {name: {eq: "t2"}}, through: {kind: secondary}}]}}}) { id }
    } }`);
    expect(await links(log, db, "p2")).toEqual([["t2", 5, "secondary"]]);
    const writes = log.calls.filter((c) => c.model === "PostTag" && /Update$/.test(c.hook));
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every((c) => c.role === "admin" && c.transaction !== undefined)).toBe(true);
  });

  it("remove deletes the join row with the caller's role", async () => {
    const log = new HookLog();
    const {db, schema} = await buildThrough(log);
    await dataAs(log, schema, "admin", `mutation { models {
      Post(update: {where: {title: {eq: "p1"}}, input: {tags: {remove: [{name: {eq: "t2"}}]}}}) { id }
    } }`);
    expect((await links(log, db, "p1")).map(([name]) => name)).toEqual(["t1", "t3"]);
    const deletes = log.calls.filter((c) => c.model === "PostTag" && /Destroy$/.test(c.hook));
    expect(deletes.length).toBeGreaterThan(0);
    expect(deletes.every((c) => c.role === "admin")).toBe(true);
  });

  it("set replaces the links, each entry with its own join data, with the caller's role", async () => {
    const log = new HookLog();
    const {db, schema} = await buildThrough(log);
    await dataAs(log, schema, "admin", `mutation { models {
      Post(update: {where: {title: {eq: "p1"}}, input: {tags: {set: [
        {where: {name: {eq: "t2"}}, through: {sortOrder: 9, kind: primary}},
        {where: {name: {eq: "t3"}}}
      ]}}}) { id }
    } }`);
    // `set` drops every link and relinks, so t3 comes back without the join data it had.
    expect((await links(log, db, "p1")).map(([name, sortOrder]) => [name, sortOrder])).toEqual([["t2", 9], ["t3", null]]);
    const joinCalls = log.of("PostTag");
    expect(joinCalls.length).toBeGreaterThan(0);
    expect(joinCalls.every((c) => c.role === "admin")).toBe(true);
  });

  it("writes from the other side of the relationship the same way", async () => {
    const log = new HookLog();
    const {db, schema} = await buildThrough(log);
    await dataAs(log, schema, "admin", `mutation { models {
      Tag(update: {where: {name: {eq: "t3"}}, input: {posts: {add: [{where: {title: {eq: "p2"}}, through: {sortOrder: 4, kind: primary}}]}}}) { id }
    } }`);
    expect(await links(log, db, "p2")).toEqual([["t2", 5, "primary"], ["t3", 4, "primary"]]);
    expect(log.of("PostTag").every((c) => c.role === "admin")).toBe(true);
  });
});

describe("through writes — the relationship reads back in the same response", () => {
  it("a create that links and selects its tags gets them, not an error", async () => {
    const log = new HookLog();
    const {db, schema} = await buildThrough(log);
    const data = await dataAs(log, schema, "admin", `mutation { models {
      Post(create: {title: "p4", tags: {add: [
        {where: {name: {eq: "t1"}}, through: {sortOrder: 2, kind: primary}},
        {where: {name: {eq: "t2"}}, through: {sortOrder: 1}}
      ]}}) { ${SELECTION} }
    } }`);
    const [post] = data.models.Post;
    expect(post.title).toBe("p4");
    expect(post.tags.total).toBe(2);
    expect((post.tags.edges as Edge[]).map((e) => [e.node.name, e.through.sortOrder, e.through.kind]))
      .toEqual([["t2", 1, null], ["t1", 2, "primary"]]);
    expect(await links(log, db, "p4")).toEqual([["t1", 2, "primary"], ["t2", 1, null]]);
  });

  it("an update that links and selects its tags gets them, authorized by role", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    const data = await dataAs(log, schema, "member", `mutation { models {
      Post(update: {where: {title: {eq: "p1"}}, input: {tags: {add: [{where: {name: {eq: "t2"}}, through: {sortOrder: 8}}]}}}) { ${SELECTION} }
    } }`);
    const [post] = data.models.Post;
    // The member's hook hides t3's marked link in the response as it would in any read.
    expect(nodes(post.tags)).toEqual(["t1", "t2"]);
    expect((post.tags.edges as Edge[]).find((e) => e.node.name === "t2")?.through.sortOrder).toBe(8);
  });

  it("a request with no role writes the link, and reads none of them back", async () => {
    const log = new HookLog();
    const {db, schema} = await buildThrough(log);
    const res = await runAs(log, schema, undefined, `mutation { models {
      Post(update: {where: {title: {eq: "p3"}}, input: {tags: {add: [{where: {name: {eq: "t1"}}, through: {sortOrder: 1}}]}}}) { ${SELECTION} }
    } }`);
    expect(res.errors).toBeUndefined();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking the result
    expect((res.data as any).models.Post[0].tags.total).toBe(0);
    expect(await links(log, db, "p3")).toEqual([["t1", 1, null]]);
  });

  it("a join hook that refuses rolls the write back with the error", async () => {
    const log = new HookLog();
    const {db, schema} = await buildThrough(log);
    // A join hook that throws mid-mutation must leave nothing behind: the write
    // and the read share one transaction only for the write, so this is the
    // half of #87's "created despite the error" that the engine does own.
    const PostTag = db.models.PostTag as unknown as {addHook: (n: string, fn: () => void) => void};
    // Sequelize writes join rows with `bulkCreate`.
    PostTag.addHook("beforeBulkCreate", () => {
      throw new Error("refused by the join model");
    });
    const res = await runAs(log, schema, "admin", `mutation { models {
      Post(create: {title: "p5", tags: {add: [{where: {name: {eq: "t1"}}, through: {sortOrder: 1}}]}}) { title }
    } }`);
    expect(res.errors?.[0]?.message).toMatch(/refused by the join model/);
    expect(await db.models.Post.findOne({where: {title: "p5"}})).toBeNull();
  });
});
