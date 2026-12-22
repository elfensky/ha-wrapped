# HA Wrapped

HA Wrapped shows what happened in your home in a week, a month, a quarter, a year or a decade. It reads devices that [Home Assistant](https://www.home-assistant.io) already has. Each story has an illustration, a number and a chart with the measured days.

There are six families of stories: room activity, electricity, air, laundry and dishes, doorbell, and pet flap.

Read these limits first:

- It is not a live dashboard, and it controls no device. A recap contains only completed days.
- It is for one owner. It has no login and no user accounts.
- Every person who can open the page has full control. See [Access](#access).
- A day without evidence stays blank. It never becomes a zero.
- [Energy reports](docs/energy.md) compare rooms, devices, hours, solar panels and batteries. Try them in the demo.

## Try the demo

The demo shows a fictional home. It does not connect to Home Assistant, and it stores nothing.

You need Docker Engine 28 or later with Docker Compose v2. In an earlier version, other computers on the same network can reach a port that is published only on `127.0.0.1`. There is no published image yet, so your computer builds it.

```sh
git clone https://github.com/elfensky/ha-wrapped.git
cd ha-wrapped
docker compose up --detach
```

Open <http://127.0.0.1:8080> on the same computer. To stop the demo, run `docker compose down`.

The service is plain JavaScript, so it runs on amd64 and arm64.

## Connect your home

Do these steps in the folder `ha-wrapped`. The commands are for Linux, macOS or WSL.

1. In Home Assistant, open your user profile and create a long-lived access token. The token has all rights of its user.

2. Store the token in a file. Run these commands, paste the token, press Enter, and then press Ctrl+D.

   ```sh
   mkdir -p -m 700 secrets
   cat > secrets/ha_token
   ```

3. On Linux and WSL, let only the service read the file. It runs as user 1000. With Docker Desktop on macOS, skip this step.

   ```sh
   sudo chown 1000 secrets/ha_token
   sudo chmod 400 secrets/ha_token
   ```

4. Create the file `.env` with these lines. Replace the example address with the address of your Home Assistant. Use an IP address or a DNS name, because a name that ends in `.local` may not work in a container. Do not use `localhost` or `127.0.0.1`: in the container, they are the container itself.

   ```sh
   COMPOSE_FILE=compose.yaml:compose.home.yaml
   HA_URL=http://192.0.2.10:8123
   ```

5. Start the service.

   ```sh
   docker compose up --detach
   ```

6. Open <http://127.0.0.1:8080> and choose your devices and stories. Collection starts after you save.

Git ignores `secrets/` and `.env`, and neither enters the image. Never put the token in `.env` or in a Compose file.

To change the token, run this command, paste the new token, press Enter, and then press Ctrl+D.

```sh
sudo tee secrets/ha_token > /dev/null
```

The service reads the token only when it starts, so restart it:

```sh
docker compose restart
```

If the page does not open, read the log with `docker compose logs`. The log never contains the token.

HA Wrapped only reads from Home Assistant. The one exception is an AI request that you approved.

## Access

Docker publishes the port only on `127.0.0.1`. With Docker Engine 28 or later, only the same computer can open the page. HA Wrapped has no login of its own. Never publish the port on another address: the service checks the host name of a request, but a client that is not a browser can forge it. For access from another device, put a reverse proxy on the same computer. The proxy must use https, must ask for a login, and must admit only the owner. Add its exact address to `.env`, for example `PUBLIC_ORIGIN=https://recap.example`, or `PUBLIC_ORIGIN=https://recap.example:8443` when the port is not 443. The address has no path and no final slash. The proxy must keep the `Host` header, and must forward the headers `Origin` and `Sec-Fetch-Site` unchanged. Then run `docker compose up --detach` again.

## What is stored

The volume `data` holds one SQLite database with:

- a summary of each day for each story, such as seconds of presence or kWh, with the measured time and its quality
- the chosen stories and the start date of each setup
- the chosen devices: name, room, entity id, registry id, kind, unit and use, and the start and idle power of an appliance on a power plug
- which chosen devices Home Assistant no longer has
- the time zone, and the times of each pause
- the times of the last check and the last import, and the dates whose import failed

These are never stored:

- single events or readings, such as the time at which a door opened
- the access token
- a question to an AI Task, or its answer

The page loads no file from another server. There is no telemetry.

Summaries expire after ten years. Home Assistant deletes its own detailed history much earlier, by default after 10 days. So the first import often finds only some days, except for electricity.

## AI discovery

Everything works without AI. If your Home Assistant has an AI Task, you can ask it which stories fit your devices.

- Nothing is sent before you approve it. The page first shows the destination and the complete text. One approval sends one request.
- The text contains your question, the kinds and units of the devices, and temporary names such as `co2-1`. HA Wrapped adds no reading, history, room, device name or entity id.
- Your question is sent as you typed it. The provider of the AI Task can run in the cloud.
- The answer can only suggest stories. It cannot choose a device or save anything.

## Backup and restore

The backup contains the names of your devices and rooms. Keep it private. It does not contain the token, `.env` or `secrets/`.

Stop the service first, because a copy of a database in use can be damaged.

```sh
mkdir -p -m 700 backup
docker compose stop
docker compose run --rm -T wrapped tar -C /data -cf - . > backup/ha-wrapped.tar
docker compose start
```

To restore, stop the service and replace the data:

```sh
docker compose stop
docker compose run --rm -T wrapped sh -ec '
  trap "rm -rf /data/restore" EXIT
  rm -rf /data/restore
  mkdir /data/restore
  tar -C /data/restore -xf -
  test -s /data/restore/ha-wrapped.db
  rm -f /data/ha-wrapped.db-*
  mv /data/restore/ha-wrapped.db* /data
' < backup/ha-wrapped.tar
```

This unpacks the complete backup beside the present data first. If it fails, for example because the backup is incomplete, the present data stays as it was. Then start the service again:

```sh
docker compose up --detach
```

On a new computer, do steps 1 to 4 of [Connect your home](#connect-your-home) first. Then run the same commands.

## Delete data

- To delete one story with all its days, use the recap page.
- To delete everything and start again, use "Reset everything…" on the recap page.
- To remove the service with all its data, run `docker compose down --volumes`. Then delete the token in Home Assistant, and delete the folder.

Your backups stay until you delete them.

## Update

Make a backup first. An older version cannot open the database of a newer one.

```sh
git pull
docker compose up --detach --build
```

## Known limits

Browsers:

- The page needs Chrome or Edge 123, Firefox 121, Safari 17.5, or a later version. These are from December 2023 to May 2024.

Appliances and doorbells:

- An appliance that reports an unknown word for its state shows no data for that time. A run with such a word is not counted.
- A run counts when it ends. Some appliances report a cancelled run as an ended one, so it counts too.
- A restart of the service loses a run that is in progress.
- A count from a power plug is an estimate.
- A doorbell that reports a press as occupancy is not recognised.

Electricity:

- A meter without long-term statistics in Home Assistant gives no story.
- In a time zone with a half or a quarter of an hour, the overnight share can stay blank, because the hours of Home Assistant do not start at 00:00 and 05:00 there.
- HA Wrapped reads one grid meter. With separate meters for a day and a night tariff, first make one total in Home Assistant.

Rooms and days:

- A comparison of CO₂ and presence needs the same room name for both sensors, with exactly the same text.
- A day that was measured live keeps its gaps. The history of Home Assistant does not fill them.
- If you change the device of a story before 03:15, the day before can stay blank.
- A sensor that fails silently looks like a quiet one.

## Development

You need Node 26.11 or later.

| Command | Purpose |
|---|---|
| `npm ci` | Installs the development tools. The service itself needs no package. |
| `npm run check` | Runs the linter, the format check, the type check and the tests, without Docker. |
| `npm run build` | Builds the service and the page into `dist/`. |
| `npm run smoke` | Runs the image with a synthetic home. It needs Docker and a free port 8080. |

## Licence

[MIT](LICENSE). The service and the page contain no third-party code, and the build stops when that changes. The base image has its own licences.
