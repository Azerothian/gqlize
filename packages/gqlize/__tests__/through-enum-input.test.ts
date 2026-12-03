/**
 * An enum column on a registered join model is written from several inputs —
 * the join model's own update input and the `through` input of each
 * relationship over it — and every one of them must name the same enum
 * *instance*. The type mapper builds a new enum per call, so each input used
 * to get its own, and two types of one name are not a schema (#87):
 *
 *   "PostTagKindOptionalInputEnum" exists as 3 distinct instances
 *
 * Runs in the roundtrip project too, where the schema is rebuilt from its JSON
 * artifact, which is where the duplicate was reported from.
 */
import {graphql, printSchema, GraphQLEnumType, GraphQLInputObjectType, GraphQLNonNull, GraphQLObjectType, type GraphQLSchema} from "graphql";
import Sequelize from "sequelize";
import {Ormize as Database} from "@azerothian/ormize";
import {describe, it, expect} from "@jest/globals";
import {createSchema} from "../src";
import type {GqlizeOptions} from "../src/types";
import {registerDialectAdapter} from "./helper/dialect";

async function build() {
  const db = new Database({});
  await registerDialectAdapter(db);
  await db.addDefinition({name: "Post", define: {title: {type: Sequelize.STRING, allowNull: false}},
    relationships: [{type: "belongsToMany", model: "Tag", name: "tags", options: {through: {model: "PostTag"}, foreignKey: "postId", otherKey: "tagId"}}]});
  await db.addDefinition({name: "Tag", define: {name: {type: Sequelize.STRING, allowNull: false}},
    relationships: [{type: "belongsToMany", model: "Post", name: "posts", options: {through: {model: "PostTag"}, foreignKey: "tagId", otherKey: "postId"}}]});
  await db.addDefinition({name: "PostTag", define: {
    kind: {type: Sequelize.ENUM("primary", "secondary"), allowNull: true},
    // Required on create, with members that are not GraphQL names as declared.
    stage: {type: Sequelize.ENUM("in-progress", "done"), allowNull: false, defaultValue: "in-progress"},
  }});
  await db.initialise();
  await db.sync();
  return db;
}

const inputField = (schema: GraphQLSchema, typeName: string, field: string) => {
  const type = schema.getType(typeName);
  expect(type).toBeInstanceOf(GraphQLInputObjectType);
  const t = (type as GraphQLInputObjectType).getFields()[field].type;
  return t instanceof GraphQLNonNull ? t.ofType : t;
};

async function run(schema: GraphQLSchema, source: string, variableValues?: {[k: string]: unknown}) {
  const res = await graphql({schema, source, variableValues});
  if (res.errors?.length) {
    throw res.errors[0];
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- assertions walk the result by field name
  return res.data as any;
}

describe("enum columns on a join model — one type per name", () => {
  it("builds, and every input that writes the column names the one instance", async () => {
    const schema = await createSchema(await build());
    const optional = schema.getType("PostTagKindOptionalInputEnum");
    expect(optional).toBeInstanceOf(GraphQLEnumType);
    expect(inputField(schema, "PostTagsThroughInput", "kind")).toBe(optional);
    expect(inputField(schema, "TagPostsThroughInput", "kind")).toBe(optional);
    expect(inputField(schema, "PostTagOptionalInput", "kind")).toBe(optional);
    expect(printSchema(schema).match(/^enum PostTagKindOptionalInputEnum /gm)).toHaveLength(1);
  });

  it("keeps the create input's Required variant and the output enum as types of their own", async () => {
    const schema = await createSchema(await build());
    const required = schema.getType("PostTagKindRequiredInputEnum");
    expect(required).toBeInstanceOf(GraphQLEnumType);
    expect(inputField(schema, "PostTagRequiredInput", "kind")).toBe(required);
    expect(required).not.toBe(schema.getType("PostTagKindOptionalInputEnum"));
    const output = (schema.getType("PostTag") as GraphQLObjectType).getFields().kind.type;
    expect(output).toBeInstanceOf(GraphQLEnumType);
    expect((output as GraphQLEnumType).name).toBe("PostTagKindEnum");
  });

  it("shares a non-null enum with sanitized members the same way", async () => {
    const schema = await createSchema(await build());
    const stage = schema.getType("PostTagStageOptionalInputEnum") as GraphQLEnumType;
    expect(inputField(schema, "PostTagsThroughInput", "stage")).toBe(stage);
    expect(inputField(schema, "PostTagOptionalInput", "stage")).toBe(stage);
    expect(stage.getValues().map((v) => [v.name, v.value])).toEqual([["inProgress", "in-progress"], ["done", "done"]]);
  });

  it("builds each schema with its own instances, and every one of them valid", async () => {
    const db = await build();
    const a = await createSchema(db);
    const b = await createSchema(db);
    expect(a.getType("PostTagKindOptionalInputEnum")).not.toBe(b.getType("PostTagKindOptionalInputEnum"));
    expect(inputField(b, "PostTagsThroughInput", "kind")).toBe(b.getType("PostTagKindOptionalInputEnum"));
  });

  it.each<[string, GqlizeOptions["permission"]]>([
    ["the join model's own update is not offered", {mutationUpdate: (m: string) => m !== "PostTag"}],
    ["the column is not offered on create, so not in through", {mutationCreateInput: (m: string, f: string) => !(m === "PostTag" && f === "kind")}],
    ["the join model is hidden, so the relationship is plain", {model: (m: string) => m !== "PostTag"}],
  ])("builds when %s", async(_label, permission) => {
    const schema = await createSchema(await build(), {permission});
    expect(printSchema(schema)).toBeTruthy();
  });

  it("writes and reads back join-row enums, as literals and as variables of the shared type", async () => {
    const db = await build();
    await db.models.Post.create({title: "p1"});
    await db.models.Tag.create({name: "t1"});
    await db.models.Tag.create({name: "t2"});
    const schema = await createSchema(db);
    await run(schema, `mutation { models {
      Post(update: {where: {title: {eq: "p1"}}, input: {tags: {add: [{where: {name: {eq: "t1"}}, through: {kind: secondary, stage: done}}]}}}) { id }
    } }`);
    await run(schema, `mutation ($kind: PostTagKindOptionalInputEnum) { models {
      Tag(update: {where: {name: {eq: "t2"}}, input: {posts: {add: [{where: {title: {eq: "p1"}}, through: {kind: $kind}}]}}}) { id }
    } }`, {kind: "primary"});
    const data = await run(schema, `{ models { Post { edges { node {
      tags(orderBy: nameASC) { edges { through { kind stage } node { name } } } } } } } }`);
    expect(data.models.Post.edges[0].node.tags.edges.map((e: {node: {name: string}; through: {kind: string; stage: string}}) =>
      [e.node.name, e.through.kind, e.through.stage])).toEqual([["t1", "secondary", "done"], ["t2", "primary", "inProgress"]]);
  });

  it("updates a join row's enum through the join model's own update input", async () => {
    const db = await build();
    const schema = await createSchema(db);
    await run(schema, `mutation { models { Post(create: {title: "p1", tags: {add: [{where: {name: {eq: "none"}}}]}}) { id } } }`);
    await db.models.Tag.create({name: "t1"});
    await run(schema, `mutation { models {
      Post(update: {where: {title: {eq: "p1"}}, input: {tags: {add: [{where: {name: {eq: "t1"}}, through: {kind: primary}}]}}}) { id }
    } }`);
    await run(schema, `mutation ($kind: PostTagKindOptionalInputEnum) { models {
      PostTag(update: {where: {kind: {eq: primary}}, input: {kind: $kind}}) { kind }
    } }`, {kind: "secondary"});
    const rows = await db.models.PostTag.findAll() as unknown as {get: (k: string) => unknown}[];
    expect(rows.map((r) => r.get("kind"))).toEqual(["secondary"]);
  });
});
