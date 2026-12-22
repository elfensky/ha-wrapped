# Energy reports

Use **Costs** to compare the metered part of each room. Choose a room to see its devices and most expensive complete month. Use **Timing** to see a typical day and estimate what moving some use to cheaper hours could save. **Solar** compares the same grid readings with panels, storage, or both. The demo uses fictional loads and prices.

## Connect meters

The standalone service accepts an optional JSON file. Store it outside the checkout. Mount it read-only and set `ENERGY_FILE` to its path inside the container. Restart the service after changes. Select the same grid meter for a grid story in setup. The file authorizes the additional meter reads. Use independent, increasing import or consumption counters in kWh with Home Assistant long-term statistics. A net meter can decrease during export. The report treats those decreases as gaps. Never include a circuit and its individual outlets together.

```json
{
  "grid": "sensor.example_import",
  "meters": [
    { "id": "sensor.example_lamp", "room": "Studio", "name": "Lamp" },
    { "id": "sensor.example_screen", "room": "Studio", "name": "Screen" }
  ],
  "rate": {
    "day": 0.35,
    "night": 0.22,
    "start": 8,
    "end": 12,
    "second": { "start": 17, "end": 21 },
    "weekdaysOnly": false
  }
}
```

For example, add this override to the Compose files for a connected home. Ensure the container user can read the file.

```yaml
services:
  wrapped:
    environment:
      ENERGY_FILE: /run/config/energy.json
    volumes:
      - /etc/ha-wrapped/energy.json:/run/config/energy.json:ro
```

Include up to 64 meters. The day price applies from the start hour up to the end hour, in local time. The second band is optional. Set `weekdaysOnly` to true for the night price on weekends. All prices are euros per kWh.

The service reads the last 12 complete calendar months on demand. Each hourly change needs two consecutive totals. The service requests an extra starting total for each month and skips the first hour after a gap. A repeated total counts as zero consumption. A sensor that silently repeats a stale value can hide an outage. The service assigns each UTC hour to its local start time. In zones with fractional UTC offsets, an hour can cross a price or month boundary. It caches hourly changes in memory for up to one hour. Pausing collection disables these reports. Days that overlap a recorded pause stay blank. The file remains separate from the recap database. Anyone with access to the app can view the reports and change or delete recap data.

## Add solar estimates

Add a `solar` object with a `source` label, optional HTTPS `link`, integer `watts` per panel, `exportRate` and `profile`. The profile contains 12 arrays from January to December. Each array has 24 numbers from midnight to 23:00. Each number is the mean kWh produced by 1 kWp during that local hour in that month. Convert the source timestamps to the home time zone before averaging.

Use grid import as a proxy for demand only in a home without existing generation or storage. The model repeats a typical solar day for each month. Actual clouds, shading and short bursts of use can change the result. A battery with panels charges from solar surplus only, even when immediate export would earn more. A battery alone buys cheap electricity when the price difference covers the loss. Both use 90% round-trip efficiency and a power limit of half the usable capacity per hour, up to 5 kW. A missing grid hour resets storage.

All scenarios apply the configured prices to measured hours. They exclude fixed fees, installation costs, battery wear and historical price changes. Compare the savings with an installation quote separately.

## Why these comparisons

- [Home Assistant Energy](https://www.home-assistant.io/docs/energy/) and [requests for individual device costs](https://community.home-assistant.io/t/add-cost-info-to-individual-devices-on-energy-dashboard/696736) connect usage to money. Ranking rooms alone hides the appliance responsible.
- [OpenEnergyMonitor](https://docs.openenergymonitor.org/emoncms/apps.html) separates energy produced, used and exported. [HomeWizard](https://www.homewizard.com/energy-plus/) highlights unusual use. The reports separate grid totals from devices and compare changes in mean power.
- [A household battery simulation](https://community.home-assistant.io/t/do-i-really-need-a-home-battery-simulating-fixed-vs-dynamic-vs-battery-with-my-own-p1-data/1037898) illustrates why the timing of demand matters. The [PVGIS manual](https://joint-research-centre.ec.europa.eu/photovoltaic-geographical-information-system-pvgis/getting-started-pvgis/pvgis-user-manual_en) describes hourly generation data.

The community examples describe individual use cases. They cannot establish how common each preference is.
