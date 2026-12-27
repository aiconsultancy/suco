# Let's Encrypt

Suco does not have these abilities built in. Add them first:

```sh
suco add letsencrypt
```

Two abilities work with the TLS certificates of [Let's Encrypt](https://letsencrypt.org):

| Ability                          | What it does                                                           |
| -------------------------------- | ---------------------------------------------------------------------- |
| `ensure-letsencrypt-certificate` | Gets a certificate for one or more names, or renews it if it ends soon |
| `read-letsencrypt-certificates`  | Says when the certificates in a folder end                             |

The first one needs the program [`lego`](https://go-acme.github.io/lego/installation), version 5 or later. The
second one needs no program.

## Get or renew a certificate

Try it first without `production`:

```sh
suco run ensure-letsencrypt-certificate --input '{"names":["shop.example.com","www.shop.example.com"]}'
```

This gets a test certificate, which browsers do not trust. If that works, get the real one:

```sh
suco run ensure-letsencrypt-certificate --input \
  '{"names":["shop.example.com","www.shop.example.com"],"production":true}'
```

- **Everybody can then read the names**, for ever, in public lists of all certificates. So the effect of this
  ability is `destroys`, and your agent can ask you first.
- You accept the [terms of Let's Encrypt](https://letsencrypt.org/repository/) with it.
- The result has the paths of the certificate and of its key. It never has the key itself. `kind` says which server
  made the certificate: `staging`, `production` or `other`.
- If you run it again, `lego` renews the certificate only if it ends soon. `changed` is then `true`, and each
  program that uses the certificate must load it again. To do this each day, use a [timer](schedule.md).
- The certificate has exactly the `names` that you give. The first one is also the name of the files, so
  keep it the first one.

**Let's Encrypt has [limits](https://letsencrypt.org/docs/rate-limits/)**, such as five certificates with the
same names in a week. After the error `LetsencryptFailed`, no certificate was made, but a wrong try counts too, so
find the reason first. After `LetsencryptUncertain`, there can be a certificate that did not arrive here.

## Show that the names are yours

Let's Encrypt looks for a proof. There are three ways:

| Way                                   | When to use it                                                          |
| ------------------------------------- | ----------------------------------------------------------------------- |
| Your DNS                              | The computer is at home or in a private network, or for `*.example.com` |
| `webroot`, the folder of a web server | A web server already answers at port 80 of each name                    |
| Neither                               | Port 80 of this computer is free, and the internet can reach it         |

For your DNS, set `LETSENCRYPT_DNS` and the [secret](secrets.md) `LETSENCRYPT_DNS_TOKEN`. The token is the key of its
API. Make one that can change only this zone. These DNS services work: `bunny`, `cloudflare`, `desec`,
`digitalocean`, `dnsimple`, `duckdns`, `gandiv5`, `hetzner`, `linode`, `netlify`, `vercel` and `vultr`.

If you set `LETSENCRYPT_DNS`, the ability uses it for all names, unless the input has `webroot`. That must be a
folder that is there already, and that not everybody can write to.

## Where the keys are

Only you decide this, and not the input. The files are in `~/.letsencrypt`, or in the folder of the setting
`LETSENCRYPT_FOLDER`. Real certificates are in `production` there, and test certificates in `staging`, so a test
never replaces a real one. Only the owner can open these two folders and read a key: the ability sets these rights
each time, so other rights do not stay. If your web server runs as another user, let it
start as root, as nginx does, or copy the key for it.

For another ACME server, such as [Pebble](https://github.com/letsencrypt/pebble), set `LETSENCRYPT_URL`. Its
certificates are in the folder `other`.

## See when certificates end

```sh
suco run read-letsencrypt-certificates --input '{"folder":"/etc/letsencrypt/live"}'
```

Without `folder`, it reads those that Suco made. It also reads the certificates of other programs and other
authorities, in files that end with `.crt`, `.cer` or `.pem`. If a file has more than one certificate, it reads all of them.
It leaves out those that belong to an authority itself, as in `chain.pem`, and `ofAuthorities` says how many. One that you
made yourself is there, if it is for a name such as `nas.lan`. Those that end first come first, and `daysLeft` is below 0 if one has ended.

**Look at `unreadable` too.** It names each file and each folder that you cannot read, each file of more than 1 MB, and
each link to a folder, because the ability does not follow these. There can be more certificates in them. Often only root can read
`/etc/letsencrypt/live`: then the ability gives an error.
