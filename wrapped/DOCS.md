# HA Wrapped as a Home Assistant app

HA Wrapped shows what happened in your home in a week, a month, a quarter, a year or a decade. The app shows it inside Home Assistant. You need no access token.

## Read this first

- This app is an experiment. It was tested with a simulated Supervisor, and never on a real Home Assistant OS.
- **You cannot install it yet.** The app needs an image that is not published.

## Who can open it

- Only administrators of Home Assistant can open the app. Each administrator has full control of it, and can delete all data.
- The app needs Supervisor 2026.10.2 or later. An earlier version opens an app like this one for every user. So HA Wrapped asks Supervisor for its version at each start. If the version is too old or unknown, the app stops and its log gives the reason. If the log says that Supervisor did not give its version, start the app again.
- If you take the administrator rights from a user, that user can keep access for some time. The access ends when the user opens a new session, or when Supervisor restarts. To end it at once, restart Supervisor.
- The app opens no port on your network, and refuses each connection that does not come from Supervisor.
- An app that you do not trust can attack the internal network of the apps. Install only apps that you trust.

If you use your own reverse proxy in front of Home Assistant, it must send the header `X-Forwarded-Proto` with one value, `https` or `http`. Without it, you can read your recaps through an https address, but the app refuses each change.

## Install

These steps work only after the image is published.

1. In Home Assistant, open **Settings**, then **Apps**, then **Install app**.
2. In the menu of the app store, open **Repositories**. Add `https://github.com/elfensky/ha-wrapped`.
3. Open **HA Wrapped** and install it.
4. Start the app. If it stops, read its log.
5. Turn on **Show in sidebar**, and open the app.
6. Choose your devices and stories. Collection starts after you save.

The app has no options.

## Backup

A backup of Home Assistant that includes this app contains its database. The app stops during its backup, because a copy of a database in use can be damaged. Then it starts again. The recap of that day misses this short time, and a run of an appliance that is in progress is lost.

The backup contains the names of your devices and rooms. Keep it private.

## Upgrade

Make a backup first. An older version cannot open the database of a newer one. An upgrade keeps your devices, your stories and all recaps.

## Remove

When you uninstall the app, Supervisor deletes all its data. Your backups stay until you delete them.

## What is stored

The app stores the same data as the standalone service. The [README](https://github.com/elfensky/ha-wrapped#what-is-stored) has the list. It also explains the AI request and the known limits.
