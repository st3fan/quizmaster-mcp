# Publish Quizmaster with Cloudflare Tunnel

Use a named tunnel to give your MCP client a stable address such as `https://quizmaster.example.com/mcp`. You need a domain on Cloudflare and permission to create a tunnel and publish a hostname. The `cloudflared` sidecar connects outbound. Cloudflare handles public HTTPS and forwards traffic to Quizmaster over the Compose network. [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/)

## 1. Create a tunnel and public hostname

1. In the Cloudflare dashboard, select your account and open **Networking → Tunnels → Create Tunnel**. Name the tunnel `quizmaster-mcp`.
2. In the connector installation instructions, select **Docker**. Copy the token following `--token` in the generated command. Compose runs the connector for you.
3. Open the tunnel’s **Routes → Add route → Published application**. Choose an unused subdomain such as `quizmaster` and select your domain.
4. Set the service URL to **`http://quizmaster:8787`**. If the form splits the fields, choose **HTTP** and enter **`quizmaster:8787`**. Leave the path empty so both `/mcp` and `/dev/` reach the app. Save the route. Cloudflare creates its DNS record. [Tunnel routing](https://developers.cloudflare.com/tunnel/concepts/routing/)

## 2. Configure the checkout

For a fresh checkout, run `cp .env.example .env`. For an existing installation, save a private copy of the current `.env` for rollback. Before switching an existing live installation, stop its sidecar from the previous checkout with `docker compose -f compose.yaml -f docker-compose.dev.yaml stop tailscale`. Removing the old overlay from Git alone leaves its running container active.

Edit the local `.env` beside `compose.yaml`:

```dotenv
TUNNEL_TOKEN=<paste the Docker connector token here>
MCP_PUBLIC_HOST=quizmaster.example.com
MCP_BEARER_TOKEN=
QUIZ_DEV_ORIGIN=https://${MCP_PUBLIC_HOST}
```

Cloudflare routes requests by hostname. Set `MCP_PUBLIC_HOST` to the hostname from step 1 for the public preview check and widget asset URLs. Only the connector receives `TUNNEL_TOKEN`. The separate `MCP_BEARER_TOKEN` controls access to Quizmaster. An empty value makes the MCP tools public. To require authentication, keep or set a secret here and configure your client to send it as a bearer token. Compose expands the last line for development widget assets.

## 3. Start and verify

Run `./scripts/dev.sh` from the repository root and leave it running. Look for a registered tunnel connection in the logs and a healthy connector in the dashboard. To check that the HTTP server is reachable, run these commands in a second terminal, substituting your published hostname. Both should return `ok` with HTTP 200. The health check requires no MCP bearer token.

```sh
curl --fail --show-error http://127.0.0.1:8787/healthz
curl --fail --show-error https://quizmaster.example.com/healthz
```

Then verify MCP and the widget:

```sh
docker compose exec -T quizmaster node --input-type=module - --public < scripts/check-preview.mjs
```

This checks MCP discovery and reads the widget through public HTTPS. With the development origin configured as above, it also checks the JavaScript and CSS. Connect your MCP client to `https://quizmaster.example.com/mcp`, substituting your hostname. Create a one-question quiz to verify rendering.

If Cloudflare returns **502**, check the route’s service name and port. Inside the connector, `localhost` refers to the connector itself. For **403**, check the front proxy’s access policies and whether the MCP client sent a browser `Origin` header. For **401**, check the MCP bearer token. If the connector stays offline, check its logs and outbound access on port 7844. [Cloudflare setup and network requirements](https://developers.cloudflare.com/tunnel/get-started/)

## 4. Stop or roll back

Stop public access while keeping the local app and database running:

```sh
docker compose -f compose.yaml -f docker-compose.dev.yaml stop cloudflared
```

To switch back, stop the Cloudflare connector, check out the previous revision, restore your private `.env`, and run that revision’s `./scripts/dev.sh`. Keep the Compose project name and its named volumes so the quizzes and previous connector identity remain available. If you retire the experiment, remove its published route, the corresponding DNS record if it remains, and its tunnel from the dashboard.
