# NammaKural (நம்ம குரல்)
Independent, non-commercial civic-tech app. Not an official government application.

## Free setup (no credit card)
The app runs on a free web host (Render) and keeps ALL data (accounts, reports, comments, photos) in a free Turso database,
so nothing is lost when the free host goes to sleep.

1. **Turso** (turso.tech): sign up, create a database called `nammakural`. Copy its **Database URL** (starts with `libsql://`)
   and create an **Auth Token** for it.
2. **GitHub**: create a repository and upload everything in this folder (keep the `public` folder).
3. **Render** (render.com): New > Web Service > your repository.
   Language Node, Build Command `npm install`, Start Command `npm start`, Instance type **Free**.
4. Add Environment Variables:
   - `TURSO_DATABASE_URL` = the libsql:// URL from Turso
   - `TURSO_AUTH_TOKEN` = the token from Turso
   - `ADMIN_EMAILS` = your email (lets you change a report's status)
   - `NODE_VERSION` = 22
   - optional `SEED_SAMPLES` = 0 to start without the 6 sample reports
5. Create the service, wait until it says Live, open your `onrender.com` link, sign up with your admin email.

Free-plan behaviour: Render puts a free app to sleep after about 15 minutes without visitors; the next visitor waits roughly a
minute while it wakes up. No data is lost.

## Run on your own computer
    npm install
    npm start        # http://localhost:3000  (uses a local file database in ./data)

## Notes
- Installable on Android (PWA): manifest, icons, service worker. Open the site in Chrome, then menu > Install app.
- Users can edit and delete their own posts; admins (ADMIN_EMAILS) can delete any post and change status.
- Insights tab uses real records only and is cached for 5 minutes.
- Light/dark theme is saved per device.
- One support per person per issue is enforced by a database primary key.
- Passwords are hashed with bcrypt; sessions are signed, httpOnly cookies.
- Photos are resized in the browser (about 1200px) and stored in the database.
- Not included yet: email verification, password reset, moderation tools, AI features.
