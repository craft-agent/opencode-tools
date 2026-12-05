# The OpenCode service

The tools reach the OpenCode service a person already runs, through
OpenCode's own client. When no service is running, a call starts one
(`opencode serve --service`) and leaves it running. A read does too, also
under `read_only`, and its result says so.

A call ends within `wait_seconds` of its start, 50 seconds unless you set it:
the service starting (up to 30 seconds), a directory loading and each request
(10 seconds) all draw on that one limit. A harness that ends a tool call
after a minute therefore never cuts one off. A call that runs out fails and
says what it was waiting for. The Hermes plugin ends a call 30 seconds after
the setting.

A service keeps the environment it was started with for every session it
later serves, a person's own included. So one the tools start is given only
what finds a person's programs and configuration: `PATH`, `HOME`, `USER`,
`LOGNAME`, `SHELL`, the locale (`LANG`, `LANGUAGE`, `LC_ALL`, `LC_CTYPE`,
`LC_MESSAGES`), `TERM`, `TMPDIR`, `TZ`, and `XDG_CONFIG_HOME`,
`XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` and `XDG_RUNTIME_DIR`.
Nothing else of the harness's environment goes with it.

A provider key that lives only in a shell variable therefore does not reach
a service the tools start. Keep it in OpenCode's own service configuration,
or start the service yourself before the tools need it: a running service
is used as it is, and never restarted or stopped.

Asking about a directory opens it in OpenCode, as starting OpenCode there
would: the service keeps it as a project and loads its configuration, which
takes a moment the first time, and a few seconds in a service that has just
started. The tools wait for that, for up to fifteen seconds.
