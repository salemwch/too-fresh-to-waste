# Access-token keys: moving the web edge off JWT_SECRET (audit F-07)

**Why.** The web middleware verifies access tokens at the edge. With HS256 it
needs `JWT_SECRET`, the key that _signs_ access tokens, so anyone who can read
Vercel's environment can mint a token for any user, admins included. With an
ES256 key pair, only the backend holds the private key; Vercel holds the public
key, which can verify but never sign.

**What the code does**
(`apps/food-waste-backend/src/auth/utils/access-token-keys.ts`,
`apps/web/src/middleware.ts`):

| Where | Setting                                   | Accepts                               |
| ----- | ----------------------------------------- | ------------------------------------- |
| API   | no key pair                               | issues and accepts HS256 (today)      |
| API   | key pair                                  | issues ES256; accepts ES256 only      |
| API   | key pair + `JWT_ACCEPT_LEGACY_HS256=true` | issues ES256; accepts ES256 and HS256 |
| Web   | `JWT_SECRET` only                         | HS256 (today)                         |
| Web   | `JWT_ACCESS_PUBLIC_KEY` + `JWT_SECRET`    | ES256 and HS256, each by its own key  |
| Web   | `JWT_ACCESS_PUBLIC_KEY` only (the goal)   | ES256 only                            |

Every check takes the key for the algorithm the token's header names, with only
that algorithm allowed, so an HS256 token is never checked against the public
key. A bad key pair stops the API at boot. A broken public key at the edge fails
closed and is logged.

If the edge ever rejects a token the API just issued (keys out of step), the
middleware tries one silent refresh, then sends the user to log in rather than
refreshing in a loop, and logs `A freshly refreshed access token was rejected`.

## Rollout (owner, about 30 minutes)

The order matters: the edge learns the new key **before** the API starts using
it, and gives up the old secret only **after**.

1. **Generate the pair** on your machine. Nothing is written to disk; copy the
   two lines straight into the dashboards and close the terminal.

   ```bash
   node -e "const {generateKeyPairSync}=require('crypto');const k=generateKeyPairSync('ec',{namedCurve:'P-256',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});console.log('JWT_ACCESS_PRIVATE_KEY='+JSON.stringify(k.privateKey).slice(1,-1));console.log('JWT_ACCESS_PUBLIC_KEY='+JSON.stringify(k.publicKey).slice(1,-1))"
   ```

   Keep the **private** key in your password manager only.

2. **Vercel (web) first**: add `JWT_ACCESS_PUBLIC_KEY` (Production and Preview).
   **Keep `JWT_SECRET` for now.** Redeploy. The edge now accepts both
   algorithms; nothing changes for users yet.

3. **Render (API)**: add `JWT_ACCESS_PRIVATE_KEY` and `JWT_ACCESS_PUBLIC_KEY`
   (merge; do not replace the other variables). Optionally add
   `JWT_ACCEPT_LEGACY_HS256=true` so sessions started before the deploy are
   accepted without a refresh. Deploy.
   - Check: `/health/liveness` answers 200 with the new `release.commit`.
   - Check: sign in on the web, copy the `__Host-access_token` cookie in the
     browser dev tools and decode its first segment (base64): `"alg":"ES256"`.
   - Without the legacy flag, an older HS256 token is refused once and the app
     refreshes it (refresh tokens keep their own secret); nobody has to sign in
     again.

4. **After 15 minutes** (one `JWT_EXPIRES_IN`, so every HS256 token has
   expired):
   - Vercel: **delete `JWT_SECRET`** from every environment and redeploy. The
     edge now holds nothing that can sign a token. This is when F-07 closes.
   - Render: remove `JWT_ACCEPT_LEGACY_HS256` if you set it, and **rotate
     `JWT_SECRET`** to a new 64-byte random value: it was readable in Vercel. It
     still keys the MFA step token and CSRF tokens; rotating ends any MFA step
     in progress (5 minutes) and makes clients fetch a new CSRF token. Cookies
     are signed with `COOKIE_SECRET` (required in production), not `JWT_SECRET`.
     Deploy and repeat the checks in step 3.

## Rollback

- During steps 2-3: unset the `JWT_ACCESS_*` variables on Render first, then
  remove `JWT_ACCESS_PUBLIC_KEY` from Vercel. The edge still has `JWT_SECRET`,
  so it accepts the API's HS256 tokens throughout.
- After step 4: the old `JWT_SECRET` is gone by design; roll forward.

## Rotating the key pair later

The edge and the API each accept one public key, so a new pair cannot be
introduced without a gap the way the first one was. Until multi-key support is
added (tokens already carry `kid`, the first 16 hex of the public key's
SHA-256), rotate through the HS256 bridge: set the same fresh `JWT_SECRET` on
Render and on Vercel and remove the key pair from Render (the API then issues
HS256, which the edge accepts with that secret), then repeat steps 2 to 4 with
the new pair.
