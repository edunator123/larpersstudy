# On the Hook

A minimal shared goal tracker for a group of friends. One screen: a week
calendar, your list for the day, and your list for the week. Tap a friend's
name to see theirs.

## How it works

- **No accounts.** One private invite link opens the board. Each friend types a
  name once and that phone or laptop remembers them.
- **Day and week goals.** Pick a day on the calendar and add goals for it, or
  add goals for the whole week.
- **Times.** Start a goal with a time, such as `3pm gym` or `14:00 lab`, and it
  is placed at that hour and sorted in order.
- **Friends.** Tap a name to see that person's lists. You can nudge a goal they
  have not finished; they see who nudged them.
- **Live.** Changes show up for everyone within a moment.
- **Other devices.** Tap your name, then "Use on another device", for a personal
  link that signs in as you somewhere else. Do not share that one.

Anyone with the invite link can see the board and join it, so keep the link
inside the group. The first person to join can remove people.

## What is in here

| File | What it is |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The app. Plain HTML, CSS and JavaScript, no build step. |
| `config.js` | The address and public key of the database. |
| `vendor/supabase.js` | The Supabase client library (v2.119.0), included so the app has no outside script dependency. |
| `supabase/schema.sql` | The database tables and the functions the app calls. |

The app is a static site, hosted with GitHub Pages. Data lives in a Supabase
(Postgres) database. The tables are closed to direct access; the app can only
call the functions in `supabase/schema.sql`, and those need a board's invite
code or a member's private token.

## Running your own copy

1. Create a free project at supabase.com and run `supabase/schema.sql` in its
   SQL editor.
2. Put the project's URL and publishable key in `config.js`.
3. Create a board. Run this in the SQL editor and keep the code it returns:

   ```sql
   with c as (select replace(gen_random_uuid()::text, '-', '') as code)
   insert into public.oth_groups (code_hash)
   select public.oth_hash(code) from c
   returning (select code from c) as invite_code;
   ```

4. Host the folder anywhere that serves static files (GitHub Pages: Settings,
   Pages, deploy from the `main` branch).
5. Your invite link is `https://<your-site>/#join=<invite_code>`.
