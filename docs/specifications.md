# gqlize — Technical Specification

> **Status:** As-built specification. This document describes the system as it exists in
> the code today (version `6.0.0`). It is descriptive, not a requirements wishlist —
> unimplemented ideas are collected in [§13 Known Gaps / Roadmap](#13-known-gaps--roadmap).
> Source of truth is `packages/*/src`; file paths are given throughout so every claim can
> be checked against the code.
>
> **Looking for how-to examples?** See the [**Usage Guide**](guide.md) — this document is the
> reference; the guide is the tutorial/cookbook.

---

## Table of Contents

1. [Overview & Purpose](#1-overview--purpose)
2. [Architecture & Package Layout](#2-architecture--package-layout)
3. [Public API & Usage Lifecycle](#3-public-api--usage-lifecycle)
4. [Model Definition Schema](#4-model-definition-schema)
5. [Generated Schema Shape](#5-generated-schema-shape)
6. [Relay Connections & Global IDs](#6-relay-connections--global-ids)
7. [Permissions](#7-permissions)
8. [Lifecycle Hooks & Events](#8-lifecycle-hooks--events)
9. [Adapter Contract](#9-adapter-contract)
10. [Custom Scalars](#10-custom-scalars)
11. [Build, Test & Tooling](#11-build-test--tooling)
12. [The graphql Patch](#12-the-graphql-patch)
13. [Known Gaps / Roadmap](#13-known-gaps--roadmap)

---

## 1. Overview & Purpose

**gqlize** is a relational *databinder* that automatically generates a Relay-style GraphQL
schema over one or more data sources through pluggable **adapters**. Given a set of model
definitions, it produces a complete GraphQL schema — object types, Relay connections,
queries, and deep nested mutations — so consumers do not hand-write resolvers or SDL.

It was previously published as [`sql2gql`](https://github.com/VostroNet/sql2gql/tree/v3).

Distinguishing characteristics:

- **Adapter-based, multi-datasource** — the schema generator is decoupled from any specific
  ORM/database via the `GqlizeAdapter` contract; Sequelize is the reference implementation.
- **Fine-grained permissions** — per-model, per-field, per-operation, per-relationship, and
  per-class-method gates, plus a role-based helper.
- **Lifecycle hooks** — both Sequelize-style lifecycle hooks and gqlize-level `before`/`after`
  transforms keyed by an `Events` enum.
- **Deep nested mutations** — create/update/delete/add/remove/set/restore (+ belongsToMany
  `through` attributes) across relationships in a
  single mutation.
- **Relay global IDs & connections** — opaque IDs on primary/foreign keys with automatic
  translation, and a custom connection shape that carries a `total`.

Metadata: version `6.0.0`, MIT licensed, npm scope `@azerothian`, Node.js ≥ 24.

---

## 2. Architecture & Package Layout

The repository is a **pnpm workspaces + Turborepo** monorepo. The dependency graph is
acyclic:

```
graphql-types (leaf)
utilize (leaf) ──► ormize (backend) ──► gqlize (graphql) ──► ormize-adapter-sequelize (adapter)
                              └────────► ormize-zod4 (zod)
                              └────────► nestize (nestjs rest)
```

**Package architecture:** `graphql-types` + `utilize` form the base layer. `ormize`
builds on that base to provide the GraphQL-free backend manager. `gqlize` (GraphQL),
`ormize-zod4` (Zod) and `nestize` (NestJS REST) are three **projections** of one `Ormize`
instance. The sequelize adapter implements `GqlizeAdapter` (the graphql-typed adapter contract,
which now lives in `gqlize`) and is registered on an `Ormize` instance.

| Package | Path | Responsibility |
| --- | --- | --- |
| [`@azerothian/ormize`](../packages/ormize) | `packages/ormize` | GraphQL-free backend manager: `Ormize` class (`src/manager.ts`, with its engine in `src/engine/`), `registerAdapter`, fluent `define()`, `addDefinition`, `models`, hooks, `getAssociations`/`getFields`/`getGlobalKeys`, `initialise(options?)`/`sync`/`reset`, relationship wiring, the graphql-free resolution engine (`resolveFindAll`/`process*`/`resolve{Many,Single}Relationship`), and the generic (adapter-agnostic) typed-model system. No GraphQL dependency. |
| [`@azerothian/gqlize`](../packages/gqlize) | `packages/gqlize` | GraphQL layer: `createSchema(orm, options)` accepts an `Ormize` instance and generates the full Relay-style schema. Key files: `src/graphql/*` (builders), `src/graphql/resolvers/*` (the resolver registry), `src/graphql/snapshot/*` (serialisation), `src/cli/*` (the `gqlize` binary), `src/types/gqlize-adapter.ts` (the `GqlizeAdapter` contract). |
| [`@azerothian/ormize-zod4`](../packages/ormize-zod4) | `packages/ormize-zod4` | Zod v4 projection: `generateZodSchemas(orm, options)` → permission-gated `{ entity, create, update }` schemas per model. |
| [`@azerothian/nestize`](../packages/nestize) | `packages/nestize` | NestJS REST + Swagger projection: `NestizeModule.forRoot(orm, options)` + `buildOpenApiDocument`/`setupSwagger`. Drives the graphql-free ormize engine over REST; request bodies validated with the ormize-zod4 schemas. |
| [`@azerothian/ormize-adapter-sequelize`](../packages/ormize-adapter-sequelize) | `packages/ormize-adapter-sequelize` | Reference `GqlizeAdapter` implementation over Sequelize 6. Same `SequelizeAdapter` default export. Entry: `src/index.ts`; `src/type-mapper.ts`, `src/utils/where-ops.ts`, `src/utils/where-operators.ts`. Typesystem binding in `src/types/orm.ts` (`defineModel`, `SequelizeModel`, `IORSequelizeModel`). |
| [`@azerothian/utilize`](../packages/utilize) | `packages/utilize` | Shared, GraphQL-free foundation: `OrmAdapter` (backend adapter contract), `Definition`, `DefinitionField*`, `Association`, `Relationship`, `WhereOperators`, `Selection`, `DataType`/`DataTypes`, options/cache types; the generic definition typesystem (`src/types/orm.ts`: `ITypedDefinition`, `IORModel`); the `Events` enum; permission gate helpers + `createRoleBasedPermissions` (`src/gate.ts`, `src/permissions.ts`); and utilities (`logger`, `unique`, `word`, `waterfall`). |
| [`@azerothian/ormize-cache-ioredis`](../packages/ormize-cache-ioredis) | `packages/ormize-cache-ioredis` | `IORedisCacheStore`: a Redis/Valkey `CacheStore` for the ormize read cache, shared across processes. LRU index and eviction in Lua scripts. `ioredis` is an optional peer. |
| [`@azerothian/graphql-types`](../packages/graphql-types) | `packages/graphql-types` | Custom GraphQL scalars (`json`, `date`, `bigint`, `ip`, `upload`) and `createQueryType`. A local copy of `@vostro/graphql-types`. |

> **Runnable examples:** [`examples/gqlize-basic`](../examples/gqlize-basic) (GraphQL) and
> [`examples/nestize-rest`](../examples/nestize-rest) (REST) build the same domain on one ormize
> instance — see the [root README](../README.md#examples).

### Schema serialisation subsystem (`packages/gqlize`)

Three directories exist so a schema can be built once and rebuilt from an artifact later. The
design property they all serve is **one resolver implementation, two callers**:

| Path | Responsibility |
| --- | --- |
| `src/graphql/resolvers/` | Every resolver body, keyed by `kind` (`connection`, `singleRelationship`, `globalId`, `modelField`, `overrideOutput`, `instanceMethod`, `classMethod`, `mutationModel`, `csvImport`, `container`, `nodeField`, `extend`). `bind.ts` exports `bindField(config, binding, ctx)` — the **single** point at which any resolver is attached to any field, and the place the `FieldBinding` descriptor is stamped onto `extensions.gqlize`. |
| `src/graphql/snapshot/` | `ir.ts` (the serialisable `SchemaSnapshot`), `snapshot.ts` (`GraphQLSchema` → IR), `materialize.ts` (IR → `GraphQLSchema`), `fingerprint.ts`, `scalar-registry.ts`, `type-ref.ts`, `reachability.ts`, `ledger.ts`, `load.ts`. |
| `src/cli/` | `args.ts` (`node:util.parseArgs`), `config.ts` (discovery + loading), `profiles.ts`, `commands/{build,print,check}.ts`, and `index.ts` — the shebang shell that turns `run()`'s return value into an exit status. |

The live builder and the materializer both call `bindField`, so there is no second resolver
implementation that could drift from the first. Enforcing that, the snapshotter **throws** rather
than silently dropping anything it cannot describe: a `resolve`/`subscribe` with no binding, a
non-`Node` `resolveType`/`isTypeOf`, a non-JSON-serialisable enum internal value, an unregistered
scalar, or a non-representable default — each reported with its schema coordinate.

The artifact is JSON rather than SDL because `printSchema` discards enum *internal* values (the
`["name", "ASC"]` payloads behind `*OrderBy` members, fed straight to the adapter's `order`) and
never prints applied directives. SDL is available as a secondary artifact for codegen and CI diffs.

Root configuration files: `package.json` (scripts, `pnpm@11.23.0`), `pnpm-workspace.yaml`
(`packages/*`, `examples/*`, `tools/*`, plus the graphql override/patch, the peer-dependency
rules and the `allowBuilds` verdicts - pnpm 11 no longer reads a `pnpm` field from
`package.json`), `turbo.json` (task pipeline), `tsconfig.base.json`
(shared compiler options + `@azerothian/*` → `src/` path aliases), `tsconfig.json`
(`tsc -b` project references), and `patches/graphql@17.0.2.patch`.

---

## 3. Public API & Usage Lifecycle

The ormize package (`packages/ormize/src/index.ts`) exports the backend manager:

```ts
export class Ormize { /* GQLManager — registerAdapter, define, addDefinition, models, initialise, sync, reset, … */ }
```

The gqlize package (`packages/gqlize/src/index.ts`) exports the GraphQL layer:

```ts
export const createSchema = create;   // from ./graphql/index — accepts an Ormize instance
```

The Sequelize adapter's public API is its default-export class `SequelizeAdapter`, exported from `@azerothian/ormize-adapter-sequelize`.

### Consumer lifecycle

Canonical flow:

```ts
import { Ormize } from "@azerothian/ormize";
import { createSchema } from "@azerothian/gqlize";
import SequelizeAdapter from "@azerothian/ormize-adapter-sequelize";

// 1. Create the backend manager
const db = new Ormize();

// 2. Register one or more data-source adapters (the first becomes the default)
db.registerAdapter(new SequelizeAdapter({}, { dialect: "sqlite" }), "sqlite");

// 3. Register model definitions (optionally per adapter)
db.addDefinition(TaskDefinition);
db.addDefinition(ItemDefinition);

// 4. Wire relationships across adapters, then bring adapters online
await db.initialise();
await db.sync();

// 5. Build the GraphQL schema (gqlize wraps the ormize instance)
const schema = await createSchema(db, options /* GqlizeOptions */);
```

Backend-only CRUD is available without building a schema: `await db.models.Task.create({ name: "alpha" })`.

The resulting `schema` is a standard `graphql` `GraphQLSchema` and is executed with the
stock `graphql()` executor. A `schema.$sql2gql = { types }` property is attached for
introspection of the generated types.

**Validation is the last step of both `createSchema` and `materializeSchema`.** graphql validates a
schema lazily — once per *execution*, cached on the schema — and returns the same error list for
every operation, so a single malformed field (typically one written into `options.root`,
`options.extend` or an `override`) does not fail only the query that selects it: it fails *every*
query, at request time, with a message naming the coordinate but not the code that produced it.
`assertSchemaValid` (`graphql/utils/validate-schema.ts`) runs `validateSchema` at the end of the
build instead, and throws a `gqlize:`-prefixed error listing graphql's own messages with the
original errors kept on `error.errors`. Pass `options.validate: false` to skip it — see §11.

### Schema artifacts (`@azerothian/gqlize/snapshot`)

Step 5 can be split in two: build the schema once ahead of time, and rebuild an executable schema
from the artifact at boot. The subpath `@azerothian/gqlize/snapshot` exports the whole surface —
the `gqlize` CLI is a front-end over these and adds nothing a caller cannot do directly.

```ts
snapshotSchema(schema: GraphQLSchema, opts?: SnapshotOptions): SchemaSnapshot;
materializeSchema(snapshot, orm, options?): Promise<GraphQLSchema>;
loadSchema(artifactPath, orm, options?): Promise<GraphQLSchema>;   // read + parse + materialize
readSnapshot(artifactPath): Promise<SchemaSnapshot>;               // read + parse only
fingerprintDefinitions(orm, opts?): Fingerprint;
compareFingerprints(a, b): string[];                               // names of the differing parts
createScalarRegistry(extra?): ScalarRegistry;
SNAPSHOT_FORMAT_VERSION: number;

interface SnapshotOptions {
  scalars?: Record<string, GraphQLScalarType>;
  permissionProfile?: string;
}
interface MaterializeOptions extends SnapshotOptions {
  onMismatch?: "throw" | "warn" | "rebuild";        // default "throw"
  extendFactory?: (types: Record<string, GraphQLNamedType>) =>
    { query?: GraphQLFieldConfigMap<any, any>; mutation?: GraphQLFieldConfigMap<any, any> };
}
```

The lifecycle becomes: steps 1–4 unchanged (**the ormize instance is still mandatory** — it is the
resolution engine the materialized schema binds to; the artifact replaces only type construction),
then either `createSchema(db, options)` as above or `loadSchema(path, db, options)`.

Mandatory at *load*, that is. **Building an artifact needs no database.** Type construction reads
model metadata — `getFields` off `rawAttributes`, `getAssociations`, the type mapper, `softDeletes`
— and nothing on the path opens a connection; `fingerprintDefinitions` reads the same metadata. An
instance is build-ready after `initialise()`, which is in-memory apart from replaying a definition's
raw `queries` DDL; `initialise({ddl: false})` skips that replay and removes the last reason a build
would connect. `sync()` is never on the schema path. This is the same argument as the dialect
exclusion below, one step further: an artifact can be built by a CI job with no database service at
all and loaded against a live one.

Two contracts are easy to get wrong and are therefore enforced rather than documented alone:

- **Custom scalars must be passed at both ends.** Coercion is code and cannot be serialised, so the
  same `scalars` map goes to `snapshotSchema` and `materializeSchema`. Omitting it at load throws
  naming the scalar, rather than failing at request time.
- **`options.extend` and `options.root` are never serialised.** They are arbitrary user field
  configs with arbitrary resolvers; pass them at load exactly as you pass them to `createSchema`.
  `ledger.extendFields` records which keys survived the build-time permission gate. When an extend
  field must reference a *generated* type, use `extendFactory(types)` so it binds to the
  materialized instance rather than a stale one.

An artifact records only the model types its schema actually publishes. A permission bag that
denies both a model's query list field and its mutation entry leaves nothing in the schema
referring to that model, so the artifact carries no type for it and `ledger.modelTypes` does not
name it either — a restricted profile's artifact holds no trace of the models it hides. Relay
`node(id:)` is unaffected: it re-checks `permission.query` per request, and a model reachable
from nothing is one that predicate already denied.

Staleness is detected by `fingerprintDefinitions`, which hashes models, fields, relationships,
class methods, adapters, and the gqlize/graphql versions. It deliberately **excludes** the SQL
dialect — building against sqlite in CI and serving postgres in production is a supported setup and
does not change schema shape. It structurally **cannot** cover `options.permission`, which is a bag
of closures; `permissionProfile` is an opaque stand-in id, and `gqlize check` (strict by default)
closes the gap by rebuilding live and diffing the sorted SDL.

### Key `Ormize` (`GQLManager`) methods

Consumer-facing (`packages/ormize/src/manager.ts`):

- `registerAdapter(adapter, overrideName?)` — register an adapter; first one becomes `defaultAdapter`.
  The adapter must carry an `adapterName`, or the call must pass `overrideName`; a nameless adapter throws
  here rather than landing under the key `"undefined"` and leaving `defaultAdapter` unset, which used to
  surface as the *next* `addDefinition` blaming the definition for a name the adapter never supplied.
- `addDefinition(def, adapterName?)` — register a model definition (validates a unique `name`, wires the hook map, calls `adapter.createModel`).
- `initialise(options?)` — process all relationships, then validate every cross-adapter relationship's key columns,
  then `initialise(options)` every adapter. `options.ddl === false` reaches the adapters and asks them not to
  issue DDL, which is what makes an offline schema build possible for definitions carrying raw `queries`; the
  relationship and join-model wiring above it is in-memory and runs either way. The key check is a post-pass rather than part of wiring because a column
  need not exist yet when the relationship naming it is processed: relationships are wired concurrently, and a
  same-adapter association creates its foreign key as a side effect. A cross-adapter `foreignKey` / `sourceKey` /
  `targetKey` / `otherKey` naming a field that does not exist throws here — ormize reads such a column itself and
  cannot create it, so it must be declared in `define` by hand. See
  [guide §11](guide.md#11-multiple-data-sources).
- `sync(options?)` / `reset(options?)` — delegate to adapters.
- `asSystem(fn)` — runs `fn(systemContext)` for work with no request (RFC §6.5): no engine row scope, and RLS adapters use their `rls.bypassRole` with no settings. Throws before running `fn` if an adapter with RLS models has no `bypassRole`. Global filters still apply. The context is marked with a private symbol from `@azerothian/utilize/system-context`.
- Hook registration: `addHook`, `addHookObject`, `unshiftHook`, `unshiftHookObject`, `createHook`.
- Introspection: `getModel(s)`, `getDefinition(s)`, `hasDefinition`, `getFields`, `getAssociations`, `getGlobalKeys`.

Internal resolution methods invoked by generated resolvers:

- `resolveFindAll` — list query resolver (cursor→offset, `adapter.processListArgsToOptions` → `adapter.findAll` + count, fires `before` with `Events.QUERY`). Backward pagination (`before`/`last`) computes offset as `max(0, cursor.index - pageSize)` and clamps the limit to `min(pageSize, cursor.index)`. `last` without a cursor counts first and offsets from the end.
- `resolveSingleRelationship` / `resolveManyRelationship` — relationship resolvers. The same backward-pagination semantics apply to nested connections.
- `resolveInstanceMethod(defName, row, methodName, implementation, args, context)` — runs an instance method with `row` as `this`; on an RLS model, in the request's RLS transaction like `resolveClassMethod`. gqlize's and nestize's instance-method routes call it.
- `runRequest(context, fn)` — runs `fn` (an `extend` field's resolver) in one coordinated transaction when any RLS model is registered, so its engine calls share one RLS transaction per adapter.
- `resolveClassMethod` — invokes `Model[methodName](args, context)` with optional before/after. On an RLS model (RFC §6.5) it first opens a transaction with the request's settings and role and passes it as `context.transaction` (raw-SQL methods run their statement on it); no identity throws `ScopeDeniedError`; a method declared `unscoped` runs under the adapter's `rls.bypassRole` when one is configured.
- `processCreate` / `processUpdate` / `processDelete` — mutation executors; run `processInputs`, translate global IDs (`replaceIdDeep`), fire the matching `Events.MUTATION_*` hook, delegate to adapter functions, then `processRelationshipMutation`.
- `processRelationshipMutation` — the nested-mutation engine (see §5).
- `csvLimits(defName)` / `processCsv(defName, operation, request, context, selection?)` — CSV uploads:
  whether (and under what limits) a model takes them, and the all-or-nothing row-by-row executor
  over the three above (`engine/csv.ts`, see [CSV uploads](#csv-uploads)). Called by gqlize's model
  mutation resolver and nestize's `_csv` route.

> These internal resolution methods are invoked by gqlize's generated resolvers. They are members of
> the `Ormize` class (`packages/ormize/src/manager.ts`, backend-only), implemented in
> `packages/ormize/src/engine/` (`resolution.ts` for reads, `mutations.ts` for writes), and called
> from the GraphQL layer in `packages/gqlize`.

---

### Paging semantics

| Arguments | Behaviour |
| --- | --- |
| `first: N` | First N rows of the ordered set. |
| `first: N, after: C` | N rows after cursor C. |
| `after: C` | Default page size (100) of rows after cursor C. |
| `last: N` | Last N rows of the ordered set (count-then-offset). |
| `last: N, before: C` | N rows ending just before cursor C. |
| `before: C` | Default page size ending just before cursor C. |

Page size is always clamped: absent → 100 (DEFAULT\_PAGE\_SIZE); above 1000 → 1000 (MAX\_PAGE\_SIZE). Both constants live in `@azerothian/utilize/utils/page-size`.

### Default order

A primary-key ASC tiebreaker is automatically appended when `orderBy` does not already end with the PK. This ensures deterministic pagination on all dialects — including Postgres, where an UPDATE may physically relocate a row. The tiebreaker is applied at the adapter level (`processListArgsToOptions`) for root and per-parent queries, and in `processIncludeStatement` for separate includes.

### Read cache (`options.cache`)

`new Ormize({cache: {store, ...}})` puts an LRU cache in front of the adapter reads `resolveFindAll`
makes: the row fetch and every `count`. That covers every surface (GraphQL, REST, Temporal) and
eager-loaded relations, since those arrive in the root fetch. It is off unless `cache` is set. The
implementation is `packages/ormize/src/read-cache/`.

| Option | Default | |
| --- | --- | --- |
| `store` | (required) | A `CacheStore`: `MemoryCacheStore` (ormize, per process) or `IORedisCacheStore` (`@azerothian/ormize-cache-ioredis`, shared). |
| `ttl` | `60000` | Entry lifetime in ms. A definition's `cache.ttl` overrides it. |
| `maxEntrySize` | 1 MiB | A larger serialised result is returned but not stored. `0` means no limit. |
| `dedupe` | `true` | Concurrent identical reads share one adapter call. Each caller decodes its own copy. |
| `exclude` | none | Model names, or `(request) => boolean` over `{defName, operation, context}`. |
| `hooks` | `"bypass"` | `"cache"` also caches models with their own find/count hooks (see below). |
| `vary` | none | `(context) => value`, mixed into the key, to partition by caller. |
| `onError` | `console.warn` | Receives store failures. A failing store never fails a read. |

Store-level limits (`maxEntries`, `maxSize` in bytes) are options of the store, which evicts the
least recently used entry to stay within them.

**Key.** The key is a SHA-256 of a canonical form of the *adapter-native* options, taken after the row
scope, `definition.before` and every exposed-method `input` hook have run. Anything that changes
which rows match is therefore in it. Symbol keys (Sequelize `Op`) and Sequelize helper objects are
kept. `getGraphQLArgs`, `logging` and `benchmark` are left out. A model class is named. Any other
function, or a cycle, makes the read uncacheable. `vary(context)` and the generations of the read's
tags are appended.

**Tags and invalidation.** A read's tags are its model, every eager-loaded target, and their join
models. Invalidation is generational: `store.invalidate(tags)` increments a counter per tag, so keys
built from the old counters are never looked up again and age out. Invalidation happens:

- after every `process*` mutation, for the model plus all of its relationship targets and join models
  (nested verbs write those), including when the mutation throws;
- from the model hooks `afterCreate`/`afterUpdate`/`afterDestroy`/`afterRestore`/`afterSave`/
  `afterUpsert` and their bulk forms, on the model that fired them. This catches writes made straight
  through `orm.models.X`;
- again after the commit, when the write was part of a transaction (`OrmizeTransaction.afterCommit`,
  or the native transaction's `afterCommit` for a caller-supplied one). The first increment stops new
  reads hitting old entries. The second removes anything a reader outside the transaction cached
  before the commit made the write visible.

Writes ormize never sees (raw SQL, another service, a userland association write to a join table
with no definition) are only caught by TTL, or by calling `orm.readCache.invalidate([...])`.

**Bypass.** A read is never cached, and nothing is stored, when it runs inside a transaction (ambient
coordinator or `options.transaction`), when its model is excluded or has `cache: false`, or when its
options can't be fingerprinted. It is also skipped when its model has its own `beforeFind`,
`beforeFindAfterExpandIncludeAll`, `beforeFindAfterOptions` or `afterFind` (findAll) or
`beforeCount` (count) hooks, defined on the model or globally, unless `hooks: "cache"` or the
definition has a `cache` object. Those hooks run inside the adapter call, so on a hit they don't run
and their output from the miss is what was stored. `afterCount` and an included model's `afterFind`
are fired by ormize after the read, so they run on every hit.

**Rows.** Rows are cached only for an adapter that implements the optional `snapshotRows` /
`restoreRows` pair (§9). Otherwise only counts are cached. Values go through a JSON codec that keeps
`Date`, `Buffer` and `bigint`.

**Lookup.** A store may implement the optional `lookup(shape, tags)`, which reads the generations
and the entry in one call. Without it a read is `versions` then `get`, which for a networked store is
two round trips. Either way the entry key is `cacheEntryKey(shape, versions)`
(`@azerothian/utilize/utils/cache-key`), `shape:v1.v2…`, kept plain so a store can build it
server-side. `IORedisCacheStore` implements `lookup` in Lua, which halves the cost of a hit (0.55 ms
to 0.29 ms against a local Redis).

**Oversized results.** A result over `maxEntrySize` is returned and not stored, and its shape (the
key without generations) is remembered for one TTL. Until then a miss on that shape skips the
snapshot and encode, which are most of a miss's overhead, unless a deduplicated follower is waiting
for its own copy.

**Benchmark.** `packages/gqlize/__tests__/bench/read-cache.bench.ts` (opt-in, see AGENTS.md) prints
median latency for uncached, missed and hit reads, the cost of each phase, cold-burst deduplication
and write overhead.

---

## 4. Model Definition Schema

A **Definition** is the plain object passed to `db.addDefinition`. The full type lives in
`packages/utilize/src/types/definitions.ts` (`Definition`). The canonical, full-featured
example is `packages/gqlize/__tests__/helper/models/task.ts`.

### Fields

| Key | Purpose |
| --- | --- |
| `name` | Unique model name (required). |
| `datasource` | Optional adapter name; defaults to the manager's default adapter. |
| `define` | Field map. Each value is a `DefinitionField`: `type`, `allowNull`, `primaryKey`, `foreignKey`, `unique`, `defaultValue`, `values` (enum), `validate`, `description`, `comment`, `deprecated` (the `@deprecated` reason for the generated field), plus `args` and `resolve` (per-field GraphQL arguments and a field resolver — see [guide: Field arguments & field resolvers](guide.md#field-arguments--field-resolvers)), `writable` (opt a pk/fk back into mutation input; `false` opts a fk out of `writableForeignKeys`) and `ignoreGlobalKey`. |
| `override` | Per-field custom GraphQL type plus `input`/`output` transform functions (e.g. storing JSON in a string column but exposing a typed object). |
| `ignoreFields` | Columns to exclude from every generated type: the output type, both mutation inputs, the `where` filter and the `orderBy` enum. nestize and temporalize refuse them in filters and ordering too. |
| `generated` | Set by ormize, not by authors: marks the join model it registers for a cross-adapter `belongsToMany` that names no registered `through` model (`generateJoinModels`, `packages/ormize/src/engine/relationships.ts`). No projection exposes such a model — gqlize (`visible-models.ts`), nestize, ormize-zod4 and temporalize all skip it — and its relationship is a plain many-to-many (`Association.throughModel` is false). |
| `relationships` | Array of `Relationship`: `{ model, name, type, options }` where `type ∈ hasOne | belongsTo | hasMany | belongsToMany` and `options` carries `as`, `foreignKey`, `sourceKey`, `through`, `constraints`. `name`, a known `type` and a `model` naming an already-defined target are all validated at wiring time, before either the same-adapter or cross-adapter branch runs, and each throws naming the relationship. Cross-adapter key columns are re-checked in a post-pass at the end of `initialise()` (see §3). |
| `whereOperators` / `whereOperatorTypes` | Custom filter operators (async functions returning a where fragment) and their GraphQL input types. |
| `expose` | Declares which methods surface to GraphQL: `expose.classMethods.{query,mutations}` and `expose.instanceMethods.{query,mutations}`, each an `ExposedMethod`: `{ type?, args?, before?, after?, fields?, include?, input?, output?, orderBy?, where? }`. `type` may be a string model reference (`"Task"`) or a list (`"Task[]"`), or a concrete GraphQL type. See [Exposed methods](#exposed-methods). |
| `classMethods` / `instanceMethods` | The implementations behind `expose` (in the Sequelize adapter these are placed under `options.classMethods` / `options.instanceMethods`). |
| `deprecated` | Model-level `@deprecated` reason. GraphQL cannot deprecate an object type, so the mark lands on the two fields that lead to the model: `QueryModels.<Name>` and `MutationModels.<Name>`. |
| `deprecations` | Central deprecation map, mirroring `comments`: `deprecations.{fields,classMethods,instanceMethods}[key] = reason`. Wins over a `deprecated` written on the declaration itself, which is what lets a definition deprecate something it did not author — a relationship, an inherited column. See [Deprecation](#deprecation). |
| `before` / `after` | gqlize-level transforms discriminated by the `Events` enum (see §8). |
| `hooks` | Sequelize-style lifecycle `HookMap`. Merged with `options.hooks`; a hook named in both runs both, top-level first. |
| `cache` | This model's part in the read cache (§3). `false` keeps every read of it out. `{ttl}` overrides the cache-wide TTL, and also opts in a model that has its own find/count hooks. |
| `queries` | **Sequelize adapter only.** Raw create/drop DDL registered against the definition (`{ [name]: { create, drop } }`, each a string or a thunk). `initialise()` replays every `create`, and `reset()` replays the `drop`s then the `create`s. This is the adapter's only I/O in `initialise()`, which is why `initialise({ddl: false})` — the offline schema build — turns it off. |
| `options` | Adapter-specific options passed through to the data source (Sequelize: `tableName`, `paranoid`, `indexes`, `hooks`, …). Also `autoInclude: false` to opt this model out of root-level eager resolution (see §5). |
| `options.filters` | Global filters (RFC §5). Each key is a filter name; its value declares a static `PortableWhere` and optionally which of `read` / `update` / `delete` it applies to (default all three). A global filter is the same for every caller (it must not reference the principal — anything caller-dependent belongs in `scope`). The engine AND-s applicable filters into every read and write chokepoint alongside the scope: root lists, `total`, `node(id:)`, eager and lazy relationship fields, through reads, the `required` filter path, and `update`/`delete`/`select` write paths. Server-side bypass: `orm.withoutFilters(["name"], fn)` via `AsyncLocalStorage`. `initialise` compiles every filter through its adapter and throws `ScopeConfigurationError` for one the adapter can't express or one whose relationship filter reaches another adapter. See §7 for the `queryDeleted` gate on the built-in soft-delete filter. |
| `options.rls` | Postgres row-level security (RFC §6). `enabled: true` runs `ENABLE ROW LEVEL SECURITY` on the table in `sync()`. `force: true` (the default) runs `FORCE ROW LEVEL SECURITY` so the table owner is also subject to policies. `policies` is a keyed map of policy declarations: each has `as` (`"permissive"` or `"restrictive"`), `for` (`"all"`, `"select"`, `"insert"`, `"update"`, `"delete"`), `to` (role name or array), `using` (a `PortableWhere` or `sql` tagged template), and `withCheck` (defaults to `using` for all/insert/update). Policy name in Postgres: `<tableName>_<key>`. Non-Postgres adapters ignore this. `rls.setting(name, type)` and the `sql` tag are imported from `@azerothian/ormize/rls`. See also `compileRlsPolicies` in `@azerothian/utilize/permissions` for generating policies from role-based scope rules. A policy may use relationship quantifiers and `via`; a hop into a table that itself has RLS compiles to a generated `SECURITY DEFINER` function (`gqlize_rls_<hash>`, owned by the adapter's `rls.bypassRole` or the syncing role, which must bypass RLS; `sync()` refuses otherwise), so self-referencing and mutually referencing policies don't recurse. A SELECT policy may hide soft-deleted rows only through the adapter's `rls.softDeleteFlag` (RFC §6.8). The `sql` tag throws on interpolated values. |

### Example (trimmed from `task.ts`)

```ts
export default {
  name: "Task",
  define: {
    name: {
      type: Sequelize.STRING,
      allowNull: false,
      validate: { isAlphanumeric: { msg: "letters and numbers only" } },
    },
    options: { type: Sequelize.STRING, allowNull: true }, // stored as JSON string
  },
  // Transform mutation input by event type
  before(req) {
    if (req.type === events.MUTATION_CREATE) {
      return { ...req.params, mutationCheck: "create" };
    }
    return req.params;
  },
  after(req) { return req.result; },
  // Expose a JSON string column as a typed GraphQL object
  override: {
    options: {
      type: { name: "TaskOptions", fields: { hidden: { type: GraphQLString } } },
      output: (result) => JSON.parse(result.get("options")),
      input:  (field)  => JSON.stringify(field),
    },
  },
  relationships: [
    { type: "hasMany",       model: "TaskItem", name: "items",    options: { foreignKey: "taskId" } },
    { type: "hasOne",        model: "Item",     name: "item",     options: { foreignKey: "taskId" } },
    { type: "belongsToMany", model: "Item",     name: "btmItems", options: { through: "btm-tasks", foreignKey: "taskId" } },
  ],
  // Custom filter operator usable in `where`
  whereOperators: {
    async hasNoItems() {
      return { id: { [Op.notIn]: Sequelize.literal(`(SELECT DISTINCT("taskId") FROM "task-items")`) } };
    },
  },
  whereOperatorTypes: { hasNoItems: GraphQLBoolean },
  // Surface methods to GraphQL
  expose: {
    classMethods: {
      query:     { getHiddenData: { type: /* GraphQLObjectType */, args: {} } },
      mutations: { reverseName:   { type: "Task", args: { input: /* ... */ } } },
    },
  },
  options: {
    tableName: "tasks",
    classMethods: { async getHiddenData() { return { hidden: "Hi" }; } },
  },
} as Definition;
```

### Exposed methods

An entry under `expose` is an `ExposedMethod` (`packages/utilize/src/types/definitions.ts`). Beyond
the schema shape (`type`, `args`) and the hooks (`before`, `after`) every target understands,
an entry may declare what the method *needs loaded* and how it *shapes the query it is selected
in*. Those keys are read by `packages/utilize/src/exposed-methods.ts` — GraphQL-free, so
gqlize, ormize and every adapter agree on what a declaration means:

| Key | Shape | Read by | Effect |
| --- | --- | --- | --- |
| `fields` | `string[]` \| `"*"` | `methodProjection` | Columns unioned into the projection when the method is selected. `"*"` drops narrowing for that query. |
| `include` | `DeclaredIncludeMap` (`{ [relName]: Partial<IncludeDescriptor> }`) | `methodProjection` | Relations merged into the include plan. `target`/`associationType` are filled from the live association by `normalizeDeclaredInclude` (`packages/gqlize/src/manager.ts`). |
| `input` | `(params, ctx) => params` | `methodOptionHooks` | Carried on `Selection.optionHooks` and run against the built query options. |
| `output` | `(value, ctx) => any` | `create-complex-fields.ts` | Produces the field value; makes the implementation optional. |
| `orderBy` | `string[]` \| `(direction, ctx) => OrderEntry[]` | `computedOrderableFields`, `expandOrderBy` | Contributes `<name>ASC`/`<name>DESC` to the model's orderBy enum; expanded to real ordering at query time. |
| `where` | `string` \| `{ type?, operators?, resolve }` | `computedWhereFields`, `computedWhereOperators`, `whereOperatorsFor` | Contributes a nested operator object to the model's `where`, resolved as a custom where-operator. `type` is the GraphQL input type the operators take and defaults to `GraphQLString`; the `string` form names a real column and borrows its type instead. |

Rules the surface holds to:

- **Push-down only.** `orderBy` and `where` must yield query fragments. Nothing is sorted or
  filtered in memory afterwards: post-filtering would break `first`/`last` and cursor offsets
  and desync `total`, and fetch-all-then-filter is a DoS vector on exactly the models that
  invite it.
- **Permission-gated contributions.** `computedOrderableFields` and `computedWhereFields` both
  filter through `permission.queryInstanceMethods` — sortability and filterability each leak a
  denied field's value.
  The portable `where: "column"` form carries a second gate: it is dropped outright when the
  borrowed column is not itself filterable — denied by permissions, or simply not filterable on
  that backend — rather than falling back to a default type, so a denied column cannot be
  reached through a computed alias (`packages/graphql-types/src/adapter-args.ts`).
- **Declared `fields` are server-side.** They load columns the client's selection set could
  never reach. The definition author wrote both sides, so it is their call; it is documented
  rather than discovered.
- **Ordering.** `fields`/`include` merge into the projection first, then `definition.before`,
  then each selected method's `input` in declaration order — `input` sees the final options and
  gets the last word. `output` then produces the value and `after` post-hooks it.
- **Aliases.** The same method selected twice with different args runs `input` once per
  selection occurrence and `output` once per row per occurrence.
- **Collisions.** `assertNoExposedMethodCollisions`, called from `create-model-type.ts` (the one
  point that sees both the model's columns and its `expose` block), throws when an exposed
  instance method's name is a column, or when a name appears in both `instanceMethods.query` and
  `instanceMethods.mutations` — both targets resolve to the same implementation namespace.
- **No schema-shape change.** `exposeProjection` (`packages/gqlize/src/graphql/snapshot/fingerprint.ts`)
  is unchanged by these keys, so existing schema snapshots stay valid.

`expose.instanceMethods.mutations` is the write-side target: pre-commit transforms, surfaced as
the mutation's `apply` argument (§5) and run by `applyInstanceTransforms`
(`packages/ormize/src/engine/mutations.ts`) after `definition.before` and immediately before the adapter
persists. On create the transform's `this` is the pending values object; on update it is the
live row, wrapped in a recording proxy so direct writes (`this.name = …`) are captured and
persisted alongside a returned partial — the Sequelize adapter's update path persists the values
map, not the row's own mutations. Transforms run **inside the mutation's transaction**, so a
throw rolls the whole mutation back, nested relationship writes included; they must not reach
outside it. Gated by `permission.mutationInstanceMethods`.

### Typed definitions (opt-in typesystem)

By default `Ormize.models` is `{ [name: string]: any }`. An opt-in, type-level system makes
`db.models.<Name>` a fully-typed model — instance attributes + `classMethods` statics — without
changing runtime behaviour. It is layered to keep the **core adapter-agnostic**:

| Layer | Location | Provides |
| --- | --- | --- |
| Generic plumbing | `utilize/src/types/orm.ts` | `ITypedDefinition<Name, Instance, Statics>`, `AnyTypedDef`, `ModelNameOf`, the generic **`IORModel<TBase, Required, Optional>`**, and the `IORBaseRegistry` HKT registry (fp-ts URI pattern). No `sequelize`. |
| Sequelize binding | `ormize-adapter-sequelize/src/types/orm.ts` | `defineModel<TInstance, TStatics>()`, the `"sequelize"` `IORBaseRegistry` augmentation → `ModelStatic<…>`, `IORSequelizeModel`, `SequelizeModel<Req, Opt>`, and the adapter's `__base` brand. The only sequelize-coupled file. |
| Manager | `ormize/src/manager.ts` | `GQLManager<TModels, TBase>` / `Ormize` (both defaulted for backward compat), the fluent synchronous `define()` (applies `IORModel<TBase, [D], []>`; models created in `initialise()`), and `registerAdapter` threading `TBase` from the adapter's `__base` brand. Imports **no** sequelize or graphql. |

Authors declare the instance interface the standard Sequelize v6 way
(`Model<InferAttributes<M>, InferCreationAttributes<M>>`) and register with
`new Ormize().registerAdapter(adapter).define(defineModel<TInstance, TStatics>(def))`.
`IORModel` composes fragments with **required** (required members) and **optional** (`?` members)
buckets. Type-level parity (including optionality, which needs `strictNullChecks`) is verified by
`ormize-adapter-sequelize/__tests__/types/orm.test-d.ts` under
`tsconfig.test-d.json` (`pnpm typecheck:types`); runtime integration by
`__tests__/define-model.test.ts`. Note: `DataType → TS` inference is intentionally **not**
attempted — Sequelize v6 types `UUID`/`JSON`/`BOOLEAN`/… as one indistinct
`AbstractDataTypeConstructor`, so attribute types are author-declared.

---

## 5. Generated Schema Shape

Schema construction is orchestrated by `createSchemaObjects` in
`packages/gqlize/src/graphql/index.ts`, iterating `instance.getDefinitions()` through
`waterfall` reducers into a shared `SchemaCache`
(`packages/gqlize/src/graphql/create-schema-cache.ts`), in dependency order: model types →
list objects → class-method queries → mutation inputs → mutation models → class-method
mutations.

### Root query

| Field | Meaning |
| --- | --- |
| `node` | Relay node lookup by global ID. |
| `models` | `QueryModels` object; one Relay connection field per model (`edges { node } pageInfo total`). |
| `classMethods` | Per-model exposed **query** class methods. |

Extra query fields may be injected via `options.extend.query`.

### Root mutation

| Field | Meaning |
| --- | --- |
| `models` | Per-model `create` / `update` / `delete` operations, each supporting **nested relationship mutations**; `restore` in addition on a soft-deleting model; `createCsv` / `updateCsv` / `deleteCsv` when CSV uploads are on (see [CSV uploads](#csv-uploads)). |
| `classMethods` | Per-model exposed **mutation** class methods (`MutationClassMethods`). |
| `csvImport` | Several CSV files, each a create or an update on its own model, applied as one unit with `@ref` labels linking rows across them. Present when at least one model's field takes `createCsv` or `updateCsv` (see [Multi-file imports](#multi-file-imports)). |

Extra mutation fields may be injected via `options.extend.mutation`. Subscriptions are not
generated: `options.subscriptions` is accepted and ignored (the generator is commented out —
§13), so a subscription root has to be hand-written and merged in through `options.root`.

### Field builders (per model type)

`create-model-type.ts` merges three lazily-cached builders:

- `create-basic-fields.ts` — scalar/column fields. Primary and foreign keys become Relay
  **global-id** fields; other columns go through the adapter's type mapper. Honors
  `ignoreFields`, `override`, and the `permission.field` gate. If an `id` field exists the
  type implements the Relay `nodeInterface`.
- `create-related-fields.ts` — associations. `belongsTo`/`hasOne` → single-object fields via
  `resolveSingleRelationship`; `hasMany`/`belongsToMany` → nested Relay connections via
  `resolveManyRelationship`. Gated by `permission.relationship`.
- `create-complex-fields.ts` — exposed instance-method query fields. Gated by
  `permission.queryInstanceMethods`. A field's `output` (if declared) produces the value,
  otherwise the `definition.instanceMethods` implementation is invoked with `this` bound to the
  row; `after` post-hooks either. The builder also records the selection so the method's
  `fields`/`include`/`input` declarations reach the query (see
  [Query resolution & eager loading](#query-resolution--eager-loading)).

### Soft delete

A model whose adapter reports `softDeletes(defName)` gains two schema elements, both optional and
both gated:

- a `deleted: GQLTDeletedFilter` argument (`EXCLUDE` | `INCLUDE` | `ONLY`, default `EXCLUDE`) on
  every list field the model appears in, and a matching field on its entry in each parent's
  `include` input, gated by `permission.queryDeleted`;
- a `restore` argument on the model's mutation field, reusing the `delete` filter type
  (`[GQLTQuery{Model}Where]`) rather than minting a second identical one, gated by
  `permission.mutationRestore`.

`GQLTDeletedFilter` is a single module-level enum in
`packages/graphql-types/src/adapter-args.ts` shared by every model, so the schema carries one copy
however many models soft delete.

Both are **build-time** gates, so a denied caller's schema does not contain the element and a
query naming it fails GraphQL validation rather than at resolution.

`deleted` applies per query node. A backend's implicit "live rows only" predicate is attached to
each fetch, join and count independently, so the value is carried onto the root options, every
include entry, and both count paths (`countOptions` and the count-only bag) — otherwise `total`
and `edges` answer from different row sets. Single-valued relationship fields
(`belongsTo`/`hasOne`) and `node(id:)` also carry the `deleted` argument (RFC §5.4), gated by
`permission.queryDeleted` on the target model (singular fields) or any visible soft-deleting model
(`node`).

### Deprecation

`@deprecated` needs no directive support in the IR — graphql-js models `deprecationReason` natively
on fields, arguments, input fields and enum values, so it survives `printSchema`, introspection and
the artifact round-trip for free.

A reason can be written in two places, and `deprecationFor` (`packages/utilize/src/utils/deprecation.ts`)
is the single point that resolves between them: the central `definition.deprecations` map wins over a
`deprecated` written on the declaration itself. That is the same precedence `comments.fields` already
uses over a field's own `description`, and for the same reason — a definition can only deprecate a
declaration it did not author (a relationship, an inherited column) through the map. An empty string
is treated as "not deprecated" rather than emitted as `@deprecated(reason: "")`.

Where a reason lands:

| Written as | Marks |
| --- | --- |
| `define.<field>.deprecated`, `deprecations.fields.<field>` | the column's output field (including global-id and `override` fields), its mutation-input field, and **both** halves of its `orderBy` enum pair — a deprecated column should not stay silently sortable |
| `deprecations.fields.<relationship>` | the relationship field, single-object or connection |
| `deprecations.fields.<method>`, `expose.instanceMethods.query.<method>.deprecated` | the instance-method query field (which takes its description from `comments.fields` too) |
| `deprecations.classMethods.<method>`, `expose.classMethods.query.<method>.deprecated` | the class-method query field |
| `deprecations.instanceMethods.<method>`, `expose.instanceMethods.mutations.<method>.deprecated` | that transform's field on the model's `GQLT{Def}InstanceMutations` (`apply`) input — the same set `comments.instanceMethods` describes |
| `definition.deprecated` | `QueryModels.<Name>` and `MutationModels.<Name>` — GraphQL has no way to deprecate an object type |

One asymmetry is the spec's, not gqlize's: **graphql rejects `@deprecated` on a required input field**,
since a client cannot stop sending a value it is obliged to send. A deprecated `NOT NULL` column
therefore shows the reason on `{Def}OptionalInput` (update) and not on `{Def}RequiredInput` (create).

Deprecation is schema shape: it prints into the SDL, so artifacts carry it and no rebuild is needed to
see it. It is also part of the `models` fingerprint, so adding or changing a reason makes an existing
artifact stale and `gqlize check` reports it.

### Mutation inputs & deep writes

`create-mutation-input.ts` generates `{Def}RequiredInput` (create), `{Def}OptionalInput`
(update), `{Def}UpdateInput` / `{Def}SelectInput` (`where`/`limit`/`input`), and delete filter
inputs. The top-level model mutation exposes `create` / `update` / `delete` / **`select`**, plus
**`apply`** (`create-mutation-model.ts`) when the model exposes instance-method transforms — an
input object with one field per `expose.instanceMethods.mutations` entry, typed by that entry's
`args` (or `Boolean` when it declares none), gated by `permission.mutationInstanceMethods`. `apply`
is offered only alongside a `create` or `update` argument. A model that may be updated but has no
update input (nothing writable by hand) while a transform is allowed still gets `update`, whose
`{Def}UpdateInput` then holds only `where` and `limit`, so its transforms can run on existing rows;
it gets no `select`. The engine rechecks `mutationInstanceMethods` (from the ormize instance's own
permission bag) before running each transform, for hosts that call `processCreate` /
`processUpdate` / `processCsv` directly. For each
association it also emits nested sub-fields, enabling deep writes, applied by
`processRelationshipMutation` (`packages/ormize/src/relationship-mutations.ts`) via the Sequelize association
accessors (recursion depends on the graphql patch, see §12). The sub-fields per association type:

- **hasMany / belongsToMany:** `create` (new records), `update` (`where`+`input` pairs),
  `add` (associate existing by where), `set` (replace the entire set with matching existing
  records), `remove` (disassociate matching), `delete` (delete matching), `restore` (undelete
  soft-deleted matching, paranoid models). `add`/`set` entries are bare filters, with one
  exception: a **belongsToMany in through mode** takes `{ where, through }`, `through` writing
  join-row columns. Through mode (`isThroughMode`, `packages/utilize/src/gate.ts`) needs
  `Association.throughModel` (the join model is a definition the author registered, set by
  `Ormize.getAssociations`; an implicit table or a `generated` one is not) and a permission bag
  that lets the join model be seen. `through` is a typed input (`<Model><Rel>ThroughInput`) of the
  join model's columns that pass `isThroughInputField` — its `mutationCreateInput`, minus the two
  join keys, every primary/foreign key (the payload is not run through the id codec) and
  `ignoreFields` — all optional, and is omitted when no column qualifies. The engine
  (`splitLinkEntry` in `relationship-mutations.ts`) makes the same decisions on every route with
  the caller's permission bag, which each projection passes as `Selection.permission` (gqlize: the
  bag its schema was built with, visible-model fold included, via `GqlizeBinding.buildPermission`;
  nestize and temporalize: the bag for the call; a direct server call passes none and is held to
  the structural rules only). It refuses, with `ThroughInputError`, a bare filter in through mode,
  a `{ where, through }` entry outside it, and any `through` key `isThroughInputField` rejects;
  what passes runs through `processInputs` on the join model. nestize answers the error with 403,
  temporalize with a non-retryable `Forbidden`. A `set` whose entries carry `through` clears the
  links and links each entry with its own values (a kept link is rewritten with those values or the
  column defaults); a `set` with no `through` is one accessor call, as before.
  A column's input type is built once per schema (`columnInputType` in
  `create-mutation-input.ts`, cached on `SchemaCache.columnInputTypes`) and shared by every input
  that writes it: the join model's own update input and each relationship's `ThroughInput`. The
  type mapper builds a new enum per call, so an enum column on a join model otherwise put several
  types of one name in the schema (#87).
- **belongsTo / hasOne:** `create`, `update`, `set` (associate an existing record found by a
  where filter → `accessors.set`), `remove` (`Boolean` → disassociate via `set(null)`),
  `delete`, `restore`.

**`select`** (top-level and every relationship, entries `{ where, input }`) finds existing records
by filter and runs **further relationship mutations** on them via `input` **without modifying the
found records** — no field write, no create/update/delete; scalar fields in `input` are ignored.
Nested `select` is **relationship-scoped** (`source[accessors.get]({ where })`, firing
`beforeFind`/`afterFind`); top-level `select` finds globally (`adapter.findAll`) and returns the
found rows. Implemented by `processSelect` (top-level) and the `select` branch of
`processRelationshipMutation` (`relationship-mutations.ts`), which recurse without calling
`processCreate`/`processUpdate`/`processDelete` on the selected rows.

### CSV uploads

This section describes how CSV uploads are built. For using them, see [CSV uploads](csv.md); for
the client-facing surface, see the [CSV API reference](csv-api.md).

`GqlizeOptions.csv` (read by the `Ormize` constructor, like `cache`) turns on CSV uploads: `true`
for the default `CsvLimits` (`maxRows` 1000, `maxBytes` 5 MB), or an object overriding them. A
definition's own `csv` either opts the model out (`false`) or overrides the limits; it cannot opt a
model in when the instance has CSV off. `orm.csvLimits(defName)` resolves the two
(`packages/ormize/src/csv/limits.ts`) and is what every surface asks.

**Schema.** `create-mutation-model.ts` adds `createCsv`, `updateCsv` and `deleteCsv` (all
`GQLTUpload`) beside `create`, `update` and `delete`, each only where its JSON twin is present, so the
operation's own gates and the "nothing writable" omission carry over. A shared module-level
`GQLTCsvOptions` input (`keys: [String!]`, `delimiter: String`) is added as `csv` when any of them
is. Two further conditions: `orm.csvLimits(defName)` is set, and the build-time
`permission.mutationCsv(defName)` allows it. Whether a model has CSV is part of the `models`
fingerprint (recorded only when on, so existing artifacts stay current).

**Export.** The read side. A root list connection (`<Model>List`, data source `findAll`) gets a
`csv(columns: [String!], delimiter: String, header: Boolean): String!` field when
`orm.csvLimits(defName)` is set and the build-time `permission.queryCsv(defName)` allows it
(binding kind `connectionCsv`, resolver `resolvers/csv-export.ts`). It formats the page the
connection fetched, so `where`, `orderBy`, paging, row scope and OUTPUT hooks are the list's own.
Its columns are the node type's leaf fields with no arguments that are not exposed methods; each
cell is the node field's own resolver output run through the field type's `serialize`, so ids are
global ids and enums their names. Selecting `csv` counts as selecting rows
(`isConnectionRowsSelected`) and widens the read to every column (`isConnectionCsvSelected` in
`buildSelection`). Relationship connections have no `csv`. The text comes from ormize's
`writeCsv` (`src/csv/write.ts`): RFC 4180 quoting, CRLF, `\N` for null, an empty cell for a value
the row lacks, so a file reads back through `readCsv` unchanged. nestize's `GET /:resource/_csv`
does the same over the list route's query, capped at the model's `maxRows`.

**Engine.** `processCsv` (`packages/ormize/src/engine/csv.ts`) is a transport, not a write path:
every row becomes one `processCreate` / `processUpdate` / `processDelete` call. The
mass-assignment allow-list, `override.input`, scope, hooks, `apply` and read-cache invalidation
therefore hold without being restated. The order of work is the CSV-specific part:

1. `readCsv` (`src/csv/read.ts`) streams the upload through csv-parse, enforcing `maxBytes` across
   chunks and `maxRows` as records arrive, and checks the header (present, no blank or repeated
   names). `csvChunks` (`src/csv/source.ts`) accepts text, bytes, any async iterable (Node or web
   stream), graphql-upload's `createReadStream()` / `promise`, and a web `File`/`Blob`.
2. The header is split into key columns and input columns. Key columns (update/delete only) are
   `csv.keys` plus every `where.…` column. When neither is given, they default to the primary key.
   A delete takes only keys, an update needs at least one input column, and a create refuses
   `where.…` columns.
3. **Every row is converted before the first write.** The surface supplies `checkColumns` and
   `toArgs`. An empty cell is omitted (on update: column untouched) and `\N` is `null`. A blank key
   cell, or a `toArgs` that yields an empty `where`, is refused: either would act on the whole table.
4. The writes run inside one `orm.transaction`. An update/delete row that changes nothing is
   `CSV_ROW_NO_MATCH`, reported identically whether the row is absent or scoped out.

Everything is reported as a `CsvUploadError` (`src/csv/errors.ts`) with a stable `code`, plus `row`
(1-based, header excluded), `column` and, in a multi-file import, `file` where they apply. A failed
write is wrapped as `CSV_ROW_FAILED` with the engine's error as `cause`.

**Cell conversion is the surface's.** gqlize (`graphql/resolvers/csv.ts`) reads the input and where
types off the field being resolved, not the schema cache, so a materialized artifact behaves the
same. Each cell is converted by its field's type, then the row goes through graphql's
`validateInputValue` / `coerceInputValue`. A CSV can therefore send nothing a JSON argument could
not, and a column missing from the input type is a `CSV_HEADER` error. Errors become `GraphQLError`s
with `code` / `row` / `column` (and `causeCode`) in `extensions`, deliberately without
`originalError`: graphql-yoga masks a GraphQLError wrapping a plain `Error`. nestize
(`src/csv.ts`) converts by column descriptor (`csvCellValue`) and validates with its zod schemas.

**Header paths.** `parseCsvHeader` (`packages/ormize/src/csv/header.ts`) reads a header as segments
separated by `.` or `?`, each optionally indexed (`add[1]`), with an optional trailing operator
(`[in]`, `[Op.in]`). Resolving a path is the surface's job:

- **gqlize** walks the argument's input types, so every relationship verb and every filter operator
  the schema offers is reachable. The walk:
  - inserts an omitted `input` (update/select entries) or `where` (belongsToMany add/set entries);
  - skips a `where` written where the entry is already a filter type;
  - takes entry `0` of a list of objects when no index is given;
  - defaults a filter field's operator to `eq`.

  Rows are then built by placing each cell at its path. Object nodes have no prototype, and list
  entries are held in a map by index until they are compacted, so a header's `[n]` costs one entry
  whatever `n` is. Paths sharing a prefix therefore build one
  object, which is how columns under one verb merge into one entry. List holes left by entries whose
  cells were all empty are compacted out. Two headers resolving to the same path, or one inside the
  other, are a `CSV_HEADER` error. A list-of-values leaf takes `csvList` (`a|b` or a JSON array).
- **nestize** takes only single-field `where.<field>[op]` key columns. It uses `CSV_LIST_OPERATORS`
  to know which operators take lists, and refuses relationship columns: its zod input schemas hold
  columns only.

### Multi-file imports

`processCsvImport` (`packages/ormize/src/engine/csv-import.ts`) applies several uploads, each a
create or an update on its own model, as one unit. `GqlizeOptions.csv.maxFiles` caps the file count
(default 10, `resolveCsvMaxFiles`). Each file is read, split and converted with the one-file
helpers (`columnsFor`, `planRow`, `write`). The additions are:

1. **Labels.** A file's `@ref` column (`CSV_REF`) labels its rows. Labels are unique across the
   import. A label on an update row names the row it matched, which must be exactly one.
2. **References.** A header ending in `.@ref` (`isCsvRefHeader`) names labelled rows. A reference
   to another file is a dependency edge. A reference within a file must point at an earlier row. A
   reference may not be a match column.
3. **Order.** Files run in a dependency order (`writeOrder`) that keeps the given order where it is
   free. A cycle is a `CSV_HEADER` error.
4. **Placeholders.** Before conversion, every reference cell is replaced with tokens
   (`\u0000csv-ref:<nonce>:<label>`). The nonce is random per import, so a cell cannot spell out a
   token and have an id swapped into a field of its choosing. When the surface supplies
   `request.refTarget(column)`, a label of any other model is refused here, before any write. Every row of every file is converted, through the surface's `toArgs`,
   before the transaction opens. Inside it, just before a row is written, `resolveTokens` swaps each
   token for `request.refValue(defName, row)` of the row it names. That is a global id in gqlize and
   the raw key in nestize. A token in a single-valued field holding several labels is refused.
5. **Selection.** `request.selection(defName)` supplies each model's write selection. gqlize's carries
   the `translateFilter` that decodes global ids, references included. Without it they would reach
   the adapter encoded.

**gqlize.** `csvImport(files: [CsvImportFile!]!)`. `CsvImportFile` has:

- `model`, a per-schema enum `CsvImportModel` of every model whose `models.<Model>` field takes
  `createCsv` or `updateCsv`;
- `operation` (`GQLTCsvImportOperation`);
- `file`, `name`, `keys` and `delimiter`.

The resolver (`graphql/resolvers/csv-import.ts`, binding kind `csvImport`) refuses a file whose
model field lacks the `<operation>Csv` argument, so every build-time gate on that argument holds. It
then converts against that field's input types with `csvRequest`, handing it a `CsvModels` (each
relationship's target, each model's single primary key). The path walker uses that to resolve
`….@ref`:

- an `ID` leaf takes the id;
- a relationship takes its `add` (to-many) or `set` (to-one);
- an entry takes its filter as `<pk>: { in: [...] }`.

`GQLTCsvImportResult` lists each file's name, model, operation, count and ids, plus `refs` (label to
id). Rows get `processAfter` with their model's definition, as a model field's CSV rows do.

**nestize.** `POST /_csv` reads a multipart body (`src/csv-multipart.ts`). It takes the files a
multer interceptor left on `req.files`, or reads the stream with busboy. Each file is metered against
its model's `maxBytes`, and the part count against `maxFiles`. File parts are named
`<resource>.<operation>`, and text parts `<part>.keys` / `<part>.delimiter` set a file's options.
Each part's resource, CSV switch and permissions are checked as it arrives. A reference fills one
writable foreign-key column (`<field>.@ref`). Its cell is set aside from zod validation and written
with the referenced row's key.

### Example query

```graphql
query {
  models {
    Task {
      edges {
        node {
          id
          name
          items { edges { node { id } } }
        }
      }
    }
  }
}
```

### Example mutation

```graphql
mutation {
  models {
    Task(update: {
      where: { name: "start" },
      input: { items: { remove: { name: { in: ["item000002", "item000003"] } } } }
    }) {
      id
      items { edges { node { id name } } }
    }
  }
}
```

### Query resolution & eager loading

For a top-level list query, `resolveFindAll` (`packages/ormize/src/engine/resolution.ts`) resolves the
requested relationships **at the root level** rather than lazily per parent. It builds a
combined include tree from the GraphQL **selection set** — merged with any explicit `include`
argument — via `packages/gqlize/src/graphql/utils/build-include-from-selection.ts`, then issues
the query through the adapter. Key properties:

- **Selection-driven, not `include`-driven.** The include tree is derived from which
  relationships are actually selected (and their per-field args: `where`, `orderBy`, `first`,
  `last`, `after`, `before`, nested `include`). It does **not** require an `include` argument to
  be supplied. Inline fragments (`... on Type`) and named fragment spreads (`...Frag`) are
  expanded, so fragment-selected relationships are eager-loaded too.
- **Merge, not override.** The selection-derived tree and any explicit `include` args (parent
  level and nested) are merged by relation name and path (`where` → AND, `required` → OR,
  orderBy/pagination precedence) — a parent `include` and a nested `include` for the same
  section combine rather than clobber each other. Every element of a list-shaped `include` merges,
  not only the first.
- **One plan shape.** The `include` argument is a list on an adapter with `includeIsList` and a
  single object on one without (Valkey). The engine normalises either, at every depth, into
  `IncludeMap[]` of complete descriptors (`completeIncludePlan`,
  `packages/utilize/src/utils/include-plan.ts`): `target` and `associationType` are read off the
  live association, since a client-written descriptor has neither, and a through-mode
  `belongsToMany` gets `through` so it is never JOINed. This runs where the plan enters
  `resolveFindAll` and the per-parent `resolveManyRelationship`, before scoping. Adapters are only
  ever handed `IncludeMap[]`; `includeIsList` decides the argument's GraphQL type and nothing else.
- **Adapter-aware.** Only relationships whose target is on the **same adapter** as the parent
  are folded into the parent query. Cross-adapter relationships (a different adapter — no shared
  database to JOIN) are left to their own resolvers, which run them as separate root queries.
- **Same-adapter strategy (Sequelize adapter, `processIncludeStatement`):**
  - **JOIN by default** — `belongsTo` / `hasOne` / `belongsToMany`, and `hasMany` without
    pagination, fold into the parent query as a JOIN (a single SQL statement). Because
    Sequelize does not fire a JOIN-included model's find hooks, gqlize fires them manually:
    `beforeFind` at include-build time (scoped to that relation's `where`, merged back into the
    combined query) and `afterFind` after the parent query.
  - **`separate: true` only when necessary** — a `hasMany` uses a batched root-level child
    query (`WHERE fk IN (parentIds)`) only when it carries per-parent pagination
    (`first`/`last`/`after`/`before`), which a JOIN cannot express, or when explicitly requested
    via a `separate: true` field on the `include` argument. On this path the child's find hooks
    (and count) fire natively.
  - A `required` include always stays an INNER JOIN (it filters parent rows, which a separate
    query cannot do) — `required` wins over `separate`.
- **`required` argument.** Relationship fields accept an optional `required: Boolean` argument
  (e.g. `items(required: true, where: {…})` or the single-valued `item(required: true)`). By
  default a selected relation is a LEFT JOIN, so a nested `where` filters the child rows but not
  the parent; `required: true` promotes it to an INNER JOIN so parents without a matching related
  row are excluded. Equivalent to `required` on the explicit `include` argument (the two
  OR-merge). `required` is local: it removes rows of its *own* parent level, and reaches the
  root only through an unbroken chain of required levels. Under a non-required single relation
  the parent field becomes `null`; under a non-required collection the parent row drops out of
  that collection, and the root is unaffected. With a row-level scope on the child, the scope filter sits inside the join:
  `required: true` means "has a matching child" among the rows the caller may see, so a parent
  is dropped only when it has no *visible* match. A scope never makes a join required by
  itself; an unset `required` stays a LEFT JOIN. `required` nests at any depth, including
  beneath a `required` hasMany/belongsToMany: Sequelize 6 places such a join inside the
  paginated subquery, away from the collection it joins through, and the Sequelize adapter
  moves it back to the outer query (a `beforeFindAfterOptions` hook on its instance).
- **`required` where no JOIN applies.** A through-mode `belongsToMany`, a cross-adapter relation,
  and every relation of a model whose adapter sets `supportsJoins: false` (Valkey) cannot be
  JOINed. The include builder still plans a `required` one (a cross-adapter one as a filter-only
  descriptor), and `applyEngineRequired` (`ormize/src/engine/required-filter.ts`) replaces it,
  after the scope pass and before the adapter sees the plan, with a key filter on the model above:
  `<foreignKey> in [...]` for a `belongsTo`, `<sourceKey> in [...]` for a `hasOne`/`hasMany`/
  `belongsToMany`, the keys read unpaged from the target's rows matching the descriptor's `where`,
  its read scope and any `required` relations nested under it. Every other engine-applied
  descriptor is dropped from the plan; its rows come from its own resolver. A root left with no
  keys answers an empty page without a query. So `required` means the same on every adapter.
  A cross-adapter descriptor's `where` reaches the engine with its global ids decoded: the
  adapter that translates the rest of the plan leaves a relation it does not hold as it came
  (Sequelize and MikroORM alike), and gqlize decodes that hop and everything beneath it against
  each hop's own target (`packages/gqlize/src/graphql/utils/foreign-include-ids.ts`).
- **Accurate totals.** When a per-parent limit is applied, the nested connection's `total` is
  fetched with a `count` (firing `beforeCount`) rather than reported as the page length. hasMany
  counts run against the target model with the foreign-key filter so `beforeCount` fires (the
  hasMany count accessor otherwise runs via `findAll`).
- **Count-only.** When a connection selects `total` but not `edges`/rows, the `findAll` is
  skipped and a `count` runs instead — firing `beforeCount` and the gqlize-level `afterCount`
  hook. See §8.
- **Exposed-method declarations.** A selected instance-method query field widens the query
  before it runs: its `fields` are unioned into the projection (or narrowing is dropped for
  `fields: "*"`) and its `include` merges into the include tree. Its `input` hook is carried on
  `Selection.optionHooks` and applied to the built options after `definition.before`, in
  declaration order. On a backend without an inline count, a hook that narrows the row set has
  its `where`/`include` copied onto the count options too, so `total` stays in sync. See
  [Exposed methods](#exposed-methods).
- **Opt-out.** Set `options.autoInclude = false` on a `Definition` to disable root-level eager
  resolution for that model and fall back to per-relation resolution.

#### Conformance

Validated against the code, with each row covered by a test in
`packages/gqlize/__tests__/eager-conformance.test.ts` unless noted. "Declines" means the
relation is deliberately left to its own resolver — a strategy, not a failure.

| Claim | Verdict |
|---|---|
| Selection-driven; fragments and inline fragments expand | holds |
| `belongsTo` / `hasOne` fold into the parent as one JOIN | holds |
| `belongsToMany` unpaginated folds into the parent as one JOIN | holds |
| `hasMany` unpaginated folds into the parent as one JOIN | holds |
| `hasMany` paginated uses `separate` with a per-parent `limit` | holds |
| **`belongsToMany` paginated** | **declines** — Sequelize cannot fetch a `belongsToMany` separately, so the relation is left out of the plan and its own resolver applies the limit in SQL. Previously it stayed a JOIN and the limit was discarded. |
| **`hasMany` paginated *and* `required`** | **JOIN retained, window applied to the loaded rows.** `required` must stay an INNER JOIN because that is what filters the parents; the page is applied after loading. Over-reads children by design. |
| `required` promotes a relation to INNER JOIN and filters parents | holds |
| Merge, not override: `where` ANDs, `required` ORs | holds |
| Accurate `total` under a per-parent limit | holds (an extra count per parent) |
| Count-only (`total` without `edges`) skips the findAll | holds — `query-count.test.ts` |
| Cross-adapter relations are left to their own resolvers | holds — `ormize-adapter-valkey/__tests__/cross-adapter.test.ts` |
| `required` filters parents on Valkey and across adapters too | holds — `ormize-adapter-valkey/__tests__/required.test.ts` |
| Soft-delete `deleted:` carried per include node | holds — `paranoid.test.ts` |
| A row-level scope never becomes a filter on the parent | holds — see the note below |
| Child find hooks fire exactly once, JOIN or separate | holds — `query-count.test.ts` |
| `options.autoInclude = false` disables root-level eager resolution | holds |
| The planner's blanket catch still answers correctly | holds |

Known limits, recorded because why something is absent is worth as much as what is:

- **No eager plan is built below a fallback.** The relationship resolvers build their
  `Selection` without an args bag, and the include block requires one — so the moment a
  relation resolves per-relation (cross-adapter, count-only, scope-dropped,
  `autoInclude: false`, or a paginated `belongsToMany`), its whole subtree is N+1. The
  cross-adapter case is listed under known gaps; the general case is broader than that
  entry suggests.
- **Aliased relationship fields collapse.** The plan is keyed by field name, not alias, so
  two aliases of one relation with different arguments produce a single descriptor
  carrying the last one's arguments. `selectedMethods` already keeps one entry per
  occurrence for exactly this reason.
- **`@skip` / `@include` are not consulted** when flattening the selection, so a skipped
  field is still planned and joined. Wasteful; and a `required: true` on a skipped field
  still filters parents, which is a correctness issue rather than only waste.
- **A client-supplied `include:` entry carries no `target`** — the generated include input
  type has no such field. §12's plan therefore asks the scope predicate about `undefined`
  and imposes nothing, and the same absence skips that entry's `afterFind` and its
  computed-`orderBy` expansion. The **join is still scoped**, because §13 works off the
  model on each native include rather than the portable descriptor; this is the backstop
  doing its job, and `ormize/__tests__/scope-enforcement.test.ts` pins it.
- **`countOptions` carries the full include array without `distinct: true`**, so a
  `hasMany` fan-out would inflate `total` on a dialect with no inline count. Latent only:
  the inline-count expression covers postgres, mssql and sqlite.
- **Eager children are not column-projected and nesting is not depth-limited.** An included
  node selects every column, and depth is bounded only by what the client sends.

This replaces the previous behaviour where an eager-loaded relation short-circuited the nested
resolver — dropping the nested field's arguments and skipping its find hooks. See also the hook
implications in §8.

---

## 6. Relay Connections & Global IDs

List and relationship fields use a **custom connection shape** built by
`create-list-object.ts`. For a model `Item` it prints as:

```graphql
type ItemList {
  pageInfo: PageInfo!
  total: Int
  edges: [ItemEdge!]!
}

type ItemEdge {
  node: Item
  cursor: String!
}

type PageInfo {
  hasNextPage: Boolean!
  hasPreviousPage: Boolean!
  startCursor: String
  endCursor: String
}
```

The non-null marks are the Relay Connections spec's (`pageInfo`, `hasNextPage`, `hasPreviousPage`)
plus two gqlize adds for the same reason: `resolvers/connection.ts` always returns an `edges` array
and mints every edge's `cursor` itself, so a client null-checking them was checking for a value the
server has no way to produce. `total` stays nullable because it is a separate COUNT the include
builder may legitimately skip, and `edges.node` stays nullable because the row is fetched a page at
a time and resolved per edge — it can go away in between. Every field above was nullable in 6.x; see
[the migration note](migration-6-to-7.md#relay-connection-fields-are-non-null).

A `belongsToMany` in through mode (`isThroughMode`, see §5's relationship writes) adds `through:
<JoinModel>` to its edge and `throughWhere` / `throughOrderBy` (the join model's own filter and
order types) to its field, and its connection is named after the parent too
(`<Parent><Target>BelongsToMany<Rel>List`), so it never shares an edge type with another parent's
relationship of the same name. It is read by one path on every adapter
(`packages/ormize/src/engine/through-reads.ts`): the join rows for the parent, filtered by
`throughWhere` and the join model's read scope, then the targets through `resolveFindAll` restricted
to the keys those rows point at (the target's own scope, hooks and read cache apply). The page
carries the join rows (`AdapterRelationshipPage.through`); the connection resolver runs each
through the join model's OUTPUT hooks and drops the edge if one is rejected. With
`throughOrderBy`, edges sort by join columns, then the target's order and primary key, and are
windowed in memory with the connection's own offset arithmetic. The path is keyed on
`Association.throughModel` alone, so a join model the permission bag hides still has its read scope
applied — it just offers no `through` or join-row arguments, and the engine refuses them
(`ThroughInputError`). A through-mode relation is never in the include plan except as a `required`
filter: `applyEngineRequired` replaces it, before the adapter sees the plan, with
`<sourceKey> in [...]` on the model above it — the keys with a visible link matching
`throughWhere` and the (scoped) target `where`. A parent left with no keys at the root answers
with an empty page.

Every query these paths issue carries the request, as every other read the engine makes for a
caller does: the join-row read, the target key lookup behind `required`, the engine's own
`beforeFind` on that lookup, and, across adapters, the join-row reads and writes of a
`belongsToMany` (`sideQueryOptions` in `packages/ormize/src/engine/resolve-context.ts`;
`carriedOptions` in `packages/ormize/src/cross-adapter.ts`). So a join model's hooks find the
principal behind `options.getGraphQLArgs()`, and the scope-hook backstop re-imposes the scope
applied by the engine. On another adapter only the request and that adapter's own transaction
handle cross over, never the caller's transaction. The link-existence probe of a cross-adapter
`add` stays unscoped (marked as a system query). These queries used to take only `{where,
transaction}`, so a hook that read its principal from the request failed the read (#87).

They come with cursor args `after`, `first`, `before`, `last`, `orderBy`, merged with the adapter's
default list args (`where` filter + `include`). Cursors are index-based and carry the name of
the connection that minted them, so a cursor is rejected by any other connection, whose index
would mean something else entirely. This differs from stock `graphql-relay` connections in that
each connection carries a `total` count — backed on supported dialects by an inline
`COUNT(*) OVER()` (`hasInlineCountFeature` / `getInlineCount`) to avoid a second query.

Primary-key and foreign-key fields are exposed as **global IDs**, carrying the type alongside
the raw key. Global IDs are translated back to raw IDs across both queries and mutations by
`replaceIdDeep` (`packages/gqlize/src/utils/replace-id-deep.ts`, re-exported to both adapters),
which decodes a key **against the type that key points at** — the relationship's `foreignTarget`
for a foreign key, the model's own name otherwise (`globalKeyTargets`,
`packages/utilize/src/utils/global-keys.ts`). `foreignTarget` wins even where the column is
*also* a primary key: `belongsToMany` drops a join model's own `id` and makes its two foreign
keys the composite primary key, and a shared-primary-key 1:1 table does the same, so a rule that
tested `primaryKey` first minted `RoleUser` ids for keys holding `Role` and `User` keys. A global
ID minted for another type raises `GraphQLError` with `extensions.code =
GLOBAL_ID_TYPE_MISMATCH`, naming the field, the type it expected and the type it was handed —
it used to be left undecoded, which matched nothing and was indistinguishable from a filter that
legitimately found nothing. A shared node interface and type mapper resolve a global ID back to
its concrete object type.

### Codecs

Neither format is fixed. Both are supplied by a codec on `GqlizeOptions`, and both defaults are
byte-for-byte what earlier versions emitted:

- `options.id` — an `IdCodec` (`packages/gqlize/src/codecs/id.ts`), defaulting to
  `relayIdCodec()`: `graphql-relay`'s base64 `Type:id`. Also shipped are `prefixIdCodec` and
  `rawIdCodec`.
- `options.cursor` — a `CursorCodec` (`packages/gqlize/src/codecs/cursor.ts`), defaulting to
  `relayCursorCodec()`: base64 `["Connection", index]`. Also shipped are `plainCursorCodec`,
  `signedCursorCodec` (HMAC over the index) and `fallbackCursorCodec(next, ...previous)`, which
  mints in the first format and reads any of them — the rolling-deploy path.

The interfaces are declared in `packages/utilize/src/types/codecs.ts`, which stays graphql-free;
the implementations live in gqlize because `relayIdCodec` delegates to `graphql-relay`. `decode`
returns `null` for a value the codec does not recognise and never throws: one caller turns that
`null` into `GraphQLError("Invalid cursor")` and another — the nested-relation offset planner —
plans no offset, and a codec should not have to know which one it is inside.

An `IdCodec` decides only whether a value is one of *its* ids; it never judges the type it
carries. That comparison is `decodeGlobalId` (`packages/gqlize/src/utils/decode-id.ts`), the
single caller of `IdCodec.decode` on the key paths, because `null` already means "not mine —
pass it through" and folding a forged id into the same answer made the two indistinguishable.
Only that layer knows the model and field, which is the difference between an empty result set
and an error naming `RoleUser.userId`; an out-of-tree codec gets the check for free. A codec
declaring `carriesType: false` is exempt — its ids name no model to disagree with.

An `IdCodec` declaring `carriesType: false` cannot recover a type from an ID, so the root
`node(id:)` field is omitted from the schema at build time with a warning rather than left in it
to return `null` for every lookup.

Codecs are closures and cannot be hashed, so the snapshot fingerprint records whether each was
configured (`optionsShape`) plus an optional opaque `idProfile` / `cursorProfile` — the same
arrangement as `permissionProfile`, and for the same reason: an artifact built with codecs and
served without them resolves perfectly well, in the wrong format. See §5 and
`graphql/snapshot/fingerprint.ts`.

---

## 7. Permissions

Permissions are configured via `options.permission` (type `GqlizeOptions.permission` in
`packages/utilize/src/types/options.ts`). All but one are **build-time** callbacks, consulted
throughout `packages/gqlize/src/graphql/*`: each returns a boolean, and returning falsy omits the
corresponding schema element. `scope` is the exception on both counts — it returns a filter rather
than a decision, and it is consulted per request rather than per schema.

| Callback | Gates |
| --- | --- |
| `model(defName, options)` | Whether the model type is generated at all. |
| `query(defName, options)` | The list query for a model. |
| `mutation` / `mutationCreate` / `mutationUpdate` / `mutationDelete` / `mutationRestore` | Mutation operations. `mutationRestore` gates the `restore` argument, which is only generated for a model the adapter reports as soft-deleting. They gate the nested relationship verbs on the **target** model too, by `isRelationshipVerbAllowed` (utilize): `create` needs its create; `update` / `select` its update; `add` / `set` / `remove` on a `hasMany` / `hasOne` its update (they rewrite its foreign key); `delete` / `restore` its delete / restore. On a `belongsToMany` in through mode the link verbs write the join model's rows, so they need its permissions (`isThroughLinkAllowed`): `add` its create, `remove` its delete, `set` both — and the engine also requires its update when an entry's `through` lands on a link that already exists. gqlize offers only the allowed verbs and leaves out a relationship with none; nestize refuses a nested body that uses a denied one. |
| `mutationCsv(defName, options)` | The `createCsv` / `updateCsv` / `deleteCsv` arguments and nestize's `_csv` upload routes, *in addition to* the operation's own gate. Only consulted for a model with CSV on (§5). |
| `queryCsv(defName, options)` | CSV export: the `csv` field on the model's root list connection and nestize's `GET /:resource/_csv`, *in addition to* `query` and the field gates. Only consulted for a model with CSV on (§5). |
| `mutationCreateInput` / `mutationUpdateInput` (defName, fieldName, options) | Individual input fields. |
| `field(defName, fieldName, options)` | Individual output fields. |
| `queryDeleted(defName, options)` | The `deleted` argument on a soft-deleting model's list fields, include input, singular relationship fields (`belongsTo`/`hasOne`) and `node(id:)` — i.e. whether this caller may read soft-deleted rows at all. Row-level visibility is still `scope`'s: a caller allowed deleted rows sees only the deleted rows inside their scope. |
| `relationship(defName, relName, targetName, options)` | Relationship fields. |
| `queryClassMethods` / `mutationClassMethods` | Exposed class methods. |
| `queryInstanceMethods` | Exposed instance-method query fields — and, with them, the `orderBy` enum values and `where` fields those methods contribute (sortability and filterability each leak a denied field's value). |
| `mutationInstanceMethods` | Exposed instance-method transforms, i.e. the fields of a mutation's `apply` argument. |
| `queryExtension` / `mutationExtension` (fieldName, options) | `options.extend.*` fields. The first argument is the extend field key, not a model name. |
| `scope(defName, operation, options, context)` | **Resolution-time.** Which *rows* an operation may read or write — see below. |

A shared `options.permission.options` value is threaded into every callback.

This table is the whole set. `PERMISSION_KEYS` in `packages/utilize/src/gate.ts` is the
machine-readable copy, and `createSchemaObjects` warns when a bag carries a key outside it —
worth flagging because an absent predicate means *allow*, so an unread key fails open. There
is no `subscription` callback while subscriptions remain unimplemented (§13).

### Build-time and resolution-time keys

`PERMISSION_KEYS` is the union of two disjoint lists in the same file:
`BUILD_TIME_PERMISSION_KEYS`, which is every row above bar the last plus the shared `options`
value, and `RESOLUTION_TIME_PERMISSION_KEYS`, which is `["scope"]`. The split is structural rather
than conventional: a test walks `packages/gqlize/src/graphql/*` and fails if anything there reads a
resolution-time key. That is what makes `scope`'s `async` signature safe — a predicate that may
return a `Promise` is unusable from a synchronous schema build, so the boundary has to hold.

`scope` also inverts two of the rules the table above states. Its return value is
`undefined | false | PortableWhere | {where, set, native}`, in which `undefined` is "no opinion"
(**no** restriction) and `false` is a deny — so it must never pass through `isAllowed`, whose `!!`
would coerce a returned filter to `true` and drop the restriction entirely. And `defaultDeny` does
not reach it in the role-based helper: an absent `scope` means unscoped, because the key postdates
every deployment that does not set one.

Enforcement is deliberately layered (issue #40 decision 8). The engine merges the resolved filter at
its read and write chokepoints in `packages/ormize/src/engine/` (`resolution.ts`, `mutations.ts`, via
`scope-bridge.ts`); on sequelize a second copy is
imposed by model hooks in `packages/ormize/src/scope-hooks.ts`, which sit below the paths the engine
cannot see; a post-write re-check refuses a write that would move a row out of scope; and an
instance-level `beforeQuery` refuses a raw statement bound to a scoped model that did not come
through the scope-aware path. Surfaces holding the model directly — class methods, instance methods,
`options.extend` fields, raw-SQL class methods — have no filter to merge into, so
`packages/ormize/src/scope-audit.ts` refuses to build one that has not declared itself
`scopeAware` or `unscoped` (a raw statement declares itself by reserving a `:scope…` parameter).
`{native: …}` is merged in the adapter's own vocabulary instead of the portable one and is
adapter-locking by construction.

A write the scope denies outright reports nothing by default, indistinguishably from a write that
matched no row; `GqlizeOptions.onScopeMiss: "throw"` trades that for a loud refusal, at the cost of
confirming the scoped-out row exists. See `docs/guide.md` §8 for the configuration surface, including
the residual inference channels a row filter cannot close.

### Role-based helper

`packages/utilize/src/permissions.ts` provides
`createRoleBasedPermissions(role, rules, options)`, which compiles an allow/deny rules tree
(merged with defaults via `deepmerge`, honoring `defaultDeny` and `allow`/`deny` leaves)
into the `permission` object above — so consumers can declare permissions per role rather
than writing every callback by hand. It emits only callbacks from the table above; a rules
key nothing reads is warned about rather than silently compiled into a dead predicate.

`scope` has its own compiler in that file rather than going through `decideKey`, for the two
reasons the split above describes: its leaves are values (`{own: "ownerId"}`) rather than
`allow`/`deny`, which `decideKey` would read as "no opinion", and its second level is an
*operation* rather than a field name. It supports `own` / `tenant` / `group` / `none` leaves, `any`
and `all` combinators, and a `read` / `write` split with per-operation override; the principal is
read from the request context by a `principal` option defaulting to
`context.user` / `context.principal` / `context.req.user`. A reader that finds nothing is a deny, as
is a `group` leaf whose principal belongs to no groups.

### Relationship quantifiers in scope

A `PortableWhere` returned by `scope` (or emitted by the role-based sugar) may contain relationship
quantifiers: a relationship name as key, with a quantifier object as value.

| Relationship | Quantifiers | Meaning |
| --- | --- | --- |
| `hasMany`, `belongsToMany` | `some: Where` | At least one related row matches. |
| | `none: Where` | No related row matches. |
| | `every: Where` | Every related row matches (vacuously true when there are none). |
| `belongsTo`, `hasOne` | `is: Where` | The related row exists and matches. |
| | `isNot: Where` | The related row is absent or does not match. |

Quantifiers nest, and the inner `Where` is the related model's vocabulary. An empty inner filter
means "any related row": `{ tags: { some: {} } }` is "has at least one tag".

**Adapter support.** The Sequelize adapter compiles quantifiers to correlated `EXISTS` / `NOT EXISTS`
subqueries (identifiers quoted, values escaped). The Valkey and MikroORM adapters throw
`ScopeConfigurationError`. A quantifier over a relationship whose target lives on a different adapter
is also a `ScopeConfigurationError`.

**Client-facing surfaces.** Quantifiers are **not** in the generated GraphQL `where` input, the nestize
REST where, or the temporalize activity inputs. `assertFilterAllowed` in `guards.ts` rejects any
quantifier key a client sends. Only scope results, global filters, and direct engine callers may use
them.

**Writes.** The post-write re-check runs after the mutation's nested relationship writes (at the end
of `mutationEntry`, inside the same transaction), so creating a row together with a relationship that
satisfies a quantifier scope succeeds, and one that doesn't is refused and rolled back. A created row
never counts as evidence for itself: in a create's re-check, every quantifier that ranges over the
created row's own model leaves out the rows that create wrote (`excludeRowsFromQuantifiers` in
`utilize/src/gate.ts`). Otherwise a `Membership` whose write scope is "you manage this group" would be
satisfied by the membership being created when it says `role: "manager"`. Postgres evaluates an
insert's `WITH CHECK` before the row is visible, so this is also what an RLS policy answers.

**Cache.** The read-cache tags include every model a quantifier reaches, so a write to the related
model invalidates cached reads filtered through it.

### `via` leaf and `not` combinator

The role-based sugar adds two leaves:

- `via: "a.b.c"` with a `match` filter: a dot-separated relationship path from the scoped model.
  Every hop except the last becomes `some` (hasMany/belongsToMany) or `is` (belongsTo/hasOne),
  and `match` is the innermost filter. A value beginning with `$principal.` is read from the principal;
  a missing principal value is a deny.
- `not: <leaf>`: inverts a scope leaf. A denying branch under `not` still denies (never widens a scope
  through a missing value). On a create, the inverted leaf is the filter a read would use: `own` and
  `tenant` compile to a `set` on a create, which has nothing to negate, so `{ not: { own: "userId" } }`
  on a create is "the row's `userId` is not yours", checked by the post-write re-check.

The `via` leaf compiles to a `__via` marker in the portable where; the engine resolves it into proper
quantifier nesting using the association graph. See `packages/utilize/src/permissions.ts` and
`packages/ormize/src/engine/scope-bridge.ts`.

Two rules keys feed more than one callback: `extensions` is accepted as a synonym for both
`queryExtension` and `mutationExtension`, and `mutationCreateInput` / `mutationUpdateInput`
fall back to `field` when unspecified, so a role that can read a field can also write it.
The more specific key wins wherever both express an opinion.

---

## 8. Lifecycle Hooks & Events

gqlize has two distinct hook systems.

### 1. Sequelize-style lifecycle hooks

The manager recognizes Sequelize's lifecycle hook names, split across two lists in
`packages/ormize/src/engine/constants.ts` by where the hook actually fires.

**Model hooks** (`hookList`) are registered on the model: `beforeValidate`/`afterValidate`,
`validationFailed`, `beforeCreate`/`afterCreate`, `beforeUpdate`/`afterUpdate`,
`beforeDestroy`/`afterDestroy`, `beforeSave`/`afterSave`, `beforeFind`/`afterFind`,
`beforeCount`, `beforeBulk*`, `beforeAssociate`/`afterAssociate`, `beforeSync`/`afterSync`,
and more. They may be registered globally (`options.globalHooks`) or per-definition
(`def.hooks` / `def.options.hooks`). `createHook` composes per-definition hooks followed by
global hooks into a `waterfall` pipeline, so each hook receives the previous hook's return
value. A hook may be a single function or an array of functions.

**Sequelize-instance hooks** (`sequelizeHookList`) fire off the Sequelize object rather than
any model: `beforeDefine`/`afterDefine`, `beforeInit`/`afterInit`,
`beforeConnect`/`afterConnect`, `beforeBulkSync`/`afterBulkSync`, and
`beforeQuery`/`afterQuery`. These are **global only** — there is no model to scope them to, so
there is no per-definition form, and a `def.hooks.beforeQuery` is refused with a warning rather
than registered somewhere it would never run. Register them with `options.globalHooks` or
`db.addHook(name, fn)`; ormize installs them on the connection once per adapter during
`initialise()` (`OrmAdapter.installInstanceHooks`). Unlike model hooks they are handed
Sequelize's own arguments unchanged and are **not** waterfalled — Sequelize discards what a
hook returns, so an instance hook works by mutating the `options` object it is given. Note that
`beforeQuery` runs before the statement is handed to the driver, so `query.sql` is not
populated yet: it can inspect `options` and throw, but it cannot rewrite the SQL.

### 2. gqlize-level `before` / `after`

A Definition may declare `before` and `after` transforms invoked around queries and
mutations. They receive a request object:

```ts
before({ params, args, context, info, model, modelDefinition, type });
after({ result,  args, context, info,        modelDefinition, type });
```

`before` transforms mutation inputs / query options; `after` transforms outputs (see
`packages/gqlize/src/graphql/utils/after.ts`). The `type` field is an `Events` enum value.

### The `Events` enum

Defined in `packages/utilize/src/events.ts`:

| Value | Name |
| --- | --- |
| `1` | `QUERY` |
| `2` | `MUTATION_CREATE` |
| `3` | `MUTATION_UPDATE` |
| `4` | `MUTATION_DELETE` |
| `5` | `OUTPUT` |

### Hooks under root-level eager loading

Because relationships are resolved at the root level (§5), a child model's find hooks fire
regardless of how it is loaded:

- **JOIN-loaded** relations (`belongsTo`/`hasOne`/`belongsToMany`, and non-paginated `hasMany`)
  are fetched within the parent query, where Sequelize does not fire the child's find hooks, so
  gqlize fires them **manually** — `beforeFind` at include-build time (scoped to the relation's
  `where`, merged back into the combined query, so a filtering `beforeFind` excludes rows in the
  single query) and `afterFind` after the parent query.
- **`separate: true`** (paginated `hasMany`) and **cross-adapter** relations execute their own
  child `findAll`, so `beforeFind`/`afterFind`/`beforeCount` fire **natively**. Guards ensure a
  hook fires exactly once (no manual + native double-firing).

`afterCount` is a **gqlize-level** hook (Sequelize has none): it is composed into the
per-definition hook map so `runHook` can fire it after a count, but it is withheld from
`sequelize.define` (an unknown native hook name would throw). It fires on the count-only path
(§5) and can transform the reported `total`.

---

## 9. Adapter Contract

Any data source is integrated by implementing the `GqlizeAdapter` interface
(`packages/utilize/src/types/adapter.ts`). The Sequelize adapter
(`packages/ormize-adapter-sequelize/src/index.ts`, a thin class delegating to `reads.ts`, `writes.ts`,
`model-creation.ts`, `introspection.ts` and siblings) is the reference implementation. The
contract groups into:

- **Lifecycle:** `createModel`, `initialise(options?)`, `sync`, `reset`. `initialise` takes an
  `InitialiseOptions` whose only member is `ddl` (default `true`); `ddl: false` means "wire up, but
  issue no DDL", for a build with no database behind it.
- **Discovery (optional):** `discoverDefinitions()`, for a backend that owns its own schema rather
  than being handed one. `Ormize.initialise()` calls it per adapter *after* the `define()` queue has
  drained, so an explicitly authored definition of the same name wins, and skips a name that is
  already defined so a second `initialise()` is a no-op. Omitting it means every model arrives
  through `define()`/`addDefinition()`, which is how the SQL and Valkey adapters work. Discovery
  must not open a connection: it is on the path `initialise({ddl: false})` guarantees is offline.
- **Introspection:** `getModel`, `getFields` (→ `DefinitionField`), `getAssociations`
  (→ `Association`), `getPrimaryKeyNameForModel`, `getValueFromInstance`.
- **Type mapping:** `getTypeMapper`, `getDefaultListArgs`, `getOrderByGraphQLType`,
  `getFilterGraphQLType`. The host passed to these carries an optional
  `computedOrderableFields(defName, permission?)` so an adapter can fold exposed methods'
  `orderBy` declarations into the orderBy enum without knowing what an exposed method is.
- **Relationships:** `createRelationship`, `createFunctionForFind`,
  `resolveManyRelationship`, `resolveSingleRelationship`.
- **Querying:** `processListArgsToOptions`, `findAll`, `count`, `hasInlineCountFeature`,
  `getInlineCount`, `processFilterArgument`, `replaceIdInArgs`.
- **Mutations:** `getCreateFunction`, `getUpdateFunction`, `getDeleteFunction`, `update`, and
  optionally `getRestoreFunction`.
- **Read cache (optional):** `snapshotRows(defName, rows, options)` turns a `findAll` result into
  JSON-safe values. `restoreRows(defName, snapshot, options)` rebuilds fresh rows from them, as close
  as possible to what `findAll` with the same options returns. Both or neither. Without them, the read
  cache (§3) stores counts only. The Sequelize adapter snapshots `dataValues` recursively (not getter
  output, which would go through the getter twice) and restores with `bulkBuild({raw: true,
  isNewRecord: false, include})` over a clone of the include tree, then re-marks windowed includes.
  It validates that tree once and passes `includeValidated: true`, as `findAll` does. `bulkBuild`
  alone re-validates it for every root row, which doubled the cost of a restore.
- **Soft delete (optional):** `softDeletes(defName)` reports whether a model can answer for a
  deleted row; `getRestoreFunction(defName, whereOperators)` clears the deletion. Both are
  optional in the same way `computedOrderableFields` is — a backend without soft delete (valkey,
  say) omits them, and gqlize then generates neither the `deleted` argument nor `restore`. The
  same `softDeletes` also appears on the type-mapping host, which is where the `deleted` argument
  is decided.
- **Row-level security (optional):** `syncRowSecurity(definitions, options?)` reconciles Postgres
  RLS policies from model definitions after `sync()`. Called by `Ormize.sync()` right after the
  adapter's own `sync()`. One transaction with `pg_advisory_xact_lock` for serialisation. Creates,
  alters, or drop+creates policies based on a SHA-256 hash of the generated SQL, stored in a
  `COMMENT ON POLICY`. Stale managed policies are removed. Tables are marked as gqlize-managed
  by a `<table>__gqlize_rls_marker` policy that is `AS RESTRICTIVE … USING (TRUE)`, so it filters
  nothing. It must stay restrictive: permissive policies are ORed, and a permissive `TRUE` would
  open the table to every role. Sync replaces a permissive marker if it finds one. When no
  definition declares `rls`, sync still runs if any marker exists, so dropping `rls` from the last
  model disables what gqlize enabled. Non-Postgres adapters omit this method.
- **RLS runtime (optional):** `beginTransaction(context?)` accepts a request context. An adapter
  with an `rls` config uses it to run `set_config` for each setting and `SET LOCAL ROLE` before
  returning the transaction handle. Both are reset in the commit/rollback wrappers. Setting
  values are bound parameters (`set_config($1, $2, true)`), never interpolated. Role names are
  double-quoted identifiers validated against a strict pattern. `isDatabaseEnforced(defName)`
  returns `true` when the model has `rls.enabled`, the adapter has `rls` configured, and
  `enforce` is `"database"`. `isRlsEnabled(defName)` returns `true` when the model has
  `rls.enabled` and the adapter has `rls` configured. These two methods are what the engine reads
  to decide whether to skip the scope merge, the scope hooks, the post-write re-check, and the
  scope audit for a model (RFC §6.6).

### Sequelize adapter highlights

- `createModel` calls `sequelize.define(name, define, options)`, attaches class/instance
  methods (including SQL-generating class methods), and stashes the `definition` on the model.
- `getFields` reflects over `rawAttributes` to derive `primaryKey`, `allowNull`,
  `foreignKey`/`foreignTarget`, and `autoPopulated`, and carries through `description`
  (`description ?? comment`, matching the valkey adapter), `defaultValue`, `args`, `resolve`,
  `ignoreGlobalKey` and `writable`. The last four are meaningless to Sequelize and survive only
  because `define` passes unknown attribute keys onto `rawAttributes` untouched — undocumented
  behaviour, so `__tests__/define-model.test.ts` carries a canary for it. They are read back by
  name rather than by spreading `rawAttributes`, which also hangs a circular `Model`
  back-reference, internals such as `_modelAttribute`, and a `unique` normalised to a shape
  `DefinitionFieldMeta` does not describe — and `getFields` memoises, so all of it would be
  retained per field for the process's lifetime.
- Filtering: `createQueryType` (from `@azerothian/graphql-types`) builds the `where` input;
  `processFilterArgument` → `replaceWhereOperators` (`utils/where-ops.ts`) maps GraphQL
  operator names to Sequelize `Op.*`, and custom operators are resolved. Every read of a
  definition's operators on a query path goes through `whereOperatorsFor`, which folds the
  definition's own `whereOperators` together with the ones its exposed methods' `where`
  declarations imply — at include depth as well as at the root.
- `getOrderByGraphQLType` builds a `{Def}OrderBy` enum (`fieldASC` / `fieldDESC`), including
  the computed entries from `computedOrderableFields`, which `expandOrderBy` turns back into
  real column ordering at query time;
  `getIncludeGraphQLType` builds recursive nested-include input for eager-loaded joins.
- Soft delete: `softDeletes` is derived from `deletedAtColumn`, which requires **both**
  `model.options.paranoid` and a `_timestampAttributes.deletedAt` entry. `options.paranoid` alone
  is not sufficient — Sequelize accepts `{paranoid: true, timestamps: false}`, reports
  `paranoid === true` and defines no column, so deletes are hard while the model claims otherwise;
  `createModel` warns when a definition resolves that way. Reading the column name from
  `_timestampAttributes` rather than hard-coding `"deletedAt"` is what makes a renamed
  `deletedAt` work, and it is undocumented Sequelize internals, so
  `__tests__/paranoid.test.ts` carries a canary for it alongside the `define-model.test.ts` one.
  `deletedOverlay` (`query-options.ts`) turns a `deleted` value into the `{paranoid, where}`
  fragment applied at each query node.
- `defaultModel` / `defaultAttr` (constructor options) are merged **under** each definition's own
  `options` / each column's own definition — `Object.assign({}, defaultModel, def.options)`. That
  order is what makes "every model soft-deletes, except this one" expressible without a second
  switch, and it is why generated `belongsToMany` join models pin `paranoid: false` explicitly
  rather than relying on inheriting it.
- Inline count via `COUNT(*) OVER()` on postgres/mssql/sqlite.
- `type-mapper.ts` maps Sequelize DataTypes → GraphQL types.

### MikroORM adapter highlights

The inverted case, and the reason `discoverDefinitions` exists: the models already exist as
MikroORM entities, and `packages/ormize-adapter-mikro-orm/src/discover.ts` derives definitions
from `orm.getMetadata()` rather than building anything. `createModel` binds a definition back to
the entity it was derived from, and raises on a name MikroORM has never heard of — writing a new
entity into an instance that belongs to the caller is not this adapter's to do.

- **Synthesized foreign keys.** MikroORM has no scalar property for a relation's key: `Article.author`
  *is* the key holder. ormize and gqlize need a real field for it (§ the global-id rules), so
  discovery invents `authorId` with `foreignTarget` set to the target's class name, and keeps a
  per-model alias table mapping it back to the relation property. Every `where`, `orderBy`,
  `fields` list and mutation input is run through that table.
- **Two-stage filter translation.** `processFilterArgument` is handed no model name — the engine's
  call sites build the options bag from a request context that carries none — so it renames
  operators only (`eq` → `$eq`), and `findAll`/`count` run the alias pass (`resolveAliases`) just
  before the query, where the model is finally known. The pass is idempotent, so a condition that
  already went through the model-aware `translateWhere` is unchanged.
- **To-many reads are queries, not collection loads.** `Collection.loadItems` returns what it is
  already holding once the collection is initialised — which MikroORM's propagation does on every
  create — so a filtered or paged read would silently ignore its own arguments. Discovery records
  MikroORM's `mappedBy`/`inversedBy` as `inverseProperties`, and the read becomes
  `em.find(Article, {author: 5})`.
- **The row API is tagged per row**, as the Valkey adapter does, not installed on the entity
  prototype: an entity class is shared by every MikroORM instance that discovers it, so a prototype
  method would belong to whichever ormize registered last. MikroORM also decorates those prototypes
  itself, so "is this name taken" cannot tell a user's method from the ORM's.
- **Soft delete is opt-in** through `options.paranoid` on the definition override and implemented as
  a column overlay. A MikroORM global filter would be more idiomatic but would apply to the host
  application's own queries too.
- **The auto-generated m:n pivot is not registered**: composite key, no identity beyond the pair it
  joins, and nothing needs it. A pivot declared as an entity is an ordinary model.
- `hasInlineCountFeature()` is `false`. `findAndCount` exists but does not fit the contract's
  `findAll` → `getInlineCount(rows)` shape, and a total carried on the row array survives neither
  the engine's `.filter(m => m != null)` nor an offset past the end.

---

## 10. Custom Scalars

`@azerothian/graphql-types` (`packages/graphql-types/src/index.ts`) provides custom scalars,
each with its own subpath export:

| Export | Subpath | Purpose |
| --- | --- | --- |
| `BigIntType` | `.../bigint` | 64-bit integers. |
| `DateType` | `.../date` | Date/time values. |
| `IPType` | `.../ip` | IP addresses. |
| `JSONType` | `.../json` | Arbitrary JSON. |
| `UploadType` | `.../upload` | File uploads. The type of the CSV upload arguments (§5); gqlize parses no multipart itself — the host's layer fills the value. |
| `createQueryType`, `defaultConfig` | `.../query` | Builds the `where`/filter input type used by adapters. |

---

## 11. Build, Test & Tooling

- **Orchestration:** Turborepo + pnpm. Root scripts: `build` (`turbo run build`), `test`
  (`turbo run test`), `test:packaging` (native `node:test` over the built `publish/` dirs), `typecheck` (`tsc -b && turbo run typecheck`), `watch`.
- **Compilation:** **SWC** emits two module formats per package into a `publish/` dir —
  `import` → ESM (extensions fixed by each package's `scripts/fix-esm-extensions.ts`),
  `require` → CJS. A `module-sync` condition, listed before both, sends Node's `require()` and
  `import` to the ESM file, so a process loads each module once (two copies would mean two
  `GQLTDate` scalars in one schema, #82). `require` → CJS remains for tools that don't know
  `module-sync`. `pnpm test:packaging` checks the built manifests and loads them both ways.
  Type declarations via `tsc`. A `bun` export condition serves the raw
  `.ts` source so Bun can run source directly. Each package's `scripts/prepare-package.ts`
  generates the per-file `exports` map and rewrites `workspace:*` ranges at publish time.
- **Tests:** **Jest** with `@swc/jest`. Each package's `jest.config.js` uses a
  `moduleNameMapper` that resolves sibling workspace packages to their `src/`, so tests run
  against source with no build step. Suites in `packages/*/__tests__/` cover queries,
  mutations, Relay connections, permissions, comments, the manager, per-builder units, and
  (in the adapter) Sequelize + filter behavior. Sample models: `Task`, `Item`, `TaskItem`,
  `Parent`, `Child`.
- **Jest projects (`packages/gqlize`):** `sqlite` (everything), `postgres` (a subset, against
  PGlite), and `roundtrip` — which re-runs the functional suites unmodified against a schema that
  has been built, snapshotted to JSON, and materialized back. It does that by remapping the exact
  specifier those suites import (`^\.\./src$`) to `__tests__/setup/roundtrip-src.ts`, whose
  `createSchema` performs the round trip. The anchored match leaves the per-builder unit tests,
  which import `../../src/graphql/create-*`, untouched. This project is the always-on gate against
  the live builder and the materializer drifting apart, and is expected to stay green in CI.
- **Typecheck:** two programs, both run by the root `typecheck` script and one CI step.
  `tsc -b` builds the composite `src` projects (each package's `tsconfig.json` is
  `include: ["src/**/*"]`, so it never sees a test file). `turbo run typecheck` then runs each
  package's `tsc -p tsconfig.test.json`, a `noEmit` program over `src` **and** `__tests__`.
  That second program matters because Jest compiles with `@swc/jest`, which strips types
  without checking them — without it a test could call a function with the wrong arity, or pass
  the wrong object, and nothing would ever say so. Notes on its shape:
  - `rootDir` is `../..`: `paths` resolves sibling packages to their **source**, so the program
    genuinely spans the workspace and needs no built declarations — every package's check runs
    in parallel with no `dependsOn`.
  - `types: ["node", "jest"]` is set explicitly because pnpm installs `@types/*` per package.
  - `ormize-adapter-sequelize` additionally runs `tsc -p tsconfig.test-d.json`, the `strict: true`
    program over `src/types` + `__tests__/types` that backs its `@ts-expect-error` assertions.
    `tsconfig.test.json` excludes `__tests__/types` there, since a file cannot satisfy
    `@ts-expect-error` under two different strictness settings at once.
- **Schema validation:** `createSchema` and `materializeSchema` both end by running graphql's own
  `validateSchema` and throwing on failure (see §3). It walks the whole type map, so a host that
  builds many permission profiles per process can pay for it once in CI and pass
  `options.validate: false` at runtime — `gqlize build` and `gqlize check` construct a schema the
  same way and so are the strict form. The escape hatch exists for cost, not for shipping an
  invalid schema: an invalid one fails every operation at request time regardless, which is what
  the check exists to move forward.
- **Runtime:** Node.js ≥ 24.
- **Binary:** `@azerothian/gqlize` ships a `gqlize` command. `scripts/prepare-package.ts` sets
  `bin: { gqlize: "./lib/cli/index.mjs" }` — the ESM build, the same copy of gqlize that a config
  importing `@azerothian/gqlize` resolves to through `module-sync`. Running the CLI from `cjs/`
  would give it a second copy of module state, such as the build registry `gqlize check` reads. SWC preserves the leading `#!/usr/bin/env node` verbatim, so
  no post-processing step is needed.
- **`gqlize rls:sql`:** prints idempotent DDL (DO blocks checking catalogs) for all RLS policies
  declared in model definitions, without opening a database connection. The output mirrors
  `syncRowSecurity()`'s create/alter/drop+create logic and can be piped into a migration file.
- **Publishing:** per-package `pnpm build` → `publish/` → `package:npm` / `package:yalc`.
- **CI:** `.github/workflows/` — `ci.yml` (Install → Typecheck → Lint → Build → Test → **Schema
  drift**, the last being `pnpm --filter @azerothian/example-gqlize-basic schema:check`, which
  double-checks that the committed artifact still matches the models *and* that the schema build
  never opens a connection — the job has no SQL service), plus `release.yaml` and
  `release-announce.yml` (staged publishing to npmjs via OIDC trusted publishing).

---

## 12. The graphql Patch

`graphql@17.0.2` is a **pinned peer dependency**. gqlize requires a mutation's *nested*
sub-fields to execute serially, but stock graphql only serializes *top-level* mutation
fields — nested sub-fields run asynchronously. Because gqlize's deep relationship mutations
(create/update/delete/add/remove) rely on serial nested execution, the repository applies a
committed pnpm patch:

- `patches/graphql@17.0.2.patch` — patches `executeCollectedSubfields` in graphql's
  `execution` module (`ExecutorThrowingOnIncremental`, the class the standard `execute()`
  path uses), routing nested mutation fields through `executeFieldsSerially`.
- Wired via `pnpm.overrides` (pins the whole dependency tree to one patched copy) and
  `pnpm.patchedDependencies` in the root `package.json`.

This relates to graphql-spec proposal
[#252](https://github.com/graphql/graphql-spec/pull/252). **Downstream consumers must reuse
this patch** for nested mutations to behave correctly.

---

## 13. Known Gaps / Roadmap

This section mirrors `packages/gqlize/README.md` `## TODO`. Nothing below describes current
behaviour.

**Not yet implemented**

- Validate submitted definitions against JSON Schema v7.
- Reimplement subscriptions. `options.root.subscription` is applied to a schema whose generated
  types are not yet reachable, which is [gqlize#54](https://github.com/Azerothian/gqlize/issues/54).
  The artifact half is missing too: `snapshot/reachability.ts` seeds only the query and mutation
  roots and `snapshot/ir.ts` has no `subscription` field, so a type reachable *only* from a
  subscription root could never be carried by an artifact. Any real subscription work has to fix
  both ends.
- **Schema directives.** There are no `directives` / `astNode` references in any `src` and no
  directive slot on any IR node, so a directive a user attaches to an `options.extend` or
  `options.root` type is silently dropped by `snapshotSchema`. Note `@deprecated` (§5) does *not*
  need this — graphql-js models it natively. Anything else does, and the IR is the gating work: a
  per-node `directives` slot, a directive-definition table on the artifact, and an
  executable-behaviour registry mirroring `createScalarRegistry`.
- **User-declared interfaces and unions.** `create-model-type.ts` only ever returns
  `[nodeInterface]`, and there is no union anywhere in the tree. The IR already carries
  `interfaces` on its object and interface nodes, so again only the generator lacks a way to
  declare "these models share an interface" / "this field returns one of these models". The
  natural home for single-table inheritance and polymorphic associations.
- **`@oneOf` input objects.** `InputObjectIR` already carries `isOneOf` and nothing sets it. The
  obvious candidate does *not* fit: the relationship mutation input's
  `create`/`update`/`add`/`set`/`remove`/`delete`/`restore`/`select` keys are legitimately
  combinable in one mutation. A genuine fit would be a new "look this row up by exactly one of id
  or unique key" input — a feature, not a conversion.
- **Row-level security (Phase 3).** Postgres RLS policies on the definition, reconciled by
  `sync()`, enforced per request with `set_config` + `SET LOCAL ROLE`. Proposed in
  [`rfc-row-security.md`](rfc-row-security.md) §6.
- Middleware/caching options.
- Additional adapters (Elasticsearch, HTTP GraphQL Relay).
- Cross-adapter **writes**, and batching of cross-adapter reads by foreign key.

**Closed since the READMEs were written** (recorded so the list stops re-growing): root-level eager
loading generates a combined `where`/`include` from the selection set and cross-adapter
relationships are read as separate root queries (§5); gqlize-level `before`/`after` hooks ship
(§8); the typed where/filter object for the Sequelize adapter ships — `getFilterGraphQLType`
(`packages/graphql-types/src/adapter-args.ts`) → `createQueryType`
(`packages/graphql-types/src/query.ts`) generates a `GQLTQuery<Model>Where` input with a per-field
operator sub-object, `and`/`or` combinators, isolated operators and per-field operator allow-lists;
CI/CD runs on GitHub Actions (§11).

**Deliberately out of scope** — recorded because *why* something is absent is worth as much as what
is:

- `@defer` / `@stream` and query cost/depth limiting are execution- and validation-layer concerns
  owned by the host server. One caveat worth writing down: a `@stream`ed field still goes through
  `build-include-from-selection.ts`, which builds its eager-load tree from the whole selection set
  — so streaming would over-fetch rather than break.
- Federation: no trace in the tree, and out of scope unless asked for.
- DataLoader-style batching is largely moot for same-adapter reads, since the selection-set-driven
  `include` builder (`ormize/src/engine/resolution.ts`) collapses the N+1 in SQL. The live gap is the
  cross-adapter batching listed above, which is an ormize concern rather than a gqlize one.

---

*Generated as an as-built reference. When code and this document disagree, the code in
`packages/*/src` is authoritative — please update this spec accordingly.*
