/**
 * Reads of a belongsToMany through a registered join model carry the caller's
 * request to every query they issue (#87): the join rows, the target rows, the
 * key lookups behind `required`, and the counts. The join model's hooks read
 * the caller's role from it to authorize, so a query that lost it either
 * crashed the request or authorized the wrong principal.
 *
 * Fixtures: `helper/through-context-fixtures.ts`.
 */
import {describe, it, expect} from "@jest/globals";
import {HookLog, buildThrough, dataAs, nodes, runAs, type Role} from "./helper/through-context-fixtures";

const tagsQuery = (args = "", edge = "through { sortOrder kind } node { name }") =>
  `{ models { Post(orderBy: titleASC) { edges { node { title
    tags${args ? `(${args})` : ""} { total edges { ${edge} } } } } } } }`;

type PostEdge = {node: {title: string; tags: {total: number; edges: {node: {name: string}; through?: {sortOrder: number; kind: string | null}}[]}}};

async function tagsByPost(log: HookLog, schema: Awaited<ReturnType<typeof buildThrough>>["schema"], role: Role | undefined, args = "") {
  const data = await dataAs(log, schema, role, tagsQuery(args));
  return Object.fromEntries((data.models.Post.edges as PostEdge[]).map((e) => [e.node.title, e.node.tags]));
}

describe("through reads — the join model's hooks see the request", () => {
  it("a nested connection read hands the join query the caller's role", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    const tags = await tagsByPost(log, schema, "admin");
    expect(nodes(tags.p1)).toEqual(["t1", "t2", "t3"]);
    const joinReads = log.of("PostTag", "beforeFind");
    expect(joinReads.length).toBeGreaterThan(0);
    expect(joinReads.every((c) => c.request && c.role === "admin")).toBe(true);
  });

  it("the target query behind the join rows carries it too", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    await tagsByPost(log, schema, "admin");
    const targetReads = log.of("Tag", "beforeFind");
    expect(targetReads.length).toBeGreaterThan(0);
    expect(targetReads.every((c) => c.role === "admin")).toBe(true);
  });

  it("reads the other direction the same way", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    const data = await dataAs(log, schema, "admin", `{ models { Tag(where: {name: {eq: "t2"}}) { edges { node {
      posts(orderBy: titleASC) { edges { through { sortOrder } node { title } } } } } } } }`);
    expect(nodes(data.models.Tag.edges[0].node.posts, "title")).toEqual(["p1", "p2"]);
    expect(log.of("PostTag", "beforeFind").every((c) => c.role === "admin")).toBe(true);
  });

  it("a count-only selection carries it", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    const data = await dataAs(log, schema, "admin", "{ models { Post(orderBy: titleASC) { edges { node { tags { total } } } } } }");
    expect(data.models.Post.edges.map((e: PostEdge) => e.node.tags.total)).toEqual([3, 1, 0]);
    expect(log.of("PostTag").every((c) => c.role === "admin")).toBe(true);
  });

  it("throughWhere, throughOrderBy and paging carry it", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    const filtered = await tagsByPost(log, schema, "admin", "throughWhere: {kind: {eq: primary}}");
    expect(nodes(filtered.p1)).toEqual(["t1"]);
    expect(nodes(filtered.p2)).toEqual(["t2"]);
    const ordered = await tagsByPost(log, schema, "admin", "throughOrderBy: sortOrderDESC, first: 2");
    expect(nodes(ordered.p1)).toEqual(["t3", "t1"]);
    expect(ordered.p1.total).toBe(3);
    expect(log.of("PostTag").every((c) => c.role === "admin")).toBe(true);
  });

  it("the edge's join-row data reads back, enum column included", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    const tags = await tagsByPost(log, schema, "admin", "throughOrderBy: sortOrderASC");
    expect(tags.p1.edges.map((e) => [e.node.name, e.through?.sortOrder, e.through?.kind]))
      .toEqual([["t2", 1, "secondary"], ["t1", 2, "primary"], ["t3", 3, null]]);
  });
});

describe("through reads — required, which runs before the parent query", () => {
  const titles = async(log: HookLog, schema: Awaited<ReturnType<typeof buildThrough>>["schema"], role: Role | undefined, args: string) =>
    nodes((await dataAs(log, schema, role, `{ models { Post(orderBy: titleASC) { edges { node { title
      tags(${args}) { edges { node { name } } } } } } } }`)).models.Post, "title");

  it("a join-row filter's lookup carries the request", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    expect(await titles(log, schema, "admin", "required: true, throughWhere: {kind: {eq: primary}}")).toEqual(["p1", "p2"]);
    expect(log.of("PostTag", "beforeFind").every((c) => c.role === "admin")).toBe(true);
  });

  it("a target filter's key lookup carries it, to the target's hooks", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    expect(await titles(log, schema, "admin", "required: true, where: {name: {eq: \"t1\"}}")).toEqual(["p1"]);
    expect(log.of("Tag", "beforeFind").every((c) => c.role === "admin")).toBe(true);
  });

  it("a nested connection's own include argument carries it", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    // Tag t2 → posts p1, p2; only p1 has a tag named t3.
    const data = await dataAs(log, schema, "admin", `{ models { Tag(where: {name: {eq: "t2"}}) { edges { node {
      posts(orderBy: titleASC, include: [{tags: {required: true, where: {name: {eq: "t3"}}}}]) { edges { node { title } } }
    } } } } }`);
    expect(nodes(data.models.Tag.edges[0].node.posts, "title")).toEqual(["p1"]);
    expect(log.calls.filter((c) => c.hook === "beforeFind").every((c) => c.role === "admin")).toBe(true);
  });
});

describe("through reads — authorized by the caller's role", () => {
  it("an admin sees every link; a member's hook hides the marked one", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    expect(nodes((await tagsByPost(log, schema, "admin")).p1)).toEqual(["t1", "t2", "t3"]);
    const member = await tagsByPost(log, schema, "member");
    expect(nodes(member.p1)).toEqual(["t1", "t2"]);
    expect(member.p1.total).toBe(2);
  });

  it("a request with no role is denied the links by the join model's scope, and still succeeds", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    const res = await runAs(log, schema, undefined, tagsQuery());
    expect(res.errors).toBeUndefined();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- walking the result
    const posts = (res.data as any).models.Post.edges as PostEdge[];
    expect(posts.map((e) => [e.node.title, e.node.tags.total, e.node.tags.edges.length])).toEqual([["p1", 0, 0], ["p2", 0, 0], ["p3", 0, 0]]);
  });

  it("required follows the role: a member's hidden link is no link", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    const titles = async(role: Role | undefined) => nodes((await dataAs(log, schema, role, `{ models { Post(orderBy: titleASC) { edges { node { title
      tags(required: true, throughWhere: {sortOrder: {eq: 3}}) { edges { node { name } } } } } } } }`)).models.Post, "title");
    expect(await titles("admin")).toEqual(["p1"]);
    expect(await titles("member")).toEqual([]);
    expect(await titles(undefined)).toEqual([]);
  });

  it("required on a target filter follows the role", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    const titles = async(role: Role) => nodes((await dataAs(log, schema, role, `{ models { Post(orderBy: titleASC) { edges { node { title
      tags(required: true, where: {name: {eq: "t3"}}) { edges { node { name } } } } } } } }`)).models.Post, "title");
    expect(await titles("admin")).toEqual(["p1"]);
    expect(await titles("member")).toEqual([]);
  });

  it("a read takes no transaction it was not given", async () => {
    const log = new HookLog();
    const {schema} = await buildThrough(log);
    await tagsByPost(log, schema, "admin");
    expect(log.of("PostTag").every((c) => c.transaction === undefined)).toBe(true);
  });
});
