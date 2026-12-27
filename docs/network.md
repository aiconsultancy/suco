# Network

Suco does not have these abilities built in. Add them first:

```sh
suco add network
```

These abilities only read, and need no other program and no secret. To ping a host, use `ping-host` and
`check-hosts`, which are built in.

| Ability            | What it does                                                       |
| ------------------ | ------------------------------------------------------------------ |
| `lookup-dns`       | Says which DNS records a domain has                                |
| `check-tcp-ports`  | Says which of up to 20 TCP ports of a host are open                |
| `check-website`    | Says if a website answers, how fast, and when its certificate ends |
| `wait-for-website` | Waits for a website to be ready after a deployment or restart      |

## Look up DNS records

```sh
suco run lookup-dns --input '{"domain":"example.com","types":["A","MX"]}'
```

```json
{
  "records": [
    { "type": "A", "values": ["192.0.2.10"], "more": false },
    { "type": "MX", "values": ["10 mail.example.com"], "more": false }
  ]
}
```

- Without `types`, it asks for `A`, `AAAA`, `CNAME`, `MX`, `TXT`, `NS` and `CAA`.
- **An empty list means that a server said so:** there is no such record, or no such name. If nobody gave an
  answer, `values` is null, and `problem` says why. One type does not change the others.
- It gives at most 50 values of a type. `more` is true if there are more.
- To ask another server, give its IP address in `server`, such as `1.1.1.1`. For the name of a server, look up its
  address first. It must be a server that looks up names for others. One that only knows its own domains answers for
  another domain as if there were no records.

## Check TCP ports

```sh
suco run check-tcp-ports --input '{"host":"example.com","ports":[80,443]}'
```

A port is `open`, or `closed` if the host refused the connection. In `noAnswer` are those that nobody can say,
for example because of a firewall. If the host has no address, the error is `HostNotFound`.

## Check a website and its certificate

```sh
suco run check-website --input '{"url":"https://example.com"}'
```

```json
{
  "ok": true,
  "status": 200,
  "redirects": [],
  "durationMs": 48,
  "certificate": {
    "names": ["example.com", "www.example.com"],
    "issuer": "C=US, O=Let's Encrypt, CN=E7",
    "ends": "2027-02-20T10:15:00.000Z",
    "daysLeft": 55
  }
}
```

- **`ok` says that the status is 200 to 299, and that a browser accepts the certificate.** A page to log in can have
  such a status too, and a page that is protected can answer with 401. Without a status, `problem` says why.
- It follows at most 10 redirects, and reads no page. It takes 30 seconds at most.
- **`certificate.problem` says why a browser refuses the certificate**, for example because it has ended or is for
  another name. A server at home can have a certificate that you made. Then `ok` is false, and `status` says if it
  answers.
- `certificate` is that of the last address. But if a browser refuses the one of an address before it, it is that one,
  for example if `example.com` leads to `www.example.com`, and the certificate is only for `www.example.com`.
- `certificate` is null for `http`, or if Suco could not get it. That does not change `ok`.
- **It also works for a port with TLS that is no website**, such as `https://mail.example.com:465`. Then `ok` is false,
  and `certificate` is there. A port that starts without TLS (STARTTLS) does not work.
- It can also ask sites in your own network. It refuses an address with a user or a password. Do not give it an
  address with a key in it, because the address is in the answer.

## Wait for a website

```sh
suco run wait-for-website --input '{"url":"https://example.com"}'
```

It checks at once and waits 10 seconds between checks. It stops on the first answer with `ok: true`
or returns `StepRefused` after 5 minutes. `durationMs` is the time of the last check, not the whole wait.
A wrong name takes 5 minutes too, because the name of a new website can come later. If you are not sure, run
`check-website` first.

For a server at home with a certificate you made, copy the [workflow file](../abilities/network/wait-for-website/workflow.yaml)
under a new name. In `until.matches`, use `{ status: 200 }` instead of `{ ok: true }`. For a one-off check,
call `check-website` in [a program](code.md) and use `await sleep(10)` between checks.
