# Cloudflare

Suco does not have these abilities built in. Add them first:

```sh
suco add cloudflare
```

These abilities work with your domains at [Cloudflare](https://www.cloudflare.com). Cloudflare calls a domain
a **zone**.

| Ability                        | What it does                                               |
| ------------------------------ | ---------------------------------------------------------- |
| `read-cloudflare-zones`        | Lists your domains, and says if they are active            |
| `read-cloudflare-dns-records`  | Lists the DNS records of a domain                          |
| `ensure-cloudflare-dns-record` | Makes sure that a DNS record is there                      |
| `delete-cloudflare-dns-record` | Deletes one DNS record by its id                           |
| `purge-cloudflare-cache`       | Asks Cloudflare to forget up to 30 addresses in its caches |

They need the [secret](secrets.md) `CLOUDFLARE_API_TOKEN`. Make it in the dashboard under **My Profile > API Tokens**,
only for the zones and with the rights that you need:

- `Zone:Read` for all of them, because they find a domain by its name
- `DNS:Read` to read records, and `DNS:Edit` to change them
- `Cache Purge:Purge` for `purge-cloudflare-cache`

If a right is missing, the error has status 403 and the words of Cloudflare.

## Read

```sh
suco run read-cloudflare-zones
suco run read-cloudflare-dns-records --input '{"zone":"example.com","name":"www.example.com"}'
```

They give at most 200 domains and 500 records. `more` is true if there are more.

## Make sure that a record is there

```sh
suco run ensure-cloudflare-dns-record --input \
  '{"zone":"example.com","type":"A","name":"www.example.com","content":"203.0.113.10","proxied":true}'
```

- **Give the whole name**, such as `www.example.com`, and not only `www` or `@`.
- If the record is there, it changes nothing, and `changed` is false. It knows that Cloudflare can write a value in
  another way: names in small letters, a short IPv6 address, or a TXT in quotes.
- If the name has no record that is in the way, it makes one.
- **It never replaces another record by itself.** If the name has one of the same type, or one that Cloudflare does
  not allow beside it, it changes nothing. The error `CloudflareConflict` has these records with their ids. Then
  choose:
  - `"replaces": "<id>"` changes this record. Only what you give changes, and the rest stays as it is. `before` has the
    record as it was.
  - `"beside": true` adds one more of the same type, for example a second `MX`.
- It can make `A`, `AAAA`, `CNAME`, `MX`, `TXT`, `NS` and `PTR`. An `SRV` or a `CAA` has more parts, and is not possible yet.

## Delete a record

```sh
suco run delete-cloudflare-dns-record --input '{"zone":"example.com","recordId":"023e105f4ecef8ad9ca31a8372d0c353"}'
```

`before` in the answer is the record as it was, so that you can make it again. If somebody changed it at the same
moment, Cloudflare deletes it all the same.

## Forget addresses in the cache

```sh
suco run purge-cloudflare-cache --input '{"zone":"example.com","urls":["https://example.com/index.html"]}'
```

All addresses must be in the domain. Cloudflare only says that it will do it, so the answer has them in `requested`.

## Errors

After `RequestFailed`, nothing has changed. After `RequestUncertain`, nobody knows that, or Cloudflare has made something
else of the record. So look with `read-cloudflare-dns-records` before you try again.

To use another address than `https://api.cloudflare.com/client/v4`, for example an emulator, set `CLOUDFLARE_API_URL`.
Suco sends your token to that address.
