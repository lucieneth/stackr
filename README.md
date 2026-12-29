# Stackr

One self-hosted application for finding films and series and getting them into your Jellyfin library.

- search for a film or a series and see what you already have
- choose the exact release: size, resolution, languages, subtitles and seeders
- send it to qBittorrent and watch the download
- have it named and put into the library, with missing subtitles added

The interface is in English and Czech.

Stackr comes without any sources. You add your own Torznab addresses, RSS feeds, or sites, and you are responsible for having the right to download what they offer.

## What you need

- Jellyfin and qBittorrent
- a free API key from [TMDB](https://www.themoviedb.org/settings/api)
- optionally a free [OpenSubtitles.com](https://www.opensubtitles.com) account with an [API key](https://www.opensubtitles.com/consumers)

## Install on TrueNAS

1. Create a folder for the settings, for example `/mnt/tank/apps/stackr`.
2. Go to **Apps → Discover Apps**, open the menu **⋮** next to **Custom App** and choose **Install via YAML**.
3. Name it `stackr` and paste [deploy/truenas-compose.yaml](deploy/truenas-compose.yaml). Change the folders to yours.
4. Save, then open `http://YOUR-SERVER:30254`.
5. Type in the setup code from the log of the application and follow the steps.

Anywhere else with Docker, save the same file as `compose.yaml` and run `docker compose up -d`.

## Sources

Add them in **Settings → Sources**. There are three kinds:

- **Torznab**: an address and an API key, for example from Prowlarr.
- **RSS**: a feed with links to torrents. It offers only the newest items.
- **Site**: Stackr searches the site by itself, by a rule file (YAML) in the format Prowlarr uses. Upload the file or type its address. With an address you can update the rules later with one button. If the site needs a login, type it into Stackr.

Stackr does not get around bot protection. A site that shows a Cloudflare check does not work this way.

## Folders

- The user in `PUID` and `PGID` has to be able to read the downloads and write into the library.
- Keep the downloads and the library under one mounted folder. A finished file then takes up space only once. With folders mounted one by one, allow copying in Settings.

## Updates

TrueNAS looks for a new version once a day and then offers **Update** at the application. With Docker Compose, run `docker compose pull` and `docker compose up -d`. Your settings stay in the data folder.

## Good to know

- Use Stackr in your home network. For access from outside, put it behind a VPN or a reverse proxy with HTTPS, and with a proxy set `TRUST_PROXY` to its address, for example `192.168.1.10`. Separate more proxies with commas. If the address changes, set `1`, and let nobody reach Stackr except through the proxy.
- Stackr keeps the keys and passwords you give it in the data folder, and they are not encrypted. Do not share that folder, and protect its backups.
- Files already in the library are never replaced without a confirmation.

This product uses the TMDB API but is not endorsed or certified by TMDB.

Licensed under [AGPL-3.0](LICENSE). The licences of the fonts and libraries in the page are at `/licenses.txt` of a running Stackr.
