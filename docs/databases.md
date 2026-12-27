# Databases

Suco does not have these abilities built in. Add them first:

```sh
suco add databases
```

Three abilities read from PostgreSQL, MySQL, MariaDB and SQLite. They need no other program.

| Ability                  | What it does                                                              |
| ------------------------ | ------------------------------------------------------------------------- |
| `read-database-schema`   | Lists the tables and views, or shows the columns, keys and indexes of one |
| `query-database`         | Runs one `SELECT`                                                         |
| `explain-database-query` | Shows how the database would run a `SELECT`, without running it           |

## What they need

Set the [secret](secrets.md) `SUCO_DATABASE` to the address of your database:

| Database         | Such as                                                              |
| ---------------- | -------------------------------------------------------------------- |
| PostgreSQL       | `postgres://reader:password@db.example.com/shop?sslmode=verify-full` |
| MySQL or MariaDB | `mysql://reader:password@db.example.com/shop?sslmode=verify-full`    |
| SQLite           | `sqlite:/data/shop.db`, with the whole path                          |

- In a password, write special characters in the form of an address, such as `%40` for `@`.
- **Without `sslmode`, others on the way can read the password and the data.** `verify-full` also checks the certificate
  of the server. With `require`, nobody checks it. MySQL 8 often refuses a login without TLS.
- No ability takes an address as input, so an agent cannot send your password to another server.

**For more than one database**, give each a name, with a space between them:

```sh
SUCO_DATABASE="shop=postgres://reader:password@db.example.com/shop logs=sqlite:/data/logs.db"
```

When there is more than one name, give the name in `database`. Without it, the error lists the names.
A single SQLite path can contain spaces and `=`. In a list of named databases, no address can contain spaces.

## Use a user that can only read

**Do this first.** Suco opens each database only to read, but not everything obeys that:

- A function can do more than read. On PostgreSQL, a user can stop other connections of the same user with
  `SELECT pg_terminate_backend(…)`. On MySQL and MariaDB, the `FILE` privilege permits `INTO OUTFILE` and
  `INTO DUMPFILE` to write a file. Do not grant it.
- The rows can have private data. Give the user only the tables that your agent may see.

What Suco itself does: it takes only one `SELECT`, in a transaction that is `READ ONLY`. A SQLite file is opened only to
read.

## Look at the tables

```sh
suco run read-database-schema
suco run read-database-schema --input '{"table":"orders"}'
```

With `table`, each table with exactly this name has a `definition`: the SQL that makes it, or on PostgreSQL its columns,
keys and indexes in lines. SQLite includes triggers. PostgreSQL includes generated column expressions and how a
partitioned table is partitioned. It gives at most 500 tables, and `more` is true if there are more.

## Ask for rows

```sh
suco run query-database --input '{"sql":"SELECT id, total FROM orders WHERE status = ? ORDER BY id DESC","parameters":["open"]}'
```

- Write `$1` and `$2` on PostgreSQL or `?` on MySQL, MariaDB and SQLite. Give the values in `parameters`. Do not put a value from
  somebody else into the text of the query.
- **Write a name between `"`, and a text between `'`**, on each database. A name that is not there is an error. SQLite, MySQL and
  MariaDB themselves can take it for a text, and then `WHERE "Dat" >= '2026-10-01'` lets all rows through. So `status = "open"` is
  an error here too. Backticks also work for a name, but not on PostgreSQL.
- `rows` has the values in the order of `columns`. **Each value is exact.** A number is a number, but one with too many
  digits for JSON is text. So are decimals such as `"12.50"`, dates, JSON, `NaN`, `Infinity` and `-Infinity`.
  Binary values of PostgreSQL and SQLite are hex, such as `\x00ff`.
  On MySQL and MariaDB, `BIT` and bytes that are not valid UTF-8 use hex. If a binary column contains valid UTF-8,
  its value comes out as text. Use `HEX(column)` in the query to get hex for every value of that column.
- It gives at most 100 rows, or as many as you say in `limit`, up to 1000. **`more` is true if there are more rows.** If you
  got fewer than `limit`, the others did not fit into 50,000 characters. Then ask for fewer columns.
- `truncated` lists each column name once if its text or hex value exceeds 2000 characters. Only the start is there.
  To get the rest, use `substr`.
- On MySQL and MariaDB, a `LIMIT` in your SQL overrides Suco's row limit on the server. All those rows reach memory
  before Suco cuts the answer. Use a small `LIMIT`.

## See why a query is slow

```sh
suco run explain-database-query --input '{"sql":"SELECT id FROM orders WHERE status = ?","parameters":["open"]}'
```

`plan` has the words of the database. All numbers in it are estimates, because the query does not run.

## The time

A call takes 30 seconds at most, or up to 300 if you give `timeoutSeconds`. A server stops the query at the same limit.
If you stop the call before that, a query on a server can go on until the limit. A query of SQLite ends at once.
