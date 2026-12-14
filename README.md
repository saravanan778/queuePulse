# QueuePulse

QueuePulse manages outpatient check-in, waiting queues, room calls and visit completion. Reception staff issue printable QR token slips. Patient tracking and a public waiting-room board refresh automatically. The public board shows token numbers and room names.

## Run locally

1. Install Node.js 22.12 or newer and provide a running MongoDB instance. Use a dedicated database for QueuePulse.
2. From this directory in PowerShell, run:

   ```powershell
   npm install
   Copy-Item .env.example .env
   ```

3. Set `MONGODB_URI`, a random `JWT_SECRET` of at least 32 characters and an `ADMIN_PASSWORD` of at least 12 characters in `.env`. Replace the sample values. The URI should name the QueuePulse database. The default service time zone is Asia/Kolkata.
4. Run `npm run server` in one terminal and `npm run dev` in another. Open http://localhost:5173. Vite proxies API requests to port 3000 during development.
5. Sign in as `admin` using the password configured for the first server startup. The server seeds General Outpatient and two rooms. Use **Staff** to create a receptionist and a room operator. Assign the operator to General Outpatient.

For a single server, run `npm run build` and then `npm start`. Open http://localhost:3000. For phone QR testing, run `npm run dev -- --host 0.0.0.0` and open the app using the computer's reachable LAN address before generating the slip.

## Screens

| Route | Workflow |
| --- | --- |
| /staff/reception | Check in, print a token, look up today's tokens, cancel a waiting token |
| /staff/rooms | Select a room, call next, recall, start service, complete, mark no-show, transfer a waiting ticket |
| /track/:trackingKey | Check queue position and room, including after transfer |
| /display/:departmentId | Show current calls and waiting count on a public board |
| /admin/departments, /admin/rooms, /admin/staff | Configure departments, room availability and personnel |
| /admin/reports, /admin/activity | Daily summary with CSV export and recent activity |

## Architecture

React and Vite render the staff and public views. Express exposes JSON endpoints and validates roles and queue transitions. MongoDB stores departments, rooms, staff, sequences and tickets. An atomic update selects the oldest waiting ticket by queue-entry time and moves it to a room. A unique sparse index prevents two active tickets from occupying the same room. A transfer updates the existing ticket, assigns a destination token and appends history in the same update. The tracking key is stable.

The reporting date and department refer to the ticket's current assignment. Transfer history is retained in its activity events. Incomplete visits do not contribute a service duration. Waiting-room boards list called tokens until service starts. Waiting tickets remain queued across midnight, while token numbers restart per department and service date.

## Verification before submission

- Sign in separately as admin, receptionist and operator and check their permitted actions.
- Issue two tokens. Scan a slip, call the first token, recall it, start service and complete it. Check the patient page, display, activity and report.
- Mark a called token as no-show and cancel a separate waiting token. Try a status jump and confirm that the server rejects it.
- Create a second department and transfer a waiting token. Open the original tracking URL and check its new department and token.
- Attempt simultaneous calls from two rooms, then from the same room. Check the stored active tickets.
- Capture screenshots for the README, record any remaining limitations and push the source and lockfile to a public GitHub repository. Keep the environment file private.

## Code0 work pending

See [CODE0_TASKS.md](CODE0_TASKS.md). Record each task only after using Code0 and reviewing the result yourself. The repository is a hiring assessment project. Use fictitious workflows and data when testing it.
