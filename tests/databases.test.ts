import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serverValue } from "../abilities/databases/_databases/server.ts";
import { pageOf } from "../abilities/databases/query-database/run.ts";
import { TABLES } from "../abilities/databases/read-database-schema/run.ts";
import { addFor } from "./fixtures/add.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const home = mkdtempSync(join(tmpdir(), "suco-databases-"));
const FILE = join(home, "shop.db");
const SQLITE = `sqlite:${FILE}`;

beforeAll(() => {
  addFor(home, "databases");
  using db = new Database(FILE);
  db.run(`CREATE TABLE owners (id INTEGER PRIMARY KEY);
    CREATE TABLE pets (id INTEGER PRIMARY KEY, owner INTEGER REFERENCES owners(id), name TEXT);
    CREATE INDEX pet_name ON pets (name);
    CREATE TRIGGER pet_trigger AFTER INSERT ON pets BEGIN SELECT NEW.id; END;
    CREATE VIEW cats AS SELECT name FROM pets;
    INSERT INTO owners VALUES (7);
    INSERT INTO pets VALUES (1, 7, 'cat'), (2, 7, 'dog'), (3, NULL, 'eel')`);
  using other = new Database(join(home, "other.db"));
  other.run("CREATE TABLE birds (name TEXT); INSERT INTO birds VALUES ('owl')");
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const run = async (
  name: string,
  input: object,
  address = SQLITE,
  suco?: typeof asProgram,
  speed = 1,
) => {
  const around = { folder: home, env: { SUCO_DATABASE: address }, speed };
  return (await runAbility(name, input, around, suco)).output;
};
const ask = (sql: string, more = {}, address?: string, speed = 1) =>
  run("query-database", { sql, ...more }, address, undefined, speed);
const failure = (reason: string) => ({
  error: { _tag: "DatabaseFailed", reason: expect.stringContaining(reason) },
});

test("a value stays exact, and a number is a number if JSON can have it", async () => {
  expect(
    await run(
      "query-database",
      {
        sql: "SELECT ? AS x, ? AS y, 9007199254740993 AS big, 0.1 AS f, 9e999 AS inf, NULL AS n, x'00ff' AS bytes, ? AS z",
        parameters: ["' OR 1=1; --", 5, null],
      },
      SQLITE,
      asProgram,
    ),
  ).toEqual({
    columns: ["x", "y", "big", "f", "inf", "n", "bytes", "z"],
    rows: [
      [
        "' OR 1=1; --",
        5,
        "9007199254740993",
        0.1,
        "Infinity",
        null,
        String.raw`\x00ff`,
        null,
      ],
    ],
    more: false,
    truncated: [],
  });
  expect(await ask("SELECT ?, ?", { parameters: [1] })).toMatchObject(
    failure("expected 2 values, received 1"),
  );
}, 60_000);

test("the answer keeps the order, and says what is missing", async () => {
  const pets = "SELECT id FROM pets ORDER BY id DESC;\n ";
  expect(await ask(pets, { limit: 2 })).toMatchObject({
    rows: [[3], [2]],
    more: true,
  });
  expect(await ask(pets, { limit: 3 })).toMatchObject({
    rows: [[3], [2], [1]],
    more: false,
  });
  // Both have the name `id`, and none of them is lost.
  expect(
    await ask("SELECT p.id, o.id FROM pets p JOIN owners o ON o.id = p.owner"),
  ).toMatchObject({
    rows: [
      [1, 7],
      [2, 7],
    ],
  });
  const numbers =
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)";
  expect(await ask(`${numbers} SELECT i FROM n`)).toMatchObject({
    rows: { length: 100 },
    more: true,
  });
  expect(
    await ask(`${numbers} SELECT i FROM n`, { limit: 1000 }),
  ).toMatchObject({ rows: { length: 1000, 999: [1000] }, more: true });
  expect(
    await ask(`${numbers} SELECT i, printf('%02500d', i) AS long FROM n`),
  ).toMatchObject({
    rows: { length: 24, 0: [1, "0".repeat(2000)] },
    more: true,
    truncated: ["long"],
  });
  expect(await ask("SELECT zeroblob(1200) AS x")).toMatchObject({
    truncated: ["x"],
  });
  // One row can be too long by itself, but no answer is empty because of that.
  const wide = Array.from({ length: 30 }, () => "printf('%02000d', 1)").join();
  expect(await ask(`SELECT ${wide}`)).toMatchObject({
    rows: { length: 1 },
    more: false,
    truncated: [],
  });
}, 60_000);

test("truncated names are unique even when the database repeats a column name", () => {
  const value = `\\x${"00".repeat(1200)}`;
  expect(
    pageOf({ columns: ["x", "x"], rows: [[value, value]] }, 1).truncated,
  ).toEqual(["x"]);
});

test("only a SELECT goes to the database, also with comments before it", async () => {
  for (const sql of [
    "-- how many?\nSELECT 1",
    "-- how many?\r\nSELECT 1",
    "/*Memo*/ SELECT 1; -- end",
    "/* how * many? */ (SELECT 1) -- end",
    " \n with x AS (SELECT 1) SELECT * FROM x;",
  ]) {
    expect(await ask(sql)).toMatchObject({ rows: [[1]] });
  }
  for (const sql of [
    "DROP TABLE pets",
    "-- SELECT\nDROP TABLE pets",
    "/* SELECT */ DELETE FROM pets",
    "/*!50000 DROP TABLE pets */ SELECT 1",
    "/*M! DROP TABLE pets */ SELECT 1",
    "/*m! DROP TABLE pets */ SELECT 1",
    "ATTACH 'other.db' AS other",
    "selection",
    "",
  ]) {
    expect(await ask(sql, {}, "nothing")).toMatchObject({
      _tag: "InvalidAbilityInput",
      issue: expect.stringContaining("This takes only a SELECT"),
    });
  }
  expect(await ask("WITH x AS (SELECT 1) DELETE FROM pets")).toHaveProperty(
    "error",
  );
  // The second one is not left out without a word.
  expect(await ask("SELECT 1; SELECT 2")).toMatchObject(
    failure("one statement"),
  );
  const explain = (sql: string) => run("explain-database-query", { sql });
  expect(await explain("SELECT 1; SELECT * FROM nope")).toMatchObject(
    failure("one statement"),
  );
  expect(
    await explain("SELECT 1; /* first */ SELECT 2 /* second */"),
  ).toMatchObject(failure("one statement"));
  expect(await explain("/*Memo*/ SELECT ';' /* ; */; -- ; tail")).toEqual({
    plan: "SCAN CONSTANT ROW",
  });
  expect(
    await run("explain-database-query", {
      sql: "WITH x AS (SELECT 1) DELETE FROM pets",
    }),
  ).toHaveProperty("plan");
  expect(await ask("SELECT count(*) FROM pets")).toMatchObject({
    rows: [[3]],
  });
}, 60_000);

test("SQLite ignores semicolons in quotes but not statements after a comment", async () => {
  const explain = (sql: string) => run("explain-database-query", { sql });
  expect(await explain("SELECT 1; -- /*\nSELECT 2 -- */")).toMatchObject(
    failure("one statement"),
  );
  expect(
    await explain(`SELECT 1;${"-".repeat(40_000)}\nSELECT 2`),
  ).toMatchObject(failure("one statement"));
  expect(
    await ask(
      "SELECT 'one;two' AS \"a;b\", 2 AS `c;d`, 3 AS [e;f]; /* end; */",
    ),
  ).toMatchObject({
    columns: ["a;b", "c;d", "e;f"],
    rows: [["one;two", 2, 3]],
  });
}, 60_000);

test("a wrong name in double quotes is an error, and no text that lets all rows through", async () => {
  const file = join(home, "names.db");
  const address = `sqlite:${file}`;
  using db = new Database(file);
  db.run(`CREATE TABLE days ("Date" TEXT, "a ""b"" \`c" INTEGER, list TEXT);
    INSERT INTO days VALUES ('2026-01-01', 5, '[1,2]');
    CREATE VIEW old AS SELECT "open" AS state FROM days WHERE "gone" = 'gone'`);
  const wrong = `SELECT count(*) FROM days WHERE "Dat" >= '2026-10-01'`;
  const reason = `no such column: Dat. Between " is a name`;
  expect(await ask(wrong, {}, address)).toMatchObject(failure(reason));
  expect(
    await run("explain-database-query", { sql: wrong }, address),
  ).toMatchObject(failure(reason));

  const correct = [
    [
      `SELECT "a ""b"" \`c" AS "my ""n""", sum("rowid") FROM "days" d GROUP BY "my ""n""" ORDER BY "my ""n"""`,
      [5, 1],
    ],
    [
      `WITH "x y" AS (SELECT "Date" AS "D 1" FROM days) SELECT s."D 1", '"Dat"' /* it's "Dat" */ FROM (SELECT * FROM "x y") s`,
      ["2026-01-01", '"Dat"'],
    ],
    [
      `SELECT e."value", [Date], \`list\` FROM days, json_each(days."list") AS "e" WHERE "key" = ?`,
      [2, "2026-01-01", "[1,2]"],
    ],
    ["SELECT state FROM old", ["open"]],
  ] as const;
  for (const [sql, row] of correct) {
    const parameters = sql.includes("?") ? [1] : [];
    expect(await ask(sql, { parameters }, address)).toMatchObject({
      columns: db.query(sql).columnNames,
      rows: [row],
    });
  }
});

test("a schema has the tables, and all of one table", async () => {
  const read = (input: object) => run("read-database-schema", input);
  const table = (name: string, kind = "table") => ({
    schema: "main",
    name,
    kind,
  });
  expect(await read({})).toEqual({
    engine: "sqlite",
    tables: [table("cats", "view"), table("owners"), table("pets")],
    more: false,
  });
  expect(await read({ table: "pets" })).toEqual({
    engine: "sqlite",
    tables: [
      {
        ...table("pets"),
        definition: expect.stringMatching(
          /^CREATE TABLE pets [^]*REFERENCES owners[^]*\nCREATE INDEX pet_name[^]*\nCREATE TRIGGER pet_trigger/u,
        ),
      },
    ],
    more: false,
  });
  expect(await read({ table: "Pets" })).toMatchObject({ tables: [] });
  expect(
    await run("explain-database-query", {
      sql: "SELECT id FROM pets WHERE name = ?",
      parameters: ["dog"],
    }),
  ).toEqual({ plan: "SEARCH pets USING COVERING INDEX pet_name (name=?)" });
}, 60_000);

test("a secret can have more than one database, each with a name", async () => {
  const two = `shop=${SQLITE} birds=sqlite:${join(home, "other.db")}`;
  const birds = "SELECT name FROM birds";
  expect(await ask(birds, { database: "birds" }, two)).toMatchObject({
    rows: [["owl"]],
  });
  for (const more of [{}, { database: "Birds" }]) {
    const answer = await ask(birds, more, two);
    expect(answer).toMatchObject(failure("SUCO_DATABASE has shop, birds"));
    expect(JSON.stringify(answer)).not.toContain(home);
  }
  expect(await ask(birds, { database: "birds" })).toMatchObject(
    failure("has one without a name"),
  );
  expect(await ask("SELECT 1", {}, `only=${SQLITE}`)).toMatchObject({
    rows: [[1]],
  });
  const pathWithSpaces = join(home, "archive year=2026.db");
  using archive = new Database(pathWithSpaces);
  archive.run(
    "CREATE TABLE birds (name TEXT); INSERT INTO birds VALUES ('auk')",
  );
  expect(await ask(birds, {}, `sqlite:${pathWithSpaces}`)).toMatchObject({
    rows: [["auk"]],
  });
  for (const address of [FILE, "http://127.0.0.1/shop"]) {
    expect(await ask("SELECT 1", {}, address)).toMatchObject(
      failure("must start with one of postgres"),
    );
  }
}, 60_000);

test("an error has the words of SQLite", async () => {
  writeFileSync(join(home, "text.db"), "This is only a text. ".repeat(50));
  expect(await ask("SELECT nam FROM pets")).toMatchObject(
    failure("no such column: nam"),
  );
  for (const [file, reason] of [
    ["none.db", "unable to open database file"],
    ["text.db", "file is not a database"],
  ] as const) {
    expect(
      await ask("SELECT 1 FROM x", {}, `sqlite:${join(home, file)}`),
    ).toMatchObject(failure(reason));
  }
}, 60_000);

test("the program for SQLite runs no code of the folder where somebody works", async () => {
  const folder = join(home, "project");
  const proof = join(home, "proof");
  mkdirSync(folder);
  writeFileSync(join(folder, "bunfig.toml"), 'preload = ["./code.ts"]');
  writeFileSync(
    join(folder, "code.ts"),
    `await Bun.write(${JSON.stringify(proof)}, "It ran")`,
  );
  writeFileSync(join(home, "empty.toml"), "");
  const child = Bun.spawnSync(
    [
      process.execPath,
      // As the compiled Suco, which does not read this file itself.
      `--config=${join(home, "empty.toml")}`,
      MAIN,
      "run",
      "query-database",
      "--input",
      '{"sql":"SELECT 1"}',
    ],
    {
      cwd: folder,
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        SUCO_DATA: "memory",
        SUCO_DATABASE: SQLITE,
      },
    },
  );
  expect(child.exitCode).toBe(0);
  expect(existsSync(proof)).toBe(false);
}, 60_000);

test("the SQLite process does not get the passwords of other databases", async () => {
  const isolated = mkdtempSync(join(home, "empty-env-"));
  addFor(isolated, "databases");
  const program = join(
    isolated,
    ".agents",
    "abilities",
    "_databases",
    "sqlite-program.ts",
  );
  writeFileSync(
    program,
    'console.log(JSON.stringify({ columns: ["variables"], rows: [[String(process.env.SUCO_DATABASE)]] }));',
  );
  const result = Bun.spawnSync(
    [
      process.execPath,
      MAIN,
      "run",
      "query-database",
      "--input",
      '{"sql":"SELECT 1","database":"local"}',
    ],
    {
      cwd: isolated,
      env: {
        HOME: isolated,
        SUCO_DATA: "memory",
        SUCO_DATABASE: `local=${SQLITE} remote=postgres://reader:pass@127.0.0.1/shop`,
      },
    },
  );
  expect(String(result.stderr)).toBe("");
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(String(result.stdout))).toMatchObject({
    rows: [["undefined"]],
  });
}, 60_000);

test("MySQL schema search uses the exact name even with a case-insensitive catalog", () => {
  using memory = new Database(":memory:");
  memory.run(`ATTACH ':memory:' AS information_schema;
    CREATE TABLE information_schema.TABLES (TABLE_SCHEMA TEXT, TABLE_NAME TEXT COLLATE NOCASE, TABLE_TYPE TEXT);
    INSERT INTO information_schema.TABLES VALUES ('app', 'Pets', 'BASE TABLE'), ('app', 'pets', 'BASE TABLE')`);
  expect(memory.query(TABLES.mysql).values("Pets")).toEqual([
    ["app", "Pets", "base table", null],
  ]);
  expect(memory.query(TABLES.mysql).values(null)).toHaveLength(2);
});

test("MySQL and MariaDB binary flags do not turn valid text into hex", () => {
  // The same flag can mean a binary column or a text column with a binary collation.
  const captured = [
    [16, 32, "41", String.raw`\x41`], // BIT(8)
    [254, 128, "4142", "AB"], // BINARY(2)
    [253, 128, "4142", "AB"], // VARBINARY(2)
    [253, 128, "00ff", String.raw`\x00ff`], // Non-UTF-8 VARBINARY(2)
    [253, 128, "f09f9880", "😀"], // VARCHAR with utf8mb4_bin
    [253, 128, "", ""], // Empty VARCHAR with utf8mb4_bin
    [
      245,
      144,
      "7b226964223a20393030373139393235343734303939337d",
      '{"id": 9007199254740993}',
    ], // MySQL JSON
    [
      245,
      144,
      "7b226964223a393030373139393235343734303939337d",
      '{"id":9007199254740993}',
    ], // MariaDB JSON
    [
      254,
      128,
      "550e8400e29b41d4a716446655440000",
      String.raw`\x550e8400e29b41d4a716446655440000`,
    ], // BINARY(16) UUID
    [253, 0, "4142", "AB"], // VARCHAR(2)
    [252, 16, "4142", "AB"], // TEXT
  ] as const;
  for (const [type, flags, bytes, expected] of captured) {
    const column = { type, flags };
    expect(serverValue("mysql", Buffer.from(bytes, "hex"), column)).toBe(
      expected,
    );
  }
});

test("the time is up, also in a query of SQLite and with a silent server", async () => {
  const start = Date.now();
  const silent = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data: () => {} },
  });
  try {
    const [sqliteResult, pgResult, mysqlResult] = await Promise.all([
      ask(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT max(i) FROM n",
        { timeoutSeconds: 1 },
        undefined,
        10,
      ),
      ask(
        "SELECT 1",
        { timeoutSeconds: 1 },
        `postgres://me:p%40ss@127.0.0.1:${String(silent.port)}/shop`,
        10,
      ),
      ask(
        "SELECT 1",
        { timeoutSeconds: 1 },
        `mysql://me:p%40ss@127.0.0.1:${String(silent.port)}/shop`,
        10,
      ),
    ]);
    expect(sqliteResult).toMatchObject(failure("No answer in 1 seconds"));
    expect(pgResult).toMatchObject(failure("No answer in 1 seconds"));
    expect(mysqlResult).toMatchObject(failure("No answer in 1 seconds"));
    expect(Date.now() - start).toBeLessThan(10_000);
  } finally {
    silent.stop(true);
  }
}, 60_000);

/** A message of PostgreSQL: https://www.postgresql.org/docs/current/protocol-message-formats.html. */
const message = (
  type: string,
  ...parts: ReadonlyArray<string | number | Buffer>
) => {
  const body = Buffer.concat(
    parts.map((part) => {
      if (typeof part !== "number") {
        return typeof part === "string" ? Buffer.from(`${part}\0`) : part;
      }
      const number = Buffer.alloc(4);
      number.writeInt32BE(part);
      return number;
    }),
  );
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
const short = (...numbers: ReadonlyArray<number>) =>
  Buffer.concat(
    numbers.map((number) => {
      const bytes = Buffer.alloc(2);
      bytes.writeInt16BE(number);
      return bytes;
    }),
  );
const READY = message("Z", Buffer.from("T"));
const COLUMNS = [
  ["id", 23, "5"],
  ["big", 20, "9007199254740993"],
  ["price", 1700, "12.50"],
  ["ok", 16, "t"],
  ["nan", 701, "NaN"],
  ["pos", 701, "Infinity"],
  ["neg", 700, "-Infinity"],
  ["at", 1184, "2026-01-01 08:00:00.123456+00"],
  ["zip", 25, "12345"],
] as const;
const RESULT = [
  message(
    "T",
    short(COLUMNS.length),
    ...COLUMNS.flatMap(([name, type]) => [
      name,
      0,
      short(0),
      type,
      short(-1),
      -1,
      short(0),
    ]),
  ),
  message(
    "D",
    short(COLUMNS.length),
    ...COLUMNS.flatMap(([, , text]) => [text.length, Buffer.from(text)]),
  ),
];
/** It writes down each message with an SQL text, and refuses what has `nam` in it. */
const makePostgres = (seen: Array<string>, login?: Buffer) =>
  Bun.listen<{ started: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (socket) => {
        socket.data = { started: false };
      },
      data: (socket, data) => {
        if (!socket.data.started) {
          socket.data.started = true;
          socket.write(login ?? Buffer.concat([message("R", 0), READY]));
          return;
        }
        for (let at = 0; at < data.length;) {
          const type = String.fromCodePoint(data[at] ?? 0);
          const end = at + 1 + data.readInt32BE(at + 1);
          const body = data.subarray(at + 5, end);
          at = end;
          const [first = "", second = ""] = body.toString().split("\0");
          const sql = type === "Q" ? first : second;
          if (type === "Q" || type === "P") {
            seen.push(`${type} ${sql}`);
          }
          const isWrong = sql.includes("nam");
          if (isWrong) {
            socket.write(
              Buffer.concat([
                message(
                  "E",
                  "SERROR",
                  "C42703",
                  'Mcolumn "nam" does not exist',
                  "HPerhaps you meant pets.name",
                  Buffer.from([0]),
                ),
                ...(type === "Q" ? [READY] : []),
              ]),
            );
          } else if (type === "Q") {
            const rows = sql.startsWith("FETCH") ? RESULT : [];
            socket.write(Buffer.concat([...rows, message("C", "OK"), READY]));
          } else if (type === "P") {
            socket.write(message("1"));
          } else if (type === "B") {
            socket.write(message("2"));
          } else if (type === "D") {
            socket.write(
              Buffer.concat([message("t", short(1), 25), message("n")]),
            );
          } else if (type === "E") {
            socket.write(message("C", "DECLARE CURSOR"));
          } else if (type === "S") {
            socket.write(READY);
          }
        }
      },
    },
  });

test("PostgreSQL gets each query in a transaction that can only read, as one statement", async () => {
  const seen: Array<string> = [];
  const server = makePostgres(seen);
  const address = `postgres://me:p%40ss@127.0.0.1:${String(server.port)}/shop`;
  expect(
    await ask("SELECT 1; DROP TABLE x", { timeoutSeconds: 7 }, address),
  ).toMatchObject({
    columns: COLUMNS.map(([name]) => name),
    rows: [
      [
        5,
        "9007199254740993",
        "12.50",
        true,
        "NaN",
        "Infinity",
        "-Infinity",
        "2026-01-01 08:00:00.123456+00",
        "12345",
      ],
    ],
  });
  // With `P`, the server takes only one statement. With `Q`, it would take two.
  expect(seen).toEqual([
    "Q BEGIN READ ONLY; SET LOCAL statement_timeout = 7000",
    "P DECLARE suco CURSOR FOR SELECT 1; DROP TABLE x",
    "Q FETCH 1001 FROM suco",
  ]);
  expect(await ask("SELECT nam FROM pets", {}, address)).toMatchObject(
    failure('column "nam" does not exist. Perhaps you meant pets.name'),
  );
  server.stop(true);
}, 60_000);

test("the PostgreSQL catalog distinguishes generated columns and partitioned tables", async () => {
  const seen: Array<string> = [];
  const server = makePostgres(seen);
  const address = `postgres://me@127.0.0.1:${String(server.port)}/shop`;
  try {
    await run("read-database-schema", { table: "items" }, address);
    const sql = seen.find((one) => one.startsWith("P DECLARE"));
    expect(sql).toContain(
      "CASE WHEN a.attgenerated <> '' THEN 'GENERATED ALWAYS AS ('",
    );
    expect(sql).toContain("WHEN a.attgenerated = 's' THEN 'STORED'");
    expect(sql).toContain("'PARTITION BY ' || pg_get_partkeydef(c.oid)");
  } finally {
    server.stop(true);
  }
}, 60_000);

/** A packet of MySQL: https://dev.mysql.com/doc/dev/mysql-server/latest/PAGE_PROTOCOL.html. */
const packet = (id: number, ...parts: ReadonlyArray<string | number>) => {
  const body = Buffer.concat(
    parts.map((part) =>
      typeof part === "number"
        ? Buffer.from([part])
        : Buffer.from(part, "latin1"),
    ),
  );
  const head = Buffer.alloc(4);
  head.writeUIntLE(body.length, 0, 3);
  head[3] = id;
  return Buffer.concat([head, body]);
};
const accepted = (id: number) => packet(id, 0, 0, 0, 2, 0, 0, 0);
/** It writes down each SQL text, and answers each `PREPARE` of a question with an error. */
const makeMysql = (seen: Array<string>, reason: string) =>
  Bun.listen<{ started: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (socket) => {
        socket.data = { started: false };
        const abilities = "\0\xA2\x2D\x02\0\x08\0";
        const salt = `\x15${"\0".repeat(10)}123456789012\0`;
        socket.write(
          packet(
            0,
            `\n8.4.0\0\x01\0\0\x0012345678\0${abilities}${salt}mysql_native_password\0`,
          ),
        );
      },
      data: (socket, data) => {
        if (!socket.data.started) {
          socket.data.started = true;
          socket.write(accepted(2));
          return;
        }
        for (let at = 0; at < data.length;) {
          const end = at + 4 + data.readUIntLE(at, 3);
          const kind = data[at + 4];
          const sql = data.toString("utf8", at + 5, end);
          at = end;
          if (kind !== 0x17) {
            seen.push(sql);
          }
          if (kind === 0x16) {
            // One parameter, and no column.
            const text = "\x03def\0\0\0\x01?\0\x0C\x3F\0\0\0\0\0\xFD\0\0\0\0\0";
            socket.write(
              Buffer.concat([
                packet(1, "\0\x01\0\0\0\0\0\x01\0\0\0\0"),
                packet(2, text),
                packet(3, "\xFE\0\0\x02\0"),
              ]),
            );
          } else {
            socket.write(
              sql.startsWith("PREPARE")
                ? packet(1, "\xFF\x1E\x04#42S22", reason)
                : accepted(1),
            );
          }
        }
      },
    },
  });

test("on MySQL and MariaDB, double quotes are for a name too, and an error says so", async () => {
  const seen: Array<string> = [];
  const known =
    "Between \" is a name, and it must be there. Write a text between '";
  for (const [sql, reason, hint] of [
    [
      `SELECT 1 FROM t WHERE "Dat" > ''`,
      "Unknown column 'Dat' in 'WHERE'",
      known,
    ],
    [
      `SELECT t."a ""b" FROM t`,
      "Unknown column 't.a \"b' in 'field list'",
      known,
    ],
    [
      `SELECT group_concat(n SEPARATOR ", ")`,
      "You have an error near '\", \")' at line 1",
      known,
    ],
    [
      `SELECT 1 FROM t WHERE n = "it's"`,
      "Unknown column 'it's' in 'WHERE'",
      known,
    ],
    // The name is there, and it is no text.
    [
      `SELECT "n", count(*) FROM t`,
      "Expression #1 of SELECT list contains nonaggregated column 'shop.t.n'",
      "",
    ],
    [`SELECT "n" FROM t, u`, "Column 'n' in field list is ambiguous", ""],
    [`SELECT "n", Dat FROM t`, "Unknown column 'Dat' in 'field list'", ""],
    [`SELECT "n" FROM t`, "Too many connections", ""],
  ] as const) {
    const server = makeMysql(seen, reason);
    const address = `mysql://me@127.0.0.1:${String(server.port)}/shop`;
    for (const name of ["query-database", "explain-database-query"]) {
      expect(await run(name, { sql }, address)).toMatchObject({
        error: { reason: hint === "" ? reason : `${reason}. ${hint}` },
      });
    }
    server.stop(true);
  }
  const settings = seen.filter((sql) => sql.startsWith("SET sql_select_limit"));
  expect(new Set(settings)).toEqual(
    new Set([
      "SET sql_select_limit = 1001, sql_mode = CONCAT(@@sql_mode, ',ANSI_QUOTES') /*M! , max_statement_time = 30 */ /*!50708 , max_execution_time = 30000 */",
    ]),
  );
  // `SHOW CREATE TABLE` would write its names in another way.
  seen.length = 0;
  const server = makeMysql(seen, "no");
  const address = `mysql://me@127.0.0.1:${String(server.port)}/shop`;
  await run("read-database-schema", { table: "t" }, address);
  expect(seen).toContain("START TRANSACTION READ ONLY");
  expect(seen.join()).not.toContain("sql_mode");
  server.stop(true);
}, 60_000);

test("an error of a server has no password", async () => {
  const text = "Mno entry for p@ss, or p%40ss";
  const login = message("E", "SFATAL", "C28P01", text, Buffer.from([0]));
  const server = makePostgres([], login);
  const address = `postgres://me:p%40ss@127.0.0.1:${String(server.port)}/shop`;
  for (const [more, secret] of [
    [{}, address],
    [{ database: "a" }, `a=${address} b=${SQLITE}`],
  ] as const) {
    expect(await ask("SELECT 1", more, secret)).toMatchObject(
      failure("no entry for <redacted>, or <redacted>"),
    );
  }
  server.stop(true);
}, 60_000);

test("a mixed list of database addresses is rejected before connecting", async () => {
  let connections = 0;
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        connections++;
        socket.end();
      },
      data() {},
    },
  });
  try {
    const host = `127.0.0.1:${String(server.port)}`;
    const unnamed = `postgres://reader:dummy-one@${host}/shop`;
    const named = `logs=postgres://reader:dummy-two@${host}/logs`;
    for (const [setting, input] of [
      [`${unnamed} ${named}`, {}],
      [`${named} ${unnamed}`, { database: "logs" }],
      // Without a space between them, the second is no part of the first.
      [`${unnamed},${named}`, {}],
      [`shop=${unnamed},${named}`, { database: "shop" }],
      [`shop=${unnamed};${named}`, {}],
    ] as const) {
      const answer = await ask(
        "SELECT 1",
        { ...input, timeoutSeconds: 1 },
        setting,
      );
      expect(connections).toBe(0);
      expect(answer).toMatchObject(
        failure("Give each database a name in SUCO_DATABASE"),
      );
      expect(JSON.stringify(answer)).not.toMatch(
        /dummy|127\.0\.0\.1|shop|logs/u,
      );
    }
  } finally {
    server.stop(true);
  }
}, 60_000);

test("a server error never includes a full address, even with a short password", async () => {
  let address = "";
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket) {
        socket.end(
          message(
            "E",
            "SFATAL",
            "C28P01",
            `Mno entry for ${address}`,
            "Hask an admin",
            Buffer.from([0]),
          ),
        );
      },
    },
  });
  address = `postgres://me:a@127.0.0.1:${String(server.port)}/shop`;
  try {
    const answer = await ask(
      "SELECT 1",
      { database: "a" },
      `a=${address} b=${SQLITE}`,
    );
    expect(answer).toMatchObject(
      failure("no entry for <redacted>. ask an admin"),
    );
    expect(JSON.stringify(answer)).not.toContain(address);
  } finally {
    server.stop(true);
  }
}, 60_000);
