# Lookout · Proactive agent triage

Several agents can spot trouble at once. Lookout gives you one place to decide what deserves attention. It reads reports from a local file, flags urgent work and stalled tasks, and shows the reason for every finding it holds back. You can raise any of those findings, rate it, or review a suggested reply.

This is a small, independent implementation of the [OpenBot Chief of Staff workflow](https://github.com/CopilotKit/OpenBot/blob/358da01426a652744d6befd79bc988e054fc9b2f/docs/proactivity.md). It uses explicit rules and reply templates. All input comes from local snapshots. **Approving a draft only saves a decision on this machine.** There is no delivery code, external account, model API, or action executor.

## Try it

Use Node.js 22 or later. All dependencies ship with Node.

```sh
node --test
node server.mjs
```

Open [127.0.0.1:8918](http://127.0.0.1:8918/). The first run starts with six synthetic findings from three monitors or agents and a calendar.

1. Compare the urgent checkout report with the stalled warehouse import in **Now**.
2. Open **Held back**. Mark the data checks **Useful** and select **Raise to Now**.
3. Review the suggested reply and choose **Approve draft locally**. Find the draft under **Approved**.
4. Open **Activity** to see the original reason, your feedback, the promotion and the approval. Restart the server to confirm that the decision persists.

The server binds only to IPv4 loopback. Ctrl+C stops it. To try a fresh workspace without disturbing previous decisions, use a new filename such as `node server.mjs --state .state/second.json --port 8919`. Run one process per state file.

## Read reports from your own tools

Save a UTF-8 JSON array as `reports.json` in the project directory. Each source supplies a title, evidence and a proposed next step. For example, a read-only export of a build monitor might look like this.

```json
[
  {
    "id": "build-542",
    "source": "Build monitor",
    "kind": "update",
    "topic": "integration tests",
    "title": "Two tests needed a retry",
    "detail": "The search tests passed on the second attempt. Other checks passed immediately.",
    "step": "Compare the first attempt's timing with the passing run.",
    "at": "2026-03-02T08:25:00Z"
  }
]
```

```sh
node server.mjs --input reports.json --state .state/builds.json
```

Keep this file as a cumulative list of facts. Give every new report a unique, stable ID. Append a second record with the same source and topic, a new ID and kind `routine` after rating the first **Useful**. Select **Check now**. The new routine report should appear under **Today**.

- All fields are required single-line strings. The ID, source and topic each allow 128 characters, title 240, detail 2,000 and step 1,000. Use UTC timestamps ending in `Z`. Future reports wait until their timestamp.
- Lookout reads the file every ten seconds while running. It leaves the file untouched. A duplicate ID in the same input, a change to a previously recorded fact, or a malformed file pauses intake and displays a warning. Correct the file to resume.
- The first check gathers current reports. Later checks run every four hours at 00, 04, 08, 12, 16 and 20 UTC. The weekday 08 UTC check is the morning brief. The browser shows local times and refreshes every five seconds.
- An urgent report or a task reaching one hour wakes the review early and collects any pending reports. **Check now** does the same on demand. A wake between scheduled checks preserves the next scheduled time.
- An observed task stays open until its draft is approved locally. Use `at` for the time progress stopped. Omitting a report on later reads does not close it. This example models individual observations without a live task tracker.
- Review files contain the original text and audit history in plain JSON. Use a trusted local directory and non-sensitive inputs. The sample defaults to `.state/demo.json` and custom input defaults to `.state/local.json`. Each state file is bound to one source path.

## How decisions work

```mermaid
flowchart TD
    A["Clock, urgent event, stall or manual check"] --> B["Read local reports"]
    B --> C["Validate and deduplicate"]
    C --> D["Apply priority rules and votes"]
    D --> N["Now"]
    D --> T["Today"]
    D --> H["Held back with reason"]
    H -->|Raise| N
    T --> R["Review suggested reply"]
    N --> R
    R -->|Approve| L["Local decision log"]
    D --> L
    L -->|Earlier votes| D
```

| Report kind | Default queue | How it changes |
| --- | --- | --- |
| `urgent` | Now | Feedback cannot suppress it. |
| `task` | Held back | Moves to Now after 60 minutes unless already raised or approved. |
| `approval` | Today | Remains visible regardless of ratings. |
| `update` | Today | A negative score moves future updates to Held back. |
| `routine` | Held back | A positive score moves future routine reports to Today. |

The score sums one vote per earlier finding with the exact same source and topic. **Useful** adds one and **Not useful** subtracts one. Changing your vote replaces it. Ties use the defaults. The activity log preserves the reasoning at the time of each decision.

## Code map

| File | Responsibility |
| --- | --- |
| `engine.mjs` | Validates facts, calculates wake times, classifies reports, drafts replies and applies audited decisions. |
| `server.mjs` | Reads snapshots, polls the engine, saves state by atomic rename and serves the loopback dashboard and JSON routes. |
| `sample.json` | Supplies six synthetic records with ages relative to the first sample run. |
| `index.html` | Defines the queues, review pane and activity dialog. |
| `app.js` | Renders text safely, refreshes the view and sends decisions to the local server. |
| `style.css` | Arranges the two-pane desktop view and stacked mobile layout. |
| `lookout.svg` | Draws the landscape in the brief header. |
| `engine.test.mjs` | Tests the clock, escalation, feedback, input validation and decision history. |
| `server.test.mjs` | Tests ingestion, persistence, recovery and HTTP permissions with isolated local files. |
| `package.json` | Declares the runtime and start and test commands. |
| `.gitignore` | Keeps review state, local reports, dependencies and generated files out of Git. |

See the [OpenBot repository](https://github.com/CopilotKit/OpenBot) for connected apps, models and agent infrastructure.
