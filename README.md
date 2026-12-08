# RR CRM

A collaborative, Attio-style CRM built for cold calling. Import your call list, move leads through
custom pipelines, log every call with notes, and see what your teammates are doing in real time.

Custom CRM made by Rohan Raval.

## Features

- **Import from Excel or CSV.** Drop in an `.xlsx`/`.csv` file. Columns are matched automatically
  (Name, Phone, Website, City, State, Employees, Revenue, Owner, # Calls, Notes, Description…), you can
  map anything else to a custom field, and each value in a "stage" column can be mapped to a pipeline stage.
  Duplicates are detected by phone, website or name, so you can skip them or update them.
- **Custom pipelines.** Start from a cold-calling template (Not Contacted → Attempted → Voicemail Left →
  Gatekeeper → Connected → Follow-up → Meeting Booked / Not Interested) or build your own. You can rename,
  recolor, reorder, add and delete stages. There's a Kanban board with drag and drop plus a table view, and a
  contact can be in several pipelines.
- **Sales funnel.** A funnel tab that follows each company from first call to paying customer: Cold calling →
  Identifying ICP → Call with them → Design partner / pilot → Customer (plus Not a fit), with counts and
  step-to-step conversion. Add your own steps anywhere. Every lead put on another pipeline joins the funnel at
  the first step, and each board card shows (and changes) the lead's funnel step. Cold-call progress moves the
  funnel forward on its own: a Connected / Follow-up column lifts a lead to Identifying ICP, Meeting Booked
  lifts it to Call with them (never backwards, and never out of Customer or Not a fit). Funnel moves don't
  count as calls on the dashboard.
- **Call queue (power dialer).** Pick a pipeline, stages and owner, then work through the list one company at
  a time: click-to-call, see the history, pick an outcome (keys 1–8), write notes, move the stage, set a
  follow-up, then **Save & next**. Logging an outcome suggests the matching stage.
  Two people calling at once never get the same company: starting a list deals you 20 leads at a time
  and holds them for you, so a teammate starting the same list is dealt the next ones. Your list tops
  itself up as you go, and its leads go back to the team when you end it or 15 minutes after the tab closes.
- **Notes and call logs on every contact.** The activity timeline merges notes, calls, stage changes and field
  edits. You can pin, edit and delete notes.
- **To-do list on Home.** Each teammate gets their own list on the home screen (switch to a teammate's or
  everyone's). Type `@` to tag a company, then `@` again to tag a person or role there; `@Carlos (estimator)`
  adds someone new to that company. To-dos are grouped Overdue / Today / Upcoming / No date. Hover a to-do
  to see a small timeline of that company's latest notes, calls and meetings; it stays open while you hover.
  Double-click a to-do to edit it in place; the tagged company shows as a link right in the text, and
  deleting a tagged name from the text drops that tag. Click the time to type a new date and time (the date
  has a calendar). Ctrl+Z (Cmd+Z on a Mac) undoes the last to-do change, even after it saved: an edit, a
  time, a type, a tag, a check-off, a delete or a new to-do, one step at a time. Inside a text box it undoes
  typing as usual. Quick action
  chips (Call back, Email, Call back a person, Send demo) set the to-do's type and fill in the title from the
  tag, like "Call back Carlos"; the type's icon on each row changes it. Scheduling a follow-up while logging a
  call still creates a to-do.
- **Quick search.** A search box at the top of Home (press `/`) finds companies by name, website, city or
  phone, and saved people by name or role ("estimator"). Picking one opens the company.
- **People.** Each company keeps a list of people with their role, phone and email. The lead's own contact
  person shows there too and is saved the first time you tag them.
- **Meetings.** Book a meeting with a company (and the person you're meeting) from Home, the company page or
  the Meetings calendar. Each meeting holds its notes: paste or dictate Wispr Flow or other meeting notes into
  it and they also land on the company's timeline. Mark meetings held, cancelled or no-show. Logging a call as
  Meeting booked asks for the time, length, who and where, and puts the meeting straight onto Upcoming
  meetings, linked to that call (logging the same time twice doesn't add a second meeting).
- **Contacts table.** Search, filters (owner, pipeline, stage, state, last outcome, never called, follow-up
  due, tag), sorting, bulk assign / add to pipeline / tag / delete, and CSV export.
- **Custom fields.** Add text, number, dropdown, date, checkbox, URL, phone and email attributes.
- **Team collaboration.** Invite friends with an invite code. Everyone shares the same workspace, and changes
  show up live on other people's screens (server-sent events).
- **Dashboard.** Calls, conversations, connect rate, meetings booked, a calls-per-day chart, outcome
  breakdown, team leaderboard and a team activity feed. Follow-ups live on the to-do list.

## Tech

- **Server:** Node.js + Express, PostgreSQL (`pg`), cookie-based JWT auth. Migrations run automatically on boot.
- **Client:** React + TypeScript + Vite + Tailwind CSS + TanStack Query. The server serves the built client,
  so the whole app is **one service plus one database**.

## Deploy (Railway, about 5 minutes)

1. Create a new project on [Railway](https://railway.com) → **Deploy from GitHub repo** → pick this repo.
2. In the same project, click **+ New → Database → PostgreSQL**.
3. On the app service, open **Variables**, add a reference variable `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   and set `JWT_SECRET` to a long random string.
4. Under **Settings → Networking**, click **Generate Domain**.
5. Open the URL. The first person to sign up becomes the admin. Go to **Settings → Team** and share the link
   and invite code with your friends.

`railway.json` already sets the build (`npm run build`), the start command and the health check.

Any other host with Node 20+ and Postgres works too (Render, Fly.io, a VPS). There's also a `Dockerfile`.
Set `DATABASE_URL` and run `npm ci && npm run build && npm start`. Managed Postgres providers like Neon or
Supabase work fine; add `?sslmode=require` to the URL or set `PGSSL=require`.

## Connect Claude (MCP)

The app includes an MCP server at `/mcp` so Claude can work your call loop: find a lead, log the call with
detailed notes, move it to the right column, and record action items as tasks. It uses the same code as the
app, so call counts, last outcome, follow-ups, the activity timeline and live updates all behave as if you
did it in the UI.

1. In Railway, add these variables to the app service and redeploy:
   - `MCP_TOKEN`: a long random secret, e.g. the output of `openssl rand -hex 32`. MCP is off until it's set.
   - `MCP_USER_EMAIL` (optional): the CRM user Claude acts as. Defaults to the first admin.
2. In Claude, add a custom connector with the URL `https://<your-app>/mcp/<MCP_TOKEN>`. Clients that can send
   headers can use `https://<your-app>/mcp` with `Authorization: Bearer <MCP_TOKEN>` instead. Treat the URL as
   a password; rotate `MCP_TOKEN` to revoke it.

Tools: `find_leads`, `get_lead`, `list_pipelines`, `create_lead`, `log_call`, `add_note`, `move_lead`,
`add_action_item`, `list_tasks`, `complete_task`, `update_lead`, `search`, `list_people`, `add_person`,
`add_todo`, `update_todo`, `book_meeting`, `list_meetings`, `get_meeting`, `update_meeting`,
`add_meeting_notes`, `list_calls`. Nothing deletes data.

`list_calls` answers questions like "my last 20 calls" or "every call Jo made on Dec 5": filter by who made
them, a day or a date range (Pacific time unless you give another time zone), lead or outcome. It counts only
calls that were logged, and lists cards that were dragged to a new column without a logged call separately.
`add_todo` tags a company and a person (`@` in the app) and takes a `type` (call_back, email,
call_back_person, send_demo); `update_todo` changes the title, time, type or tag. `log_call` with `meeting_at`
books the meeting from the call. `book_meeting` and `list_meetings` work the
calendar, and `add_meeting_notes` saves Wispr Flow or other notes onto a meeting. `create_lead` skips
companies that already exist (same name, phone or website). `move_lead` works on the funnel too; with no
pipeline named it uses the one that has the column you asked for.

## Local development

```bash
docker compose up -d db                 # or use any local Postgres
cp .env.example .env
npm install && npm --prefix client install
npm run dev                             # API on http://localhost:3000
npm run dev:client                      # UI on http://localhost:5173 (proxies /api)
```

Tests (need a throwaway database, which they wipe):

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/rrcrm_test npm test
```

## Project layout

```
server/
  index.js            Express app, static hosting of client/dist
  db.js               Postgres pool + migrations
  auth.js             sign up / sign in / invite codes
  routes/contacts.js  contacts CRUD, filters, bulk actions, import, CSV export
  routes/pipelines.js pipelines, stages, board, entries
  routes/activity.js  calls, notes, tasks, custom fields, team, dashboard, feed
  routes/people.js    people at a company, quick search, the hover timeline digest
  routes/meetings.js  meetings and their notes
  mcp.js              MCP server (Claude connector)
client/src/
  pages/              Dashboard, Contacts, ContactDetail, PipelineBoard, CallQueue, Import, Tasks, Meetings, Calls, Settings
  components/         Layout, CallForm (log-a-call), QuickSearch, TodoList + Mentions (@ tags), HoverTimeline,
                      MeetingModal, shared UI
```
