# ArugoBot

Codeforces challenges for Discord, running on **Cloudflare Workers** instead of
an always-connected Python process. Your computer can be turned off.

This is a TypeScript fork of [eggag32/ArugoBot](https://github.com/eggag32/ArugoBot).
It keeps the original rating formula and core commands, using slash commands,
buttons, a persistent D1 database, and short scheduled jobs.

## Commands

| Command | What it does |
| --- | --- |
| `/register handle` | Verify ownership of your Codeforces handle with a compilation-error submission |
| `/challenge problem minutes [opponent1 … opponent4]` | Challenge yourself and up to four friends; use a problem ID like `1000A` or a rating like `1500` |
| `/virtual-participation` | Choose a past Codeforces round you haven't tried. Only your Arugo rating changes. |
| `/suggest rating [opponent1 … opponent4]` | Suggest up to ten problems none of the participants have solved |
| `/rating [user]` | Display a PNG rating graph |
| `/history [user] [page]` | Browse challenges, virtual round scores, and rating changes |
| `/leaderboard [page]` | View this server's rankings |
| `/unlink` | Confirm removal of your handle, rating, and history in this server |
| `/ping`, `/help` | Check the bot and show help |

Selecting a problem by rating with `/suggest` or `/challenge` uses contest dates
to favor the newest eligible contest. A Gaussian-shaped weight peaks there with
a 1.5-year standard deviation. Older eligible problems still have a nonzero
chance.
Problem titles and linked Codeforces statements are requested in English.
Problems without English titles and problems from Div. 3 or Div. 4 contests are
omitted from the catalog.

New users start at **1500**. Challenges last **40, 60, 80, 100, or 120 minutes**.
Everyone has 30 seconds to confirm with the **Ready** button. Players can give
up, check their result, or cancel without a rating change during a verified
Codeforces outage.

Results normally update within about a minute, plus queue/network delay. The
actual Codeforces submission timestamp determines whether a solve was on time.
Pending judgements get up to five minutes of grace; a result that cannot be
verified is voided rather than treated as a loss.

## Virtual participation

1. Run `/virtual-participation` after linking your handle. Everyone in the
   channel can see the recommendations, but only you can pick a round.
   The bot suggests up to three rounds, favoring recent contests with a problem
   near your Arugo rating. It skips any round you've submitted to on Codeforces,
   even if you solved nothing. It also skips rounds you've played here or
   that include a problem you've tried in a rated challenge on this server.
   Older accounts may need a one-time import of their submission history.
2. **Pick** a round. ArugoBot posts a confirmation in the channel. You have
   ten minutes to press **Start round** or **Cancel**. The bot checks your
   handle again before starting the original contest clock. Only you can
   control it, and you cannot overlap a round with another challenge here.
3. Submit on Codeforces with your linked handle. **ArugoBot runs its own
   virtual round**; the public Codeforces API cannot register you. Normal
   solo practice submissions count. If you want Codeforces' virtual mode too,
   use the optional registration link and press **Start round** when its clock
   starts. ArugoBot's timer determines which submissions count.
4. The channel message tracks solves and first accepted times. Use **Check
   progress** for a manual check or **Finish early** to score the round now. Otherwise
   the bot checks automatically at the deadline. Only distinct, on-time
   accepted problems count. Pending verdicts get the same five-minute grace
   period as challenges.

Each problem contributes the usual Arugo gain for a solve or loss for a miss,
using your starting rating and the neutral 80-minute formula. The **rounded
average** is applied once, including for a zero-solve round. This changes
your server's Arugo rating, **not** your Codeforces rating. `/history` lists
the round, solved problems, first solve times (minutes:seconds) and rating
change; `/rating` and `/leaderboard` include the result.

## Deploy

This is a one-time setup; your computer does not need to stay on afterward.
You need **Git**, **Node.js 24 or newer** (with npm), a
[Cloudflare account](https://dash.cloudflare.com/sign-up) on the **Workers Free**
plan, and a Discord account that can add a bot to a server. You also need a
Codeforces account to try `/register`. The free services have usage limits
described below.

**No Codeforces API key or token is required.** ArugoBot uses public
[Codeforces API methods](https://codeforces.com/apiHelp); account ownership is
verified by a Codeforces submission, not by sharing credentials.

### 1. Create your Discord bot

1. Open the [Discord Developer Portal](https://discord.com/developers/applications).
   Select **New Application**, name it **ArugoBot**, and create it.
2. On **General Information**, copy the **Application ID** and **Public Key**.
   You will enter both during setup. The Public Key is *not* the Client Secret.
3. On **Bot**, select **Reset Token** to generate a **bot token** and copy it.
   Discord may ask you to confirm your identity. Keep this token private:
   never use your personal Discord user token or commit the bot token to Git.
   If reusing an existing bot, resetting its token also invalidates the
   old token in any running deployment.

You do **not** need to enable Message Content or other privileged Gateway
intents. This version receives slash commands over HTTP.

### 2. Install ArugoBot

Install [Node.js 24+](https://nodejs.org/en/download) and
[Git](https://git-scm.com/downloads) if necessary. Check the Node version,
then clone the fork:

```bash
node --version
git clone https://github.com/jma02/ArugoBot.git
cd ArugoBot
npm ci
```

`node --version` should print `v24` or higher. Run the following commands
from the `ArugoBot` directory.

### 3. Deploy to Cloudflare

```bash
npm run setup
```

Follow the prompts:

1. Wrangler opens your browser for Cloudflare login. Authorize it for the
   account where you want to host ArugoBot.
2. Enter the Discord **Application ID**, **Public Key**, and **bot token** from
   step 1 when prompted. The token prompt hides what you type.
3. If this is your first Worker, choose an available `workers.dev` subdomain
   and confirm it. Keep the Worker URL printed by Wrangler, for example
   `https://arugobot.your-subdomain.workers.dev`.

Setup creates or reuses the D1 database and job queue, applies migrations,
deploys the Worker, uploads the problem catalog, stores the Discord values as
Cloudflare secrets, and registers the slash commands. You do not need a
`.dev.vars` file for this step; that file is only for local development or
manual command registration. **Do not paste your bot token into chat or GitHub.**

If your Cloudflare login has multiple accounts, set `CLOUDFLARE_ACCOUNT_ID`
to the account you want *before* running setup. The script checks whether the
configured D1 database belongs to that account and updates `wrangler.jsonc`
with your own database ID if needed. This ID is not a secret; the bot token
and Cloudflare login credentials are never written to the repository.

### 4. Connect Discord to the Worker

Open **General Information** for *your* Discord application. Paste your
Worker URL with `/interactions` appended into **Interactions Endpoint URL**,
then save it. For example, if you chose `your-subdomain`:

```text
https://arugobot.your-subdomain.workers.dev/interactions
```

Replace `your-subdomain` with the one Wrangler printed. Do not paste the
example unchanged or omit `/interactions`. Discord sends a signed test request
when you save; if it rejects the URL, check the URL, Public Key, and deployed
Worker. Opening your Worker URL with `/healthz` in a browser should show
`"status":"ok"`, but `/ping` in Discord is the actual bot test.

### 5. Invite and test the bot

1. Open the **invite link printed by setup**. Choose a server where you can
   manage bots. Use your new bot's link, not the original author's bot invite.
2. Let ArugoBot **View Channels**, **Send Messages**, **Embed Links**, and
   **Attach Files** in the channel where you will use it. If using threads,
   also allow **Send Messages in Threads**.
3. In that channel, run `/ping` (expect `Pong!`) and `/help`. Global commands
   may take a little time to appear after registration.
4. Run `/register` and enter *your* Codeforces handle. ArugoBot posts a
   problem link and gives you **60 seconds** to submit a compilation error.
   Log in to the same Codeforces handle, open that exact problem, choose
   **GNU C++17 or C++20**, and submit:

   ```cpp
   #error ArugoBot verification
   ```

   Once Codeforces shows **Compilation error**, press **Check submission** on
   the Discord message. The error is intentional: it proves you control the
   handle. If you miss the window, run `/register` again. If it still links to
   the old attempt, press **Check submission** once to close that attempt,
   then retry `/register`.
5. Try `/rating` to see your starting rating and graph, or `/suggest` with a
   rating such as `1500`. Once everyone has linked a handle, try `/challenge`
   with a problem rating like `1500` and a duration like `40` minutes.
   All participants must press **Ready** within 30 seconds.

Large Codeforces histories can take a few minutes to import before suggestions
and challenges are ready. The bot may appear **offline in the member list**:
it does not keep a Gateway connection open, but its slash commands and buttons
still work.

### Manual deployment

For existing Cloudflare projects, the equivalent steps are:

```bash
npx wrangler login
npx wrangler d1 create arugobot --update-config=false
```

Put the returned database ID into the `DB` binding in `wrangler.jsonc`, then:

```bash
npx wrangler queues create arugobot-jobs
npm run db:remote
npm run deploy
npx wrangler secret put DISCORD_APPLICATION_ID
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_BOT_TOKEN
```

To register commands, copy `.dev.vars.example` to `.dev.vars`, fill in the
Discord values locally, and run:

```bash
npm run register:commands
```

Set `DISCORD_GUILD_ID` in that file to register in one test server instead of
globally. The script replaces this application's commands in the selected scope.
Use a separate Discord application for development if you already run ArugoBot
in production.

For an existing installation, apply migrations and deploy the Worker before
running `npm run register:commands` to add `/virtual-participation`. Automatic
Worker deployments do not update Discord's command list.

### Automatic deployments

On each push to `main`, GitHub Actions runs the type checks, tests, and build.
Only if they pass does it apply any pending D1 migrations and deploy the Worker.
Pull requests run checks but never deploy. To enable deployment, open
[Cloudflare Account API tokens](https://dash.cloudflare.com/?to=/:account/api-tokens),
select **Create Token**, choose **Edit Cloudflare Workers**, and add **D1: Edit**
and **Queues: Edit** permissions for the account hosting ArugoBot. Then add
these **repository secrets** under
**Settings -> Secrets and variables -> Actions** on your GitHub fork:

- `CLOUDFLARE_API_TOKEN`: the Cloudflare API token (not the Discord bot token).
- `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account hosting the Worker.

The account ID is not sensitive, but the API token must stay out of Git and chat.
The Discord values remain in Cloudflare Worker secrets; GitHub does not need
them. Until both GitHub secrets are set, the deploy job fails with an actionable
error rather than reporting a successful deployment. The scheduled catalog
refresh uses the same credentials and checks its changes before deploying.

## How it runs without an always-on bot

```text
Discord /command or button
          │
          ▼
    Signed HTTP request ──► Worker ──► D1 state + Discord response
                                      ▲
One-minute scheduled trigger ──► Queue ┘
                                │
                                └─► Codeforces check ──► Discord message update
```

- HTTP interactions are signature-checked and acknowledged before Codeforces
  work starts, within Discord's three-second acknowledgement window.
- Challenge confirmations, deadlines, pagination cursors, pending verifications,
  and ratings are saved in D1. They do not depend on an open request or timer.
- Cron finds due work; Queues gives each check its own short invocation.
  A single queue consumer and a shared API budget space Codeforces requests at
  least 2.1 seconds apart.
- Database transactions prevent duplicate ratings from simultaneous clicks,
  repeated HTTP requests, or queue redelivery.
- Long-lived challenge messages use the bot's REST API credentials. They do not
  depend on interaction tokens, which expire after 15 minutes.
- Rating graphs are rendered as small PNGs without native graphics libraries
  or an external chart service.

Initial Codeforces history imports run in pages of 200 submissions. A large
account may need a few minutes before suggestions and challenges are ready.
Incremental refreshes reuse that history and revisit submissions still being
judged. No proxy service is required.

### Free-plan limits

This configuration uses services available on the Workers Free plan:

| Resource | Current free allowance |
| --- | --- |
| Workers | 100,000 requests/day; 10 ms CPU per invocation |
| D1 | 5 million rows read/day; 100,000 rows written/day; 5 GB total storage |
| Queues | 10,000 operations/day; usually three operations per delivered job |
| Static assets | Bundled problem catalog, served separately from Worker compute |

A two-hour challenge with five players uses roughly 600 periodic result checks,
or about 1,800 queue operations before retries, verification, and history imports.
Idle scheduled checks do not enqueue jobs.

These are account-wide limits, not a guarantee of unlimited free hosting.
Busy servers, very large histories, frequent graph generation, and API failures
can increase usage. On the Free plan, exhausted quotas interrupt work; watch
Cloudflare's usage and CPU metrics before relying on it for competitions. Do
not enable a paid plan unless you intend to accept usage charges.

The implementation keeps the large Codeforces problem-set download out of Worker
invocations, bounds history pages, limits queued batches to one job, and retains
unfinished work in D1 for recovery. Local tests do not establish production CPU
usage or connectivity from Cloudflare to Codeforces.

References: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/),
[Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/).

## Refreshing the problem catalog

The checked-in catalog contains rated, non-special Codeforces problems outside
Div. 3 and Div. 4 contests, split into small files by rating. The same refresh
builds a compact list of finished one- to three-hour virtual rounds with full
rated lineups. Parallel contests are skipped because Codeforces can list shared
problems under only one division. Running rounds keep their original lineup
and duration across refreshes. To fetch new problems and rounds:

```bash
npm run refresh:problems
npm run deploy
```

The **Refresh Codeforces problems** GitHub workflow refreshes the catalog daily
and commits changes to the fork. Enable Actions on your fork if GitHub has
disabled inherited workflows. Without the GitHub secrets described under
**Automatic deployments**, the workflow updates the repository only. Commits
made by the workflow do not trigger the push workflow, so it deploys catalog
updates itself when credentials are available.

## Development and verification

```bash
npm ci
npm run db:local
cp .dev.vars.example .dev.vars
# Fill in the local Discord values when testing with a real Discord application.
npm run dev
```

Local development uses local D1 and queue bindings. Discord needs a public HTTPS
Interactions Endpoint; use a separate development deployment/application when
testing commands through Discord. An unsigned curl request to `/interactions`
must return `401`.

```bash
npm run typecheck
npm test
npm run build
```

Tests run in Cloudflare's local Workers runtime with real D1/SQLite behavior and
mocked outbound APIs. They cover signature verification, replay rejection,
acknowledgements, duplicate deliveries, account ownership, rating races,
deadlines, pending judgements, Codeforces pagination/rate limits, queue recovery,
server isolation, and PNG output. GitHub Actions runs the same checks.

### Operations

```bash
npx wrangler tail
npx wrangler d1 export DB --remote --output arugobot-backup.sql
```

Keep database backups private: they contain Discord IDs and Codeforces handles.
Pushing to `main` automatically applies pending migrations and deploys if the
GitHub secrets are configured. For manual updates, apply pending migrations with
`npm run db:remote`, then run `npm run deploy`. Queued and active challenges are
stored outside the Worker and survive routine code deployments.

If `/ping` works but Codeforces operations fail, inspect the Worker logs. A
Codeforces outage, rate limit, or restriction on the hosting provider's IPs
needs to be resolved independently of the Discord connection.

If commands never appear, check command registration, the chosen global/test
server scope, the bot installation, and channel permissions. If commands time
out immediately, verify the endpoint URL and Discord Public Key. A deleted
challenge message is not recreated automatically; its existing participants'
results can still be recorded and viewed with `/history`.

## Compatibility and attribution

- Prefix commands and reaction controls are replaced with slash commands and buttons.
- Rating graphs show the most recent 200 rated results; `/history` retains the full history.
- There are no background chat readers, Gateway presence updates, or member-list caches.
- This version starts with a new D1 database. Existing Python SQLite data is not
  imported automatically.
- The legacy Python implementation based on the original and its deployment notes
  are in [`legacy/python`](legacy/python/).

Original ArugoBot: **eggag32**. Original Arugo idea: **phattd15 / polarity-ac**.
Distributed under the original [MIT license](LICENSE).
