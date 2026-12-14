# Security

## Report a problem

Please do not open a public issue for a security problem. Use [private reporting on GitHub](https://github.com/tollvex/tollvex/security/advisories/new).

Tell us what you found, how to repeat it and what someone could do with it. Please do not read, change or delete other people's data, and do not test with heavy traffic. The service runs on free quotas that everyone shares.

## What we care about most

- Reading or using another account's key, usage or listings
- Getting around the limits in a way that uses up the shared quotas
- Making the server fetch an address on a private network (`web.read` and seller endpoints)
- Leaking an upstream key in a result, an error or a log
- Forging the signature that seller endpoints check

## If your key leaks

Delete it in your [dashboard](https://tollvex.com/dashboard) and make a new one. Keys are stored as hashes, so nobody can look yours up for you. You can also give each agent its own key with a smaller daily limit and only the tools it needs.

## Versions

Only the live site and the latest commit on `main` get fixes.
