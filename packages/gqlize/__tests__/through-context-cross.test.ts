/**
 * Cross-adapter relationships carry the caller's request to every query they
 * issue on the other adapter (#87's neighbours): a belongsToMany read by key
 * off a join model ormize generates (`btmKeys`), one read through a registered
 * join model, a hasMany, the key lookups behind `required`, and the join-row
 * writes. Also that the transaction a side query gets is always its own
 * adapter's, never the caller's: the request rides along, the source's
 * transaction must not.
 *
 * Fixtures: `helper/through-context-fixtures.ts`.
 */
import {describe, it, expect} from "@jest/globals";
import {HookLog, armed, buildCross, dataAs, nodes, runAs, type Role} from "./helper/through-context-fixtures";

type Schema = Awaited<ReturnType<typeof buildCross>>["schema"];

const a1 = async(log: HookLog, schema: Schema, role: Role | undefined, field: string) =>
  (await dataAs(log, schema, role, `{ models { Author(where: {name: {eq: "a1"}}) { edges { node { ${field} } } } } }`))
    .models.Author.edges[0].node;

/** What hook `hook` on `model` saw of its transaction: none, or which datastore's. */
const transactionOwners = (log: HookLog, model: string, hook: RegExp) =>
  log.calls.filter((c) => c.model === model && hook.test(c.hook))
    .map((c) => (c.transaction as {sequelize?: unknown} | undefined)?.sequelize);

describe("cross-adapter reads — the other adapter's hooks see the request", () => {
  it("a hasMany read carries it", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    const node = await a1(log, schema, "admin", "books(orderBy: titleASC) { edges { node { title } } }");
    expect(nodes(node.books, "title")).toEqual(["b1", "b2"]);
    expect(log.of("Book", "beforeFind").every((c) => c.role === "admin")).toBe(true);
  });

  it("a belongsToMany over a generated join model reads its keys with it", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    // The generated join model has no hooks of its own: the global backstop
    // (`requireRequest`) is what fails if the key query loses the request.
    const node = await a1(log, schema, "admin", "genres(orderBy: nameASC) { total edges { node { name } } }");
    expect(nodes(node.genres)).toEqual(["g1", "g2"]);
    expect(node.genres.total).toBe(2);
    expect(log.of("Genre", "beforeFind").every((c) => c.role === "admin")).toBe(true);
  });

  it("a belongsToMany through a registered join model reads it with the role, which authorizes", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    const field = "awards(orderBy: nameASC) { edges { through { year } node { name } } }";
    expect(nodes((await a1(log, schema, "admin", field)).awards)).toEqual(["w1", "w2"]);
    expect(nodes((await a1(log, schema, "member", field)).awards)).toEqual(["w2"]);
    expect(log.of("AuthorAward", "beforeFind").every((c) => c.request)).toBe(true);
  });
});

describe("cross-adapter required — the key lookups carry the request", () => {
  const authors = async(log: HookLog, schema: Schema, role: Role, field: string) =>
    nodes((await dataAs(log, schema, role, `{ models { Author(orderBy: nameASC) { edges { node { name ${field} } } } } }`)).models.Author);

  it("on a hasMany target filter", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    expect(await authors(log, schema, "admin", "books(required: true, where: {title: {eq: \"b1\"}}) { total }")).toEqual(["a1"]);
    expect(log.of("Book", "beforeFind").every((c) => c.role === "admin")).toBe(true);
  });

  it("on a belongsToMany over a generated join model", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    expect(await authors(log, schema, "admin", "genres(required: true, where: {name: {eq: \"g2\"}}) { total }")).toEqual(["a1"]);
    expect(await authors(log, schema, "admin", "genres(required: true, where: {name: {eq: \"g3\"}}) { total }")).toEqual([]);
    expect(log.of("Genre", "beforeFind").every((c) => c.role === "admin")).toBe(true);
  });

  it("on a registered join model, following the role", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    const field = "awards(required: true, where: {name: {eq: \"w1\"}}) { total }";
    expect(await authors(log, schema, "admin", field)).toEqual(["a1"]);
    // w1's link is marked: the member's join hook hides it, so it is no link.
    expect(await authors(log, schema, "member", field)).toEqual([]);
  });
});

describe("cross-adapter required — the target filter reaches the engine, ids decoded", () => {
  // A cross-adapter `required` with a `where` used to filter nothing: the
  // Sequelize adapter threw translating a relation it does not hold, and gqlize
  // dropped the whole include plan over it. Its global ids are decoded by
  // gqlize (`foreign-include-ids.ts`), since no adapter holds the hop.
  const idOf = async(log: HookLog, schema: Schema, model: string, field: string, value: string) => {
    const data = await dataAs(log, schema, "admin", `{ models { ${model} { edges { node { id ${field} } } } } }`);
    return (data.models[model].edges as {node: {[k: string]: string}}[]).find((e) => e.node[field] === value)?.node.id as string;
  };
  const authors = async(log: HookLog, schema: Schema, query: string) =>
    nodes((await dataAs(log, schema, "admin", query)).models.Author);

  it("by a global id on a hasMany target", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    const b1 = await idOf(log, schema, "Book", "title", "b1");
    expect(await authors(log, schema, `{ models { Author(orderBy: nameASC) { edges { node { name
      books(required: true, where: {id: {eq: "${b1}"}}) { total } } } } } }`)).toEqual(["a1"]);
  });

  it("by a global id on a belongsToMany over a generated join model", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    const g2 = await idOf(log, schema, "Genre", "name", "g2");
    const g3 = await idOf(log, schema, "Genre", "name", "g3");
    const q = (id: string) => `{ models { Author(orderBy: nameASC) { edges { node { name
      genres(required: true, where: {id: {in: ["${id}"]}}) { total } } } } } }`;
    expect(await authors(log, schema, q(g2))).toEqual(["a1"]);
    expect(await authors(log, schema, q(g3))).toEqual([]);
  });

  it("an id of the wrong type is refused, not quietly matched against", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    const g1 = await idOf(log, schema, "Genre", "name", "g1");
    const res = await runAs(log, schema, "admin", `{ models { Author { edges { node { name
      books(required: true, where: {id: {eq: "${g1}"}}) { total } } } } } }`);
    expect(res.errors?.[0]?.message).toMatch(/expects a "Book" id/);
  });
});

describe("cross-adapter writes — join rows are written with the request", () => {
  it("linking over a generated join model", async () => {
    const log = new HookLog();
    const {db, schema} = await buildCross(log);
    await dataAs(log, schema, "admin", `mutation { models {
      Author(update: {where: {name: {eq: "a2"}}, input: {genres: {add: [{name: {eq: "g3"}}]}}}) { id }
    } }`);
    const a2 = await db.models.Author.findOne({where: {name: "a2"}}) as unknown as {getGenres: () => Promise<{name: string}[]>};
    expect((await a2.getGenres()).map((g) => g.name)).toEqual(["g3"]);
  });

  it("linking, relinking and unlinking through a registered join model", async () => {
    const log = new HookLog();
    const {schema} = await buildCross(log);
    const update = (input: string) => dataAs(log, schema, "admin", `mutation { models {
      Author(update: {where: {name: {eq: "a2"}}, input: {awards: ${input}}}) { name awards(orderBy: nameASC) { edges { through { year } node { name } } } }
    } }`);
    let [author] = (await update(`{add: [{where: {name: {eq: "w2"}}, through: {year: 2010}}]}`)).models.Author;
    expect(author.awards.edges.map((e: {through: {year: number}}) => e.through.year)).toEqual([2010]);
    [author] = (await update(`{add: [{where: {name: {eq: "w2"}}, through: {year: 2011}}]}`)).models.Author;
    expect(author.awards.edges.map((e: {through: {year: number}}) => e.through.year)).toEqual([2011]);
    [author] = (await update(`{remove: [{name: {eq: "w2"}}]}`)).models.Author;
    expect(author.awards.edges).toEqual([]);
    for (const hook of [/Create$/, /Update$/, /Destroy$/]) {
      const calls = log.calls.filter((c) => c.model === "AuthorAward" && hook.test(c.hook));
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every((c) => c.role === "admin")).toBe(true);
    }
  });

  it("a join row on another adapter never gets the source adapter's transaction", async () => {
    const log = new HookLog();
    const {schema, secondSequelize} = await buildCross(log);
    await dataAs(log, schema, "admin", `mutation { models {
      Author(update: {where: {name: {eq: "a2"}}, input: {awards: {add: [{where: {name: {eq: "w1"}}, through: {year: 1}}]}}}) { id }
    } }`);
    const owners = transactionOwners(log, "AuthorAward", /Create$/);
    expect(owners.length).toBeGreaterThan(0);
    expect(owners.every((owner) => owner === undefined || owner === secondSequelize)).toBe(true);
  });

  it("inside orm.transaction, a join row is written on its own adapter's transaction, with the request", async () => {
    const log = new HookLog();
    const {db, secondSequelize} = await buildCross(log);
    await armed(log, () => db.transaction(() => db.processUpdate("Author", null, {
      where: {name: {eq: "a2"}},
      input: {awards: {add: [{where: {name: {eq: "w2"}}, through: {year: 3}}]}},
    }, {role: {name: "admin"}}, undefined)));
    const creates = log.calls.filter((c) => c.model === "AuthorAward" && /Create$/.test(c.hook));
    expect(creates.length).toBeGreaterThan(0);
    expect(creates.every((c) => c.role === "admin")).toBe(true);
    expect(transactionOwners(log, "AuthorAward", /Create$/).every((owner) => owner === secondSequelize)).toBe(true);
  });
});
