// Shared setup for the request-context suites (`through-context-*.test.ts`,
// #87): models whose hooks need the caller's role, the way an application's
// authorization hooks do, and a log of what every hook saw.
//
// Two layers of authorization stand on the request, so a query that loses it
// fails one of them loudly instead of quietly returning the wrong rows:
//
// - a role-reading hook on each model (`roleHooks`) that filters, and that
//   throws when it is handed no request at all — the crash #87 reported as
//   `Cannot read properties of undefined (reading 'name')`;
// - global hooks (`requireRequest`) that throw on any query, read or write,
//   issued during a request without `getGraphQLArgs`, so an engine path not
//   named in these suites is still caught.

import Sequelize from "sequelize";
import {graphql, type GraphQLSchema} from "graphql";
import {Ormize as Database} from "@azerothian/ormize";
import type {ScopePredicate} from "@azerothian/utilize";
import {createSchema} from "../../src";
import {createAdapterForDialect, registerDialectAdapter, registerTeardown} from "./dialect";

/** The caller's role, as the application puts it on the GraphQL context. */
export type Role = "admin" | "member";

/** What one hook call saw. */
export type HookCall = {
  model: string;
  hook: string;
  /** Whether the options bag carried `getGraphQLArgs` at all. */
  request: boolean;
  role: string | undefined;
  transaction: unknown;
};

/**
 * The log, and the switch that arms the checks. Seeding goes through the
 * Sequelize models directly, with no request, which is a legitimate userland
 * call; only what runs inside `run` is held to having one.
 */
export class HookLog {
  calls: HookCall[] = [];
  armed = false;
  reset() {
    this.calls = [];
  }
  of(model: string, hook?: string) {
    return this.calls.filter((c) => c.model === model && (hook === undefined || c.hook === hook));
  }
}

type Bag = {
  where?: unknown;
  transaction?: unknown;
  getGraphQLArgs?: () => {context?: {role?: {name?: string}}};
};

/** Where each Sequelize hook takes its options bag: first argument, or second. */
const OPTIONS_AT: {[hook: string]: 0 | 1} = {
  beforeFind: 0, beforeCount: 0, beforeBulkDestroy: 0, beforeBulkUpdate: 0,
  beforeCreate: 1, beforeUpdate: 1, beforeDestroy: 1, beforeBulkCreate: 1,
};

function read(log: HookLog, model: string, hook: string, options: Bag | undefined): HookCall {
  const args = typeof options?.getGraphQLArgs === "function" ? options.getGraphQLArgs() : undefined;
  const call: HookCall = {
    model, hook, request: args !== undefined, role: args?.context?.role?.name, transaction: options?.transaction,
  };
  log.calls.push(call);
  if (log.armed && !call.request) {
    throw new Error(`${model}.${hook} ran without the caller's request`);
  }
  return call;
}

/**
 * Hooks for `model` that record every call and authorize by role, as an
 * application's would: a `member` does not see rows marked `hidden` (on models
 * that have the column).
 */
export function roleHooks(log: HookLog, model: string, hidesMarked: boolean) {
  return Object.fromEntries(Object.entries(OPTIONS_AT).map(([hook, at]) => [hook, (...args: unknown[]) => {
    const options = args[at] as Bag | undefined;
    const call = read(log, model, hook, options);
    if (hook === "beforeFind" && hidesMarked && call.role === "member" && options) {
      options.where = options.where ? {[Sequelize.Op.and]: [options.where, {hidden: false}]} : {hidden: false};
    }
    // Composed as a waterfall: a hook hands on what it was given.
    return args[0];
  }]));
}

/**
 * The global backstop: no query issued during a request may lose it, read or
 * write — including on a join model ormize generates, which has no hooks of
 * its own for {@link roleHooks} to sit on.
 */
export function requireRequest(log: HookLog) {
  // A global hook is called `(defName, value, ...args)`, and hands `value` on.
  return Object.fromEntries(Object.entries(OPTIONS_AT).map(([hook, at]) => [hook, (defName: string, value: unknown, ...args: unknown[]) => {
    const options = (at === 0 ? value : args[0]) as Bag | undefined;
    if (log.armed && typeof options?.getGraphQLArgs !== "function") {
      throw new Error(`a ${hook} query on ${defName} ran without the caller's request`);
    }
    return value;
  }]));
}

/**
 * The join model's read scope: a request with no role sees no links. Reads the
 * same context the hooks do, through the engine rather than the adapter.
 */
export const joinScope = (join: string): ScopePredicate => (defName, operation, _options, context) => {
  if (defName !== join || operation !== "read") {
    return undefined;
  }
  return (context as {role?: unknown} | undefined)?.role ? undefined : false;
};

/**
 * Post ⇄ Tag through a registered PostTag carrying data of its own, on one
 * adapter. p1 → t1 (2, primary), t2 (1, secondary), t3 (3, hidden);
 * p2 → t2 (5, primary); p3 has no tags.
 */
export async function buildThrough(log: HookLog) {
  const db = new Database({permission: {scope: joinScope("PostTag")}, globalHooks: requireRequest(log)});
  await registerDialectAdapter(db);
  await db.addDefinition({name: "Post", define: {title: {type: Sequelize.STRING, allowNull: false}},
    options: {hooks: roleHooks(log, "Post", false)},
    relationships: [{type: "belongsToMany", model: "Tag", name: "tags",
      options: {through: {model: "PostTag"}, foreignKey: "postId", otherKey: "tagId"}}]});
  await db.addDefinition({name: "Tag", define: {name: {type: Sequelize.STRING, allowNull: false}},
    options: {hooks: roleHooks(log, "Tag", false)},
    relationships: [{type: "belongsToMany", model: "Post", name: "posts",
      options: {through: {model: "PostTag"}, foreignKey: "tagId", otherKey: "postId"}}]});
  await db.addDefinition({name: "PostTag", define: {
    sortOrder: {type: Sequelize.INTEGER, allowNull: true},
    kind: {type: Sequelize.ENUM("primary", "secondary"), allowNull: true},
    hidden: {type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false},
  }, options: {hooks: roleHooks(log, "PostTag", true)}});
  await db.initialise();
  await db.sync();
  type Linkable = {addTags: (t: unknown[], o?: unknown) => Promise<void>};
  const {Post, Tag} = db.models;
  const p1 = await Post.create({title: "p1"}) as unknown as Linkable;
  const p2 = await Post.create({title: "p2"}) as unknown as Linkable;
  await Post.create({title: "p3"});
  const [t1, t2, t3] = [await Tag.create({name: "t1"}), await Tag.create({name: "t2"}), await Tag.create({name: "t3"})];
  await p1.addTags([t1], {through: {sortOrder: 2, kind: "primary"}});
  await p1.addTags([t2], {through: {sortOrder: 1, kind: "secondary"}});
  await p1.addTags([t3], {through: {sortOrder: 3, hidden: true}});
  await p2.addTags([t2], {through: {sortOrder: 5, kind: "primary"}});
  log.reset();
  return {db, schema: await createSchema(db)};
}

/**
 * Author on the default adapter; Book and Genre on a second one, so every
 * relationship between them is cross-adapter. `genres` uses a join model
 * ormize generates (so it is read by key, `btmKeys`), and `awards` a
 * registered one (read through it, `through-reads.ts`).
 *
 * a1 → books b1, b2; genres g1, g2; awards w1 (hidden), w2.
 */
export async function buildCross(log: HookLog) {
  const db = new Database({globalHooks: requireRequest(log)});
  await registerDialectAdapter(db);
  const second = await createAdapterForDialect();
  registerTeardown(second.teardown);
  db.registerAdapter(second.adapter, "second");
  await db.addDefinition({name: "Author", define: {name: {type: Sequelize.STRING, allowNull: false}},
    options: {hooks: roleHooks(log, "Author", false)},
    relationships: [
      {type: "hasMany", model: "Book", name: "books", options: {foreignKey: "authorId"}},
      {type: "belongsToMany", model: "Genre", name: "genres", options: {through: "AuthorGenre", foreignKey: "authorId", otherKey: "genreId"}},
      {type: "belongsToMany", model: "Award", name: "awards", options: {through: {model: "AuthorAward"}, foreignKey: "authorId", otherKey: "awardId"}},
    ]});
  await db.addDefinition({name: "Book", define: {
    title: {type: Sequelize.STRING, allowNull: false},
    authorId: {type: Sequelize.INTEGER, allowNull: true},
  }, options: {hooks: roleHooks(log, "Book", false)}}, "second");
  await db.addDefinition({name: "Genre", define: {name: {type: Sequelize.STRING, allowNull: false}},
    options: {hooks: roleHooks(log, "Genre", false)}}, "second");
  await db.addDefinition({name: "Award", define: {name: {type: Sequelize.STRING, allowNull: false}},
    options: {hooks: roleHooks(log, "Award", false)}}, "second");
  // A cross-adapter join model declares its keys: no association adds them.
  await db.addDefinition({name: "AuthorAward", define: {
    authorId: {type: Sequelize.INTEGER, allowNull: false},
    awardId: {type: Sequelize.INTEGER, allowNull: false},
    year: {type: Sequelize.INTEGER, allowNull: true},
    hidden: {type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false},
  }, options: {hooks: roleHooks(log, "AuthorAward", true)}}, "second");
  await db.initialise();
  await db.sync();
  type Row = {addGenres: (t: unknown[], o?: unknown) => Promise<void>; addAwards: (t: unknown[], o?: unknown) => Promise<void>; id: number};
  const {Author, Book, Genre, Award} = db.models;
  const a1 = await Author.create({name: "a1"}) as unknown as Row;
  await Author.create({name: "a2"});
  await Book.create({title: "b1", authorId: a1.id});
  await Book.create({title: "b2", authorId: a1.id});
  await a1.addGenres([await Genre.create({name: "g1"}), await Genre.create({name: "g2"})]);
  await Genre.create({name: "g3"});
  await a1.addAwards([await Award.create({name: "w1"})], {through: {year: 2001, hidden: true}});
  await a1.addAwards([await Award.create({name: "w2"})], {through: {year: 2002}});
  log.reset();
  const secondSequelize = (second.adapter as unknown as {sequelize: unknown}).sequelize;
  return {db, schema: await createSchema(db), secondSequelize};
}

/** Run `fn` with the checks armed: for engine calls made without GraphQL. */
export async function armed<T>(log: HookLog, fn: () => Promise<T>): Promise<T> {
  log.armed = true;
  try {
    return await fn();
  } finally {
    log.armed = false;
  }
}

/**
 * Run one operation as `role` (no role: an anonymous request), with the checks
 * armed. Errors come back rather than throwing, so a test can assert on them.
 */
export async function runAs(log: HookLog, schema: GraphQLSchema, role: Role | undefined, source: string) {
  log.armed = true;
  try {
    return await graphql({schema, source, contextValue: role ? {role: {name: role}} : {}});
  } finally {
    log.armed = false;
  }
}

/** As {@link runAs}, but the first error is thrown and the data returned. */
export async function dataAs(log: HookLog, schema: GraphQLSchema, role: Role | undefined, source: string) {
  const res = await runAs(log, schema, role, source);
  if (res.errors?.length) {
    throw res.errors[0];
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- assertions walk the result by field name
  return res.data as any;
}

/** `edges[].node[key]`, in order. */
export const nodes = (connection: {edges: {node: {[key: string]: unknown}}[]}, key = "name") =>
  connection.edges.map((e) => e.node[key]);
