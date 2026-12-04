# Set up Tailscale Funnel for Quizmaster

The Compose sidecar registers a machine named `quizmaster-mcp` and forwards public HTTPS requests to Quizmaster on port 8787. Run the commands below from the repository root. If you already run Releaser on this tailnet, the DNS and HTTPS settings may already be enabled.

## 1. Get the tailnet DNS name

Open **DNS** in the Tailscale admin console. Enable **MagicDNS** if needed. Under **HTTPS Certificates**, choose **Enable HTTPS** and acknowledge the certificate transparency notice. Copy the tailnet DNS name shown on this page, including `.ts.net`. You’ll use it in step 4. [DNS console](https://login.tailscale.com/admin/dns) · [HTTPS setup](https://tailscale.com/docs/how-to/set-up-https-certificates)

## 2. Allow this machine to publish a Funnel

Open **Access controls** and inspect the policy’s `nodeAttrs` entries. If an existing `funnel` entry already covers the identity you’ll use for Quizmaster, keep that policy and continue. For example, an `autogroup:member` Funnel rule covers a member’s untagged machine. A tagged machine needs a matching target. [Access controls console](https://login.tailscale.com/admin/acls) · [Funnel policy](https://tailscale.com/docs/features/tailscale-funnel)

To grant permission specifically to Quizmaster, use the policy’s JSON editor. Add the following entries to the existing `tagOwners` object and `nodeAttrs` array, creating those sections if absent. Preserve the other entries and save the policy. Select the same tag when generating the key in step 3.

```json
{
  "tagOwners": {
    "tag:quizmaster": ["autogroup:admin"]
  },
  "nodeAttrs": [
    { "target": ["tag:quizmaster"], "attr": ["funnel"] }
  ]
}
```

## 3. Generate the enrollment key

Open **Settings → Keys** and select **Generate auth key**. Enter `quizmaster-mcp` as the description. Leave **Reusable** and **Ephemeral** off. If you granted Funnel to a tag, enable **Tags** and select that tag. Generate the key and copy its full value into `TS_AUTHKEY` in step 4. The sidecar stores its enrolled identity in the Compose volume for future restarts. [Keys console](https://login.tailscale.com/admin/settings/keys) · [Auth key settings](https://tailscale.com/docs/features/access-control/auth-keys)

## 4. Fill in the local .env

Open the existing `.env` beside `compose.yaml`. On a fresh checkout, create it with `cp .env.example .env`. Keep the real values in this gitignored file.

```dotenv
TS_AUTHKEY=<paste the auth key from step 3>
TS_HOSTNAME=quizmaster-mcp
MCP_PUBLIC_HOST=quizmaster-mcp.example-tailnet.ts.net
MCP_BEARER_TOKEN=
QUIZ_DEV_ORIGIN=https://${MCP_PUBLIC_HOST}
```

- **TS_AUTHKEY** enrolls the sidecar. Replace the entire placeholder, including angle brackets.
- **TS_HOSTNAME** is the short machine name you choose for the sidecar. Use `quizmaster-mcp` for this service.
- **MCP_PUBLIC_HOST** combines that short name, a dot, and the tailnet DNS name from step 1. Enter only the hostname.
- **MCP_BEARER_TOKEN** controls access to Quizmaster. Leave it empty for anonymous public access. For authentication, generate a separate secret locally, put it here, and configure your MCP client to send `Authorization: Bearer <secret>`.
- **QUIZ_DEV_ORIGIN** can stay exactly as shown. Compose expands it to the HTTPS origin used to load the widget assets.

## 5. Start and verify

Run `./scripts/dev.sh` and leave it running. Open **Machines**, find `quizmaster-mcp`, and approve it if your tailnet requires device approval. In a second terminal, inspect the sidecar’s Funnel configuration. [Machines console](https://login.tailscale.com/admin/machines)

```sh
docker compose -f compose.yaml -f docker-compose.dev.yaml exec tailscale tailscale funnel status
```

Look for a public HTTPS URL on port 443 with a proxy to `http://127.0.0.1:8787`. If Tailscale assigned a different hostname, copy the reported hostname into `MCP_PUBLIC_HOST`, press Ctrl+C in the first terminal, and rerun `./scripts/dev.sh`. Public DNS can take up to ten minutes to propagate. [Funnel troubleshooting](https://tailscale.com/docs/features/tailscale-funnel)

Append `/mcp` to the HTTPS origin and connect with a Streamable HTTP MCP client. List tools and confirm `create_quiz` appears. A `401` means Quizmaster requires the bearer token configured in step 4.

To take the Funnel offline while keeping Quizmaster available locally, stop the sidecar from the second terminal:

```sh
docker compose -f compose.yaml -f docker-compose.dev.yaml stop tailscale
```
