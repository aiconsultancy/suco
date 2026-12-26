# Traces and logs

Suco can send what it does to a tool for [OpenTelemetry](https://opentelemetry.io), such as Jaeger or
the dashboard of [Aspire](https://aspire.dev).

## Try it on your computer

1. Start the dashboard of Aspire:

   ```sh
   docker run --rm -p 127.0.0.1:18888:18888 -p 127.0.0.1:4318:18890 \
     -e ASPIRE_DASHBOARD_UNSECURED_ALLOW_ANONYMOUS=true mcr.microsoft.com/aspire/dashboard
   ```

2. In another terminal, set the standard variables, and run an ability:

   ```sh
   export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
   export OTEL_TRACES_EXPORTER=otlp
   suco run ping-host --input '{"host":"127.0.0.1"}'
   ```

3. Open http://localhost:18888, and select **Traces**.

## What a trace has

An ability, with all that it calls, is one trace. Each call has its duration, its effect, and the name
of the error if it failed.

**A trace has no inputs, outputs, addresses, paths or messages.** All names in it come from code: from
Suco, or from the author of an ability.

With `OTEL_LOGS_EXPORTER=otlp`, Suco also sends its log. The log does have texts.

## Join calls in one trace

To join separate calls in one trace, give each call the same name:

```sh
suco run ping-host --input '{"host":"example.com"}' --trace release-2.4
suco run ping-host --input '{"host":"example.org"}' --trace release-2.4
```

| Who calls          | How to give the name                                                               |
| ------------------ | ---------------------------------------------------------------------------------- |
| You, one command   | The flag `--trace`                                                                 |
| You, a whole shell | The variable `SUCO_TRACE`                                                          |
| An agent           | The field `_suco` beside the input: `{"host":"…","_suco":{"trace":"release-2.4"}}` |
| A program          | The field `_suco` of the tool `code`. It counts for all calls of the program       |

**Do not put a secret in the name.** The name and the session are in the trace.

The same name in another session is another trace. Suco finds the session of Claude Code, Codex and
OpenCode by itself. To set another session, use the flag `--session`, the field `session` in `_suco`, or
the variable `SUCO_SESSION`. Without a session, the name counts for one day in one project.

If a call has no name, Suco uses the trace of the agent, or the trace in the variable `TRACEPARENT`, if
there is one. A call with a name is always sampled if `OTEL_TRACES_SAMPLER` depends on the parent.

## If nothing arrives

A problem with telemetry never stops an ability. If the collector does not answer, a command waits for
half a second, or as long as `OTEL_EXPORTER_OTLP_TIMEOUT` says, in milliseconds.

- Set `LOG_LEVEL=Debug` to see why nothing arrives.
- Suco sends over HTTP. If the variables ask for gRPC, Suco sends nothing.
